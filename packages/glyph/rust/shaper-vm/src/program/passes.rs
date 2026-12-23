//! Passes: operations that take in the run as a whole, one after another. A font that has them
//! says itself when each runs: by the direction of the text, the glyphs in it, and flags that
//! requests for features switch.
//!
//! `rewrite` substitutes before any round does, and `position` places glyphs after the rounds.

use super::automaton;
use super::load::{Program, Table};
use super::machine;
use super::plan::Plan;
use super::record::*;
use super::wire::*;
use alloc::vec::Vec;
use core::ops::Range;

/// Whether a pass is for lines across, or down.
fn is_along(says: u32, horizontal: bool) -> bool {
    says & (DOWN >> horizontal as u32) != 0
}

/// Whether it reads a run from its end, by whether the text runs backward.
fn is_turned(says: u32, backward: bool) -> bool {
    says & (TURNED_FORWARD << backward as u32) != 0
}

/// A choice a request makes, and which of the text's ranges it is for if not for all of it.
#[derive(Clone, Copy)]
pub(super) struct Chosen {
    pub key: u32,
    pub family: u32,
    pub range: Option<usize>,
}

impl Chosen {
    /// By a row of `CHOICES`.
    pub fn new(choices: Table, row: usize, value: u32, range: Option<usize>) -> Self {
        let [name, step, family] = [2, 3, 4].map(|column| choices.at(row, column));
        let key = name.wrapping_add(step.wrapping_mul(value));
        Self {
            key,
            family: key & family,
            range,
        }
    }
}

/// Flags along the text: where each stretch starts, and the flags of every group there.
#[derive(Default)]
pub(super) struct Switched {
    starts: Vec<u32>,
    flags: Vec<u32>,
}

impl Switched {
    /// Works the flags out for a text, whose ranges are those `Text` says.
    pub fn switch(&mut self, program: &Program, plan: &Plan, ranges: &[Range<u32>]) {
        self.starts.clear();
        self.flags.clear();
        self.starts.push(0);
        let within = |choice: &Chosen| choice.range.map_or(0..u32::MAX, |i| ranges[i].clone());
        for range in plan.chosen.iter().map(within).filter(|r| r.start < r.end) {
            let ends = [range.start, range.end].into_iter();
            for start in ends.filter(|start| *start != u32::MAX) {
                if let Err(at) = self.starts.binary_search(&start) {
                    self.starts.insert(at, start);
                }
            }
        }
        let groups = program.table(GROUPS);
        for start in &self.starts {
            let active = plan.chosen.iter().filter(|c| within(c).contains(start));
            for group in 0..groups.len() {
                let mut flags = groups.at(group, 0);
                let switches = program.table_at(groups.at(group, 1));
                for row in 0..switches.len() {
                    let [key, keep, add] = [0, 1, 2].map(|column| switches.at(row, column));
                    // The one of a family that was asked for last counts.
                    let own = active.clone().find(|choice| choice.key == key);
                    let last = own.and_then(|own| {
                        let mut family = active.clone().rev();
                        family.find(|choice| choice.family == own.family)
                    });
                    if last.is_some_and(|last| last.key == key) {
                        flags = flags & keep | add;
                    }
                }
                self.flags.push(flags);
            }
        }
    }
}

/// Whether a pass runs at a glyph, where that is not the same all over the text.
pub(super) struct Gate<'a> {
    switched: &'a Switched,
    groups: usize,
    group: usize,
    bits: u32,
    /// The stretch the last glyph was in, which that of the end is taken to be.
    at: usize,
}

impl Gate<'_> {
    pub fn is_open(&mut self, glyph: Option<&Glyph>) -> bool {
        if let Some(glyph) = glyph {
            let starts = &self.switched.starts;
            self.at = starts.partition_point(|start| *start <= glyph.cluster) - 1;
        }
        self.switched.flags[self.at * self.groups + self.group] & self.bits != 0
    }
}

/// Classes of the glyphs a run has or had since its passes started.
#[derive(Default)]
pub(super) struct Seen {
    classes: Vec<u32>,
    pub gone: bool,
    /// Too few glyphs to keep count: they are looked at each time.
    is_short: bool,
}

/// Runs of fewer glyphs than this are looked at each time.
const FEW: usize = 4;

impl Seen {
    fn start(&mut self, program: &Program, glyphs: &[Glyph]) {
        self.is_short = glyphs.len() < FEW;
        self.look(program, glyphs);
    }

    fn look(&mut self, program: &Program, glyphs: &[Glyph]) {
        self.classes.clear();
        self.classes.resize(program.row(0).len(), 0);
        self.gone = false;
        for glyph in glyphs {
            if glyph.id & 0xFFFF == GONE {
                self.gone = true;
            } else {
                self.add(glyph.class());
            }
        }
    }

    pub fn add(&mut self, class: u32) {
        if let Some(word) = self.classes.get_mut(class as usize / 32) {
            *word |= 1 << (class % 32);
        }
    }

    fn wants(&mut self, program: &Program, glyphs: &[Glyph], [starts, says]: [u32; 2]) -> bool {
        if self.is_short || says & LOOKS_AGAIN != 0 {
            self.look(program, glyphs);
        }
        self.has(program, starts, says & STARTS_GONE != 0)
    }

    /// Whether there is a glyph of a set, or, if that counts, a deleted one.
    pub fn has(&self, program: &Program, set: u32, gone: bool) -> bool {
        let mut words = self.classes.iter().zip(program.row(set));
        self.gone && gone || words.any(|(seen, set)| seen & set != 0)
    }
}

/// Runs the passes that substitute glyphs. Those they delete keep their records.
pub(super) fn rewrite(program: &Program, run: &mut Run, horizontal: bool) {
    let count = run.glyphs.len();
    if count == 0 {
        return;
    }
    run.glyphs.iter_mut().for_each(|g| g.props &= !VANISHED);
    run.unsafe_to_concat(0, count);
    run.seen.start(program, &run.glyphs);
    let switched = core::mem::take(&mut run.switched);
    let groups = program.table(GROUPS).len();
    let mut is_back = false;
    let passes = program.table(REWRITING);
    for row in 0..passes.len() {
        let [op, starts, says, group, bits] = [0, 1, 2, 3, 4].map(|column| passes.at(row, column));
        let mut gate = Gate {
            switched: &switched,
            groups,
            group: group as usize,
            bits,
            at: 0,
        };
        let is_even = switched.starts.len() == 1;
        if is_even && !gate.is_open(None)
            || !is_along(says, horizontal)
            || !run.seen.wants(program, &run.glyphs, [starts, says])
        {
            continue;
        }
        let is_turned = is_turned(says, run.backward);
        if is_turned != is_back {
            run.reverse();
            is_back = is_turned;
        }
        let op = &program.ops[op as usize];
        let transducer = &program.transducers[op.starts];
        let moves = automaton::Moves {
            horizontal,
            crosses: false,
            is_turned,
            mask: 0,
        };
        let gate = (!is_even).then_some(gate);
        automaton::act(program, transducer, run, moves, gate);
        if run.work == 0 {
            break;
        }
    }
    if is_back {
        run.reverse();
    }
    run.switched = switched;
    // Glyphs of one cluster need not stand together any more.
    run.at_once = false;
}

/// Runs the passes that place glyphs.
pub(super) fn position(program: &Program, plan: &Plan, run: &mut Run, horizontal: bool) {
    let count = run.glyphs.len();
    if count == 0 {
        return;
    }
    run.unsafe_to_concat(0, count);
    run.seen.start(program, &run.glyphs);
    let passes = program.table(MOVING);
    for row in 0..passes.len() {
        let [op, starts, says] = [0, 1, 2].map(|column| passes.at(row, column));
        // Beside lookups only pairs along the line count.
        let op = &program.ops[op as usize];
        let is_simple = op.kind == KERN && program.code[op.at] & CROSSES == 0;
        if is_along(says, horizontal)
            && (is_simple || !plan.adds_kerning)
            && run.seen.wants(program, &run.glyphs, [starts, says])
        {
            let is_turned = is_turned(says, run.backward);
            machine::place_pass(program, run, op, is_turned, plan.kern_mask, horizontal);
        }
    }
}
