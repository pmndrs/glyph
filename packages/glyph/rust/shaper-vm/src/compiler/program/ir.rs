//! Reads the front end's words back as tables over glyphs.

use crate::compiler::{lookups::nameable, refuse, Result};
use crate::format::*;
use crate::program::wire::Kind;
use crate::vm::set_digest::hb_set_digest_t;
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::rc::Rc;

/// A rule with more glyphs after its first never applies: HarfBuzz matches 64 at most.
const MOST_AFTER_FIRST: usize = 63;

#[derive(Clone, Copy)]
pub struct Ir<'a>(pub &'a [u16]);

/// `n (tag, offset)…`
type Tagged = Vec<(u32, usize)>;

/// Glyphs in a set, one bit each, in words from the first that has any. Rules share theirs.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Default, Debug)]
pub struct Set {
    first: usize,
    words: Rc<Vec<u64>>,
}

impl Set {
    fn new(first: usize, mut words: Vec<u64>) -> Self {
        // Equal sets are written alike.
        let end = words.iter().rposition(|w| *w != 0).map_or(0, |at| at + 1);
        words.truncate(end);
        let empty = words.iter().take_while(|w| **w == 0).count();
        words.drain(..empty);
        Self {
            first: if end == 0 { 0 } else { first + empty },
            words: Rc::new(words),
        }
    }
    fn word(&self, at: usize) -> u64 {
        let at = at.checked_sub(self.first);
        at.and_then(|at| self.words.get(at)).copied().unwrap_or(0)
    }
    fn end(&self) -> usize {
        self.first + self.words.len()
    }
    pub fn insert(&mut self, g: u16) {
        let at = g as usize / 64;
        if self.is_empty() {
            self.first = at;
        }
        let words = Rc::make_mut(&mut self.words);
        if at < self.first {
            words.splice(..0, vec![0; self.first - at]);
            self.first = at;
        }
        let at = at - self.first;
        words.resize(words.len().max(at + 1), 0);
        words[at] |= 1 << (g % 64);
    }
    pub fn has(&self, g: u16) -> bool {
        self.word(g as usize / 64) >> (g % 64) & 1 != 0
    }
    pub fn is_empty(&self) -> bool {
        self.words.is_empty()
    }
    pub fn of(glyphs: impl IntoIterator<Item = u16>) -> Self {
        let mut set = Self::default();
        glyphs.into_iter().for_each(|g| set.insert(g));
        set
    }
    pub fn union<'a>(sets: impl IntoIterator<Item = &'a Self>) -> Self {
        let mut all = Vec::new();
        for set in sets {
            if all.len() < set.end() {
                all.resize(set.end(), 0);
            }
            let own = all[set.first..].iter_mut();
            own.zip(&*set.words).for_each(|(a, b)| *a |= b);
        }
        Self::new(0, all)
    }
    pub fn minus(&self, other: &Self) -> Self {
        let words = (self.first..).zip(&*self.words);
        let left = words.map(|(at, word)| word & !other.word(at));
        Self::new(self.first, left.collect())
    }
    pub fn meets(&self, other: &Self) -> bool {
        let mut words = (self.first..).zip(&*self.words);
        words.any(|(at, word)| word & other.word(at) != 0)
    }
    pub fn glyphs(&self) -> impl Iterator<Item = u16> + '_ {
        let words = (self.first..).zip(&*self.words);
        words.flat_map(|(at, word)| {
            let bits = (0..64).filter(move |bit| word >> bit & 1 != 0);
            bits.map(move |bit| (at * 64 + bit) as u16)
        })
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

/// What a value says of each side, and the front end's rows of what is added away from the
/// default position. Row zero adds nothing.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Default, Debug)]
pub struct Value {
    pub sides: [i16; 4],
    pub rows: [u16; 4],
}

pub enum PairTable {
    Glyphs(BTreeMap<u16, BTreeMap<u16, (Value, Value)>>),
    Classes {
        rows: BTreeMap<u16, u16>,
        columns: BTreeMap<u16, u16>,
        /// By row, then column.
        cells: Vec<Vec<(Value, Value)>>,
    },
}

/// An attachment point, with rows as a value has them.
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub struct Point {
    pub at: [i16; 2],
    pub rows: [u16; 2],
}

pub struct Marks {
    pub classes: usize,
    /// Class and anchor.
    pub marks: BTreeMap<u16, (u16, Point)>,
    /// How many parts a base has, and the anchors of each by class. `None` attaches nothing.
    pub bases: BTreeMap<u16, Option<(u16, Vec<Option<Point>>)>>,
}

/// A substitution that looks at glyphs already past, run from the end.
pub struct Reverse {
    pub map: BTreeMap<u16, u16>,
    pub back: Vec<Set>,
    pub ahead: Vec<Set>,
}

pub enum Work {
    Single(BTreeMap<u16, u16>),
    Alternate(BTreeMap<u16, Vec<u16>>),
    Multiple(BTreeMap<u16, Vec<u16>>),
    Reverse(Vec<Reverse>),
    Match(Vec<Rule>),
    Position(BTreeMap<u16, Value>),
    /// Subtables, and whether each moves past the second glyph.
    Pair(Vec<(PairTable, bool)>),
    /// Entry and exit points.
    Cursive(Vec<BTreeMap<u16, [Option<Point>; 2]>>),
    MarkBase(Vec<Marks>),
    MarkLigature(Vec<Marks>),
    MarkMark(Vec<Marks>),
}

/// A subtable of the legacy kern table.
pub struct Kern {
    pub horizontal: bool,
    /// Whether it moves glyphs across the line.
    pub crosses: bool,
    /// Without one of these in the run nothing happens.
    pub first: Set,
    pub work: KernWork,
}

pub enum KernWork {
    /// The first number of each value is the whole kern.
    Pairs(Vec<(PairTable, bool)>),
    Machine {
        glyphs: BTreeMap<u16, u16>,
        classes: u16,
        /// By state, then class: next state, flags, and the values to pop glyphs for.
        entries: Vec<(u16, u16, Option<Vec<i16>>)>,
    },
}

pub struct Lookup {
    pub props: u32,
    /// Whether some glyph is in more than one subtable.
    pub overlaps: bool,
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

    /// The legacy kern table's subtables.
    pub fn kerns(self) -> Vec<Kern> {
        let at = self.section(S_KERN);
        let count = if at == 0 { 0 } else { self.w(at) as usize };
        (0..count)
            .map(|i| self.kern(self.d(at + 1 + i * 2)))
            .collect()
    }

    fn kern(self, at: usize) -> Kern {
        let head = self.w(at);
        let firsts = self.map(self.d(at + 2));
        let first = Set::of(firsts.keys().copied());
        let value = |v: u16| {
            let first = Value {
                sides: [v as i16, 0, 0, 0],
                ..Value::default()
            };
            (first, Value::default())
        };
        let work = match self.w(at + 1) {
            KERN_PAIRS => {
                let seconds = |i: u16| {
                    let set = self.d(at + 6 + i as usize * 2);
                    let n = self.w(set) as usize;
                    let pair = |i| (self.w(set + 1 + i), value(self.w(set + 1 + n + i)));
                    (0..n).map(pair).collect()
                };
                let firsts = firsts.into_iter().map(|(g, i)| (g, seconds(i)));
                KernWork::Pairs(vec![(PairTable::Glyphs(firsts.collect()), false)])
            }
            KERN_MATRIX => {
                // Column zero stands for glyphs without one.
                let columns = self.map(self.d(at + 4)).into_iter();
                let n = self.w(at + 6) as usize;
                let rows = firsts.values().max().map_or(0, |r| *r as usize + 1);
                let row = |r: usize| {
                    let cells = (0..n).map(|c| value(self.w(at + 7 + r * n + c)));
                    [value(0)].into_iter().chain(cells).collect()
                };
                let table = PairTable::Classes {
                    cells: (0..rows).map(row).collect(),
                    rows: firsts,
                    columns: columns.map(|(g, c)| (g, c + 1)).collect(),
                };
                KernWork::Pairs(vec![(table, false)])
            }
            _ => {
                let classes = self.w(at + 8) as usize;
                let mut entries = Vec::new();
                let mut states = 1;
                while entries.len() < states * classes {
                    let entry = at + 9 + entries.len() * 4;
                    let flags = self.w(entry + 1);
                    let next = self.w(entry);
                    if flags & KERN_ENTRY_INVALID == 0 {
                        states = states.max(next as usize + 1);
                    }
                    let values = self.d(entry + 2);
                    let values = (flags & KERN_ENTRY_VALUES != 0).then(|| {
                        let room = if values == 0 { 0 } else { self.w(values + 8) };
                        let values = self.words(values, room as usize).iter();
                        values.map(|v| *v as i16).collect()
                    });
                    entries.push((next, flags, values));
                }
                KernWork::Machine {
                    glyphs: self.map(self.d(at + 6)),
                    classes: classes as u16,
                    entries,
                }
            }
        };
        Kern {
            horizontal: head & KERN_HORIZONTAL != 0,
            crosses: head & KERN_CROSS_STREAM != 0,
            first,
            work,
        }
    }

    /// Class bits and attachment class by glyph.
    pub fn props(self) -> BTreeMap<u16, u16> {
        let gdef = self.section(S_GDEF);
        let map = self.map(self.d(gdef)).into_iter();
        map.map(|(g, i)| (g, self.w(gdef + 4 + i as usize)))
            .collect()
    }

    pub fn mark_set(self, index: u32) -> Option<Set> {
        let sets = self.d(self.section(S_GDEF) + 2);
        let has = sets != 0 && index < self.w(sets) as u32;
        has.then(|| self.set(self.d(sets + 1 + index as usize * 2)))
    }

    /// Lookups of GSUB or GPOS, absent ones left out.
    pub fn lookups(self, table: usize) -> Result<BTreeMap<u16, Lookup>> {
        let mut lookups = BTreeMap::new();
        if self.section(table) == 0 {
            return Ok(lookups);
        }
        let at = self.d(self.section(table) + 4);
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
        let mut glyphs: BTreeMap<u16, Vec<u16>> = BTreeMap::new();
        for (g, list) in self.map(self.d(record + L_DISPATCH)) {
            glyphs.entry(list).or_default().push(g);
        }
        let mut lists: Vec<Vec<usize>> = Vec::new();
        let mut known: HashSet<Vec<usize>> = HashSet::new();
        for (index, glyphs) in glyphs {
            let at = lists_at + self.d(lists_at + index as usize * 2);
            let mut list: Vec<usize> = (0..self.w(at) as usize)
                .map(|i| self.d(at + 1 + i * 2))
                .collect();
            // Trying an equal subtable again changes nothing.
            let mut seen = HashSet::new();
            list.retain(|at| seen.insert(*at));
            for at in &list {
                let cover = covers.entry(*at).or_default();
                glyphs.iter().for_each(|g| cover.insert(*g));
            }
            if known.insert(list.clone()) {
                lists.push(list);
            }
        }
        let order = merge_orders(&lists)?;
        let mut work: Option<Work> = None;
        for at in &order {
            self.subtable(*at, &covers[at], &mut work)?;
        }
        // A lookup without tables is one without rules, whichever table it is in.
        let work = work.unwrap_or(Work::Match(Vec::new()));
        if (self.w(record + L_REVERSE) != 0) != matches!(work, Work::Reverse(_)) {
            return refuse("a lookup whose direction is not that of its subtables");
        }
        Ok(Lookup {
            props: self.d(record) as u32,
            overlaps: lists.iter().any(|l| l.len() > 1),
            work,
        })
    }

    fn value(self, at: usize, format: u16) -> Value {
        let mut value = Value::default();
        let mut at = at;
        for bit in (0..8).filter(|bit| format >> bit & 1 != 0) {
            match bit {
                0..4 => value.sides[bit] = self.w(at) as i16,
                _ => value.rows[bit - 4] = self.w(at),
            }
            at += 1;
        }
        value
    }

    fn anchor(self, index: u16) -> Option<Point> {
        if index == 0 {
            return None;
        }
        let pool = self.section(S_ANCHORS);
        let size = self.w(pool) as usize;
        let at = pool + 1 + (index as usize - 1) * size;
        let varies = size == 4;
        Some(Point {
            at: [at, at + 1].map(|at| self.w(at) as i16),
            rows: [at + 2, at + 3].map(|at| if varies { self.w(at) } else { 0 }),
        })
    }

    fn subtable(self, at: usize, cover: &Set, work: &mut Option<Work>) -> Result<()> {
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
                    map.entry(g)
                        .or_insert(nameable(g.wrapping_add(self.w(at + 1)).into()));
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
                for (g, i) in self.map(self.d(at + 1)) {
                    let set = self.d(at + 3 + i as usize * 2);
                    let set = self.words(set + 1, self.w(set) as usize).to_vec();
                    // A choice past the end of one list is looked for at the same place in the
                    // next subtable's.
                    let list: &mut Vec<u16> = map.entry(g).or_default();
                    let have = list.len().min(set.len());
                    list.extend(&set[have..]);
                }
            }
            OP_MULTIPLE => {
                let map = part!(Multiple, BTreeMap::new());
                for (g, i) in self.map(self.d(at + 1)) {
                    let set = self.d(at + 3 + i as usize * 2);
                    let glyphs = || self.words(set + 1, self.w(set) as usize).to_vec();
                    map.entry(g).or_insert_with(glyphs);
                }
            }
            OP_REVERSE => {
                let rules = part!(Reverse, Vec::new());
                let (backs, aheads) = (self.w(at + 3) as usize, self.w(at + 4) as usize);
                let set = |i: usize| self.set(self.d(at + 5 + i * 2));
                rules.push(Reverse {
                    map: self.map(self.d(at + 1)),
                    back: (0..backs).map(set).collect(),
                    ahead: (backs..backs + aheads).map(set).collect(),
                });
            }
            OP_CURSIVE => {
                let tables = part!(Cursive, Vec::new());
                let mut table = BTreeMap::new();
                for (g, i) in self.map(self.d(at + 1)) {
                    let point = |side| self.anchor(self.w(at + 3 + i as usize * 2 + side));
                    table.insert(g, [point(0), point(1)]);
                }
                tables.push(table);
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
                        if n > MOST_AFTER_FIRST {
                            p += 2 + n;
                            continue;
                        }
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
                    let value = self.value(at, format);
                    map.entry(g).or_insert(value);
                }
            }
            op @ (OP_PAIR_GLYPH | OP_PAIR_CLASS) => {
                let tables = part!(Pair, Vec::new());
                let (f1, f2) = (self.w(at + 1), self.w(at + 2));
                let has2 = self.w(at + 3) != 0;
                let size1 = f1.count_ones() as usize;
                let size = size1 + f2.count_ones() as usize;
                let cell = |at| (self.value(at, f1), self.value(at + size1, f2));
                let table = if op == OP_PAIR_GLYPH {
                    let mut firsts = BTreeMap::new();
                    for (g, i) in self.map(self.d(at + 4)) {
                        let set = self.d(at + 6 + i as usize * 2);
                        let n = self.w(set) as usize;
                        let mut seconds = BTreeMap::new();
                        for (i, g) in self.words(set + 1, n).iter().enumerate() {
                            seconds.insert(*g, cell(set + 1 + n + i * size));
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
                        .collect();
                    PairTable::Classes {
                        rows,
                        columns,
                        cells,
                    }
                };
                tables.push((table, has2));
            }
            OP_MARK_BASE => part!(MarkBase, Vec::new()).push(self.marks(at, false)?),
            OP_MARK_LIG => part!(MarkLigature, Vec::new()).push(self.marks(at, true)?),
            OP_MARK_MARK => part!(MarkMark, Vec::new()).push(self.marks(at, false)?),
            op => return refuse(format!("an unknown operation {op}")),
        }
        Ok(())
    }

    fn marks(self, at: usize, ligatures: bool) -> Result<Marks> {
        let classes = self.w(at + 5) as usize;
        let mut marks = BTreeMap::new();
        for (g, i) in self.map(self.d(at + 1)) {
            let record = self.d(at + 6) + i as usize * 2;
            let class = self.w(record);
            // Neither a class past the table nor an absent anchor attaches or marks anything.
            if let Some(anchor) = self.anchor(self.w(record + 1)) {
                if (class as usize) < classes {
                    marks.insert(g, (class, anchor));
                    continue;
                }
            }
            marks.insert(g, (u16::MAX, Point::default()));
        }
        let mut bases = BTreeMap::new();
        for (g, i) in self.map(self.d(at + 3)) {
            let mut row = self.d(at + 8);
            let mut parts = 1;
            if ligatures {
                row = self.d(row + i as usize * 2);
                if row == 0 {
                    bases.insert(g, None);
                    continue;
                }
                parts = self.w(row);
                row += 1;
            } else {
                row += i as usize * classes;
            }
            let anchors = 0..parts as usize * classes;
            let anchors = anchors.map(|c| self.anchor(self.w(row + c)));
            bases.insert(g, Some((parts, anchors.collect())));
        }
        Ok(Marks {
            classes,
            marks,
            bases,
        })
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
                _ => classes
                    .entry((table, value))
                    .or_insert_with(|| self.set(self.d(table + value as usize * 2)))
                    .clone(),
            }
        };
        let map = self.d(at + 2);
        let starts: BTreeMap<u16, Set> = if map == 0 {
            [(0, cover.clone())].into()
        } else {
            let mut starts: BTreeMap<u16, Vec<u16>> = BTreeMap::new();
            for (g, i) in self.map(map) {
                starts.entry(i).or_default().push(g);
            }
            starts.into_iter().map(|(i, g)| (i, Set::of(g))).collect()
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
                if n[1] > MOST_AFTER_FIRST {
                    continue;
                }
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
    // What comes right after each, and how many come right before it.
    let mut after: BTreeMap<usize, BTreeSet<usize>> = BTreeMap::new();
    let mut before: BTreeMap<usize, usize> = BTreeMap::new();
    for list in lists {
        for at in list {
            before.entry(*at).or_default();
        }
        for pair in list.windows(2) {
            if after.entry(pair[0]).or_default().insert(pair[1]) {
                *before.entry(pair[1]).or_default() += 1;
            }
        }
    }
    let free = before.iter().filter(|(_, n)| **n == 0);
    let mut free: BTreeSet<usize> = free.map(|(at, _)| *at).collect();
    let mut order = Vec::with_capacity(before.len());
    while let Some(next) = free.pop_first() {
        order.push(next);
        for at in after.remove(&next).into_iter().flatten() {
            let left = before.get_mut(&at).expect("a listed subtable");
            *left -= 1;
            if *left == 0 {
                free.insert(at);
            }
        }
    }
    if order.len() < before.len() {
        return refuse("subtables in conflicting orders");
    }
    Ok(order)
}

/// HarfRust's three approximate filters over second glyphs, whose answer is visible in the flags.
/// Glyphs that HarfBuzz cannot tell from these by its digest of them, as far as a font has any.
pub fn alike(glyphs: impl IntoIterator<Item = u16>, count: u16) -> Set {
    let mut digest = hb_set_digest_t::new();
    glyphs.into_iter().for_each(|g| digest.add(g.into()));
    let words: Vec<_> = digest.to_words().collect();
    let digest = Digest(&words);
    Set::of((0..count).filter(|g| digest.may_have(*g)))
}

struct Digest<'a>(&'a [u16]);

impl Digest<'_> {
    fn may_have(&self, g: u16) -> bool {
        [4, 0, 6].iter().zip(self.0.chunks(4)).all(|(shift, mask)| {
            let bit = (g as u32 >> shift & 63) as usize;
            mask[bit / 16] >> (bit % 16) & 1 != 0
        })
    }
}
