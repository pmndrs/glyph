//! Lowers a compiled font to a shaping program: see `crate::program`.

mod ir;
mod kern;

use super::{refuse, Result};
use crate::format::*;
use crate::program::wire::*;
use ir::*;
use std::collections::{BTreeMap, BTreeSet, HashMap};

/// Scripts shaped without rules of their own and written left to right.
const SCRIPTS: &[&[u8; 4]] = &[
    b"Latn", b"Grek", b"Cyrl", b"Zyyy", b"Zinh", b"Zzzz", b"Armn", b"Geor", b"Hani", b"Hira",
    b"Kana", b"Bopo", b"Cher", b"Copt", b"Ethi", b"Cans", b"Goth", b"Ogam", b"Yiii", b"Dsrt",
    b"Shaw", b"Osma", b"Brai", b"Vith",
];

const DEFAULTS: &[(&[u8; 4], u8)] = &[
    (b"rvrn", ALWAYS),
    (b"abvm", ALWAYS),
    (b"blwm", ALWAYS),
    (b"ccmp", ALWAYS),
    (b"locl", ALWAYS),
    (b"mark", ALWAYS),
    (b"mkmk", ALWAYS),
    (b"rlig", ALWAYS),
    (b"trak", ALWAYS),
    (b"calt", HORIZONTAL),
    (b"clig", HORIZONTAL),
    (b"curs", HORIZONTAL),
    (b"dist", HORIZONTAL),
    (b"kern", HORIZONTAL),
    (b"liga", HORIZONTAL),
    (b"rclt", HORIZONTAL),
    (b"vert", VERTICAL),
    (b"frac", FOUND),
    (b"numr", FOUND),
    (b"dnom", FOUND),
    (b"ltra", LEFT_TO_RIGHT),
    (b"ltrm", LEFT_TO_RIGHT),
    (b"rtla", RIGHT_TO_LEFT),
    (b"rtlm", UNMIRRORED),
];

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

/// Positions an operation has to visit: those of a `start` glyph before a `next` one, before one
/// that may be passed over, or last. `None` accepts any next glyph.
struct Trigger {
    start: Set,
    next: Option<Set>,
}

struct Lowering {
    sets: Pool<Set>,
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

/// Glyphs a lookup with these flags passes over.
fn ignored(ir: Ir, props: &BTreeMap<u16, u16>, flags: u32) -> Set {
    let filter = (flags & 0x10 != 0).then(|| ir.mark_set(flags >> 16));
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
    Set::of(props.iter().filter_map(skips))
}

pub fn lower(words: &[u16]) -> Result<Vec<u8>> {
    let ir = Ir(words);
    if ir.section(S_KERN) != 0 {
        return refuse("a kern table");
    }
    let props = ir.props();
    if props.is_empty() {
        return refuse("a font without glyph classes");
    }
    let glyphs = ir.glyphs();
    let tables = [ir.lookups(S_GSUB)?, ir.lookups(S_GPOS)?];
    let systems = systems(ir, &tables)?;
    let mut low = Lowering {
        sets: Pool::new(),
        numbers: Default::default(),
    };
    for bit in [8, 4, 2] {
        low.sets.add(Set::of(
            props.iter().filter(|p| p.1 & bit != 0).map(|p| *p.0),
        ));
    }
    if low.sets.items.len() != 3 {
        // Equal sets, most likely empty ones, would share a number.
        return refuse("glyph classes that lack marks, ligatures or bases");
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
    ops.num(order.len() as u32);
    for (table, index) in &order {
        let lookup = &tables[*table][index];
        let skip = ignored(ir, &props, lookup.props);
        let any = |set: Set| {
            vec![Trigger {
                start: set,
                next: None,
            }]
        };
        let mut wanted;
        ops.num(match lookup.work {
            Work::Single(_) => SINGLE,
            Work::Alternate(_) => ALTERNATE,
            Work::Match(_) => MATCH,
            Work::Position(_) => POSITION,
            Work::Pair(_) => PAIR,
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
            Work::Alternate(map) => {
                wanted = any(Set::of(map.keys().copied()));
                ops.num(map.len() as u32);
                ops.ascending(map.keys().map(|g| *g as u32));
                // As differences of the ends they are read back as.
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
                let (start, next) = kerning.lower(tables, &mut ops)?;
                wanted = vec![Trigger { start, next }];
            }
            Work::MarkBase(tables) | Work::MarkMark(tables) => {
                wanted = any(Set::of(tables.iter().flat_map(|t| t.marks.keys().copied())));
                if matches!(lookup.work, Work::MarkMark(_)) {
                    // Another mark is looked for past the marks filtered out only.
                    let filtered = ignored(ir, &props, lookup.props & !0xE);
                    ops.num(low.sets.add(filtered) as u32);
                }
                ops.num(tables.len() as u32);
                for table in tables {
                    marks(&mut ops, table)?;
                }
            }
            Work::Match(rules) => {
                wanted = rule_triggers(rules, glyphs);
                rules_out(&mut ops, rules, &mut low, *table)?;
            }
        }
        for trigger in &mut wanted {
            trigger.start = minus(&trigger.start, &skip);
            // A glyph the lookup passes over leaves the next one unknown.
            if let Some(next) = &mut trigger.next {
                *next = union([&*next, &skip]);
            }
        }
        wanted.retain(|t| t.start.0.iter().any(|w| *w != 0));
        triggers.push(wanted);
    }

    // Glyph classes: one for every combination of sets, starts and nexts, and of rule starts.
    let mut keys: Vec<&Set> = low.sets.items.iter().collect();
    for trigger in triggers.iter().flatten() {
        keys.push(&trigger.start);
        keys.extend(&trigger.next);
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
    let listed = |set: &Set| -> Vec<u32> {
        let members = members.iter().enumerate();
        members
            .filter(|(_, g)| set.has(**g))
            .map(|(c, _)| c as u32)
            .collect()
    };

    let mut out = Out::default();
    out.all([
        crate::program::wire::VERSION,
        ir.w(H_UPEM) as u32,
        glyphs as u32,
        members.len() as u32,
    ]);
    out.all(classes.iter().map(|c| *c as u32));
    metrics(ir, &mut out);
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
fn rule_triggers(rules: &[Rule], glyphs: u16) -> Vec<Trigger> {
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
    vec![
        Trigger {
            start: always,
            next: None,
        },
        Trigger { start: some, next },
    ]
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
            ops.num(low.sets.add(set[0].seconds.clone()) as u32);
        }
        ops.num(set.len() as u32);
        for rule in *set {
            if rule.input.len() > 63 {
                return refuse("a rule of more than 64 glyphs");
            }
            ops.all([&rule.input, &rule.ahead, &rule.back].map(|s| s.len() as u32));
            for operand in rule.input.iter().chain(&rule.ahead).chain(&rule.back) {
                ops.num(low.sets.add(operand.clone()) as u32);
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

fn marks(ops: &mut Out, table: &Marks) -> Result<()> {
    ops.num(table.marks.len() as u32);
    ops.ascending(table.marks.keys().map(|g| *g as u32));
    let classes = table.bases.values().next().map_or(0, |b| b.len() as u32);
    ops.num(classes);
    // The class count stands for a mark that never attaches.
    ops.all(table.marks.values().map(|m| (m.0 as u32).min(classes)));
    ops.deltas(table.marks.values().map(|m| m.1 .0 as i32));
    ops.deltas(table.marks.values().map(|m| m.1 .1 as i32));
    ops.num(table.bases.len() as u32);
    ops.ascending(table.bases.keys().map(|g| *g as u32));
    let anchors: Vec<_> = table.bases.values().flatten().collect();
    if anchors.contains(&&Some((i16::MIN, i16::MIN))) {
        return refuse("an attachment point at the corner that stands for none");
    }
    ops.all(anchors.iter().map(|a| a.is_some() as u32));
    ops.deltas(anchors.iter().filter_map(|a| Some(a.as_ref()?.0 as i32)));
    ops.deltas(anchors.iter().filter_map(|a| Some(a.as_ref()?.1 as i32)));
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

/// Characters as runs of consecutive glyphs, then variation sequences.
fn charmap(ir: Ir, out: &mut Out) -> Result<()> {
    let Some(font) = crate::Font::new(ir.0) else {
        return refuse("words the reference reader does not load");
    };
    let glyph = |c| font.nominal_glyph(c).map(|g| g.to_u32());
    let mut runs: Vec<[u32; 3]> = Vec::new();
    for (c, g) in (0..=0x10FFFF).filter_map(|c| Some((c, glyph(c)?))) {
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

#[derive(Default)]
struct Systems {
    features: Vec<u32>,
    used: [BTreeSet<u16>; 2],
    /// Features found, and lookups in the order they run.
    systems: Vec<(Vec<u16>, Ops)>,
    /// By script: the default system and those of languages, for either table.
    scripts: Vec<[(usize, Vec<(u32, usize)>); 2]>,
}

fn systems(ir: Ir, tables: &[BTreeMap<u16, Lookup>; 2]) -> Result<Systems> {
    let mut all = Systems::default();
    let sections = [S_GSUB, S_GPOS].map(|s| ir.section(s));
    if sections.contains(&0) {
        return refuse("a font without substitution or positioning");
    }
    let lists = sections.map(|s| (ir.tagged(ir.d(s)), ir.tagged(ir.d(s + 2))));
    let mut names: BTreeSet<u32> = BTreeSet::new();
    for (table, (_, features)) in lists.iter().enumerate() {
        if ir.d(sections[table] + 6) != 0 {
            return refuse("features that vary");
        }
        names.extend(features.iter().map(|f| f.0));
    }
    for (name, message) in [
        (b"vert", "vertical alternates"),
        (b"trak", "a tracking feature"),
        (b"rand", "a random feature"),
        (b"rvrn", "required variation alternates"),
    ] {
        if names.contains(&tag(name)) {
            return refuse(message);
        }
    }
    if !lists[1].1.iter().any(|f| f.0 == tag(b"kern")) {
        return refuse("a positioning table without kerning");
    }
    if lists[0]
        .1
        .iter()
        .any(|f| [tag(b"mark"), tag(b"mkmk")].contains(&f.0))
    {
        return refuse("a mark feature that substitutes");
    }
    // Shapers can kern and track without lookups, so these take part in every plan.
    names.extend([tag(b"kern"), tag(b"trak")]);
    all.features = names.into_iter().collect();
    let mut pool: Pool<(Vec<u16>, Ops)> = Pool::new();
    pool.add((Vec::new(), Vec::new()));
    for iso in SCRIPTS {
        let own = match *iso {
            b"Hira" => *b"kana",
            b"Yiii" => *b"yi  ",
            _ => iso.map(|b| b.to_ascii_lowercase()),
        };
        let mut script = [(0, Vec::new()), (0, Vec::new())];
        for (table, (scripts, features)) in lists.iter().enumerate() {
            let find = |t: &[u8; 4]| scripts.iter().find(|s| s.0 == tag(t));
            let Some((_, at)) = [&own, b"DFLT", b"dflt", b"latn"].into_iter().find_map(find) else {
                continue;
            };
            let mut system = |at: usize| -> Result<usize> {
                if at == 0 {
                    return Ok(0);
                }
                if ir.w(at) != u16::MAX {
                    return refuse("a required feature");
                }
                let mut found = BTreeMap::new();
                for i in ir.words(at + 2, ir.w(at + 1) as usize) {
                    let (name, list) = features[*i as usize];
                    let slot = all.features.binary_search(&name).unwrap() as u16;
                    // The first feature of a name counts.
                    found.entry(slot).or_insert(list);
                }
                let mut ops: BTreeMap<u16, Vec<u16>> = BTreeMap::new();
                for (slot, list) in &found {
                    let lookups: BTreeSet<_> =
                        ir.words(list + 1, ir.w(*list) as usize).iter().collect();
                    for lookup in lookups {
                        if tables[table].contains_key(lookup) {
                            ops.entry(*lookup).or_default().push(*slot);
                            all.used[table].insert(*lookup);
                        }
                    }
                }
                Ok(pool.add((found.into_keys().collect(), ops.into_iter().collect())))
            };
            script[table].0 = system(ir.d(*at))?;
            for (language, at) in ir.tagged(at + 2) {
                let index = system(at)?;
                if language == tag(b"dflt") {
                    script[table].0 = index;
                }
                script[table].1.push((language, index));
            }
        }
        all.scripts.push(script);
    }
    all.systems = pool.items;
    Ok(all)
}

impl Systems {
    fn write(&self, out: &mut Out, numbers: &[HashMap<u16, u32>; 2]) {
        out.num(self.features.len() as u32);
        out.all(self.features.iter().copied());
        let default = |name: &u32| {
            DEFAULTS
                .iter()
                .find(|d| tag(d.0) == *name)
                .map_or(ON_REQUEST, |d| d.1)
        };
        out.all(self.features.iter().map(|f| default(f) as u32));
        out.num(self.systems.len() as u32);
        // Systems belong to one table: the script that names one tells which.
        let mut table = vec![0; self.systems.len()];
        for script in &self.scripts {
            for (default, languages) in script.iter().skip(1) {
                table[*default] = 1;
                languages.iter().for_each(|l| table[l.1] = 1);
            }
        }
        for ((found, ops), table) in self.systems.iter().zip(table) {
            out.num(found.len() as u32);
            out.ascending(found.iter().map(|f| *f as u32));
            out.num(ops.len() as u32);
            for (lookup, slots) in ops {
                out.num(numbers[table][lookup]);
                out.num(slots.len() as u32);
                out.ascending(slots.iter().map(|s| *s as u32));
            }
        }
        out.num(self.scripts.len() as u32);
        for (iso, script) in SCRIPTS.iter().zip(&self.scripts) {
            out.num(tag(iso));
            for (default, languages) in script {
                out.num(*default as u32);
                out.num(languages.len() as u32);
                for (language, system) in languages {
                    out.num(*language);
                    out.num(*system as u32);
                }
            }
        }
    }
}
