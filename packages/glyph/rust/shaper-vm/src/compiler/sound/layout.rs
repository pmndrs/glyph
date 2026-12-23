//! Whether the tables that say how glyphs are replaced, placed and classed hold together.

use super::Check;

type Sound = Option<()>;

const MOST_LOOKUP_SUBTABLES: usize = 0x4000;
const MOST_NESTED_CONDITIONS: usize = 64;

/// The kinds of lookups that the two tables number differently.
#[derive(Clone, Copy)]
struct Kinds {
    /// Rules on a run of glyphs. Those with glyphs before and after come next.
    context: usize,
    elsewhere: usize,
    last: usize,
}

const REPLACING: Kinds = Kinds {
    context: 5,
    elsewhere: 7,
    last: 8,
};
const PLACING: Kinds = Kinds {
    context: 7,
    elsewhere: 9,
    last: 9,
};

impl Check<'_> {
    /// Whether a part of a fixed size is inside. This costs nothing.
    fn is(&self, at: usize, size: usize) -> Sound {
        (at + size <= self.end).then_some(())
    }

    fn short(&self, at: usize) -> Option<usize> {
        self.is(at, 2)?;
        Some(self.number(at, 2))
    }

    /// A number of items, then the items.
    fn array(&mut self, at: usize, size: usize) -> Option<usize> {
        let count = self.short(at)?;
        self.has(at + 2, count * size)?;
        Some(count)
    }

    /// An offset of `size` bytes from a place, of which 0 says that there is nothing.
    fn offset(
        &mut self,
        at: usize,
        size: usize,
        from: usize,
        part: impl FnOnce(&mut Self, usize) -> Sound,
    ) -> Sound {
        self.is(at, size)?;
        match self.number(at, size) {
            0 => Some(()),
            offset => part(self, from + offset),
        }
    }

    /// A list of offsets from a place, and where it ends.
    fn offsets(
        &mut self,
        at: usize,
        from: usize,
        mut part: impl FnMut(&mut Self, usize) -> Sound,
    ) -> Option<usize> {
        let count = self.array(at, 2)?;
        for i in 0..count {
            self.offset(at + 2 + i * 2, 2, from, &mut part)?;
        }
        Some(at + 2 + count * 2)
    }

    /// Records of a tag and an offset.
    fn tagged(
        &mut self,
        at: usize,
        from: usize,
        mut part: impl FnMut(&mut Self, usize, usize) -> Sound,
    ) -> Sound {
        for i in 0..self.array(at, 6)? {
            let record = at + 2 + i * 6;
            let tag = self.number(record, 4);
            self.offset(record + 4, 2, from, |check, at| part(check, at, tag))?;
        }
        Some(())
    }

    /// The same with a number of 24 bits.
    fn wide_array(&mut self, at: usize, size: usize) -> Sound {
        self.is(at, 3)?;
        self.has(at + 3, self.number(at, 3) * size)
    }

    fn glyphs(&mut self, at: usize) -> Sound {
        self.array(at, 2).map(drop)
    }

    fn covered(&mut self, at: usize) -> Sound {
        match self.short(at)? {
            1 => self.glyphs(at + 2),
            2 => self.array(at + 2, 6).map(drop),
            3 => self.wide_array(at + 2, 3),
            4 => self.wide_array(at + 2, 9),
            _ => Some(()),
        }
    }

    fn covered_at(&mut self, at: usize, from: usize) -> Sound {
        self.offset(at, 2, from, Self::covered)
    }

    fn classed(&mut self, at: usize) -> Sound {
        match self.short(at)? {
            1 => self.glyphs(at + 4),
            2 => self.array(at + 2, 6).map(drop),
            3 => self.wide_array(at + 5, 3),
            4 => self.wide_array(at + 2, 8),
            _ => Some(()),
        }
    }

    fn classed_at(&mut self, at: usize, from: usize) -> Sound {
        self.offset(at, 2, from, Self::classed)
    }

    fn scripts(&mut self, list: usize) -> Sound {
        let language = |check: &mut Self, at| check.glyphs(at + 4);
        self.tagged(list, list, |check, script, _| {
            check.offset(script, 2, script, language)?;
            check.tagged(script + 2, script, |check, at, _| language(check, at))
        })
    }

    fn feature(&mut self, at: usize, tag: usize) -> Sound {
        self.is(at, 4)?;
        self.offset(at, 2, at, |check, at| check.about_feature(at, tag))?;
        self.glyphs(at + 2)
    }

    fn about_feature(&mut self, at: usize, tag: usize) -> Sound {
        match &(tag as u32).to_be_bytes() {
            b"size" => {
                self.is(at, 10)?;
                let [size, family, name, start, end] =
                    [0, 2, 4, 6, 8].map(|field| self.number(at + field, 2));
                let is_alone = [family, name, start, end] == [0; 4];
                let is_in_range = (start..=end).contains(&size) && (256..=32767).contains(&name);
                (size != 0 && (is_alone || is_in_range)).then_some(())
            }
            [b's', b's', ..] => self.is(at, 4),
            [b'c', b'v', ..] => self.array(at + 12, 3).map(drop),
            _ => Some(()),
        }
    }

    fn condition(&mut self, at: usize, depth: usize) -> Sound {
        if depth == MOST_NESTED_CONDITIONS {
            return None;
        }
        let nested = |check: &mut Self, at| check.condition(at, depth + 1);
        match self.short(at)? {
            1 | 2 => self.is(at, 8),
            3 | 4 => {
                self.is(at, 3)?;
                let count = self.number(at + 2, 1);
                self.has(at + 3, count * 3)?;
                (0..count).try_for_each(|i| self.offset(at + 3 + i * 3, 3, at, nested))
            }
            5 => self.offset(at + 2, 3, at, nested),
            _ => Some(()),
        }
    }

    /// Whether a part is of the first version.
    fn is_first(&self, at: usize) -> Sound {
        self.is(at, 4)?;
        (self.number(at, 2) == 1).then_some(())
    }

    /// Whether a table goes without parts that only glyphs of 24 bits need. See `subtable`.
    fn is_narrow(&self, at: usize, parts: usize) -> Sound {
        let mut parts = (0..parts).map(|i| self.number(at + i * 4, 4));
        parts.all(|offset| offset == 0).then_some(())
    }

    /// The same as `array`, with more items than 16 bits can count.
    fn long_array(&mut self, at: usize, size: usize) -> Option<usize> {
        self.is(at, 4)?;
        let count = self.number(at, 4);
        self.has(at + 4, count * size)?;
        Some(count)
    }

    /// What changes where conditions hold.
    fn cases(&mut self, at: usize, features: usize) -> Sound {
        self.is_first(at)?;
        let condition = |check: &mut Self, at| check.condition(at, 0);
        let count = self.long_array(at + 4, 8)?;
        for case in (0..count).map(|i| at + 8 + i * 8) {
            self.offset(case, 4, at, |check, list| {
                let count = check.array(list, 4)?;
                (0..count).try_for_each(|i| check.offset(list + 2 + i * 4, 4, list, condition))
            })?;
            self.offset(case + 4, 4, at, |check, changes| {
                check.is_first(changes)?;
                for i in 0..check.array(changes + 4, 6)? {
                    let change = changes + 6 + i * 6;
                    let feature = check.number(change, 2);
                    let is_listed = features != 0 && feature < check.number(features, 2);
                    let tag = is_listed.then(|| check.number(features + 2 + feature * 6, 4));
                    let tag = tag.unwrap_or(0);
                    check.offset(change + 2, 4, changes, |check, at| check.feature(at, tag))?;
                }
                Some(())
            })?;
        }
        if self.number(at + 2, 2) == 0 {
            return Some(());
        }
        // Conditions of single lookups, by feature.
        let list = at + 8 + count * 8;
        let count = self.long_array(list, 6)?;
        (0..count).try_for_each(|i| {
            self.offset(list + 6 + i * 6, 4, at, |check, at| {
                check.is_first(at)?;
                let count = check.long_array(at + 6, 8)?;
                (0..count).map(|i| at + 10 + i * 8).try_for_each(|record| {
                    check.offset(record, 4, at, condition)?;
                    check.offset(record + 4, 4, at, Self::glyphs)
                })
            })
        })
    }

    fn lookups(&mut self, list: usize, kinds: Kinds) -> Sound {
        let mut all = 0;
        let lookup = |check: &mut Self, at: usize| {
            let count = check.array(at + 4, 2)?;
            let [kind, flags] = [0, 2].map(|field| check.number(at + field, 2));
            all += count;
            (all < MOST_LOOKUP_SUBTABLES).then_some(())?;
            if flags & 0x10 != 0 {
                check.is(at + 6 + count * 2, 2)?;
            }
            check.offsets(at + 4, at, |check, at| check.subtable(at, kind, kinds))?;
            if kind != kinds.elsewhere {
                return Some(());
            }
            // Those that are elsewhere must all be of one kind.
            let mut others = (0..count).map(|i| {
                let subtable = at + check.number(at + 6 + i * 2, 2);
                let is_known = subtable != at && check.number(subtable, 2) == 1;
                is_known.then(|| check.number(subtable + 2, 2))
            });
            let first = others.next();
            others.all(|kind| Some(kind) == first).then_some(())
        };
        self.offsets(list, list, lookup).map(drop)
    }

    fn subtable(&mut self, at: usize, kind: usize, kinds: Kinds) -> Sound {
        if !(1..=kinds.last).contains(&kind) {
            return Some(());
        }
        let format = self.short(at)?;
        if kind == kinds.elsewhere {
            if format != 1 {
                return Some(());
            }
            self.is(at, 8)?;
            let [kind, offset] =
                [(2, 2), (4, 4)].map(|(field, size)| self.number(at + field, size));
            if kind == kinds.elsewhere || offset == 0 {
                return None;
            }
            return self.subtable(at + offset, kind, kinds);
        }
        // HarfBuzz reads some more formats, with glyphs of 24 bits. Only fonts made to test these
        // have them. The compiler cannot read them, so it takes such a table for a broken one.
        let wide = match kind {
            _ if kind == kinds.context => 4..=6,
            _ if kind == kinds.context + 1 => 4..=5,
            1 => 3..=4,
            2 if kinds.context == PLACING.context => 3..=4,
            _ => 2..=2,
        };
        if wide.contains(&format) {
            return None;
        }
        if kind == kinds.context {
            self.context(at, format)
        } else if kind == kinds.context + 1 {
            self.chain(at, format)
        } else if kinds.context == REPLACING.context {
            self.replacing(at, (kind, format))
        } else {
            self.placing_glyphs(at, (kind, format))
        }
    }

    fn context(&mut self, at: usize, format: usize) -> Sound {
        let rule = |check: &mut Self, at: usize| {
            check.is(at, 4)?;
            let [input, actions] = [0, 2].map(|field| check.number(at + field, 2));
            check.has(at + 4, input.saturating_sub(1) * 2 + actions * 4)
        };
        let rules = |check: &mut Self, at| check.offsets(at, at, rule).map(drop);
        match format {
            1 | 2 => {
                self.covered_at(at + 2, at)?;
                if format == 2 {
                    self.classed_at(at + 4, at)?;
                }
                self.offsets(at + 2 + format * 2, at, rules).map(drop)
            }
            3 => {
                self.is(at, 6)?;
                let [input, actions] = [2, 4].map(|field| self.number(at + field, 2));
                (input != 0).then_some(())?;
                self.has(at + 6, input * 2)?;
                (0..input).try_for_each(|i| self.covered_at(at + 6 + i * 2, at))?;
                self.has(at + 6 + input * 2, actions * 4)
            }
            _ => Some(()),
        }
    }

    fn chain(&mut self, at: usize, format: usize) -> Sound {
        let rule = |check: &mut Self, at: usize| {
            let input = at + 2 + check.short(at)? * 2;
            let after = input + 2 + check.short(input)?.saturating_sub(1) * 2;
            let actions = after + 2 + check.short(after)? * 2;
            check.spend((actions - at) as i64)?;
            check.array(actions, 4).map(drop)
        };
        let rules = |check: &mut Self, at| check.offsets(at, at, rule).map(drop);
        match format {
            1 => {
                self.covered_at(at + 2, at)?;
                self.offsets(at + 4, at, rules).map(drop)
            }
            2 => {
                self.covered_at(at + 2, at)?;
                (2..5).try_for_each(|field| self.classed_at(at + field * 2, at))?;
                self.offsets(at + 10, at, rules).map(drop)
            }
            3 => {
                let input = self.offsets(at + 2, at, Self::covered)?;
                let after = self.offsets(input, at, Self::covered)?;
                (self.number(input, 2) != 0).then_some(())?;
                let actions = self.offsets(after, at, Self::covered)?;
                self.array(actions, 4).map(drop)
            }
            _ => Some(()),
        }
    }

    fn replacing(&mut self, at: usize, kind_and_format: (usize, usize)) -> Sound {
        match kind_and_format {
            (1, 1) => {
                self.is(at, 6)?;
                self.covered_at(at + 2, at)
            }
            (1, 2) => {
                self.covered_at(at + 2, at)?;
                self.glyphs(at + 4)
            }
            (2 | 3, 1) => {
                self.covered_at(at + 2, at)?;
                self.offsets(at + 4, at, Self::glyphs).map(drop)
            }
            (4, 1) => {
                let ligature = |check: &mut Self, at| {
                    let parts = check.short(at + 2)?;
                    check.has(at + 4, parts.saturating_sub(1) * 2)
                };
                let ligatures = |check: &mut Self, at| check.offsets(at, at, ligature).map(drop);
                self.covered_at(at + 2, at)?;
                self.offsets(at + 4, at, ligatures).map(drop)
            }
            (8, 1) => {
                self.covered_at(at + 2, at)?;
                let after = self.offsets(at + 4, at, Self::covered)?;
                let into = self.offsets(after, at, Self::covered)?;
                self.glyphs(into)
            }
            _ => Some(()),
        }
    }

    /// The points of marks are looked at here. Others, and what varies, only matter where they
    /// are used.
    fn placing_glyphs(&mut self, at: usize, kind_and_format: (usize, usize)) -> Sound {
        // Bytes of a value with these parts.
        let size = |check: &Self, at| (check.number(at, 2) & 0xFF).count_ones() as usize * 2;
        match kind_and_format {
            (1, format @ (1 | 2)) => {
                self.is(at, 4 + format * 2)?;
                self.covered_at(at + 2, at)?;
                let size = size(self, at + 4);
                if format == 1 {
                    return self.has(at + 6, size);
                }
                self.values_of(at + 8, self.number(at + 6, 2), size)
            }
            (2, 1) => {
                self.is(at, 10)?;
                self.covered_at(at + 2, at)?;
                let pair = 2 + size(self, at + 4) + size(self, at + 6);
                let pairs = |check: &mut Self, at| check.array(at, pair).map(drop);
                self.offsets(at + 8, at, pairs).map(drop)
            }
            (2, 2) => {
                self.is(at, 16)?;
                self.covered_at(at + 2, at)?;
                self.classed_at(at + 8, at)?;
                self.classed_at(at + 10, at)?;
                let count = self.number(at + 12, 2) * self.number(at + 14, 2);
                self.values_of(at + 16, count, size(self, at + 4) + size(self, at + 6))
            }
            (3, 1) => {
                self.covered_at(at + 2, at)?;
                self.array(at + 4, 4).map(drop)
            }
            (kind @ 4..=6, 1) => {
                self.is(at, 12)?;
                self.covered_at(at + 2, at)?;
                self.covered_at(at + 4, at)?;
                self.offset(at + 8, 2, at, Self::marks)?;
                let row = self.number(at + 6, 2) * 2;
                let points = |check: &mut Self, at| check.array(at, row).map(drop);
                self.offset(at + 10, 2, at, |check, at| match kind {
                    5 => check.offsets(at, at, points).map(drop),
                    _ => points(check, at),
                })
            }
            _ => Some(()),
        }
    }

    /// Values that take no bytes still cost as many as there are.
    fn values_of(&mut self, at: usize, count: usize, size: usize) -> Sound {
        self.has(at, count * size)?;
        self.spend(if size == 0 { count as i64 } else { 0 })
    }

    fn marks(&mut self, list: usize) -> Sound {
        let count = self.array(list, 4)?;
        (0..count).try_for_each(|i| self.offset(list + 4 + i * 4, 2, list, Self::point))
    }

    fn point(&mut self, at: usize) -> Sound {
        match self.short(at)? {
            1 => self.is(at, 6),
            2 => self.is(at, 8),
            3 => {
                self.is(at, 10)?;
                self.offset(at + 6, 2, at, Self::device)?;
                self.offset(at + 8, 2, at, Self::device)
            }
            _ => Some(()),
        }
    }

    /// What is added to a number at some sizes, or as a font varies.
    fn device(&mut self, at: usize) -> Sound {
        self.is(at, 6)?;
        let [start, end, format] = [0, 2, 4].map(|field| self.number(at + field, 2));
        match format {
            1..=3 if start > end => self.has(at, 6),
            1..=3 => self.has(at, 2 * (4 + ((end - start) >> (4 - format)))),
            _ => Some(()),
        }
    }

    fn rules(&mut self, kinds: Kinds) -> Sound {
        self.is_first(0)?;
        let minor = self.number(2, 2);
        let has_cases = minor >= 1;
        self.has(0, [10, 14, 26][minor.min(2)])?;
        if minor >= 2 {
            self.is_narrow(14, 3)?;
        }
        self.offset(4, 2, 0, Self::scripts)?;
        self.offset(6, 2, 0, |check, list| {
            check.tagged(list, list, Self::feature)
        })?;
        self.offset(8, 2, 0, |check, list| check.lookups(list, kinds))?;
        if has_cases {
            let features = self.number(6, 2);
            self.offset(10, 4, 0, |check, at| check.cases(at, features))?;
        }
        Some(())
    }

    fn kinds_of_glyphs(&mut self) -> Sound {
        self.is_first(0)?;
        let minor = self.number(2, 2);
        self.has(0, [12, 12, 14, 18, 38][minor.min(4)])?;
        if minor >= 4 {
            self.is_narrow(18, 5)?;
        }
        self.classed_at(4, 0)?;
        self.offset(6, 2, 0, |check, list| {
            check.covered_at(list, list)?;
            check.offsets(list + 2, list, Self::glyphs).map(drop)
        })?;
        self.offset(8, 2, 0, |check, list| {
            check.covered_at(list, list)?;
            let carets = |check: &mut Self, at| check.offsets(at, at, Self::caret).map(drop);
            check.offsets(list + 2, list, carets).map(drop)
        })?;
        self.classed_at(10, 0)?;
        if minor >= 2 {
            self.offset(12, 2, 0, |check, at| {
                if check.short(at)? != 1 {
                    return Some(());
                }
                let count = check.array(at + 2, 4)?;
                (0..count).try_for_each(|i| check.offset(at + 4 + i * 4, 4, at, Self::covered))
            })?;
        }
        if minor >= 3 {
            self.offset(14, 4, 0, Self::what_varies)?;
        }
        Some(())
    }

    fn caret(&mut self, at: usize) -> Sound {
        match self.short(at)? {
            1 | 2 => self.is(at, 4),
            3 => {
                self.is(at, 6)?;
                self.offset(at + 4, 2, at, Self::device)
            }
            _ => Some(()),
        }
    }

    fn what_varies(&mut self, at: usize) -> Sound {
        self.is(at, 8)?;
        (self.number(at, 2) == 1).then_some(())?;
        self.offset(at + 2, 4, at, |check, at| {
            check.is(at, 4)?;
            let [axes, regions] = [0, 2].map(|field| check.number(at + field, 2));
            check.has(at + 4, axes * regions * 6)
        })?;
        let count = self.array(at + 6, 4)?;
        (0..count).try_for_each(|i| {
            self.offset(at + 8 + i * 4, 4, at, |check, at| {
                let regions = check.array(at + 4, 2)?;
                let [items, words] = [0, 2].map(|field| check.number(at + field, 2));
                let (is_long, words) = (words & 0x8000 != 0, words & 0x7FFF);
                (words <= regions).then_some(())?;
                let size = (words + regions) << is_long as usize;
                check.has(at + 6 + regions * 2, items * size)
            })
        })
    }
}

pub fn has_gsub(bytes: &[u8], glyphs: usize) -> bool {
    Check::new(bytes, glyphs).rules(REPLACING).is_some()
}

pub fn has_gpos(bytes: &[u8], glyphs: usize) -> bool {
    Check::new(bytes, glyphs).rules(PLACING).is_some()
}

pub fn has_gdef(bytes: &[u8], glyphs: usize) -> bool {
    Check::new(bytes, glyphs).kinds_of_glyphs().is_some()
}
