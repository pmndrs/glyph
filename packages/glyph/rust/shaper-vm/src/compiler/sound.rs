//! Whether tables hold together. HarfBuzz reads a table with one bad offset in it as if the font
//! did not have the table at all, so what is said here decides which tables a font has.

mod layout;

pub use layout::{has_gdef, has_gpos, has_gsub};
use read_fonts::{types::Tag, FontData, FontRef, TableProvider};

/// Bytes of a table, and which of them the part looked at now may use. Positions count from the
/// start of the table.
struct Check<'a> {
    bytes: &'a [u8],
    start: usize,
    end: usize,
    /// Each check costs as many as it has bytes. A table that repeats itself too much is a bad one.
    left: i64,
    glyphs: usize,
}

/// How the cells and entries of a state table are written.
#[derive(Clone, Copy)]
struct Shape {
    /// Bytes of a number in its head and of a cell.
    word: usize,
    cell: usize,
    /// Bytes an entry has after its state and flags.
    more: usize,
}

/// The reference takes a table with more for a broken one.
const MOST_SUBTABLES: usize = 1024;

const EXTENDED: Shape = Shape {
    word: 4,
    cell: 2,
    more: 0,
};
const LEGACY: Shape = Shape {
    word: 2,
    cell: 1,
    more: 0,
};

/// What follows the values of a lookup table.
#[derive(Clone, Copy)]
enum Values {
    Of(usize),
    /// Offsets of lists of points from here.
    Lists(usize),
}

impl<'a> Check<'a> {
    fn new(bytes: &'a [u8], glyphs: usize) -> Self {
        Self {
            bytes,
            start: 0,
            end: bytes.len(),
            left: (bytes.len() as i64 * 64).clamp(16384, 0x3FFF_FFFF),
            glyphs,
        }
    }

    fn has(&mut self, at: usize, length: usize) -> Option<()> {
        let is_inside = self.start <= at && at <= self.end && self.end - at >= length;
        self.left -= length as i64;
        (is_inside && self.left > 0).then_some(())
    }

    /// A number of bytes that were checked.
    fn number(&self, at: usize, bytes: usize) -> usize {
        let of = self.bytes.get(at..at + bytes).unwrap_or(&[]);
        of.iter()
            .fold(0, |number, byte| number << 8 | *byte as usize)
    }

    fn read(&mut self, at: usize, bytes: usize) -> Option<usize> {
        self.has(at, bytes)?;
        Some(self.number(at, bytes))
    }

    fn values(&mut self, at: usize, count: usize, values: Values) -> Option<()> {
        match values {
            Values::Of(size) => self.has(at, count * size),
            Values::Lists(from) => {
                self.has(at, count * 2)?;
                (0..count).try_for_each(|i| {
                    let list = from + self.number(at + i * 2, 2);
                    let points = self.read(list, 4)?;
                    self.has(list + 4, points * 4)
                })
            }
        }
    }

    fn lookup(&mut self, at: usize, values: Values) -> Option<()> {
        let size = match values {
            Values::Of(size) => size,
            Values::Lists(_) => 2,
        };
        match self.read(at, 2)? {
            0 => self.values(at + 2, self.glyphs, values),
            format @ (2 | 4 | 6) => {
                self.has(at + 2, 10)?;
                let [unit, count] = [2, 4].map(|field| self.number(at + field, 2));
                let least = match format {
                    2 => 4 + size,
                    4 => 6,
                    _ => 2 + size,
                };
                let units = at + 12;
                if unit < least {
                    return None;
                }
                self.has(units, unit * count)?;
                if format != 4 && matches!(values, Values::Of(_)) {
                    return Some(());
                }
                let ends = if format == 6 { 2 } else { 4 };
                let last = count.wrapping_sub(1).wrapping_mul(unit).wrapping_add(units);
                let is_end = count > 0 && self.number(last, ends) == (1 << (ends * 8)) - 1;
                (0..count - is_end as usize).try_for_each(|i| {
                    let unit = units + i * unit;
                    if format != 4 {
                        return self.values(unit + ends, 1, values);
                    }
                    let [last, first, offset] = [0, 2, 4].map(|field| self.number(unit + field, 2));
                    let count = (last + 1).checked_sub(first).filter(|count| *count > 0)?;
                    self.values(at + offset, count, values)
                })
            }
            8 => {
                self.has(at, 6)?;
                self.values(at + 6, self.number(at + 4, 2), values)
            }
            10 => {
                self.has(at, 8)?;
                let [size, count] = [2, 6].map(|field| self.number(at + field, 2));
                let is_known = size <= 4 && matches!(values, Values::Of(_));
                is_known.then_some(())?;
                self.has(at + 8, count * size)
            }
            _ => Some(()),
        }
    }

    /// A legacy list of classes.
    fn classes(&mut self, at: usize, size: usize) -> Option<()> {
        self.has(at, 4)?;
        self.has(at + 4, self.number(at + 2, 2) * size)
    }

    /// A state table with `more` numbers in its head, and how many entries it has.
    fn machine(&mut self, at: usize, more: usize, shape: Shape) -> Option<usize> {
        self.has(at, (4 + more) * shape.word)?;
        let head = [0, 1, 2, 3].map(|field| self.number(at + field * shape.word, shape.word));
        let [classes, class_table, states_at, entries_at] = head;
        if classes < 4 {
            return None;
        }
        if shape.word == EXTENDED.word {
            self.lookup(at + class_table, Values::Of(2))?;
        } else {
            self.classes(at + class_table, 1)?;
        }
        let (states, entries) = ((at + states_at) as i64, at + entries_at);
        let row = (classes * shape.cell) as i64;
        let size = 4 + shape.more;
        let (mut low, mut high, mut count) = (0i64, 0i64, 0);
        let (mut seen_low, mut seen_high, mut seen) = (0, 0, 0);
        while low < seen_low || seen_high <= high {
            let mut sweep = |check: &mut Self, from: i64, to: i64| {
                for cell in 0..(to - from) * classes as i64 {
                    let cell = (states + from * row) as usize + cell as usize * shape.cell;
                    count = count.max(check.number(cell, shape.cell) + 1);
                }
            };
            if low < seen_low {
                let from = usize::try_from(states + low * row).ok()?;
                self.has(from, (-low * row) as usize)?;
                self.spend(seen_low - low)?;
                sweep(self, low, seen_low);
                seen_low = low;
            }
            if seen_high <= high {
                self.has(states as usize, ((high + 1) * row) as usize)?;
                self.spend(high + 1 - seen_high)?;
                sweep(self, seen_high, high + 1);
                seen_high = high + 1;
            }
            self.has(entries, count * size)?;
            self.spend((count - seen) as i64)?;
            for entry in seen..count {
                let mut state = self.number(entries + entry * size, 2) as i64;
                if shape.word != EXTENDED.word {
                    // A place, from the head.
                    state = (state - states_at as i64) / classes as i64;
                }
                (low, high) = (low.min(state), high.max(state));
            }
            seen = count;
        }
        Some(count)
    }

    fn spend(&mut self, many: i64) -> Option<()> {
        self.left -= many;
        (self.left > 0).then_some(())
    }

    /// Bits for each glyph, that say which subtables have something to do for it.
    fn coverage(&mut self, at: usize, subtables: usize) -> Option<()> {
        self.has(at, subtables * 4)?;
        let bytes = self.glyphs.div_ceil(8);
        (0..subtables).try_for_each(|i| match self.number(at + i * 4, 4) {
            0 | 0xFFFF_FFFF => Some(()),
            offset => self.has(at + offset, bytes),
        })
    }

    fn rewriting(&mut self, shape: Shape) -> Option<()> {
        self.has(0, 8)?;
        let [version, chains] = [(0, 2), (4, 4)].map(|(at, size)| self.number(at, size));
        if version == 0 {
            return None;
        }
        let word = shape.word;
        let (chain_head, head) = (8 + 2 * word, 4 + 2 * word);
        let mut chain = 8;
        let mut all = 0;
        for _ in 0..chains {
            self.has(chain, chain_head)?;
            let length = self.number(chain + 4, 4);
            let [features, subtables] = [0, 1].map(|i| self.number(chain + 8 + i * word, word));
            all += subtables;
            if length < chain_head || all > MOST_SUBTABLES {
                return None;
            }
            self.has(chain, length)?;
            self.has(chain + chain_head, features * 12)?;
            let mut at = chain + chain_head + features * 12;
            for _ in 0..subtables {
                self.has(at, head)?;
                let [length, coverage] = [0, 1].map(|i| self.number(at + i * word, word));
                if length < head {
                    return None;
                }
                self.has(at, length)?;
                self.rewrite(at + head, coverage & 0xFF, shape)?;
                at += length;
            }
            if version >= 3 {
                self.coverage(at, subtables)?;
            }
            chain += length;
        }
        Some(())
    }

    fn rewrite(&mut self, at: usize, kind: usize, shape: Shape) -> Option<()> {
        let is_extended = shape.word == EXTENDED.word;
        let shape = |more| Shape { more, ..shape };
        match kind {
            0 => drop(self.machine(at, 0, shape(0))?),
            1 if !is_extended => {
                self.machine(at, 0, shape(4))?;
                let list = at + self.read(at + 8, 2)?;
                self.has(list, 0)?;
            }
            1 => {
                let count = self.machine(at, 0, shape(4))?;
                let entries = at + self.number(at + 12, 4);
                let numbers = (0..count).flat_map(|entry| [4, 6].map(|field| entry * 8 + field));
                let numbers = numbers.map(|place| self.number(entries + place, 2));
                let numbers = numbers.filter(|number| *number != 0xFFFF);
                let lookups = numbers.max().map_or(0, |last| last + 1);
                let lists = at + self.read(at + 16, 4)?;
                self.has(lists, lookups * 4)?;
                for i in 0..lookups {
                    self.lookup(lists + self.number(lists + i * 4, 4), Values::Of(2))?;
                }
            }
            2 => drop(self.machine(at, 3, shape(if is_extended { 2 } else { 0 }))?),
            4 => self.lookup(at, Values::Of(2))?,
            5 => drop(self.machine(at, 1, shape(4))?),
            _ => {}
        }
        Some(())
    }

    /// Subtables one after another, of which the last may be longer than it says.
    fn placing(
        &mut self,
        mut at: usize,
        subtables: usize,
        head: usize,
        length_at: (usize, usize),
        check: impl Fn(&mut Self, usize) -> Option<()>,
    ) -> Option<usize> {
        if subtables > MOST_SUBTABLES {
            return None;
        }
        for i in 0..subtables {
            self.has(at, head)?;
            let length = self.number(at + length_at.0, length_at.1);
            if i + 1 < subtables {
                (self.start, self.end) = (at, self.end.min(at + length));
            }
            let is_sound = self.has(at, head).is_some()
                && length >= head
                && self.has(at, length).is_some()
                && check(self, at).is_some();
            (self.start, self.end) = (0, self.bytes.len());
            is_sound.then_some(())?;
            at += length;
        }
        Some(at)
    }

    fn pairs(&mut self, at: usize, word: usize) -> Option<()> {
        self.has(at, 4 * word)?;
        self.has(at + 4 * word, self.number(at, word) * 6)
    }

    /// Kerning by two classes. Offsets count from the start of the subtable.
    fn grid(&mut self, start: usize, head: usize, shape: Shape) -> Option<()> {
        self.has(start, head + 4 * shape.word)?;
        let field = |i| start + head + i * shape.word;
        let [left, right, array] = [1, 2, 3].map(|i| start + self.number(field(i), shape.word));
        for side in [left, right] {
            if shape.word == EXTENDED.word {
                self.lookup(side, Values::Of(2))?;
            } else {
                self.classes(side, 2)?;
            }
        }
        self.has(array, 0)
    }

    fn placement(&mut self, start: usize) -> Option<()> {
        let at = start + 12;
        let [coverage, tuples] = [4, 8].map(|field| self.number(start + field, 4));
        let shape = Shape {
            more: 2,
            ..EXTENDED
        };
        match coverage & 0xFF {
            0 => self.pairs(at, 4),
            1 | 4 => self.machine(at, 1, shape).map(drop),
            2 => self.grid(start, 12, EXTENDED),
            6 => {
                self.has(at, 24)?;
                let size = if self.number(at, 4) & 1 != 0 { 4 } else { 2 };
                let [rows, columns, array, vector] =
                    [8, 12, 16, 20].map(|field| start + self.number(at + field, 4));
                self.lookup(rows, Values::Of(size))?;
                self.lookup(columns, Values::Of(size))?;
                self.has(array, 0)?;
                if tuples == 0 {
                    return Some(());
                }
                self.has(vector, 0)
            }
            _ => Some(()),
        }
    }

    fn legacy(&mut self, start: usize, head: usize, is_apple: bool) -> Option<()> {
        let at = start + head;
        // The two flavors have the kind and the flags the other way round.
        match (
            self.number(start + head - if is_apple { 3 } else { 2 }, 1),
            is_apple,
        ) {
            (0, _) => self.pairs(at, 2),
            (1, true) => self.machine(at, 1, LEGACY).map(drop),
            (2, _) => self.grid(start, head, LEGACY),
            (3, true) => {
                self.has(at, 6)?;
                let glyphs = self.number(at, 2);
                let [values, left, right] = [2, 3, 4].map(|field| self.number(at + field, 1));
                self.has(at + 6, values * 2 + glyphs * 2 + left * right)
            }
            _ => Some(()),
        }
    }
}

pub fn has_morx(bytes: &[u8], glyphs: usize) -> bool {
    Check::new(bytes, glyphs).rewriting(EXTENDED).is_some()
}

pub fn has_mort(bytes: &[u8], glyphs: usize) -> bool {
    Check::new(bytes, glyphs).rewriting(LEGACY).is_some()
}

pub fn has_kerx(bytes: &[u8], glyphs: usize) -> bool {
    let mut check = Check::new(bytes, glyphs);
    let mut is_sound = || {
        check.has(0, 8)?;
        let [version, count] = [(0, 2), (4, 4)].map(|(at, size)| check.number(at, size));
        if version < 2 {
            return None;
        }
        let end = check.placing(8, count, 12, (0, 4), Check::placement)?;
        if version >= 3 {
            check.coverage(end, count)?;
        }
        Some(())
    };
    is_sound().is_some()
}

pub fn has_kern(bytes: &[u8], glyphs: usize) -> bool {
    let mut check = Check::new(bytes, glyphs);
    let mut is_sound = || {
        check.has(0, 4)?;
        match check.number(0, 2) {
            0 => {
                let count = check.number(2, 2);
                let subtable = |check: &mut Check, at| check.legacy(at, 6, false);
                check.placing(4, count, 6, (2, 2), subtable)?;
            }
            1 => {
                check.has(0, 8)?;
                let count = check.number(4, 4);
                let subtable = |check: &mut Check, at| check.legacy(at, 8, true);
                check.placing(8, count, 8, (0, 4), subtable)?;
            }
            _ => {}
        }
        Some(())
    };
    is_sound().is_some()
}

/// Whether names of languages can be read.
pub fn has_ltag(bytes: &[u8], glyphs: usize) -> bool {
    let mut check = Check::new(bytes, glyphs);
    let mut is_sound = || {
        check.has(0, 12)?;
        let count = check.number(8, 4);
        check.has(12, count * 4)?;
        let mut names = (0..count).map(|i| 12 + i * 4);
        names.try_for_each(|at| check.has(check.number(at, 2), check.number(at + 2, 2)))?;
        (check.number(0, 4) >= 1).then_some(())
    };
    is_sound().is_some()
}

/// Whether one direction's tracking can be read.
pub fn has_tracks(bytes: &[u8], at: usize) -> bool {
    let mut check = Check::new(bytes, 0);
    let mut is_sound = || {
        check.has(at, 8)?;
        let [tracks, sizes, sizes_at] =
            [(0, 2), (2, 2), (4, 4)].map(|(field, size)| check.number(at + field, size));
        check.has(sizes_at, sizes * 4)?;
        check.has(at + 8, tracks * 8)?;
        (0..tracks).try_for_each(|i| check.has(check.number(at + 14 + i * 8, 2), sizes * 2))
    };
    is_sound().is_some()
}

pub fn has_ankr(bytes: &[u8], glyphs: usize) -> bool {
    let mut check = Check::new(bytes, glyphs);
    let mut is_sound = || {
        check.has(0, 12)?;
        let [version, lookup, points] =
            [(0, 2), (4, 4), (8, 4)].map(|(at, size)| check.number(at, size));
        if version != 0 {
            return None;
        }
        check.has(points, 0)?;
        check.lookup(lookup, Values::Lists(points))
    };
    is_sound().is_some()
}

/// A table of a font, if it holds together.
pub fn table<'a>(
    font: &FontRef<'a>,
    tag: &[u8; 4],
    is_sound: impl Fn(&[u8], usize) -> bool,
) -> Option<FontData<'a>> {
    let glyphs = font.maxp().map_or(0, |maxp| maxp.num_glyphs() as usize);
    let data = font.table_data(Tag::new(tag));
    data.filter(|data| is_sound(data.as_bytes(), glyphs))
}
