//! Lowers the machines and pairs of Apple's tables to passes: see `program::passes`.

use super::ir::*;
use super::kern::Kerning;
use super::{turned, Column, Lowering, Out, Pool};
use crate::compiler::aat::{self, Action, Hang, Machine, Map, Push, DELETED};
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
    /// Names of languages, none for text without one, and the settings that they turn on.
    pub languages: Vec<(Option<String>, u16)>,
    pub tracking: [i32; 2],
    /// Whether the font has passes that substitute glyphs, and that place them.
    pub rewrites: bool,
    pub places: bool,
}

/// Rows of `REWRITING` and of `MOVING`.
#[derive(Default)]
pub struct Lowered {
    rewriting: Vec<Vec<u32>>,
    placing: Vec<Vec<u32>>,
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
            languages: aat::languages(font, &chains),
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
            let machine = &pass.rewrite;
            machine.sums.values().for_each(|glyph| see(*glyph));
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

    /// What records can come to with the glyphs of each set, and those that come up beside any.
    pub fn becomes(&self) -> Vec<(Set, Vec<u16>)> {
        let mut all = Vec::new();
        // Those of deleted glyphs too, as any glyph may have been deleted.
        let mut anywhere = Vec::new();
        let mut follow = |map: &Map, anywhere: &mut Vec<u16>| {
            all.extend(map.iter().map(|(from, to)| (Set::of([*from]), vec![*to])));
            anywhere.extend(map.get(&DELETED));
        };
        let mut sums = Vec::new();
        for (_, pass) in self.rewriting() {
            let machine = &pass.rewrite;
            let mut maps = BTreeSet::new();
            for action in machine.edges.iter().flat_map(|edge| &edge.actions) {
                match action {
                    Action::Replace(_, map) => {
                        maps.insert(*map);
                    }
                    Action::Insert(_, _, glyphs) => anywhere.extend(glyphs),
                    _ => {}
                }
            }
            for map in maps {
                follow(&machine.maps[map], &mut anywhere);
            }
            for (places, wholes) in &machine.wholes {
                if places.contains(&DELETED) {
                    anywhere.extend(wholes);
                }
                let places = places.iter().copied().filter(|glyph| *glyph < self.glyphs);
                sums.push((Set::of(places), wholes.iter().copied().collect()));
            }
        }
        all.extend(sums);
        all.push((Set::of(0..self.glyphs), anywhere));
        all.iter_mut()
            .for_each(|(_, to)| to.retain(|g| *g < self.glyphs));
        all
    }

    fn placing(&self) -> impl Iterator<Item = &aat::Placement> {
        self.placements.iter().filter(|p| !p.starts.is_empty())
    }

    pub fn count(&self) -> usize {
        self.rewriting().count() + self.placing().count()
    }

    /// Machines in the order of their operations, and whether each moves glyphs.
    pub fn machines(&self) -> impl Iterator<Item = (&Machine, bool)> {
        let rewriting = self.rewriting().map(|(_, s)| (&s.rewrite, false));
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
            ops.all([MACHINE as u32, marks, MARKS_ALL]);
            let says = bits(&[
                (pass.along[0], ACROSS),
                (pass.along[1], DOWN),
                (pass.backward[0], TURNED_FORWARD),
                (pass.backward[1], TURNED_BACKWARD),
                (self.chains[group].looks_again, LOOKS_AGAIN),
            ]);
            let op = first + all.rewriting.len() as u32;
            let row = vec![op, starts, gone | says, group as u32, pass.flags];
            all.rewriting.push(row);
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
                    let mut says = says;
                    if let Some(does) = machine.does.as_ref().filter(|_| pass.crosses) {
                        let (set, gone) = start(low, does);
                        let gone = bits(&[(gone != 0, DOES_GONE)]);
                        says |= IDLES | gone | set << DOES_SHIFT;
                    }
                    ops.all([MACHINE as u32, marks, says]);
                }
            }
            let says = bits(&[
                (pass.horizontal, ACROSS),
                (!pass.horizontal, DOWN),
                (pass.backward[0], TURNED_FORWARD),
                (pass.backward[1], TURNED_BACKWARD),
            ]);
            let op = first + (all.rewriting.len() + all.placing.len()) as u32;
            all.placing.push(vec![op, starts, gone | says]);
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
        let says = bits(&[(moves, MOVES), (machine.does.is_some(), IDLES)]);
        out.all([says, machine.column(DELETED) as u32]);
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
                let flags = bits(&[(edge.stays, STAY), (edge.cuts, CUTS)]);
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
            out.ascending(machine.sums.keys().map(|sum| *sum as u32));
            out.deltas(machine.sums.values().map(|glyph| *glyph as i32));
        }
        if moves {
            out.num(0);
        }
        let points = machine.points.len() as u32 + moves as u32;
        out.num(machine.maps.len() as u32 + points);
        machine.maps.iter().for_each(|map| self.map(map, out));
        if moves {
            out.num(0);
        }
        for points in &machine.points {
            let points = points
                .iter()
                .filter(|p| *p.0 < self.glyphs || *p.0 == DELETED);
            out.num(points.clone().count() as u32);
            out.ascending(points.clone().map(|p| *p.0 as u32));
            out.deltas(points.map(|p| p.1 .0 as i32 & 0xFFFF | (p.1 .1 as i32) << 16));
        }
        if !folds && !moves {
            out.num(0);
        }
        out.num(lists.items.len() as u32 - 1);
        for list in &lists.items[1..] {
            out.num(list.len() as u32);
            list.iter().for_each(|action| self.action(action, out));
        }
        Ok(())
    }

    fn action(&self, action: &Action, out: &mut Out) {
        let at = |at: &aat::At| bits(&[(*at == aat::At::Mark, AT_MARK)]);
        let signed = |by: i32| (by << 1 ^ by >> 31) as u32;
        let is_on = |is: &bool| *is as u32;
        let (kind, a, map, words) = match action {
            Action::NeedsMark => (NEEDS, 1, 0, vec![]),
            Action::Mark => (MARK, 0, 0, vec![]),
            Action::Close => (CLOSE, 0, 0, vec![]),
            Action::Swap([first, last], [flips_first, flips_last]) => {
                // All of it is turned around, and then each part again that keeps its order.
                let (first, last) = (*first as u32, *last as u32);
                let mut parts = vec![[0, 1], [last * 2, first * 2 + 1]];
                parts.extend((!flips_last && last > 1).then_some([0, last * 2]));
                parts.extend((!flips_first && first > 1).then_some([first * 2 + 1, 1]));
                (FLIP, (first + last).max(1), 0, parts.concat())
            }
            Action::Replace(place, map) => (REPLACE, at(place), *map as u32, vec![]),
            Action::Insert(place, before, glyphs) => {
                let how = at(place) | bits(&[(*before, BEFORE)]);
                (
                    PUT_IN,
                    how,
                    0,
                    glyphs.iter().map(|glyph| *glyph as u32).collect(),
                )
            }
            Action::Push(Push::Always) => (PUSH, 0, 0, vec![]),
            Action::Push(Push::Once) => (PUSH, ONCE, 0, vec![]),
            Action::Push(Push::AmongFew) => (PUSH, AMONG_FEW, 0, vec![]),
            Action::Clear => (SHIFT, 0, 0, vec![]),
            Action::Fold(terms, falls_short) => {
                let term = |term: &aat::Term| term.map as u32 * 2 + is_on(&term.ends_sum);
                (
                    FOLD,
                    is_on(falls_short),
                    0,
                    terms.iter().map(term).collect(),
                )
            }
            Action::Shift(list) => {
                // An odd one is the last, unless it is for the end of the text, which can only be the
                // first. Room for more counts too.
                let end = list.iter().skip(1).position(|d| d & 1 != 0);
                let count = end.map_or(list.len(), |i| i + 2);
                let distance = |by: &i16| signed((*by as i32 & !1) * 2 | *by as i32 & 1);
                (
                    SHIFT,
                    list.len() as u32,
                    0,
                    list[..count].iter().map(distance).collect(),
                )
            }
            Action::Retrace(list) => {
                let distance = |by: &i16| signed(*by as i32 * 2);
                (SHIFT, KEEPS, 0, list.iter().map(distance).collect())
            }
            // No glyph has a point in the first map.
            Action::Hang(Hang::By(x, y)) => (HANG, 0, 0, vec![signed(*x), signed(*y), 0, 0]),
            Action::Hang(Hang::Points(on, by)) => {
                (HANG, 0, 0, vec![0, 0, *on as u32 + 1, *by as u32 + 1])
            }
            Action::Hang(Hang::Missing) => (NEEDS, 0, 0, vec![]),
        };
        out.all([kind, a, map, words.len() as u32]);
        out.all(words);
    }

    /// Writes when passes run.
    pub fn write(&self, lowered: &Lowered, out: &mut Out) {
        let key = |kind: u16, setting: u16| (kind as u32) << 16 | setting as u32;
        let switches = self.chains.iter().map(|chain| {
            let switches = chain.switches.iter();
            let switches = switches.flat_map(|s| aat::turned_by(s).map(move |by| (by, s)));
            let row = |((kind, setting), s): ((u16, u16), &aat::Switch)| {
                vec![key(kind, setting), s.keep, s.add]
            };
            turned(&switches.map(row).collect::<Vec<_>>(), 3)
        });
        let defaults = self.chains.iter().map(|chain| chain.default);
        let switches = Column::Tables(switches.collect());
        out.section(GROUPS, vec![defaults.into(), switches]);
        out.section(REWRITING, turned(&lowered.rewriting, 5));
        out.section(MOVING, turned(&lowered.placing, 3));
        let choices = self.choices.iter().map(|choice| {
            // Settings that are not exclusive come in pairs, of which one is on.
            let family = key(u16::MAX, if choice.is_exclusive { 0 } else { !1 });
            let (tag, name) = (
                u32::from_be_bytes(choice.tag),
                key(choice.kind, choice.setting),
            );
            vec![tag, choice.least, name, choice.is_value as u32, family]
        });
        let mut rules = LANGUAGE..;
        let languages = self.languages.iter().map(|(language, setting)| {
            // All that a language asks for counts.
            let name = key(aat::LANGUAGES, *setting);
            let rule = language.as_ref().and_then(|_| rules.next());
            vec![rule.map_or(LANGUAGE, |rule| rule + 1), 0, name, 0, u32::MAX]
        });
        out.section(
            CHOICES,
            turned(&choices.chain(languages).collect::<Vec<_>>(), 5),
        );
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
    let begins = |(next, flags, values): &(u16, u16, Option<Vec<i16>>)| {
        *next != 0 || flags & KERN_ENTRY_PUSH != 0 || values.is_some()
    };
    let mut edges = Pool::new();
    let cells: Vec<usize> = entries
        .iter()
        .map(|(next, flags, values)| {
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
                cuts: !is(KERN_ENTRY_SAFE),
                actions,
            })
        })
        .collect();
    Machine {
        class_of: glyphs.clone(),
        outside: OUTSIDE,
        starts: entries[..classes as usize].iter().map(begins).collect(),
        table: cells.chunks(classes as usize).map(<[_]>::to_vec).collect(),
        edges: edges.items,
        cells: cells.len(),
        ..Machine::default()
    }
}
