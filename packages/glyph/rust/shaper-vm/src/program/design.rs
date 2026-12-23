//! Numbers that depend on where a font is in its design space.
//!
//! What varies is kept as the compiler packed it. `Program::set_position` walks it once: it finds
//! how far each region of the space reaches, sums rows of differences over the regions, combines
//! the sums where the font asks for more than that, and puts the results in the lanes the machine
//! reads. The machine never knows of any of this.
//!
//! Sums are of 32-bit floats in the order the compiler gives, but for some that decide what applies,
//! since the results have to equal what HarfBuzz rounds. Such a sum is made in double precision and
//! then cut, which comes to the same. What is read never depends on the position, so that a program that loads
//! can be moved anywhere.

use super::load::{Program, Reader, Shared};
use super::wire::*;
use alloc::vec;
use alloc::vec::Vec;

const ONE: i32 = 1 << 16;

/// A way a font can vary, in 16.16.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Axis {
    pub tag: u32,
    pub min: i32,
    pub default: i32,
    pub max: i32,
}

/// What a program knows of its design space. Empty for a font that does not vary.
#[derive(Default)]
pub(super) struct Design {
    pub axes: Vec<Axis>,
    /// How positions along each axis are bent, packed.
    bends: Vec<u8>,
    /// What varies, packed.
    moves: Vec<u8>,
}

/// The numbers of a program that can move, but for how far glyphs move the pen.
#[derive(Clone, Default)]
pub(super) struct Numbers {
    pub heights: Vec<i32>,
    /// How far above the line the vertical origin of each glyph is.
    pub origins: Vec<i32>,
    /// Metrics of lines as `Facts` lists them, then how far above the baseline a line starts and
    /// ends, for fonts that do not say where glyphs go in text down.
    pub facts: Vec<i32>,
    pub carets: Vec<i32>,
    /// What is added to a glyph's position and advance, and whether that says anything of text
    /// across, and of text down.
    pub values: Vec<[i32; 6]>,
    /// Attachment points as the bits of fractions, the first standing for none.
    pub points: Vec<[i32; 2]>,
    /// Left, right, bottom and top of glyphs, for fonts whose marks or vertical origins are placed by
    /// them. The first two count for marks alone.
    pub boxes: Vec<[i32; 4]>,
}

impl Numbers {
    /// Every number that can move, by `ADVANCES` and so on.
    fn lanes<'a>(&'a self, advances: &'a [i32]) -> [&'a [i32]; LANES] {
        [
            advances,
            &self.heights,
            &self.origins,
            &self.facts,
            &self.carets,
            self.values.as_flattened(),
            self.points.as_flattened(),
            self.boxes.as_flattened(),
        ]
    }

    fn lanes_mut<'a>(&'a mut self, advances: &'a mut [i32]) -> [&'a mut [i32]; LANES] {
        [
            advances,
            &mut self.heights,
            &mut self.origins,
            &mut self.facts,
            &mut self.carets,
            self.values.as_flattened_mut(),
            self.points.as_flattened_mut(),
            self.boxes.as_flattened_mut(),
        ]
    }
}

/// Stands for the box of a glyph that has none.
pub(super) const NO_BOX: [i32; 4] = [i32::MIN; 4];

/// The whole number at or below another.
fn below(value: f64) -> i32 {
    fit(floor(value))
}

fn floor(value: f64) -> i64 {
    let whole = value as i64;
    whole.saturating_sub((whole as f64 > value) as i64)
}

fn above(value: f32) -> i32 {
    below(-value as f64).saturating_neg()
}

/// To the nearest whole number, halves up.
pub(crate) fn round(value: f32) -> i32 {
    below(value as f64 + 0.5)
}

/// What a number of a lane is where the font is: `from` is that at the default position, `to` what
/// is there so far, and `by` the cell that moves it.
fn moved(way: u32, lane: usize, from: i32, to: i32, by: f32) -> i32 {
    let new = match way {
        ANEW => round(by),
        // Lengths have no sign and take one bit more, which HarfBuzz keeps.
        ADDED if lane <= HEIGHTS => {
            return (from as f32 + floor(by as f64 + 0.5) as f32) as u32 as i32;
        }
        // Boxes are in single precision from then on.
        ADDED if lane == BOXES => from.saturating_add(round(by)) as f32 as i32,
        ADDED => from.saturating_add(round(by)),
        ROUNDED_TOGETHER => round(from as f32 + by),
        FRACTION => (f32::from_bits(from as u32) + by).to_bits() as i32,
        ANEW_BELOW => below(by as f64),
        ANEW_ABOVE => above(by),
        ANEW_LEAST => below(by as f64).min(to),
        _ => above(by).max(to),
    };
    // Nothing advances backwards, and fonts that would have it so stand still.
    if lane <= HEIGHTS {
        new.max(0)
    } else {
        new
    }
}

/// Sine and cosine of up to a few turns, to far more than single precision.
pub(crate) fn sin_cos(angle: f32) -> (f64, f64) {
    use core::f64::consts::FRAC_PI_2;
    let angle = angle as f64;
    let quarters = angle / FRAC_PI_2;
    let quarter = (quarters + if quarters < 0.0 { -0.5 } else { 0.5 }) as i64;
    let x = angle - quarter as f64 * FRAC_PI_2;
    // Both series, term by term.
    let (mut sin, mut cos, mut term) = (0.0, 0.0, 1.0);
    for i in 1..18 {
        let sign = if (i - 1) & 2 == 0 { 1.0 } else { -1.0 };
        match i & 1 {
            1 => cos += sign * term,
            _ => sin += sign * term,
        }
        term *= x / i as f64;
    }
    match quarter & 3 {
        0 => (sin, cos),
        1 => (cos, -sin),
        2 => (-sin, -cos),
        _ => (-cos, sin),
    }
}

/// What a step makes of two numbers. Those that take one ignore the second.
pub(crate) fn combine(step: u32, a: f32, b: f32) -> f32 {
    match step {
        CELL_ADD => a + b,
        CELL_MULTIPLY => a * b,
        CELL_LEAST => a.min(b),
        CELL_BELOW => below(a as f64) as f32,
        // Here halves go away from zero.
        CELL_NEAREST if a < 0.0 => -(round(-a) as f32),
        CELL_NEAREST => round(a) as f32,
        _ => {
            let (sin, cos) = sin_cos(a);
            (match step {
                CELL_SINE => sin,
                CELL_COSINE => cos,
                _ => sin / cos,
            }) as f32
        }
    }
}

/// How far a region reaches a place along an axis: not at all at zero and beyond its ends, and in
/// full at the peak. With a peak at zero it is everywhere else.
fn reach(at: i32, [start, peak, end]: [i32; 3]) -> f32 {
    let (part, whole) = if at != 0 && (at == peak || peak == 0) {
        (1, 1)
    } else if at == 0 || at <= start || at >= end {
        (0, 1)
    } else if at < peak {
        (at - start, peak - start)
    } else {
        (end - at, end - peak)
    };
    part as f32 / whole as f32
}

/// How far every region reaches a position.
fn regions(r: &mut Reader, position: &[i16]) -> Option<Vec<f32>> {
    let mut regions = Vec::new();
    for _ in 0..r.count() {
        let mut all = 1.0;
        for _ in 0..r.count() {
            let axis = r.num() as usize;
            all *= match position.get(axis) {
                Some(at) => reach(*at as i32, [0; 3].map(|_| r.signed() as i16 as i32)),
                // Only where another region does not reach.
                None => (*regions.get(axis - position.len())? == 0.0) as u32 as f32,
            };
        }
        regions.push(all);
    }
    Some(regions)
}

/// Adds up rows of differences that count in the same regions, and appends the sums. Only loading
/// reads columns of regions that are not reached. `parts` is room to work in.
fn sums(
    r: &mut Reader,
    regions: &[f32],
    loads: bool,
    parts: &mut Vec<f64>,
    cells: &mut Vec<f64>,
) -> Option<()> {
    let columns = r.count();
    let says = r.num();
    let rows = r.table(says as usize >> 1, 1)?;
    let is_fine = says & FINE != 0;
    let add = |a: f64, b: f64| {
        if is_fine {
            a + b
        } else {
            (a + b) as f32 as f64
        }
    };
    let first = cells.len();
    cells.resize(first + rows, 0.0);
    let sums = &mut cells[first..];
    // What is still to be added to each sum, together.
    parts.clear();
    parts.resize(rows, 0.0);
    for _ in 0..columns {
        let says = r.num();
        let region = *regions.get(says as usize >> 2)?;
        let (is_whole, mut column) = r.fractions(rows)?;
        if region == 0.0 && !loads {
            continue;
        }
        for (sum, part) in sums.iter_mut().zip(&mut *parts) {
            let difference = if is_whole {
                let v = column.small();
                ((v >> 1) as i32 ^ -((v & 1) as i32)) as f32
            } else {
                let (bits, rest) = column.bytes.split_first_chunk()?;
                column.bytes = rest;
                f32::from_le_bytes(*bits)
            };
            if region == 0.0 {
                continue;
            }
            if says & JOINS == 0 {
                *sum = add(*sum, core::mem::take(part));
            }
            *part = add(*part, add(region as f64 * difference as f64, 0.0));
            if says & STANDS_ALONE != 0 {
                *sum = add(*sum, core::mem::take(part));
            }
        }
        if column.short || !column.bytes.is_empty() {
            return None;
        }
    }
    for (sum, part) in sums.iter_mut().zip(parts) {
        *sum = add(*sum, *part);
    }
    Some(())
}

/// Every sum and step at a position, after a zero.
fn cells(r: &mut Reader, position: &[i16], loads: bool) -> Option<Vec<f64>> {
    let regions = regions(r, position)?;
    let (mut parts, mut cells) = (Vec::new(), vec![0.0]);
    for _ in 0..r.count() {
        sums(r, &regions, loads, &mut parts, &mut cells)?;
    }
    for _ in 0..r.count() {
        let step = r.small();
        let mut cell = || {
            let back = r.small() as usize;
            cells.get(cells.len().wrapping_sub(back)).copied()
        };
        let (a, b) = (cell()?, cell()?);
        let result = if step == CELL_UNDER {
            let (c, d) = (cell()?, cell()?);
            [d, c][(a < b) as usize]
        } else {
            combine(step, a as f32, b as f32) as f64
        };
        cells.push(result);
    }
    Some(cells)
}

impl Design {
    pub fn read(r: &mut Reader) -> Self {
        let axes = (0..r.count()).map(|_| Axis {
            tag: r.num(),
            min: r.signed(),
            default: r.signed(),
            max: r.signed(),
        });
        let axes: Vec<_> = axes.collect();
        if axes.is_empty() {
            return Self::default();
        }
        let n = r.count();
        let (bends, moves) = r.bytes.split_at(n);
        r.bytes = &[];
        Self {
            axes,
            bends: bends.to_vec(),
            moves: moves.to_vec(),
        }
    }

    pub fn places(&self, settings: &[(u32, f32)]) -> Option<Vec<i16>> {
        let wide = |v: i32| v as f32 / ONE as f32;
        let r = &mut Reader::new(&self.bends);
        let mut places = Vec::new();
        for axis in &self.axes {
            let setting = settings.iter().rev().find(|s| s.0 == axis.tag);
            let default = wide(axis.default);
            let least = wide(axis.min).min(default);
            let most = wide(axis.max).max(default);
            let value = setting.map_or(default, |s| s.1).max(least).min(most);
            let part = if value == default {
                0.0
            } else if value < default {
                (value - default) / (default - least)
            } else {
                (value - default) / (most - default)
            };
            let place = round(part * ONE as f32);
            let at = wide(place);
            let mut bent = at;
            for _ in 0..r.count() {
                // Where a straight piece begins to count, a place on it, and its slope.
                let [first, from, to, rise, run] = [0; 5].map(|_| r.signed());
                if place >= first {
                    bent = wide(to) + rise as f32 * (at - wide(from)) / run as f32;
                }
            }
            places.push(round(bent * ONE as f32));
        }
        // One more than the cell of what the other axes add to each, or zero.
        let leans = r.all(places.len());
        if leans.iter().any(|cell| *cell != 0) {
            let rough = |place: &i32| round(*place as f32 / 4.0) as i16;
            let rough: Vec<_> = places.iter().map(rough).collect();
            let cells = cells(&mut Reader::new(&self.moves), &rough, false)?;
            for (cell, place) in leans.iter().zip(&mut places) {
                if let Some(cell) = cell.checked_sub(1) {
                    let by = round(*cells.get(cell as usize)? as f32 * 4.0);
                    *place = place.wrapping_add(by).clamp(-ONE, ONE);
                }
            }
        }
        let short = |place: i32| (place.wrapping_add(2) >> 2) as i16;
        (!r.short && r.bytes.is_empty()).then(|| places.into_iter().map(short).collect())
    }
}

impl Program {
    /// The ways the font varies, none for one that does not.
    pub fn axes(&self) -> &[Axis] {
        &self.design.axes
    }

    /// The position that settings of axes ask for, in the order of `axes` and as 2.14. The last
    /// setting of an axis counts, and an axis without one stays at its default.
    pub fn normalize(&self, settings: &[(u32, f32)]) -> Vec<i16> {
        self.design.places(settings).unwrap_or_default()
    }

    pub(super) fn point(&self, point: u32) -> [f32; 2] {
        self.numbers.points[point as usize].map(|side| f32::from_bits(side as u32))
    }

    /// Whether the font is, by default, what another program makes of it that cannot move.
    #[cfg(feature = "compiler")]
    pub(crate) fn rests_like(&self, still: &Self) -> bool {
        self.position.is_empty() && self.numbers.facts == still.numbers.facts
    }

    /// Where the font is, 2.14 along each axis; empty where nothing varies, which is where most
    /// fonts have their default. Whatever else varies with the font, such as its outlines, is to be
    /// read at the same place.
    pub fn coordinates(&self) -> &[i16] {
        &self.position
    }

    /// Moves the font to another position, 2.14 along each axis, by rewriting the numbers that
    /// depend on it. Plans are kept, except where other features apply: see `Plan::serves`.
    pub fn set_position(&mut self, position: &[i16]) {
        // Loading has walked all that this does.
        let walked = self.walk(position, false);
        debug_assert!(walked.is_some());
    }

    /// `None` when what varies is malformed.
    pub(super) fn walk(&mut self, position: &[i16], loads: bool) -> Option<()> {
        let shared = self.shared.clone();
        let Shared { design, base, .. } = &*shared;
        if !design.axes.is_empty() {
            let mut at = position.to_vec();
            at.resize(design.axes.len(), 0);
            let is_origin = at.iter().all(|at| *at == 0);
            let r = &mut Reader::new(&design.moves);
            let cells = cells(r, &at, loads)?;
            for case in &mut self.cases {
                *case = *cells.get(r.num() as usize)? as u32;
            }
            let (base, mut lanes) = (
                base.lanes(&shared.advances),
                self.numbers.lanes_mut(&mut self.advances),
            );
            for _ in 0..r.count() {
                let lane = r.num() as usize;
                let way = r.num();
                let n = r.count();
                let numbers = r.ascending(n);
                let (from, to) = (base.get(lane)?, lanes.get_mut(lane)?);
                for (number, cell) in numbers.into_iter().zip(r.deltas(n)) {
                    let (from, to) = (*from.get(number as usize)?, to.get_mut(number as usize)?);
                    let by = *cells.get(cell as usize)? as f32;
                    // Nothing varies here, not even by a region that is everywhere.
                    *to = if is_origin {
                        from
                    } else {
                        moved(way, lane, from, *to, by)
                    };
                }
            }
            if r.short || !r.bytes.is_empty() {
                return None;
            }
            self.position = if is_origin { Vec::new() } else { at };
        }
        self.center();
        Some(())
    }

    /// Puts glyphs of a font without vertical metrics on the line.
    fn center(&mut self) {
        let (gives_heights, gives_origins) = (self.gives_heights, self.gives_origins);
        let numbers = &mut self.numbers;
        // Negative, as that way is one more.
        let line = |i: usize| {
            numbers
                .facts
                .get(i)
                .map_or(0, |side| (*side).min(side.wrapping_neg()))
        };
        let (above, under) = (line(5).saturating_neg(), line(6));
        if gives_heights {
            let down = under.saturating_sub(above);
            numbers.heights.fill(down.wrapping_neg());
        }
        if gives_origins {
            numbers.origins.fill(above);
            for (origin, shape) in numbers.origins.iter_mut().zip(&numbers.boxes) {
                if let Some([_, top, _, height]) = extents(shape) {
                    let room = above.saturating_sub(under) as i64 + height as i64;
                    *origin = fit(top as i64 + (room >> 1));
                }
            }
        }
    }
}

/// The nearest number there is room for.
pub(super) fn fit(value: i64) -> i32 {
    value.clamp(i32::MIN as i64, i32::MAX as i64) as i32
}

/// Left, top, width and height of a box, the height being negative.
pub(super) fn extents(shape: &[i32; 4]) -> Option<[i32; 4]> {
    let [left, right, bottom, top] = shape.map(i64::from);
    let sides = [left, top, right - left, bottom - top];
    (*shape != NO_BOX).then(|| sides.map(fit))
}

#[cfg(test)]
mod tests {
    use super::sin_cos;

    #[test]
    fn angles_agree_with_the_standard_library() {
        for i in -40_000..40_000 {
            let angle = i as f32 / 16384.0 * core::f32::consts::PI;
            let (sin, cos) = sin_cos(angle);
            let expected = (angle as f64).sin_cos();
            let is_close = |a: f64, b: f64| (a - b).abs() < 1e-13;
            assert!(
                is_close(sin, expected.0) && is_close(cos, expected.1),
                "{angle}"
            );
        }
    }
}
