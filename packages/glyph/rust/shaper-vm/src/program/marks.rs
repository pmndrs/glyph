//! Marks placed by their boxes, for fonts that do not say where theirs go.

use super::load::Program;
use super::machine::{component, ligature, parts};
use super::plan::{Direction, Plan};
use super::record::*;
use super::text::class;
use super::wire::BACKWARD;

/// `[left, top, width, height]` with y up, so heights are negative.
type Box = [i32; 4];

// Reordering classes that say where a mark goes. The low ones only order marks.
const BELOW_LEFT_ATTACHED: u32 = 200;
const BELOW_ATTACHED: u32 = 202;
const ABOVE_ATTACHED: u32 = 214;
const ABOVE_RIGHT_ATTACHED: u32 = 216;
const BELOW_LEFT: u32 = 218;
const BELOW: u32 = 220;
const BELOW_RIGHT: u32 = 222;
const ABOVE_LEFT: u32 = 228;
const ABOVE: u32 = 230;
const ABOVE_RIGHT: u32 = 232;
const DOUBLE_BELOW: u32 = 233;
const DOUBLE_ABOVE: u32 = 234;

/// Turns classes that order marks into ones that place them, while characters are still known.
pub(super) fn classify(run: &mut Run) {
    for (glyph, c) in run.glyphs.iter_mut().zip(&run.lane) {
        if glyph.props & NONSPACING == 0 {
            continue;
        }
        let place = match (class(glyph), *c) {
            (0, 0xE31 | 0xE34..=0xE37 | 0xE47 | 0xE4C..=0xE4E) => ABOVE_RIGHT,
            (0, 0xEB1 | 0xEB4..=0xEB7 | 0xEBB | 0xECC | 0xECD) => ABOVE,
            (0, 0xEBC) => BELOW,
            (1..=199, 0xE3A) | (3, _) => BELOW_RIGHT,
            // Hebrew points, then Arabic and Syriac vowels.
            (10 | 107, _) => ABOVE_RIGHT,
            (11 | 14, _) => ABOVE_LEFT,
            (13, _) => ABOVE_ATTACHED,
            (15..=25 | 30 | 33 | 118 | 129 | 131, _) => BELOW,
            (26..=36 | 122 | 132, _) => ABOVE,
            (class, _) => class,
        };
        glyph.props = glyph.props & !(255 << CLASS_SHIFT) | place << CLASS_SHIFT;
    }
}

pub(super) fn place(program: &Program, plan: &Plan, run: &mut Run, horizontal: bool) {
    let is_mark = |g: &Glyph| g.props & CHARACTER_MARK != 0;
    let mut base = 0;
    while base < run.glyphs.len() {
        let rest = &run.glyphs[base + 1..];
        let follows = |g: &&Glyph| is_mark(g) || g.props & HIDDEN != 0 || g.is_ignorable();
        let end = base + 1 + rest.iter().take_while(follows).count();
        if is_mark(&run.glyphs[base]) {
            base += 1;
            continue;
        }
        if end > base + 1 {
            around(program, plan, run, base, end, horizontal);
        }
        base = end;
    }
}

/// Stacks the marks after `base` around it.
fn around(
    program: &Program,
    plan: &Plan,
    run: &mut Run,
    base: usize,
    end: usize,
    horizontal: bool,
) {
    run.unsafe_to_break(base, end);
    let (on, at) = (run.glyphs[base], run.positions[base]);
    let marks = run.glyphs[base + 1..end].iter();
    let marks = marks.zip(&mut run.positions[base + 1..end]);
    // Without any boxes marks stay at the pen. Those a font says some glyphs lack are left where
    // the glyph puts them.
    let unknown = program.numbers.boxes.is_empty().then_some([0; 4]);
    let Some([_, top, _, height]) = program.extents(on.glyph()).or(unknown) else {
        for (_, position) in marks.filter(|(g, _)| g.props & NONSPACING != 0) {
            position.flatten(plan.keeps_places && !run.backward);
        }
        return;
    };
    // The advance centers marks better than the outline does, and serves empty glyphs too.
    let advance = program.advances[on.glyph() as usize];
    let whole = [
        at.x_offset,
        top.saturating_add(at.y_offset),
        advance,
        height,
    ];
    let count = parts(program, &on) as i32;
    // Marks are placed from the pen, which has moved past the base already in text that runs on.
    let sign = if run.backward { 1 } else { -1 };
    let mut pen = if run.backward {
        (0, 0)
    } else {
        (at.x_advance.saturating_neg(), at.y_advance.saturating_neg())
    };
    let (mut last_part, mut last_class) = (-1, 255);
    let (mut part, mut stack) = (whole, whole);
    // Parts go by the direction asked for, even in text that is turned around for it.
    let leftward = if horizontal {
        plan.direction == Direction::RightToLeft
    } else {
        program.styles[plan.style].way == BACKWARD
    };
    for (mark, position) in marks {
        let class = class(mark);
        if class == 0 {
            pen.0 = pen
                .0
                .saturating_add(position.x_advance.saturating_mul(sign));
            pen.1 = pen
                .1
                .saturating_add(position.y_advance.saturating_mul(sign));
            continue;
        }
        if count > 1 {
            let this = component(mark) as i32 - 1;
            let is_own = ligature(&on) != 0 && ligature(&on) == ligature(mark);
            let this = if is_own && this < count {
                this
            } else {
                count - 1
            };
            if this != last_part {
                (last_part, last_class) = (this, 255);
                let place = if leftward { count - 1 - this } else { this };
                part = whole;
                part[0] =
                    part[0].saturating_add((place as i64 * advance as i64 / count as i64) as i32);
                part[2] = advance / count;
            }
        }
        if class != last_class {
            (last_class, stack) = (class, part);
        }
        if let Some(mark) = program.extents(mark.glyph()) {
            let double = horizontal.then_some(!run.backward);
            (position.x_offset, position.y_offset) =
                stack_mark(&mut stack, mark, class, program.upem / 16, double);
        }
        position.x_offset = position.x_offset.saturating_add(pen.0);
        position.y_offset = position.y_offset.saturating_add(pen.1);
        (position.x_advance, position.y_advance) = (0, 0);
    }
}

/// Where a mark goes on the box of what is there already, which grows by the mark. `forward` is
/// for marks over two letters across: whether the second comes to the right. Boxes of painted
/// glyphs can be as large as numbers get, so sums stop there.
fn stack_mark(on: &mut Box, mark: Box, class: u32, gap: i32, forward: Option<bool>) -> (i32, i32) {
    let ([left, mut top, width, mut height], mark) = (on.map(i64::from), mark.map(i64::from));
    let x = match (class, forward) {
        (DOUBLE_BELOW | DOUBLE_ABOVE, Some(forward)) => {
            (if forward { width } else { 0 }) - mark[2] / 2
        }
        (BELOW_LEFT_ATTACHED | BELOW_LEFT | ABOVE_LEFT, _) => 0,
        (ABOVE_RIGHT_ATTACHED | BELOW_RIGHT | ABOVE_RIGHT, _) => width - mark[2],
        _ => (width - mark[2]) / 2,
    };
    let is_attached = matches!(class, BELOW_LEFT_ATTACHED..=ABOVE_RIGHT_ATTACHED);
    let gap = if is_attached { 0 } else { gap as i64 };
    let mut y = 0;
    match class {
        BELOW_LEFT_ATTACHED | BELOW_ATTACHED | BELOW_LEFT | BELOW | BELOW_RIGHT | DOUBLE_BELOW => {
            height = fit(height - gap);
            y = fit(top + height - mark[1]);
            // A mark below never moves up.
            if y > 0 {
                height = fit(height - y);
                y = 0;
            }
            height = fit(height + mark[3]);
        }
        ABOVE_ATTACHED | ABOVE_RIGHT_ATTACHED | ABOVE_LEFT | ABOVE | ABOVE_RIGHT | DOUBLE_ABOVE => {
            top = fit(top + gap);
            height = fit(height - gap);
            y = fit(top - (mark[1] + mark[3]));
            // A mark above moves down only half as far as it could.
            if y <= 0 {
                let back = -y / 2;
                top = fit(top + back);
                height = fit(height - back);
                y = fit(y + back);
            }
            top = fit(top - mark[3]);
            height = fit(height + mark[3]);
        }
        _ => {}
    }
    *on = [left, top, width, height].map(|side| side as i32);
    (fit(left - mark[0] + x) as i32, y as i32)
}

/// The nearest number that a position can be.
fn fit(value: i64) -> i64 {
    value.clamp(i32::MIN as i64, i32::MAX as i64)
}
