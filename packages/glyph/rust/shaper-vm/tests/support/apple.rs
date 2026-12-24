//! Apple's shaping tables made up at random, for the formats no font at hand has and the paths no
//! font takes. They are whole, unless `Maker::breaks` says otherwise, but their machines do
//! anything.

use super::Rng;

#[derive(Default, Clone)]
struct Bytes(Vec<u8>);

impl Bytes {
    fn u8(&mut self, v: u8) {
        self.0.push(v);
    }
    fn u16(&mut self, v: u16) {
        self.0.extend(v.to_be_bytes());
    }
    fn i16(&mut self, v: i16) {
        self.0.extend(v.to_be_bytes());
    }
    fn u32(&mut self, v: u32) {
        self.0.extend(v.to_be_bytes());
    }
    fn len(&self) -> u32 {
        self.0.len() as u32
    }
    /// Puts a part at the end and its place at `at`.
    fn link(&mut self, at: usize, from: u32, part: &Bytes) {
        self.align();
        let place = self.len() + from;
        self.0[at..at + 4].copy_from_slice(&place.to_be_bytes());
        self.0.extend(&part.0);
    }
    fn align(&mut self) {
        self.0.resize(self.0.len().next_multiple_of(4), 0);
    }
}

pub struct Maker<'a> {
    pub rng: &'a mut Rng,
    /// The glyphs of the texts, ascending.
    pub glyphs: &'a [u16],
    pub count: u16,
    /// Lists glyphs without a class with the one they have anyway. HarfBuzz goes by what is listed
    /// to leave out machines, though such glyphs can start them.
    pub lists_all: bool,
    /// Whether some subtable made so far puts glyphs in.
    pub inserts: bool,
}

pub type Tables = Vec<([u8; 4], Vec<u8>)>;

const END: u16 = 0xFFFF;

fn class_of(classes: &[(u16, u32)], glyph: u16) -> u16 {
    let class = classes.iter().find(|class| class.0 == glyph);
    class.map_or(1, |class| class.1 as u16)
}

impl Maker<'_> {
    /// The first and the last glyph that state tables of the older kind have a class for.
    fn listed(&self) -> (u16, u16) {
        let (first, last) = (self.glyphs[0], *self.glyphs.last().unwrap());
        if self.lists_all {
            // As much more as leaves the padding of what follows as it is.
            return (
                0,
                self.count - 1 + (last - first + 1).wrapping_sub(self.count) % 4,
            );
        }
        (first, last)
    }

    fn glyph(&mut self) -> u16 {
        *self.rng.pick(self.glyphs)
    }

    /// A value for most of the glyphs.
    fn some(&mut self, value: &mut dyn FnMut(&mut Rng) -> u32) -> Vec<(u16, u32)> {
        let glyphs = self.glyphs.iter();
        let mut some = Vec::new();
        for glyph in glyphs {
            if self.rng.chance(75) {
                some.push((*glyph, value(self.rng)));
            }
        }
        some
    }

    /// A lookup table in any of its formats, of values of 16 or 32 bits.
    fn lookup(&mut self, values: &[(u16, u32)], is_long: bool) -> Bytes {
        let mut out = Bytes::default();
        let put = |out: &mut Bytes, v: u32| {
            if is_long {
                out.u32(v)
            } else {
                out.u16(v as u16)
            }
        };
        let size = if is_long { 4 } else { 2 };
        let search = |out: &mut Bytes, unit: u16, count: u16| {
            let least = count.max(1).ilog2();
            let range = unit << least;
            for word in [
                unit,
                count,
                range,
                least as u16,
                unit * count - range.min(unit * count),
            ] {
                out.u16(word);
            }
        };
        let (Some(first), Some(last)) = (values.first(), values.last()) else {
            out.u16(6);
            search(&mut out, 2 + size, 0);
            return out;
        };
        let has_end = self.rng.chance(50);
        let of = |glyph: u16| values.iter().find(|v| v.0 == glyph).map_or(0, |v| v.1);
        let kind = *self.rng.pick(&[0, 2, 4, 6, 6, 8, 10]);
        match super::number("LOOKUP", kind) as u16 {
            0 => {
                out.u16(0);
                (0..self.count).for_each(|glyph| put(&mut out, of(glyph)));
            }
            2 => {
                out.u16(2);
                search(&mut out, 4 + size, values.len() as u16 + has_end as u16);
                for (glyph, value) in values {
                    out.u16(*glyph);
                    out.u16(*glyph);
                    put(&mut out, *value);
                }
                if has_end {
                    out.u16(END);
                    out.u16(END);
                    put(&mut out, 0);
                }
            }
            4 => {
                out.u16(4);
                let count = values.len() as u16 + has_end as u16;
                search(&mut out, 6, count);
                let start = 12 + count * 6;
                for (i, (glyph, _)) in values.iter().enumerate() {
                    out.u16(*glyph);
                    out.u16(*glyph);
                    out.u16(start + i as u16 * size);
                }
                if has_end {
                    let _ = [END, END, 0].map(|word| out.u16(word));
                }
                values.iter().for_each(|(_, value)| put(&mut out, *value));
            }
            6 => {
                out.u16(6);
                search(&mut out, 2 + size, values.len() as u16 + has_end as u16);
                for (glyph, value) in values {
                    out.u16(*glyph);
                    put(&mut out, *value);
                }
                if has_end {
                    out.u16(END);
                    put(&mut out, 0);
                }
            }
            kind => {
                out.u16(kind);
                if kind == 10 {
                    out.u16(size);
                }
                out.u16(first.0);
                out.u16(last.0 - first.0 + 1);
                // Format 8 has only small ones.
                let is_long = is_long && kind == 10;
                for glyph in first.0..=last.0 {
                    if is_long {
                        out.u32(of(glyph));
                    } else {
                        out.u16(of(glyph) as u16);
                    }
                }
            }
        }
        out
    }

    /// Where a machine goes: classes, cells and new states, the same for all kinds.
    fn machine(&mut self) -> (u32, u32, Vec<(u16, u32)>, Vec<u16>, usize) {
        let own = 1 + self.rng.below(3) as u32;
        let classes = 4 + own;
        let states = 2 + self.rng.below(4) as u32;
        let entries = 2 + self.rng.below(8);
        let of = self.some(&mut |rng| 4 + rng.below(own as usize) as u32);
        let cells = (0..classes * states).map(|_| self.rng.below(entries) as u16);
        let cells = cells.collect();
        (classes, states, of, cells, entries)
    }

    /// An extended state table with `more` places after its header for `parts`.
    fn extended(
        &mut self,
        entry: &mut dyn FnMut(&mut Self, u16) -> Vec<u16>,
        before: u32,
        parts: &[Bytes],
        words: &[u32],
    ) -> Bytes {
        let (classes, states, of, cells, count) = self.machine();
        let mut class_table = self.lookup(&of, false);
        if self.lists_all {
            // Arrays have a class for glyphs between, too: that of the end of the text. HarfBuzz
            // has no classes at all from the last format.
            let format = if of.is_empty() { 6 } else { class_table.0[1] };
            class_table = Bytes::default();
            let class = |g: u16| match of.binary_search_by_key(&g, |class| class.0) {
                _ if format == 10 => 1,
                Ok(at) => of[at].1 as u16,
                Err(at) => (format != 0 && (format != 8 || at % of.len() == 0)) as u16,
            };
            let classes = (0..self.count).map(class);
            let all = [8, 0, self.count].into_iter().chain(classes);
            all.for_each(|word| class_table.u16(word));
        }
        let mut array = Bytes::default();
        // The end of the text does nothing in the first state: a machine nothing starts may run
        // or not.
        array.u16(count as u16);
        cells[1..].iter().for_each(|cell| array.u16(*cell));
        let mut entries = Bytes::default();
        let mut size = 0;
        for _ in 0..count {
            let state = self.rng.below(states as usize) as u16;
            let words = entry(self, state);
            size = words.len();
            words.iter().for_each(|word| entries.u16(*word));
        }
        let nothing = [0, 0, END, END];
        nothing[..size].iter().for_each(|word| entries.u16(*word));
        let mut out = Bytes::default();
        out.u32(classes);
        (0..3 + parts.len()).for_each(|_| out.u32(0));
        words.iter().for_each(|word| out.u32(*word));
        for (i, part) in [&class_table, &array, &entries]
            .into_iter()
            .chain(parts)
            .enumerate()
        {
            out.link(4 + i * 4, before, part);
        }
        out
    }

    /// Stays, seldom, since a machine that often does seldom ends.
    fn stay(&mut self) -> u16 {
        if self.rng.chance(12) {
            0x4000
        } else {
            0
        }
    }

    fn bit(&mut self, bit: u16) -> u16 {
        if self.rng.chance(40) {
            bit
        } else {
            0
        }
    }

    fn rewriting(&mut self) -> (u32, Bytes) {
        let kind = super::number("MORX", *self.rng.pick(&[0u64, 1, 2, 4, 5])) as u32;
        self.inserts |= kind == 5;
        let body = match kind {
            0 => self.extended(
                &mut |m, state| {
                    let flags = m.bit(0x8000) | m.stay() | m.bit(0x2000);
                    vec![state, flags | m.rng.below(16) as u16]
                },
                0,
                &[],
                &[],
            ),
            1 => {
                let count = 1 + self.rng.below(3);
                let mut lists = Bytes::default();
                (0..count).for_each(|_| lists.u32(0));
                for i in 0..count {
                    let list = self.replacements();
                    lists.link(i * 4, 0, &list);
                }
                self.extended(
                    &mut |m, state| {
                        let flags = m.bit(0x8000) | m.stay();
                        let mut list = || {
                            if m.rng.chance(40) {
                                m.rng.below(count) as u16
                            } else {
                                END
                            }
                        };
                        vec![state, flags, list(), list()]
                    },
                    0,
                    &[lists],
                    &[],
                )
            }
            2 => {
                let ligatures = 4;
                let mut actions = Bytes::default();
                let count = 6;
                for i in 0..count {
                    let mut action = 0;
                    if i + 1 == count || self.rng.chance(30) {
                        action |= 0x8000_0000;
                    }
                    if self.rng.chance(30) {
                        action |= 0x4000_0000;
                    }
                    // Components are listed by glyph from the first of the texts, or from that of
                    // a deleted glyph, which can start a ligature again.
                    let first = if self.rng.chance(15) {
                        END
                    } else {
                        self.glyphs[0]
                    };
                    let offset = -(first as i32) + self.rng.below(2) as i32;
                    actions.u32(action | offset as u32 & 0x3FFF_FFFF);
                }
                let mut components = Bytes::default();
                let last = *self.glyphs.last().unwrap();
                for _ in self.glyphs[0]..=last + 1 {
                    components.u16(self.rng.below(2) as u16);
                }
                let mut list = Bytes::default();
                (0..ligatures).for_each(|_| list.u16(self.glyph()));
                self.extended(
                    &mut |m, state| {
                        let flags = m.bit(0x8000) | m.stay() | m.bit(0x2000);
                        vec![state, flags, m.rng.below(count) as u16]
                    },
                    0,
                    &[actions, components, list],
                    &[],
                )
            }
            4 => self.replacements(),
            _ => {
                let mut glyphs = Bytes::default();
                (0..8).for_each(|_| glyphs.u16(self.glyph()));
                self.extended(
                    &mut |m, state| [vec![state], m.insertion()].concat(),
                    0,
                    &[glyphs],
                    &[],
                )
            }
        };
        (kind, body)
    }

    /// A state table of the older kind, which counts by bytes, with `parts` after it. An entry is
    /// told where they are.
    fn older(
        &mut self,
        size: u32,
        parts: &[Bytes],
        entry: &mut dyn FnMut(&mut Self, &[u32]) -> Vec<u16>,
    ) -> Bytes {
        let (classes, states, of, cells, count) = self.machine();
        let (first, last) = self.listed();
        let mut place = 8 + 2 * parts.len() as u32;
        // Lists come first, since the flags have no room for places far on.
        let places = parts.iter().map(|part| {
            let at = place.next_multiple_of(4);
            place = at + part.len();
            at
        });
        let places: Vec<u32> = places.collect();
        let class_at = place;
        let array_at = class_at + 4 + (last - first + 1) as u32;
        let entries_at = (array_at + classes * states).next_multiple_of(2);
        // It can start in a state that is not the first.
        let first_state = self.rng.below(2) as u32 * classes;
        let start = array_at + first_state;
        let mut out = Bytes::default();
        let head = [classes, class_at, start, entries_at];
        head.iter().chain(&places).for_each(|v| out.u16(*v as u16));
        for part in parts {
            out.align();
            out.0.extend(&part.0);
        }
        out.u16(first);
        out.u16(last - first + 1);
        for glyph in first..=last {
            out.u8(class_of(&of, glyph) as u8);
        }
        let mut cells: Vec<u8> = cells.iter().map(|cell| *cell as u8).collect();
        cells[first_state as usize] = count as u8;
        out.0.extend(&cells);
        out.0.resize(entries_at as usize, 0);
        for _ in 0..count {
            let state = self.rng.below(states as usize) as u32;
            out.u16((array_at + state * classes) as u16);
            let words = entry(self, &places);
            assert_eq!(words.len() as u32 * 2 + 2, size);
            words.iter().for_each(|word| out.u16(*word));
        }
        out.u16(start as u16);
        // Cells may lead past the last state when it starts in the second.
        (0..classes * 4).for_each(|_| out.u16(0));
        out
    }

    fn older_rewriting(&mut self) -> (u32, Bytes) {
        let kind = super::number("MORX", *self.rng.pick(&[0u64, 1, 2, 4, 5])) as u32;
        self.inserts |= kind == 5;
        let (first, last) = (self.glyphs[0], *self.glyphs.last().unwrap());
        let span = (last - first + 1) as u32;
        let body = match kind {
            0 => self.older(4, &[], &mut |m, _| {
                let flags = m.bit(0x8000) | m.stay() | m.bit(0x2000);
                vec![flags | m.rng.below(16) as u16]
            }),
            1 => {
                let count = 1 + self.rng.below(3);
                let mut lists = Bytes::default();
                for _ in 0..count {
                    let all = self.glyphs;
                    let new = self.some(&mut |rng| {
                        let is_gone = rng.chance(10);
                        if is_gone {
                            END as u32
                        } else {
                            *rng.pick(all) as u32
                        }
                    });
                    for glyph in first..=last {
                        let new = new.iter().find(|v| v.0 == glyph);
                        lists.u16(new.map_or(0, |v| v.1 as u16));
                    }
                }
                self.older(8, &[lists], &mut |m, places| {
                    let mut words = vec![m.bit(0x8000) | m.stay()];
                    for _ in 0..2 {
                        let list = places[0] / 2 + m.rng.below(count) as u32 * span;
                        let offset = (list as i32 - first as i32) as u16;
                        words.push(if m.rng.chance(40) { offset } else { 0 });
                    }
                    words
                })
            }
            2 => {
                // Places are the same in every such table: see `older`.
                let (count, from) = (6, 16);
                let components_at = from + count * 4;
                let ligatures_at = components_at + (span * 4).next_multiple_of(4);
                let mut actions = Bytes::default();
                for i in 0..count {
                    let is_last = i + 1 == count || self.rng.chance(40);
                    // The first list has steps, the second the places they are taken from.
                    let list = components_at / 2 + if is_last { span } else { 0 };
                    let offset = (list as i32 - first as i32) as u32 & 0x3FFF_FFFF;
                    actions.u32(offset | if is_last { 0x8000_0000 } else { 0 });
                }
                let mut components = Bytes::default();
                for base in [0, ligatures_at] {
                    (0..span)
                        .for_each(|_| components.u16((base + self.rng.below(4) as u32) as u16));
                }
                let mut ligatures = Bytes::default();
                (0..12).for_each(|_| ligatures.u16(self.glyph()));
                let parts = [actions, components, ligatures];
                self.older(4, &parts, &mut |m, places| {
                    assert_eq!(places, [from, components_at, ligatures_at]);
                    let flags = m.bit(0x8000) | m.stay();
                    let list = from + m.rng.below(count as usize) as u32 * 4;
                    vec![flags | if m.rng.chance(40) { list as u16 } else { 0 }]
                })
            }
            4 => self.replacements(),
            _ => {
                let mut glyphs = Bytes::default();
                (0..8).for_each(|_| glyphs.u16(self.glyph()));
                self.older(8, &[glyphs], &mut |m, _| m.insertion())
            }
        };
        (kind, body)
    }

    fn insertion(&mut self) -> Vec<u16> {
        let mut flags = self.bit(0x8000) | self.stay();
        let mut at = [END; 2];
        for (at, shift) in at.iter_mut().zip([5, 0]) {
            if self.rng.chance(35) {
                // Now and then some or all are missing.
                let range = if self.rng.chance(95) { 6 } else { 40 };
                *at = self.rng.below(range) as u16;
                flags |= (self.rng.below(3) as u16) << shift;
            }
        }
        flags |= self.bit(0x2000) | self.bit(0x1000) | self.bit(0x800) | self.bit(0x400);
        vec![flags, at[0], at[1]]
    }

    /// The names `FEATURES` counts, of which the last is one of no language.
    pub fn ltag(&mut self) -> Vec<u8> {
        let mut out = Bytes::default();
        let names = ["fa", "sr", "zh_Hant"];
        let _ = [1, 0, names.len() as u32].map(|word| out.u32(word));
        let mut at = 12 + names.len() * 4;
        for name in names {
            out.u16(at as u16);
            out.u16(name.len() as u16);
            at += name.len();
        }
        names.iter().for_each(|name| out.0.extend(name.bytes()));
        out.0
    }

    fn replacements(&mut self) -> Bytes {
        let all = self.glyphs;
        let values = self.some(&mut |rng| {
            let gone = rng.chance(10);
            if gone {
                END as u32
            } else {
                *rng.pick(all) as u32
            }
        });
        self.lookup(&values, false)
    }

    /// A chain of up to four subtables, some under a feature.
    pub fn morx(&mut self, is_old: bool) -> Vec<u8> {
        let mut out = Bytes::default();
        let _ = [2, 0].map(|word| out.u16(word));
        out.u32(1);
        let mut subtables = Bytes::default();
        let count = super::number("MADE_COUNT", 1 + self.rng.below(4) as u64) as u32;
        for i in 0..count {
            let (kind, mut body) = if is_old {
                self.older_rewriting()
            } else {
                self.rewriting()
            };
            body.align();
            let mut coverage = kind;
            for (bit, percent) in [(31, 10), (30, 20), (29, 20), (28, 20)] {
                if self.rng.chance(percent) {
                    coverage |= 1 << bit;
                }
            }
            if is_old {
                subtables.u16(8 + body.len() as u16);
                subtables.u16((coverage >> 16 | coverage & 0xFF) as u16);
            } else {
                subtables.u32(12 + body.len());
                subtables.u32(coverage);
            }
            subtables.u32(1 << i);
            subtables.0.extend(body.0);
        }
        let flags = self.rng.below(16) as u32 | 1;
        // Ligatures that are common, and what turns them off.
        let mut features = vec![(1, 2, 0b0110, !0), (1, 3, 0, !0b0110u32)];
        // Languages switch some too. The last is one the font has no name for.
        for setting in 1..=4 {
            if self.rng.chance(30) {
                let bit = 1 << self.rng.below(4);
                let turns_on = self.rng.chance(50);
                features.push(if turns_on {
                    (39, setting, bit, !0)
                } else {
                    (39, setting, 0, !bit)
                });
            }
        }
        let count = [features.len() as u32, count];
        let size = features.len() as u32 * 12 + subtables.len();
        out.u32(flags);
        if is_old {
            out.u32(12 + size);
            count.iter().for_each(|count| out.u16(*count as u16));
        } else {
            out.u32(16 + size);
            count.iter().for_each(|count| out.u32(*count));
        }
        for (kind, setting, on, off) in features {
            out.u16(kind);
            out.u16(setting);
            out.u32(on);
            out.u32(off);
        }
        out.0.extend(subtables.0);
        out.0
    }

    pub fn feat(&mut self) -> Vec<u8> {
        let mut out = Bytes::default();
        out.u32(0x10000);
        let _ = [1, 0, 0, 0].map(|word| out.u16(word));
        let _ = [1, 2].map(|word| out.u16(word));
        out.u32(24);
        let _ = [0, 256, 2, 256, 3, 257].map(|word| out.u16(word));
        out.0
    }

    fn distance(&mut self) -> i16 {
        self.rng.below(401) as i16 - 200
    }

    fn placing(&mut self, crosses: bool) -> (u32, Bytes) {
        let kind = super::number("KERX", *self.rng.pick(&[0u64, 1, 1, 2, 4, 4, 4, 6])) as u32;
        let body = match kind {
            0 => {
                let pairs = self.ordered_pairs();
                let mut out = Bytes::default();
                let count = pairs.len() as u32;
                let least = count.max(1).ilog2();
                let range = 6 << least;
                let shift = (count * 6).saturating_sub(range);
                let _ = [count, range, least, shift].map(|word| out.u32(word));
                for (left, right) in pairs {
                    out.u16(left);
                    out.u16(right);
                    out.i16(self.distance());
                }
                out
            }
            1 => {
                let mut values = Bytes::default();
                let count = 24;
                for i in 0..count {
                    let end = i + 1 == count || self.rng.chance(25);
                    if end {
                        values.u16(END);
                    } else if crosses && self.rng.chance(20) {
                        values.i16(-0x8000);
                    } else {
                        values.i16(self.distance());
                    }
                }
                self.extended(
                    &mut |m, state| {
                        let flags = m.bit(0x8000) | m.stay() | m.bit(0x2000);
                        let acts = m.rng.chance(40);
                        vec![
                            state,
                            flags,
                            if acts { m.rng.below(count) as u16 } else { END },
                        ]
                    },
                    0,
                    &[values],
                    &[],
                )
            }
            2 => {
                let (rows, columns) = (1 + self.rng.below(3) as u32, 1 + self.rng.below(3) as u32);
                let width = columns * 2;
                let mut array = Bytes::default();
                (0..rows * columns).for_each(|_| array.i16(self.distance()));
                let of = self.some(&mut |rng| rng.below(rows as usize) as u32 * width);
                let left = self.lookup(&of, false);
                let of = self.some(&mut |rng| rng.below(columns as usize) as u32 * 2);
                let right = self.lookup(&of, false);
                let mut out = Bytes::default();
                let _ = [width, 0, 0, 0].map(|word| out.u32(word));
                for (i, part) in [left, right, array].iter().enumerate() {
                    out.link(4 + i * 4, 12, part);
                }
                out
            }
            4 => {
                let how = self.rng.below(3) as u32;
                let mut data = Bytes::default();
                let count = 5;
                for _ in 0..count {
                    match how {
                        0 | 1 => (0..2).for_each(|_| data.u16(self.rng.below(4) as u16)),
                        _ => (0..4).for_each(|_| data.i16(self.distance())),
                    }
                }
                let mut out = self.extended(
                    &mut |m, state| {
                        let flags = m.bit(0x8000) | m.stay();
                        let acts = m.rng.chance(50);
                        vec![
                            state,
                            flags,
                            if acts { m.rng.below(count) as u16 } else { END },
                        ]
                    },
                    0,
                    &[],
                    &[0],
                );
                out.align();
                let word = how << 30 | out.len();
                out.0[16..20].copy_from_slice(&word.to_be_bytes());
                out.0.extend(data.0);
                out
            }
            _ => {
                let (rows, columns) = (1 + self.rng.below(3), 1 + self.rng.below(3));
                let is_long = self.rng.chance(50);
                let mut array = Bytes::default();
                for _ in 0..rows * columns {
                    let distance = self.distance();
                    if is_long {
                        array.u32(distance as i32 as u32);
                    } else {
                        array.i16(distance);
                    }
                }
                let of = self.some(&mut |rng| (rng.below(rows) * columns) as u32);
                let left = self.lookup(&of, is_long);
                let of = self.some(&mut |rng| rng.below(columns) as u32);
                let right = self.lookup(&of, is_long);
                let mut out = Bytes::default();
                out.u32(is_long as u32);
                out.u16(rows as u16);
                out.u16(columns as u16);
                (0..4).for_each(|_| out.u32(0));
                for (i, part) in [left, right, array].iter().enumerate() {
                    out.link(8 + i * 4, 12, part);
                }
                out
            }
        };
        (kind, body)
    }

    fn ordered_pairs(&mut self) -> Vec<(u16, u16)> {
        let all = self
            .glyphs
            .iter()
            .flat_map(|a| self.glyphs.iter().map(|b| (*a, *b)));
        let all: Vec<_> = all.collect();
        all.into_iter().filter(|_| self.rng.chance(40)).collect()
    }

    pub fn kerx(&mut self) -> Vec<u8> {
        let mut out = Bytes::default();
        let _ = [2, 0].map(|word| out.u16(word));
        let count = super::number("MADE_COUNT", 1 + self.rng.below(4) as u64) as u32;
        out.u32(count);
        for _ in 0..count {
            let crosses = self.rng.chance(35);
            let (kind, mut body) = self.placing(crosses);
            body.align();
            let mut coverage = kind | (crosses as u32) << 30;
            for (bit, percent) in [(31, 20), (29, 10), (28, 30)] {
                if self.rng.chance(percent) {
                    coverage |= 1 << bit;
                }
            }
            let _ = [12 + body.len(), coverage, 0].map(|word| out.u32(word));
            out.0.extend(body.0);
        }
        out.0
    }

    pub fn ankr(&mut self) -> Vec<u8> {
        let mut points = Bytes::default();
        let mut of = Vec::new();
        for glyph in self.glyphs {
            if self.rng.chance(75) {
                of.push((*glyph, points.len()));
                let count = self.rng.below(5) as u32;
                points.u32(count);
                (0..count * 2).for_each(|_| points.i16(self.distance()));
            }
        }
        let lookup = self.lookup(&of, false);
        let mut out = Bytes::default();
        out.u32(0);
        let _ = [0, 0].map(|word| out.u32(word));
        out.link(4, 0, &lookup);
        out.link(8, 0, &points);
        out.0
    }

    /// The older table, in the layout of Apple's.
    pub fn kern(&mut self) -> Vec<u8> {
        let mut out = Bytes::default();
        let count = super::number("MADE_COUNT", 1 + self.rng.below(4) as u64) as u32;
        let _ = [0x10000, count].map(|word| out.u32(word));
        for _ in 0..count {
            let crosses = self.rng.chance(35);
            let (kind, mut body) = self.old_placing(crosses);
            body.align();
            let mut coverage = kind | (crosses as u16) << 14;
            for (bit, percent) in [(15, 20), (13, 10)] {
                if self.rng.chance(percent) {
                    coverage |= 1 << bit;
                }
            }
            out.u32(8 + body.len());
            out.u16(coverage);
            out.u16(0);
            out.0.extend(body.0);
        }
        out.0
    }

    fn old_placing(&mut self, crosses: bool) -> (u16, Bytes) {
        let (first, last) = (self.glyphs[0], *self.glyphs.last().unwrap());
        let span = last - first + 1;
        let kind = super::number("KERN", *self.rng.pick(&[0u64, 1, 1, 1, 2, 3])) as u16;
        let mut out = Bytes::default();
        match kind {
            0 => {
                let pairs = self.ordered_pairs();
                let count = pairs.len() as u16;
                let least = count.max(1).ilog2();
                let range = 6 << least;
                let shift = (count * 6).saturating_sub(range);
                let _ = [count, range, least as u16, shift].map(|word| out.u16(word));
                for (left, right) in pairs {
                    out.u16(left);
                    out.u16(right);
                    out.i16(self.distance());
                }
            }
            1 => {
                let (first, last) = self.listed();
                let (classes, states, of, cells, count) = self.machine();
                let class_at = 10;
                let array_at = class_at + 4 + (last - first + 1) as u32;
                let entries_at = (array_at + classes * states).next_multiple_of(2);
                let values_at = entries_at + (count as u32 + 1) * 4;
                for word in [classes, class_at, array_at, entries_at, values_at] {
                    out.u16(word as u16);
                }
                out.u16(first);
                out.u16(last - first + 1);
                for glyph in first..=last {
                    out.u8(class_of(&of, glyph) as u8);
                }
                out.u8(count as u8);
                cells[1..].iter().for_each(|cell| out.u8(*cell as u8));
                out.0.resize(entries_at as usize, 0);
                let values = 12;
                for _ in 0..count {
                    let state = self.rng.below(states as usize) as u32;
                    out.u16((array_at + state * classes) as u16);
                    let mut flags = self.bit(0x8000) | self.stay();
                    if self.rng.chance(40) {
                        flags |= (values_at + self.rng.below(values) as u32 * 2) as u16;
                    }
                    out.u16(flags);
                }
                let _ = [array_at as u16, 0].map(|word| out.u16(word));
                for i in 0..values {
                    let value = if crosses && self.rng.chance(20) {
                        -0x8000
                    } else {
                        self.distance() & !1
                    };
                    // The last one ends its list, so that none goes on in the next subtable.
                    let ends = self.rng.chance(40) || i == values - 1;
                    out.i16(value | ends as i16);
                }
            }
            2 => {
                let (rows, columns) = (1 + self.rng.below(3) as u16, 1 + self.rng.below(3) as u16);
                let width = columns * 2;
                // Counted from the start of the subtable, whose header has eight bytes.
                let left_at = 16;
                let right_at = left_at + 4 + span * 2;
                let array_at = right_at + 4 + span * 2;
                let _ = [width, left_at, right_at, array_at].map(|word| out.u16(word));
                for side in 0..2 {
                    out.u16(first);
                    out.u16(span);
                    for _ in first..=last {
                        out.u16(if side == 0 {
                            array_at + self.rng.below(rows as usize) as u16 * width
                        } else {
                            self.rng.below(columns as usize) as u16 * 2
                        });
                    }
                }
                (0..rows * columns).for_each(|_| out.i16(self.distance()));
            }
            _ => {
                let (values, classes) = (4, 3);
                out.u16(last + 1);
                let _ = [values, classes, classes, 0].map(|v| out.u8(v));
                (0..values).for_each(|_| out.i16(self.distance()));
                for _ in 0..2 {
                    (0..=last).for_each(|_| out.u8(self.rng.below(classes as usize) as u8));
                }
                (0..classes * classes).for_each(|_| out.u8(self.rng.below(values as usize) as u8));
            }
        }
        (kind, out)
    }

    pub fn tables(&mut self) -> Tables {
        let mut all = Vec::new();
        if super::number("MADE", 1 + self.rng.below(3) as u64) & 1 != 0 {
            let is_old = super::number("MORT", self.rng.chance(30) as u64) != 0;
            let tag = if is_old { b"mort" } else { b"morx" };
            all.push((*tag, self.morx(is_old)));
            all.push((*b"feat", self.feat()));
            all.push((*b"ltag", self.ltag()));
        }
        if super::number("MADE", 2 << self.rng.below(2) as u64) & 2 != 0 {
            all.push((*b"kerx", self.kerx()));
            if self.rng.chance(85) {
                all.push((*b"ankr", self.ankr()));
            }
        } else if super::number("MADE", 4) & 4 != 0 {
            all.push((*b"kern", self.kern()));
        }
        all
    }
}
