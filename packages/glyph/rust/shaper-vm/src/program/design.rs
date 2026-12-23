//! Numbers that depend on where a font is in its design space, and the space itself.
//!
//! `Program::set_position` finds how far each region of the space reaches once, sums every row of
//! differences over the regions once, and then writes the numbers that name a row in place. The
//! machine reads numbers and never knows of any of this.

use super::load::{Program, Reader};
use super::wire::*;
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

/// Where a region is along an axis: nothing at zero and beyond its ends, all of it at the peak.
struct Tent {
    axis: usize,
    start: i32,
    peak: i32,
    end: i32,
}

/// Rows of differences over the same regions, one region after another.
struct Block {
    regions: Vec<u32>,
    rows: usize,
    differences: Vec<i32>,
}

impl Block {
    fn read(r: &mut Reader, regions: usize) -> Option<Self> {
        let n = r.count();
        let which = r.all(n);
        let rows = r.count();
        let size = rows.checked_mul(n)?;
        if size > r.bytes.len() || which.iter().any(|region| *region as usize >= regions) {
            return None;
        }
        Some(Self {
            regions: which,
            rows,
            differences: (0..size).map(|_| r.signed()).collect(),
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

/// Adds multiples of sums to some numbers of a lane.
struct Pass {
    times: i32,
    /// Number and row.
    uses: Vec<(u32, [u32; 1])>,
}

/// How the numbers of a lane move.
#[derive(Default)]
struct Moves {
    /// What they start from away from the default position, when that is something else.
    away: Vec<i32>,
    /// Bits dropped at the end.
    shift: u32,
    passes: Vec<Pass>,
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
    bends: Vec<Vec<(i32, i32)>>,
    /// One more than the row of what the other axes add to each, or zero.
    leans: Vec<u32>,
    regions: Vec<Vec<Tent>>,
    /// Rows summed to whole numbers, and to fractions.
    blocks: [Vec<Block>; 2],
    lanes: [Moves; LANES],
    /// Number, and a row or zero for each of its sides.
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
        Self::moved(sides, [0.0; 4])
    }
    /// What is added counts even when it rounds to nothing.
    fn moved(sides: [i32; 4], by: [f32; 4]) -> Self {
        let says = |i: usize| sides[i] != 0 || by[i] != 0.0;
        let placed = says(0) || says(1);
        let side = |i: usize| sides[i].wrapping_add(round(by[i]));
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
}

/// To the nearest whole number, halves away from zero.
pub(super) fn round(value: f32) -> i32 {
    let half = if value < 0.0 { -0.5 } else { 0.5 };
    (value as f64 + half) as i32
}

fn scale(a: i32, b: i32, c: i32) -> i32 {
    let [x, y, z] = [a, b, c].map(|v| v.unsigned_abs() as u64);
    let size = match z {
        0 => i32::MAX,
        _ => ((x * y + z / 2) / z) as i32,
    };
    if (a < 0) ^ (b < 0) ^ (c < 0) {
        size.wrapping_neg()
    } else {
        size
    }
}

impl Axis {
    fn normalize(&self, value: i32) -> i32 {
        let max = self.max.max(self.min);
        let value = value.clamp(self.min, max);
        if value == self.default {
            return 0;
        }
        let end = if value < self.default { self.min } else { max };
        let span = end.saturating_sub(self.default).saturating_abs();
        scale(value.saturating_sub(self.default), ONE, span).clamp(-ONE, ONE)
    }
}

/// Follows the straight pieces between the places a font gives.
fn bend(places: &[(i32, i32)], at: i32) -> i32 {
    let is_here = |place: &(i32, i32)| place.0 == at;
    if let Some(first) = places.iter().position(is_here) {
        let here = &places[first..];
        let here = &here[..here.iter().take_while(|p| is_here(p)).count()];
        let (a, b) = (here[0].1, here[here.len() - 1].1);
        return match here.len() {
            1 => a,
            3 => here[1].1,
            _ if at < 0 => b,
            _ if at > 0 => a,
            _ if a.abs() < b.abs() => a,
            _ => b,
        };
    }
    let next = places.iter().position(|place| at < place.0);
    let shifted = |(from, to): (i32, i32)| at.wrapping_sub(from).wrapping_add(to);
    match next.unwrap_or(places.len()) {
        0 => places.first().map_or(at, |first| shifted(*first)),
        next if next == places.len() => shifted(places[next - 1]),
        next => {
            let (a, b) = (places[next - 1], places[next]);
            a.1.wrapping_add(scale(b.1 - a.1, at - a.0, b.0 - a.0))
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

    pub fn read(r: &mut Reader, numbers: &Numbers) -> Option<Self> {
        let mut design = Self::default();
        let count = r.count();
        if count == 0 {
            return Some(design);
        }
        design.space(r, count)?;
        for blocks in &mut design.blocks {
            *blocks = (0..r.count())
                .map(|_| Block::read(r, design.regions.len()))
                .collect::<Option<_>>()?;
        }
        // The first row is nothing.
        let [wholes, parts] = design.blocks.each_ref().map(|blocks| {
            let rows = blocks.iter().map(|block| block.rows);
            1 + rows.sum::<usize>() as u32
        });
        for (moves, lane) in design.lanes.iter_mut().zip(&numbers.lanes) {
            *moves = Moves::read(r, lane.len(), wholes)?;
        }
        design.values = uses(r, numbers.values.len(), parts)?;
        design.points = uses(r, numbers.points.len(), parts)?;
        design.cases = [0; 2].map(|_| (0..r.count()).map(|_| Case::read(r)).collect());
        let is_sound = design.leans.iter().all(|row| *row <= parts);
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
            let wide = |place: u32| (place as i16 as i32) << 2;
            let from = r.deltas(n).into_iter().map(wide);
            self.bends
                .push(from.zip(r.deltas(n).into_iter().map(wide)).collect());
        }
        self.leans = r.all(count);
        let n = r.count();
        let lengths = r.all(n);
        let add = |sum: u32, n: &u32| sum.checked_add(*n);
        let all = lengths.iter().try_fold(0, add)? as usize;
        if all > r.bytes.len() {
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
        self.regions = lengths
            .iter()
            .map(|n| tents.by_ref().take(*n as usize).collect())
            .collect();
        Some(())
    }

    /// For substitution and positioning, one more than the first case that holds, or zero.
    pub fn cases_at(&self, position: &[i16]) -> [u32; 2] {
        self.cases.each_ref().map(|cases| {
            let first = cases.iter().position(|case| case.holds(position));
            first.map_or(0, |case| case as u32 + 1)
        })
    }

    /// How far each region reaches at a position.
    fn reach(&self, position: &[i16], to: &mut Vec<(i32, f32)>) {
        to.clear();
        to.extend(self.regions.iter().map(|tents| {
            let mut reach = (ONE, 1.0f32);
            for tent in tents {
                let at = position.get(tent.axis).map_or(0, |at| *at as i32);
                if at == tent.peak {
                    continue;
                }
                if at == 0 || at <= tent.start || at >= tent.end {
                    return (0, 0.0);
                }
                let (part, whole) = if at < tent.peak {
                    (at - tent.start, tent.peak - tent.start)
                } else {
                    (tent.end - at, tent.end - tent.peak)
                };
                let real = |v: i32| v as f32 / 16384.0;
                reach = (
                    scale(reach.0, part << 2, whole << 2),
                    reach.1 * real(part) / real(whole),
                );
            }
            reach
        }));
    }

    fn wholes(&self, reach: &[(i32, f32)], to: &mut Vec<i32>) {
        let add = |sum: i64, by: i32, reach: (i32, f32)| {
            sum.wrapping_add((by as i64).wrapping_mul(reach.0 as i64))
        };
        let finish = |sum: i64| (sum.wrapping_add(ONE as i64 / 2) >> 16) as i32;
        sums(&self.blocks[0], reach, to, add, finish);
    }

    fn parts<T: Default>(&self, reach: &[(i32, f32)], to: &mut Vec<T>, finish: impl Fn(f64) -> T) {
        let add = |sum: f64, by: i32, reach: (i32, f32)| sum + by as f64 * reach.1 as f64;
        sums(&self.blocks[1], reach, to, add, finish);
    }
}

/// Sums every row over the regions that reach the position, in the order the font lists them.
fn sums<S: Copy + Default, T: Default>(
    blocks: &[Block],
    reach: &[(i32, f32)],
    to: &mut Vec<T>,
    add: impl Fn(S, i32, (i32, f32)) -> S,
    finish: impl Fn(S) -> T,
) {
    to.clear();
    to.push(T::default());
    let mut sums = Vec::new();
    for block in blocks {
        sums.clear();
        sums.resize(block.rows, S::default());
        for (i, region) in block.regions.iter().enumerate() {
            let reach = reach[*region as usize];
            if reach != (0, 0.0) {
                let differences = &block.differences[i * block.rows..][..block.rows];
                for (sum, difference) in sums.iter_mut().zip(differences) {
                    *sum = add(*sum, *difference, reach);
                }
            }
        }
        to.extend(sums.iter().map(|sum| finish(*sum)));
    }
}

impl Program {
    /// The ways the font varies, none for one that does not.
    pub fn axes(&self) -> &[Axis] {
        &self.design.axes
    }

    /// The position that settings of axes in 16.16 ask for, in the order of `axes` and as 2.14.
    /// The last setting of an axis counts, and an axis without one stays at its default.
    pub fn normalize(&self, settings: &[(u32, i32)]) -> Vec<i16> {
        let design = &self.design;
        let place = |(axis, places): (&Axis, &Vec<_>)| {
            let setting = settings.iter().rev().find(|s| s.0 == axis.tag);
            bend(places, setting.map_or(0, |s| axis.normalize(s.1)))
        };
        let places = design.axes.iter().zip(&design.bends).map(place);
        let mut places: Vec<i32> = places.collect();
        let short = |places: &[i32]| places.iter().map(|p| to_short(*p)).collect::<Vec<_>>();
        if design.leans.iter().any(|row| *row != 0) {
            let (mut reach, mut sums) = (Vec::new(), Vec::new());
            design.reach(&short(&places), &mut reach);
            design.parts(&reach, &mut sums, |sum| sum);
            for (row, place) in design.leans.iter().zip(&mut places) {
                if let Some(row) = row.checked_sub(1) {
                    let by = sums[row as usize] * 4.0;
                    let by = (by + if by >= 0.0 { 0.5 } else { -0.5 }) as i32;
                    *place = place.wrapping_add(by).clamp(-ONE, ONE);
                }
            }
        }
        short(&places)
    }

    /// Where the font is, 2.14 along each axis; empty at the default position. Whatever else
    /// varies with the font, such as its outlines, is to be read at the same place.
    pub fn coordinates(&self) -> &[i16] {
        &self.position
    }

    /// Moves the font to another position, 2.14 along each axis, by rewriting the numbers that
    /// depend on it. Plans are kept, except where other features apply: see `Plan::serves`.
    pub fn set_position(&mut self, position: &[i16]) {
        let shared = self.shared.clone();
        let (design, base) = (&shared.design, &shared.numbers);
        let axes = design.axes.len();
        let position = &position[..position.len().min(axes)];
        let is_default = position.iter().all(|at| *at == 0);
        self.position.clear();
        self.cases = design.cases_at(position);
        let mut reach = Vec::new();
        if is_default {
            reach.resize(design.regions.len(), (0, 0.0));
        } else {
            self.position.extend(position);
            self.position.resize(axes, 0);
            design.reach(position, &mut reach);
        }
        let (mut whole, mut part) = (Vec::new(), Vec::new());
        design.wholes(&reach, &mut whole);
        design.parts(&reach, &mut part, |sum| sum as f32);
        let lanes = [
            &mut self.advances,
            &mut self.heights,
            &mut self.origins,
            &mut self.facts,
            &mut self.carets,
        ];
        for ((lane, moves), base) in lanes.into_iter().zip(&design.lanes).zip(&base.lanes) {
            moves.apply(&whole, is_default, base, lane);
        }
        for (value, rows) in &design.values {
            let value = *value as usize;
            let by = rows.map(|row| part[row as usize]);
            self.values[value] = Value::moved(base.values[value].sides, by);
        }
        for (point, rows) in &design.points {
            let point = *point as usize;
            let [by_x, by_y] = rows.map(|row| part[row as usize]);
            let [x, y] = base.points[point];
            self.points[point] = [x + by_x, y + by_y];
        }
    }
}

impl Moves {
    fn read(r: &mut Reader, count: usize, rows: u32) -> Option<Self> {
        let away = if r.num() != 0 {
            lane(r.deltas(count))
        } else {
            Vec::new()
        };
        let shift = r.num();
        let passes = r.count();
        let pass = |_| {
            Some(Pass {
                times: r.signed(),
                uses: uses(r, count, rows)?,
            })
        };
        let moves = Self {
            away,
            shift,
            passes: (0..passes).map(pass).collect::<Option<_>>()?,
        };
        (shift < 32).then_some(moves)
    }

    /// Writes a lane anew from the sums of rows.
    fn apply(&self, whole: &[i32], is_default: bool, base: &[i32], lane: &mut [i32]) {
        if self.passes.is_empty() && self.away.is_empty() {
            return;
        }
        let is_away = !is_default && !self.away.is_empty();
        lane.copy_from_slice(if is_away { &self.away } else { base });
        for pass in &self.passes {
            for (number, [row]) in &pass.uses {
                let number = &mut lane[*number as usize];
                *number = number.wrapping_add(pass.times.wrapping_mul(whole[*row as usize]));
            }
        }
        if is_away {
            lane.iter_mut().for_each(|number| *number >>= self.shift);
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

/// A lane of one number for each glyph and its like.
pub(super) fn lane(numbers: Vec<u32>) -> Vec<i32> {
    numbers.into_iter().map(|v| v as i32).collect()
}
