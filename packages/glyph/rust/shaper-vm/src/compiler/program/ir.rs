//! Reads the front end's words back as tables over glyphs.

use crate::compiler::{refuse, Result};
use crate::format::*;
use crate::program::wire::Kind;
use std::collections::BTreeMap;

#[derive(Clone, Copy)]
pub struct Ir<'a>(pub &'a [u16]);

/// `n (tag, offset)…`
type Tagged = Vec<(u32, usize)>;

/// Glyphs in a set, one bit each.
#[derive(Clone, PartialEq, Eq, Hash, Default, Debug)]
pub struct Set(pub Vec<u64>);

impl Set {
    pub fn insert(&mut self, g: u16) {
        let word = g as usize / 64;
        if self.0.len() <= word {
            self.0.resize(word + 1, 0);
        }
        self.0[word] |= 1 << (g % 64);
    }
    pub fn has(&self, g: u16) -> bool {
        self.0
            .get(g as usize / 64)
            .is_some_and(|w| w >> (g % 64) & 1 != 0)
    }
    pub fn of(glyphs: impl IntoIterator<Item = u16>) -> Self {
        let mut set = Self::default();
        glyphs.into_iter().for_each(|g| set.insert(g));
        set
    }
}

#[derive(Clone, Debug)]
pub enum Action {
    /// (sequence index, lookup)…
    Lookups(Vec<(u16, u16)>),
    Ligate(u16),
}

#[derive(Clone, Debug)]
pub struct Rule {
    pub kind: Kind,
    /// Rules compared together, in order.
    pub set: usize,
    pub start: Set,
    /// Input after the first glyph, lookahead, and backtrack from the nearest glyph out.
    pub input: Vec<Set>,
    pub ahead: Vec<Set>,
    pub back: Vec<Set>,
    /// Second glyphs whose mismatch marks, for `LigatureFiltered`.
    pub seconds: Set,
    pub action: Action,
}

pub type Value = [i16; 4];

pub enum PairTable {
    Glyphs(BTreeMap<u16, BTreeMap<u16, (Value, Value)>>),
    Classes {
        rows: BTreeMap<u16, u16>,
        columns: BTreeMap<u16, u16>,
        /// By row, then column.
        cells: Vec<Vec<(Value, Value)>>,
    },
}

pub struct Marks {
    /// Class and anchor.
    pub marks: BTreeMap<u16, (u16, (i16, i16))>,
    /// Anchors by class.
    pub bases: BTreeMap<u16, Vec<Option<(i16, i16)>>>,
}

pub enum Work {
    Single(BTreeMap<u16, u16>),
    Alternate(BTreeMap<u16, Vec<u16>>),
    Match(Vec<Rule>),
    Position(BTreeMap<u16, Value>),
    /// Subtables, and whether each moves past the second glyph.
    Pair(Vec<(PairTable, bool)>),
    MarkBase(Vec<Marks>),
    MarkMark(Vec<Marks>),
}

pub struct Lookup {
    pub props: u32,
    pub work: Work,
}

impl<'a> Ir<'a> {
    pub fn w(self, at: usize) -> u16 {
        self.0.get(at).copied().unwrap_or(0)
    }
    pub fn d(self, at: usize) -> usize {
        self.w(at) as usize | (self.w(at + 1) as usize) << 16
    }
    pub fn section(self, index: usize) -> usize {
        self.d(H_SECTIONS + index * 2)
    }
    pub fn words(self, at: usize, n: usize) -> &'a [u16] {
        &self.0[at..at + n]
    }
    pub fn glyphs(self) -> u16 {
        self.w(H_NUM_GLYPHS)
    }

    pub fn map(self, at: usize) -> BTreeMap<u16, u16> {
        let (kind, first, len) = (self.w(at), self.w(at + 1), self.w(at + 2));
        let n = first as usize;
        let mut map = BTreeMap::new();
        match kind {
            M_DENSE8 => {
                for i in 0..len {
                    let v = self.w(at + 3 + i as usize / 2) >> (i % 2 * 8) & 0xFF;
                    if v != 0xFF {
                        map.insert(first + i, v);
                    }
                }
            }
            M_DENSE16 => {
                for i in 0..len {
                    let v = self.w(at + 3 + i as usize);
                    if v != MISS {
                        map.insert(first + i, v);
                    }
                }
            }
            M_BITS => {
                for i in 0..len {
                    if self.w(at + 3 + i as usize / 16) >> (i % 16) & 1 != 0 {
                        map.insert(first + i, 0);
                    }
                }
            }
            M_CONST | M_STEP => {
                for i in 0..n {
                    let start = self.w(at + 2 + i);
                    for g in start..=self.w(at + 2 + n + i) {
                        let step = if kind == M_STEP { g - start } else { 0 };
                        map.insert(g, self.w(at + 2 + n * 2 + i).wrapping_add(step));
                    }
                }
            }
            M_LIST => {
                for i in 0..n {
                    map.insert(self.w(at + 2 + i), i as u16);
                }
            }
            _ => {}
        }
        map
    }

    pub fn set(self, at: usize) -> Set {
        Set::of(self.map(at).into_keys())
    }

    pub fn tagged(self, at: usize) -> Tagged {
        (0..self.w(at) as usize)
            .map(|i| (self.d(at + 1 + i * 4) as u32, self.d(at + 3 + i * 4)))
            .collect()
    }

    /// Class bits and attachment class by glyph.
    pub fn props(self) -> BTreeMap<u16, u16> {
        let gdef = self.section(S_GDEF);
        let map = self.map(self.d(gdef)).into_iter();
        map.map(|(g, i)| (g, self.w(gdef + 4 + i as usize)))
            .collect()
    }

    pub fn mark_set(self, index: u32) -> Set {
        let sets = self.d(self.section(S_GDEF) + 2);
        if index < self.w(sets) as u32 {
            self.set(self.d(sets + 1 + index as usize * 2))
        } else {
            Set::default()
        }
    }

    /// Lookups of GSUB or GPOS, absent ones left out.
    pub fn lookups(self, table: usize) -> Result<BTreeMap<u16, Lookup>> {
        let at = self.d(self.section(table) + 4);
        let mut lookups = BTreeMap::new();
        for i in 0..self.w(at) {
            let record = self.d(at + 1 + i as usize * 2);
            if record != 0 {
                lookups.insert(i, self.lookup(record)?);
            }
        }
        Ok(lookups)
    }

    fn lookup(self, record: usize) -> Result<Lookup> {
        // Subtables by the glyphs they apply to, in the order the lookup lists them. A subtable's
        // offset does not tell the order, so it is recovered from the lists.
        let lists_at = self.d(record + L_LISTS);
        let mut covers: BTreeMap<usize, Set> = BTreeMap::new();
        let mut lists: Vec<Vec<usize>> = Vec::new();
        for (g, list) in self.map(self.d(record + L_DISPATCH)) {
            let at = lists_at + list as usize;
            let mut list: Vec<usize> = (0..self.w(at) as usize)
                .map(|i| self.d(at + 1 + i * 2))
                .collect();
            // Trying an equal subtable again changes nothing.
            let mut seen = Vec::new();
            list.retain(|at| {
                !seen.contains(at) && {
                    seen.push(*at);
                    true
                }
            });
            for at in &list {
                covers.entry(*at).or_default().insert(g);
            }
            if !lists.contains(&list) {
                lists.push(list);
            }
        }
        let order = merge_orders(&lists)?;
        let mut work: Option<Work> = None;
        for (index, at) in order.iter().enumerate() {
            self.subtable(*at, index, &covers[at], &mut work)?;
        }
        if self.w(record + L_REVERSE) != 0 {
            return refuse("a reverse chaining lookup");
        }
        Ok(Lookup {
            props: self.d(record) as u32,
            work: work.unwrap_or(Work::Single(BTreeMap::new())),
        })
    }

    fn value(self, at: usize, format: u16) -> Result<Value> {
        let mut value = [0; 4];
        let mut at = at;
        for bit in 0..8 {
            if format >> bit & 1 != 0 {
                if bit >= 4 {
                    return refuse("a positioning value that varies");
                }
                value[bit] = self.w(at) as i16;
                at += 1;
            }
        }
        Ok(value)
    }

    fn anchor(self, index: u16) -> Result<Option<(i16, i16)>> {
        if index == 0 {
            return Ok(None);
        }
        let pool = self.section(S_ANCHORS);
        if self.w(pool) != 2 {
            return refuse("an attachment point that varies");
        }
        let at = pool + 1 + (index as usize - 1) * 2;
        Ok(Some((self.w(at) as i16, self.w(at + 1) as i16)))
    }

    fn subtable(self, at: usize, index: usize, cover: &Set, work: &mut Option<Work>) -> Result<()> {
        macro_rules! part {
            ($kind:ident, $new:expr) => {
                match work.get_or_insert_with(|| Work::$kind($new)) {
                    Work::$kind(part) => part,
                    _ => return refuse("a lookup of mixed kinds"),
                }
            };
        }
        let covered = || (0..self.glyphs()).filter(|g| cover.has(*g));
        match self.w(at) {
            OP_SINGLE_DELTA => {
                let map = part!(Single, BTreeMap::new());
                for g in covered() {
                    map.entry(g).or_insert(g.wrapping_add(self.w(at + 1)));
                }
            }
            OP_SINGLE_MAP => {
                let map = part!(Single, BTreeMap::new());
                for (g, s) in self.map(self.d(at + 1)) {
                    map.entry(g).or_insert(s);
                }
            }
            OP_ALTERNATE => {
                let map = part!(Alternate, BTreeMap::new());
                if index != 0 {
                    return refuse("alternates in several subtables");
                }
                for (g, i) in self.map(self.d(at + 1)) {
                    let set = self.d(at + 3 + i as usize * 2);
                    map.insert(g, self.words(set + 1, self.w(set) as usize).to_vec());
                }
            }
            OP_LIGATURE => {
                let rules = part!(Match, Vec::new());
                let digest = Digest(self.words(at + 3, 12));
                let seconds = Set::of((0..self.glyphs()).filter(|g| digest.may_have(*g)));
                for (g, i) in self.map(self.d(at + 1)) {
                    let mut p = self.d(at + 15 + i as usize * 2);
                    let count = self.w(p);
                    p += 1;
                    let set = rules.last().map_or(0, |r: &Rule| r.set + 1);
                    for _ in 0..count {
                        let n = self.w(p + 1) as usize;
                        let input = self.words(p + 2, n).iter();
                        rules.push(Rule {
                            kind: if count > 1 {
                                Kind::LigatureFiltered
                            } else {
                                Kind::Ligature
                            },
                            set,
                            start: Set::of([g]),
                            input: input.map(|g| Set::of([*g])).collect(),
                            ahead: Vec::new(),
                            back: Vec::new(),
                            seconds: seconds.clone(),
                            action: Action::Ligate(self.w(p)),
                        });
                        p += 2 + n;
                    }
                }
            }
            op @ (OP_CONTEXT | OP_CHAIN) => {
                let rules = part!(Match, Vec::new());
                self.context(at, op, cover, rules);
            }
            OP_SINGLE_POS => {
                let map = part!(Position, BTreeMap::new());
                let format = self.w(at + 1);
                for (g, i) in self.map(self.d(at + 2)) {
                    let at = at + 4 + i as usize * format.count_ones() as usize;
                    let value = self.value(at, format)?;
                    map.entry(g).or_insert(value);
                }
            }
            op @ (OP_PAIR_GLYPH | OP_PAIR_CLASS) => {
                let tables = part!(Pair, Vec::new());
                let (f1, f2) = (self.w(at + 1), self.w(at + 2));
                let has2 = self.w(at + 3) != 0;
                let size1 = f1.count_ones() as usize;
                let size = size1 + f2.count_ones() as usize;
                let cell = |at| Ok((self.value(at, f1)?, self.value(at + size1, f2)?));
                let table = if op == OP_PAIR_GLYPH {
                    let mut firsts = BTreeMap::new();
                    for (g, i) in self.map(self.d(at + 4)) {
                        let set = self.d(at + 6 + i as usize * 2);
                        let n = self.w(set) as usize;
                        let mut seconds = BTreeMap::new();
                        for (i, g) in self.words(set + 1, n).iter().enumerate() {
                            seconds.insert(*g, cell(set + 1 + n + i * size)?);
                        }
                        firsts.insert(g, seconds);
                    }
                    // A first glyph without a set is examined all the same.
                    covered().for_each(|g| {
                        firsts.entry(g).or_default();
                    });
                    PairTable::Glyphs(firsts)
                } else {
                    let rows = self.map(self.d(at + 4));
                    let columns = self.map(self.d(at + 6));
                    let n = self.w(at + 8) as usize;
                    let count = rows.values().max().map_or(0, |r| *r as usize + 1);
                    let cells = (0..count)
                        .map(|r| (0..n).map(|c| cell(at + 9 + (r * n + c) * size)).collect())
                        .collect::<Result<_>>()?;
                    PairTable::Classes {
                        rows,
                        columns,
                        cells,
                    }
                };
                tables.push((table, has2));
            }
            OP_MARK_BASE => part!(MarkBase, Vec::new()).push(self.marks(at)?),
            OP_MARK_MARK => part!(MarkMark, Vec::new()).push(self.marks(at)?),
            OP_MULTIPLE => return refuse("a multiple substitution"),
            OP_REVERSE => return refuse("a reverse chaining substitution"),
            OP_CURSIVE => return refuse("cursive attachment"),
            OP_MARK_LIG => return refuse("mark to ligature attachment"),
            op => return refuse(format!("an unknown operation {op}")),
        }
        Ok(())
    }

    fn marks(self, at: usize) -> Result<Marks> {
        let classes = self.w(at + 5) as usize;
        let mut marks = BTreeMap::new();
        for (g, i) in self.map(self.d(at + 1)) {
            let record = self.d(at + 6) + i as usize * 2;
            let class = self.w(record);
            // Neither a class past the table nor an absent anchor attaches or marks anything.
            if let Some(anchor) = self.anchor(self.w(record + 1))? {
                if (class as usize) < classes {
                    marks.insert(g, (class, anchor));
                    continue;
                }
            }
            marks.insert(g, (u16::MAX, (0, 0)));
        }
        let mut bases = BTreeMap::new();
        for (g, i) in self.map(self.d(at + 3)) {
            let row = self.d(at + 8) + i as usize * classes;
            let anchors = (0..classes).map(|c| self.anchor(self.w(row + c)));
            bases.insert(g, anchors.collect::<Result<_>>()?);
        }
        Ok(Marks { marks, bases })
    }

    fn context(self, at: usize, op: u16, cover: &Set, rules: &mut Vec<Rule>) {
        let mode = self.w(at + 1);
        // Glyphs whose class is the value; every other mode names its glyphs directly.
        let mut classes: BTreeMap<(usize, u16), Set> = BTreeMap::new();
        let mut set_of = |field: usize, value: u16| -> Set {
            let table = self.d(at + field);
            match mode {
                MODE_GLYPH => Set::of([value]),
                MODE_CLASS => classes
                    .entry((table, value))
                    .or_insert_with(|| {
                        let map = self.map(table);
                        let class = |g: &u16| map.get(g).copied().unwrap_or(0) == value;
                        Set::of((0..self.glyphs()).filter(class))
                    })
                    .clone(),
                _ => self.set(self.d(table + value as usize * 2)),
            }
        };
        let map = self.d(at + 2);
        let starts: BTreeMap<u16, Set> = if map == 0 {
            [(0, cover.clone())].into()
        } else {
            let mut starts: BTreeMap<u16, Set> = BTreeMap::new();
            for (g, i) in self.map(map) {
                starts.entry(i).or_default().insert(g);
            }
            starts
        };
        for (index, start) in starts {
            let mut p = self.d(at + 10 + index as usize * 2);
            if p == 0 {
                continue;
            }
            let count = self.w(p);
            p += 1;
            let set = rules.last().map_or(0, |r| r.set + 1);
            for _ in 0..count {
                let head = self.w(p);
                p += 1;
                let mut n = [0, 4, 8, 12].map(|s| (head >> s & 15) as usize);
                if head == u16::MAX {
                    n = [0, 1, 2, 3].map(|i| self.w(p + i) as usize);
                    p += 4;
                }
                let mut take = |field: usize, n: usize| -> Vec<Set> {
                    let sets = (0..n).map(|i| set_of(field, self.w(p + i))).collect();
                    p += n;
                    sets
                };
                let back = take(6, n[0]);
                let input = take(4, n[1]);
                let ahead = take(8, n[2]);
                let records = (0..n[3]).map(|i| (self.w(p + i * 2), self.w(p + i * 2 + 1)));
                let records = records.collect();
                p += n[3] * 2;
                rules.push(Rule {
                    kind: match (op, mode) {
                        (OP_CONTEXT, MODE_COVERAGE) => Kind::Coverage,
                        (OP_CONTEXT, _) => Kind::Context,
                        _ if count > 4 => Kind::ChainFiltered,
                        _ => Kind::Chain,
                    },
                    set,
                    start: start.clone(),
                    input,
                    ahead,
                    back,
                    seconds: Set::default(),
                    action: Action::Lookups(records),
                });
            }
        }
    }
}

/// The one order that every list agrees with, earliest offset first where lists leave it open.
fn merge_orders(lists: &[Vec<usize>]) -> Result<Vec<usize>> {
    let mut lists: Vec<&[usize]> = lists.iter().map(|l| &l[..]).collect();
    let mut order = Vec::new();
    loop {
        lists.retain(|l| !l.is_empty());
        let free = |at: &usize| lists.iter().all(|l| !l[1..].contains(at));
        let Some(next) = lists.iter().map(|l| l[0]).filter(free).min() else {
            return if lists.is_empty() {
                Ok(order)
            } else {
                refuse("subtables in conflicting orders")
            };
        };
        order.push(next);
        for list in &mut lists {
            if list[0] == next {
                *list = &list[1..];
            }
        }
    }
}

/// HarfRust's three approximate filters over second glyphs, whose answer is visible in the flags.
struct Digest<'a>(&'a [u16]);

impl Digest<'_> {
    fn may_have(&self, g: u16) -> bool {
        [4, 0, 6].iter().zip(self.0.chunks(4)).all(|(shift, mask)| {
            let bit = (g as u32 >> shift & 63) as usize;
            mask[bit / 16] >> (bit % 16) & 1 != 0
        })
    }
}
