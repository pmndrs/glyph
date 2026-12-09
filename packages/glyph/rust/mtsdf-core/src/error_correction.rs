use alloc::vec::Vec;

use crate::{AtlasRegion, outline::Bounds, outline::Edge};
#[cfg(not(any(feature = "std", test)))]
use core_maths::CoreFloat as _;

const ARTIFACT_T_EPSILON: f64 = 0.01;
const ERROR: u8 = 1;
pub(crate) const PROTECTED: u8 = 2;
const PROTECTION_RADIUS_TOLERANCE: f64 = 1.001;
const MIN_DEVIATION_RATIO: f64 = 10.0 / 9.0;

#[derive(Clone, Copy)]
struct CorrectionGrid {
    width: usize,
    height: usize,
    horizontal_span: f64,
    vertical_span: f64,
    diagonal_span: f64,
}

pub(crate) fn correct_interpolation_artifacts(
    rgba: &mut [u8],
    width: usize,
    height: usize,
    horizontal_distance_delta: f64,
    vertical_distance_delta: f64,
    stencil: &mut Vec<u8>,
    protection: &[u8],
) -> Result<usize, ()> {
    let Some(texel_count) = width.checked_mul(height) else {
        return Err(());
    };
    if rgba.len() != texel_count.checked_mul(4).ok_or(())? {
        return Err(());
    }
    if texel_count > stencil.len() {
        stencil
            .try_reserve_exact(texel_count - stencil.len())
            .map_err(|_| ())?;
    }
    stencil.resize(texel_count, 0);
    stencil.fill(0);

    let horizontal_span = MIN_DEVIATION_RATIO * horizontal_distance_delta;
    let vertical_span = MIN_DEVIATION_RATIO * vertical_distance_delta;
    let grid = CorrectionGrid {
        width,
        height,
        horizontal_span,
        vertical_span,
        diagonal_span: horizontal_span.hypot(vertical_span),
    };
    for y in 0..height {
        for x in 0..width {
            let index = y * width + x;
            if protection.get(index).copied().unwrap_or(0) & PROTECTED == 0
                && has_artifact_with_neighbor(rgba, grid, x, y)
            {
                stencil[index] |= ERROR;
            }
        }
    }

    Ok(apply_median_stencil(rgba, stencil))
}

/// A wrongly signed sample nearer the fill's boundary than this many texels is edge placement. The
/// fill oracle allows half a texel; the margin covers its independent flattening.
pub(crate) const AGREEMENT_TOLERANCE_TEXELS: f32 = 0.35;

/// A sample nearer the fill's boundary than this many texels may change sides when a cell is
/// rewritten: that is the edge moving by less than a sample. Farther in, a sample that was right
/// has to stay right, which is what keeps a stroke a quarter of a texel wide, or a tip, from
/// being rounded away.
pub(crate) const AGREEMENT_PLACEMENT_TEXELS: f32 = 0.125;

/// Samples per texel along each axis at which the filtered median is held to the fill. A cell's
/// samples are the bits of one `u64`.
const AGREEMENT_STEPS: usize = 8;

/// Which samples of one cell are in the fill, which are farther from its boundary than the
/// placement and which farther than the tolerance: scratch of [`agree_with_fill`], one per texel.
#[derive(Clone, Copy, Default, PartialEq)]
pub(crate) struct CellSides {
    fill: u64,
    settled: u64,
    deep: u64,
}

impl CellSides {
    /// No measured cell reads so: a sample beyond the tolerance is beyond the placement.
    const UNMEASURED: Self = Self {
        fill: 0,
        settled: 0,
        deep: u64::MAX,
    };
}

/// Scratch of [`agree_with_fill`], each of at least one entry per texel.
pub(crate) struct AgreementScratch<'a> {
    pub(crate) due: &'a mut [u8],
    pub(crate) sides: &'a mut [CellSides],
}

/// Make the filtered median agree with the fill, using the exact distance as the arbiter.
///
/// Two colour-change corners closer than about two texels leave cells in which the median of the
/// filtered channels is on the wrong side of 0.5: each corner's texels hold a different channel
/// that follows an edge past its corner, and between them two channels are wrong at once. Corner
/// protection keeps the interpolation check away from exactly those texels.
///
/// `true_distance` is the exact normalized distance at a texel-space point. A sample is wrong
/// when the filtered median is on the other side of 0.5 from it, farther than `tolerance`
/// (normalized) from the boundary. Where the true distance in alpha runs straight across a cell
/// only the samples at which the median disagrees with it are measured. Where it bends (a
/// corner, a stroke or a gap inside the cell) it can be wrong itself, so every sample is
/// measured that no texel of the cell settles: the distance changes by at most the distance
/// moved, so a texel farther from the boundary than from a sample fixes that sample's side.
///
/// A wrong cell is rewritten in the channels that are wrong there: first with alpha, one channel
/// of one texel and then all of them; where no such rewrite helps, with a fitted value in one
/// channel of one texel (the texel's median, the value mirrored about the boundary, or a level
/// just to either side of it) or in all of a texel's wrong channels (a level one or two texels
/// to either side). A rewrite can cost a corner or a thin stroke in the cells around it. One is
/// kept when, among the samples of those cells farther than `placement` (normalized) from the
/// boundary, none that was on the right side of the fill is on the wrong side after it. Nearer
/// the boundary a sample may change sides only beside one on its own side of the fill that is
/// still drawn there, so an edge moves by a sample but a stroke or a gap a sample wide is not
/// erased. The rewrite that restores the most samples is taken each round.
///
/// Where no rewrite passes that, the cell still holds samples wrong beyond `tolerance`, and
/// what stands in the way is nearer the boundary than that: the tip of a notch under a texel
/// wide beside a stroke, drawn by the channel that opens a hole in the stroke. Then the rewrite
/// is taken that restores the most samples beyond `tolerance` and turns none that far from the
/// boundary; the tip moves by less than the tolerance and the hole closes. Samples wrong beyond
/// `tolerance` therefore only ever fall in number. `due` and `sides` are scratch of at least one entry
/// per texel. Returns the texel rewrites made.
pub(crate) fn agree_with_fill(
    rgba: &mut [u8],
    width: usize,
    height: usize,
    tolerance: f32,
    placement: f32,
    AgreementScratch { due, sides }: AgreementScratch<'_>,
    true_distance: impl Fn(f32, f32) -> f32,
) -> usize {
    let mut changed_texels = 0;
    sides[..width * height].fill(CellSides::UNMEASURED);
    // One texel of normalized distance.
    let texel = tolerance / AGREEMENT_TOLERANCE_TEXELS;
    // The last round in which each cell has to be looked at: the first, and the one after any
    // rewrite within two cells, which is as far as a rewrite changes what a cell may do.
    due[..width * height].fill(1);
    // Every kept rewrite lowers the count of wrongly signed samples away from the boundary, so
    // this ends; sixteen rounds is far beyond what occurs.
    for round in 1..=16 {
        let mut changed = false;
        for y in 0..height.saturating_sub(1) {
            for x in 0..width.saturating_sub(1) {
                if due[y * width + x] < round {
                    continue;
                }
                let corners = cell_corners(width, x, y);
                // Filtering stays between the four texels, so a cell whose channels are all on
                // one side of 0.5 cannot disagree anywhere.
                let (mut low, mut high) = (u8::MAX, u8::MIN);
                for offset in corners {
                    for lane in 0..4 {
                        low = low.min(rgba[offset + lane]);
                        high = high.max(rgba[offset + lane]);
                    }
                }
                if low >= 128 || high < 128 {
                    continue;
                }
                // The filtered true distance is exact where the boundary is one straight edge:
                // there it rises by a texel's worth per texel and has no twist across the cell.
                // Only where it does not (a corner, a stroke or a gap inside the cell) can it
                // be wrong itself, and only there is every sample checked against the exact
                // distance; elsewhere, only samples where the median disagrees with it.
                let alpha = corners.map(|offset| f32::from(rgba[offset + 3]) / 255.0);
                let across = (alpha[1] - alpha[0] + alpha[3] - alpha[2]) * 0.5;
                let down = (alpha[2] - alpha[0] + alpha[3] - alpha[1]) * 0.5;
                let twist = (alpha[0] + alpha[3] - alpha[1] - alpha[2]).abs();
                let bent =
                    twist > 0.25 * texel || across * across + down * down < 0.64 * texel * texel;
                let mut wrong = [false; 3];
                sample_cell(rgba, width, x, y, &mut |sample, lanes, u, v| {
                    let drawn = filtered_median(lanes) >= 0.5;
                    if !bent {
                        if drawn == (lanes[3] >= 0.5) {
                            return;
                        }
                    } else {
                        // The distance changes by at most the distance moved, so a texel
                        // farther from the boundary than it is from this sample settles the
                        // sample's side without measuring it.
                        let fx = ((sample % AGREEMENT_STEPS) as f32 + 0.5) / AGREEMENT_STEPS as f32;
                        let fy = ((sample / AGREEMENT_STEPS) as f32 + 0.5) / AGREEMENT_STEPS as f32;
                        let settled = (0..4).any(|corner| {
                            let (dx, dy) = (fx - (corner % 2) as f32, fy - (corner / 2) as f32);
                            let depth = (alpha[corner] - 0.5) / texel;
                            (depth > 0.0) == drawn && depth * depth > dx * dx + dy * dy + 0.125
                        });
                        if settled {
                            return;
                        }
                    }
                    let truth = true_distance(u, v);
                    let inside = truth >= 0.5;
                    if (filtered_median(lanes) >= 0.5) == inside || (truth - 0.5).abs() <= tolerance
                    {
                        return;
                    }
                    for lane in 0..3 {
                        wrong[lane] |= (lanes[lane] >= 0.5) != inside;
                    }
                });
                if wrong == [false; 3] {
                    continue;
                }
                let rewrites = |rgba: &[u8], offset: usize, lane: usize| {
                    wrong[lane] && rgba[offset + lane] != rgba[offset + 3]
                };

                // The cells that share a texel with this one; in each, where the fill is and
                // which samples are away from its boundary.
                let around = (y.saturating_sub(1)..(y + 2).min(height - 1)).flat_map(|cell_y| {
                    (x.saturating_sub(1)..(x + 2).min(width - 1))
                        .map(move |cell_x| (cell_x, cell_y))
                });
                let mut fill = [0_u64; 9];
                let mut settled = [0_u64; 9];
                let mut deep = [0_u64; 9];
                let mut wrong_before = [0_u64; 9];
                for (slot, (cell_x, cell_y)) in around.clone().enumerate() {
                    // Where the fill is does not depend on the field, and a cell is around up
                    // to nine wrong cells in each of several rounds, so it is measured once.
                    let known = &mut sides[cell_y * width + cell_x];
                    if *known == CellSides::UNMEASURED {
                        *known = CellSides::default();
                        sample_cell(rgba, width, cell_x, cell_y, &mut |sample, _, u, v| {
                            let truth = true_distance(u, v);
                            known.fill |= u64::from(truth >= 0.5) << sample;
                            known.settled |= u64::from((truth - 0.5).abs() > placement) << sample;
                            known.deep |= u64::from((truth - 0.5).abs() > tolerance) << sample;
                        });
                    }
                    (fill[slot], settled[slot], deep[slot]) =
                        (known.fill, known.settled, known.deep);
                    wrong_before[slot] = median_inside(rgba, width, cell_x, cell_y) ^ fill[slot];
                }
                // Each texel and channel on its own, then all of them at once: the smallest
                // rewrite that restores the most is the one least likely to round a neighbour.
                let kept = corners.map(|offset| [0, 1, 2].map(|lane| rgba[offset + lane]));
                let all = (0..12)
                    .filter(|slot| rewrites(rgba, corners[slot / 3], slot % 3))
                    .fold(0_u16, |mask, slot| mask | 1 << slot);
                // A candidate writes `value` to the slots of `mask`; value 0 stands for the texel's
                // own alpha. Alpha first, since it is the true distance; then, for each wrong
                // channel of each texel, the texel's median, the value mirrored about the
                // boundary, and a level just to either side of it.
                let apply = |rgba: &mut [u8], (mask, value): (u16, u8)| {
                    for slot in (0..12).filter(|slot| mask >> slot & 1 == 1) {
                        let offset = corners[slot / 3];
                        rgba[offset + slot % 3] = if value == 0 { rgba[offset + 3] } else { value };
                    }
                };
                let singles = (0..12).filter(|slot| wrong[slot % 3]).flat_map(|slot| {
                    let [red, green, blue] = kept[slot / 3];
                    let median = red.min(green).max(red.max(green).min(blue));
                    let own = kept[slot / 3][slot % 3];
                    [median.max(1), (255 - own).max(1), 96, 160].map(|value| (1_u16 << slot, value))
                });
                // A feature about a texel across that lies between the texel centres is in no
                // channel, alpha included; only a texel's wrong channels raised or lowered
                // together draw it.
                let lanes = (0..3).fold(0_u16, |mask, lane| mask | u16::from(wrong[lane]) << lane);
                let wholes = (0..4).flat_map(|texel| {
                    [160, 96, 192, 64].map(move |value| (lanes << (texel * 3), value))
                });
                let (mut best, mut most) = ((0_u16, 0_u8), 0_u32);
                // The rewrite to fall back on: the one that restores the most samples deeper
                // than the tolerance and turns none that deep, at the least cost nearer the
                // boundary.
                let (mut trade, mut gain, mut price) = ((0_u16, 0_u8), 0_u32, 0_u32);
                // Alpha is the true distance, so it is tried first and a fitted value only where
                // no alpha rewrite helps.
                let alphas = (0..12).map(|slot| (all & 1 << slot, 0)).chain([(all, 0)]);
                for candidate in alphas.chain(singles).chain(wholes) {
                    if candidate.0 == 0 || candidate.1 != 0 && most > 0 && best.1 == 0 {
                        continue;
                    }
                    // A fitted value is in one texel and changes only the cells around it.
                    let texel_at = (candidate.1 != 0).then(|| {
                        let slot = candidate.0.trailing_zeros() as usize / 3;
                        (x + slot % 2, y + slot / 2)
                    });
                    apply(rgba, candidate);
                    let (mut spoiled, mut restored) = (false, 0);
                    let (mut sunk, mut gained, mut cost) = (false, 0, 0);
                    for (slot, (cell_x, cell_y)) in around.clone().enumerate() {
                        if texel_at.is_some_and(|(texel_x, texel_y)| {
                            !(cell_x == texel_x || cell_x + 1 == texel_x)
                                || !(cell_y == texel_y || cell_y + 1 == texel_y)
                        }) {
                            continue;
                        }
                        let wrong_after = median_inside(rgba, width, cell_x, cell_y) ^ fill[slot];
                        let turned = wrong_after & !wrong_before[slot];
                        // Next to the boundary a sample may change sides only beside one on its
                        // own side of the fill that is still drawn there: the edge moved by a
                        // sample, and what it bounds is still drawn.
                        let kept_inside = beside(fill[slot] & !wrong_after);
                        let kept_outside = beside(!fill[slot] & !wrong_after);
                        spoiled |= turned & settled[slot] != 0
                            || turned & fill[slot] & !kept_inside != 0
                            || turned & !fill[slot] & !kept_outside != 0;
                        restored +=
                            (wrong_before[slot] & !wrong_after & settled[slot]).count_ones();
                        sunk |= turned & deep[slot] != 0;
                        gained += (wrong_before[slot] & !wrong_after & deep[slot]).count_ones();
                        cost += turned.count_ones();
                    }
                    for (offset, lanes) in corners.into_iter().zip(kept) {
                        rgba[offset..offset + 3].copy_from_slice(&lanes);
                    }
                    if !spoiled && restored > most {
                        (best, most) = (candidate, restored);
                    }
                    if !sunk && (gained > gain || gained == gain && gained > 0 && cost < price) {
                        (trade, gain, price) = (candidate, gained, cost);
                    }
                }
                // Two corners inside two texels can leave no rewrite that costs nothing: the
                // channel that draws the tip of a notch on one side of a texel is the one that
                // opens a hole in the stroke on its other side. The hole is the defect; the tip
                // is under the tolerance and moves.
                if most == 0 && gain > 0 {
                    (best, most) = (trade, gain);
                }
                if most > 0 {
                    apply(rgba, best);
                    changed_texels += (0..4)
                        .filter(|texel| best.0 >> (texel * 3) & 0b111 != 0)
                        .count();
                    changed = true;
                    for near_y in y.saturating_sub(2)..(y + 3).min(height) {
                        due[near_y * width + x.saturating_sub(2)
                            ..near_y * width + (x + 3).min(width)]
                            .fill(round + 1);
                    }
                }
            }
        }
        if !changed {
            break;
        }
    }
    changed_texels
}

/// Byte offsets of the four texels around cell `(x, y)`: top left, top right, bottom left,
/// bottom right.
fn cell_corners(width: usize, x: usize, y: usize) -> [usize; 4] {
    [
        (y * width + x) * 4,
        (y * width + x + 1) * 4,
        ((y + 1) * width + x) * 4,
        ((y + 1) * width + x + 1) * 4,
    ]
}

/// Visit each sample of cell `(x, y)` with its index, the four filtered channels and its
/// texel-space position. One copy serves every caller: the pass runs on few cells, and three
/// specialized loops cost more bytes than the calls cost time.
#[inline(never)]
fn sample_cell(
    rgba: &[u8],
    width: usize,
    x: usize,
    y: usize,
    visit: &mut dyn FnMut(usize, [f32; 4], f32, f32),
) {
    let texels = cell_corners(width, x, y)
        .map(|offset| [0, 1, 2, 3].map(|lane| f32::from(rgba[offset + lane]) / 255.0));
    for row in 0..AGREEMENT_STEPS {
        let fy = (row as f32 + 0.5) / AGREEMENT_STEPS as f32;
        let left: [f32; 4] =
            core::array::from_fn(|lane| blend(texels[0][lane], texels[2][lane], fy));
        let right: [f32; 4] =
            core::array::from_fn(|lane| blend(texels[1][lane], texels[3][lane], fy));
        for column in 0..AGREEMENT_STEPS {
            let fx = (column as f32 + 0.5) / AGREEMENT_STEPS as f32;
            let lanes = core::array::from_fn(|lane| blend(left[lane], right[lane], fx));
            visit(
                row * AGREEMENT_STEPS + column,
                lanes,
                x as f32 + 0.5 + fx,
                y as f32 + 0.5 + fy,
            );
        }
    }
}

/// The median of the colour channels, and the true distance in alpha, filtered bilinearly at
/// texel-space `(u, v)` as the shader reads them. The field is at least two texels each way.
pub(crate) fn filtered_at(rgba: &[u8], width: usize, height: usize, u: f32, v: f32) -> (f32, f32) {
    let x = (u - 0.5).clamp(0.0, (width - 1) as f32);
    let y = (v - 0.5).clamp(0.0, (height - 1) as f32);
    let (column, row) = ((x as usize).min(width - 2), (y as usize).min(height - 2));
    let texels = cell_corners(width, column, row)
        .map(|offset| [0, 1, 2, 3].map(|lane| f32::from(rgba[offset + lane]) / 255.0));
    let (fx, fy) = (x - column as f32, y - row as f32);
    let lanes: [f32; 4] = core::array::from_fn(|lane| {
        blend(
            blend(texels[0][lane], texels[2][lane], fy),
            blend(texels[1][lane], texels[3][lane], fy),
            fx,
        )
    });
    (filtered_median(lanes), lanes[3])
}

/// The samples of cell `(x, y)` at which the filtered median is inside, one bit each.
fn median_inside(rgba: &[u8], width: usize, x: usize, y: usize) -> u64 {
    let mut inside = 0;
    sample_cell(rgba, width, x, y, &mut |sample, lanes, _, _| {
        inside |= u64::from(filtered_median(lanes) >= 0.5) << sample;
    });
    inside
}

/// The samples of a cell that are in `samples` or share a side with one that is.
fn beside(samples: u64) -> u64 {
    const FIRST_COLUMN: u64 = 0x0101_0101_0101_0101;
    samples
        | (samples << 1 & !FIRST_COLUMN)
        | (samples >> 1 & !(FIRST_COLUMN << 7))
        | samples << 8
        | samples >> 8
}

fn filtered_median(lanes: [f32; 4]) -> f32 {
    lanes[0]
        .min(lanes[1])
        .max(lanes[0].max(lanes[1]).min(lanes[2]))
}

fn blend(from: f32, to: f32, ratio: f32) -> f32 {
    from + (to - from) * ratio
}

fn apply_median_stencil(rgba: &mut [u8], stencil: &[u8]) -> usize {
    let mut corrected = 0;
    for (index, mask) in stencil.iter().copied().enumerate() {
        if mask & ERROR == 0 {
            continue;
        }
        // The output length was authenticated above, so every texel has one complete RGBA tuple.
        let offset = index * 4;
        let median = median_u8(rgba[offset], rgba[offset + 1], rgba[offset + 2]);
        rgba[offset] = median;
        rgba[offset + 1] = median;
        rgba[offset + 2] = median;
        corrected += 1;
    }
    corrected
}

fn pixel4(rgba: &[u8], index: usize) -> [f64; 4] {
    let offset = index * 4;
    [
        f64::from(rgba[offset]) / 255.0,
        f64::from(rgba[offset + 1]) / 255.0,
        f64::from(rgba[offset + 2]) / 255.0,
        f64::from(rgba[offset + 3]) / 255.0,
    ]
}

fn has_artifact_with_neighbor(rgba: &[u8], grid: CorrectionGrid, x: usize, y: usize) -> bool {
    let center = pixel(rgba, grid.width, x, y);
    let center_median = median3(center);
    let left = (x > 0).then(|| pixel(rgba, grid.width, x - 1, y));
    let bottom = (y > 0).then(|| pixel(rgba, grid.width, x, y - 1));
    let right = (x + 1 < grid.width).then(|| pixel(rgba, grid.width, x + 1, y));
    let top = (y + 1 < grid.height).then(|| pixel(rgba, grid.width, x, y + 1));

    left.is_some_and(|neighbor| {
        has_linear_artifact(center_median, center, neighbor, grid.horizontal_span)
    }) || bottom.is_some_and(|neighbor| {
        has_linear_artifact(center_median, center, neighbor, grid.vertical_span)
    }) || right.is_some_and(|neighbor| {
        has_linear_artifact(center_median, center, neighbor, grid.horizontal_span)
    }) || top.is_some_and(|neighbor| {
        has_linear_artifact(center_median, center, neighbor, grid.vertical_span)
    }) || (x > 0
        && y > 0
        && has_diagonal_artifact(
            center_median,
            center,
            left.unwrap_or(center),
            bottom.unwrap_or(center),
            pixel(rgba, grid.width, x - 1, y - 1),
            grid.diagonal_span,
        ))
        || (x + 1 < grid.width
            && y > 0
            && has_diagonal_artifact(
                center_median,
                center,
                right.unwrap_or(center),
                bottom.unwrap_or(center),
                pixel(rgba, grid.width, x + 1, y - 1),
                grid.diagonal_span,
            ))
        || (x > 0
            && y + 1 < grid.height
            && has_diagonal_artifact(
                center_median,
                center,
                left.unwrap_or(center),
                top.unwrap_or(center),
                pixel(rgba, grid.width, x - 1, y + 1),
                grid.diagonal_span,
            ))
        || (x + 1 < grid.width
            && y + 1 < grid.height
            && has_diagonal_artifact(
                center_median,
                center,
                right.unwrap_or(center),
                top.unwrap_or(center),
                pixel(rgba, grid.width, x + 1, y + 1),
                grid.diagonal_span,
            ))
}

fn has_linear_artifact(first_median: f64, first: [f64; 3], second: [f64; 3], span: f64) -> bool {
    let second_median = median3(second);
    (first_median - 0.5).abs() >= (second_median - 0.5).abs()
        && (has_linear_artifact_inner(
            first_median,
            second_median,
            first,
            second,
            first[1] - first[0],
            second[1] - second[0],
            span,
        ) || has_linear_artifact_inner(
            first_median,
            second_median,
            first,
            second,
            first[2] - first[1],
            second[2] - second[1],
            span,
        ) || has_linear_artifact_inner(
            first_median,
            second_median,
            first,
            second,
            first[0] - first[2],
            second[0] - second[2],
            span,
        ))
}

fn has_linear_artifact_inner(
    first_median: f64,
    second_median: f64,
    first: [f64; 3],
    second: [f64; 3],
    first_delta: f64,
    second_delta: f64,
    span: f64,
) -> bool {
    let denominator = first_delta - second_delta;
    if denominator == 0.0 {
        return false;
    }
    let ratio = first_delta / denominator;
    if !(ARTIFACT_T_EPSILON..1.0 - ARTIFACT_T_EPSILON).contains(&ratio) {
        return false;
    }
    let interpolated = median3(mix3(first, second, ratio));
    is_protected_artifact(
        0.0,
        1.0,
        ratio,
        first_median,
        second_median,
        interpolated,
        span,
    )
}

fn has_diagonal_artifact(
    first_median: f64,
    first: [f64; 3],
    second: [f64; 3],
    third: [f64; 3],
    fourth: [f64; 3],
    span: f64,
) -> bool {
    let fourth_median = median3(fourth);
    if (first_median - 0.5).abs() < (fourth_median - 0.5).abs() {
        return false;
    }
    let abc: [f64; 3] =
        core::array::from_fn(|channel| first[channel] - second[channel] - third[channel]);
    let linear: [f64; 3] = core::array::from_fn(|channel| -first[channel] - abc[channel]);
    let quadratic: [f64; 3] = core::array::from_fn(|channel| fourth[channel] + abc[channel]);
    let extreme: [f64; 3] = core::array::from_fn(|channel| {
        if quadratic[channel] == 0.0 {
            f64::NAN
        } else {
            -0.5 * linear[channel] / quadratic[channel]
        }
    });
    has_diagonal_artifact_inner(
        first_median,
        fourth_median,
        first,
        linear,
        quadratic,
        first[1] - first[0],
        second[1] - second[0] + third[1] - third[0],
        fourth[1] - fourth[0],
        extreme[0],
        extreme[1],
        span,
    ) || has_diagonal_artifact_inner(
        first_median,
        fourth_median,
        first,
        linear,
        quadratic,
        first[2] - first[1],
        second[2] - second[1] + third[2] - third[1],
        fourth[2] - fourth[1],
        extreme[1],
        extreme[2],
        span,
    ) || has_diagonal_artifact_inner(
        first_median,
        fourth_median,
        first,
        linear,
        quadratic,
        first[0] - first[2],
        second[0] - second[2] + third[0] - third[2],
        fourth[0] - fourth[2],
        extreme[2],
        extreme[0],
        span,
    )
}

#[allow(clippy::too_many_arguments)]
fn has_diagonal_artifact_inner(
    first_median: f64,
    fourth_median: f64,
    first: [f64; 3],
    linear: [f64; 3],
    quadratic: [f64; 3],
    first_delta: f64,
    middle_delta: f64,
    fourth_delta: f64,
    first_extreme: f64,
    second_extreme: f64,
    span: f64,
) -> bool {
    let roots = solve_quadratic(
        fourth_delta - middle_delta + first_delta,
        middle_delta - 2.0 * first_delta,
        first_delta,
    );
    roots.into_iter().flatten().any(|ratio| {
        if !(ARTIFACT_T_EPSILON..1.0 - ARTIFACT_T_EPSILON).contains(&ratio) {
            return false;
        }
        let interpolated = interpolated_median(first, linear, quadratic, ratio);
        let mut artifact = is_protected_artifact(
            0.0,
            1.0,
            ratio,
            first_median,
            fourth_median,
            interpolated,
            span,
        );
        for extreme in [first_extreme, second_extreme] {
            if extreme > 0.0 && extreme < 1.0 {
                let (start_t, start_median, end_t, end_median) = if extreme > ratio {
                    (
                        0.0,
                        first_median,
                        extreme,
                        interpolated_median(first, linear, quadratic, extreme),
                    )
                } else {
                    (
                        extreme,
                        interpolated_median(first, linear, quadratic, extreme),
                        1.0,
                        fourth_median,
                    )
                };
                artifact |= is_protected_artifact(
                    start_t,
                    end_t,
                    ratio,
                    start_median,
                    end_median,
                    interpolated,
                    span,
                );
            }
        }
        artifact
    })
}

fn is_protected_artifact(
    first_t: f64,
    second_t: f64,
    sample_t: f64,
    first_median: f64,
    second_median: f64,
    sample_median: f64,
    span: f64,
) -> bool {
    let inverted = (first_median > 0.5 && second_median > 0.5 && sample_median <= 0.5)
        || (first_median < 0.5 && second_median < 0.5 && sample_median >= 0.5);
    if !inverted {
        return false;
    }
    let first_span = (sample_t - first_t) * span;
    let second_span = (second_t - sample_t) * span;
    !(sample_median >= first_median - first_span
        && sample_median <= first_median + first_span
        && sample_median >= second_median - second_span
        && sample_median <= second_median + second_span)
}

fn solve_quadratic(a: f64, b: f64, c: f64) -> [Option<f64>; 2] {
    if a == 0.0 || b.abs() > 1e12 * a.abs() {
        return if b == 0.0 {
            [None, None]
        } else {
            [Some(-c / b), None]
        };
    }
    let discriminant = b * b - 4.0 * a * c;
    if discriminant > 0.0 {
        let root = discriminant.sqrt();
        [Some((-b + root) / (2.0 * a)), Some((-b - root) / (2.0 * a))]
    } else if discriminant == 0.0 {
        [Some(-b / (2.0 * a)), None]
    } else {
        [None, None]
    }
}

fn pixel(rgba: &[u8], width: usize, x: usize, y: usize) -> [f64; 3] {
    // Callers authenticate dimensions and keep x/y inside them before entering this hot path.
    let offset = (y * width + x) * 4;
    [
        f64::from(rgba[offset]) / 255.0,
        f64::from(rgba[offset + 1]) / 255.0,
        f64::from(rgba[offset + 2]) / 255.0,
    ]
}

fn interpolated_median(
    constant: [f64; 3],
    linear: [f64; 3],
    quadratic: [f64; 3],
    ratio: f64,
) -> f64 {
    median3(core::array::from_fn(|channel| {
        ratio * (ratio * quadratic[channel] + linear[channel]) + constant[channel]
    }))
}

fn mix3(first: [f64; 3], second: [f64; 3], ratio: f64) -> [f64; 3] {
    core::array::from_fn(|channel| first[channel] * (1.0 - ratio) + second[channel] * ratio)
}

fn median3(value: [f64; 3]) -> f64 {
    value[0]
        .min(value[1])
        .max(value[0].max(value[1]).min(value[2]))
}

fn median_u8(red: u8, green: u8, blue: u8) -> u8 {
    red.min(green).max(red.max(green).min(blue))
}

/// Mark the four texels enveloping every colour-transition corner as protected.
///
/// Ported from msdfgen's `MSDFErrorCorrection::protectCorners`, which the shipping kernel omitted.
/// Two consecutive edges sharing at most one channel form a corner: that is where the median is
/// deliberately allowed to disagree with the true distance so the reconstruction stays sharp.
/// Correcting such a texel replaces the sharp corner with the rounded true distance.
pub(crate) fn mark_protected_corners(
    edges: &[Edge],
    contours: &[core::ops::Range<usize>],
    bounds: Bounds,
    region: AtlasRegion,
    width: usize,
    height: usize,
    protection: &mut Vec<u8>,
) -> Result<(), ()> {
    let texel_count = width.checked_mul(height).ok_or(())?;
    if texel_count > protection.len() {
        protection
            .try_reserve_exact(texel_count - protection.len())
            .map_err(|_| ())?;
    }
    protection.resize(texel_count, 0);
    protection.fill(0);
    if bounds.width() <= 0.0 || bounds.height() <= 0.0 {
        return Ok(());
    }
    for contour in contours {
        let Some(span) = edges.get(contour.clone()) else {
            continue;
        };
        let Some(&last) = span.last() else {
            continue;
        };
        let mut previous_color = last.color();
        for edge in span {
            let common = previous_color & edge.color();
            previous_color = edge.color();
            // A corner is a colour transition: the two edges share at most one channel.
            if common & common.wrapping_sub(1) != 0 {
                continue;
            }
            let point = edge.start();
            let x_ratio = (point.x - bounds.min_x) / bounds.width();
            let y_ratio = (point.y - bounds.min_y) / bounds.height();
            // Texel centres sit at integer indices; row 0 is the top, matching the output buffer.
            let column = x_ratio * region.inner_width as f32 + region.padding_x as f32 - 0.5;
            let source_row = y_ratio * region.inner_height as f32 + region.padding_y as f32 - 0.5;
            let row = (height as f32) - 1.0 - source_row;
            if !column.is_finite() || !row.is_finite() {
                continue;
            }
            let left = libm_floor(column);
            let top = libm_floor(row);
            for (x, y) in [
                (left, top),
                (left + 1, top),
                (left, top + 1),
                (left + 1, top + 1),
            ] {
                if x < 0 || y < 0 {
                    continue;
                }
                let (x, y) = (x as usize, y as usize);
                if x < width && y < height {
                    protection[y * width + x] |= PROTECTED;
                }
            }
        }
    }
    Ok(())
}

fn libm_floor(value: f32) -> i64 {
    let truncated = value as i64;
    if value < 0.0 && (truncated as f32) != value {
        truncated - 1
    } else {
        truncated
    }
}

/// Protect texels that straddle a real edge from correction.
///
/// Ported from msdfgen's `MSDFErrorCorrection::protectEdges`. Where two neighbouring texels bracket
/// the 0.5 crossing, the channel that carries the edge is allowed to be an outlier: that outlier is
/// the edge's sub-texel position, not an interpolation fault. Only the non-median channels that
/// actually contribute to the crossing are protected, so genuine channel collisions elsewhere stay
/// correctable.
pub(crate) fn mark_protected_edges(
    rgba: &[u8],
    width: usize,
    height: usize,
    horizontal_distance_delta: f64,
    vertical_distance_delta: f64,
    protection: &mut [u8],
) {
    if width < 2 || height < 2 {
        return;
    }
    let horizontal_radius = PROTECTION_RADIUS_TOLERANCE * horizontal_distance_delta;
    let vertical_radius = PROTECTION_RADIUS_TOLERANCE * vertical_distance_delta;
    let diagonal_radius =
        PROTECTION_RADIUS_TOLERANCE * horizontal_distance_delta.hypot(vertical_distance_delta);
    let pair = |first: usize, second: usize, radius: f64, protection: &mut [u8]| {
        let a = pixel4(rgba, first);
        let b = pixel4(rgba, second);
        let first_median = median3([a[0], a[1], a[2]]);
        let second_median = median3([b[0], b[1], b[2]]);
        if (first_median - 0.5).abs() + (second_median - 0.5).abs() >= radius {
            return;
        }
        let mask = edge_between_texels(a, b);
        protect_extreme_channels(&mut protection[first], a, first_median, mask);
        protect_extreme_channels(&mut protection[second], b, second_median, mask);
    };
    for y in 0..height {
        for x in 0..width - 1 {
            let index = y * width + x;
            pair(index, index + 1, horizontal_radius, protection);
        }
    }
    for y in 0..height - 1 {
        for x in 0..width {
            let index = y * width + x;
            pair(index, index + width, vertical_radius, protection);
        }
    }
    for y in 0..height - 1 {
        for x in 0..width - 1 {
            let index = y * width + x;
            pair(index, index + width + 1, diagonal_radius, protection);
            pair(index + 1, index + width, diagonal_radius, protection);
        }
    }
}

/// Bit mask of the channels whose zero crossing between two texels is the median there.
fn edge_between_texels(a: [f64; 4], b: [f64; 4]) -> u8 {
    let mut mask = 0;
    for (channel, flag) in [(0_usize, 1_u8), (1, 2), (2, 4)] {
        let denominator = a[channel] - b[channel];
        if denominator == 0.0 {
            continue;
        }
        let t = (a[channel] - 0.5) / denominator;
        if !(t > 0.0 && t < 1.0) {
            continue;
        }
        let interpolated = [
            a[0] + (b[0] - a[0]) * t,
            a[1] + (b[1] - a[1]) * t,
            a[2] + (b[2] - a[2]) * t,
        ];
        if median3(interpolated) == interpolated[channel] {
            mask |= flag;
        }
    }
    mask
}

/// Protect a texel when one of its non-median channels carries the crossing in `mask`.
fn protect_extreme_channels(stencil: &mut u8, texel: [f64; 4], median: f64, mask: u8) {
    if (mask & 1 != 0 && texel[0] != median)
        || (mask & 2 != 0 && texel[1] != median)
        || (mask & 4 != 0 && texel[2] != median)
    {
        *stencil |= PROTECTED;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch<'a>(due: &'a mut [u8], sides: &'a mut [CellSides]) -> AgreementScratch<'a> {
        AgreementScratch { due, sides }
    }

    use crate::{
        math::Point,
        outline::{BLUE, GREEN, RED},
    };

    /// The unit square mapped one font unit per texel, with four texels of padding.
    fn unit_square_region() -> (Bounds, AtlasRegion, usize, usize) {
        let bounds = Bounds::new(0.0, 0.0, 8.0, 8.0);
        let region = AtlasRegion {
            inner_width: 8,
            inner_height: 8,
            padding_x: 4,
            padding_y: 4,
        };
        (bounds, region, 16, 16)
    }

    #[test]
    fn colour_transition_protects_the_four_enveloping_texels() {
        let (bounds, region, width, height) = unit_square_region();
        // Two edges meeting at (4, 4) with no shared channel: a corner by msdfgen's definition.
        let edges = [
            Edge::Line {
                points: [Point::new(0.0, 4.0), Point::new(4.0, 4.0)],
                color: RED | GREEN,
            },
            Edge::Line {
                points: [Point::new(4.0, 4.0), Point::new(4.0, 0.0)],
                color: BLUE,
            },
        ];
        let mut protection = Vec::new();
        let contour = 0..2;
        mark_protected_corners(
            &edges,
            core::slice::from_ref(&contour),
            bounds,
            region,
            width,
            height,
            &mut protection,
        )
        .expect("protection");
        // The contour wraps, so both junctions are colour transitions: the shared start at
        // (0, 4) and the shared end at (4, 4). One font unit is one texel with four of padding,
        // so those land at texel indices 3.5 and 7.5, each enveloped by a 2x2 block. Row 0 is
        // the top, and y = 4 is the vertical centre, so both blocks straddle rows 7 and 8.
        let marked: Vec<usize> = protection
            .iter()
            .enumerate()
            .filter(|(_, flag)| **flag & PROTECTED != 0)
            .map(|(index, _)| index)
            .collect();
        assert_eq!(
            marked,
            [
                7 * width + 3,
                7 * width + 4,
                7 * width + 7,
                7 * width + 8,
                8 * width + 3,
                8 * width + 4,
                8 * width + 7,
                8 * width + 8,
            ]
        );
    }

    #[test]
    fn two_shared_channels_are_not_a_corner() {
        let (bounds, region, width, height) = unit_square_region();
        // msdfgen treats a transition as a corner when the two edges share at most one channel,
        // so sharing exactly one is still a corner. Two shared channels is a smooth join.
        let edges = [
            Edge::Line {
                points: [Point::new(0.0, 4.0), Point::new(4.0, 4.0)],
                color: RED | GREEN,
            },
            Edge::Line {
                points: [Point::new(4.0, 4.0), Point::new(4.0, 0.0)],
                color: RED | GREEN,
            },
        ];
        let mut protection = Vec::new();
        let contour = 0..2;
        mark_protected_corners(
            &edges,
            core::slice::from_ref(&contour),
            bounds,
            region,
            width,
            height,
            &mut protection,
        )
        .expect("protection");
        assert!(protection.iter().all(|flag| flag & PROTECTED == 0));
    }

    #[test]
    fn a_protected_texel_is_never_rewritten_by_correction() {
        // This pair is the inversion case `corrects_interpolation_inversions_without_changing_alpha`
        // relies on, so the unprotected control is known to be rewritten. Protecting both texels
        // must leave the field untouched: that is what keeps a real corner sharp.
        let source = [255_u8, 230, 0, 17, 0, 230, 255, 23];

        let mut unprotected = source.to_vec();
        let rewritten = correct_interpolation_artifacts(
            &mut unprotected,
            2,
            1,
            0.05,
            0.05,
            &mut Vec::new(),
            &[],
        )
        .expect("correction");

        let mut protected = source.to_vec();
        let untouched = correct_interpolation_artifacts(
            &mut protected,
            2,
            1,
            0.05,
            0.05,
            &mut Vec::new(),
            &[PROTECTED; 2],
        )
        .expect("correction");

        assert_eq!(
            rewritten, 2,
            "the control must actually correct, or this proves nothing"
        );
        assert_ne!(unprotected.as_slice(), source.as_slice());
        assert_eq!(untouched, 0);
        assert_eq!(protected.as_slice(), source.as_slice());
    }

    /// A two-by-two field, inside by its true distance, whose red and green are outside in the
    /// left column: the median is outside across most of the cell.
    fn disagreeing_cell() -> [u8; 16] {
        [
            40, 40, 220, 220, 220, 220, 220, 220, 40, 40, 220, 220, 220, 220, 220, 220,
        ]
    }

    #[test]
    fn channels_on_the_wrong_side_of_the_fill_take_the_true_distance() {
        let mut field = disagreeing_cell();
        assert!(
            agree_with_fill(
                &mut field,
                2,
                2,
                0.1,
                0.05,
                scratch(&mut [0; 4], &mut [CellSides::default(); 4]),
                |_, _| 0.9
            ) > 0
        );
        assert_eq!(median_inside(&field, 2, 0, 0), u64::MAX);
        // Alpha is the remedy and is never written.
        assert!(field.chunks_exact(4).all(|texel| texel[3] == 220));
    }

    #[test]
    fn disagreement_within_the_tolerance_of_the_boundary_is_edge_placement() {
        let mut field = disagreeing_cell();
        let changed = agree_with_fill(
            &mut field,
            2,
            2,
            0.1,
            0.05,
            scratch(&mut [0; 4], &mut [CellSides::default(); 4]),
            |_, _| 0.55,
        );
        assert_eq!(changed, 0);
        assert_eq!(field, disagreeing_cell());
    }

    #[test]
    fn a_true_distance_that_sides_with_the_median_changes_nothing() {
        let mut field = disagreeing_cell();
        let changed = agree_with_fill(
            &mut field,
            2,
            2,
            0.1,
            0.05,
            scratch(&mut [0; 4], &mut [CellSides::default(); 4]),
            |_, _| 0.1,
        );
        assert_eq!(changed, 0);
        assert_eq!(field, disagreeing_cell());
    }

    /// The samples of cell `(x, y)` that `truth` puts inside, one bit each.
    fn fill_of(field: &[u8], width: usize, x: usize, truth: impl Fn(f32, f32) -> f32) -> u64 {
        let mut fill = 0;
        sample_cell(field, width, x, 0, &mut |sample, _, u, v| {
            fill |= u64::from(truth(u, v) >= 0.5) << sample;
        });
        fill
    }

    #[test]
    fn a_stroke_beyond_the_tolerance_is_never_erased() {
        // Drawn inside throughout, outside by alpha. Only all three channels together move
        // the median, and they move it everywhere.
        let field = [[200, 200, 200, 20]; 4].concat();
        // The fill is a stroke two samples wide, well inside.
        let stroke = |u: f32, _: f32| if (u - 1.0).abs() < 0.1 { 0.9 } else { 0.1 };
        let mut corrected = field.clone();
        agree_with_fill(
            &mut corrected,
            2,
            2,
            0.1,
            0.05,
            scratch(&mut [0; 4], &mut [CellSides::default(); 4]),
            stroke,
        );
        let fill = fill_of(&field, 2, 0, stroke);
        assert_eq!(median_inside(&corrected, 2, 0, 0) & fill, fill);
        // Without the stroke the same rewrite erases nothing and is kept.
        assert!(
            agree_with_fill(
                &mut corrected,
                2,
                2,
                0.1,
                0.05,
                scratch(&mut [0; 4], &mut [CellSides::default(); 4]),
                |_, _| 0.1
            ) > 0
        );
        assert_eq!(median_inside(&corrected, 2, 0, 0), 0);
    }

    #[test]
    fn a_stroke_under_the_tolerance_gives_way_to_a_hole_beyond_it() {
        // The same field; the stroke is now nearer the boundary than the tolerance, and the rest
        // of the cell is drawn inside far outside the fill. No rewrite keeps the stroke, and
        // the wrongly drawn cell is the defect.
        let mut field = [[200, 200, 200, 20]; 4].concat();
        let stroke = |u: f32, _: f32| if (u - 1.0).abs() < 0.1 { 0.52 } else { 0.1 };
        assert!(
            agree_with_fill(
                &mut field,
                2,
                2,
                0.1,
                0.05,
                scratch(&mut [0; 4], &mut [CellSides::default(); 4]),
                stroke
            ) > 0
        );
        assert_eq!(median_inside(&field, 2, 0, 0), 0);
    }

    #[test]
    fn a_rewrite_never_puts_samples_beyond_the_tolerance_on_the_wrong_side() {
        // Three texels by two, inside by alpha throughout. Red and green cross 0.5 in the left
        // cell and fall away in the right one; blue is inside, so the median follows them.
        let column = |value: u8| [value, value, 220, 220];
        let row = [column(100), column(150), column(40)].concat();
        let field = [row.clone(), row].concat();
        // The fill is a sliver at the left edge. Alpha would restore it and fill both cells,
        // most of which are outside the fill and were drawn so.
        let sliver = |u: f32, _: f32| if u < 0.7 { 0.9 } else { 0.1 };
        let mut corrected = field.clone();
        agree_with_fill(
            &mut corrected,
            3,
            2,
            0.1,
            0.05,
            scratch(&mut [0; 6], &mut [CellSides::default(); 6]),
            sliver,
        );
        for x in 0..2 {
            let fill = fill_of(&field, 3, x, sliver);
            let before = median_inside(&field, 3, x, 0) ^ fill;
            let after = median_inside(&corrected, 3, x, 0) ^ fill;
            assert_eq!(after & !before, 0, "cell {x}");
        }
        // With the fill everywhere the alpha rewrite spoils nothing and is kept.
        assert!(
            agree_with_fill(
                &mut corrected,
                3,
                2,
                0.1,
                0.05,
                scratch(&mut [0; 6], &mut [CellSides::default(); 6]),
                |_, _| 0.9
            ) > 0
        );
        assert_eq!(median_inside(&corrected, 3, 0, 0), u64::MAX);
    }

    #[test]
    fn corrects_interpolation_inversions_without_changing_alpha() {
        let mut rgba = vec![255, 230, 0, 17, 0, 230, 255, 23];
        let alpha = [rgba[3], rgba[7]];
        let corrected =
            correct_interpolation_artifacts(&mut rgba, 2, 1, 0.05, 0.05, &mut Vec::new(), &[])
                .expect("correction");
        assert_eq!(corrected, 2);
        assert_eq!(&rgba[..3], &[230, 230, 230]);
        assert_eq!(&rgba[4..7], &[230, 230, 230]);
        assert_eq!([rgba[3], rgba[7]], alpha);
    }

    #[test]
    fn leaves_linear_single_channel_fields_unchanged() {
        let mut rgba = vec![0, 0, 0, 0, 255, 255, 255, 255];
        let expected = rgba.clone();
        let corrected =
            correct_interpolation_artifacts(&mut rgba, 2, 1, 0.05, 0.05, &mut Vec::new(), &[])
                .expect("correction");
        assert_eq!(corrected, 0);
        assert_eq!(rgba, expected);
    }

    #[test]
    fn detects_diagonal_inversions_without_linear_neighbors() {
        let first = [1.0, 230.0 / 255.0, 0.0];
        let second = [0.0; 3];
        let third = [0.0; 3];
        let fourth = [0.0, 230.0 / 255.0, 1.0];
        let span = 0.05;

        assert!(!has_linear_artifact(median3(first), first, second, span));
        assert!(!has_linear_artifact(median3(first), first, third, span));
        assert!(has_diagonal_artifact(
            median3(first),
            first,
            second,
            third,
            fourth,
            span,
        ));
    }

    #[test]
    fn correction_respects_the_expected_distance_span() {
        let inversion = vec![255, 230, 0, 17, 0, 230, 255, 23];
        let mut narrow_span = inversion.clone();
        let mut wide_span = inversion;

        let narrow_corrections =
            correct_interpolation_artifacts(&mut narrow_span, 2, 1, 0.7, 0.7, &mut Vec::new(), &[])
                .expect("narrow correction");
        let wide_corrections =
            correct_interpolation_artifacts(&mut wide_span, 2, 1, 0.8, 0.8, &mut Vec::new(), &[])
                .expect("wide correction");

        assert_eq!(narrow_corrections, 2);
        assert_eq!(wide_corrections, 0);
        assert_eq!(wide_span, vec![255, 230, 0, 17, 0, 230, 255, 23]);
    }
}
