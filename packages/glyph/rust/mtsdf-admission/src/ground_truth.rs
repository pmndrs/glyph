//! The correctness authority for a generated MTSDF field: the outline's non-zero winding fill.
//!
//! A field is right when the glyph the shader reconstructs from it is the glyph the outline
//! describes. Agreement with msdfgen cannot establish that, because msdfgen measures distance to
//! every edge it is given and so draws holes along strands that run through the fill. This module
//! checks the two properties directly, against geometry the kernel never sees:
//!
//! 1. **Sign.** Sampled as the shader samples it (each channel filtered bilinearly, then the
//!    median of red, green and blue, or the true distance in alpha, against 0.5), the field is
//!    inside exactly where the winding number is non-zero, everywhere farther than
//!    [`Tolerance::sign`] from the boundary of the fill.
//! 2. **Magnitude.** At every texel centre the true distance in alpha is within
//!    [`Tolerance::distance`] of the exact distance to that boundary.
//!
//! Both are blind to a feature thinner than twice the sign tolerance: every sample of a hairline
//! is within the tolerance of its boundary, so a hairline that the reconstruction drops or breaks
//! into dashes passes them. A third property covers it:
//!
//! 3. **Presence.** Every sample of the fill has a sample the multi-channel reconstruction calls
//!    inside within [`Tolerance::feature`] of it, and every sample outside the fill has one it
//!    calls outside. A displaced edge satisfies this; a missing stretch of stroke, a tip cut
//!    short or a closed gap does not.
//!
//! Presence is bounded by resolution, not by the kernel alone: a distance sampled once a texel
//! cannot hold a stroke much thinner than a texel, whatever generates it. So [`Agreement::holds`]
//! does not require it. The corpus records how much each font loses as a ceiling that may only
//! go down, and the baker warns when a font has such features. The true distance in alpha is not
//! measured for presence: it rounds every corner by construction.
//!
//! The boundary is the boundary of the filled region, not the outline: the stretches of the
//! outline with fill on both sides are excluded. The reference flattens curves adaptively to
//! 1/64 texel and never calls into `mtsdf-core`.

use std::vec::Vec;

/// Subsamples per texel along each axis for the sign check.
const SUBSAMPLES: usize = 8;

/// Chord deviation allowed when flattening a curve, in texels.
const FLATTENING_TEXELS: f64 = 1.0 / 64.0;

/// Longest boundary piece classified as a whole, in texels.
const PIECE_TEXELS: f64 = 1.0 / 16.0;

/// Where a field's texels lie in font units.
///
/// Texel-space `(u, v)` has texel `(column, row)` centred at `(column + 0.5, row + 0.5)` with row
/// zero at the top, as the generator writes it.
#[derive(Clone, Copy, Debug)]
pub struct FieldFrame {
    pub width: usize,
    pub height: usize,
    /// Font-unit x of texel-space `u = 0`.
    pub left: f64,
    /// Font-unit y of texel-space `v = 0`.
    pub top: f64,
    pub units_per_texel_x: f64,
    pub units_per_texel_y: f64,
    /// Full encoded distance range in font units.
    pub distance_range: f64,
}

impl FieldFrame {
    /// Font units in one texel; the larger axis, so a tolerance in texels is never understated.
    fn texel(self) -> f64 {
        self.units_per_texel_x.max(self.units_per_texel_y)
    }

    fn font_point(self, u: f64, v: f64) -> [f64; 2] {
        [
            self.left + u * self.units_per_texel_x,
            self.top - v * self.units_per_texel_y,
        ]
    }
}

/// How far the reconstruction may differ from the fill before it is a defect, in texels.
#[derive(Clone, Copy, Debug)]
pub struct Tolerance {
    /// A wrongly signed sample nearer the fill's boundary than this is edge placement, not a
    /// defect.
    pub sign: f64,
    /// A sample the reconstruction signs against the fill is a displaced edge when the
    /// reconstruction signs any sample within this the way the fill is signed here, whether or not
    /// that neighbour is itself right; one with no such neighbour is fill, or a gap, the
    /// reconstruction lost. A break shorter than twice this in a stroke is therefore not counted.
    pub feature: f64,
    /// Allowed error of the true distance at a texel centre, beyond one quantization level.
    pub distance: f64,
}

/// The tolerance every corpus font and oracle case is held to.
pub const TOLERANCE: Tolerance = Tolerance {
    sign: 0.5,
    feature: 0.5,
    distance: 0.05,
};

/// Wrongly signed regions of one reconstruction.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SignDefects {
    /// Connected wrongly signed regions.
    pub regions: usize,
    /// Their total area in texels squared.
    pub area: f64,
    /// The longest side of any region's bounding box, in texels.
    pub extent: f64,
}

/// One field measured against its outline's fill.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Agreement {
    /// The multi-channel reconstruction the fill uses.
    pub median: SignDefects,
    /// The true-distance reconstruction in alpha.
    pub alpha: SignDefects,
    /// Fill, or gaps in it, that the multi-channel reconstruction lost: thin strokes dropped or
    /// broken, tips cut short, thin counters closed.
    pub lost: SignDefects,
    /// Largest error of the true distance at a texel centre beyond one quantization level, in
    /// texels.
    pub distance_error: f64,
    /// How far the outline reaches beyond the field, in texels. A glyph framed where it is drawn
    /// reaches nowhere beyond it.
    pub outside: f64,
}

impl Agreement {
    pub fn holds(&self, tolerance: Tolerance) -> bool {
        self.median.regions == 0
            && self.alpha.regions == 0
            && self.distance_error <= tolerance.distance
            && self.outside == 0.0
    }
}

/// Collects an outline as flattened closed contours in font units.
pub struct FillOutline {
    points: Vec<[f64; 2]>,
    contours: Vec<core::ops::Range<usize>>,
    open: usize,
    current: [f64; 2],
    flatness: f64,
}

impl FillOutline {
    /// `units_per_texel` sets the flattening tolerance: 1/64 of it.
    pub fn new(units_per_texel: f64) -> Self {
        Self {
            points: Vec::new(),
            contours: Vec::new(),
            open: 0,
            current: [0.0; 2],
            flatness: units_per_texel * FLATTENING_TEXELS,
        }
    }

    pub fn move_to(&mut self, x: f64, y: f64) {
        self.close();
        self.push([x, y]);
    }

    pub fn line_to(&mut self, x: f64, y: f64) {
        self.push([x, y]);
    }

    pub fn quad_to(&mut self, control: [f64; 2], end: [f64; 2]) {
        let start = self.current;
        let bend = length([
            start[0] - 2.0 * control[0] + end[0],
            start[1] - 2.0 * control[1] + end[1],
        ]);
        let chords = chord_count(bend / (4.0 * self.flatness));
        for step in 1..=chords {
            let t = step as f64 / chords as f64;
            let s = 1.0 - t;
            self.push([
                s * s * start[0] + 2.0 * s * t * control[0] + t * t * end[0],
                s * s * start[1] + 2.0 * s * t * control[1] + t * t * end[1],
            ]);
        }
    }

    pub fn cubic_to(&mut self, first: [f64; 2], second: [f64; 2], end: [f64; 2]) {
        let start = self.current;
        let bend = length([
            start[0] - 2.0 * first[0] + second[0],
            start[1] - 2.0 * first[1] + second[1],
        ])
        .max(length([
            first[0] - 2.0 * second[0] + end[0],
            first[1] - 2.0 * second[1] + end[1],
        ]));
        let chords = chord_count(0.75 * bend / self.flatness);
        for step in 1..=chords {
            let t = step as f64 / chords as f64;
            let s = 1.0 - t;
            let weights = [s * s * s, 3.0 * s * s * t, 3.0 * s * t * t, t * t * t];
            self.push([
                weights[0] * start[0]
                    + weights[1] * first[0]
                    + weights[2] * second[0]
                    + weights[3] * end[0],
                weights[0] * start[1]
                    + weights[1] * first[1]
                    + weights[2] * second[1]
                    + weights[3] * end[1],
            ]);
        }
    }

    pub fn close(&mut self) {
        let end = self.points.len();
        if end > self.open {
            self.contours.push(self.open..end);
        }
        self.open = end;
    }

    fn push(&mut self, point: [f64; 2]) {
        self.points.push(point);
        self.current = point;
    }

    fn chords(&self) -> impl Iterator<Item = [f64; 4]> + '_ {
        self.contours.iter().flat_map(|contour| {
            let span = &self.points[contour.clone()];
            (0..span.len()).filter_map(|index| {
                let start = span[index];
                let end = span[(index + 1) % span.len()];
                (start != end).then_some([start[0], start[1], end[0], end[1]])
            })
        })
    }
}

fn chord_count(squared: f64) -> usize {
    (squared.sqrt().ceil() as usize).clamp(1, 4_096)
}

fn length(vector: [f64; 2]) -> f64 {
    vector[0].hypot(vector[1])
}

/// The filled region of an outline: its chords for winding, and the stretches that bound it.
struct Fill {
    chords: Vec<[f64; 4]>,
    /// Chord indices by horizontal band, so a winding query reads only chords at its height.
    bands: Vec<Vec<u32>>,
    band_top: f64,
    band_height: f64,
    boundary: Vec<[f64; 4]>,
}

impl Fill {
    fn new(outline: &FillOutline, frame: &FieldFrame) -> Self {
        let chords: Vec<[f64; 4]> = outline.chords().collect();
        let (low, high) =
            chords
                .iter()
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), chord| {
                    (
                        low.min(chord[1]).min(chord[3]),
                        high.max(chord[1]).max(chord[3]),
                    )
                });
        let band_height = frame.units_per_texel_y;
        let band_count = if chords.is_empty() {
            0
        } else {
            ((high - low) / band_height) as usize + 1
        };
        let mut bands = vec![Vec::new(); band_count];
        for (index, chord) in chords.iter().enumerate() {
            let first = ((chord[1].min(chord[3]) - low) / band_height) as usize;
            let last = ((chord[1].max(chord[3]) - low) / band_height) as usize;
            for band in &mut bands[first..=last.min(band_count - 1)] {
                band.push(index as u32);
            }
        }
        let mut fill = Self {
            chords,
            bands,
            band_top: low,
            band_height,
            boundary: Vec::new(),
        };
        fill.boundary = fill.bounding_stretches(frame.texel());
        fill
    }

    fn winding(&self, x: f64, y: f64) -> i32 {
        let band = (y - self.band_top) / self.band_height;
        if band < 0.0 || band >= self.bands.len() as f64 {
            return 0;
        }
        let mut winding = 0;
        for &index in &self.bands[band as usize] {
            let [ax, ay, bx, by] = self.chords[index as usize];
            // Half-open in y so a vertex shared by two chords counts once.
            let direction = if ay <= y && by > y {
                1
            } else if by <= y && ay > y {
                -1
            } else {
                continue;
            };
            if ax + (y - ay) / (by - ay) * (bx - ax) < x {
                winding += direction;
            }
        }
        winding
    }

    /// Where the winding number changes along the row at height `y`, sorted by x.
    fn row_crossings(&self, y: f64, crossings: &mut Vec<(f64, i32)>) {
        crossings.clear();
        let band = (y - self.band_top) / self.band_height;
        if band < 0.0 || band >= self.bands.len() as f64 {
            return;
        }
        for &index in &self.bands[band as usize] {
            let [ax, ay, bx, by] = self.chords[index as usize];
            let direction = if ay <= y && by > y {
                1
            } else if by <= y && ay > y {
                -1
            } else {
                continue;
            };
            crossings.push((ax + (y - ay) / (by - ay) * (bx - ax), direction));
        }
        crossings.sort_by(|left, right| left.0.total_cmp(&right.0));
    }

    /// The stretches of the outline with fill on exactly one side, merged along each chord.
    fn bounding_stretches(&self, texel: f64) -> Vec<[f64; 4]> {
        let piece = texel * PIECE_TEXELS;
        let beside = texel * 1.0e-3;
        let mut boundary = Vec::new();
        for &[ax, ay, bx, by] in &self.chords {
            let span = length([bx - ax, by - ay]);
            let pieces = (span / piece).ceil().max(1.0) as usize;
            let normal = [-(by - ay) / span * beside, (bx - ax) / span * beside];
            let at = |step: usize| {
                let t = step as f64 / pieces as f64;
                [ax + (bx - ax) * t, ay + (by - ay) * t]
            };
            let mut run_start = None;
            for step in 0..pieces {
                let t = (step as f64 + 0.5) / pieces as f64;
                let middle = [ax + (bx - ax) * t, ay + (by - ay) * t];
                let left = self.winding(middle[0] + normal[0], middle[1] + normal[1]) != 0;
                let right = self.winding(middle[0] - normal[0], middle[1] - normal[1]) != 0;
                if left != right {
                    run_start.get_or_insert(step);
                } else if let Some(start) = run_start.take() {
                    let [from, to] = [at(start), at(step)];
                    boundary.push([from[0], from[1], to[0], to[1]]);
                }
            }
            if let Some(start) = run_start {
                let [from, to] = [at(start), at(pieces)];
                boundary.push([from[0], from[1], to[0], to[1]]);
            }
        }
        boundary
    }

    /// Distance to the fill's boundary where it is below `limit`, and `limit` otherwise; stops
    /// early once the distance is known to be below `enough`.
    fn boundary_distance(&self, point: [f64; 2], limit: f64, enough: f64) -> f64 {
        let mut nearest = limit;
        for &[ax, ay, bx, by] in &self.boundary {
            // A stretch whose box is farther than the nearest so far cannot be nearer.
            if ax.min(bx) - point[0] >= nearest
                || point[0] - ax.max(bx) >= nearest
                || ay.min(by) - point[1] >= nearest
                || point[1] - ay.max(by) >= nearest
            {
                continue;
            }
            let direction = [bx - ax, by - ay];
            let offset = [point[0] - ax, point[1] - ay];
            let t = ((offset[0] * direction[0] + offset[1] * direction[1])
                / (direction[0] * direction[0] + direction[1] * direction[1]))
                .clamp(0.0, 1.0);
            let distance = length([offset[0] - t * direction[0], offset[1] - t * direction[1]]);
            if distance < nearest {
                nearest = distance;
                if nearest < enough {
                    break;
                }
            }
        }
        nearest
    }
}

/// Measure a generated field against the non-zero winding fill of `outline`.
///
/// `field` is the generator's RGBA output for `frame`.
pub fn measure(field: &[u8], frame: &FieldFrame, outline: &FillOutline) -> Agreement {
    let fill = Fill::new(outline, frame);
    let texel = frame.texel();
    let columns = (frame.width - 1) * SUBSAMPLES;
    let rows = (frame.height - 1) * SUBSAMPLES;
    // 1 where the reconstruction is wrongly signed beyond the tolerance; one grid per channel.
    let mut wrong = [vec![0_u8; columns * rows], vec![0_u8; columns * rows]];
    // Bit 0: the fill is inside. Bit 1: the median reconstruction is.
    let mut signs = vec![0_u8; columns * rows];
    let mut crossings = Vec::new();
    let reach = TOLERANCE.sign * texel;
    for row in 0..rows {
        let v = 0.5 + (row as f64 + 0.5) / SUBSAMPLES as f64;
        fill.row_crossings(frame.font_point(0.0, v)[1], &mut crossings);
        let (mut passed, mut winding) = (0, 0);
        for column in 0..columns {
            let u = 0.5 + (column as f64 + 0.5) / SUBSAMPLES as f64;
            let [red, green, blue, alpha] = sample(field, frame.width, u, v);
            let median = red.min(green).max(red.max(green).min(blue));
            let point = frame.font_point(u, v);
            while passed < crossings.len() && crossings[passed].0 < point[0] {
                winding += crossings[passed].1;
                passed += 1;
            }
            let filled = winding != 0;
            signs[row * columns + column] = u8::from(filled) | u8::from(median >= 0.5) << 1;
            let mut near_boundary = None;
            for (grid, value) in wrong.iter_mut().zip([median, alpha]) {
                if (value >= 0.5) == filled {
                    continue;
                }
                let near = *near_boundary.get_or_insert_with(|| {
                    fill.boundary_distance(point, f64::INFINITY, reach) <= reach
                });
                if !near {
                    grid[row * columns + column] = 1;
                }
            }
        }
    }

    let level = frame.distance_range / 255.0;
    let half = frame.distance_range / 2.0;
    let mut distance_error = 0.0_f64;
    for row in 0..frame.height {
        fill.row_crossings(frame.font_point(0.0, row as f64 + 0.5)[1], &mut crossings);
        let (mut passed, mut winding) = (0, 0);
        for column in 0..frame.width {
            let point = frame.font_point(column as f64 + 0.5, row as f64 + 0.5);
            while passed < crossings.len() && crossings[passed].0 < point[0] {
                winding += crossings[passed].1;
                passed += 1;
            }
            // Beyond half the range the stored distance saturates, so nothing farther matters.
            let unsigned = fill.boundary_distance(point, half, 0.0);
            let exact = if winding != 0 { unsigned } else { -unsigned };
            let alpha = f64::from(field[(row * frame.width + column) * 4 + 3]) / 255.0;
            let stored = (alpha - 0.5) * frame.distance_range;
            distance_error = distance_error.max(((stored - exact).abs() - level).max(0.0) / texel);
        }
    }

    let right = frame.left + frame.width as f64 * frame.units_per_texel_x;
    let bottom = frame.top - frame.height as f64 * frame.units_per_texel_y;
    let outside = outline.points.iter().fold(0.0_f64, |outside, point| {
        outside
            .max(frame.left - point[0])
            .max(point[0] - right)
            .max(point[1] - frame.top)
            .max(bottom - point[1])
    }) / texel;

    let [median, alpha] = wrong.map(|grid| regions(grid, columns, rows));
    let lost = regions(lost_samples(&signs, columns, rows), columns, rows);
    Agreement {
        median,
        alpha,
        lost,
        distance_error,
        outside,
    }
}

/// 1 where a wrongly signed sample of the median reconstruction has no sample within
/// [`Tolerance::feature`] that the reconstruction signs as the fill is signed there.
fn lost_samples(signs: &[u8], columns: usize, rows: usize) -> Vec<u8> {
    let reach = TOLERANCE.feature * SUBSAMPLES as f64;
    let span = reach.floor() as isize;
    let mut lost = vec![0_u8; signs.len()];
    for row in 0..rows {
        for column in 0..columns {
            let sign = signs[row * columns + column];
            let filled = sign & 1;
            if sign >> 1 == filled {
                continue;
            }
            let present = (-span..=span).any(|dy| {
                let y = row as isize + dy;
                (0..rows as isize).contains(&y)
                    && (-span..=span).any(|dx| {
                        let x = column as isize + dx;
                        (dx * dx + dy * dy) as f64 <= reach * reach
                            && (0..columns as isize).contains(&x)
                            && signs[y as usize * columns + x as usize] >> 1 == filled
                    })
            });
            lost[row * columns + column] = u8::from(!present);
        }
    }
    lost
}

/// Each stored channel filtered bilinearly at texel-space `(u, v)`, as the sampler does.
fn sample(field: &[u8], width: usize, u: f64, v: f64) -> [f64; 4] {
    let column = (u - 0.5).floor();
    let row = (v - 0.5).floor();
    let [fx, fy] = [u - 0.5 - column, v - 0.5 - row];
    let [column, row] = [column as usize, row as usize];
    let mut lanes = [0.0_f64; 4];
    for (dx, dy, weight) in [
        (0, 0, (1.0 - fx) * (1.0 - fy)),
        (1, 0, fx * (1.0 - fy)),
        (0, 1, (1.0 - fx) * fy),
        (1, 1, fx * fy),
    ] {
        let texel = ((row + dy) * width + column + dx) * 4;
        for (lane, accumulated) in lanes.iter_mut().enumerate() {
            *accumulated += weight * f64::from(field[texel + lane]) / 255.0;
        }
    }
    lanes
}

/// Connected regions of a wrong-sample grid.
fn regions(mut grid: Vec<u8>, columns: usize, rows: usize) -> SignDefects {
    let mut defects = SignDefects::default();
    let mut pending = Vec::new();
    let scale = SUBSAMPLES as f64;
    for seed in 0..grid.len() {
        if grid[seed] == 0 {
            continue;
        }
        grid[seed] = 0;
        pending.push(seed);
        let mut samples = 0_usize;
        let (mut left, mut right, mut top, mut bottom) = (columns, 0, rows, 0);
        while let Some(index) = pending.pop() {
            samples += 1;
            let (column, row) = (index % columns, index / columns);
            left = left.min(column);
            right = right.max(column);
            top = top.min(row);
            bottom = bottom.max(row);
            let mut visit = |next: usize| {
                if grid[next] != 0 {
                    grid[next] = 0;
                    pending.push(next);
                }
            };
            if column > 0 {
                visit(index - 1);
            }
            if column + 1 < columns {
                visit(index + 1);
            }
            if row > 0 {
                visit(index - columns);
            }
            if row + 1 < rows {
                visit(index + columns);
            }
        }
        defects.regions += 1;
        defects.area += samples as f64 / (scale * scale);
        defects.extent = defects
            .extent
            .max((right - left + 1).max(bottom - top + 1) as f64 / scale);
    }
    defects
}

#[cfg(test)]
mod tests {
    use super::*;

    const WIDTH: usize = 12;
    const HEIGHT: usize = 8;
    const RANGE: f64 = 8.0;

    fn frame() -> FieldFrame {
        FieldFrame {
            width: WIDTH,
            height: HEIGHT,
            left: 0.0,
            top: HEIGHT as f64,
            units_per_texel_x: 1.0,
            units_per_texel_y: 1.0,
            distance_range: RANGE,
        }
    }

    fn rectangle(left: f64, bottom: f64, right: f64, top: f64) -> FillOutline {
        let mut outline = FillOutline::new(1.0);
        outline.move_to(left, bottom);
        outline.line_to(right, bottom);
        outline.line_to(right, top);
        outline.line_to(left, top);
        outline.close();
        outline
    }

    /// Every channel holding the exact signed distance to a rectangle, inside positive.
    fn rectangle_field(left: f64, bottom: f64, right: f64, top: f64) -> Vec<u8> {
        let mut field = Vec::with_capacity(WIDTH * HEIGHT * 4);
        for row in 0..HEIGHT {
            for column in 0..WIDTH {
                let [x, y] = frame().font_point(column as f64 + 0.5, row as f64 + 0.5);
                let [dx, dy] = [(left - x).max(x - right), (bottom - y).max(y - top)];
                let outside = length([dx.max(0.0), dy.max(0.0)]);
                let distance = if outside > 0.0 { -outside } else { -dx.max(dy) };
                let encoded = ((0.5 + distance / RANGE).clamp(0.0, 1.0) * 255.0).round() as u8;
                field.extend([encoded; 4]);
            }
        }
        field
    }

    #[test]
    fn a_stroke_the_field_does_not_draw_is_lost_though_no_sample_is_far_from_its_boundary() {
        // A bar 0.4 texel thick and 8 long, in a field that draws nothing.
        let bar = rectangle(2.0, 3.8, 10.0, 4.2);
        let empty = vec![0_u8; WIDTH * HEIGHT * 4];
        let agreement = measure(&empty, &frame(), &bar);
        assert_eq!(
            agreement.median.regions, 0,
            "every sample of the bar is within the sign tolerance"
        );
        assert_eq!(agreement.lost.regions, 1);
        assert!(agreement.lost.extent > 7.0, "{:?}", agreement.lost);
        // Four rows of samples fall inside the bar, so its 3.2 texels² measure as 4.
        assert_eq!(agreement.lost.area, 4.0);
    }

    #[test]
    fn an_edge_displaced_within_the_tolerance_loses_nothing() {
        let square = rectangle(3.0, 2.0, 9.0, 6.0);
        let displaced = rectangle_field(3.25, 2.0, 9.25, 6.0);
        let agreement = measure(&displaced, &frame(), &square);
        assert_eq!(agreement.median.regions, 0);
        assert_eq!(agreement.lost.regions, 0, "{:?}", agreement.lost);
    }

    #[test]
    fn a_field_of_the_outline_itself_agrees() {
        let square = rectangle(3.0, 2.0, 9.0, 6.0);
        let agreement = measure(&rectangle_field(3.0, 2.0, 9.0, 6.0), &frame(), &square);
        assert!(agreement.holds(TOLERANCE), "{agreement:?}");
        assert_eq!(agreement.lost.regions, 0);
    }
}
