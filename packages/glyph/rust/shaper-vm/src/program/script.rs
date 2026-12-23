//! Runs steps: programs over the records of a run, written in the language
//! `compiler::program::steps` compiles. The machine knows nothing of what they are for.
//!
//! Steps are untrusted. Loading checks each instruction, every place outside the run reads as
//! nothing, and a step that goes on for too long fails the run.

use super::load::Program;
use super::machine::component;
use super::plan::Plan;
use super::record::*;
use super::text::class;
use super::wire::*;
use super::Error;
use alloc::vec::Vec;

pub(super) struct Automaton {
    /// The column of each category.
    pub classes: Vec<u8>,
    pub columns: usize,
    /// By state, then column. State zero is where nothing goes on, and one the start.
    pub entries: Vec<u32>,
}

// A record's side: its syllable in the low byte, then its category, its position and a number
// steps use as they like.
const CATEGORY_SHIFT: u32 = 8;
const POSITION_SHIFT: u32 = 16;
const ORIGIN_SHIFT: u32 = 24;

struct Steps<'a> {
    program: &'a Program,
    plan: &'a Plan,
    run: &'a mut Run,
    registers: [i32; REGISTERS],
    /// How much longer the step may go on, in records looked at or thereabouts.
    fuel: u64,
}

/// Runs the step with a number, one more than its place.
#[inline(never)]
pub(super) fn step(program: &Program, plan: &Plan, run: &mut Run, step: u32) -> Result<(), Error> {
    let Some(at) = (step as usize).checked_sub(1) else {
        return Ok(());
    };
    let count = run.glyphs.len();
    let mut registers = [0; REGISTERS];
    registers[0] = count as i32;
    registers[1] = run.flags as i32;
    registers[2] = plan.version as i32;
    registers[3..][..PARAMETERS].copy_from_slice(&plan.parameters);
    let steps = Steps {
        program,
        plan,
        run,
        registers,
        // Steps move one glyph past each of the others at worst.
        fuel: 16 * (count as u64 + 64).pow(2),
    };
    steps.run(&program.code[program.steps[at]..])
}

/// Whether a number is in a set of those below 64.
#[inline(always)]
fn among(value: i32, low: i32, high: i32) -> bool {
    match value {
        0..32 => low >> value & 1 != 0,
        32..64 => high >> (value - 32) & 1 != 0,
        _ => false,
    }
}

impl Steps<'_> {
    #[inline(always)]
    fn value(&self, word: u32) -> i32 {
        if word & 1 == 0 {
            return self.registers[word as usize >> 1 & (REGISTERS - 1)];
        }
        let word = word >> 1;
        (word >> 1) as i32 ^ -((word & 1) as i32)
    }

    fn set(&mut self, register: u32, value: i32) {
        self.registers[register as usize & (REGISTERS - 1)] = value;
    }

    /// Two values as a range of glyphs.
    fn range(&self, from: u32, to: u32) -> (usize, usize) {
        let count = self.run.glyphs.len();
        let end = (self.value(to).max(0) as usize).min(count);
        ((self.value(from).max(0) as usize).min(end), end)
    }

    /// A field of a record. There are none before the first or after the last.
    #[inline(always)]
    fn field(&self, field: u32, at: i32) -> i32 {
        let at = at as usize;
        let Some(glyph) = self.run.glyphs.get(at) else {
            return if field == STILL { -1 } else { 0 };
        };
        let side = self.run.side.get(at).copied().unwrap_or(0);
        (match field {
            CHARACTER => self.run.lane[at],
            STILL if glyph.props & LIGATED != 0 => return -1,
            CATEGORY | STILL => side >> CATEGORY_SHIFT & 255,
            POSITION_IN => side >> POSITION_SHIFT & 255,
            SYLLABLE => side & 255,
            SYLLABLE_TYPE => side & 15,
            ORIGIN => side >> ORIGIN_SHIFT,
            FEATURES => glyph.mask,
            PROPS => glyph.props,
            GLYPH => glyph.id & 0xFFFF,
            PART => component(glyph),
            _ => class(glyph),
        }) as i32
    }

    fn put(&mut self, field: u32, at: i32, value: i32) {
        let (at, value) = (at as usize, value as u32);
        let Some(glyph) = self.run.glyphs.get_mut(at) else {
            return;
        };
        let shift = match field {
            CHARACTER => return self.run.lane[at] = value,
            FEATURES => return glyph.mask = value,
            PROPS => return glyph.props = value,
            ORDER => {
                let props = glyph.props & !(255 << CLASS_SHIFT);
                return glyph.props = props | (value & 255) << CLASS_SHIFT;
            }
            SYLLABLE => 0,
            CATEGORY | STILL => CATEGORY_SHIFT,
            POSITION_IN => POSITION_SHIFT,
            _ => ORIGIN_SHIFT,
        };
        let count = self.run.glyphs.len();
        let side = &mut self.run.side;
        side.resize(count, 0);
        side[at] = side[at] & !(255 << shift) | (value & 255) << shift;
    }

    fn find(&mut self, word: &[u32], is_last: bool) -> i32 {
        let (from, to) = (self.value(word[0]).max(0), self.value(word[1]));
        let to = to.min(self.run.glyphs.len() as i32);
        let (field, test) = (word[2], word[3]);
        let (low, high) = (self.value(word[4]), self.value(word[5]));
        let passes = |at: &i32| {
            let value = self.field(field, *at);
            match test {
                FIND_IN => among(value, low, high),
                FIND_OUT => !among(value, low, high),
                FIND_EQUAL => value == low,
                FIND_OTHER => value != low,
                _ => value & low != 0,
            }
        };
        let (found, seen) = if is_last {
            let found = (from..to).rev().find(passes).unwrap_or(from - 1);
            (found, to - found)
        } else {
            let found = (from..to).find(passes).unwrap_or(to.max(from));
            (found, found - from)
        };
        self.burn(seen.max(0) as usize);
        found
    }

    /// Takes note of work, so that a step ends.
    fn burn(&mut self, records: usize) {
        self.fuel = self.fuel.saturating_sub(records as u64 + 1);
    }

    fn run(mut self, code: &[u32]) -> Result<(), Error> {
        let mut at = 0;
        loop {
            let word = &code[at + 1..];
            // Words of the instruction, and whether it goes elsewhere.
            let (length, goes) = match code[at] {
                END => return Ok(()),
                JUMP => (0, true),
                LOAD => {
                    self.set(word[0], word[1] as i32);
                    (2, false)
                }
                MOVE => {
                    self.set(word[0], self.value(word[1]));
                    (2, false)
                }
                GET => {
                    self.set(word[0], self.field(word[1], self.value(word[2])));
                    (3, false)
                }
                PUT => {
                    self.put(word[0], self.value(word[1]), self.value(word[2]));
                    (3, false)
                }
                op @ ADD..=WITHOUT => {
                    let (a, b) = (self.value(word[1]), self.value(word[2]));
                    let value = match op {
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
                    };
                    self.set(word[0], value);
                    (3, false)
                }
                op @ IF_EQUAL..=IF_AT_MOST => {
                    let (a, b) = (self.value(word[0]), self.value(word[1]));
                    let goes = match op {
                        IF_EQUAL => a == b,
                        IF_OTHER => a != b,
                        IF_LESS => a < b,
                        _ => a <= b,
                    };
                    (2, goes)
                }
                op @ (IF_IN | IF_OUT) => {
                    let [value, low, high] = [0, 1, 2].map(|i| self.value(word[i]));
                    (3, among(value, low, high) == (op == IF_IN))
                }
                op @ (FIRST | LAST) => {
                    let found = self.find(&word[1..7], op == LAST);
                    self.set(word[0], found);
                    (7, false)
                }
                op => (self.act(op, word), false),
            };
            at = if goes {
                // Only a jump makes a step go on for longer than it is.
                self.burn(0);
                if self.fuel == 0 {
                    return Err(Error::Endless);
                }
                word[length] as usize
            } else {
                // A place to go follows every condition.
                at + 1 + length + matches!(code[at], IF_EQUAL..=IF_OUT) as usize
            };
        }
    }

    /// What changes the run, or asks the font something. Returns how many words it takes.
    #[inline(never)]
    fn act(&mut self, op: u32, word: &[u32]) -> usize {
        match op {
            MERGE => {
                let (from, to) = self.range(word[0], word[1]);
                self.burn(to - from);
                self.run.merge(from, to);
                2
            }
            MERGE_GRAPHEME => {
                let (from, to) = self.range(word[0], word[1]);
                if matches!(self.run.level, 0 | 3) {
                    self.run.merge_grapheme(from, to);
                }
                2
            }
            UNSAFE_TO_BREAK => {
                let (from, to) = self.range(word[0], word[1]);
                self.burn(to - from);
                self.run.unsafe_to_break(from, to);
                2
            }
            ROTATE => {
                let (from, to) = self.range(word[0], word[1]);
                self.burn(to - from);
                let by = (self.value(word[2]).max(0) as usize).min(to - from);
                self.run.each_lane(
                    from..to,
                    |lane| lane.rotate_left(by),
                    |glyphs| glyphs.rotate_left(by),
                );
                3
            }
            TURN => {
                let (from, to) = self.range(word[0], word[1]);
                self.burn(to - from);
                self.run
                    .each_lane(from..to, |lane| lane.reverse(), |glyphs| glyphs.reverse());
                2
            }
            INSERT => {
                let at = (self.value(word[0]).max(0) as usize).min(self.run.glyphs.len());
                let from = self.value(word[1]) as usize;
                let c = self.value(word[2]) as u32;
                self.burn(self.run.glyphs.len() - at);
                if let Some(glyph) = self.run.glyphs.get(from).copied() {
                    let id = self.program.glyph_of(c).unwrap_or(self.program.glyphs[0]);
                    self.run.glyphs.insert(at, Glyph { id, ..glyph });
                    self.run.lane.insert(at, c);
                    if let Some(side) = self.run.side.get(from).copied() {
                        self.run.side.insert(at, side);
                    }
                }
                self.registers[0] = self.run.glyphs.len() as i32;
                3
            }
            REMOVE => {
                let (from, to) = self.range(word[0], word[1]);
                self.burn(self.run.glyphs.len() - from);
                self.run.glyphs.drain(from..to);
                self.run.lane.drain(from..to);
                if !self.run.side.is_empty() {
                    self.run.side.drain(from..to);
                }
                self.registers[0] = self.run.glyphs.len() as i32;
                2
            }
            CLASSIFY => {
                let table = self.program.categories.get(word[0] as usize);
                self.run.side.clear();
                let records = self.run.lane.iter().zip(&self.run.glyphs);
                self.run.side.extend(records.map(|(c, glyph)| match table {
                    Some((runs, other)) => runs.find(*c).unwrap_or(*other) << CATEGORY_SHIFT,
                    None => (glyph.props & JOINING) << CATEGORY_SHIFT,
                }));
                1
            }
            SCAN => {
                let automaton = &self.program.automata[word[0] as usize];
                let outside = [1, 2].map(|i| u32::try_from(self.value(word[i])).ok());
                scan(automaton, outside, self.run);
                3
            }
            SELECT => {
                for (glyph, side) in self.run.glyphs.iter_mut().zip(&self.run.side) {
                    let position = side >> POSITION_SHIFT & 255;
                    if (1..=word[0]).contains(&position) {
                        glyph.mask |= self.plan.lowest(word[position as usize]);
                    }
                }
                1 + word[0] as usize
            }
            FORGET => {
                self.run.side.clear();
                0
            }
            MASK => {
                self.set(word[0], self.plan.lowest(word[1]) as i32);
                2
            }
            WOULD => {
                let glyphs = [2, 3, 4].map(|i| self.value(word[i]));
                let does = self.plan.lowest(word[1]) != 0 && self.would(word[1], glyphs);
                self.set(word[0], does as i32);
                5
            }
            LOOKUP => {
                let table = self.program.tables.get(word[1] as usize);
                let key = self.value(word[2]) as u32;
                let found = table.and_then(|table| find(table, key));
                self.set(word[0], found.map_or(-1, |v| v as i32));
                3
            }
            GLYPH_OF => {
                let glyph = self.program.glyph_of(self.value(word[1]) as u32);
                self.set(word[0], glyph.map_or(-1, |g| (g & 0xFFFF) as i32));
                2
            }
            ADVANCE_OF => {
                let glyph = self.program.glyph_of(self.value(word[1]) as u32);
                let advance = |g: u32| self.program.advances[g as usize & 0xFFFF] as i32;
                self.set(word[0], glyph.map_or(-1, advance));
                2
            }
            AROUND => {
                let (side, distance) = (self.value(word[1]), self.value(word[2]));
                let around = &self.run.around[(side != 0) as usize];
                let c = around.get(distance as usize).copied();
                self.set(word[0], c.map_or(-1, |c| c as i32));
                3
            }
            PROPERTIES => {
                let c = self.value(word[1]) as u32;
                let props = if c < 0x110000 {
                    self.program.props(c)
                } else {
                    0
                };
                self.set(word[0], props as i32);
                2
            }
            // The loader has checked that there are no others.
            _ => 0,
        }
    }

    /// Whether a feature has a rule for just these glyphs, whatever is around them.
    fn would(&self, slot: u32, glyphs: [i32; 3]) -> bool {
        let program = self.program;
        let class = |g: i32| Some(program.glyphs.get(usize::try_from(g).ok()?)? >> 16);
        let classes = glyphs.map(class);
        let length = 2 + classes[2].is_some() as usize;
        let tests = &program.systems[self.plan.system].tests;
        tests.iter().filter(|t| t.0 + 1 == slot).any(|(_, sets)| {
            sets.len() == length
                && (sets.iter().zip(classes))
                    .all(|(set, class)| class.is_some_and(|class| program.has(*set, class)))
        })
    }
}

/// What a table of ascending keys says of one.
pub(super) fn find(table: &[(u32, u32)], key: u32) -> Option<u32> {
    let at = table.binary_search_by_key(&key, |entry| entry.0).ok()?;
    Some(table[at].1)
}

/// Runs an automaton over a run, between the categories of what is around it.
fn scan(automaton: &Automaton, [before, after]: [Option<u32>; 2], run: &mut Run) {
    let count = run.glyphs.len();
    run.side.resize(count, 0);
    let column = |category: u32| {
        let column = automaton.classes.get(category as usize);
        column.map_or(PAST, |column| *column as u32)
    };
    let entry = |state: u32, column: u32| {
        let at = state as usize * automaton.columns + column as usize;
        automaton.entries.get(at).copied().unwrap_or(0)
    };
    let next = |run: &Run, from: usize| {
        let read = |i: &usize| column(run.side[*i] >> CATEGORY_SHIFT & 255) != PAST;
        (from..count).find(read).unwrap_or(count)
    };
    let label = |run: &mut Run, at: usize, label: u32| {
        if label != 0 {
            let side = &mut run.side[at];
            *side = *side & !(255 << POSITION_SHIFT) | label << POSITION_SHIFT;
        }
    };
    let start_after = before.map_or(0, |category| entry(1, column(category)) & 255);
    let mut state = start_after.max(1);
    let mut start = next(run, 0);
    let (mut at, mut last) = (start, None);
    // The longest syllable so far: where it ends and its type.
    let mut found: Option<(usize, u32)> = None;
    let mut serial = 1;
    loop {
        let word = if at < count {
            entry(state, column(run.side[at] >> CATEGORY_SHIFT & 255))
        } else {
            0
        };
        if word & 255 != 0 {
            let [this, that] = [8, 16].map(|shift| word >> shift & 255);
            if word & ACCEPTS == 0 {
                label(run, at, this);
            }
            match last {
                Some(last) => {
                    label(run, last, that);
                    if word & LINKS != 0 {
                        run.joined(last, at + 1);
                    } else if word & (WAITS | REACHES) != 0 {
                        run.unsafe_to_concat(last, at + 1);
                    }
                }
                None if word & REACHES != 0 => run.unsafe_to_concat(0, at + 1),
                None => {}
            }
            last = Some(at);
            state = word & 255;
            at = next(run, at + 1);
            if word & ACCEPTS != 0 {
                found = Some((at, this));
            }
            continue;
        }
        // The text cannot go on, or is over.
        let Some((end, kind)) = found.take() else {
            if at < count {
                // Nothing starts with this record. It is passed over.
                start = next(run, at + 1);
                (at, state) = (start, 1);
                continue;
            }
            break;
        };
        for side in &mut run.side[start..end] {
            *side = *side & !255 | serial << 4 | kind & 15;
        }
        run.unsafe_to_break(start, end);
        serial = serial % 15 + 1;
        (start, at, state, last) = (end, end, 1, None);
        if start == count {
            break;
        }
    }
    if let (Some(last), Some(after)) = (last, after) {
        let word = entry(state, column(after));
        label(run, last, word >> 16 & 255);
        if word & LINKS != 0 {
            run.joined(last, count);
        } else if word & WAITS != 0 {
            run.unsafe_to_concat(last, count);
        }
    }
}
