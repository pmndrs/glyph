//! From characters to the first glyphs: clusters, direction, normalization and feature masks.

use super::load::{Program, Table, SPECIAL};
use super::marks;
use super::plan::{Direction, Plan};
use super::record::*;
use super::script;
use super::unicode::*;
use super::wire::*;
use super::{Error, Text};
use pmndrs_glyph_unicode::line_break::{LETTER, PICTOGRAPH};
use pmndrs_glyph_unicode::Unicode;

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
    number(text, run);
    true
}

/// Gives characters the numbers of the clusters they are to be in.
fn number(text: &Text, run: &mut Run) {
    if text.starts.is_empty() {
        return;
    }
    let is_whole = |start: &u32| {
        let at = start.wrapping_sub(text.first_cluster) as usize;
        let mut units = text.units[0].iter().chain(text.units[1]);
        let pair = at
            .checked_sub(1)
            .and_then(|at| Some((*units.nth(at)?, *units.next()?)));
        !pair.is_some_and(|(a, b)| a & 0xFC00 == 0xD800 && b & 0xFC00 == 0xDC00)
    };
    debug_assert!(text.starts.is_sorted() && text.starts.iter().all(is_whole));
    let mut starts = text.starts.iter().peekable();
    let mut cluster = text.first_cluster;
    for glyph in &mut run.glyphs {
        while let Some(start) = starts.next_if(|start| **start <= glyph.cluster) {
            cluster = cluster.max(*start);
        }
        glyph.cluster = cluster;
    }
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
pub(super) fn load(
    program: &Program,
    plan: &Plan,
    text: &Text,
    run: &mut Run,
) -> Result<(), Error> {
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
    number(text, run);
    if run.glyphs.is_empty() {
        return Ok(());
    }
    look_around(text, run);
    let continues = find_graphemes(program.unicode, run);
    // What starts a text and continues a letter goes to the one that text before this ends with, past
    // what is ignored.
    let waits = |g: &&Glyph| g.props & (CHARACTER_MARK | IGNORABLE | CONTINUES) != 0;
    let waiting = run.glyphs.iter().take_while(waits).count();
    run.unsafe_to_concat(0, waiting);
    // A joiner that ends one would join a sign after it to its own. The first of that is marked as
    // well: it keeps its mark where clusters merge.
    if run.lane.last() == Some(&0x200D) {
        let starts = |g: &Glyph| g.props & CONTINUES == 0;
        let first = run.glyphs.iter().rposition(starts).unwrap_or(0);
        run.unsafe_to_concat(first, run.glyphs.len());
    }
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
            0 | 3 => run.merge_grapheme(start, end),
            _ => run.unsafe_to_break(start, end),
        });
    }
    let style = &plan.style;
    let (across, backward) = match plan.direction {
        Direction::LeftToRight => (true, false),
        Direction::RightToLeft => (true, true),
        Direction::TopToBottom => (false, false),
        Direction::BottomToTop => (false, true),
    };
    run.backward = across && backward && style.way != FORWARD;
    if across && !backward && style.way == BACKWARD {
        let ends = |is: &dyn Fn((&Glyph, &u32)) -> bool| {
            let mut all = run.glyphs.iter().zip(&run.lane);
            Some((all.clone().position(is)?, all.rposition(is)?))
        };
        let digits =
            ends(&|(glyph, c)| glyph.props & DIGIT != 0 || (0x1F1E6..=0x1F1FF).contains(c));
        let letters = ends(&|(_, c)| program.unicode.row(*c).line & LETTER != 0);
        // Numbers and flags do not run right to left.
        run.backward = digits.is_none() || letters.is_some();
        if let Some(digits) = digits {
            // The whole text decided that. Digits cut from all letters would decide otherwise, or
            // what is cut from all digits.
            let whole = run.glyphs.len();
            run.unsafe_to_concat(0, whole);
            run.beyond_pairs(0, whole);
            let (first, last) = letters.unwrap_or(digits);
            // One character alone is the same either way.
            run.unsafe_to_break(1, first + 1);
            run.unsafe_to_break(last, whole - 1);
        }
    }
    if run.backward != backward {
        // Text is shaped in the direction of its script, or down, whatever is asked for. What comes
        // first in it does not continue what then goes before it.
        each_grapheme(run, |run, start, end| {
            if start > 0 {
                run.glyphs[start - 1].props &= !CONTINUES;
            }
            // Clusters the caller gave stay as they are.
            if run.level == 1 && text.starts.is_empty() {
                run.merge(start, end);
            }
            run.glyphs[start..end].reverse();
            run.lane[start..end].reverse();
        });
        run.glyphs.reverse();
        run.lane.reverse();
        run.around.swap(0, 1);
        run.at_once = false;
        // A pair's value is then on the glyph after it in the text.
        run.beyond_pairs(0, run.glyphs.len());
    }
    let [prepare, order, pick, _] = style.steps;
    script::step(program, plan, run, prepare)?;
    if backward {
        for (c, glyph) in run.lane.iter_mut().zip(&mut run.glyphs) {
            let has_mirror = glyph.props & MIRRORED != 0;
            let mirror = has_mirror.then(|| program.unicode.mirror(*c)).flatten();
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
    normalize(program, plan, order, run)?;
    if let Some([before, slash, after]) = plan.fraction {
        let masks = if run.backward {
            [after, slash, before]
        } else {
            [before, slash, after]
        };
        fractions(run, masks);
    }
    script::step(program, plan, run, pick)?;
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
    Ok(())
}

/// Decodes the characters nearest the run.
fn look_around(text: &Text, run: &mut Run) {
    for (side, units) in text.around.into_iter().enumerate() {
        // Five characters are at most ten units, and one more may cut a character in two.
        let units = if side == 0 {
            &units[units.len().saturating_sub(2 * REACH + 1)..]
        } else {
            &units[..units.len().min(2 * REACH)]
        };
        let around = &mut run.around[side];
        around.clear();
        around.reserve(2 * REACH + 1);
        let characters = char::decode_utf16(units.iter().copied());
        around.extend(characters.map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER) as u32));
        if side == 0 {
            around.reverse();
        }
        around.truncate(REACH);
    }
}

/// Marks characters that belong with the one before. Marks already are.
fn find_graphemes(unicode: &Unicode, run: &mut Run) -> bool {
    let is_indicator = |c: u32| (0x1F1E6..=0x1F1FF).contains(&c);
    let mut i = 0;
    while i < run.lane.len() {
        let c = run.lane[i];
        let next = run.lane.get(i + 1).copied();
        let continues = match c {
            0x1F3FB..=0x1F3FF | 0xFF9E | 0xFF9F | 0xE0020..=0xE007F => true,
            _ if is_indicator(c) => {
                let second = i > 0
                    && is_indicator(run.lane[i - 1])
                    && run.glyphs[i - 1].props & CONTINUES == 0;
                if !second && !next.is_some_and(is_indicator) {
                    // It would make a flag with another.
                    run.unsafe_to_concat(i, (i + 2).min(run.lane.len()));
                }
                second
            }
            0x200D => {
                if next.is_some_and(|c| unicode.row(c).line & PICTOGRAPH != 0) {
                    run.glyphs[i].props |= CONTINUES;
                    i += 1;
                } else if next.is_some() {
                    run.unsafe_to_concat(i, i + 2);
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

/// Text read from a run and written, changed, to its spare storage.
struct Rewrite<'a> {
    program: &'a Program,
    /// The style's own way to split some characters.
    splits: Option<Table<'a>>,
    run: &'a mut Run,
    at: usize,
    /// Whether some character was split, which may have to be put together again.
    is_split: bool,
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
        if let Some(side) = self.run.side.get(self.at) {
            self.run.spare.2.push(*side);
        }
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
        let own = self.splits.and_then(|table| table.find(c));
        let halves = match own {
            Some(0) => None,
            // Letters are kept beside what they split off, ideographs replaced.
            Some(first) => Some((first, if c < DOUBLES { c } else { 0 })),
            None => program.unicode.split(c),
        };
        let Some((first, second)) = halves else {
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
            self.is_split = true;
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
        self.keep(id.unwrap_or(self.program.packed(0)));
    }

    /// A base with its marks when some variation selector is among them.
    fn selected(&mut self, end: usize) {
        while self.at < end {
            let c = self.run.lane[self.at];
            let nominal = self.program.glyph_of(c).unwrap_or(self.program.packed(0));
            let next = self.run.lane.get(self.at + 1).filter(|_| self.at + 1 < end);
            let Some(selector) = next.copied().filter(|next| is_selector(*next)) else {
                self.keep(nominal);
                continue;
            };
            if let Some(id) = self.program.variant(c, selector) {
                // Its flags are those of the base by now: they are one grapheme.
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
        self.keep(id.unwrap_or(self.program.packed(0)));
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

fn normalize(program: &Program, plan: &Plan, order: u32, run: &mut Run) -> Result<(), Error> {
    let style = &plan.style;
    let table = |place: u32| program.keys((place as usize).wrapping_sub(1));
    let count = run.glyphs.len();
    run.spare.0.clear();
    run.spare.1.clear();
    run.spare.2.clear();
    let mut text = Rewrite {
        program,
        splits: table(style.splits),
        run,
        at: 0,
        is_split: false,
    };
    let is_mark = |run: &Run, i: usize| run.glyphs[i].props & CHARACTER_MARK != 0;
    let mut has_marks = false;
    while text.at < count {
        // Characters up to the last one before a mark stand alone.
        let mark = (text.at + 1..count).find(|i| is_mark(text.run, *i));
        while text.at < mark.map_or(count, |mark| mark - 1) {
            text.character(plan.asks & SPLITS_ALONE == 0);
        }
        let Some(mark) = mark else { break };
        has_marks = true;
        let end = (mark..count)
            .find(|i| !is_mark(text.run, *i))
            .unwrap_or(count);
        // Marks can belong to another cluster, in text turned around, and what they do to a base
        // depends on it. The first cluster is marked too: signs can wait for what follows.
        text.run.unsafe_to_break(text.at, end);
        text.run.unsafe_to_concat(text.at, end);
        if text.run.lane[text.at..end].iter().any(|c| is_selector(*c)) {
            text.selected(end);
        } else {
            while text.at < end {
                text.character(plan.asks & SPLITS_MARKED == 0);
            }
        }
    }
    let is_split = text.is_split;
    core::mem::swap(&mut run.glyphs, &mut run.spare.0);
    core::mem::swap(&mut run.lane, &mut run.spare.1);
    // Without sides the two would only trade places, and a warm run grow the other.
    if !run.side.is_empty() {
        core::mem::swap(&mut run.side, &mut run.spare.2);
    }
    if has_marks {
        order_marks(run);
        script::step(program, plan, run, order)?;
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
    if (has_marks || is_split) && plan.asks & COMPOSES != 0 {
        let counts = plan.asks & UNLESS_ANCHORED == 0 || !plan.is_anchored;
        let pairs = table(style.joins_pairs).filter(|_| counts);
        compose(program, pairs, plan.asks & KEEPS_MARKS_APART != 0, run);
    }
    run.has_marks = true;
    Ok(())
}

/// A mark's reordering class.
pub(super) fn class(glyph: &Glyph) -> u32 {
    if glyph.props & CHARACTER_MARK != 0 {
        glyph.props >> CLASS_SHIFT & 255
    } else {
        0
    }
}

fn order_marks(run: &mut Run) {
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
                    let turn = |lane: &mut [u32]| lane.rotate_right(1);
                    run.each_lane(to..i + 1, turn, |glyphs| glyphs.rotate_right(1));
                }
            }
        }
        start = end + 1;
    }
}

/// Puts marks back together with their base where the font has a glyph for both.
fn compose(program: &Program, own: Option<Table>, marks_apart: bool, run: &mut Run) {
    let join = |first: u32, second: u32| {
        if marks_apart && program.props(first) & CHARACTER_MARK != 0 {
            return None;
        }
        program.unicode.join(first, second).or_else(|| {
            let key = (first < 1 << 16 && second < 1 << 16).then_some(first << 16 | second)?;
            own?.find(key)
        })
    };
    let mut starter = 0;
    (run.write, run.read) = (1, 1);
    while run.read < run.glyphs.len() {
        let glyph = run.glyphs[run.read];
        let last = run.write - 1;
        if glyph.props & CHARACTER_MARK != 0
            && (starter == last || class(&run.glyphs[last]) < class(&glyph))
        {
            let whole = join(run.lane[starter], run.lane[run.read]);
            if let Some((c, id)) = whole.and_then(|c| Some((c, program.glyph_of(c)?))) {
                run.seek(run.write + 1);
                if run.level < 2 {
                    run.merge(starter, run.write);
                }
                // Its flags are those of the base by now: they are one grapheme.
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
        // More digits on either side would belong to it too.
        run.unsafe_to_concat(start.saturating_sub(1), (end + 1).min(count));
        if start == i || end == i + 1 {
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
