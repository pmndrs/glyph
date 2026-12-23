//! Passes: operations that take in the run as a whole, one after another. A font that has them
//! says itself when each runs: by the direction of the text, the glyphs in it, and flags that
//! requests for features switch.
//!
//! `rewrite` substitutes before any round does, and `position` places glyphs after the rounds.

use super::automaton;
use super::load::Program;
use super::machine;
use super::plan::Plan;
use super::record::*;
use super::wire::*;
use alloc::vec::Vec;
use core::ops::Range;

pub(super) struct Pass {
    pub op: usize,
    /// Glyphs without one of which it does nothing, and whether a deleted one is among them.
    pub starts: u32,
    pub starts_gone: bool,
    /// The same of glyphs it needs besides, if it does.
    pub needs: Option<u32>,
    pub needs_gone: bool,
    /// Whether it is for lines across and down.
    pub along: [bool; 2],
    /// Whether it reads the run from its end, by whether the text runs backward.
    pub turned: [bool; 2],
    /// It runs where the flags of this group have one of these bits.
    pub group: usize,
    pub bits: u32,
}

/// What a value of a feature asks for: the last one of its tag that starts at the value or below.
#[derive(Clone, Copy)]
pub(super) struct Choice {
    pub tag: u32,
    pub least: u32,
    /// Its name, and how much that grows with the value.
    pub key: u32,
    pub step: u32,
    /// Bits of the name that choices share of which only the first counts.
    pub family: u32,
}

/// Flags of a group of passes, and what choices do to them in order: the choice, the flags it
/// keeps and those it adds.
pub(super) struct Group {
    pub flags: u32,
    pub switches: Vec<[u32; 3]>,
}

/// A choice a request makes, and which of the text's ranges it is for if not for all of it.
#[derive(Clone, Copy)]
pub(super) struct Chosen {
    pub key: u32,
    pub family: u32,
    pub range: Option<usize>,
}

impl Chosen {
    pub fn new(choices: &[Choice], tag: u32, value: u32, range: Option<usize>) -> Option<Self> {
        let fits = |choice: &&Choice| choice.tag == tag && choice.least <= value;
        let choice = choices.iter().rev().find(fits)?;
        let key = choice.key.wrapping_add(choice.step.wrapping_mul(value));
        Some(Self {
            key,
            family: key & choice.family,
            range,
        })
    }
}

/// Flags along the text: where each stretch starts, and the flags of every group there.
#[derive(Default)]
pub(super) struct Switched {
    starts: Vec<u32>,
    flags: Vec<u32>,
    /// Where choices come and go: the cluster, whether it comes, and which it is.
    events: Vec<(u32, bool, usize)>,
    active: Vec<usize>,
}

impl Switched {
    /// Works the flags out for a text, whose ranges are those `Text` says.
    pub fn switch(&mut self, program: &Program, plan: &Plan, ranges: &[Range<u32>]) {
        self.starts.clear();
        self.flags.clear();
        self.events.clear();
        self.active.clear();
        for (i, choice) in plan.chosen.iter().enumerate() {
            let range = choice.range.map_or(0..u32::MAX, |i| ranges[i].clone());
            if range.start != range.end {
                let ends = [(range.start, true, i), (range.end, false, i)];
                self.events.extend(ends);
            }
        }
        self.events.sort_unstable();
        self.events.push((u32::MAX, false, usize::MAX));
        let mut last = 0;
        for i in 0..self.events.len() {
            let (cluster, comes, choice) = self.events[i];
            if cluster != last {
                self.starts.push(last);
                self.resolve(program, plan);
                last = cluster;
            }
            if comes {
                self.active.push(choice);
            } else {
                self.active.retain(|active| *active != choice);
            }
        }
    }

    fn resolve(&mut self, program: &Program, plan: &Plan) {
        for group in &program.groups {
            let mut flags = group.flags;
            for [key, keep, add] in &group.switches {
                // The one of a family that was asked for last counts.
                let active = || self.active.iter().map(|i| (*i, &plan.chosen[*i]));
                let own = active().find(|choice| choice.1.key == *key);
                let family = |own: &Chosen| {
                    let all = active().filter(|choice| choice.1.family == own.family);
                    all.max_by_key(|choice| choice.0)
                };
                let last = own.and_then(|own| family(own.1));
                if last.is_some_and(|last| last.1.key == *key) {
                    flags = flags & keep | add;
                }
            }
            self.flags.push(flags);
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

    fn wants(&mut self, program: &Program, glyphs: &[Glyph], pass: &Pass) -> bool {
        if self.is_short {
            self.look(program, glyphs);
        }
        let has = |set: u32, with_gone: bool| {
            let mut words = self.classes.iter().zip(program.row(set));
            self.gone && with_gone || words.any(|(seen, set)| seen & set != 0)
        };
        has(pass.starts, pass.starts_gone)
            && pass.needs.is_none_or(|needs| has(needs, pass.needs_gone))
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
    let mut is_turned = false;
    for pass in &program.rewriting {
        let mut gate = Gate {
            switched: &switched,
            groups: program.groups.len(),
            group: pass.group,
            bits: pass.bits,
            at: 0,
        };
        let is_even = switched.starts.len() == 1;
        if is_even && !gate.is_open(None)
            || !pass.along[!horizontal as usize]
            || !run.seen.wants(program, &run.glyphs, pass)
        {
            continue;
        }
        if pass.turned[run.backward as usize] != is_turned {
            run.reverse();
            is_turned = !is_turned;
        }
        let op = &program.ops[pass.op];
        if op.kind == MACHINE {
            let moves = automaton::Moves {
                horizontal,
                crosses: false,
                is_turned: pass.turned[run.backward as usize],
                mask: 0,
            };
            let transducer = &program.transducers[op.starts];
            let gate = (!is_even).then_some(gate);
            automaton::act(program, transducer, run, moves, gate);
        } else {
            for at in 0..run.glyphs.len() {
                if !is_even && !gate.is_open(run.glyphs.get(at)) {
                    continue;
                }
                let glyph = run.glyphs[at].id & 0xFFFF;
                if let Some(new) = automaton::find(&program.code[op.at..], glyph) {
                    run.put(program, at, new);
                }
            }
        }
        if run.work == 0 {
            break;
        }
    }
    if is_turned {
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
    for pass in &program.placing {
        // Beside lookups only pairs along the line count.
        let op = &program.ops[pass.op];
        let is_simple = op.kind == KERN && program.code[op.at] & CROSSES == 0;
        if pass.along[!horizontal as usize]
            && (is_simple || !plan.adds_kerning)
            && run.seen.wants(program, &run.glyphs, pass)
        {
            machine::place_pass(program, run, pass, plan.kern_mask, horizontal);
        }
    }
}
