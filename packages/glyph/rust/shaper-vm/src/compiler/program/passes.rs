//! Lowers the machines and pairs of Apple's tables to passes: see `program::passes`.

use super::ir::*;
use super::kern::Kerning;
use super::{Lowering, Out, Pool};
use crate::compiler::aat::{self, Action, Hang, Machine, Map, Points, Push, Rewrite, DELETED};
use crate::compiler::{refuse, sound, Result};
use crate::program::wire::*;
use read_fonts::FontRef;
use std::collections::{BTreeMap, BTreeSet};

/// What a font's own tables add to a program.
#[derive(Default)]
pub struct Passes {
    /// One more than the last glyph of the program.
    pub glyphs: u16,
    chains: Vec<aat::Chain>,
    placements: Vec<aat::Placement>,
    choices: Vec<aat::Choice>,
    /// Settings by language.
    languages: Vec<(u32, u16)>,
    tracking: [i32; 2],
    /// Whether the font has passes that substitute glyphs, and that place them.
    pub rewrites: bool,
    pub places: bool,
}

/// A pass as it is written, once its operation has a number.
struct Pass {
    op: u32,
    starts: u32,
    says: u32,
    group: u32,
    bits: u32,
}

#[derive(Default)]
pub struct Lowered {
    rewriting: Vec<Pass>,
    placing: Vec<Pass>,
}

fn bits(all: &[(bool, u32)]) -> u32 {
    all.iter().map(|(is, bit)| *is as u32 * bit).sum()
}

impl Passes {
    pub fn read(font: &FontRef) -> Result<Self> {
        let rewrites = aat::substitutes(font);
        let chains = if rewrites {
            aat::substitutions(font)?
        } else {
            Vec::new()
        };
        Ok(Self {
            glyphs: 0,
            languages: aat::languages(font, &chains)?,
            chains,
            placements: aat::placements(font)?,
            choices: aat::choices(font),
            tracking: aat::tracking(font),
            rewrites,
            places: sound::table(font, b"kerx", sound::has_kerx).is_some(),
        })
    }

    fn rewriting(&self) -> impl Iterator<Item = (usize, &aat::Substitution)> {
        let chains = self.chains.iter().enumerate();
        let all = chains.flat_map(|(group, chain)| {
            let of = move |substitution| (group, substitution);
            chain.substitutions.iter().map(of)
        });
        // One nothing starts never runs.
        all.filter(|s| !s.1.starts.is_empty())
    }

    /// The last glyph they write.
    pub fn last_glyph(&self) -> u16 {
        let mut last = 0;
        let mut see = |glyph: u16| {
            if glyph != DELETED {
                last = last.max(glyph);
            }
        };
        for (_, pass) in self.rewriting() {
            let machine = match &pass.rewrite {
                Rewrite::Each(map) => {
                    map.values().for_each(|glyph| see(*glyph));
                    continue;
                }
                Rewrite::Machine(machine) => machine,
            };
            machine.sums.iter().for_each(|glyph| see(*glyph));
            for action in machine.edges.iter().flat_map(|edge| &edge.actions) {
                match action {
                    Action::Replace(_, map) => {
                        machine.maps[*map].values().for_each(|glyph| see(*glyph));
                    }
                    Action::Insert(_, _, glyphs) => glyphs.iter().for_each(|g| see(*g)),
                    _ => {}
                }
            }
        }
        last
    }

    fn placing(&self) -> impl Iterator<Item = &aat::Placement> {
        self.placements.iter().filter(|p| !p.starts.is_empty())
    }

    pub fn count(&self) -> usize {
        self.rewriting().count() + self.placing().count()
    }

    /// Machines in the order of their operations, and whether each moves glyphs.
    pub fn machines(&self) -> impl Iterator<Item = (&Machine, bool)> {
        let rewriting = self.rewriting().filter_map(|(_, s)| match &s.rewrite {
            Rewrite::Machine(machine) => Some((machine, false)),
            Rewrite::Each(_) => None,
        });
        let placing = self.placing().filter_map(|p| match &p.kerning {
            aat::Kerning::Machine(machine) => Some((machine, true)),
            aat::Kerning::Pairs(_) => None,
        });
        rewriting.chain(placing)
    }

    /// Writes operations, whose numbers go on from `first`.
    pub fn lower(
        &self,
        first: u32,
        marks: u32,
        low: &mut Lowering,
        kerning: &mut Kerning,
        ops: &mut Out,
    ) -> Result<Lowered> {
        let mut all = Lowered::default();
        let start = |low: &mut Lowering, starts: &BTreeSet<u16>| {
            let glyphs = starts.iter().copied().filter(|glyph| *glyph < self.glyphs);
            let gone = bits(&[(starts.contains(&DELETED), STARTS_GONE)]);
            (low.add(&Set::of(glyphs)), gone)
        };
        for (group, pass) in self.rewriting() {
            let (starts, gone) = start(low, &pass.starts);
            match &pass.rewrite {
                Rewrite::Each(map) => {
                    ops.all([SINGLE as u32, marks]);
                    ops.runs(self.within(map));
                }
                Rewrite::Machine(machine) => {
                    let says = MARKS_ALL | bits(&[(machine.can_idle, IDLES)]);
                    ops.all([MACHINE as u32, marks, says]);
                }
            }
            all.rewriting.push(Pass {
                op: first + all.rewriting.len() as u32,
                starts,
                says: gone
                    | bits(&[
                        (pass.along[0], ACROSS),
                        (pass.along[1], DOWN),
                        (pass.backward[0], TURNED_FORWARD),
                        (pass.backward[1], TURNED_BACKWARD),
                        (self.chains[group].looks_again, LOOKS_AGAIN),
                    ]),
                group: group as u32,
                bits: pass.flags,
            });
        }
        for pass in self.placing() {
            let (starts, gone) = start(low, &pass.starts);
            let says = MARKS_ALL | bits(&[(pass.crosses, CROSSES), (pass.is_unasked, UNASKED)]);
            match &pass.kerning {
                aat::Kerning::Pairs(pairs) => {
                    ops.all([KERN as u32, marks, says]);
                    kerning.lower(&[(self.pairs(pairs)?, false)], ops);
                }
                aat::Kerning::Machine(machine) => {
                    let says = says | bits(&[(machine.can_idle, IDLES)]);
                    ops.all([MACHINE as u32, marks, says]);
                }
            }
            all.placing.push(Pass {
                op: first + (all.rewriting.len() + all.placing.len()) as u32,
                starts,
                says: gone
                    | bits(&[
                        (pass.horizontal, ACROSS),
                        (!pass.horizontal, DOWN),
                        (pass.backward[0], TURNED_FORWARD),
                        (pass.backward[1], TURNED_BACKWARD),
                    ]),
                group: 0,
                bits: 0,
            });
        }
        Ok(all)
    }

    /// Glyphs of a map that can be in a run, and their values.
    fn within<'a>(&'a self, map: &'a Map) -> impl Iterator<Item = (&'a u16, &'a u16)> + Clone {
        let is = |glyph: u16| glyph < self.glyphs || glyph == DELETED;
        map.iter().filter(move |(glyph, _)| is(**glyph))
    }

    fn map(&self, map: &Map, out: &mut Out) {
        let of = self.within(map);
        out.num(of.clone().count() as u32);
        out.ascending(of.clone().map(|(glyph, _)| *glyph as u32));
        out.deltas(of.map(|(_, value)| *value as i32));
    }

    fn pairs(&self, pairs: &aat::Pairs) -> Result<PairTable> {
        let within = |map: &Map| -> BTreeMap<u16, u16> {
            let glyphs = map.iter().filter(|(glyph, _)| **glyph < self.glyphs);
            glyphs.map(|(glyph, number)| (*glyph, *number)).collect()
        };
        let mut cells = Vec::new();
        for row in &pairs.cells {
            let value = |value: &i32| {
                let sides = [i16::try_from(*value).ok()?, 0, 0, 0];
                let first = Value {
                    sides,
                    rows: [0; 4],
                };
                Some((first, Value::default()))
            };
            let Some(row) = row.iter().map(value).collect::<Option<Vec<_>>>() else {
                return refuse("a kerning distance of more than 16 bits");
            };
            cells.push(row);
        }
        let none = (Value::default(), Value::default());
        let gone = |map: &Map| map.get(&DELETED).map(|number| *number as usize);
        let kerns_gone = gone(&pairs.rows).is_some_and(|row| cells[row].iter().any(|v| *v != none))
            || gone(&pairs.columns).is_some_and(|c| cells.iter().any(|row| row[c] != none));
        if kerns_gone {
            return refuse("kerning of deleted glyphs");
        }
        let (rows, columns) = (within(&pairs.rows), within(&pairs.columns));
        let some: usize = cells.iter().flatten().filter(|v| **v != none).count();
        if some * 4 < cells.len() * columns.len().min(cells.first().map_or(0, Vec::len)) {
            let seconds = |row: &u16| {
                let of = |(glyph, column): (&u16, &u16)| {
                    let value = cells[*row as usize][*column as usize];
                    (value != none).then_some((*glyph, value))
                };
                columns.iter().filter_map(of).collect()
            };
            let rows = rows.iter().map(|(glyph, row)| (*glyph, seconds(row)));
            return Ok(PairTable::Glyphs(rows.collect()));
        }
        cells.iter_mut().for_each(|row| row.insert(0, none));
        Ok(PairTable::Classes {
            rows,
            columns: columns.into_iter().map(|(g, c)| (g, c + 1)).collect(),
            cells,
        })
    }

    /// Writes a machine: the class of each class of glyphs, by its first member, then its tables.
    pub fn machine(
        &self,
        machine: &Machine,
        moves: bool,
        members: &[u16],
        out: &mut Out,
    ) -> Result<()> {
        out.all([moves as u32, machine.column(DELETED) as u32]);
        out.num(members.len() as u32);
        out.all(members.iter().map(|glyph| machine.column(*glyph) as u32));
        // The first state is where nothing goes on.
        let mut lists: Pool<&[Action]> = Pool::new();
        lists.add(&[]);
        let mut edges: Pool<[u32; 3]> = Pool::new();
        let width = machine.starts.len();
        let mut cells = vec![edges.add([0; 3]) as u32; width];
        for cell in machine.table.iter().flatten() {
            let edge = &machine.edges[*cell];
            cells.push(edges.add(if edge.halts {
                [0; 3]
            } else {
                let flags = bits(&[(edge.stays, STAY), (edge.cuts, CUTS), (edge.acts, ACTS)]);
                let list = lists.add(&edge.actions);
                [edge.next as u32 + 1, flags, list as u32]
            }) as u32);
        }
        out.num(width as u32);
        out.num(cells.len() as u32);
        out.all(cells);
        out.num(edges.items.len() as u32);
        for word in 0..3 {
            out.all(edges.items.iter().map(|edge| edge[word]));
        }
        // Maps to glyphs, or that of glyphs by sum and maps to numbers, and those to points.
        let actions = || lists.items.iter().copied().flatten();
        let folds = actions().any(|action| matches!(action, Action::Fold(..)));
        if folds {
            out.all([1, machine.sums.len() as u32]);
            out.ascending(0..machine.sums.len() as u32);
            out.deltas(machine.sums.iter().map(|glyph| *glyph as i32));
        }
        out.num(machine.maps.len() as u32);
        machine.maps.iter().for_each(|map| self.map(map, out));
        if !folds {
            out.num(0);
        }
        let nowhere = Points::new();
        let points = || [&nowhere].into_iter().chain(&machine.points);
        out.num(points().count() as u32);
        for points in points() {
            let points = points
                .iter()
                .filter(|p| *p.0 < self.glyphs || *p.0 == DELETED);
            out.num(points.clone().count() as u32);
            out.ascending(points.clone().map(|p| *p.0 as u32));
            out.deltas(points.clone().map(|p| p.1 .0 as i32));
            out.deltas(points.map(|p| p.1 .1 as i32));
        }
        out.num(lists.items.len() as u32 - 1);
        for list in &lists.items[1..] {
            for action in *list {
                self.action(action, out)?;
            }
            out.num(DONE);
        }
        Ok(())
    }

    fn action(&self, action: &Action, out: &mut Out) -> Result<()> {
        let at = |at: &aat::At| bits(&[(*at == aat::At::Mark, AT_MARK)]);
        match action {
            Action::NeedsMark => out.all([NEEDS, 1]),
            Action::Mark => out.num(MARK),
            Action::Close => out.num(CLOSE),
            Action::Swap(counts, flips) => {
                let [first, last] = counts.map(u32::from);
                // Those from the end come first.
                let mut lots = [(4 - last..4).collect(), Vec::from_iter(0..first)];
                for (lot, _) in lots.iter_mut().zip([flips[1], flips[0]]).filter(|l| l.1) {
                    lot.reverse();
                }
                let order = lots.concat().into_iter().enumerate();
                let order: u32 = order.map(|(i, from)| from << (i * 2)).sum();
                out.all([SWAP, first, last, order]);
            }
            Action::Replace(place, map) => out.all([REPLACE, at(place), *map as u32]),
            Action::Insert(place, before, glyphs) => {
                let how = at(place) | bits(&[(*before, BEFORE)]);
                out.all([PUT_IN, how, glyphs.len() as u32]);
                out.all(glyphs.iter().map(|glyph| *glyph as u32));
            }
            Action::Push(how) => {
                let how = match how {
                    Push::Always => 0,
                    Push::Once => ONCE,
                    Push::AmongFew => AMONG_FEW,
                };
                out.all([PUSH, how]);
            }
            Action::Clear => out.all([SHIFT, 0, 0]),
            Action::Fold(terms, falls_short) => {
                out.all([FOLD, *falls_short as u32, 0, terms.len() as u32]);
                let terms = terms.iter();
                out.all(terms.map(|t| (t.map * 2 + t.ends_sum as usize) as u32));
            }
            Action::Shift(list) => {
                // An odd one is the last, unless it is for the end of the text, which can only be the
                // first. Room for more counts too.
                let count = list
                    .iter()
                    .skip(1)
                    .position(|d| d & 1 != 0)
                    .map_or(list.len(), |i| i + 2);
                out.all([SHIFT, list.len() as u32, count as u32]);
                let distances = list[..count].iter().map(|by| *by as i32);
                distances.for_each(|by| out.signed((by & !1) * 2 | by & 1));
            }
            Action::Retrace(list) => {
                out.all([SHIFT, KEEPS, list.len() as u32]);
                list.iter().for_each(|by| out.signed(*by as i32 * 2));
            }
            Action::Hang(Hang::By(x, y)) => {
                out.num(HANG);
                out.signed(*x);
                out.signed(*y);
                // No glyph has a point in the first map.
                out.all([0, 0]);
            }
            Action::Hang(Hang::Points(on, by)) => {
                out.all([HANG, 0, 0, *on as u32 + 1, *by as u32 + 1]);
            }
            Action::Hang(Hang::Missing) => out.all([NEEDS, 0]),
        }
        Ok(())
    }

    /// Writes when passes run.
    pub fn write(&self, lowered: &Lowered, out: &mut Out) {
        out.num(self.chains.len() as u32);
        for passes in [&lowered.rewriting, &lowered.placing] {
            out.num(passes.len() as u32);
            for pass in passes {
                out.all([pass.op, pass.starts]);
                out.all([pass.says, pass.group, pass.bits]);
            }
        }
        let key = |kind: u16, setting: u16| (kind as u32) << 16 | setting as u32;
        out.num((self.choices.len() + self.languages.len()) as u32);
        for choice in &self.choices {
            out.all([u32::from_be_bytes(choice.tag), choice.least]);
            out.all([key(choice.kind, choice.setting), choice.is_value as u32]);
            // Settings that are not exclusive come in pairs, of which one is on.
            out.num(key(u16::MAX, if choice.is_exclusive { 0 } else { !1 }));
        }
        for (language, setting) in &self.languages {
            // All that a language asks for counts.
            out.all([
                language | LANGUAGE,
                0,
                key(aat::LANGUAGES, *setting),
                0,
                u32::MAX,
            ]);
        }
        for chain in &self.chains {
            out.num(chain.default);
            let switches = chain.switches.iter();
            let switches = switches.flat_map(|s| aat::turned_by(s).map(move |by| (by, s)));
            let switches: Vec<_> = switches.collect();
            out.num(switches.len() as u32);
            for ((kind, setting), switch) in switches {
                out.all([key(kind, setting), switch.keep, switch.add]);
            }
        }
        self.tracking.iter().for_each(|by| out.signed(*by));
    }
}

/// A machine of the legacy kern table, over states and classes the front end read.
pub fn legacy(
    glyphs: &BTreeMap<u16, u16>,
    classes: u16,
    entries: &[(u16, u16, Option<Vec<i16>>)],
) -> Machine {
    use crate::format::*;
    const OUTSIDE: u16 = 1;
    let mut edges = Pool::new();
    let cells: Vec<usize> = entries
        .iter()
        .enumerate()
        .map(|(cell, (next, flags, values))| {
            let is = |bit: u16| flags & bit != 0;
            let mut actions = Vec::new();
            if is(KERN_ENTRY_PUSH) {
                actions.push(Action::Push(Push::AmongFew));
            }
            match values {
                Some(values) if values.is_empty() => actions.push(Action::Clear),
                Some(values) => actions.push(Action::Shift(values.clone())),
                None => {}
            }
            edges.add(aat::Edge {
                next: *next as usize,
                halts: is(KERN_ENTRY_INVALID),
                stays: is(KERN_ENTRY_STAY),
                acts: false,
                cuts: !is(KERN_ENTRY_SAFE) && cell % classes as usize != aat::END,
                actions,
            })
        })
        .collect();
    Machine {
        class_of: glyphs.clone(),
        outside: OUTSIDE,
        starts: vec![true; classes as usize],
        table: cells.chunks(classes as usize).map(<[_]>::to_vec).collect(),
        edges: edges.items,
        cells: cells.len(),
        ..Machine::default()
    }
}
