//! Lowers a compiled font to a shaping program: see `crate::program`.

mod ir;
mod kern;
mod scripts;

use super::{refuse, Result};
use crate::format::*;
use crate::program::wire::*;
use ir::*;
use read_fonts::types::Tag;
use read_fonts::FontRef;
use scripts::Style;
use std::collections::{BTreeMap, BTreeSet, HashMap};

fn tag(t: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*t)
}

/// A stream of LEB128 numbers.
#[derive(Default)]
pub struct Out(Vec<u8>);

impl Out {
    pub fn num(&mut self, mut v: u32) {
        while v >= 128 {
            self.0.push(v as u8 | 128);
            v >>= 7;
        }
        self.0.push(v as u8);
    }
    pub fn signed(&mut self, v: i32) {
        self.num((v << 1 ^ v >> 31) as u32);
    }
    pub fn all(&mut self, values: impl IntoIterator<Item = u32>) {
        values.into_iter().for_each(|v| self.num(v));
    }
    /// Ascending values as gaps.
    pub fn ascending(&mut self, values: impl IntoIterator<Item = u32>) {
        let mut last = 0;
        for v in values {
            self.num(v - last);
            last = v;
        }
    }
    /// Any values as signed differences.
    pub fn deltas(&mut self, values: impl IntoIterator<Item = i32>) {
        let mut last = 0;
        for v in values {
            self.signed(v - last);
            last = v;
        }
    }
}

/// Interned values in order of first use.
pub struct Pool<T> {
    pub items: Vec<T>,
    index: HashMap<T, usize>,
}

impl<T: Clone + Eq + std::hash::Hash> Pool<T> {
    pub fn new() -> Self {
        Self {
            items: Vec::new(),
            index: HashMap::new(),
        }
    }
    pub fn add(&mut self, item: T) -> usize {
        *self.index.entry(item).or_insert_with_key(|item| {
            self.items.push(item.clone());
            self.items.len() - 1
        })
    }
}

/// The coarsest numbering in which glyphs told apart by any key differ. Glyph zero is class zero.
pub fn partition(glyphs: u16, keys: impl Fn(u16) -> Vec<u64>) -> (Vec<u16>, Vec<u16>) {
    let mut classes = Pool::new();
    let mut members = Vec::new();
    let of = (0..glyphs).map(|g| {
        let class = classes.add(keys(g));
        if class == members.len() {
            members.push(g);
        }
        class as u16
    });
    (of.collect(), members)
}

/// Glyphs in a set, or where the font does not class its glyphs, those in it as each kind of
/// glyph their character can make them.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Group(Vec<Set>);

/// Positions an operation has to visit: those of a `start` glyph before a `next` one, before one
/// that may be passed over, or last. `None` accepts any next glyph.
struct Trigger {
    start: Group,
    next: Option<Group>,
}

struct Lowering {
    /// One, or three where glyphs are what their characters make them.
    kinds: usize,
    sets: Pool<Group>,
    /// Operation numbers of GSUB and GPOS lookups.
    numbers: [HashMap<u16, u32>; 2],
}

fn union<'a>(sets: impl IntoIterator<Item = &'a Set>) -> Set {
    let mut all = Set::default();
    for set in sets {
        if all.0.len() < set.0.len() {
            all.0.resize(set.0.len(), 0);
        }
        all.0.iter_mut().zip(&set.0).for_each(|(a, b)| *a |= b);
    }
    all
}

fn minus(a: &Set, b: &Set) -> Set {
    let mut left = a.clone();
    left.0.iter_mut().zip(&b.0).for_each(|(a, b)| *a &= !b);
    left
}

impl Lowering {
    /// A set that does not depend on the kind of glyph.
    fn group(&self, set: &Set) -> Group {
        Group(vec![set.clone(); self.kinds])
    }

    fn add(&mut self, set: &Set) -> u32 {
        let group = self.group(set);
        self.sets.add(group) as u32
    }

    /// Glyphs a lookup with these flags passes over.
    fn ignored(&self, ir: Ir, props: &BTreeMap<u16, u16>, flags: u32) -> Group {
        let filter = (flags & 0x10 != 0).then(|| ir.mark_set(flags >> 16));
        if self.kinds == 1 {
            let skips = |(g, p): (&u16, &u16)| {
                let mark = p & 8 != 0;
                let skipped = *p as u32 & flags & 0xE != 0
                    || mark
                        && match &filter {
                            Some(filter) => !filter.has(*g),
                            None => flags & 0xFF00 != 0 && *p as u32 & 0xFF00 != flags & 0xFF00,
                        };
                skipped.then_some(*g)
            };
            return Group(vec![Set::of(props.iter().filter_map(skips))]);
        }
        let all = Set::of(0..ir.glyphs());
        let when = |on: bool| if on { all.clone() } else { Set::default() };
        let marks = match filter {
            Some(filter) if flags & 8 == 0 => minus(&all, &filter),
            // These marks have no attachment class to match.
            _ => when(flags & 0xFF08 != 0),
        };
        // In the order of `AS_BASE` and so on.
        Group(vec![when(flags & 2 != 0), marks, when(flags & 4 != 0)])
    }
}

/// Compiles one font face to a program.
///
/// Refuses a font with Apple's own shaping tables, which on Apple systems and in HarfBuzz go before
/// OpenType's: without them its text would be shaped, but wrongly.
pub fn compile(font: &FontRef, options: super::Options) -> Result<Vec<u8>> {
    for table in [b"morx", b"mort", b"kerx", b"trak"] {
        if font.table_data(Tag::new(table)).is_some() {
            return refuse("a font shaped by Apple Advanced Typography tables");
        }
    }
    // Boxes are written only where marks are placed by them.
    let options = super::Options {
        extents: true,
        ..options
    };
    lower(&super::compile(font, options)?)
}

/// Lowers the front end's words, which say nothing of tables it does not read.
pub fn lower(words: &[u16]) -> Result<Vec<u8>> {
    let ir = Ir(words);
    let props = ir.props();
    let glyphs = ir.glyphs();
    let tables = [ir.lookups(S_GSUB)?, ir.lookups(S_GPOS)?];
    let systems = systems(ir, &tables)?;
    let mut low = Lowering {
        kinds: if ir.w(H_FLAGS) & F_GLYPH_CLASSES != 0 {
            1
        } else {
            3
        },
        sets: Pool::new(),
        numbers: Default::default(),
    };
    for (kind, bit) in [(AS_MARK, 8), (AS_LIGATURE, 4), (AS_BASE, 2)] {
        // These have numbers of their own even when they are equal, most likely empty.
        low.sets.items.push(if low.kinds == 1 {
            let of = props.iter().filter(|p| p.1 & bit != 0);
            Group(vec![Set::of(of.map(|p| *p.0))])
        } else {
            let of = |k| if k == kind { glyphs } else { 0 };
            Group((0..3).map(|k| Set::of(0..of(k))).collect())
        });
    }

    // Lookups some feature or rule reaches, features first so that plans list small numbers.
    let mut order: Vec<(usize, u16)> = Vec::new();
    for (table, lookups) in tables.iter().enumerate() {
        let mut reach: Vec<u16> = systems.used[table].iter().copied().collect();
        let mut at = 0;
        while at < reach.len() {
            let Some(lookup) = lookups.get(&reach[at]) else {
                return refuse("a feature of an absent lookup");
            };
            at += 1;
            if let Work::Match(rules) = &lookup.work {
                for rule in rules {
                    let Action::Lookups(records) = &rule.action else {
                        continue;
                    };
                    for (_, lookup) in records {
                        if !lookups.contains_key(lookup) {
                            return refuse("a rule of an absent lookup");
                        }
                        if !reach.contains(lookup) {
                            reach.push(*lookup);
                        }
                    }
                }
            }
        }
        for lookup in reach {
            low.numbers[table].insert(lookup, order.len() as u32);
            order.push((table, lookup));
        }
    }
    acyclic(&tables, &order)?;

    let mut kerning = kern::Kerning::new(glyphs);
    let mut ops = Out::default();
    let mut triggers: Vec<Vec<Trigger>> = Vec::new();
    let kerns = ir.kerns();
    ops.num((order.len() + kerns.len()) as u32);
    for (table, index) in &order {
        let lookup = &tables[*table][index];
        let skip = low.ignored(ir, &props, lookup.props);
        let any = |set: Set| vec![(set, None)];
        let wanted;
        ops.num(match &lookup.work {
            Work::Single(_) => SINGLE,
            Work::Alternate(_) => ALTERNATE,
            Work::Match(_) => MATCH,
            Work::Position(_) => POSITION,
            Work::Multiple(_) => MULTIPLE,
            Work::Reverse(_) => REVERSE,
            Work::Pair(tables) if kern::adjusts_both(tables) => PAIR_BOTH,
            Work::Pair(_) => PAIR,
            Work::Cursive(_) => CURSIVE,
            Work::MarkLigature(_) => MARK_LIGATURE,
            Work::MarkBase(_) => MARK_BASE,
            Work::MarkMark(_) => MARK_MARK,
        } as u32);
        ops.num(low.sets.add(skip.clone()) as u32);
        match &lookup.work {
            Work::Single(map) => {
                wanted = any(Set::of(map.keys().copied()));
                ops.num(map.len() as u32);
                ops.ascending(map.keys().map(|g| *g as u32));
                ops.deltas(map.values().map(|g| *g as i32));
            }
            Work::Alternate(map) | Work::Multiple(map) => {
                wanted = any(Set::of(map.keys().copied()));
                ops.num(map.len() as u32);
                ops.ascending(map.keys().map(|g| *g as u32));
                // Lengths, which are the differences of the ends they are read back as.
                ops.all(map.values().map(|v| v.len() as u32));
                ops.deltas(map.values().flatten().map(|g| *g as i32));
            }
            Work::Position(map) => {
                wanted = any(Set::of(map.keys().copied()));
                ops.num(map.len() as u32);
                ops.ascending(map.keys().map(|g| *g as u32));
                ops.all(map.values().map(|v| kerning.values.add(*v) as u32));
            }
            Work::Pair(tables) => {
                wanted = vec![kerning.lower(tables, &mut ops)];
            }
            Work::Reverse(rules) => {
                wanted = any(Set::of(rules.iter().flat_map(|r| r.map.keys().copied())));
                ops.num(rules.len() as u32);
                for rule in rules {
                    ops.all([&rule.back, &rule.ahead].map(|sets| sets.len() as u32));
                    for set in rule.back.iter().chain(&rule.ahead) {
                        ops.num(low.add(set));
                    }
                    ops.num(rule.map.len() as u32);
                    ops.ascending(rule.map.keys().map(|g| *g as u32));
                    ops.deltas(rule.map.values().map(|g| *g as i32));
                }
            }
            Work::Cursive(tables) => {
                let entering = |t: &BTreeMap<u16, [Option<Point>; 2]>| {
                    let entering = t.iter().filter(|p| p.1[0].is_some());
                    entering.map(|p| *p.0).collect::<Vec<_>>()
                };
                wanted = any(Set::of(tables.iter().flat_map(entering)));
                // Whether the line is anchored at the last glyph.
                ops.num(lookup.props & 1);
                ops.num(tables.len() as u32);
                for table in tables {
                    ops.num(table.len() as u32);
                    ops.ascending(table.keys().map(|g| *g as u32));
                    for side in 0..2 {
                        points(&mut ops, table.values().map(|p| p[side]))?;
                    }
                }
            }
            Work::MarkBase(tables) | Work::MarkMark(tables) | Work::MarkLigature(tables) => {
                wanted = any(Set::of(tables.iter().flat_map(|t| t.marks.keys().copied())));
                if matches!(lookup.work, Work::MarkMark(_)) {
                    // Another mark is looked for past the marks filtered out only.
                    let filtered = low.ignored(ir, &props, lookup.props & !0xE);
                    ops.num(low.sets.add(filtered) as u32);
                }
                ops.num(tables.len() as u32);
                for table in tables {
                    marks(
                        &mut ops,
                        table,
                        matches!(lookup.work, Work::MarkLigature(_)),
                    )?;
                }
            }
            Work::Match(rules) => {
                wanted = rule_triggers(rules, glyphs);
                rules_out(&mut ops, rules, &mut low, *table)?;
            }
        }
        let wanted = wanted.into_iter().map(|(start, next)| {
            // A glyph the lookup passes over leaves the next one unknown.
            let next = next.map(|next| Group(skip.0.iter().map(|s| union([&next, s])).collect()));
            Trigger {
                start: Group(skip.0.iter().map(|s| minus(&start, s)).collect()),
                next,
            }
        });
        let starts = |t: &Trigger| t.start.0.iter().flat_map(|s| &s.0).any(|w| *w != 0);
        triggers.push(wanted.filter(starts).collect());
    }
    // Subtables of the kern table, each an operation that passes over marks.
    let marks = low.ignored(ir, &props, 8);
    for kern in &kerns {
        ops.num(match kern.work {
            KernWork::Pairs(_) => KERN,
            KernWork::Machine { .. } => KERN_STATES,
        } as u32);
        ops.num(low.sets.add(marks.clone()) as u32);
        ops.num(kern.crosses as u32);
        match &kern.work {
            KernWork::Pairs(tables) => {
                kerning.lower(tables, &mut ops);
            }
            KernWork::Machine {
                glyphs,
                classes,
                entries,
            } => {
                ops.num(glyphs.len() as u32);
                ops.ascending(glyphs.keys().map(|g| *g as u32));
                ops.all(glyphs.values().map(|c| *c as u32));
                ops.num(*classes as u32);
                ops.num(entries.len() as u32);
                ops.all(entries.iter().map(|e| e.0 as u32));
                ops.all(entries.iter().map(|e| e.1 as u32));
                for values in entries.iter().filter_map(|e| e.2.as_ref()) {
                    ops.num(values.len() as u32);
                    values.iter().for_each(|v| ops.signed(*v as i32));
                }
            }
        }
        triggers.push(vec![Trigger {
            start: low.group(&kern.first),
            next: None,
        }]);
    }

    // Glyph classes: one for every combination of sets, starts and nexts, and of rule starts.
    let mut keys: Vec<&Set> = low.sets.items.iter().flat_map(|g| &g.0).collect();
    for trigger in triggers.iter().flatten() {
        keys.extend(&trigger.start.0);
        keys.extend(trigger.next.iter().flat_map(|g| &g.0));
    }
    let mut starts: Vec<&Set> = Vec::new();
    for lookup in order.iter().map(|(table, index)| &tables[*table][index]) {
        if let Work::Match(rules) = &lookup.work {
            starts.extend(rules.iter().map(|r| &r.start));
        }
    }
    keys.extend(starts);
    keys.sort_by_key(|s| s.0.clone());
    keys.dedup();
    let (classes, members) = partition(glyphs, |g| {
        let mut bits = vec![0; keys.len().div_ceil(64)];
        for (i, key) in keys.iter().enumerate() {
            bits[i / 64] |= (key.has(g) as u64) << (i % 64);
        }
        bits
    });
    if members.len() * low.kinds > u16::MAX as usize {
        return refuse("more glyph classes than 16 bits number");
    }
    let members_len = members.len();
    let listed = |group: &Group| -> Vec<u32> {
        let of = |(kind, set): (usize, &Set)| {
            let members = members.iter().enumerate();
            let classes = members.filter(|(_, g)| set.has(**g)).map(|(c, _)| c);
            let classes = classes.map(|c| (kind * members_len + c) as u32);
            classes.collect::<Vec<_>>()
        };
        group.0.iter().enumerate().flat_map(of).collect()
    };

    let mut out = Out::default();
    out.all([
        crate::program::wire::VERSION,
        ir.w(H_UPEM) as u32,
        glyphs as u32,
        members.len() as u32,
        low.kinds as u32,
    ]);
    out.all(classes.iter().map(|c| *c as u32));
    metrics(ir, &mut out);
    extents(ir, &mut out)?;
    charmap(ir, &mut out)?;
    out.num(low.sets.items.len() as u32);
    for set in &low.sets.items {
        let set = listed(set);
        out.num(set.len() as u32);
        out.ascending(set);
    }
    kerning.write(&mut out);
    out.0.extend(ops.0);
    // Rules by the class they start at, written now that classes are known.
    for (table, index) in &order {
        if let Work::Match(rules) = &tables[*table][index].work {
            let mut sets: Vec<Vec<u32>> = vec![Vec::new(); members.len()];
            for rule in rules {
                for (class, g) in members.iter().enumerate() {
                    if rule.start.has(*g) && sets[class].last() != Some(&(rule.set as u32)) {
                        sets[class].push(rule.set as u32);
                    }
                }
            }
            let starting = sets.iter().enumerate().filter(|s| !s.1.is_empty());
            let starting: Vec<_> = starting.collect();
            out.num(starting.len() as u32);
            out.ascending(starting.iter().map(|s| s.0 as u32));
            let mut lists: Pool<Vec<u32>> = Pool::new();
            let ids: Vec<_> = starting
                .iter()
                .map(|s| lists.add(s.1.clone()) as u32)
                .collect();
            out.all(ids);
            out.num(lists.items.len() as u32);
            for list in &lists.items {
                out.num(list.len() as u32);
                out.ascending(list.iter().copied());
            }
        }
    }
    for wanted in &triggers {
        out.num(wanted.len() as u32);
        for trigger in wanted {
            let start = listed(&trigger.start);
            out.num(start.len() as u32);
            out.ascending(start);
            // Zero stands for any glyph; a trigger without a next glyph never comes here.
            let next = trigger.next.as_ref().map(&listed);
            out.num(next.as_ref().map_or(0, |n| n.len() as u32 + 1));
            out.ascending(next.unwrap_or_default());
        }
    }
    out.num(kerns.len() as u32);
    out.all(kerns.iter().map(|k| k.horizontal as u32));
    let has_states = ir.w(H_FLAGS) & F_KERN_MACHINE != 0;
    out.num(match (ir.section(S_KERN), has_states) {
        (0, _) => 0,
        (_, false) => HAS_KERN,
        (_, true) => HAS_KERN | HAS_KERN_STATES,
    });
    systems.write(&mut out, &low.numbers);
    Ok(out.0)
}

fn acyclic(tables: &[BTreeMap<u16, Lookup>; 2], order: &[(usize, u16)]) -> Result<()> {
    fn depth(lookups: &BTreeMap<u16, Lookup>, index: u16, above: usize) -> bool {
        let Work::Match(rules) = &lookups[&index].work else {
            return true;
        };
        let nested: BTreeSet<u16> = rules
            .iter()
            .flat_map(|r| match &r.action {
                Action::Lookups(records) => records.iter().map(|r| r.1).collect(),
                Action::Ligate(_) => Vec::new(),
            })
            .collect();
        above < 6 && nested.iter().all(|i| depth(lookups, *i, above + 1))
    }
    if order
        .iter()
        .all(|(table, index)| depth(&tables[*table], *index, 0))
    {
        Ok(())
    } else {
        refuse("rules nested more than six deep")
    }
}

/// Rules whose failure on the next glyph leaves no trace need no visit there.
fn rule_triggers(rules: &[Rule], glyphs: u16) -> Vec<(Set, Option<Set>)> {
    let next = |rule: &Rule| match rule.kind {
        Kind::Chain => rule.input.first().cloned(),
        Kind::LigatureFiltered => Some(rule.seconds.clone()),
        _ => None,
    };
    let always = union(rules.iter().filter(|r| next(r).is_none()).map(|r| &r.start));
    let some = union(rules.iter().filter(|r| next(r).is_some()).map(|r| &r.start));
    let nexts: Vec<Set> = rules.iter().filter_map(next).collect();
    let some = minus(&some, &always);
    let nexts = union(&nexts);
    let next = (nexts != Set::of(0..glyphs)).then_some(nexts);
    vec![(always, None), (some, next)]
}

/// Rule sets one after another; which of them a glyph starts is written with the classes.
fn rules_out(ops: &mut Out, rules: &[Rule], low: &mut Lowering, table: usize) -> Result<()> {
    let sets: Vec<&[Rule]> = rules.chunk_by(|a, b| a.set == b.set).collect();
    ops.num(sets.len() as u32);
    for (index, set) in sets.iter().enumerate() {
        if set[0].set != index {
            return refuse("an empty set of rules");
        }
        ops.num(set[0].kind as u32);
        if set[0].kind == Kind::LigatureFiltered {
            ops.num(low.add(&set[0].seconds));
        }
        ops.num(set.len() as u32);
        for rule in *set {
            if rule.input.len() > 63 {
                return refuse("a rule of more than 64 glyphs");
            }
            ops.all([&rule.input, &rule.ahead, &rule.back].map(|s| s.len() as u32));
            for operand in rule.input.iter().chain(&rule.ahead).chain(&rule.back) {
                ops.num(low.add(operand));
            }
            match &rule.action {
                Action::Ligate(glyph) => ops.num(*glyph as u32 * 2 + 1),
                Action::Lookups(records) => {
                    ops.num(records.len() as u32 * 2);
                    for (at, lookup) in records {
                        ops.num(*at as u32);
                        ops.num(low.numbers[table][lookup]);
                    }
                }
            }
        }
    }
    Ok(())
}

fn marks(ops: &mut Out, table: &Marks, has_parts: bool) -> Result<()> {
    ops.num(table.marks.len() as u32);
    ops.ascending(table.marks.keys().map(|g| *g as u32));
    let classes = table.classes as u32;
    ops.num(classes);
    // The class count stands for a mark that never attaches.
    ops.all(table.marks.values().map(|m| (m.0 as u32).min(classes)));
    ops.deltas(table.marks.values().map(|m| m.1 .0 as i32));
    ops.deltas(table.marks.values().map(|m| m.1 .1 as i32));
    ops.num(table.bases.len() as u32);
    ops.ascending(table.bases.keys().map(|g| *g as u32));
    if has_parts {
        // One more than the parts there are, zero for a base that attaches nothing.
        let parts = |b: &Option<(u16, _)>| b.as_ref().map_or(0, |b| b.0 as u32 + 1);
        if table.bases.values().any(|b| parts(b) > 255) {
            return refuse("a ligature of more than 254 parts");
        }
        ops.all(table.bases.values().map(parts));
    }
    points(
        ops,
        table.bases.values().flatten().flat_map(|b| &b.1).copied(),
    )
}

/// Which points there are, and then where.
fn points(ops: &mut Out, points: impl Iterator<Item = Option<Point>> + Clone) -> Result<()> {
    let some = || points.clone().flatten();
    if some().any(|p| p == (i16::MIN, i16::MIN)) {
        return refuse("an attachment point at the corner that stands for none");
    }
    ops.all(points.clone().map(|p| p.is_some() as u32));
    ops.deltas(some().map(|p| p.0 as i32));
    ops.deltas(some().map(|p| p.1 as i32));
    Ok(())
}

fn metrics(ir: Ir, out: &mut Out) {
    let glyphs = ir.glyphs() as usize;
    let last = |at: usize, g: usize| ir.w(at + 1 + g.min(ir.w(at) as usize - 1)) as i32;
    let at = ir.section(S_ADVANCES);
    let half = ir.w(H_UPEM) as i32 / 2;
    let advance = |g| if ir.w(at) == 0 { half } else { last(at, g) };
    out.deltas((0..glyphs).map(advance));
    let at = ir.section(S_VERTICAL);
    out.num((at != 0) as u32);
    if at != 0 {
        let signed = |at: usize| move |g: usize| last(at, g) as u16 as i16 as i32;
        out.deltas((0..glyphs).map(signed(at)));
        out.deltas((0..glyphs).map(signed(at + 1 + ir.w(at) as usize)));
    }
}

/// Glyph boxes, for a font that leaves placing marks to the shaper.
fn extents(ir: Ir, out: &mut Out) -> Result<()> {
    let flags = ir.w(H_FLAGS);
    if ir.section(S_GPOS) != 0 || flags & F_KERN != 0 && flags & F_KERN_CROSS != 0 {
        out.num(0);
        return Ok(());
    }
    let at = ir.section(S_EXTENTS);
    if at == 0 {
        return refuse("a font without positioning, compiled without glyph boxes");
    }
    let bounds =
        |g: usize| -> [i32; 4] { std::array::from_fn(|i| ir.w(at + 1 + g * 4 + i) as i16 as i32) };
    let boxes = || (0..ir.glyphs() as usize).map(bounds);
    let exists = |b: &[i32; 4]| (b[0], b[2]) != (i16::MAX as i32, i16::MIN as i32);
    out.num(ir.glyphs() as u32);
    out.all(boxes().map(|b| exists(&b) as u32));
    let sides: [fn([i32; 4]) -> i32; 4] = [|b| b[0], |b| b[3], |b| b[2] - b[0], |b| b[1] - b[3]];
    for side in sides {
        out.deltas(boxes().filter(exists).map(side));
    }
    Ok(())
}

/// Characters as runs of consecutive glyphs, then variation sequences.
fn charmap(ir: Ir, out: &mut Out) -> Result<()> {
    let Some(font) = crate::Font::new(ir.0) else {
        return refuse("words the reference reader does not load");
    };
    let glyph = |c| font.nominal_glyph(c).map(|g| g.to_u32());
    let mut runs: Vec<[u32; 3]> = Vec::new();
    // Some fonts map surrogates, which are not characters.
    let characters = (0..=0x10FFFF).filter(|c| !(0xD800..0xE000).contains(c));
    for (c, g) in characters.filter_map(|c| Some((c, glyph(c)?))) {
        match runs.last_mut() {
            Some([first, n, start]) if *first + *n == c && *start + *n == g => *n += 1,
            _ => runs.push([c, 1, g]),
        }
    }
    out.num(runs.len() as u32);
    let mut end = 0;
    for [first, n, _] in &runs {
        out.num(first - end);
        end = first + n;
    }
    out.all(runs.iter().map(|r| r[1] - 1));
    let mut end = 0;
    for [_, n, start] in &runs {
        out.signed(*start as i32 - end);
        end = (start + n) as i32;
    }
    let mut sequences = Vec::new();
    let at = ir.section(S_UVS);
    for i in 0..if at == 0 { 0 } else { ir.w(at) as usize } {
        let (selector, table) = (ir.d(at + 1 + i * 4) as u32, ir.d(at + 3 + i * 4));
        let ranges = ir.w(table) as usize;
        for i in 0..ranges {
            let range = [1, 3].map(|side| ir.d(table + side + i * 4) as u32);
            for c in range[0]..=range[1] {
                sequences.extend(glyph(c).map(|g| (selector, c, g)));
            }
        }
        let table = table + 1 + ranges * 4;
        for i in 0..ir.w(table) as usize {
            let at = table + 1 + i * 3;
            sequences.push((selector, ir.d(at) as u32, ir.w(at + 2) as u32));
        }
    }
    sequences.sort();
    out.num(sequences.len() as u32);
    for (selector, c, g) in sequences {
        out.all([selector, c, g]);
    }
    Ok(())
}

/// Lookups with the features that switch each on.
type Ops = Vec<(u16, Vec<u16>)>;

/// How a script is shaped one way: the place of its style, and for either table the default
/// system and those of languages.
type Setup = (usize, [(usize, Vec<(u32, usize)>); 2]);

struct Systems {
    features: Vec<u32>,
    used: [BTreeSet<u16>; 2],
    styles: Vec<Style>,
    /// Table, features found, and lookups in the order they run.
    systems: Vec<(usize, Vec<u16>, Ops)>,
    setups: Vec<Setup>,
    /// Setups of a script across and down.
    scripts: Vec<(u32, [usize; 2])>,
}

struct Lists<'a> {
    ir: Ir<'a>,
    tables: &'a [BTreeMap<u16, Lookup>; 2],
    /// Offsets of scripts and of features by name.
    lists: [(Vec<(u32, usize)>, Vec<(u32, usize)>); 2],
    names: Vec<u32>,
    systems: Pool<(usize, Vec<u16>, Ops)>,
    used: [BTreeSet<u16>; 2],
}

impl Lists<'_> {
    /// The operations of a language system.
    fn system(&mut self, table: usize, at: usize, style: Style, vertical: bool) -> Result<usize> {
        let ir = self.ir;
        let features = &self.lists[table].1;
        let mut found = BTreeMap::new();
        if at != 0 {
            if ir.w(at) != u16::MAX {
                return refuse("a required feature");
            }
            for i in ir.words(at + 2, ir.w(at + 1) as usize) {
                let (name, list) = features[*i as usize];
                // The first feature of a name counts.
                found.entry(name).or_insert(list);
            }
        }
        if vertical {
            // Vertical forms are used even where the language does not list them.
            if let Some((name, list)) = features.iter().find(|f| f.0 == tag(b"vert")) {
                found.entry(*name).or_insert(*list);
            }
        }
        let slot = |name: &u32| self.names.binary_search(name).unwrap() as u16;
        let mut ops: BTreeMap<(usize, u16), Vec<u16>> = BTreeMap::new();
        for (name, list) in &found {
            let stage = if table == 0 { style.stage(*name) } else { 0 };
            let lookups: BTreeSet<_> = ir.words(list + 1, ir.w(*list) as usize).iter().collect();
            for lookup in lookups {
                if let Some(work) = self.tables[table].get(lookup) {
                    if style.is_random(*name) && work.overlaps {
                        return refuse("random alternates of a glyph in several subtables");
                    }
                    ops.entry((stage, *lookup)).or_default().push(slot(name));
                    self.used[table].insert(*lookup);
                }
            }
        }
        let ops = ops.into_iter().map(|((_, lookup), slots)| (lookup, slots));
        let found = found.keys().map(slot).collect();
        Ok(self.systems.add((table, found, ops.collect())))
    }

    /// The tag a table lists a script under, and where.
    fn script(&self, table: usize, iso: &[u8; 4]) -> Option<(u32, usize)> {
        let own = match iso {
            b"Hira" => *b"kana",
            b"Yiii" => *b"yi  ",
            _ => iso.map(|b| b.to_ascii_lowercase()),
        };
        let scripts = &self.lists[table].0;
        let find = |t: [u8; 4]| scripts.iter().find(|s| s.0 == tag(&t)).copied();
        let tags = [own, *b"DFLT", *b"dflt", *b"latn"];
        tags.into_iter().find_map(find)
    }

    fn setup(&mut self, iso: &[u8; 4], style: Style, vertical: bool) -> Result<Setup> {
        let mut setup = [(0, Vec::new()), (0, Vec::new())];
        for (table, (default, languages)) in setup.iter_mut().enumerate() {
            let at = self.script(table, iso).map_or(0, |s| s.1);
            if at == 0 {
                *default = self.system(table, 0, style, vertical)?;
                continue;
            }
            *default = self.system(table, self.ir.d(at), style, vertical)?;
            for (language, at) in self.ir.tagged(at + 2) {
                let index = self.system(table, at, style, vertical)?;
                if language == tag(b"dflt") {
                    *default = index;
                }
                languages.push((language, index));
            }
        }
        Ok((0, setup))
    }
}

fn systems(ir: Ir, tables: &[BTreeMap<u16, Lookup>; 2]) -> Result<Systems> {
    let sections = [S_GSUB, S_GPOS].map(|s| ir.section(s));
    let lists = sections.map(|s| match s {
        0 => Default::default(),
        s => (ir.tagged(ir.d(s)), ir.tagged(ir.d(s + 2))),
    });
    if sections.iter().any(|s| *s != 0 && ir.d(s + 6) != 0) {
        return refuse("features that vary");
    }
    let mut names: BTreeSet<u32> = BTreeSet::new();
    names.extend(lists.iter().flat_map(|l| &l.1).map(|f| f.0));
    if names.contains(&tag(b"trak")) {
        return refuse("a tracking feature");
    }
    let Some(font) = crate::Font::new(ir.0) else {
        return refuse("words the reference reader does not load");
    };
    let mut wanted: Vec<(&[u8; 4], Style)> = Vec::new();
    wanted.extend(scripts::FORWARD.iter().map(|iso| (*iso, Style::Plain)));
    for (iso, first, last, style) in scripts::BACKWARD {
        if (*first..=*last).any(|c| font.nominal_glyph(c).is_some()) {
            wanted.push((iso, *style));
        }
    }
    for (_, style) in &wanted {
        names.extend(style.known());
    }
    let mut lists = Lists {
        ir,
        tables,
        lists,
        names: names.into_iter().collect(),
        systems: Pool::new(),
        used: Default::default(),
    };
    let mut styles: Pool<Style> = Pool::new();
    let mut setups: Pool<Setup> = Pool::new();
    let mut scripts = Vec::new();
    for (iso, style) in wanted {
        // Joining is for text that runs across, and a Syriac script the font does not name is
        // like any other.
        let is_default = lists.script(0, iso).is_some_and(|s| s.0 == tag(b"DFLT"));
        let (across, down) = match style {
            Style::Syriac if is_default => (Style::Backward, Style::Backward),
            Style::Arabic | Style::Syriac => (style, Style::Backward),
            _ => (style, style),
        };
        let mut both = [0; 2];
        for (vertical, style) in [across, down].into_iter().enumerate() {
            let mut setup = lists.setup(iso, style, vertical == 1)?;
            setup.0 = styles.add(style);
            both[vertical] = setups.add(setup);
        }
        scripts.push((tag(iso), both));
    }
    if let Ok(stretch) = lists.names.binary_search(&tag(b"stch")) {
        // Scripts with stretched letters are left out, and plans for them refused.
        scripts.retain(|(_, both)| {
            let (style, tables) = &setups.items[both[0]];
            let (default, languages) = &tables[0];
            let mut all = languages.iter().map(|l| l.1).chain([*default]);
            !styles.items[*style].joins()
                || !all.any(|s| lists.systems.items[s].1.contains(&(stretch as u16)))
        });
    }
    Ok(Systems {
        features: lists.names,
        used: lists.used,
        styles: styles.items,
        systems: lists.systems.items,
        setups: setups.items,
        scripts,
    })
}

impl Systems {
    fn write(&self, out: &mut Out, numbers: &[HashMap<u16, u32>; 2]) {
        out.num(self.features.len() as u32);
        out.all(self.features.iter().copied());
        out.num(self.styles.len() as u32);
        for style in &self.styles {
            style.write(out, &self.features);
        }
        scripts::characters(out, &self.styles);
        out.num(self.systems.len() as u32);
        for (table, found, ops) in &self.systems {
            out.num(found.len() as u32);
            out.ascending(found.iter().map(|f| *f as u32));
            out.num(ops.len() as u32);
            for (lookup, slots) in ops {
                out.num(numbers[*table][lookup]);
                out.num(slots.len() as u32);
                out.ascending(slots.iter().map(|s| *s as u32));
            }
        }
        out.num(self.setups.len() as u32);
        for (style, tables) in &self.setups {
            out.num(*style as u32);
            for (default, languages) in tables {
                out.num(*default as u32);
                out.num(languages.len() as u32);
                for (language, system) in languages {
                    out.num(*language);
                    out.num(*system as u32);
                }
            }
        }
        out.num(self.scripts.len() as u32);
        for (iso, setups) in &self.scripts {
            out.num(*iso);
            out.all(setups.map(|s| s as u32));
        }
    }
}
