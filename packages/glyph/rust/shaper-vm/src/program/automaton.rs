//! State machines: tables of the library and of fonts share one layout.
//!
//! An automaton reads one symbol after another. A symbol has a class, and state and class name an
//! edge: the next state, flags, and an operand that whoever runs the automaton gives its meaning.
//! `scan` reads categories and labels syllables with it. A `Transducer` reads glyphs, and its
//! operands name lists of actions.

use super::load::{split, Program, Reader};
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
    /// The class of a deleted glyph; that of the end of the text is zero.
    gone: u32,
    /// Whether it writes glyphs anew, which can make them more, or acts on them where they are.
    is_writer: bool,
    /// Where the list of glyphs that sums stand for starts.
    sums: usize,
    /// Whether some list changes glyphs or their order, and whether some moves them.
    pub changes: bool,
    pub places: bool,
    /// By class: whether some state does more there than remember places.
    completes: Vec<bool>,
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
    /// Reads one, whose lists go to the code. `classes` of glyphs repeat for each of `kinds`.
    /// Lists are checked, for they are trusted later: what they write has to be one of `glyphs`.
    pub fn read(
        r: &mut Reader,
        [classes, kinds, glyphs]: [usize; 3],
        code: &mut Vec<u32>,
    ) -> Option<Self> {
        let is_glyph = |glyph: &u32| (*glyph as usize) < glyphs || *glyph == GONE;
        let is_writer = r.num() != 0;
        let gone = r.num();
        let mut automaton = Automaton::read(r)?;
        let is_total = automaton.classes.len() == classes
            && (automaton.classes.iter().chain([&gone])).all(|c| (*c as usize) < automaton.width);
        if !is_total {
            return None;
        }
        r.table(kinds, classes)?;
        automaton.classes = automaton.classes.repeat(kinds);
        // The class of glyphs of no class.
        automaton.classes.push(gone);
        let mut maps = [Vec::new(), Vec::new()];
        let mut are_glyphs = [Vec::new(), Vec::new()];
        for (points, places) in maps.iter_mut().enumerate() {
            for _ in 0..r.count() {
                places.push(code.len() as u32);
                let n = r.count();
                code.push(n as u32);
                code.extend(r.ascending(n));
                let mut values = r.deltas(n);
                if points != 0 {
                    for (x, y) in values.iter_mut().zip(r.deltas(n)) {
                        *x = *x & 0xFFFF | y << 16;
                    }
                }
                are_glyphs[points].push(values.iter().all(is_glyph));
                code.extend(values);
            }
        }
        let sums = code.len();
        let n = r.count();
        code.push(n as u32);
        code.extend(r.deltas(n));
        let are_sums = code[sums + 1..].iter().all(is_glyph);
        let (mut changes, mut places) = (is_writer, false);
        let (mut lists, mut hangs) = (Vec::new(), Vec::new());
        for _ in 0..r.count() {
            lists.push(code.len() as u32);
            hangs.push(false);
            let mut has_marked = false;
            loop {
                let action = r.num();
                let at = code.len();
                code.push(action);
                if action == DONE {
                    break;
                }
                for kind in *ACTIONS.get(action as usize)? {
                    let word = r.num();
                    let map = |maps: &[u32], number: u32| maps.get(number as usize).copied();
                    code.push(match kind {
                        b's' => signed(word),
                        b'm' => map(&maps[0], word)?,
                        b'p' => map(&maps[1], word)?,
                        _ => word,
                    });
                    let count = match kind {
                        b'g' => word,
                        b't' | b'd' => word >> 1,
                        _ => 0,
                    };
                    for _ in 0..count {
                        let word = r.num();
                        code.push(match kind {
                            b't' => map(&maps[0], word >> 1)? << 1 | word & 1,
                            b'd' => signed(word),
                            _ => word,
                        });
                        if r.short {
                            return None;
                        }
                    }
                }
                let changes_here = matches!(action, SWAP | REPLACE | PUT_IN | FOLD);
                let places_here = matches!(action, SHIFT | RETRACE | HANG | HANG_BY | SPEND);
                changes |= changes_here;
                places |= places_here;
                *hangs.last_mut()? |= matches!(action, HANG | HANG_BY);
                let words = &code[at + 1..];
                // A place marked at the end of the text is not that of a glyph yet.
                let is_sound = match action {
                    REPLACE => {
                        let map = maps[0].iter().position(|map| *map == words[1])?;
                        are_glyphs[0][map] && !(has_marked && words[0] & AT_MARK != 0)
                    }
                    PUT_IN => is_writer && words[2..].iter().all(is_glyph),
                    FOLD => is_writer && are_sums,
                    SHIFT => words[0] as usize <= FEW,
                    HANG | HANG_BY => !has_marked,
                    _ => true,
                };
                if !is_sound {
                    return None;
                }
                has_marked |= action == MARK;
            }
        }
        let mut completes = vec![false; automaton.width];
        for row in automaton.cells.chunks(automaton.width) {
            // At the end there is no glyph to hang on another.
            let list = automaton.edges[row[0] as usize].operand as usize;
            if list != 0 && *hangs.get(list - 1)? {
                return None;
            }
            for (completes, cell) in completes.iter_mut().zip(row) {
                *completes |= automaton.edges[*cell as usize].flags & ACTS != 0;
            }
        }
        automaton.link(&lists)?;
        Some(Self {
            automaton,
            gone,
            is_writer,
            sums,
            changes,
            places,
            completes,
        })
    }

    /// Whether there is no glyph it does anything at, by what the operation says of itself.
    pub fn is_idle(&self, says: u32, glyphs: &[Glyph]) -> bool {
        let completes = |glyph: &Glyph| self.completes[self.class(glyph) as usize];
        says & IDLES != 0 && !glyphs.iter().any(completes)
    }

    fn class(&self, glyph: &Glyph) -> u32 {
        if glyph.id & 0xFFFF == GONE {
            self.gone
        } else {
            self.automaton.classes[glyph.class() as usize]
        }
    }
}

fn signed(word: u32) -> u32 {
    word >> 1 ^ (word & 1).wrapping_neg()
}

/// What the code says of a number: a count, that many numbers in order, and what each has.
pub(super) fn find(code: &[u32], number: u32) -> Option<u32> {
    let (numbers, rest) = code[1..].split_at(code[0] as usize);
    Some(rest[numbers.binary_search(&number).ok()?])
}

/// Places a transducer remembers.
const PLACES: usize = 64;
/// Those it forgets when there is one more, with `PUSH_OR_CLEAR`.
const FEW: usize = 8;
/// Glyphs a marked range can have to be turned.
const TURNED: usize = 64;

/// How a transducer moves glyphs.
#[derive(Clone, Copy)]
pub(super) struct Moves {
    pub horizontal: bool,
    /// Across the line.
    pub crosses: bool,
    /// The run is read from its end.
    pub is_turned: bool,
    /// Glyphs move along the line only with one of these bits.
    pub mask: u32,
    /// Nothing comes of it here. The reference leaves it out, and this one runs to see what other
    /// text would change, which costs nothing.
    pub is_idle: bool,
}

struct Acting<'a> {
    program: &'a Program,
    run: &'a mut Run,
    sums: usize,
    moves: Moves,
    /// The marked place, if one was, and the end of the marked range.
    mark: usize,
    is_marked: bool,
    end: usize,
    /// How many places were remembered, and the last of them.
    depth: usize,
    places: [usize; PLACES],
}

/// Runs a transducer over a run whose glyphs are in the order it reads them.
pub(super) fn act(
    program: &Program,
    transducer: &Transducer,
    run: &mut Run,
    moves: Moves,
    mut gate: Option<Gate<'_>>,
) {
    let automaton = &transducer.automaton;
    let placing = run.placing;
    // Without a gap a range has no halves.
    run.placing = !transducer.is_writer;
    let mut acting = Acting {
        program,
        run,
        sums: transducer.sums,
        moves,
        mark: 0,
        is_marked: false,
        end: 0,
        depth: 0,
        places: [0; PLACES],
    };
    acting.run.taken = 0;
    let left = (acting.run.allowance, acting.run.work);
    if moves.is_idle {
        acting.run.allowance = 1 << 19;
    }
    let mut state = START;
    loop {
        let run = &mut *acting.run;
        let at = run.read;
        let glyph = run.glyphs.get(at);
        if gate.as_mut().is_some_and(|gate| !gate.is_open(glyph)) {
            if glyph.is_none() {
                break;
            }
            state = START;
            run.advance();
            continue;
        }
        let class = glyph.map_or(0, |glyph| transducer.class(glyph));
        let edge = automaton.edge(state, class);
        if edge.next == 0 {
            break;
        }
        let is_over = glyph.is_none();
        if edge.flags & CUTS != 0 && run.write > 0 && !is_over {
            let start = run.write - 1;
            run.unsafe_from(start, at + 1);
        }
        if edge.operand != 0 {
            acting.list(edge.operand as usize, edge.flags & STAY != 0);
        }
        let run = &mut *acting.run;
        state = edge.next;
        if run.read >= run.glyphs.len() || run.work == 0 {
            break;
        }
        if edge.flags & STAY != 0 {
            run.allowance -= 1;
        }
        if edge.flags & STAY == 0 || run.allowance < 0 {
            run.advance();
        }
    }
    run.placing = placing;
    if moves.is_idle {
        (run.allowance, run.work) = left;
    }
    if transducer.is_writer {
        run.finish_pass();
    } else {
        (run.write, run.read) = (0, 0);
    }
}

impl Acting<'_> {
    /// Does what a list says at the current glyph.
    fn list(&mut self, mut at: usize, stays: bool) {
        let program = self.program;
        let here = self.run.write;
        loop {
            let code = &program.code[at..];
            let count = self.run.glyphs.len();
            let read = self.run.read;
            let mut size = 1 + ACTIONS[code[0] as usize].len();
            match code[0] {
                DONE => return,
                NEEDS_MARK if !self.is_marked => return,
                NEEDS_NONE if self.is_marked => return,
                MARK => (self.mark, self.is_marked) = (here, true),
                CLOSE => self.end = (here + 1).min(count),
                SWAP => self.swap([code[1], code[2]], [code[3], code[4]]),
                REPLACE => {
                    let after = (read + 1).min(count);
                    let is_marked = code[1] & AT_MARK != 0;
                    let at = if is_marked { self.mark } else { after - 1 };
                    let glyph = self.run.glyphs[at].id & 0xFFFF;
                    if let Some(new) = find(&program.code[code[2] as usize..], glyph) {
                        if is_marked {
                            self.run.unsafe_to_break(at, after);
                        }
                        self.run.put(program, at, new);
                    }
                }
                PUT_IN => {
                    size += code[2] as usize;
                    if !self.put_in(code[1], &code[3..size], stays) {
                        return;
                    }
                }
                PUSH => {
                    if self.depth != 0 && self.places[(self.depth - 1) % PLACES] == here {
                        self.depth -= 1;
                    }
                    self.places[self.depth % PLACES] = here;
                    self.depth += 1;
                }
                PUSH_OR_CLEAR if self.depth < FEW => {
                    self.places[self.depth] = here;
                    self.depth += 1;
                }
                PUSH_OR_CLEAR | CLEAR => self.depth = 0,
                FOLD => {
                    size += code[1] as usize >> 1;
                    self.fold(&code[2..size], code[1] & 1 != 0);
                }
                NOTE => {
                    self.places[self.depth % FEW] = here;
                    // Whole turns are not counted.
                    self.depth = self.depth % FEW + 1;
                }
                RETRACE => {
                    size += code[1] as usize >> 1;
                    self.retrace(&code[2..size]);
                }
                SHIFT => {
                    size += code[2] as usize >> 1;
                    if self.depth > code[1] as usize {
                        self.depth = 0;
                    }
                    self.shift(&code[3..size]);
                }
                SPEND if self.is_marked => self.run.allowance -= code[1] as i64,
                HANG if self.is_marked => {
                    self.hang((code[1] as i32, code[2] as i32));
                }
                HANG_BY if self.is_marked => {
                    // Glyphs without a point have it at the origin.
                    let point = |at: usize, map: u32| {
                        let glyph = self.run.glyphs[at].id & 0xFFFF;
                        split(find(&program.code[map as usize..], glyph).unwrap_or(0))
                    };
                    let (on, by) = (point(self.mark, code[1]), point(read, code[2]));
                    self.hang((on.0 - by.0, on.1 - by.1));
                }
                _ => {}
            }
            at += size;
        }
    }

    fn swap(&mut self, [first, last]: [u32; 2], flips: [u32; 2]) {
        let (start, end) = (self.mark, self.end);
        let [first, last] = [first, last].map(|n| n as usize);
        if start >= end || end - start < first + last || end - start > TURNED {
            return;
        }
        let run = &mut *self.run;
        run.merge_after(start, (run.read + 1).min(run.glyphs.len()));
        run.merge_after(start, end);
        let glyphs = &mut run.glyphs[start..end];
        let middle = glyphs.len() - last;
        if flips[0] != 0 {
            glyphs[..first].reverse();
        }
        if flips[1] != 0 {
            glyphs[middle..].reverse();
        }
        glyphs.reverse();
        let middle = glyphs.len() - first;
        glyphs[..last].reverse();
        glyphs[last..middle].reverse();
        glyphs[middle..].reverse();
    }

    /// Writes glyphs beside the current one or the marked one, if there is any allowance left.
    fn put_in(&mut self, how: u32, glyphs: &[u32], stays: bool) -> bool {
        let program = self.program;
        let run = &mut *self.run;
        let end = run.write;
        let is_marked = how & AT_MARK != 0;
        run.allowance -= glyphs.len() as i64;
        if run.allowance <= 0 {
            return false;
        }
        if is_marked {
            run.go(self.mark);
        }
        run.open(glyphs.len() + 1);
        let current = run.glyphs.get(run.read).copied();
        let is_after = current.is_some() && how & BEFORE == 0;
        let Some(mut glyph) = current.or_else(|| run.glyphs[..run.write].last().copied()) else {
            return true;
        };
        if is_after {
            run.glyphs[run.write] = glyph;
            run.write += 1;
        }
        for new in glyphs {
            glyph = run.changed(program, glyph, *new);
            run.glyphs[run.write] = glyph;
            run.write += 1;
        }
        if is_after {
            run.read += 1;
            run.taken += 1;
        } else if current.is_some() {
            // One put in as deleted takes the glyph it is put before with it.
            run.glyphs[run.read].props = glyph.props;
        }
        if is_marked {
            run.go(end + glyphs.len());
            let after = (run.read + 1).min(run.glyphs.len());
            run.unsafe_from(self.mark, after);
        } else {
            run.go(if stays { end } else { end + glyphs.len() });
        }
        true
    }

    fn fold(&mut self, terms: &[u32], is_short: bool) {
        let program = self.program;
        let run = &mut *self.run;
        let end = run.write;
        if self.depth == 0 || run.read >= run.glyphs.len() {
            return;
        }
        let place = |places: &[usize; PLACES], at: usize| places[at % PLACES];
        let mut at = self.depth;
        let mut sum = 0u16;
        let mut terms = terms.iter();
        loop {
            let term = terms.next();
            if term.is_none() && !is_short {
                break;
            }
            let Some(last) = at.checked_sub(1) else {
                self.depth = 0;
                break;
            };
            at = last;
            let start = place(&self.places, at);
            run.go(start);
            let Some(term) = term else { break };
            let glyph = run.glyphs[run.read].id & 0xFFFF;
            let Some(value) = find(&program.code[*term as usize >> 1..], glyph) else {
                break;
            };
            sum = sum.wrapping_add(value as u16);
            if term & 1 == 0 {
                continue;
            }
            let count = program.code[self.sums] as usize;
            let sums = &program.code[self.sums + 1..][..count];
            let Some(whole) = sums.get(sum as usize) else {
                break;
            };
            run.put(program, run.read, *whole);
            run.advance();
            let after = place(&self.places, self.depth - 1) + 1;
            while self.depth - 1 > at {
                self.depth -= 1;
                run.go(place(&self.places, self.depth));
                run.glyphs[run.read].vanish();
                run.has_gone = true;
                run.seen.gone = true;
                run.advance();
            }
            run.go(after);
            if run.level < 2 {
                run.merge(start, run.write);
            }
        }
        run.go(end);
    }

    fn shift(&mut self, distances: &[u32]) {
        for distance in distances {
            let Some(top) = self.depth.checked_sub(1) else {
                return;
            };
            self.depth = top;
            let place = self.places[top];
            if place >= self.run.glyphs.len() {
                continue;
            }
            self.shift_one(place, *distance as i32 & !1);
            if distance & 1 != 0 {
                return;
            }
        }
    }

    /// Moves glyphs at the last places in the ring, which it goes around if there are more.
    fn retrace(&mut self, distances: &[u32]) {
        if self.depth == 0 {
            return;
        }
        let here = (self.run.read + 1).min(self.run.glyphs.len());
        // For the end of the list, which the reference reads like the rest.
        self.run.charge(1);
        for (back, distance) in distances.iter().enumerate() {
            self.run.charge(1);
            let place = self.places[(self.depth + FEW * back - 1 - back) % FEW];
            if place < self.run.glyphs.len() {
                self.run.unsafe_to_break(place, here);
                self.shift_one(place, *distance as i32);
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
                // The pen goes down there, so a glyph further on is a lower one.
                position.y_advance = position.y_advance.saturating_sub(by);
                position.y_offset = position.y_offset.saturating_sub(by);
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
