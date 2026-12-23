//! State machines: tables of the library and of fonts share one layout.
//!
//! An automaton reads one symbol after another. A symbol has a class, and state and class name an
//! edge: the next state, flags, and an operand that whoever runs the automaton gives its meaning.
//! `scan` reads categories and labels syllables with it. A `Transducer` reads glyphs, and its
//! operands name lists of actions.

use super::load::{split, Program, Reader, Shape};
use super::passes::Gate;
use super::record::*;
use super::script::{CATEGORY_SHIFT, POSITION_SHIFT};
use super::wire::*;
use alloc::vec::Vec;

#[derive(Clone, Copy, Default)]
pub(super) struct Edge {
    /// Zero where nothing goes on.
    pub next: u32,
    pub flags: u32,
    pub operand: u32,
}

pub(super) struct Automaton {
    /// The class of each symbol, or `PAST`.
    classes: Vec<u32>,
    width: usize,
    /// The number of an edge, by state and then class.
    cells: Vec<u32>,
    edges: Vec<Edge>,
}

/// An automaton over classes of glyphs that acts on the run it reads.
pub(super) struct Transducer {
    automaton: Automaton,
    /// The class of a deleted glyph.
    gone: u32,
    /// Whether it moves glyphs, or changes them.
    pub moves: bool,
    /// Whether HarfBuzz leaves it out of a text it has nothing to do in.
    idles: bool,
}

impl Automaton {
    /// Reads one, and checks that whatever it reads next it stays inside its tables.
    pub fn read(r: &mut Reader) -> Option<Self> {
        let n = r.count();
        let classes = r.all(n);
        let width = r.num() as usize;
        let n = r.count();
        let cells = r.all(n);
        let n = r.count();
        let [next, flags, operands] = [0; 3].map(|_| r.all(n));
        let edges = next.into_iter().zip(flags).zip(operands);
        let edges = edges.map(|((next, flags), operand)| Edge {
            next,
            flags,
            operand,
        });
        let edges: Vec<_> = edges.collect();
        let states = cells.len().checked_div(width)?;
        let is_sound = states > START as usize
            && cells.len() == states * width
            && cells.iter().all(|edge| (*edge as usize) < edges.len())
            && edges.iter().all(|edge| (edge.next as usize) < states)
            && classes.iter().all(|c| *c == PAST || (*c as usize) < width);
        is_sound.then_some(Self {
            classes,
            width,
            cells,
            edges,
        })
    }

    /// Links operands that count lists from one to where those are.
    fn link(&mut self, lists: &[u32]) -> Option<()> {
        for edge in self.edges.iter_mut().filter(|edge| edge.operand != 0) {
            edge.operand = *lists.get(edge.operand as usize - 1)?;
        }
        Some(())
    }

    /// Symbols it does not know are looked past.
    #[inline(always)]
    pub fn class(&self, symbol: u32) -> u32 {
        self.classes.get(symbol as usize).copied().unwrap_or(PAST)
    }

    /// The edge for a class that is not `PAST`.
    #[inline(always)]
    pub fn edge(&self, state: u32, class: u32) -> Edge {
        self.edges[self.cells[state as usize * self.width + class as usize] as usize]
    }
}

/// Runs an automaton over a run, between the categories of what is around it, and labels records
/// or the syllables it accepts: see `SCAN`.
pub(super) fn scan(automaton: &Automaton, [before, after]: [Option<u32>; 2], run: &mut Run) {
    let count = run.glyphs.len();
    run.side.resize(count, 0);
    let outside = |state: u32, category: Option<u32>| {
        let class = automaton.class(category?);
        (class != PAST).then(|| automaton.edge(state, class))
    };
    let class = |run: &Run, at: usize| automaton.class(run.side[at] >> CATEGORY_SHIFT & 255);
    let following = |run: &Run, from: usize| {
        let read = |at: &usize| class(run, *at) != PAST;
        (from..count).find(read).unwrap_or(count)
    };
    let label = |run: &mut Run, at: usize, label: u32| {
        if label != 0 {
            let side = &mut run.side[at];
            *side = *side & !(255 << POSITION_SHIFT) | label << POSITION_SHIFT;
        }
    };
    let mut state = outside(START, before).map_or(START, |edge| edge.next.max(START));
    let mut start = following(run, 0);
    let (mut at, mut last) = (start, None);
    // The longest syllable so far: where it ends, its last record, and the edge to that.
    let mut found: Option<(usize, usize, Edge)> = None;
    let mut serial = 1;
    loop {
        let edge = if at < count {
            automaton.edge(state, class(run, at))
        } else {
            Edge::default()
        };
        let Edge {
            next,
            flags,
            operand,
        } = edge;
        if next != 0 {
            let accepts = flags & ACCEPTS != 0;
            if !accepts {
                label(run, at, operand & 255);
            }
            match last {
                // What a syllable has in it is marked when it ends.
                _ if accepts && last.is_some() => {}
                Some(last) => {
                    label(run, last, operand >> 8 & 255);
                    if flags & LINKS != 0 {
                        run.joined(last, at + 1);
                    } else if flags & (WAITS | REACHES) != 0 {
                        run.unsafe_to_concat(last, at + 1);
                    }
                }
                None if flags & REACHES != 0 => {
                    // From the last syllable's end, with what is looked past between the two.
                    let read = |at: &usize| accepts && class(run, *at) != PAST;
                    let from = (0..start).rev().find(read).unwrap_or(0);
                    run.unsafe_to_concat(from, at + 1);
                }
                None => {}
            }
            last = Some(at);
            state = next;
            at = following(run, at + 1);
            if accepts {
                found = last.map(|last| (at, last, edge));
            }
            continue;
        }
        // The text cannot go on, or is over.
        let accepted = found.take();
        if accepted.is_some_and(|found| found.0 < at) {
            // It read on for nothing, and stopped here.
            run.unsafe_to_concat(start, (at + 1).min(count));
        }
        let Some((end, last_in, edge)) = accepted else {
            if at < count {
                // Nothing starts with this record. It is passed over.
                start = following(run, start + 1);
                (at, state, last) = (start, START, None);
                continue;
            }
            break;
        };
        for side in &mut run.side[start..end] {
            *side = *side & !255 | serial << 4 | edge.operand & 15;
        }
        run.unsafe_to_break(start, end);
        if edge.flags & WAITS != 0 {
            run.unsafe_to_concat(last_in, (end + 1).min(count));
        }
        serial = serial % 15 + 1;
        (start, at, state, last) = (end, end, START, None);
        if start == count {
            break;
        }
    }
    if let (Some(last), Some(edge)) = (last, outside(state, after)) {
        label(run, last, edge.operand >> 8 & 255);
        if edge.flags & LINKS != 0 {
            run.joined(last, count);
        } else if edge.flags & WAITS != 0 {
            run.unsafe_to_concat(last, count);
        }
    }
}

impl Transducer {
    /// Reads one, whose lists go to the code.
    /// Lists are checked, for they are trusted later: what they write has to be one of `glyphs`.
    pub fn read(
        r: &mut Reader,
        [classes, glyphs]: [usize; 2],
        code: &mut Vec<u32>,
    ) -> Option<Self> {
        let is_glyph = |glyph: &u32| (*glyph as usize) < glyphs || *glyph == GONE;
        let says = r.num();
        let moves = says & MOVES != 0;
        let gone = r.num();
        let mut automaton = Automaton::read(r)?;
        let is_total = automaton.classes.len() == classes
            && (automaton.classes.iter().chain([&gone])).all(|c| (*c as usize) < automaton.width);
        if !is_total {
            return None;
        }
        // Maps to glyphs, and to other numbers.
        let mut maps = [Vec::new(), Vec::new()];
        for (kind, places) in maps.iter_mut().enumerate() {
            for _ in 0..r.count() {
                places.push(code.len() as u32);
                let n = r.count();
                code.push(n as u32);
                r.column(n, Shape::Ascending, code);
                let from = code.len();
                r.column(n, Shape::Deltas, code);
                if kind == 0 && !code[from..].iter().all(is_glyph) {
                    return None;
                }
            }
        }
        let [to_glyphs, to_numbers] = maps;
        let mut lists = Vec::new();
        for _ in 0..r.count() {
            lists.push(code.len() as u32);
            loop {
                let at = code.len();
                r.column(3, Shape::Plain, code);
                let n = r.count();
                code.push(n as u32);
                if r.short {
                    return None;
                }
                let action = code[at];
                if action == DONE {
                    break;
                }
                if matches!(action, REPLACE | FOLD) {
                    code[at + 2] = *to_glyphs.get(code[at + 2] as usize)?;
                }
                let is_sound = match action {
                    NEEDS..=PUSH => true,
                    FLIP..=FOLD => !moves,
                    SHIFT => moves,
                    HANG => moves && n == 4,
                    _ => false,
                };
                if !is_sound {
                    return None;
                }
                r.column(n, Shape::Plain, code);
                for (i, word) in code[at + 4..].iter_mut().enumerate() {
                    *word = match action {
                        PUT_IN if !is_glyph(word) => return None,
                        FOLD => to_numbers.get(*word as usize >> 1)? << 1 | *word & 1,
                        HANG if i > 1 => *to_numbers.get(*word as usize)?,
                        SHIFT | HANG => signed(*word),
                        _ => *word,
                    };
                }
            }
        }
        automaton.link(&lists)?;
        Some(Self {
            automaton,
            gone,
            moves,
            idles: says & IDLES != 0,
        })
    }

    fn class(&self, glyph: &Glyph) -> u32 {
        if glyph.id & 0xFFFF == GONE {
            self.gone
        } else {
            self.automaton.classes[glyph.class() as usize % self.automaton.classes.len()]
        }
    }
}

fn signed(word: u32) -> u32 {
    word >> 1 ^ (word & 1).wrapping_neg()
}

/// What the code says of a number: a count, that many numbers in order, and what each has.
#[inline(never)]
pub(super) fn find(code: &[u32], number: u32) -> Option<u32> {
    let (numbers, rest) = code[1..].split_at(code[0] as usize);
    Some(rest[numbers.binary_search(&number).ok()?])
}

/// Places a transducer remembers.
const PLACES: usize = 64;
/// Those of `AMONG_FEW` and `KEEPS`.
const FEW: usize = 8;
/// Glyphs a marked range can have to be turned.
const TURNED: usize = 64;

/// How a transducer moves glyphs.
#[derive(Clone, Copy, Default)]
pub(super) struct Moves {
    pub horizontal: bool,
    /// Across the line.
    pub crosses: bool,
    /// The run is read from its end.
    pub is_turned: bool,
    /// Glyphs move along the line only with one of these bits.
    pub mask: u32,
}

struct Acting<'a> {
    program: &'a Program,
    run: &'a mut Run,
    moves: Moves,
    /// The marked place, if one was, and the end of the marked range.
    mark: usize,
    is_marked: bool,
    end: usize,
    /// How many places were remembered, and the last of them.
    depth: usize,
    places: [usize; PLACES],
    /// Whether it did more than remember places. To put in no glyphs does not count.
    has_acted: bool,
}

/// How often a machine may read the same glyph before it is taken to do so for ever. Some put in
/// thousands of glyphs that way.
const LONGEST_STAY: usize = 1 << 16;

/// Runs a transducer over a run whose glyphs are in the order it reads them.
pub(super) fn act(
    program: &Program,
    transducer: &Transducer,
    run: &mut Run,
    moves: Moves,
    mut gate: Option<Gate<'_>>,
) {
    let mut acting = Acting {
        has_acted: run.goes_on || !transducer.idles,
        program,
        run,
        moves,
        mark: 0,
        is_marked: false,
        end: 0,
        depth: 0,
        places: [0; PLACES],
    };
    let mut state = START;
    let mut stayed = 0;
    loop {
        // About to be taken for one that never goes on: does this step change anything?
        let before = (stayed == LONGEST_STAY - 1).then(|| acting.whole(state));
        let run = &mut *acting.run;
        let glyph = run.glyphs.get(run.read);
        let is_over = glyph.is_none();
        let mut stays = false;
        if gate.as_mut().is_some_and(|gate| !gate.is_open(glyph)) {
            state = START;
        } else {
            let class = glyph.map_or(0, |glyph| transducer.class(glyph));
            let edge = transducer.automaton.edge(state, class);
            if edge.next == 0 {
                break;
            }
            if edge.flags & CUTS != 0 && run.write > 0 && !is_over {
                run.unsafe_to_break(run.write - 1, run.read + 1);
            }
            state = edge.next;
            let is_staying = edge.flags & STAY != 0;
            if edge.operand != 0 {
                acting.list(edge.operand as usize, is_staying);
            }
            // One that comes back to where it was would do so for ever, and goes on instead. From
            // then on every one does, as in HarfBuzz when it has done all it may.
            if is_staying && before.is_some_and(|before| before == acting.whole(state)) {
                acting.run.goes_on = true;
            }
            stays = is_staying && !acting.run.goes_on;
        }
        let run = &mut *acting.run;
        stayed = if stays { stayed + 1 } else { 0 };
        if stayed == LONGEST_STAY {
            // It never goes on, and changes the text all the time.
            run.work = 0;
        }
        if run.read >= run.glyphs.len() || run.work == 0 {
            break;
        }
        run.seek(run.write + !stays as usize);
    }
    // One that HarfBuzz leaves out of the text runs here for its flags alone.
    run.goes_on &= acting.has_acted;
    run.finish_pass();
    (run.write, run.read) = (0, 0);
}

impl Acting<'_> {
    /// All that decides what a machine does next.
    fn whole(&self, state: u32) -> impl PartialEq {
        let run = &*self.run;
        let marks = (self.mark, self.is_marked, self.end, self.depth, self.places);
        (
            state,
            run.write,
            run.glyphs.clone(),
            run.positions.clone(),
            marks,
        )
    }
    /// Does what a list says at the current glyph.
    fn list(&mut self, mut at: usize, stays: bool) {
        let program = self.program;
        let run = &*self.run;
        let (here, count) = (run.write, run.len());
        loop {
            let [action, a, map, more] = [0, 1, 2, 3].map(|i| program.code[at + i]);
            let words = &program.code[at + 4..][..more as usize];
            at += 4 + words.len();
            self.has_acted |= action > PUSH && (action, more) != (PUT_IN, 0);
            match action {
                DONE => return,
                NEEDS if self.is_marked != (a != 0) => return,
                MARK => (self.mark, self.is_marked) = (here, true),
                CLOSE => self.end = (here + 1).min(count),
                PUSH => {
                    let last = self.places[self.depth.wrapping_sub(1) % PLACES];
                    if a == AMONG_FEW && self.depth == FEW {
                        self.depth = 0;
                    } else if a != ONCE || self.depth == 0 || last != here {
                        self.places[self.depth % PLACES] = here;
                        self.depth += 1;
                    }
                }
                FLIP => self.flip(a as usize, words),
                REPLACE => {
                    let run = &mut *self.run;
                    let end = (run.read + 1).min(run.glyphs.len());
                    let is_marked = a & AT_MARK != 0;
                    let place = if is_marked {
                        self.mark
                    } else {
                        end.wrapping_sub(1)
                    };
                    let glyph = run.glyphs.get(place).map(|glyph| glyph.id & 0xFFFF);
                    let map = &program.code[map as usize..];
                    if let Some(new) = glyph.and_then(|glyph| find(map, glyph)) {
                        if is_marked {
                            run.unsafe_to_break(self.mark, end);
                        }
                        run.put(program, place, new);
                    }
                }
                PUT_IN if self.run.goes_on => return,
                PUT_IN => self.put_in(a, words, stays),
                FOLD => self.fold(a != 0, &program.code[map as usize..], words),
                SHIFT => self.shift(a, words),
                HANG if self.is_marked => {
                    let point = |at: usize, map: u32| {
                        let glyph = self.run.glyphs.get(at)?.id & 0xFFFF;
                        let point = find(&program.code[map as usize..], glyph);
                        Some(split(point.unwrap_or(0)))
                    };
                    let points = point(self.mark, words[2]).zip(point(here, words[3]));
                    if let Some((on, by)) = points {
                        let [x, y] = [words[0], words[1]].map(|by| by as i32);
                        self.hang((x + on.0 - by.0, y + on.1 - by.1));
                    }
                }
                _ => {}
            }
        }
    }

    fn flip(&mut self, least: usize, parts: &[u32]) {
        let (start, end) = (self.mark, self.end);
        let count = end.saturating_sub(start);
        if count < least || count > TURNED {
            return;
        }
        let run = &mut *self.run;
        run.merge_after(start, (run.read + 1).min(run.glyphs.len()));
        run.merge_after(start, end);
        for part in parts.chunks_exact(2) {
            let place = |word: u32| {
                let by = word as usize >> 1;
                if word & 1 == 0 {
                    start + by
                } else {
                    end.wrapping_sub(by)
                }
            };
            if let Some(part) = run.glyphs.get_mut(place(part[0])..place(part[1])) {
                part.reverse();
            }
        }
    }

    /// Writes glyphs beside the current one or the marked one.
    fn put_in(&mut self, how: u32, glyphs: &[u32], stays: bool) {
        let program = self.program;
        let run = &mut *self.run;
        let end = run.write;
        let is_marked = how & AT_MARK != 0;
        run.spend(glyphs.len());
        if is_marked {
            run.seek(self.mark);
        }
        run.open(glyphs.len() + 1);
        let current = run.glyphs.get(run.read).copied();
        let is_after = current.is_some() && how & BEFORE == 0;
        let Some(mut glyph) = current.or_else(|| run.glyphs[..run.write].last().copied()) else {
            return;
        };
        if is_after {
            run.seek(run.write + 1);
        }
        for new in glyphs {
            glyph = run.changed(program, glyph, *new);
            run.glyphs[run.write] = glyph;
            run.write += 1;
        }
        if current.is_some() && !is_after {
            // One put in as deleted takes the glyph it is put before with it.
            run.glyphs[run.read].props = glyph.props;
        }
        let after = end + glyphs.len();
        run.seek(if stays && !is_marked { end } else { after });
        if is_marked {
            run.unsafe_to_break(self.mark, (run.read + 1).min(run.glyphs.len()));
        }
    }

    fn fold(&mut self, is_short: bool, sums: &[u32], terms: &[u32]) {
        let program = self.program;
        let run = &mut *self.run;
        if self.depth == 0 || run.read >= run.glyphs.len() {
            return;
        }
        let mut at = self.depth;
        let mut sum = 0u16;
        for number in 0..terms.len() + is_short as usize {
            if at == 0 {
                self.depth = 0;
                break;
            }
            at -= 1;
            let place = self.places[at % PLACES];
            let Some(term) = terms.get(number) else { break };
            let map = &program.code[*term as usize >> 1..];
            let Some(value) = find(map, run.glyphs[place].id & 0xFFFF) else {
                break;
            };
            sum = sum.wrapping_add(value as u16);
            if term & 1 == 0 {
                continue;
            }
            let Some(whole) = find(sums, sum as u32) else {
                break;
            };
            run.put(program, place, whole);
            let after = self.places[(self.depth - 1) % PLACES] + 1;
            while self.depth - 1 > at {
                self.depth -= 1;
                let place = self.places[self.depth % PLACES];
                // These keep their class, unlike those a map deletes.
                run.glyphs[place] = run.changed(program, run.glyphs[place], GONE);
            }
            if run.level < 2 {
                run.merge(place, after);
            }
        }
    }

    fn shift(&mut self, most: u32, distances: &[u32]) {
        let keeps = most == KEEPS;
        if self.depth > most as usize {
            self.depth = 0;
        }
        let (top, count) = (self.depth, self.run.glyphs.len());
        if top == 0 {
            return;
        }
        for (back, distance) in distances.iter().enumerate() {
            let left = top.checked_sub(1 + if keeps { back % FEW } else { back });
            if !keeps {
                let Some(left) = left else { return };
                self.depth = left;
            }
            let place = left.map_or(0, |left| self.places[left % PLACES]);
            if place >= count {
                continue;
            }
            if keeps {
                self.run
                    .unsafe_to_break(place, (self.run.read + 1).min(count));
            }
            self.shift_one(place, *distance as i32 >> 1);
            if distance & 1 != 0 {
                return;
            }
        }
    }

    fn shift_one(&mut self, at: usize, by: i32) {
        let Moves {
            horizontal,
            crosses,
            mask,
            ..
        } = self.moves;
        let position = &mut self.run.positions[at];
        if crosses {
            let across = if horizontal {
                &mut position.y_offset
            } else {
                &mut position.x_offset
            };
            if by == BACK {
                (*across, position.link) = (0, 0);
            } else if position.link != 0 {
                *across = across.saturating_add(by);
                self.run.attached = true;
            }
        } else if self.run.glyphs[at].mask & mask != 0 {
            if horizontal {
                position.x_advance = position.x_advance.saturating_add(by);
                position.x_offset = position.x_offset.saturating_add(by);
            } else {
                position.y_advance = position.y_advance.saturating_add(by);
                position.y_offset = position.y_offset.saturating_add(by);
            }
        }
    }

    fn hang(&mut self, offset: (i32, i32)) {
        let Moves {
            horizontal,
            is_turned,
            ..
        } = self.moves;
        let run = &mut *self.run;
        // Links count in the order of the text.
        let ahead = self.mark as i32 - run.read as i32;
        let ahead = if is_turned { -ahead } else { ahead };
        run.hang([run.read, self.mark], ahead, offset, is_turned, horizontal);
    }
}
