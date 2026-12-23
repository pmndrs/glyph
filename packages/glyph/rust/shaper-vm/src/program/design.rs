//! Numbers that depend on where a font is in its design space, and the space itself.
//!
//! `Program::set_position` finds how far each region of the space reaches once, sums every row of
//! differences over the regions once, and then writes the numbers that name a row in place. The
//! machine reads numbers and never knows of any of this.
//!
//! All sums are of 32-bit floats in the order of the font, and rounded where they are added, since
//! that is what the results have to equal.

use super::area::{self, Step};
use super::load::{centered, Program, Reader};
use super::wire::*;
use alloc::vec;
use alloc::vec::Vec;
use core::iter::repeat;
use core::ops::Range;

const ONE: i32 = 1 << 16;

/// A way a font can vary, in 16.16.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Axis {
    pub tag: u32,
    pub min: i32,
    pub default: i32,
    pub max: i32,
}

/// Where a region is along an axis: nothing at zero and beyond its ends, all of it at the peak.
/// With a peak at zero it is everywhere else.
struct Tent {
    axis: usize,
    start: i32,
    peak: i32,
    end: i32,
}

impl Tent {
    /// How much of the way from an end to the peak a position is, `None` for all of it.
    fn part(&self, position: &[i16]) -> Option<(i32, i32)> {
        let at = position.get(self.axis).map_or(0, |at| *at as i32);
        if at == 0 {
            Some((0, 1))
        } else if at == self.peak || self.peak == 0 {
            None
        } else if at <= self.start || at >= self.end {
            Some((0, 1))
        } else if at < self.peak {
            Some((at - self.start, self.peak - self.start))
        } else {
            Some((self.end - at, self.end - self.peak))
        }
    }
}

enum Region {
    Tents(Vec<Tent>),
    /// Reached in full where any of some regions before it is reached.
    Any(Vec<u32>),
}

impl Region {
    /// Without tents, it reaches everywhere.
    fn is_everywhere(&self) -> bool {
        matches!(self, Self::Tents(tents) if tents.is_empty())
    }

    fn reach(&self, position: &[i16], before: &[f32]) -> f32 {
        match self {
            Self::Tents(tents) => {
                let parts = tents.iter().filter_map(|tent| tent.part(position));
                parts.fold(1.0, |all, (part, whole)| all * (part as f32 / whole as f32))
            }
            Self::Any(any) => any.iter().any(|i| before[*i as usize] != 0.0) as i32 as f32,
        }
    }
}

/// One region of the rows of a block.
struct Added {
    region: u32,
    /// Whether it is added to those right before it first, and with them to the rest.
    joins: bool,
    /// Whether it joins only where one that is not late is reached too.
    is_late: bool,
}

/// Rows of differences over the same regions, one region after another. Those reached with others
/// add nothing, so they have no differences.
struct Block {
    regions: Vec<Added>,
    rows: usize,
    differences: Vec<f32>,
}

impl Block {
    fn read(r: &mut Reader, regions: &[Region]) -> Option<Self> {
        let n = r.count();
        let which = r.all(n).into_iter();
        let which: Vec<_> = which
            .map(|v| Added {
                region: v >> 2,
                joins: v & 1 != 0,
                is_late: v & 2 != 0,
            })
            .collect();
        let rows = r.count();
        let mut columns = 0;
        for added in &which {
            columns += matches!(regions.get(added.region as usize)?, Region::Tents(_)) as usize;
        }
        let size = rows.checked_mul(columns)?;
        Some(Self {
            regions: which,
            rows,
            differences: r.fractions(size)?,
        })
    }
}

/// Numbers out of `count` that rows below `rows` add to, one for each of their sides.
fn uses<const N: usize>(r: &mut Reader, count: usize, rows: u32) -> Option<Vec<(u32, [u32; N])>> {
    let n = r.count();
    let which = r.ascending(n);
    let sides = [0; N].map(|_| r.deltas(n));
    let is_sound = which.iter().all(|number| (*number as usize) < count)
        && sides.iter().flatten().all(|row| *row < rows);
    let of = |i: usize| core::array::from_fn(|side| sides[side][i]);
    is_sound.then(|| {
        which
            .into_iter()
            .enumerate()
            .map(|(i, number)| (number, of(i)))
            .collect()
    })
}

/// How the numbers of a lane move.
#[derive(Default)]
struct Moves {
    /// `ROUNDED_ALONE` and so on.
    way: u32,
    /// Number and row.
    uses: Vec<(u32, [u32; 1])>,
}

/// What is above the line and below it, for fonts that do not say where glyphs go in text down.
#[derive(Default)]
pub(super) struct Line {
    /// How far, and the row that adds to it.
    pub sides: [(i32, u32); 2],
    pub gives_heights: bool,
    /// Whether glyphs are put with the middle of their boxes at the middle of the line.
    pub gives_origins: bool,
}

/// How far the outlines of some glyphs reach.
#[derive(Default)]
struct Reaches {
    /// Glyphs that reach as far as the first shapes.
    glyphs: Vec<u32>,
    /// The row that says where each starts, and the rows of the ends of each of its sides.
    shapes: Vec<(u32, [Range<u32>; 4])>,
    /// Those that are boxed by the nearest whole numbers rather than those around them.
    near: Vec<u32>,
    /// Rows. The least of a side is its end; those at the right and the top are negated.
    ends: Vec<u32>,
    /// Glyphs whose boxes are given and move by whole units outward, with a row for each side.
    given: Vec<(u32, [u32; 4])>,
    /// Boxes for pictures, as left, bottom, right and top, and rows as those of `given`.
    frames: Vec<([i32; 4], [u32; 4])>,
    pictures: Vec<Picture>,
}

/// A glyph that is put together from shapes. Its numbers are rows. A shape is the place of one, or
/// of a frame.
struct Picture {
    glyph: u32,
    /// Whether how far it reaches along the line counts too.
    along: bool,
    steps: Vec<Step<u32, Result<u32, u32>>>,
}

/// A part of the space where other operations run.
struct Case {
    /// Axis, least and most.
    within: Vec<(usize, i32, i32)>,
}

/// What a program knows of its design space. Empty for a font that does not vary.
#[derive(Default)]
pub(super) struct Design {
    axes: Vec<Axis>,
    /// How positions along each axis are bent: from and to.
    bends: Vec<Vec<(f32, f32)>>,
    /// One more than the row of what the other axes add to each, or zero.
    leans: Vec<u32>,
    regions: Vec<Region>,
    blocks: Vec<Block>,
    /// Rows after those of the blocks that add up two before them. What single precision comes to
    /// depends on the order.
    joined: Vec<[u32; 2]>,
    lanes: [Moves; LANES],
    line: Line,
    reaches: Reaches,
    /// Number, and for each of its sides one more than a row, or zero where the font names none.
    values: Vec<(u32, [u32; 4])>,
    points: Vec<(u32, [u32; 2])>,
    /// For substitution and positioning, the first case that holds counts.
    cases: [Vec<Case>; 2],
}

/// A value for a glyph's position and advance.
#[derive(Clone, Copy, Default, PartialEq, Debug)]
pub(super) struct Value {
    pub sides: [i32; 4],
    /// Whether it says anything of text across, and of text down.
    pub says: [bool; 2],
}

impl Value {
    pub fn new(sides: [i32; 4]) -> Self {
        Self::moved(sides, [None; 4])
    }
    /// What is added counts even when it is nothing.
    fn moved(sides: [i32; 4], by: [Option<f32>; 4]) -> Self {
        let says = |i: usize| sides[i] != 0 || by[i].is_some();
        let placed = says(0) || says(1);
        let side = |i: usize| sides[i].wrapping_add(by[i].map_or(0, round));
        Self {
            sides: [side(0), side(1), side(2), side(3)],
            says: [placed || says(2), placed || says(3)],
        }
    }
}

/// The numbers of a program that can move.
#[derive(Clone, Default)]
pub(super) struct Numbers {
    /// By `ADVANCES` and so on.
    pub lanes: [Vec<i32>; LANES],
    pub values: Vec<Value>,
    pub points: Vec<[f32; 2]>,
    /// Boxes of glyphs as `[left, top, width, height]`, for fonts whose marks or vertical origins
    /// are placed by them. The first and third are zero for glyphs that are no marks. Heights are
    /// negative.
    pub boxes: Vec<[i32; 4]>,
}

/// Stands for the box of a glyph that has none.
pub(super) const NO_BOX: [i32; 4] = [i32::MIN; 4];

/// The box in whole units around the least of each side, or nearest to them for `is_near`, of a
/// glyph that starts at `start`. Those at the right and the top are negated. Without numbers
/// across, only the height counts.
pub fn spanned(start: f32, ends: [Option<f32>; 4], is_near: bool) -> [i32; 4] {
    let [left, right, bottom, top] = ends;
    let (Some(bottom), Some(top)) = (bottom, top.map(|v| -v)) else {
        return [0; 4];
    };
    let (left, right) = match (left, right) {
        (Some(left), Some(right)) => (left - start, -right - start),
        _ => (0.0, 1.0),
    };
    if left >= right || bottom >= top {
        return [0; 4];
    }
    let sides = match is_near {
        // Here halves go away from zero.
        true => [left, right, top, bottom].map(|side| match side {
            _ if side.abs() > 1e9 => side as f64,
            _ if side < 0.0 => -round(-side) as f64,
            _ => round(side) as f64,
        }),
        false => {
            let above = |value: f32| below(-value as f64).wrapping_neg();
            [
                below(left as f64),
                above(right),
                above(top),
                below(bottom as f64),
            ]
            .map(f64::from)
        }
    };
    let [x, right, y, bottom] = sides;
    let is_known = ends[0].is_some() as i32;
    [
        x as i32 * is_known,
        y as i32,
        (right - x) as i32 * is_known,
        (bottom - y) as i32,
    ]
}

/// The whole number at or below another.
fn below(value: f64) -> i32 {
    let whole = value as i32;
    whole.saturating_sub((whole as f64 > value) as i32)
}

/// To the nearest whole number, halves up.
pub(super) fn round(value: f32) -> i32 {
    below(value as f64 + 0.5)
}

fn wide(v: i32) -> f32 {
    v as f32 / ONE as f32
}

impl Axis {
    /// Between -1 and 1.
    fn normalize(&self, value: f32) -> f32 {
        let default = wide(self.default);
        let (min, max) = (wide(self.min).min(default), wide(self.max).max(default));
        let value = value.max(min).min(max);
        if value == default {
            0.0
        } else if value < default {
            (value - default) / (default - min)
        } else {
            (value - default) / (max - default)
        }
    }
}

/// Follows the straight pieces between the places a font gives.
fn bend(places: &[(f32, f32)], at: f32) -> f32 {
    let shifted = |(from, to): (f32, f32)| at - from + to;
    if let [] | [_] = places {
        return places.first().map_or(at, |only| shifted(*only));
    }
    // Some fonts give the ends twice.
    let mut inner = places;
    if let [(-1.0, -1.0), rest @ ..] = inner {
        if rest[0].0 == -1.0 {
            inner = rest;
        }
    }
    if let [rest @ .., (1.0, 1.0)] = inner {
        if rest.last().is_some_and(|last| last.0 == 1.0) {
            inner = rest;
        }
    }
    let is_here = |place: &(f32, f32)| place.0 == at;
    if let Some(first) = inner.iter().position(is_here) {
        let here = &inner[first..];
        let here = &here[..here.iter().take_while(|p| is_here(p)).count()];
        let (a, b) = (here[0].1, here[here.len() - 1].1);
        return match here.len() {
            1 => a,
            3 => here[1].1,
            _ if at < 0.0 => b,
            _ if at > 0.0 => a,
            _ if a.abs() < b.abs() => a,
            _ => b,
        };
    }
    let next = inner.iter().position(|place| at < place.0);
    match next {
        Some(0) => shifted(inner[0]),
        None => inner.last().map_or(at, |last| shifted(*last)),
        Some(next) => {
            let (a, b) = (inner[next - 1], inner[next]);
            a.1 + (b.1 - a.1) * (at - a.0) / (b.0 - a.0)
        }
    }
}

fn to_short(place: i32) -> i16 {
    (place.wrapping_add(2) >> 2) as i16
}

impl Design {
    pub fn is_fixed(&self) -> bool {
        self.axes.is_empty()
    }

    pub fn read(r: &mut Reader, line: Line, numbers: &Numbers) -> Option<Self> {
        let mut design = Self {
            line,
            ..Self::default()
        };
        let count = r.count();
        if count == 0 {
            return Some(design);
        }
        design.space(r, count)?;
        design.blocks = (0..r.count())
            .map(|_| Block::read(r, &design.regions))
            .collect::<Option<_>>()?;
        // The first row is nothing.
        let rows = design.blocks.iter().map(|block| block.rows);
        let rows = 1 + rows.sum::<usize>() as u32;
        let n = r.count();
        let parts = r.deltas(n).into_iter().zip(r.deltas(n));
        design.joined = parts.map(|(a, b)| [a, b]).collect();
        let is_before = |(row, parts): (u32, &[u32; 2])| parts.iter().all(|part| *part < row);
        if !(rows..).zip(&design.joined).all(is_before) {
            return None;
        }
        let rows = rows + design.joined.len() as u32;
        for (moves, lane) in design.lanes.iter_mut().zip(&numbers.lanes) {
            *moves = Moves {
                way: r.num(),
                uses: uses(r, lane.len(), rows)?,
            };
        }
        for side in &mut design.line.sides {
            side.1 = r.num();
            if side.1 >= rows {
                return None;
            }
        }
        design.reaches = Reaches::read(r, &numbers.boxes, rows)?;
        design.values = uses(r, numbers.values.len(), rows + 1)?;
        design.points = uses(r, numbers.points.len(), rows)?;
        design.cases = [0; 2].map(|_| (0..r.count()).map(|_| Case::read(r)).collect());
        let is_sound = design.leans.iter().all(|row| *row <= rows);
        (is_sound && !r.short).then_some(design)
    }

    /// The axes and the regions between them.
    fn space(&mut self, r: &mut Reader, count: usize) -> Option<()> {
        self.axes = (0..count)
            .map(|_| Axis {
                tag: r.num(),
                min: r.signed(),
                default: r.signed(),
                max: r.signed(),
            })
            .collect();
        for _ in 0..count {
            let n = r.count();
            let wide = |place: u32| place as i16 as f32 / 16384.0;
            let from = r.deltas(n).into_iter().map(wide);
            self.bends
                .push(from.zip(r.deltas(n).into_iter().map(wide)).collect());
        }
        self.leans = r.all(count);
        let n = r.count();
        let lengths = r.all(n);
        let sum = |of: fn(u32) -> bool| {
            let lengths = lengths.iter().filter(|n| of(**n & 1)).map(|n| n >> 1);
            let mut lengths = lengths;
            lengths.try_fold(0, u32::checked_add)
        };
        let all = sum(|is_any| is_any == 0)? as usize;
        let others = sum(|is_any| is_any != 0)? as usize;
        if all > r.bytes.len() || others > r.bytes.len() {
            return None;
        }
        let axes = r.all(all);
        let [starts, peaks, ends] = [0; 3].map(|_| r.deltas(all));
        let mut tents = (0..all).map(|i| Tent {
            axis: axes[i] as usize,
            start: starts[i] as i16 as i32,
            peak: peaks[i] as i16 as i32,
            end: ends[i] as i16 as i32,
        });
        let mut others = r.deltas(others).into_iter();
        for (i, length) in (0..).zip(&lengths) {
            let n = (length >> 1) as usize;
            let region = match length & 1 {
                0 => Region::Tents(tents.by_ref().take(n).collect()),
                _ => Region::Any(others.by_ref().take(n).collect()),
            };
            if matches!(&region, Region::Any(any) if any.iter().any(|before| *before >= i)) {
                return None;
            }
            self.regions.push(region);
        }
        Some(())
    }

    /// For substitution and positioning, one more than the first case that holds, or zero.
    pub fn cases_at(&self, position: &[i16]) -> [u32; 2] {
        self.cases.each_ref().map(|cases| {
            let first = cases.iter().position(|case| case.holds(position));
            first.map_or(0, |case| case as u32 + 1)
        })
    }

    /// Every row summed over the regions that reach a position, in the order the font lists them.
    fn sums(&self, position: &[i16]) -> Vec<f32> {
        let mut reach = Vec::with_capacity(self.regions.len());
        for region in &self.regions {
            reach.push(region.reach(position, &reach));
        }
        let rows = self.blocks.iter().map(|block| block.rows);
        let mut all = vec![0.0; 1 + rows.sum::<usize>()];
        let mut left = &mut all[1..];
        let mut parts = Vec::new();
        for block in &self.blocks {
            let (sums, rest) = core::mem::take(&mut left).split_at_mut(block.rows);
            left = rest;
            let mut differences = block.differences.chunks_exact(block.rows.max(1));
            parts.clear();
            parts.resize(block.rows, 0.0);
            let mut can_join = false;
            for added in &block.regions {
                let region = added.region as usize;
                let reach = reach[region];
                if let Region::Any(_) = self.regions[region] {
                    can_join |= reach != 0.0;
                    continue;
                }
                let differences = differences.next().unwrap_or_default();
                if reach == 0.0 {
                    continue;
                }
                // Nothing joins what a number starts from.
                let is_base = !added.joins && self.regions[region].is_everywhere();
                can_join |= !added.is_late && !is_base;
                let joins = added.joins && can_join;
                let sums = sums.iter_mut().zip(&mut parts).zip(differences);
                for ((sum, part), difference) in sums {
                    if !joins {
                        *sum += core::mem::take(part);
                    }
                    *part += reach * difference;
                    if is_base {
                        *sum += core::mem::take(part);
                    }
                }
            }
            for (sum, part) in sums.iter_mut().zip(&parts) {
                *sum += part;
            }
        }
        for [a, b] in &self.joined {
            all.push(all[*a as usize] + all[*b as usize]);
        }
        all
    }
}

/// By how much the sides of a given box move, from the rows of `Reaches::given`.
fn outward(rows: &[u32; 4], sums: &[f32]) -> [i32; 4] {
    rows.map(|row| below(sums[row as usize] as f64))
}

impl Picture {
    fn read(r: &mut Reader, reaches: &Reaches, boxes: usize, rows: u32) -> Option<Self> {
        let glyph = r.num();
        let count = r.count();
        let steps: Option<Vec<_>> = (0..count).map(|_| Self::step(r, reaches, rows)).collect();
        let picture = Self {
            glyph: glyph >> 1,
            along: glyph & 1 != 0,
            steps: steps?,
        };
        ((picture.glyph as usize) < boxes).then_some(picture)
    }

    fn step(r: &mut Reader, reaches: &Reaches, rows: u32) -> Option<Step<u32, Result<u32, u32>>> {
        fn all<const N: usize>(r: &mut Reader) -> [u32; N] {
            [0; N].map(|_| r.num())
        }
        let step = match r.num() {
            STEP_SHIFT => Step::Shift(all(r)),
            STEP_SCALE => Step::Scale(all(r)),
            STEP_SCALE_AROUND => Step::ScaleAround(all(r)),
            STEP_TURN => Step::Turn(all(r)),
            STEP_TURN_AROUND => Step::TurnAround(all(r)),
            STEP_LEAN => Step::Lean(all(r)),
            STEP_LEAN_AROUND => Step::LeanAround(all(r)),
            STEP_MATRIX => Step::Matrix(all(r)),
            STEP_BACK => Step::Back,
            STEP_OPEN => {
                let shape = r.num();
                let (first, end) = match shape & 1 {
                    // Those of glyphs come first.
                    0 => (reaches.glyphs.len(), reaches.shapes.len()),
                    _ => (0, reaches.frames.len()),
                };
                let at = first as u32 + (shape >> 1);
                if at as usize >= end {
                    return None;
                }
                Step::Open(if shape & 1 == 0 { Ok(at) } else { Err(at) })
            }
            STEP_CLOSE => Step::Close,
            STEP_FILL => Step::Fill,
            STEP_GROUP => Step::Group,
            STEP_JOIN => Step::Join(r.num()),
            _ => return None,
        };
        let mut is_sound = true;
        step.with(|row| is_sound &= row < rows, |_| ());
        is_sound.then_some(step)
    }
}

impl Reaches {
    fn read(r: &mut Reader, boxes: &[[i32; 4]], rows: u32) -> Option<Self> {
        let n = r.count();
        let glyphs = r.ascending(n);
        let n = n + r.count();
        let starts = r.deltas(n);
        let counts = [0; 4].map(|_| r.all(n));
        let all = r.count();
        let mut end = 0u32;
        let mut shapes = Vec::with_capacity(starts.len());
        for (i, start) in starts.iter().enumerate() {
            let mut sides = [0; 4].map(|_| 0..0);
            for (side, counts) in sides.iter_mut().zip(&counts) {
                let first = end;
                end = end.checked_add(*counts.get(i)?)?;
                *side = first..end;
            }
            shapes.push((*start, sides));
        }
        let ends = r.deltas(all);
        let near = r.count();
        let near = r.ascending(near);
        let given = uses(r, boxes.len(), rows)?;
        let n = r.count();
        let sides = [0; 4].map(|_| (r.deltas(n), r.deltas(n)));
        let is_sound = end as usize == all
            && ends.len() == all
            && shapes.len() >= glyphs.len()
            && glyphs.iter().all(|glyph| (*glyph as usize) < boxes.len())
            && ends.iter().chain(&starts).all(|row| *row < rows)
            && sides
                .iter()
                .all(|(_, side)| side.len() == n && side.iter().all(|row| *row < rows));
        if !is_sound {
            return None;
        }
        let frame = |i: usize| {
            let base = sides.each_ref().map(|side| side.0[i] as i32);
            (base, sides.each_ref().map(|side| side.1[i]))
        };
        let mut reaches = Self {
            glyphs,
            shapes,
            near,
            ends,
            given,
            frames: (0..n).map(frame).collect(),
            pictures: Vec::new(),
        };
        let pictures = (0..r.count()).map(|_| Picture::read(r, &reaches, boxes.len(), rows));
        let pictures: Option<Vec<_>> = pictures.collect();
        reaches.pictures = pictures?;
        Some(reaches)
    }

    /// Where a shape starts and the least of each of its sides.
    fn shape(&self, shape: usize, sums: &[f32]) -> (f32, [Option<f32>; 4]) {
        let (start, sides) = &self.shapes[shape];
        let least = sides.each_ref().map(|side| {
            let side = &self.ends[side.start as usize..side.end as usize];
            let at = side.iter().map(|row| sums[*row as usize]);
            at.reduce(f32::min)
        });
        (sums[*start as usize], least)
    }

    fn apply(&self, sums: &[f32], base: &[[i32; 4]], boxes: &mut [[i32; 4]]) {
        for (i, glyph) in self.glyphs.iter().enumerate() {
            let (start, least) = self.shape(i, sums);
            let is_near = self.near.binary_search(glyph).is_ok();
            boxes[*glyph as usize] = spanned(start, least, is_near);
        }
        for (glyph, rows) in &self.given {
            let by = outward(rows, sums);
            let [left, top, width, height] = base[*glyph as usize];
            boxes[*glyph as usize] = [
                left.wrapping_add(by[0]),
                top.wrapping_sub(by[3]),
                width.wrapping_sub(by[1]).wrapping_sub(by[0]),
                height.wrapping_add(by[2]).wrapping_add(by[3]),
            ];
        }
        let shape = |shape| match shape {
            Ok(shape) => {
                let (start, [left, right, bottom, top]) = self.shape(shape as usize, sums);
                Some([left? - start, bottom?, -right? - start, -top?])
            }
            Err(frame) => {
                let ([left, bottom, right, top], rows) = &self.frames[frame as usize];
                let by = outward(rows, sums);
                Some([
                    left.wrapping_add(by[0]) as f32,
                    bottom.wrapping_add(by[2]) as f32,
                    right.wrapping_sub(by[1]) as f32,
                    top.wrapping_sub(by[3]) as f32,
                ])
            }
        };
        for picture in &self.pictures {
            let steps = picture.steps.iter();
            let steps = steps.map(|step| step.with(|row| sums[row as usize], shape));
            boxes[picture.glyph as usize] = match area::reach(steps) {
                Some([left, bottom, right, top]) => {
                    let sides = [Some(left), Some(-right), Some(bottom), Some(-top)];
                    let [left, y, width, height] = spanned(0.0, sides, true);
                    let along = picture.along as i32;
                    [left * along, y, width * along, height]
                }
                None => [0; 4],
            };
        }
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
        let design = &self.design;
        let place = |(axis, places): (&Axis, &Vec<_>)| {
            let setting = settings.iter().rev().find(|s| s.0 == axis.tag);
            let place = round(setting.map_or(0.0, |s| axis.normalize(s.1)) * ONE as f32);
            round(bend(places, wide(place)) * ONE as f32)
        };
        let places = design.axes.iter().zip(&design.bends).map(place);
        let mut places: Vec<i32> = places.collect();
        if design.leans.iter().any(|row| *row != 0) {
            let rough = |place: &i32| round(*place as f32 / 4.0) as i16;
            let sums = design.sums(&places.iter().map(rough).collect::<Vec<_>>());
            for (row, place) in design.leans.iter().zip(&mut places) {
                if let Some(row) = row.checked_sub(1) {
                    let by = round(sums[row as usize] * 4.0);
                    *place = place.wrapping_add(by).clamp(-ONE, ONE);
                }
            }
        }
        places.into_iter().map(to_short).collect()
    }

    /// Whether the font has the numbers of its tables where it is now.
    #[cfg(feature = "compiler")]
    pub(crate) fn is_at_rest(&self) -> bool {
        let base = &self.shared.numbers;
        self.position.is_empty()
            && self.cases == self.shared.design.cases_at(&[])
            && self.values == base.values
            && self.points == base.points
            && [
                &self.advances,
                &self.heights,
                &self.origins,
                &self.facts,
                &self.carets,
            ]
            .into_iter()
            .eq(&base.lanes)
    }

    /// Where the font is, 2.14 along each axis; empty where nothing varies, which is where most
    /// fonts have their default. Whatever else
    /// varies with the font, such as its outlines, is to be read at the same place.
    pub fn coordinates(&self) -> &[i16] {
        &self.position
    }

    /// Moves the font to another position, 2.14 along each axis, by rewriting the numbers that
    /// depend on it. Plans are kept, except where other features apply: see `Plan::serves`.
    pub fn set_position(&mut self, position: &[i16]) {
        if self.design.is_fixed() {
            return;
        }
        let shared = self.shared.clone();
        let (design, base) = (&shared.design, &shared.numbers);
        let axes = design.axes.len();
        let position = &position[..position.len().min(axes)];
        let is_origin = position.iter().all(|at| *at == 0);
        self.position.clear();
        self.cases = design.cases_at(position);
        if !is_origin {
            self.position.extend(position);
            self.position.resize(axes, 0);
        }
        let sums = design.sums(&self.position);
        // Where nothing varies glyphs do not either, not even by a region that holds everywhere, but
        // the font's own numbers do.
        let sums = Sums {
            all: &sums,
            is_origin,
        };
        let everywhere = Sums {
            is_origin: false,
            ..sums
        };
        let lanes = [
            &mut self.advances,
            &mut self.heights,
            &mut self.origins,
            &mut self.facts,
            &mut self.carets,
        ];
        for ((lane, moves), base) in lanes.into_iter().zip(&design.lanes).zip(&base.lanes) {
            moves.apply(&sums, base, lane);
        }
        design.lanes[FACTS].apply(&everywhere, &base.lanes[FACTS], &mut self.facts);
        // Nothing advances backwards, and fonts that would have it so stand still.
        for lane in [&mut self.advances, &mut self.heights] {
            lane.iter_mut()
                .for_each(|number| *number = (*number).max(0));
        }
        for (value, rows) in &design.values {
            let value = *value as usize;
            let by = rows.map(|row| sums.named(row));
            self.values[value] = Value::moved(base.values[value].sides, by);
        }
        for (point, rows) in &design.points {
            let point = *point as usize;
            let [x, y] = base.points[point];
            let by = rows.map(|row| sums.of(row));
            self.points[point] = [x + by[0], y + by[1]];
        }
        // Boxes are given for this place, and are not always what the outlines come to.
        if is_origin {
            self.boxes.copy_from_slice(&base.boxes);
        } else {
            design.reaches.apply(sums.all, &base.boxes, &mut self.boxes);
        }
        self.center(design, &everywhere);
    }

    /// Puts glyphs of a font without vertical metrics on the line.
    fn center(&mut self, design: &Design, sums: &Sums) {
        let line = &design.line;
        let [above, below] = line.sides.map(|(side, row)| {
            let side = round(side as f32 + sums.of(row));
            side.wrapping_abs()
        });
        let line_height = above.wrapping_add(below);
        if line.gives_heights {
            self.heights.fill(line_height);
        }
        if line.gives_origins {
            let boxes = self.boxes.iter().copied().chain(repeat(NO_BOX));
            for (origin, shape) in self.origins.iter_mut().zip(boxes) {
                *origin = centered([above, below], shape);
            }
        }
    }
}

/// What rows come to at a position.
struct Sums<'a> {
    all: &'a [f32],
    is_origin: bool,
}

impl Sums<'_> {
    fn of(&self, row: u32) -> f32 {
        if self.is_origin {
            0.0
        } else {
            self.all[row as usize]
        }
    }

    /// Of one more than a row, or zero for none.
    fn named(&self, row: u32) -> Option<f32> {
        let row = row.checked_sub(1).filter(|_| !self.is_origin)?;
        Some(self.all[row as usize])
    }
}

impl Moves {
    /// Writes a lane anew.
    fn apply(&self, sums: &Sums, base: &[i32], lane: &mut [i32]) {
        for (number, [row]) in &self.uses {
            let number = *number as usize;
            let (from, by) = (base[number], sums.of(*row));
            lane[number] = match self.way {
                _ if sums.is_origin => from,
                ANEW => round(by),
                ROUNDED_TOGETHER => round(from as f32 + by),
                _ => from.wrapping_add(round(by)),
            };
        }
    }
}

impl Case {
    fn read(r: &mut Reader) -> Self {
        let within = (0..r.count()).map(|_| (r.num() as usize, r.signed(), r.signed()));
        Self {
            within: within.collect(),
        }
    }

    fn holds(&self, position: &[i16]) -> bool {
        self.within.iter().all(|(axis, least, most)| {
            let at = position.get(*axis).map_or(0, |at| *at as i32);
            (*least..=*most).contains(&at)
        })
    }
}
