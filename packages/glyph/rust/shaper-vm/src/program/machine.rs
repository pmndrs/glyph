//! Runs a plan's operations over a run.

use super::automaton;
use super::design::round;
use super::load::{Entry, Op, Program, ABSENT};
use super::marks;
use super::passes::{self, Pass};
use super::plan::{Direction, Plan, Round, Step, BY_CHANCE};
use super::record::*;
use super::script;
use super::unicode::*;
use super::wire::*;
use super::Error;

const ANY: u32 = u32::MAX;
const NOWHERE: (usize, usize) = (usize::MAX, 0);

/// Rules nested deeper run nothing.
const DEEPEST: u32 = 64;

struct Machine<'a> {
    program: &'a Program,
    triggers: &'a [(u32, u32)],
    steps: &'a [Step],
    run: &'a mut Run,
    horizontal: bool,
    /// The running step's mask, and the properties that keep an ignorable character in view of
    /// rule contexts and of rule input.
    mask: u32,
    in_context: u32,
    in_input: u32,
    /// Glyphs the running operation passes over.
    skip: u32,
    is_random: bool,
    /// Whether the running operation stays in the syllable it starts in, and that syllable.
    per_syllable: bool,
    within: u32,
    /// How many rules the running operation is nested in.
    depth: u32,
    /// Where a rule found its input.
    places: [u32; LONGEST],
    /// What failed rules at the current glyph looked at, where marking it once says the same as
    /// marking it for each of them.
    looked: (usize, usize),
    /// The last base a mark was tried on, and up to where glyphs have been searched for it.
    base: (Option<usize>, usize),
}

pub(super) fn execute(program: &Program, plan: &Plan, run: &mut Run) -> Result<(), Error> {
    let horizontal = matches!(
        plan.direction,
        Direction::LeftToRight | Direction::RightToLeft
    );
    run.lane.resize(run.glyphs.len(), 0);
    run.kern_table = plan.kerns.then_some(false);
    if plan.rewrites {
        passes::rewrite(program, run, horizontal);
    }
    if plan.kerns && run.flags & WANT_CONCAT != 0 {
        // Which pairs it has is only looked up where a run has a first glyph of one.
        run.glyphs.iter_mut().for_each(|g| g.mask |= CONCAT);
    }
    let mut placed = false;
    for round in &plan.rounds {
        if round.script != 0 {
            script::step(program, plan, run, round.script)?;
            continue;
        }
        if round.positions && !placed {
            place(program, plan, run, horizontal);
            placed = true;
        }
        Machine::new(program, &round.triggers, &round.steps, run, horizontal).round(round);
    }
    if run.work == 0 {
        return Err(Error::Endless);
    }
    if !placed {
        place(program, plan, run, horizontal);
    }
    if plan.from == FROM_PASSES || plan.adds_kerning {
        passes::position(program, plan, run, horizontal);
        if run.work == 0 {
            return Err(Error::Endless);
        }
    }
    settle(program, plan, run, horizontal)?;
    if run.work == 0 {
        return Err(Error::Endless);
    }
    run.spread_flags();
    Ok(())
}

/// Runs an operation that places glyphs over the whole run, where glyphs have one of the bits.
pub(super) fn place_pass(
    program: &Program,
    run: &mut Run,
    pass: &Pass,
    mask: u32,
    horizontal: bool,
) {
    let op = &program.ops[pass.op];
    let is_turned = pass.turned[run.backward as usize];
    let mut machine = Machine::new(program, &[], &[], run, horizontal);
    machine.mask = mask;
    machine.skip = op.skip;
    machine.kerns(op, is_turned);
}

fn place(program: &Program, plan: &Plan, run: &mut Run, horizontal: bool) {
    if plan.from == FROM_LOOKUPS {
        run.drop_gone();
    }
    run.place_glyphs(program, horizontal);
    if run.has_spaces {
        spaces(program, run, horizontal);
    }
    if plan.flattens & FLATTENS_EARLY != 0 && run.has_marks {
        for (glyph, position) in run.glyphs.iter().zip(&mut run.positions) {
            if program.has(MARKS as u32, glyph.class()) {
                position.flatten(plan.keeps_places && !run.backward);
            }
        }
    }
    run.placing = true;
    let kerns = plan.kerns || plan.adds_kerning || plan.from == FROM_PASSES;
    if kerns && (run.has_marks || run.has_ignorables) {
        kerns_past(program, run);
    }
}

/// A kern table passes over marks and what is hidden, so what is after them depends on what is
/// before. That is so whichever pairs the table has: other text can be put beside this.
#[inline(never)]
fn kerns_past(program: &Program, run: &mut Run) {
    let (mut last, mut passes) = (0, false);
    let count = run.glyphs.len();
    for at in 0..=count {
        let is_passed = run.glyphs.get(at).is_some_and(|glyph| {
            glyph.props & IGNORABLE != 0 || program.has(MARKS as u32, glyph.class())
        });
        if passes && !is_passed {
            run.beyond_pairs(last, (at + 1).min(count));
        }
        last = if is_passed { last } else { at };
        passes = is_passed;
    }
}

/// Widths of spaces the font has no glyph for.
fn spaces(program: &Program, run: &mut Run, horizontal: bool) {
    let advance = |c: char| {
        let glyph = program.glyph_of(c as u32)? as usize & 0xFFFF;
        Some(if horizontal {
            program.advances[glyph]
        } else {
            -program.numbers.heights[glyph]
        })
    };
    for (glyph, position) in run.glyphs.iter().zip(&mut run.positions) {
        if glyph.props & (SPACE | LIGATED) != SPACE {
            continue;
        }
        let advances = if horizontal {
            &mut position.x_advance
        } else {
            &mut position.y_advance
        };
        let width = glyph.props >> CLASS_SHIFT & 255;
        let em = |length: i32| Some(if horizontal { length } else { -length });
        let new = match width {
            WIDTH_FIGURE => ('0'..='9').find_map(advance),
            WIDTH_PUNCTUATION => advance('.').or_else(|| advance(',')),
            WIDTH_NARROW => Some(*advances / 2),
            WIDTH_MATHEMATICAL => em(program.upem * 4 / 18),
            0 | WIDTH_SPACE => None,
            part => em((program.upem + part as i32 / 2) / part as i32),
        };
        *advances = new.unwrap_or(*advances);
    }
}

/// Marks and ignorable characters take no room, and attached glyphs move with what they are on.
fn settle(program: &Program, plan: &Plan, run: &mut Run, horizontal: bool) -> Result<(), Error> {
    let tracking = program.tracking[!horizontal as usize];
    if tracking != 0 {
        for (i, (glyph, position)) in run.glyphs.iter().zip(&mut run.positions).enumerate() {
            if i == 0 || glyph.props & CONTINUES == 0 {
                *(if horizontal {
                    &mut position.x_advance
                } else {
                    &mut position.y_advance
                }) += tracking;
            }
        }
    }
    let hides = run.has_ignorables && run.flags & KEEP_IGNORABLES == 0;
    let flattens = hides && run.flags & DROP_IGNORABLES == 0;
    if run.has_marks {
        for (glyph, position) in run.glyphs.iter().zip(&mut run.positions) {
            if plan.flattens & FLATTENS_LATE != 0 && program.has(MARKS as u32, glyph.class()) {
                position.flatten(plan.keeps_places && !run.backward);
            }
            if flattens && glyph.is_ignorable() {
                (position.x_advance, position.y_advance) = (0, 0);
                *(if horizontal {
                    &mut position.x_offset
                } else {
                    &mut position.y_offset
                }) = 0;
            }
        }
    }
    if run.crossed && run.attached {
        // What moves one glyph across the line moves all after it.
        run.unsafe_to_break(0, run.glyphs.len());
    }
    if run.attached {
        let count = run.positions.len();
        for i in 0..count {
            let i = if run.backward { count - 1 - i } else { i };
            follow(&mut run.positions, i, horizontal, run.backward, LONGEST);
        }
    }
    if plan.stacks_marks && run.has_marks {
        marks::place(program, plan, run, horizontal);
    }
    if run.backward {
        run.reverse();
    }
    run.drop_gone();
    if hides {
        match program.glyph_of(0x20) {
            Some(space) if flattens => {
                let hidden = run.glyphs.iter_mut().filter(|g| g.is_ignorable());
                hidden.for_each(|g| g.id = space);
            }
            _ => run.drop_ignorables(),
        }
    }
    let last = program.styles[plan.style].steps[3];
    if last != 0 {
        // Steps go through text as it is read.
        if run.backward {
            run.reverse();
        }
        script::step(program, plan, run, last)?;
        if run.backward {
            run.reverse();
        }
    }
    Ok(())
}

/// Moves a glyph with the one it is attached to, once that has moved itself.
fn follow(positions: &mut [Position], at: usize, horizontal: bool, backward: bool, depth: usize) {
    let link = core::mem::take(&mut positions[at].link);
    let base = at.wrapping_add_signed((link >> 1) as isize);
    if link >> 1 == 0 || base >= positions.len() || depth == 0 {
        return;
    }
    follow(positions, base, horizontal, backward, depth - 1);
    let on = positions[base];
    let mut moved = positions[at];
    if link & 1 != 0 {
        // Joined letters share a line, and keep their places along it.
        if horizontal {
            moved.y_offset += on.y_offset;
        } else {
            moved.x_offset += on.x_offset;
        }
    } else {
        // Across the line it was moved when it was attached.
        if horizontal {
            moved.x_offset += on.x_offset;
        } else {
            moved.y_offset += on.y_offset;
        }
        // The pen has moved on from the one to the other.
        let (between, sign) = match (base < at, backward) {
            (true, false) => (base..at, -1),
            (true, true) => (base + 1..at + 1, 1),
            (false, false) => (at..base, 1),
            (false, true) => (at + 1..base + 1, -1),
        };
        for between in &positions[between] {
            moved.x_offset += sign * between.x_advance;
            moved.y_offset += sign * between.y_advance;
        }
    }
    positions[at] = moved;
}

impl<'a> Machine<'a> {
    fn new(
        program: &'a Program,
        triggers: &'a [(u32, u32)],
        steps: &'a [Step],
        run: &'a mut Run,
        horizontal: bool,
    ) -> Self {
        Self {
            program,
            triggers,
            steps,
            run,
            horizontal,
            mask: 0,
            in_context: 0,
            in_input: 0,
            skip: 0,
            is_random: false,
            per_syllable: false,
            within: 0,
            depth: 0,
            places: [0; LONGEST],
            looked: NOWHERE,
            base: (None, 0),
        }
    }

    fn round(&mut self, round: &Round) {
        let mut seen = 0;
        let mut turned_away = 0;
        // Backwards, since a glyph's bits depend on the one after.
        let mut next = ANY;
        let mixed = self.run.mixed;
        if self.run.side.is_empty() {
            for (glyph, bits) in self.run.glyphs.iter().zip(&mut self.run.lane).rev() {
                let (start, follow) = self.triggers[glyph.class() as usize];
                *bits = start & next;
                turned_away |= start & !next;
                seen |= *bits;
                next = if mixed || glyph.props & IGNORABLE != 0 {
                    ANY
                } else {
                    follow
                };
            }
        } else {
            for number in 0..self.run.glyphs.len() {
                self.retrigger(number);
                seen |= self.run.lane[number];
            }
        }
        if round.positions && self.run.has_gone {
            // Deleted glyphs can start operations too, but not as the glyphs they were.
            seen = 0;
            let gone = self.triggers[self.triggers.len() - 1].0;
            for (glyph, bits) in self.run.glyphs.iter().zip(&mut self.run.lane) {
                if glyph.id & 0xFFFF == GONE {
                    *bits = gone;
                }
                seen |= *bits;
            }
        }
        if turned_away != 0 && self.run.flags & WANT_CONCAT != 0 {
            for number in 0..self.run.glyphs.len() {
                self.retrigger(number);
            }
        }
        for step in &round.steps {
            if seen & step.bits != 0 {
                let changed = self.step(step, round.positions);
                // Substitutions can set bits this has not seen; positioning leaves glyphs alone.
                seen |= if round.positions { 0 } else { changed };
            }
        }
    }

    /// Bits of the glyph with a number, from it and the one after.
    fn retrigger(&mut self, number: usize) {
        let mut next = ANY;
        if number + 1 < self.run.len() {
            let at = self.run.place(number + 1);
            let glyph = &self.run.glyphs[at];
            // An operation that stays in a syllable stops at the next whatever it is.
            let syllable = |at: usize| self.run.side.get(at).map_or(0, |side| side & 255);
            let ends =
                !self.run.side.is_empty() && syllable(at) != syllable(self.run.place(number));
            if !self.run.mixed && !ends && glyph.props & IGNORABLE == 0 {
                next = self.triggers[glyph.class() as usize].1;
            }
        }
        let place = self.run.place(number);
        let start = self.triggers[self.run.glyphs[place].class() as usize].0;
        self.run.lane[place] = start & next;
        if start & !next != 0 && self.run.flags & WANT_CONCAT != 0 {
            self.turn_away(place, self.run.place(number + 1), start & !next);
        }
    }

    /// Marks two glyphs whose second keeps operations from starting at the first: with another
    /// after it they might.
    #[inline(never)]
    fn turn_away(&mut self, place: usize, next: usize, bits: u32) {
        let glyph = self.run.glyphs[place];
        let turned = |step: &&Step| step.bits & bits != 0 && step.mask & glyph.mask != 0;
        let program = self.program;
        let mut steps = self.steps.iter().filter(turned).peekable();
        if steps.peek().is_some() {
            if steps.all(|step| program.ops[step.op as usize].kind == PAIR) {
                self.run.glyphs[place].mask |= CONCAT;
                self.run.glyphs[next].mask |= CONCAT;
            } else {
                self.run.unsafe_to_concat(place, next + 1);
            }
        }
    }

    /// Visits every position the step's operation can start at. Returns all trigger bits when
    /// it changed some.
    fn step(&mut self, step: &Step, positions: bool) -> u32 {
        let op = self.program.ops[step.op as usize];
        if !matches!(op.kind, KERN | MACHINE) {
            // Every lookup costs the reference something, however little.
            self.run.charge(self.run.glyphs.len() / 16);
        }
        (self.mask, self.is_random) = (step.mask, step.is_random);
        self.per_syllable = step.per_syllable && !self.run.side.is_empty();
        self.within = 0;
        self.skip = op.skip;
        self.base = (None, 0);
        (self.in_context, self.in_input) = if positions {
            (0, step.stops & JOINER)
        } else {
            (
                HIDDEN | step.stops & NON_JOINER,
                HIDDEN | NON_JOINER | step.stops,
            )
        };
        if matches!(op.kind, REVERSE | KERN | MACHINE) {
            return self.whole(&op, step);
        }
        let mut changed = 0;
        loop {
            let ahead = &self.run.lane[self.run.read..];
            let Some(skipped) = ahead.iter().position(|bits| bits & step.bits != 0) else {
                break;
            };
            self.run.seek(self.run.write + skipped);
            if self.per_syllable {
                self.within = self.run.side[self.run.read] & 255;
            }
            if self.run.glyphs[self.run.read].mask & step.mask != 0 && self.apply(&op) {
                changed = ANY;
            } else {
                self.run.seek(self.run.write + 1);
            }
        }
        if positions {
            (self.run.write, self.run.read) = (0, 0);
        } else {
            self.run.finish_pass();
        }
        changed
    }

    /// Runs an operation that takes in the run as a whole.
    #[inline(never)]
    fn whole(&mut self, op: &Op, step: &Step) -> u32 {
        if op.kind == REVERSE {
            let mut changed = 0;
            for at in (0..self.run.glyphs.len()).rev() {
                let asks = self.run.lane[at] & step.bits != 0;
                if asks && self.run.glyphs[at].mask & step.mask != 0 && self.reverse(op, at) {
                    changed = ANY;
                }
            }
            return changed;
        }
        if self.program.code[op.at] & MARKS_ALL == 0 {
            // The legacy table, which marks what it might touch.
            if op.kind == MACHINE {
                self.run.beyond_pairs(0, self.run.glyphs.len());
            } else {
                self.run.kern_table = Some(true);
            }
        }
        self.kerns(op, self.run.backward);
        0
    }

    /// Runs an operation that is written for glyphs as they are seen, or the other way round.
    fn kerns(&mut self, op: &Op, is_turned: bool) {
        let program = self.program;
        let crosses = program.code[op.at] & CROSSES != 0;
        let transducer = (op.kind == MACHINE).then(|| &program.transducers[op.starts]);
        let glyphs = &self.run.glyphs;
        let is_idle = transducer.is_some_and(|it| it.is_idle(program.code[op.at], glyphs));
        if crosses {
            self.run.beyond_pairs(0, self.run.glyphs.len());
        }
        if crosses && !is_idle && !core::mem::replace(&mut self.run.crossed, true) {
            // Every glyph hangs on the one before it in the line.
            let link = if self.run.backward { 1 } else { -1 } * 2 + 1;
            self.run.positions.iter_mut().for_each(|p| p.link = link);
        }
        let needs_mask = op.kind == KERN || program.code[op.at] & (CROSSES | UNASKED) == 0;
        if needs_mask && self.mask == 0 {
            return;
        }
        if is_turned {
            self.run.reverse();
        }
        if let Some(transducer) = transducer {
            let moves = automaton::Moves {
                horizontal: self.horizontal,
                crosses,
                is_turned,
                mask: self.mask,
                is_idle,
            };
            automaton::act(program, transducer, self.run, moves, None);
        } else {
            self.kern(op, crosses);
        }
        if is_turned {
            self.run.reverse();
        }
    }

    /// Substitutes a glyph between others, those after it already substituted.
    fn reverse(&mut self, op: &Op, at: usize) -> bool {
        let program = self.program;
        let glyph = self.run.glyphs[at].id & 0xFFFF;
        if self.per_syllable {
            self.within = self.run.side[at] & 255;
        }
        let mut rule = op.at + 1;
        for _ in 0..program.code[op.at] {
            let code = &program.code[rule..];
            rule += code[0] as usize;
            let (backs, rest) = code[3..].split_at(code[1] as usize);
            let (aheads, rest) = rest.split_at(code[2] as usize);
            let (covered, new) = rest[1..].split_at(rest[0] as usize);
            let Ok(i) = covered.binary_search(&glyph) else {
                continue;
            };
            let mut first = Ok(at);
            for set in backs {
                first = first.and_then(|at| self.previous(at, self.in_context, ANY, Some(*set)));
            }
            let mut last = Ok(at);
            for set in aheads {
                last = last.and_then(|at| self.next(at, self.in_context, ANY, Some(*set)));
            }
            match (first, last) {
                (Ok(first), Ok(last)) => {
                    self.run.unsafe_to_break(first, last + 1);
                    let glyph = &mut self.run.glyphs[at];
                    glyph.id = program.over(new[i], glyph.class(), None);
                    glyph.props |= SUBSTITUTED;
                    self.run.has_marks |= program.has(MARKS as u32, glyph.class());
                    self.retrigger(at);
                    if at > 0 {
                        self.retrigger(at - 1);
                    }
                    return true;
                }
                // Without its left context a rule never looks right.
                (Err(first), _) => self.run.unsafe_to_concat(first, at + 1),
                (Ok(first), Err(end)) => self.run.unsafe_to_concat(first, end),
            }
        }
        false
    }

    /// Runs an operation at the current glyph. When it applies it moves past what it used.
    #[inline]
    fn apply(&mut self, op: &Op) -> bool {
        if op.kind == PAIR {
            return self.pair(op, false);
        }
        self.apply_other(op)
    }

    #[inline(never)]
    fn apply_other(&mut self, op: &Op) -> bool {
        let program = self.program;
        let code = &program.code[op.at..];
        let glyph = self.run.glyphs[self.run.read];
        match op.kind {
            MATCH => return self.rules(op),
            MARK_BASE | MARK_MARK | MARK_LIGATURE => return self.mark(op),
            PAIR_BOTH => return self.pair(op, true),
            CURSIVE => return self.join(op),
            // Neither can be asked for by a rule.
            REVERSE | KERN | MACHINE => return false,
            _ => {}
        }
        let n = code[0] as usize;
        let Ok(i) = code[1..=n].binary_search(&(glyph.id & 0xFFFF)) else {
            return false;
        };
        let found = code[1 + n + i];
        match op.kind {
            SINGLE => self.replace(found, SUBSTITUTED, None),
            ALTERNATE => {
                let first = if i == 0 { 0 } else { code[n + i] };
                let mut choice = (glyph.mask & self.mask) >> self.mask.trailing_zeros();
                if self.is_random && choice == BY_CHANCE && found > first {
                    // Every later choice depends on how many there were before.
                    self.run.unsafe_to_break(0, self.run.glyphs.len());
                    let next = self.run.chance.wrapping_mul(48271) % i32::MAX as u32;
                    self.run.chance = next;
                    choice = next % (found - first) + 1;
                }
                if choice == 0 || choice > found - first {
                    return false;
                }
                self.replace(code[2 * n + (first + choice) as usize], SUBSTITUTED, None);
            }
            MULTIPLE => {
                let first = if i == 0 { 0 } else { code[n + i] };
                self.expand(&code[1 + 2 * n..][first as usize..found as usize]);
            }
            _ => {
                self.adjust(self.run.read, found as usize);
                self.run.seek(self.run.write + 1);
            }
        }
        true
    }

    /// Writes several glyphs, or none, in place of the current one.
    #[inline(never)]
    fn expand(&mut self, glyphs: &[u32]) {
        let program = self.program;
        let at = self.run.write;
        if let [glyph] = glyphs {
            return self.replace(*glyph, SUBSTITUTED, None);
        }
        if glyphs.is_empty() {
            self.run.delete();
        } else {
            // A record made counts for more than one looked at.
            self.run.spend(16 * glyphs.len());
            if self.run.work == 0 {
                return self.run.seek(at + 1);
            }
            self.run.open(glyphs.len());
            let old = self.run.glyphs[self.run.read];
            let is_ligature = program.has(LIGATURES as u32, old.class());
            for (i, glyph) in glyphs.iter().enumerate() {
                let mut new = old;
                new.id = program.over(*glyph, old.class(), is_ligature.then_some(AS_BASE));
                new.props |= SUBSTITUTED | MULTIPLIED;
                if ligature(&old) == 0 {
                    number(&mut new, i as u32 & 15);
                }
                self.run.has_marks |= program.has(MARKS as u32, new.class());
                self.run.glyphs[at + i] = new;
            }
            if let Some(side) = self.run.side.get(self.run.read).copied() {
                self.run.side[at..at + glyphs.len()].fill(side);
            }
            self.run.write += glyphs.len();
            self.run.read += 1;
        }
        for at in at.saturating_sub(1)..self.run.write {
            self.retrigger(at);
        }
    }

    /// Writes another glyph in place of the current one, as another kind if one is given.
    #[inline]
    fn replace(&mut self, glyph: u32, props: u32, kind: Option<u32>) {
        let run = &mut *self.run;
        let old = &mut run.glyphs[run.read];
        old.id = self.program.over(glyph, old.class(), kind);
        old.props |= props;
        run.has_marks |= self.program.has(MARKS as u32, old.class());
        let at = run.write;
        run.seek(at + 1);
        self.retrigger(at);
        if at > 0 {
            self.retrigger(at - 1);
        }
    }

    /// Whether an ignorable character is passed over when it does not match.
    #[inline(always)]
    fn is_optional(glyph: &Glyph, in_view: u32) -> bool {
        glyph.props & (IGNORABLE | SUBSTITUTED | in_view) == IGNORABLE
    }

    /// Whether a glyph is in the syllable the running operation stays in, if it does. Glyphs
    /// of others are not looked past, whatever they are.
    #[inline(always)]
    fn is_within(&self, at: usize) -> bool {
        self.within == 0 || self.run.side[at] & 255 == self.within
    }

    /// The next glyph after a place, when it is in the set or, without one, whatever it is.
    /// Otherwise the end of what had to be looked at.
    #[inline(always)]
    fn next(
        &self,
        mut at: usize,
        in_view: u32,
        mask: u32,
        set: Option<u32>,
    ) -> Result<usize, usize> {
        loop {
            at += 1;
            let Some(glyph) = self.run.glyphs.get(at) else {
                return Err(self.run.glyphs.len());
            };
            if !self.is_within(at) {
                return Err(at + 1);
            }
            if self.program.has(self.skip, glyph.class()) {
                continue;
            }
            let optional = Self::is_optional(glyph, in_view);
            let matches = match set {
                Some(set) => self.program.has(set, glyph.class()),
                None => !optional,
            };
            if glyph.mask & mask != 0 && matches {
                return Ok(at);
            }
            if !optional {
                return Err(at + 1);
            }
        }
    }

    /// Whether pairs are made over a glyph.
    fn is_passed(&self, at: usize) -> bool {
        self.run.glyphs.get(at).is_some_and(|glyph| {
            self.program.has(self.skip, glyph.class()) || Self::is_optional(glyph, self.in_input)
        })
    }

    /// Like `next`, backwards from the gap, or the start of what had to be looked at.
    fn previous(
        &self,
        mut at: usize,
        in_view: u32,
        mask: u32,
        set: Option<u32>,
    ) -> Result<usize, usize> {
        while at > 0 {
            at -= 1;
            let glyph = &self.run.glyphs[at];
            if !self.is_within(at) {
                return Err(at.saturating_sub(1));
            }
            if self.program.has(self.skip, glyph.class()) {
                continue;
            }
            let optional = Self::is_optional(glyph, in_view);
            let matches = match set {
                Some(set) => self.program.has(set, glyph.class()),
                None => !optional,
            };
            if glyph.mask & mask != 0 && matches {
                return Ok(at);
            }
            if !optional {
                return Err(at.saturating_sub(1));
            }
        }
        Err(0)
    }

    /// The next glyph in a rule's context, whatever it is, and whether it could be passed over.
    fn peek(&self, mut at: usize) -> Option<(usize, bool)> {
        loop {
            at += 1;
            let glyph = self.run.glyphs.get(at)?;
            if !self.is_within(at) {
                return None;
            }
            if self.program.has(self.skip, glyph.class()) {
                continue;
            }
            let optional = Self::is_optional(glyph, self.in_context);
            if glyph.mask != 0 {
                return Some((at, optional));
            }
            // Overlapping ranges of a feature can leave a glyph no bit at all, and then no rule
            // sees it.
            if !optional {
                return None;
            }
        }
    }

    /// Marks what rules that failed looked at, from the current glyph on.
    #[inline]
    fn look(&mut self, end: usize) {
        self.look_within(self.run.read, end);
    }

    #[inline]
    fn look_within(&mut self, start: usize, end: usize) {
        if !self.run.at_once {
            self.run.unsafe_to_concat(start, end);
        } else {
            self.looked = (self.looked.0.min(start), self.looked.1.max(end));
        }
    }

    /// Marks it all, which has to happen before a rule that applies changes clusters.
    #[inline]
    fn settle_looks(&mut self) {
        let (start, end) = core::mem::replace(&mut self.looked, NOWHERE);
        if end != 0 {
            self.run.concat_ascending(start, end);
        }
    }

    /// Tries the rules that start at the current glyph, in order.
    fn rules(&mut self, op: &Op) -> bool {
        let code = &self.program.code;
        let class = self.run.glyphs[self.run.read].class();
        let list = self.program.starts[op.starts + class as usize];
        let Some(list) = (list as usize).checked_sub(1) else {
            return false;
        };
        let list = code[op.at + list] as usize;
        let count = code[list] as usize;
        let sets = &code[list + 1..=list + count];
        let applied = sets.iter().any(|set| self.rule_set(*set as usize));
        self.settle_looks();
        applied
    }

    fn rule_set(&mut self, at: usize) -> bool {
        let program = self.program;
        let kind = program.code[at];
        let mut left = program.code[at + 2];
        let mut at = at + 3;
        // What the next two glyphs rule out before a rule is tried.
        let mut looks = 0;
        let mut ahead = [None; 2];
        let mut alone = false;
        let from = self.run.read;
        if kind == Kind::LigatureFiltered as u32 {
            if let Some((next, false)) = self.peek(from) {
                let class = self.run.glyphs[next].class();
                if !program.has(program.code[at - 2], class) {
                    self.look(next + 1);
                    return false;
                }
                looks = 1;
                ahead[0] = Some((next, class));
            }
        } else if kind == Kind::ChainFiltered as u32 || kind == Kind::Context as u32 {
            match self.peek(from) {
                None => alone = true,
                Some((_, true)) => {}
                Some((next, false)) => {
                    let after = self.peek(next);
                    if after.is_none_or(|after| !after.1) {
                        looks = 2;
                        ahead[0] = Some((next, self.run.glyphs[next].class()));
                        ahead[1] = after.map(|a| (a.0, self.run.glyphs[a.0].class()));
                    }
                }
            }
        }
        // How far rules that were ruled out had to look.
        let mut seen = 0;
        let mut applied = false;
        while left > 0 && !applied {
            left -= 1;
            let rule = at;
            let code = &program.code[rule..];
            let (input, lookahead) = (code[0] as usize, code[1] as usize);
            let operands = input + lookahead + code[2] as usize;
            let records = if code[3] & LIGATE != 0 {
                0
            } else {
                code[3] as usize * 2
            };
            at += 4 + operands + records;
            if alone && (input > 1 || lookahead > 0) {
                let end = self.next(from, self.in_context, ANY, None);
                self.look(end.map_or_else(|end| end, |at| at + 1));
                continue;
            }
            // The last glyph an unchained rule matches is left for matching to find.
            let compared = match kind {
                k if k == Kind::Context as u32 => input.saturating_sub(1),
                _ => input + lookahead,
            };
            let differs = |i: usize| {
                let (place, class) = ahead[i].filter(|_| i < looks && i < compared)?;
                (!program.has(code[4 + i], class)).then_some(place + 1)
            };
            if let Some(end) = differs(0).or_else(|| differs(1)) {
                // Before a later rule applies and moves on.
                if end > seen {
                    self.look(end);
                    seen = end;
                }
            } else {
                applied = self.rule(rule);
            }
        }
        applied
    }

    /// Tries one rule: `inputs aheads backs action operands… records…`.
    fn rule(&mut self, at: usize) -> bool {
        let program = self.program;
        let code = &program.code[at..];
        let [inputs, aheads, backs, action] = [0, 1, 2, 3].map(|i| code[i] as usize);
        let from = self.run.read;
        let (input, rest) = code[4..].split_at(inputs);
        let (ahead, rest) = rest.split_at(aheads);
        let (back, rest) = rest.split_at(backs);

        if action as u32 & LIGATE != 0 && inputs == 0 {
            self.settle_looks();
            self.replace(action as u32 & !LIGATE, SUBSTITUTED, None);
            return true;
        }
        let mut last = from;
        for (i, set) in input.iter().enumerate() {
            match self.next(last, self.in_input, self.mask, Some(*set)) {
                Ok(place) => last = place,
                Err(end) => {
                    self.look(end);
                    return false;
                }
            }
            if self.run.serial != 0 && !self.may_join(from, last) {
                self.look(last + 1);
                return false;
            }
            self.places[i + 1] = last as u32;
        }
        let end = last + 1;
        for set in ahead {
            match self.next(last, self.in_context, ANY, Some(*set)) {
                Ok(place) => last = place,
                Err(end) => {
                    self.look(end);
                    return false;
                }
            }
        }
        let mut first = self.run.write;
        for set in back {
            match self.previous(first, self.in_context, ANY, Some(*set)) {
                Ok(place) => first = place,
                Err(start) => {
                    self.look_within(start, last + 1);
                    return false;
                }
            }
        }
        self.settle_looks();
        self.places[0] = from as u32;
        let mut places = self.places;
        if action as u32 & LIGATE != 0 {
            self.ligate(&places[..=inputs], end, action as u32 & !LIGATE);
        } else {
            // A rule without context starts where it is.
            let first = if backs == 0 { from } else { first };
            self.run.unsafe_to_break(first, last + 1);
            self.nested(&mut places, inputs + 1, end, &rest[..action * 2]);
        }
        true
    }

    /// Runs a rule's operations at the glyphs it matched.
    fn nested(
        &mut self,
        places: &mut [u32; LONGEST],
        mut count: usize,
        end: usize,
        records: &[u32],
    ) {
        // From here on glyphs are counted without the gap, since operations move it.
        let gap = self.run.read - self.run.write;
        places[..count]
            .iter_mut()
            .for_each(|place| *place -= gap as u32);
        let mut end = end - gap;
        let skip = self.skip;
        for record in records.chunks_exact(2) {
            let index = record[0] as usize;
            let length = self.run.len();
            if index >= count || places[index] as usize >= length {
                continue;
            }
            let place = places[index] as usize;
            self.run.seek(place);
            let op = self.program.ops[record[1] as usize];
            self.skip = op.skip;
            if self.per_syllable {
                self.within = self.run.side[self.run.read] & 255;
            }
            self.run.spend(1);
            let applied = self.depth < DEEPEST && self.run.work != 0 && {
                self.depth += 1;
                let applied = self.apply(&op);
                self.depth -= 1;
                applied
            };
            self.skip = skip;
            let mut grown = self.run.len() as isize - length as isize;
            if !applied || grown == 0 {
                continue;
            }
            // Glyphs taken away are assumed to be the ones matched right after, and new ones to
            // follow the place.
            let after = end as isize + grown;
            if after < place as isize {
                grown += place as isize - after;
            }
            end = after.max(place as isize) as usize;
            let next = index + 1;
            if grown > 0 {
                let grown = grown as usize;
                if count + grown > LONGEST {
                    break;
                }
                places.copy_within(next..count, next + grown);
                for i in next..next + grown {
                    places[i] = places[i - 1] + 1;
                }
                count += grown;
                places[next + grown..count]
                    .iter_mut()
                    .for_each(|place| *place += grown as u32);
            } else {
                let gone = (-grown as usize).min(count - next);
                places.copy_within(next + gone..count, next);
                count -= gone;
                places[next..count]
                    .iter_mut()
                    .for_each(|place| *place -= gone as u32);
            }
        }
        self.run.seek(end);
    }

    /// Whether a rule can take in a glyph when some glyph is on part of a ligature: both must be
    /// on the same part, unless that ligature is passed over itself.
    fn may_join(&self, first: usize, other: usize) -> bool {
        let (first, other) = (&self.run.glyphs[first], &self.run.glyphs[other]);
        let (id, part) = (ligature(first), component(first));
        if id == 0 || part == 0 {
            return ligature(other) == 0 || component(other) == 0 || ligature(other) == id;
        }
        if id == ligature(other) && part == component(other) {
            return true;
        }
        let before = self.run.glyphs[..self.run.write].iter().rev();
        let whole = before
            .take_while(|g| ligature(g) == id)
            .find(|g| component(g) == 0);
        whole.is_some_and(|whole| self.program.has(self.skip, whole.class()))
    }

    /// Makes one glyph of the matched ones. Glyphs between them stay, after it.
    fn ligate(&mut self, places: &[u32], end: usize, glyph: u32) {
        let program = self.program;
        let gap = self.run.read - self.run.write;
        let from = self.run.write;
        self.run.merge(from, end - gap);
        let in_set = |run: &Run, place: u32, set: usize| {
            program.has(set as u32, run.glyphs[place as usize].class())
        };
        let first_parts = parts(program, &self.run.glyphs[places[0] as usize]);
        // What one glyph became counts once, with the first of its parts.
        let parts = |glyph: &Glyph| {
            if glyph.props & MULTIPLIED != 0 && component(glyph) != 0 {
                0
            } else {
                parts(program, glyph)
            }
        };
        // A mark ligature, or marks on a base, leave numbers as they are.
        let rest_are_marks = places[1..].iter().all(|p| in_set(self.run, *p, MARKS));
        let all_marks = rest_are_marks && in_set(self.run, places[0], MARKS);
        let is_ligature = !(all_marks || rest_are_marks && in_set(self.run, places[0], BASES));
        let mut id = 0;
        let first = self.run.glyphs[places[0] as usize];
        let (mut last_id, mut last_parts) = (ligature(&first), first_parts);
        let mut so_far = last_parts;
        if is_ligature {
            while id == 0 {
                self.run.serial += 1;
                id = self.run.serial & 7;
            }
            let all = places[1..]
                .iter()
                .map(|p| parts(&self.run.glyphs[*p as usize]))
                .sum::<u32>()
                + first_parts;
            number(
                &mut self.run.glyphs[places[0] as usize],
                id << 5 | 16 | all & 15,
            );
            // A mark in name only is a letter now.
            let glyph = &mut self.run.glyphs[places[0] as usize];
            if glyph.props & NONSPACING != 0 {
                glyph.props &= !(CHARACTER_MARK | NONSPACING | 255 << CLASS_SHIFT);
            }
        }
        self.run.glyphs[places[0] as usize].props &= !MULTIPLIED;
        self.replace(
            glyph,
            SUBSTITUTED | LIGATED,
            is_ligature.then_some(AS_LIGATURE),
        );
        for place in &places[1..] {
            while self.run.read < *place as usize {
                if is_ligature {
                    let glyph = &mut self.run.glyphs[self.run.read];
                    let part = match component(glyph) {
                        0 => last_parts,
                        part => part.min(last_parts),
                    };
                    number(glyph, id << 5 | (so_far - last_parts + part) & 15);
                }
                self.run.seek(self.run.write + 1);
            }
            let glyph = &self.run.glyphs[self.run.read];
            (last_id, last_parts) = (ligature(glyph), parts(glyph));
            so_far += last_parts;
            self.run.read += 1;
        }
        if !all_marks && last_id != 0 {
            for glyph in &mut self.run.glyphs[self.run.read..] {
                let part = component(glyph);
                if ligature(glyph) != last_id || part == 0 {
                    break;
                }
                number(
                    glyph,
                    id << 5 | (so_far - last_parts + part.min(last_parts)) & 15,
                );
            }
        }
        for at in from.saturating_sub(1)..self.run.write {
            self.retrigger(at);
        }
    }

    /// Adds a value to a position. Whether it said anything about this direction.
    #[inline(always)]
    fn adjust(&mut self, at: usize, value: usize) -> bool {
        if value == 0 {
            return false;
        }
        let [x, y, x_advance, y_advance, says_across, says_down] =
            self.program.numbers.values[value];
        let position = &mut self.run.positions[at];
        position.x_offset += x;
        position.y_offset += y;
        if self.horizontal {
            position.x_advance += x_advance;
            says_across != 0
        } else {
            position.y_advance -= y_advance;
            says_down != 0
        }
    }

    /// What a pair operation says of two glyphs, the first by its entry.
    #[inline(always)]
    fn pair_value(&self, entry: &Entry, second: u32) -> Option<u32> {
        let program = self.program;
        if entry.filter >> (second & 31) & 1 != 0 {
            let exceptions = &program.seconds[entry.exceptions as usize..][..entry.count as usize];
            if let Ok(i) = exceptions.binary_search_by_key(&(second as u16), |e| e.0) {
                return Some(exceptions[i].1 as u32);
            }
        }
        if entry.row == 0 {
            return None;
        }
        let column = entry.columns as usize + program.kern_class[second as usize] as usize;
        let cell = entry.row as usize - 1 + program.columns[column] as usize;
        Some(program.cells[cell] as u32)
    }

    #[inline(always)]
    fn entry(&self, op: &Op, first: u32) -> Option<&Entry> {
        let entry = self.program.starts[op.starts + first as usize];
        self.program.entries.get((entry as usize).checked_sub(1)?)
    }

    /// Adjusts the current glyph for the one after, and that one too when the operation can.
    #[inline(always)]
    fn pair(&mut self, op: &Op, both: bool) -> bool {
        let program = self.program;
        let from = self.run.read;
        let entry = program.starts[op.starts + (self.run.glyphs[from].id & 0xFFFF) as usize];
        let Some(entry) = (entry as usize).checked_sub(1) else {
            return false;
        };
        let entry: &Entry = &program.entries[entry];
        let concat = self.run.flags & WANT_CONCAT;
        let second = match self.next(from, self.in_input, self.mask, None) {
            Ok(second) => second,
            Err(end) => {
                if end == from + 1 {
                    // `WANT_CONCAT` is the flag of the same meaning five bits up.
                    self.run.glyphs[from].mask |= concat >> 5;
                } else {
                    self.run.unsafe_to_concat(from, end);
                }
                return false;
            }
        };
        let Some(value) = self.pair_value(entry, self.run.glyphs[second].id & 0xFFFF) else {
            // Another glyph after this one might have a value.
            if second == from + 1 {
                self.run.glyphs[from].mask |= concat >> 5;
                self.run.glyphs[second].mask |= concat >> 5;
            } else {
                self.run.unsafe_to_concat(from, second + 1);
            }
            return false;
        };
        let mut adjusted;
        let mut moves_on = false;
        if both {
            let (first, other) = program.both[value as usize];
            moves_on = other & 1 != 0;
            adjusted = self.adjust(from, first as usize);
            adjusted |= self.adjust(second, other as usize >> 1);
        } else {
            adjusted = self.adjust(from, value as usize);
        }
        if second == from + 1 && !moves_on {
            // Nothing but the two glyphs decides this.
            let [a, b] = [from, second].map(|i| self.run.glyphs[i].cluster);
            let glyphs = &mut self.run.glyphs[from..=second];
            if !adjusted {
                glyphs[0].mask |= concat >> 5;
                glyphs[1].mask |= concat >> 5;
            } else if a != b {
                glyphs[(a < b) as usize].mask |= BREAK | CONCAT;
                glyphs[(a > b) as usize].mask |= concat >> 5;
            } else {
                // Other pairs with the first may have been tried before.
                glyphs[0].mask |= concat >> 5;
                glyphs[1].mask |= concat >> 5;
            }
        } else if adjusted {
            self.run.unsafe_to_break(from, second + 1);
            // At either end, whichever comes later in the text.
            self.run.glyphs[from].mask |= concat >> 5;
            self.run.glyphs[second].mask |= concat >> 5;
        } else {
            self.run.unsafe_to_concat(from, second + 1);
        }
        let mut next = second;
        if moves_on {
            next += 1;
            // The glyph after was not looked at, but would be if this pair were cut.
            self.run
                .unsafe_to_break(from, (next + 1).min(self.run.glyphs.len()));
        }
        self.run.write = next;
        self.run.read = next;
        true
    }

    /// Joins the current glyph to the one before it at the points the font gives both.
    #[inline(never)]
    fn join(&mut self, op: &Op) -> bool {
        let program = self.program;
        let at = self.run.read;
        let ends_on_line = program.code[op.at] != 0;
        let mut table = op.at + 2;
        for _ in 0..program.code[op.at + 1] {
            let n = program.code[table] as usize;
            let code = &program.code[table + 1..][..3 * n];
            table += 1 + 3 * n;
            let covered = &code[..n];
            let place = |glyph: &Glyph| covered.binary_search(&(glyph.id & 0xFFFF)).ok();
            let entry = place(&self.run.glyphs[at]).map_or(ABSENT, |i| code[n + i]);
            if entry == ABSENT {
                continue;
            }
            let last = match self.previous(at, self.in_input, self.mask, None) {
                Ok(last) => last,
                Err(start) => {
                    self.run.unsafe_to_concat(start, at + 1);
                    continue;
                }
            };
            let Some(i) = place(&self.run.glyphs[last]) else {
                self.run.unsafe_to_concat(last, at + 1);
                continue;
            };
            let exit = code[2 * n + i];
            if exit == ABSENT {
                self.run.unsafe_to_concat(last, at + 1);
                continue;
            }
            self.run.unsafe_to_break(last, at + 1);
            let [entry, exit] = [entry, exit].map(|point| self.program.point(point));
            let across = self.horizontal as usize;
            let across = round(entry[across] - exit[across]);
            let ([entry_x, entry_y], [exit_x, exit_y]) = (entry.map(round), exit.map(round));
            let backward = self.run.backward;
            let positions = &mut self.run.positions;
            let [mut a, mut b] = [last, at].map(|i| positions[i]);
            if !self.horizontal {
                a.y_advance = exit_y + a.y_offset;
                let cut = entry_y + b.y_offset;
                b.y_advance -= cut;
                b.y_offset -= cut;
            } else if backward {
                let cut = exit_x + a.x_offset;
                a.x_advance -= cut;
                a.x_offset -= cut;
                b.x_advance = entry_x + b.x_offset;
            } else {
                a.x_advance = exit_x + a.x_offset;
                let cut = entry_x + b.x_offset;
                b.x_advance -= cut;
                b.x_offset -= cut;
            }
            (positions[last], positions[at]) = (a, b);
            // One of the two moves across the line to meet the other.
            let (child, parent, sign) = if ends_on_line {
                (last, at, 1)
            } else {
                (at, last, -1)
            };
            self.turn(child, parent);
            let link = (parent as i32 - child as i32) * 2 + 1;
            self.run.positions[child].link = link;
            *self.across(child) = sign * across;
            if self.run.positions[parent].link >> 1 == -(link >> 1) {
                // The parent hung on the child: now it is the other way round.
                self.run.positions[parent].link &= 1;
                *self.across(parent) = 0;
            }
            self.run.attached = true;
            self.run.seek(self.run.write + 1);
            return true;
        }
        false
    }

    /// The offset of a glyph across the line.
    fn across(&mut self, at: usize) -> &mut i32 {
        let position = &mut self.run.positions[at];
        if self.horizontal {
            &mut position.y_offset
        } else {
            &mut position.x_offset
        }
    }

    /// Turns around the links from a glyph on, so that all it hung on hangs on it, up to a glyph
    /// that is about to become its parent.
    fn turn(&mut self, mut at: usize, parent: usize) {
        let mut link = core::mem::take(&mut self.run.positions[at].link);
        let mut offset = *self.across(at);
        while link & 1 != 0 && link >> 1 != 0 {
            let next = at.wrapping_add_signed((link >> 1) as isize);
            if next == parent {
                break;
            }
            let old = self.run.positions[next].link;
            let back = -(link >> 1) * 2 + 1;
            self.run.positions[next].link = back;
            let across = self.across(next);
            offset = core::mem::replace(across, -offset);
            (at, link) = (next, old);
        }
    }

    /// The nearest glyph before the current one that is no mark.
    fn find_base(&mut self, kind: u8, covered: &[u32]) -> Option<usize> {
        let run = &*self.run;
        let program = self.program;
        let at = run.read;
        let (mut base, mut until) = self.base;
        if until > at {
            (base, until) = (None, 0);
        }
        for i in (until..at).rev() {
            let glyph = &run.glyphs[i];
            if program.has(MARKS as u32, glyph.class()) || Self::is_optional(glyph, self.in_input) {
                continue;
            }
            // One the operation is off for ends the search.
            let is_on = glyph.mask & self.mask != 0;
            let is_part = match kind {
                MARK_LIGATURE => component(glyph) != 0,
                _ => self.is_later_part(i),
            };
            if !is_on
                || glyph.props & MULTIPLIED == 0
                || !is_part
                || covered.binary_search(&(glyph.id & 0xFFFF)).is_ok()
            {
                base = is_on.then_some(i);
                break;
            }
        }
        self.base = (base, at);
        base
    }

    /// Whether a glyph follows another part of what one glyph became.
    fn is_later_part(&self, at: usize) -> bool {
        let glyph = &self.run.glyphs[at];
        let part = component(glyph);
        let Some(before) = at.checked_sub(1).map(|i| &self.run.glyphs[i]) else {
            return false;
        };
        part != 0
            && !self.program.has(MARKS as u32, before.class())
            && before.props & MULTIPLIED != 0
            && ligature(before) == ligature(glyph)
            && part == component(before) + 1
    }

    /// The mark before the current one, when both are on the same part of the same glyph, or
    /// where to look from.
    fn find_mark(&mut self, op: &Op) -> Result<usize, usize> {
        let at = self.run.read;
        let skip = core::mem::replace(&mut self.skip, self.program.code[op.at]);
        let found = self.previous(at, self.in_input, self.mask, None);
        self.skip = skip;
        let other = found?;
        let (a, b) = (&self.run.glyphs[at], &self.run.glyphs[other]);
        let fits = if ligature(a) == ligature(b) {
            ligature(a) == 0 || component(a) == component(b)
        } else {
            // One of the marks may be a ligature itself.
            [a, b].iter().any(|g| ligature(g) != 0 && component(g) == 0)
        };
        if self.program.has(MARKS as u32, b.class()) && fits {
            Ok(other)
        } else {
            Err(other)
        }
    }

    /// Attaches the current mark to a base, a part of a ligature or a mark before it.
    #[inline(never)]
    fn mark(&mut self, op: &Op) -> bool {
        let program = self.program;
        let at = self.run.read;
        let mut table = op.at + 2;
        for _ in 0..program.code[op.at + 1] {
            let code = &program.code[table..];
            table += code[0] as usize;
            let [marks, classes, bases] = [1, 2, 3].map(|i| code[i] as usize);
            let (covered, rest) = code[4..].split_at(marks);
            let glyph_at = |run: &Run, place: usize| run.glyphs[place].id & 0xFFFF;
            let Ok(mark) = covered.binary_search(&glyph_at(self.run, at)) else {
                continue;
            };
            let (class_of, rest) = rest.split_at(marks);
            let (points, rest) = rest.split_at(marks);
            let (covered, rest) = rest.split_at(bases);
            let (parts, anchors) = rest.split_at(bases);
            let base = if op.kind == MARK_MARK {
                self.find_mark(op)
            } else {
                self.find_base(op.kind, covered).ok_or(0)
            };
            let base = match base {
                Ok(base) => base,
                Err(start) => {
                    self.run.unsafe_to_concat(start, at + 1);
                    continue;
                }
            };
            let row = covered.binary_search(&glyph_at(self.run, base)).ok();
            let count = row.map_or(1, |row| parts[row] & 255);
            // Not in the table, or of no parts.
            let has_parts = |_: &u32| count != 0 && count != 1;
            let Some(parts) = row.map(|row| parts[row]).filter(has_parts) else {
                self.run.unsafe_to_concat(base, at + 1);
                continue;
            };
            let mut before_end = 1;
            if op.kind == MARK_LIGATURE {
                let [base, mark] = [base, at].map(|i| &self.run.glyphs[i]);
                let part = component(mark);
                if ligature(base) != 0 && ligature(base) == ligature(mark) && part > 0 {
                    before_end = count - part.min(count - 1);
                }
            }
            let class = class_of[mark] as usize;
            let row = (parts >> 8) as usize - before_end as usize * classes;
            if class >= classes || anchors[row + class] == ABSENT {
                self.run.unsafe_to_concat(base, at + 1);
                continue;
            }
            let [point, anchor] =
                [points[mark], anchors[row + class]].map(|p| self.program.point(p));
            self.run.unsafe_to_break(base, at + 1);
            let offset = (round(anchor[0] - point[0]), round(anchor[1] - point[1]));
            let ahead = base as i32 - at as i32;
            let horizontal = self.horizontal;
            self.run.hang([at, base], ahead, offset, false, horizontal);
            self.run.seek(self.run.write + 1);
            return true;
        }
        false
    }

    /// Moves a glyph across the line, and those hanging on it, or puts it back.
    fn cross(&mut self, at: usize, by: i32) {
        if by == BACK {
            (*self.across(at), self.run.positions[at].link) = (0, 0);
        } else {
            *self.across(at) = by;
        }
        self.run.attached = true;
    }

    /// Kerns glyphs as they are seen, marks left out, by a table of pairs.
    #[inline(never)]
    fn kern(&mut self, op: &Op, crosses: bool) {
        let count = self.run.glyphs.len();
        let marks_all = self.program.code[op.at] & MARKS_ALL != 0;
        let mut at = 0;
        while at < count {
            let glyph = self.run.glyphs[at];
            if glyph.mask & self.mask == 0 {
                at += 1;
                continue;
            }
            let next = self.next(at, self.in_input, self.mask, None);
            if self.is_passed(at + 1) {
                // Long runs of these cost the reference something.
                let end = next.unwrap_or_else(|end| end - !self.is_passed(end - 1) as usize);
                self.run.charge((end - at - 1) / 32);
            }
            let second = match next {
                Ok(second) => second,
                Err(end) => {
                    if marks_all {
                        self.run.unsafe_to_concat(at, end);
                    }
                    at += 1;
                    continue;
                }
            };
            let is_simple = !marks_all && !crosses && second == at + 1;
            let other = self.run.glyphs[second].id & 0xFFFF;
            let is_gone = glyph.id & 0xFFFF == GONE || other == GONE;
            let entry = (!is_gone).then(|| self.entry(op, glyph.id & 0xFFFF));
            let entry = entry.flatten();
            let value = entry.and_then(|entry| self.pair_value(entry, other));
            let kern = value.map_or(0, |value| self.program.numbers.values[value as usize][0]);
            if kern != 0 {
                if crosses {
                    self.cross(second, kern);
                } else {
                    let half = kern >> 1;
                    self.space(at, half, 0);
                    self.space(second, kern - half, kern - half);
                }
                if is_simple {
                    self.run.mark_inside(at, second + 1, BREAK | CONCAT);
                } else {
                    self.run.unsafe_to_break(at, second + 1);
                }
            }
            at = second;
        }
    }

    /// Adds to a glyph's advance and offset along the line.
    fn space(&mut self, at: usize, advance: i32, offset: i32) {
        let position = &mut self.run.positions[at];
        if self.horizontal {
            position.x_advance += advance;
            position.x_offset += offset;
        } else {
            position.y_advance += advance;
            position.y_offset += offset;
        }
    }
}

/// The number of the ligature a glyph is, or is on; zero for none.
pub(super) fn ligature(glyph: &Glyph) -> u32 {
    glyph.props >> LIGATURE_SHIFT >> 5
}

/// Which part of a ligature a glyph is on; zero for the ligature itself.
pub(super) fn component(glyph: &Glyph) -> u32 {
    let parts = glyph.props >> LIGATURE_SHIFT;
    if parts & 16 != 0 {
        0
    } else {
        parts & 15
    }
}

/// How many parts a ligature has; one for any other glyph.
pub(super) fn parts(program: &Program, glyph: &Glyph) -> u32 {
    if program.has(LIGATURES as u32, glyph.class()) && glyph.props >> LIGATURE_SHIFT & 16 != 0 {
        glyph.props >> LIGATURE_SHIFT & 15
    } else {
        1
    }
}

fn number(glyph: &mut Glyph, parts: u32) {
    glyph.props = glyph.props & ((1 << LIGATURE_SHIFT) - 1) | parts << LIGATURE_SHIFT;
}
