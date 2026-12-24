//! Lowers a compiled font to a shaping program: see `crate::program`.

mod area;
pub(super) mod cases;
mod cells;
mod colors;
mod cover;
mod curves;
mod design;
mod drawn;
mod evaluate;
mod facts;
mod grammar;
mod ir;
mod kern;
mod library;
mod metrics;
mod outline;
pub mod own;
mod passes;
mod pictures;
mod scripts;
mod steps;
mod unjoined;

use super::{aat, languages, refuse, Result};
use crate::format::*;
use crate::program::record::{CHARACTER_MARK, IGNORABLE};
use crate::program::wire::*;
use crate::program::Program;
use cases::Case;
use design::Design;
use evaluate::Bits;
use ir::*;
use own::Own;
use passes::Passes;
use read_fonts::types::Tag;
use read_fonts::FontRef;
use scripts::{Script, Style};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

const fn tag(t: &[u8; 4]) -> u32 {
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
    /// Fractions: whole numbers after their length, or zero and the bits of those that are not all
    /// whole.
    pub fn fractions(&mut self, values: impl Iterator<Item = f32> + Clone) {
        let is_whole = |v: f32| v == v as i32 as f32;
        if values.clone().all(is_whole) {
            let mut wholes = Self::default();
            values.for_each(|v| wholes.signed(v as i32));
            self.num(wholes.0.len() as u32);
            self.0.append(&mut wholes.0);
        } else {
            self.num(0);
            values.for_each(|v| self.0.extend(v.to_bits().to_le_bytes()));
        }
    }
    /// What glyphs become, as runs in which both go up by one: firsts, lengths, and what the firsts
    /// become. Deleted glyphs are runs of their own.
    pub fn runs<'a>(&mut self, map: impl IntoIterator<Item = (&'a u16, &'a u16)>) {
        let mut runs: Vec<[u32; 3]> = Vec::new();
        for (from, to) in map {
            let [from, to] = [*from, *to].map(u32::from);
            match runs.last_mut() {
                Some([first, n, start])
                    if *first + *n == from
                        && *start + *n == to
                        && from.max(to) != crate::program::wire::GONE =>
                {
                    *n += 1
                }
                _ => runs.push([from, 1, to]),
            }
        }
        self.num(runs.len() as u32);
        self.ascending(runs.iter().map(|run| run[0]));
        self.all(runs.iter().map(|run| run[1]));
        self.deltas(runs.iter().map(|run| run[2] as i32));
    }
    /// Any values as signed differences.
    pub fn deltas(&mut self, values: impl IntoIterator<Item = i32>) {
        let mut last = 0;
        for v in values {
            self.signed(v.wrapping_sub(last));
            last = v;
        }
    }
}

/// A column of a table as `SECTIONS` describes them: numbers, or a table for each row.
pub enum Column {
    Numbers(Vec<u32>),
    Tables(Vec<Vec<Column>>),
}

impl<T: IntoIterator<Item = u32>> From<T> for Column {
    fn from(numbers: T) -> Self {
        Self::Numbers(numbers.into_iter().collect())
    }
}

impl Out {
    /// Writes one of `SECTIONS`, or a table inside of it.
    pub fn section(&mut self, number: usize, columns: Vec<Column>) {
        self.table(SECTIONS[number].0, &columns);
    }

    fn table(&mut self, layout: &[u8], columns: &[Column]) {
        let mut columns = columns.iter();
        let mut depth = 0;
        for (i, what) in layout.iter().enumerate() {
            depth -= (*what == b')') as i32;
            if depth < 0 {
                break;
            }
            match what {
                b'N' if depth == 0 => self.num(match &columns.as_slice()[0] {
                    Column::Numbers(numbers) => numbers.len(),
                    Column::Tables(tables) => tables.len(),
                } as u32),
                b'=' | b'+' | b'(' if depth == 0 => match columns.next().unwrap() {
                    Column::Numbers(numbers) if *what == b'=' => self.all(numbers.iter().copied()),
                    Column::Numbers(numbers) => self.ascending(numbers.iter().copied()),
                    Column::Tables(tables) => {
                        tables.iter().for_each(|t| self.table(&layout[i + 1..], t))
                    }
                },
                _ => {}
            }
            depth += (*what == b'(') as i32;
        }
    }
}

/// Rows of numbers as columns.
pub fn turned(rows: &[Vec<u32>], columns: usize) -> Vec<Column> {
    let column = |column: usize| rows.iter().map(|row| row[column]).into();
    (0..columns).map(column).collect()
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
pub fn partition(glyphs: u32, keys: impl Fn(u16) -> Vec<u64>) -> (Vec<u16>, Vec<u16>) {
    let mut classes = Pool::new();
    let mut members = Vec::new();
    let of = (0..glyphs).map(|g| {
        let g = g as u16;
        let class = classes.add(keys(g));
        if class == members.len() {
            members.push(g);
        }
        class as u16
    });
    (of.collect(), members)
}

/// The same, where keys are sets of glyphs.
fn partition_by<'a>(glyphs: u32, sets: impl Iterator<Item = &'a Set>) -> Vec<u64> {
    let mut classes = vec![0; glyphs as usize];
    let mut last = 0;
    let mut halves = HashMap::new();
    for set in sets {
        halves.clear();
        for g in set.glyphs() {
            if let Some(class) = classes.get_mut(g as usize) {
                *class = *halves.entry(*class).or_insert_with(|| {
                    last += 1;
                    last
                });
            }
        }
    }
    classes
}

/// Gives the lowest numbers to the classes of some glyphs. Returns how many those are.
fn number_first(
    glyphs: impl Iterator<Item = u32>,
    classes: &mut [u16],
    members: &mut Vec<u16>,
) -> usize {
    let mut order: Pool<usize> = Pool::new();
    for glyph in glyphs {
        order.add(classes[glyph as usize] as usize);
    }
    let first = order.items.len();
    let mut new = vec![0; members.len()];
    for class in 0..members.len() {
        new[class] = order.add(class) as u16;
    }
    classes.iter_mut().for_each(|c| *c = new[*c as usize]);
    *members = order.items.iter().map(|class| members[*class]).collect();
    first
}

/// Glyphs in a set, or where the font does not class its glyphs, those in it as each kind of
/// glyph their character can make them.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Group(Vec<Set>);

/// Classes worth telling apart only to visit fewer glyphs. Tables of classes grow with them.
const FINE_CLASSES: usize = 4096;

pub struct Lowering {
    /// One, or three where glyphs are what their characters make them.
    kinds: usize,
    /// The dotted circle, and a glyph past the last that stands for one put in while rules run.
    /// It is what the circle is to rules, except that none passes over it.
    circle: Option<[u16; 2]>,
    sets: Pool<Group>,
    /// Operation numbers of GSUB and GPOS lookups.
    numbers: [HashMap<u16, u32>; 2],
}

impl Lowering {
    /// A set that does not depend on the kind of glyph.
    fn group(&self, set: &Set) -> Group {
        Group(vec![self.with_circle(set); self.kinds])
    }

    fn with_circle(&self, set: &Set) -> Set {
        let mut set = set.clone();
        if let Some([circle, put_in]) = self.circle {
            if set.has(circle) {
                set.insert(put_in);
            }
        }
        set
    }

    fn add(&mut self, set: &Set) -> u32 {
        let group = self.group(set);
        self.sets.add(group) as u32
    }

    /// Glyphs a lookup with these flags passes over.
    fn ignored(&self, ir: Ir, props: &BTreeMap<u16, u16>, flags: u32) -> Group {
        // One the font does not have counts as none.
        let filter = (flags & 0x10 != 0).then(|| ir.mark_set(flags >> 16));
        let filter = filter.flatten();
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
            Some(filter) if flags & 8 == 0 => all.minus(&filter),
            // These marks have no attachment class to match.
            _ => when(flags & 0xFF08 != 0),
        };
        // In the order of `AS_BASE` and so on.
        Group(vec![when(flags & 2 != 0), marks, when(flags & 4 != 0)])
    }
}

/// Compiles one font face to a program.
pub fn compile(font: &FontRef, options: super::Options) -> Result<Vec<u8>> {
    lower_with(font, Passes::read(font)?, options)
}

/// The same for any font, as if Apple's tables were not there.
pub fn lower(font: &FontRef, options: super::Options) -> Result<Vec<u8>> {
    lower_with(font, Passes::default(), options)
}

/// A few fonts vary at their default already, most of them because they bend an axis there. They are
/// baked able to move even if that is not asked for, since a program starts at the default.
fn lower_with(font: &FontRef, mut passes: Passes, options: super::Options) -> Result<Vec<u8>> {
    if !options.variations && font.table_data(Tag::new(b"fvar")).is_some() {
        let moving = super::Options {
            variations: true,
            ..options
        };
        let moving = lower_as_asked(font, &mut passes, moving)?;
        let still = lower_as_asked(font, &mut passes, options)?;
        let [a, b] = [&moving, &still].map(|bytes| Program::new(bytes));
        let is_alike = a.is_ok_and(|a| b.is_ok_and(|b| a.rests_like(&b)));
        return Ok(if is_alike { still } else { moving });
    }
    lower_as_asked(font, &mut passes, options)
}

fn lower_as_asked(font: &FontRef, passes: &mut Passes, options: super::Options) -> Result<Vec<u8>> {
    // Some conditions on features hold at the default position.
    let (words, _) = super::front(font, options, false)?;
    let words = &words[..];
    // Fonts may write glyphs they do not have. Rules go on with these as with others.
    let real = Ir(words).glyphs();
    let mut widened = None;
    // Rules for the glyphs that are added may write others.
    for round in 0.. {
        let words = widened.as_deref().unwrap_or(words);
        let top = last_glyph(Ir(words))?.max(passes.last_glyph());
        if top < Ir(words).glyphs() {
            break;
        }
        if round == 16 {
            return refuse("rules that go on writing glyphs the font does not have");
        }
        let mut words = words.to_vec();
        words[H_NUM_GLYPHS] = top + 1;
        widened = Some(words);
    }
    let ir = Ir(widened.as_deref().unwrap_or(words));
    let varies = options.variations && design::varies(font);
    passes.glyphs = ir.glyphs();
    let props = ir.props();
    let glyphs = ir.glyphs();
    let mut tables = [ir.lookups(S_GSUB)?, ir.lookups(S_GPOS)?];
    let characters = characters(ir)?;
    let own = if options.every_script {
        Own::all()
    } else {
        own(ir, &characters)
    };
    let made_up = if own.has(b"Arab") {
        let glyph = |c: u32| {
            let run = characters
                .0
                .iter()
                .find(|r| (r[0]..r[0] + r[1]).contains(&c))?;
            Some((run[2] + c - run[0]) as u16)
        };
        unjoined::lookups(glyphs, glyph)
    } else {
        Vec::new()
    };
    let made_up = made_up
        .into_iter()
        .zip(MADE_UP..)
        .map(|((name, lookup), index)| {
            tables[0].insert(index, lookup);
            (tag(name), index)
        });
    let made_up: Vec<_> = made_up.collect();
    let cases = [
        cases::read(font, ir, S_GSUB)?,
        cases::read(font, ir, S_GPOS)?,
    ];
    let mut systems = systems(ir, &tables, passes, &own, varies, &cases, &made_up)?;
    let has_circle = |run: &&[u32; 3]| (run[0]..run[0] + run[1]).contains(&0x25CC);
    let run = characters.0.iter().find(has_circle);
    let circle = run.map(|run| (run[2] + 0x25CC - run[0]) as u16);
    let mut low = Lowering {
        kinds: if ir.w(H_FLAGS) & F_GLYPH_CLASSES != 0 {
            1
        } else {
            3
        },
        circle: circle.map(|circle| [circle, glyphs]),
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

    let mut kerning = kern::Kerning::new(glyphs);
    let mut points = Points::default();
    let mut ops = Out::default();
    // Where operations start: as `TRIGGERS` says, or for those that say it themselves the glyphs.
    let mut triggers: Vec<Vec<Vec<u32>>> = Vec::new();
    let mut visited: Vec<Group> = Vec::new();
    let kerns = ir.kerns();
    // Those that change glyphs, all that rules and features run, and all there are.
    ops.num(order.iter().filter(|op| op.0 == 0).count() as u32);
    ops.num(order.len() as u32);
    ops.num((order.len() + passes.count() + kerns.len()) as u32);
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
            Work::Cursive(_) | Work::MarkBase(_) | Work::MarkLigature(_) | Work::MarkMark(_) => {
                ATTACH
            }
        } as u32);
        ops.num(low.sets.add(skip.clone()) as u32);
        match &lookup.work {
            Work::Single(map) => {
                wanted = any(Set::of(map.keys().copied()));
                ops.runs(map);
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
                // Glyphs with an entry come to those with an exit.
                let tables: Vec<Marks> = tables.iter().map(joined).collect();
                wanted = any(Set::of(tables.iter().flat_map(|t| t.marks.keys().copied())));
                // Whether the line is anchored at the last glyph.
                attach(&mut ops, &mut points, &tables, [TO_LAST, lookup.props & 1])?;
            }
            Work::MarkBase(tables) | Work::MarkMark(tables) | Work::MarkLigature(tables) => {
                wanted = any(Set::of(tables.iter().flat_map(|t| t.marks.keys().copied())));
                let to = match lookup.work {
                    Work::MarkBase(_) => [TO_BASE, 0],
                    Work::MarkLigature(_) => [TO_PART, 0],
                    _ => {
                        // Another mark is looked for past the marks filtered out only.
                        let filtered = low.ignored(ir, &props, lookup.props & !0xE);
                        [TO_MARK, low.sets.add(filtered) as u32]
                    }
                };
                attach(&mut ops, &mut points, tables, to)?;
            }
            Work::Match(rules) => {
                wanted = rule_triggers(rules, glyphs);
                rules_out(&mut ops, rules, &mut low, *table)?;
            }
        }
        let wanted = wanted.into_iter().map(|(start, next): (Set, Option<Set>)| {
            let start = low.with_circle(&start);
            let next = next.map(|next| low.with_circle(&next));
            // A glyph the lookup passes over leaves the next one unknown.
            let next =
                next.map(|next| Group(skip.0.iter().map(|s| Set::union([&next, s])).collect()));
            let start = Group(skip.0.iter().map(|s| start.minus(s)).collect());
            (start, next)
        });
        let wanted: Vec<_> = wanted
            .filter(|(start, _)| start.0.iter().any(|set| !set.is_empty()))
            .collect();
        let has_keys = matches!(
            lookup.work,
            Work::Single(_) | Work::Alternate(_) | Work::Multiple(_) | Work::Position(_)
        );
        if has_keys {
            visited.extend(wanted.into_iter().map(|wanted| wanted.0));
            triggers.push(Vec::new());
        } else {
            let rows = wanted.into_iter().map(|(start, next)| {
                let next = next.map_or(0, |next| low.sets.add(next) as u32 + 1);
                vec![low.sets.add(start) as u32, next, 0]
            });
            triggers.push(rows.collect());
        }
    }
    // Passes and subtables of the kern table, whose operations pass over marks.
    let marks = low.ignored(ir, &props, 8);
    let marks = low.sets.add(marks) as u32;
    let first = order.len() as u32;
    let lowered = passes.lower(first, marks, &mut low, &mut kerning, &mut ops)?;
    triggers.extend((0..passes.count()).map(|_| Vec::new()));
    let mut legacy = Vec::new();
    for kern in &kerns {
        ops.num(match kern.work {
            KernWork::Pairs(_) => KERN,
            KernWork::Machine { .. } => MACHINE,
        } as u32);
        ops.num(marks);
        ops.num(if kern.crosses { CROSSES } else { 0 });
        let mut first = kern.first.clone();
        match &kern.work {
            KernWork::Pairs(tables) => {
                kerning.lower(tables, &mut ops);
            }
            KernWork::Machine {
                glyphs,
                classes,
                entries,
            } => {
                let machine = passes::legacy(glyphs, *classes, entries);
                let starts = Set::of(aat::starts_of(&machine));
                // Machines that move glyphs across the line undo what others do, and the first to
                // run hangs all glyphs on each other, so any glyph the font lists as a start will
                // do. Only one along the line stands alone.
                let others = kern.crosses.then_some(&first);
                first = Set::union(others.into_iter().chain([&starts]));
                legacy.push(machine);
            }
        }
        let is_gone = first.has(aat::DELETED);
        triggers.push(vec![vec![low.add(&first), 0, is_gone as u32]]);
    }

    systems.intern(&mut low);
    let machines = passes.machines();
    let machines: Vec<_> = machines.chain(legacy.iter().map(|m| (m, true))).collect();

    // Glyph classes: one for every combination of sets, starts and nexts, and of rule starts.
    let mut keys: Vec<&Set> = low.sets.items.iter().flat_map(|g| &g.0).collect();
    let mut starts: Vec<Set> = Vec::new();
    for lookup in order.iter().map(|(table, index)| &tables[*table][index]) {
        if let Work::Match(rules) = &lookup.work {
            starts.extend(rules.iter().map(|r| low.with_circle(&r.start)));
        }
    }
    keys.extend(&starts);
    let all = glyphs as u32 + circle.is_some() as u32;
    let classed = |keys: &[&Set]| {
        let keys: HashSet<&Set> = keys.iter().copied().collect();
        let told_apart = partition_by(all, keys.into_iter());
        partition(all, |g| {
            let mut bits = vec![told_apart[g as usize]];
            let g = low
                .circle
                .map_or(g, |[circle, put_in]| if g == put_in { circle } else { g });
            bits.extend(machines.iter().map(|(machine, _)| machine.column(g) as u64));
            bits
        })
    };
    // Operations that find their glyphs themselves only visit fewer for classes of their own.
    let mut finer = keys.clone();
    finer.extend(visited.iter().flat_map(|g| &g.0));
    let (mut classes, mut members) = classed(&finer);
    if members.len() > FINE_CLASSES {
        (classes, members) = classed(&keys);
    }
    // One more is for deleted glyphs.
    if members.len() * low.kinds + 1 > 1 << 16 {
        return refuse("more glyph classes than 16 bits number");
    }
    if members.len() > MAPPED_CLASSES {
        let glyphs = characters.0.iter().flat_map(|[_, n, g]| *g..g + n);
        // Glyph zero stays in class zero.
        if number_first([0].into_iter().chain(glyphs), &mut classes, &mut members) > MAPPED_CLASSES
        {
            return refuse("more classes of glyphs with characters than 15 bits number");
        }
    }
    let put_in = circle.and_then(|_| classes.pop()).unwrap_or(0);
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
        glyphs as u32,
        members.len() as u32,
        low.kinds as u32,
    ]);
    out.all(classes.iter().map(|c| *c as u32));
    out.num(put_in as u32);
    // Text whose marks are placed by boxes needs those of the glyphs it can come to.
    let kerns_across = ir.w(H_FLAGS) & F_KERN != 0 && ir.w(H_FLAGS) & F_KERN_CROSS != 0;
    let mut boxed = None;
    if !kerns_across {
        let text = systems.stacked(&own);
        boxed = boxed_glyphs(&characters, &text, &tables[0], &passes.becomes());
    }
    // A program for some scripts alone leaves the marks of a font without any where they come.
    let boxed = boxed.filter(|boxed| own.is_all() || boxed.has_marks);
    let asks = design::Asks {
        vertical: options.vertical,
        varies,
        cases: &cases,
        boxed,
    };
    let mut design = Design::new(font, ir, real as u32, asks)?;
    design.place(&kerning.values.items, &points.varying);
    facts::write(font, design.facts, &mut out);
    design.write_metrics(&mut out);
    charmap(&characters, &mut out)?;
    out.num(low.sets.items.len() as u32);
    for set in &low.sets.items {
        let set = listed(set);
        out.num(set.len() as u32);
        out.ascending(set);
    }
    kerning.write(&mut out);
    out.0.extend(ops.0);
    // Rules by the class they start at and machines, written now that classes are known.
    let mut maps: Pool<Vec<[u32; 2]>> = Pool::new();
    let mut lists_out = Out::default();
    for (table, index) in &order {
        if let Work::Match(rules) = &tables[*table][index].work {
            let mut sets: Vec<Vec<u32>> = vec![Vec::new(); members.len()];
            for rule in rules {
                let start = low.with_circle(&rule.start);
                for (class, g) in members.iter().enumerate() {
                    if start.has(*g) && sets[class].last() != Some(&(rule.set as u32)) {
                        sets[class].push(rule.set as u32);
                    }
                }
            }
            let starting = sets.into_iter().enumerate().filter(|s| !s.1.is_empty());
            let mut lists: Pool<Vec<u32>> = Pool::new();
            let map = starting.map(|(class, list)| [class as u32, lists.add(list) as u32]);
            lists_out.num(maps.add(map.collect()) as u32);
            lists_out.num(lists.items.len() as u32);
            for list in &lists.items {
                lists_out.num(list.len() as u32);
                lists_out.ascending(list.iter().copied());
            }
        }
    }
    out.num(maps.items.len() as u32);
    for map in &maps.items {
        out.num(map.len() as u32);
        out.ascending(map.iter().map(|m| m[0]));
        out.all(map.iter().map(|m| m[1]));
    }
    out.0.extend(lists_out.0);
    for (machine, moves) in machines {
        passes.machine(machine, moves, &members, &mut out)?;
    }
    let mut kern_table = 0;
    if ir.section(S_KERN) != 0 {
        kern_table = HAS_KERN;
        for (flag, bit) in [
            (F_KERN_MACHINE, HAS_KERN_STATES),
            (F_KERN_CROSS, HAS_KERN_CROSS),
        ] {
            kern_table |= if ir.w(H_FLAGS) & flag != 0 { bit } else { 0 };
        }
    }
    kern_table |= if passes.places { HAS_PLACING } else { 0 };
    out.num(kern_table);
    passes.tracking.iter().for_each(|by| out.signed(*by));
    systems.write(&mut out, &low.numbers, &own);
    let across = kerns.iter().map(|k| k.horizontal as u32);
    out.section(KERNS, vec![across.into()]);
    let triggers = triggers.iter().map(|rows| turned(rows, 3));
    out.section(TRIGGERS, vec![Column::Tables(triggers.collect())]);
    systems.write_others(&mut out);
    let of = |setup: &Setup| {
        setup
            .tables
            .each_ref()
            .map(|table| table.1.clone())
            .concat()
    };
    let tags = systems.setups.iter().flat_map(of).map(|system| system.0);
    let names = passes
        .languages
        .iter()
        .filter_map(|language| language.0.clone());
    let names: Vec<_> = names.collect();
    out.section(LANGUAGES, languages::rules(&tags.collect(), &names));
    passes.write(&lowered, &mut out);
    design.write(&mut out);
    // What the reader refuses is a font that says something this does not foresee.
    if crate::program::Program::new(&out.0).is_err() {
        return refuse("a program that does not load");
    }
    Ok(out.0)
}

/// Positions an operation has to visit: those of a glyph of the first set before one of the second,
/// before one that may be passed over, or last. `None` accepts any next glyph. Where the
/// next glyph keeps rules from starting, both glyphs are marked without a visit.
fn rule_triggers(rules: &[Rule], glyphs: u16) -> Vec<(Set, Option<Set>)> {
    let next = |rule: &Rule| match rule.kind {
        Kind::Chain | Kind::Ligature => rule.input.first().cloned(),
        Kind::LigatureFiltered => Some(rule.seconds.clone()),
        _ => None,
    };
    let always = Set::union(rules.iter().filter(|r| next(r).is_none()).map(|r| &r.start));
    let some = Set::union(rules.iter().filter(|r| next(r).is_some()).map(|r| &r.start));
    let nexts: Vec<Set> = rules.iter().filter_map(next).collect();
    let some = some.minus(&always);
    let nexts = Set::union(&nexts);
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

/// Entry points as those of marks, all of one class, and exits as those of bases of one part.
fn joined(table: &BTreeMap<u16, [Option<Point>; 2]>) -> Marks {
    let side = |side: usize| {
        let points = table.iter();
        points.filter_map(move |(glyph, points)| Some((*glyph, points[side]?)))
    };
    Marks {
        classes: 1,
        marks: side(0).map(|(g, point)| (g, (0, point))).collect(),
        bases: side(1)
            .map(|(g, point)| (g, Some((1, vec![Some(point)]))))
            .collect(),
    }
}

/// Points above which a table is taken apart: 16 bits number them.
const ATTACHED: usize = 1 << 15;

/// Tables that say the same between them, by the classes of marks.
fn apart(table: &Marks) -> Vec<Marks> {
    let rows = table.bases.values().flatten().map(|base| base.0 as usize);
    let points = table.marks.len() + table.classes * rows.sum::<usize>();
    let parts = points.div_ceil(ATTACHED).min(table.classes).max(1);
    let size = table.classes.div_ceil(parts).max(1);
    let part = |first: usize| {
        let end = (first + size).min(table.classes);
        // Marks of no class are in the first.
        let is_in =
            |class: usize| (first..end).contains(&class) || first == 0 && class >= table.classes;
        let marks = table.marks.iter().filter(|mark| is_in(mark.1 .0 as usize));
        let marks = marks.map(|(g, (class, point))| (*g, (*class - first as u16, *point)));
        let bases = table.bases.iter().map(|(g, base)| {
            let base = base.as_ref().map(|(parts, points)| {
                let rows = points.chunks(table.classes.max(1));
                let rows = rows.flat_map(|row| row[first..end].iter().copied());
                (*parts, rows.collect())
            });
            (*g, base)
        });
        Marks {
            classes: end - first,
            marks: marks.collect(),
            bases: bases.collect(),
        }
    };
    (0..table.classes.max(1)).step_by(size).map(part).collect()
}

fn attach(ops: &mut Out, points: &mut Points, tables: &[Marks], to: [u32; 2]) -> Result<()> {
    ops.all(to);
    let tables: Vec<Marks> = tables.iter().flat_map(apart).collect();
    ops.num(tables.len() as u32);
    for table in &tables {
        let classes = table.classes as u32;
        ops.all([table.marks.len() as u32, classes, table.bases.len() as u32]);
        ops.ascending(table.marks.keys().map(|g| *g as u32));
        // The class count stands for a mark that never attaches.
        ops.all(table.marks.values().map(|m| (m.0 as u32).min(classes)));
        points.keep(ops, table.marks.values().map(|m| m.1));
        ops.ascending(table.bases.keys().map(|g| *g as u32));
        // One more than the parts there are, zero for a base that attaches nothing.
        let parts = |b: &Option<(u16, _)>| b.as_ref().map_or(0, |b| b.0 as u32 + 1);
        if table.bases.values().any(|b| parts(b) > 255) {
            return refuse("a ligature of more than 254 parts");
        }
        ops.all(table.bases.values().map(parts));
        let all = table.bases.values().flatten().flat_map(|base| &base.1);
        points.write(ops, all.copied());
    }
    Ok(())
}

/// Attachment points, numbered from one in the order they are written.
#[derive(Default)]
struct Points {
    count: u32,
    /// Those that vary, with the front end's rows of what is added.
    varying: Vec<(u32, [u16; 2])>,
}

impl Points {
    /// Writes where points are.
    fn keep(&mut self, ops: &mut Out, points: impl Iterator<Item = Point> + Clone) {
        for side in 0..2 {
            ops.deltas(points.clone().map(|p| p.at[side] as i32));
        }
        for point in points {
            self.count += 1;
            if point.rows != [0; 2] {
                self.varying.push((self.count, point.rows));
            }
        }
    }

    /// Writes which points there are, and then where.
    fn write(&mut self, ops: &mut Out, points: impl Iterator<Item = Option<Point>> + Clone) {
        ops.all(points.clone().map(|p| p.is_some() as u32));
        self.keep(ops, points.flatten());
    }
}

/// The last glyph characters or substitutions lead to.
fn last_glyph(ir: Ir) -> Result<u16> {
    let mut last = 0;
    let mut see = |g: u16| last = last.max(g);
    let (runs, sequences) = characters(ir)?;
    runs.iter().for_each(|r| see((r[2] + r[1] - 1) as u16));
    sequences.iter().for_each(|s| see(s.2 as u16));
    for lookup in ir.lookups(S_GSUB)?.values() {
        match &lookup.work {
            Work::Single(map) => map.values().for_each(|g| see(*g)),
            Work::Alternate(map) | Work::Multiple(map) => {
                map.values().flatten().for_each(|g| see(*g))
            }
            Work::Reverse(tables) => {
                let maps = tables.iter().flat_map(|t| t.map.values());
                maps.for_each(|g| see(*g))
            }
            Work::Match(rules) => rules.iter().for_each(|rule| {
                if let Action::Ligate(g) = rule.action {
                    see(g)
                }
            }),
            _ => {}
        }
    }
    if last == u16::MAX {
        return refuse("glyph 65535 in a substitution or for a character");
    }
    Ok(last)
}

/// `real` glyphs are the font's own; others have no advance. The last is for deleted ones.
fn advances(ir: Ir, real: usize) -> Vec<i32> {
    let glyphs = ir.glyphs() as usize;
    let last = |at: usize, g: usize| ir.w(at + 1 + g.min(ir.w(at) as usize - 1)) as i32;
    let at = ir.section(S_ADVANCES);
    let half = ir.w(H_UPEM) as i32 / 2;
    let advance = |g| match ir.w(at) {
        0 => half,
        _ if g >= real => 0,
        _ => last(at, g),
    };
    (0..=glyphs).map(advance).collect()
}

/// The scripts a font is for, from the front end's words.
pub fn scripts_of(words: &[u16]) -> Result<Own> {
    Ok(own(Ir(words), &characters(Ir(words))?))
}

fn own(ir: Ir, (runs, _): &Characters) -> Own {
    let lists = [S_GSUB, S_GPOS].map(|s| ir.section(s));
    let lists = lists.into_iter().filter(|s| *s != 0);
    let listed = lists.flat_map(|s| ir.tagged(ir.d(s)));
    Own::of(mapped(runs), &listed.map(|script| script.0).collect())
}

/// Characters and their glyphs.
fn mapped(runs: &[[u32; 3]]) -> impl Iterator<Item = (u32, u32)> + '_ {
    runs.iter()
        .flat_map(|[c, n, g]| (0..*n).map(move |i| (c + i, g + i)))
}

/// Adds the glyphs substitutions make of those there are.
fn follow(mut found: Set, tables: &BTreeMap<u16, Lookup>, passes: &[(Set, Vec<u16>)]) -> Set {
    let mut pairs = passes.to_vec();
    for lookup in tables.values() {
        let mut one = |from: u16, to: Vec<u16>| pairs.push((Set::of([from]), to));
        match &lookup.work {
            Work::Single(map) => map.iter().for_each(|(g, to)| one(*g, vec![*to])),
            Work::Alternate(map) | Work::Multiple(map) => {
                map.iter().for_each(|(g, to)| one(*g, to.clone()))
            }
            Work::Reverse(rules) => rules
                .iter()
                .flat_map(|r| &r.map)
                .for_each(|(g, to)| one(*g, vec![*to])),
            Work::Match(rules) => {
                for rule in rules {
                    if let Action::Ligate(to) = rule.action {
                        pairs.push((rule.start.clone(), vec![to]));
                    }
                }
            }
            _ => {}
        }
    }
    loop {
        let before = pairs.len();
        pairs.retain(|(from, to)| {
            let reached = from.meets(&found);
            if reached {
                to.iter().for_each(|g| found.insert(*g));
            }
            !reached
        });
        if pairs.len() == before {
            return found;
        }
    }
}

/// The glyphs text of some scripts can come to, if there are any.
fn boxed_glyphs(
    (runs, sequences): &Characters,
    text: &Own,
    tables: &BTreeMap<u16, Lookup>,
    passes: &[(Set, Vec<u16>)],
) -> Option<metrics::Boxed> {
    let unicode = pmndrs_glyph_unicode::unicode();
    let mapped = mapped(runs).chain(sequences.iter().map(|s| (s.1, s.2)));
    let mapped: Vec<_> = mapped.filter(|m| text.reaches(m.0)).collect();
    // The first stands for characters the font does not have.
    let of = |is: &dyn Fn(u32) -> bool| {
        let glyphs = mapped.iter().filter(|m| is(m.0)).map(|m| m.1 as u16);
        follow(Set::of(glyphs.chain([0])), tables, passes)
    };
    let is_mark = |c: u32| {
        let props = unicode.row(c).shaping;
        props & CHARACTER_MARK != 0 && props & IGNORABLE == 0
    };
    // Even without characters, all of which are then missing.
    let is_any = text.is_all() || !mapped.is_empty();
    is_any.then(|| metrics::Boxed {
        glyphs: of(&|_| true),
        marks: of(&|c| unicode.row(c).shaping & CHARACTER_MARK != 0),
        // Substitutions can make one of the glyph for missing characters too.
        has_marks: runs.is_empty() || of(&is_mark) != Set::of([0]),
        is_whole: false,
    })
}

/// Runs as first character, length and first glyph, then sequences of selector, character and glyph.
type Characters = (Vec<[u32; 3]>, Vec<(u32, u32, u32)>);

fn characters(ir: Ir) -> Result<Characters> {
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
    Ok((runs, sequences))
}

/// Characters as runs of consecutive glyphs, then variation sequences.
fn charmap((runs, sequences): &Characters, out: &mut Out) -> Result<()> {
    out.num(runs.len() as u32);
    let mut end = 0;
    for [first, n, _] in runs {
        out.num(first - end);
        end = first + n;
    }
    out.all(runs.iter().map(|r| r[1] - 1));
    let mut end = 0;
    for [_, n, start] in runs {
        out.signed(*start as i32 - end);
        end = (start + n) as i32;
    }
    out.num(sequences.len() as u32);
    for (selector, c, g) in sequences {
        out.all([*selector, *c, *g]);
    }
    Ok(())
}

/// Where lookups are numbered from that the font does not have itself.
const MADE_UP: u16 = 0xFF00;

/// Lookups with the features that switch each on, or a step of the script by its number.
#[derive(Clone, PartialEq, Eq, Hash)]
enum Doing {
    Lookup(u16, Vec<u16>),
    Step(&'static str),
}

/// A feature, one more than its place, and glyphs it replaces when they stand side by side.
type Test = (u32, Vec<Set>);

/// The table, features found, what is done in order, and what features do on their own.
#[derive(Clone, PartialEq, Eq, Hash)]
struct System {
    table: usize,
    features: Vec<u16>,
    doing: Vec<Doing>,
    tests: Vec<Test>,
    /// The systems that stand in for it in each case of the font's design, if any do.
    others: Vec<usize>,
}

/// How a script is shaped one way.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Setup {
    style: usize,
    version: u32,
    /// For either table the default system and those of languages.
    tables: [(usize, Vec<(u32, usize)>); 2],
    /// Where positions come from, and `REWRITES`.
    how: u32,
}

struct Systems {
    features: Vec<u32>,
    used: [BTreeSet<u16>; 2],
    styles: Vec<Style>,
    systems: Vec<System>,
    /// Sets of each system's tests.
    sets: Vec<Vec<Vec<u32>>>,
    setups: Vec<Setup>,
    /// Scripts the program has, with their setups to the right, to the left and down, none where it
    /// needs what is not finished.
    scripts: Vec<(Script, [Option<usize>; 3])>,
}

struct Lists<'a> {
    ir: Ir<'a>,
    tables: &'a [BTreeMap<u16, Lookup>; 2],
    /// Offsets of scripts and of features by name.
    lists: [(Vec<(u32, usize)>, Vec<(u32, usize)>); 2],
    /// For either table, lookups that stand in for those of features.
    cases: &'a [Vec<Case>; 2],
    /// For a font that stays at its default position, the case that holds there, if any.
    only: Option<[Option<usize>; 2]>,
    names: Vec<u32>,
    /// Lookups that stand in for forms the font has no feature for, with their features.
    made_up: &'a [(u32, u16)],
    systems: Pool<System>,
    used: [BTreeSet<u16>; 2],
}

/// What a system is made for.
struct For<'a> {
    script: &'a Script,
    style: Style,
    stages: scripts::Stages,
    vertical: bool,
    version: u32,
    /// Whether lookups of either table are used, rather than passes.
    uses: [bool; 2],
}

impl For<'_> {
    /// Whether forms are made up where the font has none.
    fn makes_up(&self) -> bool {
        self.style.kind == scripts::Kind::Arabic && &self.script.name == b"Arab"
    }
}

impl Lists<'_> {
    /// What a language system does, in every case of the font's design.
    fn system(&mut self, table: usize, at: usize, whom: &For) -> Result<usize> {
        if let Some(only) = self.only {
            let system = self.system_in(only[table], table, at, whom)?;
            return Ok(self.systems.add(system));
        }
        let mut system = self.system_in(None, table, at, whom)?;
        let mut others = Vec::new();
        for case in 0..self.cases[table].len() {
            others.push(self.system_in(Some(case), table, at, whom)?);
        }
        if others.iter().any(|other| *other != system) {
            system.others = others
                .into_iter()
                .map(|other| self.systems.add(other))
                .collect();
        }
        Ok(self.systems.add(system))
    }

    /// What it does in one case. A system the font does not have only takes the script's steps.
    fn system_in(
        &mut self,
        case: Option<usize>,
        table: usize,
        at: usize,
        whom: &For,
    ) -> Result<System> {
        let ir = self.ir;
        let case = case.map(|case| &self.cases[table][case].lists);
        let list_of = |feature: usize| {
            let found = self.lists[table].1.get(feature);
            let (name, list) = found.copied()?;
            let other = case.and_then(|case| case.get(&(feature as u16)));
            let own = || ir.words(list + 1, ir.w(list) as usize).to_vec();
            Some((name, other.cloned().unwrap_or_else(own)))
        };
        let features = &self.lists[table].1;
        let mut found = BTreeMap::new();
        let mut required = None;
        if at != 0 {
            if ir.w(at) != u16::MAX {
                required = list_of(ir.w(at) as usize);
            }
            for i in ir.words(at + 2, ir.w(at + 1) as usize) {
                // One the font does not have says nothing.
                let Some((name, list)) = list_of(*i as usize) else {
                    continue;
                };
                // The first feature of a name counts.
                found.entry(name).or_insert(list);
            }
        }
        if whom.vertical {
            // Vertical forms are used even where the language does not list them.
            let at = features.iter().position(|f| f.0 == tag(b"vert"));
            if let Some((name, list)) = at.and_then(list_of) {
                found.entry(name).or_insert(list);
            }
        }
        let slot = |name: &u32| self.names.binary_search(name).unwrap() as u16;
        // Stages run one after another, each in the order of the font's lookups.
        let mut stages: Vec<BTreeMap<u16, Vec<u16>>> = vec![BTreeMap::new(); whom.stages.count()];
        for (name, list) in &found {
            let stage = if table == 0 {
                whom.stages.stage(*name)
            } else {
                0
            };
            let lookups: BTreeSet<_> = list.iter().collect();
            for lookup in lookups {
                // Features take part in plans even where passes stand in for their lookups.
                let work = self.tables[table].get(lookup);
                if let Some(work) = work.filter(|_| whom.uses[table]) {
                    if whom.style.is_random(*name) && work.overlaps {
                        return refuse("random alternates of a glyph in several subtables");
                    }
                    stages[stage].entry(*lookup).or_default().push(slot(name));
                    self.used[table].insert(*lookup);
                }
            }
        }
        if table == 0 && whom.makes_up() && !found.keys().any(|name| whom.style.needs(*name)) {
            for (name, lookup) in self.made_up {
                let slots = vec![slot(name), made_up(self.names.len()) as u16];
                stages[whom.stages.stage(tag(b"rlig"))].insert(*lookup, slots);
                self.used[table].insert(*lookup);
            }
        }
        if let Some((name, list)) = required {
            // It runs first, or where the script runs the feature of its name if that takes part.
            let count = self.names.len() as u16;
            let late = if table == 0 {
                whom.stages.stage(name)
            } else {
                0
            };
            let whens = match late {
                0 => vec![(0, count * 3)],
                late => vec![(late, count + slot(&name)), (0, count * 2 + slot(&name))],
            };
            let lookups: BTreeSet<_> = list.iter().collect();
            for lookup in lookups {
                if self.tables[table].contains_key(lookup) {
                    for (stage, when) in &whens {
                        stages[*stage].entry(*lookup).or_default().push(*when);
                    }
                    self.used[table].insert(*lookup);
                }
            }
        }
        let mut doing = Vec::new();
        for (stage, lookups) in stages.into_iter().enumerate() {
            doing.extend(
                lookups
                    .into_iter()
                    .map(|(lookup, slots)| Doing::Lookup(lookup, slots)),
            );
            let steps = whom
                .stages
                .steps
                .iter()
                .filter(|s| table == 0 && s.0 == stage);
            doing.extend(steps.map(|s| Doing::Step(s.1)));
        }
        let mut tests = Vec::new();
        let font = crate::Font::new(ir.0);
        let halant = font.and_then(|font| font.nominal_glyph(whom.script.parameters()[1]));
        for name in if table == 0 { whom.style.tested() } else { &[] } {
            let mut beside = Vec::new();
            let Some(list) = found.get(&tag(name)) else {
                continue;
            };
            for lookup in list {
                let Some(Work::Match(rules)) = self.tables[0].get(lookup).map(|l| &l.work) else {
                    continue;
                };
                let alone = whom.script.tests_alone(whom.version);
                for rule in rules {
                    let has_context = !rule.back.is_empty() || !rule.ahead.is_empty();
                    if (1..=2).contains(&rule.input.len()) && !(alone && has_context) {
                        let sets = [&rule.start].into_iter().chain(&rule.input);
                        let sets: Vec<Set> = sets.cloned().collect();
                        if let ([a, b], Some(halant)) = (&sets[..], halant) {
                            let has = |set: &Set| set.has(halant.to_u32() as u16);
                            beside.extend(has(a).then(|| b.clone()));
                            beside.extend(has(b).then(|| a.clone()));
                        }
                        if matches!(*name, b"rphf" | b"pref") {
                            tests.push((slot(&tag(name)) as u32, sets));
                        }
                    }
                }
            }
            // Of one glyph steps ask whether it has a form on either side of the halant.
            let beside = Set::union(&beside);
            if !beside.is_empty() {
                tests.push((slot(&tag(name)) as u32, vec![beside]));
            }
        }
        let features = found.keys().map(slot).collect();
        Ok(System {
            table,
            features,
            doing,
            tests,
            others: Vec::new(),
        })
    }

    /// The tag a table lists a script under, and where.
    fn listed(&self, table: usize, script: &Script) -> Option<(u32, usize)> {
        let scripts = &self.lists[table].0;
        let find = |t: [u8; 4]| scripts.iter().find(|s| s.0 == tag(&t)).copied();
        let others = [*b"DFLT", *b"dflt", *b"latn"];
        script.tags().into_iter().chain(others).find_map(find)
    }

    fn setup(
        &mut self,
        script: &Script,
        styles: &mut Pool<Style>,
        way: usize,
        passes: &Passes,
        is_own: bool,
    ) -> Result<Option<Setup>> {
        let vertical = way == scripts::DOWN;
        let listed = [0, 1].map(|table| self.listed(table, script));
        let names = listed.map(|listed| listed.map(|l| l.0));
        let mut style = script.style(names[0], vertical);
        let is_joined = matches!(style.kind, scripts::Kind::Arabic | scripts::Kind::Syriac);
        style.stretches = is_joined && self.lists[0].1.iter().any(|f| f.0 == tag(b"stch"));
        // Apple's tables go before OpenType's, but for those of position beside substitutions.
        let has = [S_GSUB, S_GPOS].map(|section| self.ir.section(section) != 0);
        let rewrites = passes.rewrites && (!vertical || !has[0]);
        let trusts = has[1] && (rewrites || style.trusts_positions(names[1]));
        let from = if passes.places && !(!rewrites && has[0] && trusts) {
            FROM_PASSES
        } else if trusts {
            FROM_LOOKUPS
        } else {
            FROM_NOWHERE
        };
        let style = match rewrites {
            true => style.untaught(),
            // Without its letters nothing else is left of what a script asks for.
            false if !is_own => scripts::Style {
                kind: scripts::Kind::Plain,
                ..style
            },
            false => style,
        };
        if !style.is_finished() {
            return Ok(None);
        }
        let is_replaced = self.lists[0].1.iter().any(|f| f.0 == tag(b"rclt"));
        let version = match names[0].map(u32::to_be_bytes) {
            Some(name) if script.tags().contains(&name) => match name[3] {
                n @ (b'2' | b'3') => (n - b'0') as u32,
                _ => 1,
            },
            _ => 0,
        };
        let whom = For {
            script,
            style,
            stages: style.stages(is_replaced, way),
            vertical,
            version,
            uses: [!rewrites, from != FROM_PASSES],
        };
        let mut tables = [(0, Vec::new()), (0, Vec::new())];
        for (table, (default, languages)) in tables.iter_mut().enumerate() {
            let Some((_, at)) = listed[table] else {
                *default = self.system(table, 0, &whom)?;
                continue;
            };
            *default = self.system(table, self.ir.d(at), &whom)?;
            for (language, at) in self.ir.tagged(at + 2) {
                let index = self.system(table, at, &whom)?;
                if language == tag(b"dflt") {
                    *default = index;
                }
                languages.push((language, index));
            }
            languages::settle(languages, *default);
        }
        Ok(Some(Setup {
            style: styles.add(style),
            version,
            tables,
            how: from | if rewrites { REWRITES } else { 0 },
        }))
    }
}

fn systems(
    ir: Ir,
    tables: &[BTreeMap<u16, Lookup>; 2],
    passes: &Passes,
    own: &Own,
    varies: bool,
    cases: &[Vec<Case>; 2],
    made_up: &[(u32, u16)],
) -> Result<Systems> {
    let sections = [S_GSUB, S_GPOS].map(|s| ir.section(s));
    let lists = sections.map(|s| match s {
        0 => Default::default(),
        s => (ir.tagged(ir.d(s)), ir.tagged(ir.d(s + 2))),
    });
    let mut names: BTreeSet<u32> = BTreeSet::new();
    names.extend(lists.iter().flat_map(|l| &l.1).map(|f| f.0));
    if names.contains(&tag(b"trak")) {
        return refuse("a tracking feature");
    }
    let listed = lists.iter().flat_map(|l| &l.0).map(|s| s.0).collect();
    names.extend(
        scripts::all()
            .filter(|script| own.has(&script.name))
            .flat_map(|script| script.style(None, false).known()),
    );
    let mut lists = Lists {
        ir,
        tables,
        lists,
        cases,
        only: (!varies).then(|| {
            let at_rest = |all: &Vec<Case>| all.iter().position(|c| c.condition.holds_at_rest());
            cases.each_ref().map(at_rest)
        }),
        names: names.into_iter().collect(),
        made_up,
        systems: Pool::new(),
        used: Default::default(),
    };
    let mut setups: Pool<Setup> = Pool::new();
    let mut styles = Pool::new();
    let mut scripts = Vec::new();
    // Scripts that are shaped as common characters are not listed.
    let mut all: Vec<_> = scripts::all().chain(scripts::others(&listed)).collect();
    all.sort_by_key(|script| &script.name != b"Zyyy");
    for script in all {
        let is_first = scripts.is_empty();
        let mut ways = [None; 3];
        let is_own = own.has(&script.name);
        for (way, place) in ways.iter_mut().enumerate() {
            let Some(setup) = lists.setup(&script, &mut styles, way, passes, is_own)? else {
                continue;
            };
            *place = Some(setups.add(setup));
        }
        let is_same = scripts
            .first()
            .is_some_and(|first: &(Script, _)| first.1 == ways);
        if is_first || !is_same {
            scripts.push((script, ways));
        }
    }
    Ok(Systems {
        features: lists.names,
        used: lists.used,
        sets: Vec::new(),
        styles: styles.items,
        systems: lists.systems.items,
        setups: setups.items,
        scripts,
    })
}

impl Systems {
    /// What the scripts are written with whose marks are placed by their boxes.
    fn stacked(&self, own: &Own) -> Own {
        let stacks = |setup: &usize| {
            let setup = &self.setups[*setup];
            setup.how & !REWRITES == FROM_NOWHERE
                && self.styles[setup.style].asks() & FALLS_BACK != 0
        };
        let all = self
            .scripts
            .iter()
            // Boxes for text nobody can read are not worth their bytes.
            .filter(|(script, setups)| {
                own.has(&script.name) && setups.iter().flatten().any(stacks)
            });
        let mut names = all.map(|(script, _)| script.name).peekable();
        match names.peek() {
            None => Own::none(),
            // What scripts are left out is shaped as common characters are.
            Some(name) if own.is_all() || name == b"Zyyy" => Own::all(),
            Some(_) => Own::named(names.collect()),
        }
    }

    /// Numbers the sets of tests.
    fn intern(&mut self, low: &mut Lowering) {
        let of = |system: &System| {
            let sets = system
                .tests
                .iter()
                .map(|t| t.1.iter().map(|set| low.add(set)).collect());
            sets.collect()
        };
        self.sets = self.systems.iter().map(of).collect();
    }

    /// Whether a feature can be on where a style is used: the font lists it there, or the style
    /// does without the font.
    fn does(&self, style: usize, name: u32) -> bool {
        let Ok(slot) = self.features.binary_search(&name) else {
            return false;
        };
        let has = |system: usize| self.systems[system].features.contains(&(slot as u16));
        let lists = |system: usize| {
            let mut others = self.systems[system].others.iter();
            has(system) || others.any(|other| has(*other))
        };
        let setups = self.setups.iter().filter(|setup| setup.style == style);
        let mut tables = setups.flat_map(|setup| &setup.tables);
        self.styles[style].known().any(|known| known == name)
            || tables.any(|(default, languages)| {
                lists(*default) || languages.iter().any(|(_, system)| lists(*system))
            })
    }

    /// What steps of each style are told in all scripts that have it.
    fn told(&self) -> Vec<library::Told> {
        let mut all: Vec<Option<library::Told>> = vec![None; self.styles.len()];
        for (script, setups) in &self.scripts {
            for setup in setups.iter().flatten().map(|s| &self.setups[*s]) {
                let mut told = [Bits::NONE; FIRST_FREE as usize];
                told[2] = Bits::all(setup.version);
                let parameters = told[3..].iter_mut().zip(script.parameters());
                parameters.for_each(|(told, value)| *told = Bits::all(value));
                let all = &mut all[setup.style];
                *all = Some(all.map_or(told, |all| library::join(all, told)));
            }
        }
        all.into_iter()
            .map(|told| told.unwrap_or(library::NOTHING))
            .collect()
    }

    /// The place of each system among those of its table.
    fn places(&self) -> Vec<u32> {
        let mut counts = [0; 2];
        let place = |system: &System| {
            counts[system.table] += 1;
            counts[system.table] - 1
        };
        self.systems.iter().map(place).collect()
    }

    /// What stands in for each system in each case of the design.
    fn write_others(&self, out: &mut Out) {
        let places = self.places();
        for table in [0, 1] {
            let own = self.systems.iter().filter(|system| system.table == table);
            let mut rows: Vec<_> = own.map(|system| &system.others).collect();
            while rows.last().is_some_and(|others| others.is_empty()) {
                rows.pop();
            }
            let rows = rows
                .into_iter()
                .map(|others| vec![others.iter().map(|other| places[*other]).into()]);
            out.section(STANDING_IN + table, vec![Column::Tables(rows.collect())]);
        }
    }

    fn write(&self, out: &mut Out, numbers: &[HashMap<u16, u32>; 2], own: &Own) {
        let linked = library::Linked::new(&self.styles, &self.told(), &|style, name| {
            self.does(style, name)
        });
        out.section(FEATURE_NAMES, vec![self.features.iter().copied().into()]);
        linked.write(out, &self.styles, own, &self.features);
        let places = self.places();
        for table in [0, 1] {
            let own: Vec<_> = self.systems.iter().zip(&self.sets).collect();
            let own: Vec<_> = own.into_iter().filter(|s| s.0.table == table).collect();
            // Operations that move glyphs come after those that change them, and steps after these.
            let first = [0, numbers[0].len() as u32][table];
            let doing = own.iter().map(|(system, _)| {
                let ops = system.doing.iter().map(|doing| match doing {
                    Doing::Lookup(lookup, _) => numbers[table][lookup] - first,
                    Doing::Step(step) => numbers[0].len() as u32 + linked.step(step) - 1,
                });
                let slots = system.doing.iter().map(|doing| match doing {
                    Doing::Lookup(_, slots) => vec![slots.iter().map(|s| *s as u32).into()],
                    Doing::Step(_) => vec![[].into()],
                });
                vec![ops.into(), Column::Tables(slots.collect())]
            });
            let features = own.iter().map(|(system, _)| {
                let features = system.features.iter().map(|f| *f as u32);
                vec![features.into()]
            });
            let mut columns = vec![
                Column::Tables(features.collect()),
                Column::Tables(doing.collect()),
            ];
            if table == 0 {
                let tests = own.iter().map(|(system, sets)| {
                    let slots = system.tests.iter().map(|test| test.0);
                    let sets = sets.iter().map(|sets| vec![sets.iter().copied().into()]);
                    vec![slots.into(), Column::Tables(sets.collect())]
                });
                columns.push(Column::Tables(tests.collect()));
            }
            out.section(SUBSTITUTING + table, columns);
        }
        let all = || self.setups.iter();
        let mut columns = vec![
            all().map(|setup| setup.style as u32).into(),
            all().map(|setup| setup.version).into(),
            all().map(|setup| setup.how).into(),
        ];
        for table in [0, 1] {
            columns.push(all().map(|setup| places[setup.tables[table].0]).into());
            let languages = all().map(|setup| {
                let all = setup.tables[table].1.iter();
                vec![
                    all.clone().map(|language| language.0).into(),
                    all.map(|language| places[language.1]).into(),
                ]
            });
            columns.push(Column::Tables(languages.collect()));
        }
        out.section(SETUPS, columns);
        let scripts = self.scripts.iter().map(|(script, setups)| {
            let styles = setups
                .iter()
                .flatten()
                .map(|s| self.styles[self.setups[*s].style]);
            let has_steps = styles.into_iter().any(|style| {
                !matches!(
                    style.kind,
                    scripts::Kind::Plain | scripts::Kind::Untaught(_)
                )
            });
            let parameters = if has_steps {
                script.parameters()
            } else {
                [0; PARAMETERS]
            };
            let setups = setups.map(|setup| setup.map_or(0, |at| at as u32 + 1));
            let name = [tag(&script.name)].into_iter();
            name.chain(parameters).chain(setups).collect::<Vec<_>>()
        });
        out.section(
            SCRIPTS,
            turned(&scripts.collect::<Vec<_>>(), 4 + PARAMETERS),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A class that glyphs of characters and others share is one of the first, and members still
    /// belong to their class.
    #[test]
    fn classes_of_mapped_glyphs_come_first() {
        let kind = |g: u16| [0, 1, 2, 3, 1, 4][usize::from(g)];
        let (mut classes, mut members) = partition(6, |g| vec![kind(g)]);
        let first = number_first([0, 5, 4].into_iter(), &mut classes, &mut members);
        assert_eq!((first, &classes[..]), (3, &[0, 2, 3, 4, 2, 1][..]));
        for (class, member) in members.iter().enumerate() {
            assert_eq!(classes[usize::from(*member)] as usize, class);
        }
    }
}
