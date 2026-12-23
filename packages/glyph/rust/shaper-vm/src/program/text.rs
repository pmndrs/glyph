//! From characters to the first glyphs: clusters, direction, normalization and feature masks.

use super::load::{Program, SPECIAL};
use super::marks;
use super::plan::{Direction, Plan};
use super::record::*;
use super::unicode::*;
use super::wire::*;
use super::Text;

const SLASH: u32 = 0x2044;
const JOINER_OF_GRAPHEMES: u32 = 0x034F;
/// Marks after one base that are still put in order.
const MOST_MARKS: usize = 32;
/// Characters around a run that its letters can join to.
const REACH: usize = 5;

/// Loads text of which every character simply has its glyph. `false` when some does not; the run
/// is then to be started again.
pub(super) fn load_plain(program: &Program, plan: &Plan, text: &Text, run: &mut Run) -> bool {
    let mut cluster = text.first_cluster;
    for units in text.units {
        let from = run.glyphs.len();
        run.glyphs.resize(from + units.len(), Glyph::default());
        let mut seen = 0;
        for (glyph, unit) in run.glyphs[from..].iter_mut().zip(units) {
            // Surrogates have no glyph, so text beyond the first plane is never plain.
            let id = program.char(*unit as u32);
            seen |= id;
            *glyph = Glyph {
                id,
                cluster,
                mask: plan.mask,
                props: 0,
            };
            cluster += 1;
        }
        if seen & SPECIAL != 0 {
            run.glyphs.clear();
            return false;
        }
    }
    true
}

fn decode(text: &Text, mut each: impl FnMut(u32, u32)) {
    let mut cluster = text.first_cluster;
    let units = text.units[0].iter().chain(text.units[1]).copied();
    for c in char::decode_utf16(units) {
        let c = c.unwrap_or(char::REPLACEMENT_CHARACTER);
        each(c as u32, cluster);
        cluster += c.len_utf16() as u32;
    }
}

/// Loads any text.
pub(super) fn load(program: &Program, plan: &Plan, text: &Text, run: &mut Run) {
    let unicode = &program.unicode;
    decode(text, |c, cluster| {
        let props = program.props(c);
        run.glyphs.push(Glyph {
            id: 0,
            cluster,
            mask: plan.mask,
            props,
        });
        run.lane.push(c);
    });
    if run.glyphs.is_empty() {
        return;
    }
    let continues = find_graphemes(unicode, run);
    let circle =
        text.around[0].is_empty() && run.flags & (STARTS_TEXT | NO_DOTTED_CIRCLE) == STARTS_TEXT;
    if circle && run.glyphs[0].props & CHARACTER_MARK != 0 && program.glyph_of(0x25CC).is_some() {
        run.glyphs.insert(
            0,
            Glyph {
                props: 0,
                ..run.glyphs[0]
            },
        );
        run.lane.insert(0, 0x25CC);
    }
    if continues {
        each_grapheme(run, |run, start, end| match run.level {
            0 | 3 => join_grapheme(run, start, end),
            _ => run.unsafe_to_break(start, end),
        });
    }
    let style = &program.styles[plan.style];
    let (across, backward) = match plan.direction {
        Direction::LeftToRight => (true, false),
        Direction::RightToLeft => (true, true),
        Direction::TopToBottom => (false, false),
        Direction::BottomToTop => (false, true),
    };
    run.backward = across
        && match style.way {
            FORWARD => false,
            EITHER => backward,
            _ => backward || !is_number(program, run),
        };
    if run.backward != backward {
        // Text is shaped in the direction of its script, or down, whatever is asked for.
        each_grapheme(run, |run, start, end| {
            if run.level == 1 {
                run.merge(start, end);
            }
            run.glyphs[start..end].reverse();
            run.lane[start..end].reverse();
        });
        run.glyphs.reverse();
        run.lane.reverse();
        run.at_once = false;
    }
    if backward {
        for (c, glyph) in run.lane.iter_mut().zip(&mut run.glyphs) {
            let mirror = if glyph.props & MIRRORED != 0 {
                unicode.mirror(*c)
            } else {
                None
            };
            match mirror.filter(|m| program.glyph_of(*m).is_some()) {
                Some(mirror) => *c = mirror,
                None => glyph.mask |= plan.unmirrored,
            }
        }
    }
    if plan.upright {
        for c in &mut run.lane {
            if let Some(form) = upright(*c).filter(|f| program.glyph_of(*f).is_some()) {
                *c = form;
            }
        }
    }
    normalize(program, &style.early, run);
    if let Some([before, slash, after]) = plan.fraction {
        let masks = if run.backward {
            [after, slash, before]
        } else {
            [before, slash, after]
        };
        fractions(run, masks);
    }
    if !style.joins.is_empty() {
        join_letters(program, plan, text, run);
    }
    // A range can leave a glyph no feature at all. Rules then see it only once it carries a flag,
    // so flags have to be set one rule at a time.
    let ranged = plan.ranged.iter().zip(text.ranges).filter(|r| r.0 .0 != 0);
    for ((mask, value), range) in ranged {
        run.at_once = false;
        run.mixed = true;
        for glyph in &mut run.glyphs {
            if range.contains(&glyph.cluster) {
                glyph.mask = glyph.mask & !mask | value;
            }
        }
    }
    if plan.stacks_marks {
        marks::classify(run);
    }
    let mut seen = 0;
    for glyph in &mut run.glyphs {
        seen |= glyph.props;
        if program.kinds != 1 && glyph.props & (NONSPACING | IGNORABLE) == NONSPACING {
            glyph.id += (AS_MARK * program.classes as u32) << 16;
        }
    }
    run.has_ignorables = seen & IGNORABLE != 0;
}

/// Whether text of a script that runs right to left is a number or a flag, which do not.
fn is_number(program: &Program, run: &Run) -> bool {
    let is_indicator = |c: &u32| (0x1F1E6..=0x1F1FF).contains(c);
    let is_digit = |g: &Glyph| g.props & DIGIT != 0;
    (run.glyphs.iter().any(is_digit) || run.lane.iter().any(is_indicator))
        && !run.lane.iter().any(|c| program.unicode.is_letter(*c))
}

/// Runs a style's joining table over the letters, which gives each the feature of its form.
fn join_letters(program: &Program, plan: &Plan, text: &Text, run: &mut Run) {
    let joins = &program.styles[plan.style].joins;
    // The nearest letter on one side.
    let around = |side: usize| {
        let units = text.around[side];
        // Five characters are at most ten units, and one more may cut a character in two.
        let units = if side == 0 {
            &units[units.len().saturating_sub(2 * REACH + 1)..]
        } else {
            &units[..units.len().min(2 * REACH)]
        };
        let mut kinds = [JOINS_THROUGH; REACH];
        for (i, c) in char::decode_utf16(units.iter().copied()).enumerate() {
            let c = c.unwrap_or(char::REPLACEMENT_CHARACTER);
            let kind = program.props(c as u32) & JOINING;
            if side == 0 {
                kinds.rotate_right(1);
                kinds[0] = kind;
            } else if i < REACH {
                kinds[i] = kind;
            }
        }
        kinds.into_iter().find(|kind| *kind != JOINS_THROUGH)
    };
    let entry = |state: u32, kind: u32| joins[state as usize * KINDS_OF_LETTER + kind as usize];
    // Whether the last letter may still change its form.
    let is_open = |state: u32| (0..KINDS_OF_LETTER as u32).any(|kind| entry(state, kind)[0] != 0);
    let mut state = around(0).map_or(0, |kind| entry(0, kind)[2]);
    let mut last: Option<(usize, u32)> = None;
    let count = run.glyphs.len();
    for i in 0..count {
        let kind = run.glyphs[i].props & JOINING;
        if kind == JOINS_THROUGH {
            continue;
        }
        let [before, form, next] = entry(state, kind);
        let reaches = kind >= 2;
        if let Some((at, old)) = last {
            let mut old = old;
            if before != 0 {
                old = before;
                run.joined(at, i + 1);
            } else if reaches || is_open(state) {
                run.unsafe_to_concat(at, i + 1);
            }
            run.glyphs[at].mask |= plan.forms[old as usize];
        } else if reaches {
            run.unsafe_to_concat(0, i + 1);
        }
        last = Some((i, form));
        state = next;
    }
    let Some((at, mut form)) = last else { return };
    if let Some(kind) = around(1) {
        let [before, ..] = entry(state, kind);
        if before != 0 {
            form = before;
            run.joined(at, count);
        } else if is_open(state) {
            run.unsafe_to_concat(at, count);
        }
    }
    run.glyphs[at].mask |= plan.forms[form as usize];
}

/// Marks characters that belong with the one before. Marks already are.
fn find_graphemes(unicode: &Unicode, run: &mut Run) -> bool {
    let is_indicator = |c: u32| (0x1F1E6..=0x1F1FF).contains(&c);
    let mut i = 0;
    while i < run.lane.len() {
        let c = run.lane[i];
        let continues = match c {
            0x1F3FB..=0x1F3FF | 0xFF9E | 0xFF9F | 0xE0020..=0xE007F => true,
            _ if is_indicator(c) => {
                i > 0 && is_indicator(run.lane[i - 1]) && run.glyphs[i - 1].props & CONTINUES == 0
            }
            0x200D => {
                if run
                    .lane
                    .get(i + 1)
                    .is_some_and(|c| unicode.is_pictograph(*c))
                {
                    run.glyphs[i].props |= CONTINUES;
                    i += 1;
                }
                true
            }
            _ => false,
        };
        if continues {
            run.glyphs[i].props |= CONTINUES;
        }
        i += 1;
    }
    run.glyphs.iter().any(|g| g.props & CONTINUES != 0)
}

fn each_grapheme(run: &mut Run, mut each: impl FnMut(&mut Run, usize, usize)) {
    let mut start = 0;
    for end in 1..=run.glyphs.len() {
        if run.glyphs.get(end).is_none_or(|g| g.props & CONTINUES == 0) {
            each(run, start, end);
            start = end;
        }
    }
}

/// Merges a grapheme's clusters, at the one level that merges nothing else too.
fn join_grapheme(run: &mut Run, start: usize, end: usize) {
    let level = core::mem::replace(&mut run.level, 0);
    run.merge(start, end);
    run.level = level;
}

/// Text read from a run and written, changed, to its spare storage.
struct Rewrite<'a> {
    program: &'a Program,
    run: &'a mut Run,
    at: usize,
}

impl Rewrite<'_> {
    /// Writes a character in place of the current one.
    fn put(&mut self, c: u32, id: u32, props: u32) {
        self.run.spare.0.push(Glyph {
            id,
            props,
            ..self.run.glyphs[self.at]
        });
        self.run.spare.1.push(c);
    }

    /// Writes the current character and moves on.
    fn keep(&mut self, id: u32) {
        self.put(self.run.lane[self.at], id, self.run.glyphs[self.at].props);
        self.at += 1;
    }

    /// Writes what a character decomposes to, if the font has glyphs for it: as little
    /// decomposed as those allow, or as much.
    fn split(&mut self, c: u32, little: bool) -> bool {
        let program = self.program;
        let Some((first, second)) = program.unicode.split(c) else {
            return false;
        };
        let id = self.program.glyph_of(second);
        if second != 0 && id.is_none() {
            return false;
        }
        let whole = self.program.glyph_of(first);
        if whole.is_none() || !little {
            if !self.split(first, little) {
                let Some(whole) = whole else { return false };
                self.put(first, whole, program.props(first));
            }
        } else if let Some(whole) = whole {
            self.put(first, whole, program.props(first));
        }
        if let Some(id) = id.filter(|_| second != 0) {
            self.put(second, id, program.props(second));
        }
        true
    }

    fn character(&mut self, little: bool) {
        let c = self.run.lane[self.at];
        let id = self.program.glyph_of(c);
        if let Some(id) = id.filter(|_| little) {
            return self.keep(id);
        }
        if self.split(c, little) {
            self.at += 1;
            return;
        }
        let space = space_width(c);
        let id = id.or_else(|| {
            if space != 0 {
                if let Some(id) = self.program.glyph_of(0x20) {
                    self.run.glyphs[self.at].props |= space << CLASS_SHIFT;
                    self.run.has_spaces = true;
                    return Some(id);
                }
            }
            // A hyphen that does not break looks like one that does.
            self.program.glyph_of(0x2010).filter(|_| c == 0x2011)
        });
        self.keep(id.unwrap_or(self.program.glyphs[0]));
    }

    /// A base with its marks when some variation selector is among them.
    fn selected(&mut self, end: usize) {
        while self.at < end {
            let c = self.run.lane[self.at];
            let nominal = self.program.glyph_of(c).unwrap_or(self.program.glyphs[0]);
            let next = self.run.lane.get(self.at + 1).filter(|_| self.at + 1 < end);
            let Some(selector) = next.copied().filter(|next| is_selector(*next)) else {
                self.keep(nominal);
                continue;
            };
            if let Some(id) = self.program.variant(c, selector) {
                self.merge_ahead();
                self.keep(id);
                self.at += 1;
            } else {
                self.keep(nominal);
                // The first selector the font does not know is no mark any more.
                self.run.glyphs[self.at].props &= !(CHARACTER_MARK | NONSPACING);
                self.character_as_is();
            }
            while self.at < end && is_selector(self.run.lane[self.at]) {
                self.character_as_is();
            }
        }
    }

    fn character_as_is(&mut self) {
        let id = self.program.glyph_of(self.run.lane[self.at]);
        self.keep(id.unwrap_or(self.program.glyphs[0]));
    }

    /// Merges the clusters of the current and the next character, and of whatever written
    /// before shares them.
    fn merge_ahead(&mut self) {
        let old = self.run.glyphs[self.at].cluster;
        self.run.merge(self.at, self.at + 2);
        let new = self.run.glyphs[self.at].cluster;
        if self.run.level < 2 && new != old {
            for glyph in self
                .run
                .spare
                .0
                .iter_mut()
                .rev()
                .take_while(|g| g.cluster == old)
            {
                glyph.cluster = new;
                glyph.mask &= !FLAGS;
            }
        }
    }
}

fn normalize(program: &Program, early: &[u32], run: &mut Run) {
    let count = run.glyphs.len();
    run.spare.0.clear();
    run.spare.1.clear();
    let mut text = Rewrite {
        program,
        run,
        at: 0,
    };
    let is_mark = |run: &Run, i: usize| run.glyphs[i].props & CHARACTER_MARK != 0;
    let mut has_marks = false;
    while text.at < count {
        // Characters up to the last one before a mark stand alone.
        let mark = (text.at + 1..count).find(|i| is_mark(text.run, *i));
        while text.at < mark.map_or(count, |mark| mark - 1) {
            text.character(true);
        }
        let Some(mark) = mark else { break };
        has_marks = true;
        let end = (mark..count)
            .find(|i| !is_mark(text.run, *i))
            .unwrap_or(count);
        if text.run.lane[text.at..end].iter().any(|c| is_selector(*c)) {
            text.selected(end);
        } else {
            while text.at < end {
                text.character(false);
            }
        }
    }
    core::mem::swap(&mut run.glyphs, &mut run.spare.0);
    core::mem::swap(&mut run.lane, &mut run.spare.1);
    if has_marks {
        order_marks(run, early);
    }
    // A grapheme joiner that kept no marks apart is as if it were not there.
    for i in 1..run.lane.len().saturating_sub(1) {
        if run.lane[i] == JOINER_OF_GRAPHEMES {
            let (last, next) = (class(&run.glyphs[i - 1]), class(&run.glyphs[i + 1]));
            if next == 0 || last <= next {
                run.glyphs[i].props &= !HIDDEN;
            }
        }
    }
    if has_marks {
        compose(program, run);
    }
    run.has_marks = true;
}

/// A mark's reordering class.
pub(super) fn class(glyph: &Glyph) -> u32 {
    if glyph.props & CHARACTER_MARK != 0 {
        glyph.props >> CLASS_SHIFT & 255
    } else {
        0
    }
}

fn order_marks(run: &mut Run, early: &[u32]) {
    let mut start = 0;
    while start < run.glyphs.len() {
        let end = (start..run.glyphs.len()).find(|i| class(&run.glyphs[*i]) == 0);
        let end = end.unwrap_or(run.glyphs.len());
        if end - start <= MOST_MARKS {
            for i in start + 1..end {
                let moved = class(&run.glyphs[i]);
                let to = (start..i)
                    .find(|j| class(&run.glyphs[*j]) > moved)
                    .unwrap_or(i);
                if to < i {
                    run.merge(to, i + 1);
                    run.glyphs[to..=i].rotate_right(1);
                    run.lane[to..=i].rotate_right(1);
                }
            }
            if !early.is_empty() {
                early_marks(run, early, start, end);
            }
        }
        start = end + 1;
    }
}

/// Brings marks a script puts first to the front of `start..end`: of those below the letter, then
/// of those above it, whichever lead their class.
fn early_marks(run: &mut Run, early: &[u32], mut start: usize, end: usize) {
    // Classes the moved marks take, less than any other's here, so that all stay in order.
    for (old, new) in [(220, 25), (230, 26)] {
        let from = (start..end).find(|i| class(&run.glyphs[*i]) >= old);
        let Some(from) = from else { break };
        let is_early = |i: &usize| class(&run.glyphs[*i]) == old && early.contains(&run.lane[*i]);
        let to = from + (from..end).take_while(is_early).count();
        if from == to {
            continue;
        }
        run.merge(start, to);
        run.glyphs[start..to].rotate_right(to - from);
        run.lane[start..to].rotate_right(to - from);
        for glyph in &mut run.glyphs[start..start + to - from] {
            glyph.props = glyph.props & !(255 << CLASS_SHIFT) | new << CLASS_SHIFT;
        }
        start += to - from;
    }
}

/// Puts marks back together with their base where the font has a glyph for both.
fn compose(program: &Program, run: &mut Run) {
    let mut starter = 0;
    (run.write, run.read) = (1, 1);
    while run.read < run.glyphs.len() {
        let glyph = run.glyphs[run.read];
        let last = run.write - 1;
        if glyph.props & CHARACTER_MARK != 0
            && (starter == last || class(&run.glyphs[last]) < class(&glyph))
        {
            let whole = program.unicode.join(run.lane[starter], run.lane[run.read]);
            if let Some((c, id)) = whole.and_then(|c| Some((c, program.glyph_of(c)?))) {
                run.seek(run.write + 1);
                if run.level < 2 {
                    run.merge(starter, run.write);
                }
                run.write -= 1;
                run.lane[starter] = c;
                run.glyphs[starter].id = id;
                run.glyphs[starter].props = program.props(c);
                continue;
            }
        }
        run.seek(run.write + 1);
        if class(&run.glyphs[run.write - 1]) == 0 {
            starter = run.write - 1;
        }
    }
    run.finish_pass();
}

/// Gives digits around a fraction slash the features that shape them.
fn fractions(run: &mut Run, [before, slash, after]: [u32; 3]) {
    let is_digit = |run: &Run, i: usize| run.glyphs[i].props & DIGIT != 0;
    let count = run.glyphs.len();
    let mut i = 0;
    while i < count {
        if run.lane[i] != SLASH {
            i += 1;
            continue;
        }
        let start = (0..i)
            .rev()
            .find(|j| !is_digit(run, *j))
            .map_or(0, |j| j + 1);
        let end = (i + 1..count).find(|j| !is_digit(run, *j)).unwrap_or(count);
        if start == i || end == i + 1 {
            // Digits on the other side would have made a fraction.
            run.unsafe_to_concat(i, i + 1);
            i += 1;
            continue;
        }
        run.mixed = true;
        run.unsafe_to_break(start, end);
        run.glyphs[start..i]
            .iter_mut()
            .for_each(|g| g.mask |= before);
        run.glyphs[i].mask |= slash;
        run.glyphs[i + 1..end]
            .iter_mut()
            .for_each(|g| g.mask |= after);
        i = end;
    }
}
