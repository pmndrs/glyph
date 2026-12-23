//! Runs a plan's operations over a run.

use super::load::{Entry, Op, Program, ABSENT};
use super::plan::{Direction, Plan, Round, Step};
use super::record::*;
use super::unicode::*;
use super::wire::*;

/// Glyphs a rule can match, its first included.
const LONGEST: usize = 64;
const ANY: u32 = u32::MAX;
const NOWHERE: (usize, usize) = (usize::MAX, 0);

struct Machine<'a> {
    program: &'a Program,
    triggers: &'a [(u32, u32)],
    run: &'a mut Run,
    horizontal: bool,
    /// The running step's mask, and the properties that keep an ignorable character in view of
    /// rule contexts and of rule input.
    mask: u32,
    in_context: u32,
    in_input: u32,
    /// Glyphs the running operation passes over.
    skip: u32,
    /// Where a rule found its input.
    places: [u32; LONGEST],
    /// What failed rules at the current glyph looked at, where marking it once says the same as
    /// marking it for each of them.
    looked: (usize, usize),
}

pub(super) fn execute(program: &Program, plan: &Plan, run: &mut Run) {
    let horizontal = matches!(
        plan.direction,
        Direction::LeftToRight | Direction::RightToLeft
    );
    run.lane.resize(run.glyphs.len(), 0);
    let mut placed = false;
    for round in &plan.rounds {
        if round.positions && !placed {
            place(program, run, horizontal);
            placed = true;
        }
        let mut machine = Machine {
            program,
            triggers: &round.triggers,
            run,
            horizontal,
            mask: 0,
            in_context: 0,
            in_input: 0,
            skip: 0,
            places: [0; LONGEST],
            looked: NOWHERE,
        };
        machine.round(round);
    }
    if !placed {
        place(program, run, horizontal);
    }
    settle(program, run, horizontal);
    run.spread_flags();
}

fn place(program: &Program, run: &mut Run, horizontal: bool) {
    run.place_glyphs(program, horizontal);
    if run.has_spaces {
        spaces(program, run, horizontal);
    }
    run.placing = true;
}

/// Widths of spaces the font has no glyph for.
fn spaces(program: &Program, run: &mut Run, horizontal: bool) {
    let advance = |c: char| {
        let glyph = program.glyph_of(c as u32)? as usize & 0xFFFF;
        Some(if horizontal {
            program.advances[glyph] as i32
        } else {
            -(program.vertical[glyph].0 as i32)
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
fn settle(program: &Program, run: &mut Run, horizontal: bool) {
    let hides = run.has_ignorables && run.flags & KEEP_IGNORABLES == 0;
    if run.has_marks {
        for i in 0..run.glyphs.len() {
            let (glyph, position) = (&run.glyphs[i], &mut run.positions[i]);
            if program.has(MARKS as u32, glyph.class()) {
                (position.x_advance, position.y_advance) = (0, 0);
            }
            if hides && run.flags & DROP_IGNORABLES == 0 && glyph.is_ignorable() {
                (position.x_advance, position.y_advance) = (0, 0);
                *(if horizontal {
                    &mut position.x_offset
                } else {
                    &mut position.y_offset
                }) = 0;
            }
        }
        for i in 0..run.glyphs.len() {
            let mut moved = run.positions[i];
            if moved.link == 0 {
                continue;
            }
            // What this is on comes before it and has moved already.
            let base = i - moved.link as usize;
            moved.x_offset += run.positions[base].x_offset;
            moved.y_offset += run.positions[base].y_offset;
            for between in &run.positions[base..i] {
                moved.x_offset -= between.x_advance;
                moved.y_offset -= between.y_advance;
            }
            run.positions[i] = moved;
        }
    }
    if hides {
        match program.glyph_of(0x20) {
            Some(space) if run.flags & DROP_IGNORABLES == 0 => {
                let hidden = run.glyphs.iter_mut().filter(|g| g.is_ignorable());
                hidden.for_each(|g| g.id = space);
            }
            _ => {
                (run.write, run.read) = (0, 0);
                run.drop_ignorables();
            }
        }
    }
}

impl Machine<'_> {
    fn round(&mut self, round: &Round) {
        let mut seen = 0;
        // Backwards, since a glyph's bits depend on the one after.
        let mut next = ANY;
        let mixed = self.run.mixed;
        for (glyph, bits) in self.run.glyphs.iter().zip(&mut self.run.lane).rev() {
            let (start, follow) = self.triggers[glyph.class() as usize];
            *bits = start & next;
            seen |= *bits;
            next = if mixed || glyph.props & IGNORABLE != 0 {
                ANY
            } else {
                follow
            };
        }
        for step in &round.steps {
            // Substitutions can set bits this has not seen.
            if seen & step.bits != 0 {
                seen |= self.step(step, round.positions);
            }
        }
    }

    /// Bits of the glyph with a number, from it and the one after.
    fn retrigger(&mut self, number: usize) {
        let mut next = ANY;
        if number + 1 < self.run.len() {
            let glyph = &self.run.glyphs[self.run.place(number + 1)];
            if !self.run.mixed && glyph.props & IGNORABLE == 0 {
                next = self.triggers[glyph.class() as usize].1;
            }
        }
        let place = self.run.place(number);
        let start = self.triggers[self.run.glyphs[place].class() as usize].0;
        self.run.lane[place] = start & next;
    }

    /// Visits every position the step's operation can start at. Returns all trigger bits when
    /// it changed some.
    fn step(&mut self, step: &Step, positions: bool) -> u32 {
        let op = self.program.ops[step.op as usize];
        self.mask = step.mask;
        self.skip = op.skip;
        let joiner = if step.joins { 0 } else { JOINER };
        (self.in_context, self.in_input) = if positions {
            (0, joiner)
        } else {
            (HIDDEN, HIDDEN | NON_JOINER | joiner)
        };
        let mut changed = 0;
        loop {
            let ahead = &self.run.lane[self.run.read..];
            let Some(skipped) = ahead.iter().position(|bits| bits & step.bits != 0) else {
                break;
            };
            self.run.seek(self.run.write + skipped);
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

    /// Runs an operation at the current glyph. When it applies it moves past what it used.
    #[inline]
    fn apply(&mut self, op: &Op) -> bool {
        if op.kind == PAIR {
            return self.pair(op);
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
            MARK_BASE | MARK_MARK => return self.mark(op),
            _ => {}
        }
        let n = code[0] as usize;
        let Ok(i) = code[1..=n].binary_search(&(glyph.id & 0xFFFF)) else {
            return false;
        };
        let found = code[1 + n + i];
        match op.kind {
            SINGLE => self.replace(found, SUBSTITUTED),
            ALTERNATE => {
                let first = if i == 0 { 0 } else { code[n + i] };
                let choice = (glyph.mask & self.mask) >> self.mask.trailing_zeros();
                if choice == 0 || choice > found - first {
                    return false;
                }
                self.replace(code[2 * n + (first + choice) as usize], SUBSTITUTED);
            }
            _ => {
                self.adjust(self.run.read, found as usize);
                self.run.seek(self.run.write + 1);
            }
        }
        true
    }

    /// Writes another glyph in place of the current one.
    fn replace(&mut self, glyph: u32, props: u32) {
        let run = &mut *self.run;
        let old = &mut run.glyphs[run.read];
        old.id = self.program.glyphs[glyph as usize];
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

    /// The same backwards from the gap, or the start of what had to be looked at.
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

    /// Marks what a rule looked at before it failed.
    #[inline]
    fn look(&mut self, start: usize, end: usize) {
        if !self.run.at_once {
            self.run.unsafe_to_concat(start, end);
        } else if end.wrapping_sub(start) <= 255 {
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
        // The end of what a rule was ruled out by.
        let mut seen = None;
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
            if let Some(end) = differs(0) {
                seen = seen.or(Some(end));
            } else if let Some(end) = differs(1) {
                seen = Some(end);
            } else {
                applied = self.rule(rule, kind);
            }
        }
        if let Some(end) = seen {
            self.look(self.run.read, end);
        }
        applied
    }

    /// Tries one rule: `inputs aheads backs action operands… records…`.
    fn rule(&mut self, at: usize, kind: u32) -> bool {
        let program = self.program;
        let code = &program.code[at..];
        let [inputs, aheads, backs, action] = [0, 1, 2, 3].map(|i| code[i] as usize);
        let from = self.run.read;
        let chained = kind <= Kind::ChainFiltered as u32;
        let (input, rest) = code[4..].split_at(inputs);
        let (ahead, rest) = rest.split_at(aheads);
        let (back, rest) = rest.split_at(backs);

        if action as u32 & LIGATE != 0 && inputs == 0 {
            self.settle_looks();
            self.replace(action as u32 & !LIGATE, SUBSTITUTED);
            return true;
        }
        let mut last = from;
        for (i, set) in input.iter().enumerate() {
            match self.next(last, self.in_input, self.mask, Some(*set)) {
                Ok(place) => last = place,
                Err(end) => {
                    if !chained && kind != Kind::Context as u32 {
                        self.look(from, end);
                    }
                    return false;
                }
            }
            if self.run.serial != 0 && !self.may_join(from, last) {
                return false;
            }
            self.places[i + 1] = last as u32;
        }
        let end = last + 1;
        for set in ahead {
            match self.next(last, self.in_context, ANY, Some(*set)) {
                Ok(place) => last = place,
                Err(end) => {
                    self.look(from, end);
                    return false;
                }
            }
        }
        let mut first = self.run.write;
        for set in back {
            match self.previous(first, self.in_context, ANY, Some(*set)) {
                Ok(place) => first = place,
                Err(start) => {
                    self.look(start, last + 1);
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
            let applied = self.apply(&op);
            self.skip = skip;
            let removed = length - self.run.len();
            if !applied || removed == 0 {
                continue;
            }
            // Glyphs taken away are assumed to be the ones matched right after.
            let removed = if end < place + removed {
                let removed = end - place;
                end = place;
                removed
            } else {
                end -= removed;
                removed
            };
            let removed = removed.min(count - index - 1);
            places.copy_within(index + 1 + removed..count, index + 1);
            count -= removed;
            places[index + 1..count]
                .iter_mut()
                .for_each(|place| *place -= removed as u32);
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
        let parts = |glyph: &Glyph| {
            if program.has(LIGATURES as u32, glyph.class())
                && glyph.props >> LIGATURE_SHIFT & 16 != 0
            {
                glyph.props >> LIGATURE_SHIFT & 15
            } else {
                1
            }
        };
        // A mark ligature, or marks on a base, leave numbers as they are.
        let rest_are_marks = places[1..].iter().all(|p| in_set(self.run, *p, MARKS));
        let all_marks = rest_are_marks && in_set(self.run, places[0], MARKS);
        let is_ligature = !(all_marks || rest_are_marks && in_set(self.run, places[0], BASES));
        let mut id = 0;
        let first = self.run.glyphs[places[0] as usize];
        let (mut last_id, mut last_parts) = (ligature(&first), parts(&first));
        let mut so_far = last_parts;
        let mut props = SUBSTITUTED;
        if is_ligature {
            while id == 0 {
                self.run.serial += 1;
                id = self.run.serial & 7;
            }
            let all = places
                .iter()
                .map(|p| parts(&self.run.glyphs[*p as usize]))
                .sum::<u32>();
            number(
                &mut self.run.glyphs[places[0] as usize],
                id << 5 | 16 | all & 15,
            );
            props |= LIGATED;
        }
        self.replace(glyph, props);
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
        let [x, y, x_advance, y_advance] = self.program.values[value];
        let position = &mut self.run.positions[at];
        position.x_offset += x;
        position.y_offset += y;
        if self.horizontal {
            position.x_advance += x_advance;
            x | y | x_advance != 0
        } else {
            position.y_advance -= y_advance;
            x | y | y_advance != 0
        }
    }

    /// Adjusts the current glyph for the one after.
    #[inline]
    fn pair(&mut self, op: &Op) -> bool {
        let program = self.program;
        let from = self.run.read;
        let first = self.run.glyphs[from].id as usize & 0xFFFF;
        let entry = program.starts[op.starts + first];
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
        let glyph = self.run.glyphs[second].id & 0xFFFF;
        let mut value = None;
        if entry.filter >> (glyph & 31) & 1 != 0 {
            let exceptions = &program.seconds[entry.exceptions as usize..][..entry.count as usize];
            let found = exceptions.binary_search_by_key(&(glyph as u16), |e| e.0);
            value = found.ok().map(|i| exceptions[i].1);
        }
        if value.is_none() && entry.row != 0 {
            let column = entry.columns as usize + program.kern_class[glyph as usize] as usize;
            let cell = entry.row as usize - 1 + program.columns[column] as usize;
            value = Some(program.cells[cell]);
        }
        let Some(value) = value else { return false };
        let adjusted = self.adjust(from, value as usize);
        if second == from + 1 {
            // Nothing but the two glyphs decides this.
            let [a, b] = [from, second].map(|i| self.run.glyphs[i].cluster);
            let glyphs = &mut self.run.glyphs[from..=second];
            if !adjusted {
                glyphs[0].mask |= concat >> 5;
                glyphs[1].mask |= concat >> 5;
            } else if a != b {
                glyphs[(a < b) as usize].mask |= BREAK | CONCAT;
            }
        } else if adjusted {
            self.run.unsafe_to_break(from, second + 1);
        } else {
            self.run.unsafe_to_concat(from, second + 1);
        }
        self.run.write = second;
        self.run.read = second;
        true
    }

    /// Attaches the current mark to a base or to a mark before it.
    fn mark(&mut self, op: &Op) -> bool {
        let program = self.program;
        let run = &*self.run;
        let at = run.read;
        let base = if op.kind == MARK_BASE {
            // The nearest glyph that is no mark.
            let is_base = |i: &usize| {
                let glyph = &run.glyphs[*i];
                glyph.mask & self.mask != 0
                    && !program.has(MARKS as u32, glyph.class())
                    && !Self::is_optional(glyph, self.in_input)
            };
            (0..at).rev().find(is_base).ok_or(0)
        } else {
            let skip = core::mem::replace(&mut self.skip, program.code[op.at]);
            let found = self.previous(at, self.in_input, self.mask, None);
            self.skip = skip;
            found.and_then(|other| {
                let (a, b) = (&self.run.glyphs[at], &self.run.glyphs[other]);
                let fits = if ligature(a) == ligature(b) {
                    ligature(a) == 0 || component(a) == component(b)
                } else {
                    // One of the marks may be a ligature itself.
                    [a, b].iter().any(|g| ligature(g) != 0 && component(g) == 0)
                };
                let is_mark = program.has(MARKS as u32, b.class());
                if is_mark && fits {
                    Ok(other)
                } else {
                    Err(other)
                }
            })
        };
        let base = match base {
            Ok(base) => base,
            Err(start) => {
                self.run.unsafe_to_concat(start, at + 1);
                return false;
            }
        };
        let mut table = op.at + 2;
        for _ in 0..program.code[op.at + 1] {
            let code = &program.code[table..];
            table += code[0] as usize;
            let [marks, classes, bases] = [1, 2, 3].map(|i| code[i] as usize);
            let (covered, rest) = code[4..].split_at(marks);
            let glyph_at = |place: usize| self.run.glyphs[place].id & 0xFFFF;
            let Ok(mark) = covered.binary_search(&glyph_at(at)) else {
                continue;
            };
            let (class_of, rest) = rest.split_at(marks);
            let (points, rest) = rest.split_at(marks);
            let (covered, anchors) = rest.split_at(bases);
            let Ok(row) = covered.binary_search(&glyph_at(base)) else {
                if op.kind == MARK_BASE {
                    self.run.unsafe_to_concat(base, at + 1);
                }
                continue;
            };
            let class = class_of[mark] as usize;
            if class >= classes || anchors[row * classes + class] == ABSENT {
                continue;
            }
            let (point, anchor) = (points[mark], anchors[row * classes + class]);
            self.run.unsafe_to_break(base, at + 1);
            let position = &mut self.run.positions[at];
            position.x_offset = anchor as i16 as i32 - point as i16 as i32;
            position.y_offset = (anchor as i32 >> 16) - (point as i32 >> 16);
            position.link = (at - base) as u32;
            self.run.seek(self.run.write + 1);
            return true;
        }
        false
    }
}

/// The number of the ligature a glyph is, or is on; zero for none.
fn ligature(glyph: &Glyph) -> u32 {
    glyph.props >> LIGATURE_SHIFT >> 5
}

/// Which part of a ligature a glyph is on; zero for the ligature itself.
fn component(glyph: &Glyph) -> u32 {
    let parts = glyph.props >> LIGATURE_SHIFT;
    if parts & 16 != 0 {
        0
    } else {
        parts & 15
    }
}

fn number(glyph: &mut Glyph, parts: u32) {
    glyph.props = glyph.props & ((1 << LIGATURE_SHIFT) - 1) | parts << LIGATURE_SHIFT;
}
