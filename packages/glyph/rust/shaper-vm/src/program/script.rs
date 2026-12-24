//! Runs steps: programs over the records of a run, written in the language
//! `compiler::program::steps` compiles. The machine knows nothing of what they are for.
//!
//! Steps are untrusted. Loading checks each instruction, every place outside the run reads as
//! nothing, and a step that goes on for too long fails the run.

use super::automaton::scan;
use super::load::{Program, Table};
use super::machine::component;
use super::plan::Plan;
use super::record::*;
use super::text::class;
use super::wire::*;
use super::Error;
use alloc::vec::Vec;

// A record's side: its syllable in the low byte, then its category, its position and a number
// steps use as they like.
pub(super) const CATEGORY_SHIFT: u32 = 8;
pub(super) const POSITION_SHIFT: u32 = 16;

struct Steps<'a> {
    program: &'a Program,
    plan: &'a Plan,
    run: &'a mut Run,
    /// Registers, then the numbers of the step.
    values: [i32; 256],
}

/// An instruction and its operands.
#[derive(Clone, Copy)]
struct Word(u64);

impl Word {
    #[inline(always)]
    fn byte(self, i: u32) -> u8 {
        (self.0 >> (i * 8)) as u8
    }

    /// An operand that is a number as it is.
    #[inline(always)]
    fn plain(self, i: u32) -> u32 {
        self.byte(i) as u32
    }

    /// A place to go, or a feature.
    #[inline(always)]
    fn upper(self) -> u32 {
        (self.0 >> 48) as u32
    }
}

/// Runs the step with a number, one more than its place.
#[inline(never)]
pub(super) fn step(program: &Program, plan: &Plan, run: &mut Run, step: u32) -> Result<(), Error> {
    let Some(at) = (step as usize).checked_sub(1) else {
        return Ok(());
    };
    let (code, numbers) = &program.steps[at];
    let count = run.glyphs.len();
    (run.write, run.read) = (0, 0);
    run.lane.resize(count, 0);
    let mut values = [0; 256];
    values[0] = count as i32;
    let keeps = if run.level > 1 { KEEPS_CLUSTERS } else { 0 };
    let turns = if run.backward { TURNS_AROUND } else { 0 };
    let is_turned = run.backward != (plan.direction as u32 & 1 != 0);
    let turned = if is_turned { TURNED } else { 0 };
    let more = if plan.mask != WHOLE { SETS_MORE } else { 0 };
    // The host's flags are a number that may have any bit.
    values[1] = (run.flags & !(SETS_MORE | TURNED) | keeps | turns | more | turned) as i32;
    values[2] = plan.version as i32;
    values[3..][..PARAMETERS].copy_from_slice(&plan.parameters);
    values[REGISTERS..][..numbers.len()].copy_from_slice(numbers);
    let steps = Steps {
        program,
        plan,
        run,
        values,
    };
    steps.run(code)
}

/// Whether a number is in a set of those below 64.
#[inline(always)]
pub(crate) fn among(value: i32, low: i32, high: i32) -> bool {
    match value {
        0..32 => low >> value & 1 != 0,
        32..64 => high >> (value - 32) & 1 != 0,
        _ => false,
    }
}

#[inline(always)]
pub(crate) fn compute(op: u32, a: i32, b: i32) -> i32 {
    match op {
        ADD => a.wrapping_add(b),
        SUBTRACT => a.wrapping_sub(b),
        MULTIPLY => a.wrapping_mul(b),
        DIVIDE => a.checked_div(b).unwrap_or(0),
        AND => a & b,
        OR => a | b,
        SHIFT_LEFT => a.wrapping_shl(b as u32),
        SHIFT_RIGHT => a.wrapping_shr(b as u32),
        MIN => a.min(b),
        MAX => a.max(b),
        _ => a & !b,
    }
}

impl Steps<'_> {
    /// The value an operand names.
    #[inline(always)]
    fn value(&self, word: Word, i: u32) -> i32 {
        self.values[word.byte(i) as usize]
    }

    /// Sets the register the first operand names.
    #[inline(always)]
    fn set(&mut self, word: Word, value: i32) {
        self.values[word.byte(1) as usize] = value;
    }

    /// Where the record of a number is, past the last for none.
    #[inline(always)]
    fn place(&self, at: i32) -> usize {
        let (at, run) = (at as usize, &*self.run);
        if at < run.write {
            at
        } else {
            at.saturating_add(run.read - run.write)
        }
    }

    /// Moves the gap to after so many records.
    fn seek(&mut self, number: usize) {
        if self.run.read != self.run.write {
            self.burn(number.abs_diff(self.run.write));
        }
        self.run.seek(number);
    }

    /// Makes room for records at the gap, as many as wanted.
    fn make_room(&mut self, count: usize) {
        if self.run.read - self.run.write < count {
            self.burn(self.run.glyphs.len() - self.run.read);
        }
        self.burn(count);
        self.run.open(count + 1);
    }

    /// The first two operands as a range of glyphs right before the gap, whose work is noted.
    fn range(&mut self, word: Word) -> (usize, usize) {
        let count = self.run.len();
        let end = (self.value(word, 2).max(0) as usize).min(count);
        let from = (self.value(word, 1).max(0) as usize).min(end);
        self.burn(end - from);
        self.seek(end);
        (from, end)
    }

    /// A field of a record. There are none before the first or after the last.
    #[inline(always)]
    fn field(&self, field: u32, at: i32) -> i32 {
        let at = self.place(at);
        let side = self.run.side.get(at).copied().unwrap_or(0);
        if field <= ORIGIN {
            return (side >> (field * 8) & 255) as i32;
        }
        let Some(glyph) = self.run.glyphs.get(at) else {
            return if field == STILL { -1 } else { 0 };
        };
        (match field {
            CHARACTER => self.run.lane[at],
            STILL if glyph.props & LIGATED != 0 => return -1,
            STILL => side >> CATEGORY_SHIFT & 255,
            SYLLABLE_TYPE => side & 15,
            FEATURES => glyph.mask,
            PROPS => glyph.props,
            GLYPH => glyph.id & 0xFFFF,
            PART => component(glyph),
            WIDTH => return self.program.advances[self.program.metric_row(glyph.glyph())],
            ADVANCE | OFFSET => {
                let position = self.run.positions.get(at);
                let of = |p: &Position| {
                    if field == ADVANCE {
                        p.advance[0]
                    } else {
                        p.offset[0]
                    }
                };
                return position.map_or(0, of);
            }
            _ => class(glyph),
        }) as i32
    }

    fn put(&mut self, field: u32, at: i32, value: i32) {
        let (at, value) = (self.place(at), value as u32);
        let Some(glyph) = self.run.glyphs.get_mut(at) else {
            return;
        };
        let shift = match field {
            ADVANCE | OFFSET => {
                if let Some(position) = self.run.positions.get_mut(at) {
                    *(if field == ADVANCE {
                        &mut position.advance[0]
                    } else {
                        &mut position.offset[0]
                    }) = value as i32;
                }
                return;
            }
            WIDTH => return,
            CHARACTER => return self.run.lane[at] = value,
            FEATURES => return glyph.mask = value,
            PROPS => return glyph.props = value,
            ORDER => {
                let props = glyph.props & !(255 << CLASS_SHIFT);
                return glyph.props = props | (value & 255) << CLASS_SHIFT;
            }
            STILL => CATEGORY_SHIFT,
            _ => (field & 3) * 8,
        };
        let count = self.run.glyphs.len();
        let side = &mut self.run.side;
        side.resize(count, 0);
        side[at] = side[at] & !(255 << shift) | (value & 255) << shift;
    }

    fn find(&mut self, word: Word, is_last: bool) -> i32 {
        let start = self.value(word, 2).max(0);
        let to = self.value(word, 3).clamp(0, self.run.len() as i32);
        let from = start.min(to);
        let count = (to - from) as usize;
        let (field, test) = (word.plain(4), word.plain(5));
        let (low, high) = (self.value(word, 6), self.value(word, 7));
        let passes = |value: i32| match test {
            FIND_IN => among(value, low, high),
            FIND_OUT => !among(value, low, high),
            FIND_EQUAL => value == low,
            FIND_OTHER => value != low,
            _ => value & low != 0,
        };
        // What is in the sides is read from where they lie, unless the gap is among them.
        let place = self.place(from);
        let is_type = field == SYLLABLE_TYPE;
        let is_side = field <= ORIGIN || is_type;
        let passed = match self.run.side.get(place..place + count) {
            Some(sides) if is_side && self.place(to) == place + count => {
                let (shift, bits) = if is_type { (0, 15) } else { (field * 8, 255) };
                let passes = |side: &u32| passes((side >> shift & bits) as i32);
                if is_last {
                    sides.iter().rev().position(passes)
                } else {
                    sides.iter().position(passes)
                }
            }
            _ => (0..to - from).position(|i| {
                let at = if is_last { to - 1 - i } else { from + i };
                passes(self.field(field, at))
            }),
        };
        let passed = passed.unwrap_or(count);
        self.burn(passed);
        if is_last {
            (to - 1 - passed as i32).max(start - 1)
        } else {
            (from + passed as i32).max(start)
        }
    }

    /// Takes note of work, so that a step ends.
    fn burn(&mut self, records: usize) {
        self.run.spend(records + 1);
    }

    fn run(mut self, code: &[u64]) -> Result<(), Error> {
        let mut at = 0;
        loop {
            let word = Word(code[at]);
            at += 1;
            let goes = match word.plain(0) {
                END => {
                    self.run.finish_pass();
                    return Ok(());
                }
                JUMP => true,
                LOAD | MOVE => {
                    self.set(word, self.value(word, 2));
                    false
                }
                GET => {
                    let value = self.field(word.plain(2), self.value(word, 3));
                    self.set(word, value);
                    false
                }
                PUT => {
                    self.put(word.plain(1), self.value(word, 2), self.value(word, 3));
                    false
                }
                op @ ADD..=WITHOUT => {
                    let value = compute(op, self.value(word, 2), self.value(word, 3));
                    self.set(word, value);
                    false
                }
                IF_EQUAL => self.value(word, 1) == self.value(word, 2),
                IF_OTHER => self.value(word, 1) != self.value(word, 2),
                IF_LESS => self.value(word, 1) < self.value(word, 2),
                IF_AT_MOST => self.value(word, 1) <= self.value(word, 2),
                op @ (IF_IN | IF_OUT) => {
                    let [value, low, high] = [1, 2, 3].map(|i| self.value(word, i));
                    among(value, low, high) == (op == IF_IN)
                }
                op @ (FIRST | LAST) => {
                    let found = self.find(word, op == LAST);
                    self.set(word, found);
                    false
                }
                SELECT => {
                    let names = &code[at..][..word.plain(1) as usize];
                    self.select(names);
                    at += names.len();
                    false
                }
                _ => {
                    self.act(word);
                    false
                }
            };
            if goes {
                // Only a jump makes a step go on for longer than it is.
                self.burn(0);
                if self.run.work == 0 {
                    return Err(Error::Endless);
                }
                at = word.upper() as usize;
            }
        }
    }

    /// Gives records the features their positions name.
    fn select(&mut self, names: &[u64]) {
        for (glyph, side) in self.run.glyphs.iter_mut().zip(&self.run.side) {
            let position = (side >> POSITION_SHIFT & 255) as usize;
            if let Some(name) = names.get(position.wrapping_sub(1)) {
                glyph.mask |= self.plan.lowest(*name as u32);
            }
        }
    }

    /// What changes the run, or asks the font something.
    #[inline(never)]
    fn act(&mut self, word: Word) {
        match word.plain(0) {
            MERGE => {
                let (from, to) = self.range(word);
                self.run.merge(from, to);
            }
            MERGE_GRAPHEME => {
                let (from, to) = self.range(word);
                if matches!(self.run.level, 0 | 3) {
                    self.run.merge_grapheme(from, to);
                } else {
                    self.run.unsafe_to_break(from, to);
                }
            }
            UNSAFE_TO_BREAK => {
                let (from, to) = self.range(word);
                self.run.unsafe_to_break(from, to);
            }
            UNSAFE_TO_CONCAT => {
                let (from, to) = self.range(word);
                self.run.unsafe_to_concat(from, to);
            }
            ROTATE => {
                let (from, to) = self.range(word);
                let by = (self.value(word, 3).max(0) as usize).min(to - from);
                self.run.each_lane(
                    from..to,
                    |lane| lane.rotate_left(by),
                    |glyphs| glyphs.rotate_left(by),
                );
            }
            TURN => {
                let (from, to) = self.range(word);
                self.run
                    .each_lane(from..to, |lane| lane.reverse(), |glyphs| glyphs.reverse());
            }
            INSERT => {
                let at = (self.value(word, 1).max(0) as usize).min(self.run.len());
                let c = self.value(word, 3) as u32;
                self.seek(at);
                self.make_room(1);
                let from = self.place(self.value(word, 2));
                let run = &mut *self.run;
                if let Some(glyph) = run.glyphs.get(from).copied() {
                    let id = self.program.glyph_of(c).unwrap_or(0) & 0xFFFF | self.program.put_in;
                    run.glyphs[at] = Glyph { id, ..glyph };
                    run.lane[at] = c;
                    if let Some(side) = run.side.get(from).copied() {
                        run.side[at] = side;
                    }
                    run.write += 1;
                }
                self.values[0] = self.run.len() as i32;
            }
            REMOVE => {
                let (from, end) = self.range(word);
                self.seek(from);
                (from..end).for_each(|_| self.run.leave_out());
                self.values[0] = self.run.len() as i32;
            }
            CLASSIFY => {
                let table = self.program.categories.get(word.plain(1) as usize);
                self.run.side.clear();
                let records = self.run.lane.iter().zip(&self.run.glyphs);
                self.run.side.extend(records.map(|(c, glyph)| match table {
                    Some((runs, other)) => runs.find(*c).unwrap_or(*other) << CATEGORY_SHIFT,
                    None => (glyph.props & JOINING) << CATEGORY_SHIFT,
                }));
            }
            SCAN => {
                let automaton = &self.program.automata[word.plain(1) as usize];
                let outside = [2, 3].map(|i| u32::try_from(self.value(word, i)).ok());
                self.run.finish_pass();
                scan(automaton, outside, self.run);
            }
            FORGET => {
                self.run.side.clear();
            }
            MASK => {
                self.set(word, self.plan.lowest(word.upper()) as i32);
            }
            WOULD => {
                let glyphs = [2, 3, 4].map(|i| self.value(word, i));
                let does = self.plan.lowest(word.upper()) != 0 && self.would(word.upper(), glyphs);
                self.set(word, does as i32);
            }
            LOOKUP => {
                let table = self.program.keys(word.plain(2) as usize);
                let key = self.value(word, 3) as u32;
                let found = table.and_then(|table| table.find(key));
                self.set(word, found.map_or(-1, |v| v as i32));
            }
            GLYPH_OF => {
                let glyph = self.program.glyph_of(self.value(word, 2) as u32);
                self.set(word, glyph.map_or(-1, |g| (g & 0xFFFF) as i32));
            }
            ADVANCE_OF => {
                let glyph = self.program.glyph_of(self.value(word, 2) as u32);
                let advance = |g: u32| self.program.advances[g as usize & 0xFFFF] as i32;
                self.set(word, glyph.map_or(-1, advance));
            }
            AROUND => {
                let (side, distance) = (self.value(word, 2), self.value(word, 3));
                let around = &self.run.around[(side != 0) as usize];
                let c = around.get(distance as usize).copied();
                self.set(word, c.map_or(-1, |c| c as i32));
            }
            PROPERTIES => {
                let c = self.value(word, 2) as u32;
                let props = if c < 0x110000 {
                    self.program.props(c)
                } else {
                    0
                };
                self.set(word, props as i32);
            }
            PAIRED => {
                let run = &*self.run;
                let count = run.len();
                let from = (self.value(word, 2).max(0) as usize).min(count);
                let says = self.value(word, 4) as u32;
                let table = self.program.keys(word.plain(3) as usize);
                let table = table.unwrap_or(Table::EMPTY);
                let half = |key: Option<&u32>| key.map_or(0, |key| key >> 16 & 0x7FFF);
                let near = half(table.column(0).first())..=half(table.column(0).last());
                let passes = |at: &usize| {
                    let a = run.lane[run.place(*at)];
                    if a & !0x17FFF != 0 || !near.contains(&(a & 0x7FFF)) {
                        return false;
                    }
                    let seen = |at: &usize| run.glyphs[run.place(*at)].props & IGNORABLE == 0;
                    let Some(next) = (at + 1..count).find(seen) else {
                        return false;
                    };
                    let b = run.lane[run.place(next)];
                    let key = a >> 16 << 31 | (a & 0x7FFF) << 16 | b & 0xFFFF;
                    a >> 16 == b >> 16 && table.find(key) == Some(says)
                };
                let found = (from..count).find(passes).unwrap_or(count);
                self.burn(found - from);
                self.set(word, found as i32);
            }
            EACH => {
                let (from, to) = self.range(word);
                let value = self.value(word, 5);
                for at in from as i32..to as i32 {
                    let old = self.field(word.plain(3), at);
                    self.put(word.plain(3), at, compute(word.plain(4), old, value));
                }
            }
            REPEAT => {
                let at = self.value(word, 1).max(0) as usize;
                let times = self.value(word, 2).clamp(0, 255) as usize;
                if at < self.run.len() {
                    self.seek(at + 1);
                    self.make_room(times);
                    self.run.repeat(times);
                }
                self.values[0] = self.run.len() as i32;
            }
            // The loader has checked that there are no others.
            _ => {}
        }
    }

    /// Whether a feature has a rule for just these glyphs, whatever is around them.
    fn would(&self, slot: u32, glyphs: [i32; 3]) -> bool {
        let program = self.program;
        let class = |g: i32| program.class_of(g as u32);
        let classes = glyphs.map(class);
        let length = classes.iter().flatten().count();
        let tests = program.table_at(self.plan.tests);
        let own = (0..tests.len()).filter(|test| tests.at(*test, 0) + 1 == slot);
        own.map(|test| tests.at(test, 1)).any(|sets| {
            let sets = program.table_at(sets).column(0);
            sets.len() == length
                && (sets.iter().zip(classes))
                    .all(|(set, class)| class.is_some_and(|class| program.has(*set, class)))
        })
    }
}

#[cfg(all(test, feature = "compiler"))]
mod tests {
    use super::*;
    use crate::program::{Direction, Program};

    /// Passes leave records of the glyphs they delete, which a step can come across.
    #[test]
    fn a_deleted_glyph_is_as_wide_as_it_is_placed() {
        let path = "/../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf";
        let data = std::fs::read([env!("CARGO_MANIFEST_DIR"), path].concat()).unwrap();
        let font = read_fonts::FontRef::new(&data).unwrap();
        let bytes = crate::compiler::program::compile(&font, Default::default()).unwrap();
        let mut program = Program::new(&bytes).unwrap();
        let script = u32::from_be_bytes(*b"Latn");
        let plan = Plan::new(&program, Direction::LeftToRight, script, b"", &[]).unwrap();
        // The width of the first record, whose number is that of the step, as its character.
        let get = u64::from(GET | 3 << 8 | WIDTH << 16) | (REGISTERS as u64) << 24;
        let put = u64::from(PUT | CHARACTER << 8 | (REGISTERS as u32) << 16 | 3 << 24);
        let code = [get, put, u64::from(END)].to_vec();
        let shared = alloc::sync::Arc::get_mut(&mut program.shared).unwrap();
        shared.steps.push((code, [0].to_vec()));
        let number = shared.steps.len() as u32;
        // That of the last glyph, which Inter gives none.
        *program.advances.last_mut().unwrap() = 7;
        let mut run = Run::default();
        run.glyphs.push(Glyph::default());
        run.glyphs[0].vanish();
        run.lane.push(0);
        assert!(step(&program, &plan, &mut run, number).is_ok());
        run.place_glyphs(&program, false);
        assert_eq!([run.lane[0] as i32, run.positions[0].advance[0]], [7; 2]);
    }
}
