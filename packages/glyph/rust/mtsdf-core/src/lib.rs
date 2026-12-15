#![cfg_attr(not(any(feature = "std", test)), no_std)]

extern crate alloc;

mod color;
mod crossing;
mod distance;
mod error_correction;
mod math;
mod outline;

use alloc::vec::Vec;
use core::{convert::Infallible, fmt};

pub use outline::{Bounds, OutlineSink, OutlineSource};

use crate::{
    color::color_edges,
    crossing::{CrossingScratch, trace_fill_boundary},
    distance::Distance4,
    error_correction::{
        AGREEMENT_PLACEMENT_TEXELS, AGREEMENT_TOLERANCE_TEXELS, AgreementScratch, CellSides,
        agree_with_fill, correct_interpolation_artifacts, filtered_at, mark_protected_corners,
        mark_protected_edges,
    },
    math::Point,
    outline::{BuildFailure, Edge, EdgeSoa, OutlineStorage},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GeneratorLimits {
    pub max_edges: usize,
    pub max_output_bytes: usize,
}

impl Default for GeneratorLimits {
    fn default() -> Self {
        Self {
            max_edges: 65_535,
            max_output_bytes: 256 * 1024 * 1024,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AtlasRegion {
    pub inner_width: usize,
    pub inner_height: usize,
    pub padding_x: usize,
    pub padding_y: usize,
}

/// Fixed sampling transform for an atlas region.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MtsdfTransform {
    bounds: Bounds,
    full_distance_range: f32,
}

impl MtsdfTransform {
    pub fn new(bounds: Bounds, full_distance_range_font_units: f32) -> Option<Self> {
        if !bounds.is_valid()
            || !full_distance_range_font_units.is_finite()
            || full_distance_range_font_units <= 0.0
        {
            return None;
        }
        Some(Self {
            bounds,
            full_distance_range: full_distance_range_font_units,
        })
    }

    pub fn bounds(self) -> Bounds {
        self.bounds
    }

    pub fn full_distance_range_font_units(self) -> f32 {
        self.full_distance_range
    }
}

impl AtlasRegion {
    pub fn total_width(self) -> Option<usize> {
        self.padding_x
            .checked_mul(2)
            .and_then(|padding| self.inner_width.checked_add(padding))
    }

    pub fn total_height(self) -> Option<usize> {
        self.padding_y
            .checked_mul(2)
            .and_then(|padding| self.inner_height.checked_add(padding))
    }

    fn output_byte_len(self) -> Option<usize> {
        self.total_width()?
            .checked_mul(self.total_height()?)?
            .checked_mul(4)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadOutlineError<E> {
    Source(E),
    Allocation,
    EdgeLimit,
    EmptyOutline,
    InvalidBounds,
    InvalidUnitsPerEm,
    MissingMove,
    NestedMove,
    NonFiniteCoordinate,
}

impl<E: fmt::Display> fmt::Display for ReadOutlineError<E> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Source(error) => write!(formatter, "outline source failed: {error}"),
            Self::Allocation => formatter.write_str("MTSDF outline allocation failed"),
            Self::EdgeLimit => formatter.write_str("MTSDF outline exceeded its edge limit"),
            Self::EmptyOutline => formatter.write_str("MTSDF outline is empty"),
            Self::InvalidBounds => formatter.write_str("MTSDF outline bounds are invalid"),
            Self::InvalidUnitsPerEm => formatter.write_str("MTSDF units per em are invalid"),
            Self::MissingMove => formatter.write_str("MTSDF outline command requires move_to"),
            Self::NestedMove => {
                formatter.write_str("MTSDF outline starts a new contour before close")
            }
            Self::NonFiniteCoordinate => {
                formatter.write_str("MTSDF outline contains a non-finite coordinate")
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GenerateError {
    Allocation,
    InvalidRegion,
    InvalidTransform,
    OutputLimit,
}

impl fmt::Display for GenerateError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Allocation => formatter.write_str("MTSDF output allocation failed"),
            Self::InvalidRegion => formatter.write_str("MTSDF atlas region is invalid"),
            Self::InvalidTransform => formatter.write_str("MTSDF sampling transform is invalid"),
            Self::OutputLimit => formatter.write_str("MTSDF output exceeded its byte limit"),
        }
    }
}

#[cfg(feature = "std")]
impl<E> std::error::Error for ReadOutlineError<E> where E: fmt::Debug + fmt::Display {}

#[cfg(feature = "std")]
impl std::error::Error for GenerateError {}

#[derive(Default)]
struct GeneratorScratch {
    input: OutlineStorage,
    crossing: CrossingScratch,
    colored_edges: Vec<Edge>,
    colored_contours: Vec<core::ops::Range<usize>>,
    corners: Vec<usize>,
    hot_edges: EdgeSoa,
    output: Vec<u8>,
    error_stencil: Vec<u8>,
    cell_sides: Vec<CellSides>,
    corner_protection: Vec<u8>,
}

pub struct MtsdfGenerator {
    limits: GeneratorLimits,
    scratch: GeneratorScratch,
}

impl Default for MtsdfGenerator {
    fn default() -> Self {
        Self::new(GeneratorLimits::default())
    }
}

impl MtsdfGenerator {
    pub fn new(limits: GeneratorLimits) -> Self {
        Self {
            limits,
            scratch: GeneratorScratch::default(),
        }
    }

    pub fn limits(&self) -> GeneratorLimits {
        self.limits
    }

    pub fn read_outline<'generator, Source: OutlineSource>(
        &'generator mut self,
        source: &Source,
    ) -> Result<GlyphOutline<'generator>, ReadOutlineError<Source::Error>> {
        let units_per_em = source.units_per_em();
        if !units_per_em.is_finite() || units_per_em <= 0.0 {
            return Err(ReadOutlineError::InvalidUnitsPerEm);
        }
        let bounds = source.bounds();
        if !bounds.is_valid() {
            return Err(ReadOutlineError::InvalidBounds);
        }

        self.scratch.input.clear();
        let mut sink = OutlineSink::new(&mut self.scratch.input, self.limits.max_edges);
        source.emit(&mut sink).map_err(ReadOutlineError::Source)?;
        sink.finish().map_err(map_build_failure)?;
        let traced = trace_fill_boundary(
            &mut self.scratch.input,
            &mut self.scratch.crossing,
            units_per_em,
            self.limits.max_edges,
        )
        .map_err(map_build_failure)?;
        if self.scratch.input.edges.is_empty() {
            return Err(ReadOutlineError::EmptyOutline);
        }

        color_edges(
            &self.scratch.input.edges,
            &self.scratch.input.contours,
            &mut self.scratch.colored_edges,
            &mut self.scratch.colored_contours,
            &mut self.scratch.corners,
        )
        .map_err(map_build_failure)?;
        if self.scratch.colored_edges.len() > self.limits.max_edges.saturating_mul(3) {
            return Err(ReadOutlineError::EdgeLimit);
        }
        self.scratch
            .hot_edges
            .populate(&self.scratch.colored_edges, &self.scratch.colored_contours)
            .map_err(map_build_failure)?;

        Ok(GlyphOutline {
            generator: self,
            bounds,
            units_per_em,
            traced,
        })
    }
}

fn map_build_failure<E>(failure: BuildFailure) -> ReadOutlineError<E> {
    match failure {
        BuildFailure::Allocation => ReadOutlineError::Allocation,
        BuildFailure::EdgeLimit => ReadOutlineError::EdgeLimit,
        BuildFailure::NonFiniteCoordinate => ReadOutlineError::NonFiniteCoordinate,
        BuildFailure::MissingMove => ReadOutlineError::MissingMove,
        BuildFailure::NestedMove => ReadOutlineError::NestedMove,
    }
}

pub struct GlyphOutline<'generator> {
    generator: &'generator mut MtsdfGenerator,
    bounds: Bounds,
    units_per_em: f32,
    traced: bool,
}

impl GlyphOutline<'_> {
    pub fn bounds(&self) -> Bounds {
        self.bounds
    }

    /// Whether the field is measured from the boundary of the outline's fill. It is not when
    /// the outline's contours overlap or cross in a way that could not be followed: the field
    /// is then measured from the outline as drawn, and what lies inside the fill shows in it.
    pub fn bounds_its_fill(&self) -> bool {
        self.traced
    }

    pub fn units_per_em(&self) -> f32 {
        self.units_per_em
    }

    #[cfg(feature = "profiling")]
    /// Number of color-split edges visited for every generated texel.
    pub fn edge_count(&self) -> usize {
        let edges = &self.generator.scratch.hot_edges;
        edges.lines.x0.len() + edges.quadratics.x0.len() + edges.cubics.x0.len()
    }

    /// The width in texels, where it is widest, of what the field just generated for `region` and
    /// `transform` does not draw of the strokes and gaps under one texel wide; `None` when it
    /// draws them all. A tip tapers to nothing, so the widest of what is missing is the measure
    /// of how much larger a bake has to be to start drawing it.
    ///
    /// A field cannot be relied on for a feature thinner than its texels: where a hairline runs
    /// between texel centres the filtered distance never reaches the inside, and the stroke
    /// breaks into dashes or disappears. The baker reports it so the font can be baked larger.
    ///
    /// The boundary is walked at half-texel steps of its length, whatever edges it is made of.
    /// At each step the stored true distance is read a texel deep to either side; where it shows
    /// fill all the way on one side and none on the other, both are at least a texel wide.
    /// Elsewhere the exact distance is stepped across the stroke, and across the gap, to where
    /// each ends. One under a texel wide is dropped when the field draws the wrong side at its
    /// middle and half a texel from it every way: drawn nearer than that it is there, with its
    /// edge moved, which is also how the fill oracle counts it. A width under half a font unit is
    /// a seam between contours, and one under an eighth of a texel is too thin to be missed.
    ///
    /// The exact distance is evaluated at most twice per texel of the field, so an outline of
    /// very many thin strokes is examined in part.
    pub fn unresolved_feature(
        &self,
        region: AtlasRegion,
        transform: MtsdfTransform,
    ) -> Option<f32> {
        let (total_width, total_height) = (region.total_width()?, region.total_height()?);
        let field = &self.generator.scratch.output;
        if total_width < 2 || total_height < 2 || field.len() != region.output_byte_len()? {
            return None;
        }
        let bounds = transform.bounds;
        let texel = Point::new(
            bounds.width() / region.inner_width as f32,
            bounds.height() / region.inner_height as f32,
        );
        // How many texels long a font-unit vector is.
        let texels = |vector: Point| Point::new(vector.x / texel.x, vector.y / texel.y).length();
        let edges = &self.generator.scratch.hot_edges;
        // Wide enough that a texel never saturates the normalized distance.
        let range = texel.x.max(texel.y) * 4.0;
        let exact = |point| (field_at(point, edges, range)[3] - 0.5) * range;
        let drawn = |point: Point| {
            let u = region.padding_x as f32 + (point.x - bounds.min_x) / texel.x;
            let v = (total_height - region.padding_y) as f32 - (point.y - bounds.min_y) / texel.y;
            filtered_at(field, total_width, total_height, u, v)
        };
        let colored = &self.generator.scratch.colored_edges;
        let length: f32 = colored
            .iter()
            .map(|edge| texels(edge.end() - edge.start()))
            .sum();
        let spacing = (length / THIN_FEATURE_SAMPLES).max(0.5);
        let mut budget = total_width * total_height * 2;
        let mut along = spacing * 0.5;
        let mut widest = None::<f32>;
        for &edge in colored {
            let chord = texels(edge.end() - edge.start());
            while along < chord {
                let (_, rest) = edge.split(along / chord);
                along += spacing;
                let (at, tangent) = (rest.start(), rest.direction_at_start().normalized());
                let across = Point::new(tangent.y, -tangent.x);
                // One texel across the boundary, and one along it.
                let across = across / texels(across).max(f32::EPSILON);
                let beside = tangent / texels(tangent).max(f32::EPSILON) * 0.5;
                let unit = across.length();
                // Whether the stored distance shows fill, or none, a texel deep on each side.
                let margin = THIN_FEATURE_MARGIN * unit / transform.full_distance_range;
                let [(fill_ahead, none_ahead), (fill_behind, none_behind)] =
                    [across, -across].map(|side| {
                        let deep = [0.3, 0.6, THIN_FEATURE_TEXELS]
                            .map(|depth| drawn(at + side * depth).1 - 0.5);
                        (
                            deep.iter().all(|&distance| distance > margin),
                            deep.iter().all(|&distance| distance < -margin),
                        )
                    });
                if fill_ahead && none_behind || fill_behind && none_ahead {
                    continue;
                }
                budget = budget.saturating_sub(1);
                let ahead = exact(at + across * 0.015625) >= 0.0;
                let inward = if ahead { across } else { -across };
                let sides = [
                    (inward, 1.0, if ahead { fill_ahead } else { fill_behind }),
                    (-inward, -1.0, if ahead { none_behind } else { none_ahead }),
                ];
                for (direction, sign, wide) in sides {
                    if wide {
                        continue;
                    }
                    // Step by the distance to the nearest boundary: it is this feature's far
                    // side unless something else is nearer, and then the next step finds out.
                    let mut depth = 0.0625;
                    let width = loop {
                        if budget == 0 {
                            return widest;
                        }
                        budget -= 1;
                        let room = sign * exact(at + direction * depth) / unit;
                        if room <= 0.0 {
                            break depth + room;
                        }
                        if depth >= THIN_FEATURE_TEXELS {
                            break f32::INFINITY;
                        }
                        depth = (depth + room.max(0.0625)).min(THIN_FEATURE_TEXELS);
                    };
                    if width * unit < 0.5
                        || !(THIN_FEATURE_FLOOR_TEXELS..THIN_FEATURE_TEXELS).contains(&width)
                    {
                        continue;
                    }
                    let middle = at + direction * (width * 0.5);
                    // Drawn on its own side anywhere within half a texel, it is there, moved.
                    let held = [-1.0_f32, 0.0, 1.0].iter().any(|&forward| {
                        [-1.0_f32, 0.0, 1.0].iter().any(|&sideways| {
                            let reach = if forward * sideways == 0.0 { 1.0 } else { 0.7 };
                            let point = middle
                                + beside * (forward * reach)
                                + across * (sideways * reach * 0.5);
                            (drawn(point).0 >= 0.5) == (sign > 0.0)
                        })
                    });
                    if !held {
                        widest = Some(widest.map_or(width, |most| most.max(width)));
                    }
                }
            }
            along -= chord;
        }
        widest
    }

    pub fn generate_mtsdf(&mut self, region: AtlasRegion) -> Result<&[u8], GenerateError> {
        let transform = MtsdfTransform {
            bounds: self.bounds,
            full_distance_range: self.units_per_em,
        };
        self.generate_mtsdf_with_transform(region, transform)
    }

    pub fn generate_mtsdf_with_transform(
        &mut self,
        region: AtlasRegion,
        transform: MtsdfTransform,
    ) -> Result<&[u8], GenerateError> {
        if region.inner_width == 0 || region.inner_height == 0 {
            return Err(GenerateError::InvalidRegion);
        }
        let source_bounds = self.bounds;
        let bounds = transform.bounds;
        if bounds.min_x > source_bounds.min_x
            || bounds.min_y > source_bounds.min_y
            || bounds.max_x < source_bounds.max_x
            || bounds.max_y < source_bounds.max_y
        {
            return Err(GenerateError::InvalidTransform);
        }
        let Some(total_width) = region.total_width() else {
            return Err(GenerateError::InvalidRegion);
        };
        let Some(total_height) = region.total_height() else {
            return Err(GenerateError::InvalidRegion);
        };
        let Some(output_len) = region.output_byte_len() else {
            return Err(GenerateError::InvalidRegion);
        };
        if output_len > self.generator.limits.max_output_bytes {
            return Err(GenerateError::OutputLimit);
        }
        let output = &mut self.generator.scratch.output;
        if output_len > output.len() {
            output
                .try_reserve_exact(output_len - output.len())
                .map_err(|_| GenerateError::Allocation)?;
        }
        output.resize(output_len, 0);

        let edges = &self.generator.scratch.hot_edges;
        #[cfg(not(feature = "adjacent-texel-tile-experiment"))]
        for (output_y, row) in output.chunks_exact_mut(total_width * 4).enumerate() {
            let source_y = total_height - output_y - 1;
            let y_ratio =
                (source_y as f32 + 0.5 - region.padding_y as f32) / region.inner_height as f32;
            let y = bounds.min_y + bounds.height() * y_ratio;
            for (x, pixel) in row.chunks_exact_mut(4).enumerate() {
                let x_ratio =
                    (x as f32 + 0.5 - region.padding_x as f32) / region.inner_width as f32;
                let point = Point::new(bounds.min_x + bounds.width() * x_ratio, y);
                let lanes = field_at(point, edges, transform.full_distance_range);
                #[cfg(all(target_arch = "wasm32", feature = "simd128-experiment"))]
                pixel.copy_from_slice(&math::quantize_unorm4(lanes));
                #[cfg(not(all(target_arch = "wasm32", feature = "simd128-experiment")))]
                {
                    pixel[0] = math::quantize_unorm(lanes[0]);
                    pixel[1] = math::quantize_unorm(lanes[1]);
                    pixel[2] = math::quantize_unorm(lanes[2]);
                    pixel[3] = math::quantize_unorm(lanes[3]);
                }
            }
        }
        #[cfg(feature = "adjacent-texel-tile-experiment")]
        {
            for (output_y, row) in output.chunks_exact_mut(total_width * 4).enumerate() {
                let source_y = total_height - output_y - 1;
                let y_ratio =
                    (source_y as f32 + 0.5 - region.padding_y as f32) / region.inner_height as f32;
                let y = bounds.min_y + bounds.height() * y_ratio;
                let tiled_width = total_width / 4 * 4;
                let (tiled, remainder) = row.split_at_mut(tiled_width * 4);
                for (tile_x, tile) in tiled.chunks_exact_mut(16).enumerate() {
                    let first_x = tile_x * 4;
                    let points = core::array::from_fn(|lane| {
                        let x = first_x + lane;
                        let x_ratio =
                            (x as f32 + 0.5 - region.padding_x as f32) / region.inner_width as f32;
                        Point::new(bounds.min_x + bounds.width() * x_ratio, y)
                    });
                    let distances =
                        Distance4::evaluate_tile(points, edges, transform.full_distance_range);
                    for (pixel, distance) in tile.chunks_exact_mut(4).zip(distances) {
                        let lanes = distance.lanes();
                        pixel[0] = math::quantize_unorm(lanes[0]);
                        pixel[1] = math::quantize_unorm(lanes[1]);
                        pixel[2] = math::quantize_unorm(lanes[2]);
                        pixel[3] = math::quantize_unorm(lanes[3]);
                    }
                }
                for (offset, pixel) in remainder.chunks_exact_mut(4).enumerate() {
                    let x = tiled_width + offset;
                    let x_ratio =
                        (x as f32 + 0.5 - region.padding_x as f32) / region.inner_width as f32;
                    let point = Point::new(bounds.min_x + bounds.width() * x_ratio, y);
                    let lanes =
                        Distance4::evaluate(point, edges, transform.full_distance_range).lanes();
                    pixel[0] = math::quantize_unorm(lanes[0]);
                    pixel[1] = math::quantize_unorm(lanes[1]);
                    pixel[2] = math::quantize_unorm(lanes[2]);
                    pixel[3] = math::quantize_unorm(lanes[3]);
                }
            }
        }
        let horizontal_distance_delta = f64::from(bounds.width())
            / region.inner_width as f64
            / f64::from(transform.full_distance_range);
        let vertical_distance_delta = f64::from(bounds.height())
            / region.inner_height as f64
            / f64::from(transform.full_distance_range);
        mark_protected_corners(
            &self.generator.scratch.colored_edges,
            &self.generator.scratch.colored_contours,
            bounds,
            region,
            total_width,
            total_height,
            &mut self.generator.scratch.corner_protection,
        )
        .map_err(|()| GenerateError::Allocation)?;
        mark_protected_edges(
            output,
            total_width,
            total_height,
            horizontal_distance_delta,
            vertical_distance_delta,
            &mut self.generator.scratch.corner_protection,
        );
        correct_interpolation_artifacts(
            output,
            total_width,
            total_height,
            horizontal_distance_delta,
            vertical_distance_delta,
            &mut self.generator.scratch.error_stencil,
            &self.generator.scratch.corner_protection,
        )
        .map_err(|()| GenerateError::Allocation)?;
        let cell_sides = &mut self.generator.scratch.cell_sides;
        if total_width * total_height > cell_sides.len() {
            cell_sides
                .try_reserve_exact(total_width * total_height - cell_sides.len())
                .map_err(|_| GenerateError::Allocation)?;
            cell_sides.resize(total_width * total_height, CellSides::default());
        }
        agree_with_fill(
            output,
            total_width,
            total_height,
            AGREEMENT_TOLERANCE_TEXELS * horizontal_distance_delta as f32,
            AGREEMENT_PLACEMENT_TEXELS * horizontal_distance_delta as f32,
            AgreementScratch {
                due: &mut self.generator.scratch.error_stencil,
                sides: cell_sides,
            },
            |u, v| {
                let x_ratio = (u - region.padding_x as f32) / region.inner_width as f32;
                let y_ratio = (total_height as f32 - v - region.padding_y as f32)
                    / region.inner_height as f32;
                let point = Point::new(
                    bounds.min_x + bounds.width() * x_ratio,
                    bounds.min_y + bounds.height() * y_ratio,
                );
                field_at(point, edges, transform.full_distance_range)[3]
            },
        );
        Ok(output)
    }
}

/// A stroke or gap narrower than this many texels is reported by
/// [`GlyphOutline::unresolved_feature`] when the field does not hold it; the margin below one
/// texel absorbs rounding.
const THIN_FEATURE_TEXELS: f32 = 0.9375;

/// How far inside or outside the stored true distance has to read, in texels, to count as fill or
/// as none when [`GlyphOutline::unresolved_feature`] looks for a side a texel wide.
const THIN_FEATURE_MARGIN: f32 = 0.0625;

/// Below this many texels a missing stroke or gap is not reported: it covers under half a pixel
/// until the field is drawn at four times its size, and the fill oracle's eight samples a texel
/// do not see it either.
const THIN_FEATURE_FLOOR_TEXELS: f32 = 0.125;

/// The most places along one outline at which a thin feature is looked for.
const THIN_FEATURE_SAMPLES: f32 = 4096.0;

/// The four normalized distances at one point. One copy serves the texel loop and the agreement
/// pass, so the edge loops are not compiled twice.
#[inline(never)]
fn field_at(point: Point, edges: &EdgeSoa, full_distance_range: f32) -> [f32; 4] {
    Distance4::evaluate(point, edges, full_distance_range).lanes()
}

pub fn median(red: u8, green: u8, blue: u8) -> u8 {
    red.min(green).max(red.max(green).min(blue))
}

pub type InfallibleReadError = ReadOutlineError<Infallible>;

#[cfg(test)]
mod tests {
    use super::*;

    const REGION: AtlasRegion = AtlasRegion {
        inner_width: 32,
        inner_height: 32,
        padding_x: 4,
        padding_y: 4,
    };

    struct Square;

    impl OutlineSource for Square {
        type Error = Infallible;

        fn units_per_em(&self) -> f32 {
            1_000.0
        }

        fn bounds(&self) -> Bounds {
            Bounds::new(100.0, 100.0, 900.0, 900.0)
        }

        fn emit(&self, sink: &mut OutlineSink<'_>) -> Result<(), Self::Error> {
            sink.move_to(100.0, 100.0);
            sink.line_to(100.0, 900.0);
            sink.line_to(900.0, 900.0);
            sink.line_to(900.0, 100.0);
            sink.close();
            Ok(())
        }
    }

    #[test]
    fn square_is_deterministic_and_signed() {
        let mut generator = MtsdfGenerator::default();
        let first = generator
            .read_outline(&Square)
            .expect("square")
            .generate_mtsdf(REGION)
            .expect("MTSDF")
            .to_vec();
        let second = generator
            .read_outline(&Square)
            .expect("square")
            .generate_mtsdf(REGION)
            .expect("MTSDF")
            .to_vec();
        assert_eq!(first, second);
        let width = REGION.total_width().expect("width");
        let center = ((20 * width + 20) * 4) + 3;
        let outside = 3;
        assert!(first[center] > 128);
        assert!(first[outside] < 128);
        let hash = first.iter().fold(0x811c_9dc5_u32, |hash, byte| {
            (hash ^ u32::from(*byte)).wrapping_mul(0x0100_0193)
        });
        assert_eq!(hash, 0xe2a5_a9a1);
    }

    /// A bold "2"-like glyph: a diagonal stroke standing on a bottom bar. Every variant fills the
    /// same shape; only how the outline describes the junction differs.
    #[derive(Clone, Copy)]
    enum Junction {
        /// One simple contour that turns at the junction.
        Merged,
        /// One contour whose diagonal overshoots into the bar and doubles back, crossing itself at
        /// (240, 115). Static instances of variable fonts keep such loops at concave junctions.
        SelfIntersecting,
        /// The self-intersecting contour cut at its crossing into two simple contours.
        Split,
    }

    const JUNCTION_FILL: [(f32, f32); 7] = [
        (100.0, 0.0),
        (100.0, 110.0),
        (410.0, 640.0),
        (590.0, 640.0),
        (240.0, 115.0),
        (650.0, 115.0),
        (650.0, 0.0),
    ];

    impl OutlineSource for Junction {
        type Error = Infallible;

        fn units_per_em(&self) -> f32 {
            1_000.0
        }

        fn bounds(&self) -> Bounds {
            Bounds::new(100.0, 0.0, 650.0, 640.0)
        }

        fn emit(&self, sink: &mut OutlineSink<'_>) -> Result<(), Self::Error> {
            let mut contour = |points: &[(f32, f32)]| {
                sink.move_to(points[0].0, points[0].1);
                for point in &points[1..] {
                    sink.line_to(point.0, point.1);
                }
                sink.close();
            };
            match self {
                Self::Merged => contour(&JUNCTION_FILL),
                Self::SelfIntersecting => contour(&[
                    (100.0, 0.0),
                    (100.0, 110.0),
                    (410.0, 640.0),
                    (590.0, 640.0),
                    (220.0, 85.0),
                    (205.0, 115.0),
                    (650.0, 115.0),
                    (650.0, 0.0),
                ]),
                Self::Split => {
                    contour(&JUNCTION_FILL);
                    contour(&[(240.0, 115.0), (220.0, 85.0), (205.0, 115.0)]);
                }
            }
            Ok(())
        }
    }

    /// Area, in texels, that the bilinearly reconstructed median puts on the wrong side of the
    /// fill, counting only samples farther than half a texel from the true edge.
    fn misclassified_texel_area(junction: Junction) -> f32 {
        // The baker's default framing: 64 texels per em, an 8-texel distance range.
        const TEXEL: f32 = 1_000.0 / 64.0;
        const SUBSAMPLES: usize = 8;
        let region = AtlasRegion {
            inner_width: 36,
            inner_height: 41,
            padding_x: 4,
            padding_y: 4,
        };
        let frame = Bounds::new(6.0 * TEXEL, 0.0, 42.0 * TEXEL, 41.0 * TEXEL);
        let mut generator = MtsdfGenerator::default();
        let texels = generator
            .read_outline(&junction)
            .expect("junction outline")
            .generate_mtsdf_with_transform(
                region,
                MtsdfTransform::new(frame, 8.0 * TEXEL).expect("transform"),
            )
            .expect("MTSDF")
            .to_vec();
        let width = region.total_width().expect("width");
        let height = region.total_height().expect("height");
        let channel =
            |x: usize, y: usize, channel: usize| f32::from(texels[(y * width + x) * 4 + channel]);

        let mut misclassified = 0_usize;
        for sample_y in 0..(height - 1) * SUBSAMPLES {
            let v = (sample_y as f32 + 0.5) / SUBSAMPLES as f32;
            let (row, row_weight) = (v as usize, v.fract());
            for sample_x in 0..(width - 1) * SUBSAMPLES {
                let u = (sample_x as f32 + 0.5) / SUBSAMPLES as f32;
                let (column, column_weight) = (u as usize, u.fract());
                let [red, green, blue] = core::array::from_fn(|index| {
                    let top = channel(column, row, index) * (1.0 - column_weight)
                        + channel(column + 1, row, index) * column_weight;
                    let bottom = channel(column, row + 1, index) * (1.0 - column_weight)
                        + channel(column + 1, row + 1, index) * column_weight;
                    top * (1.0 - row_weight) + bottom * row_weight
                });
                let reconstructed_inside = red.min(green).max(red.max(green).min(blue)) >= 127.5;
                // Texel centres sit half a texel inside the padded frame; row 0 is the top.
                let x = frame.min_x + (u + 0.5 - region.padding_x as f32) * TEXEL;
                let y = frame.max_y - (v + 0.5 - region.padding_y as f32) * TEXEL;
                let (inside, edge_distance) = fill_side_and_distance(x, y);
                if reconstructed_inside != inside && edge_distance > 0.5 * TEXEL {
                    misclassified += 1;
                }
            }
        }
        misclassified as f32 / (SUBSAMPLES * SUBSAMPLES) as f32
    }

    fn fill_side_and_distance(x: f32, y: f32) -> (bool, f32) {
        let mut inside = false;
        let mut nearest = f32::INFINITY;
        for (index, &(start_x, start_y)) in JUNCTION_FILL.iter().enumerate() {
            let (end_x, end_y) = JUNCTION_FILL[(index + 1) % JUNCTION_FILL.len()];
            if (start_y > y) != (end_y > y)
                && x < start_x + (y - start_y) * (end_x - start_x) / (end_y - start_y)
            {
                inside = !inside;
            }
            let (edge_x, edge_y) = (end_x - start_x, end_y - start_y);
            let along = (((x - start_x) * edge_x + (y - start_y) * edge_y)
                / (edge_x * edge_x + edge_y * edge_y))
                .clamp(0.0, 1.0);
            nearest =
                nearest.min((x - start_x - along * edge_x).hypot(y - start_y - along * edge_y));
        }
        (inside, nearest)
    }

    #[test]
    fn simple_and_overlapping_junctions_reconstruct_their_fill() {
        assert_eq!(misclassified_texel_area(Junction::Merged), 0.0);
        assert_eq!(misclassified_texel_area(Junction::Split), 0.0);
    }

    #[test]
    fn self_intersecting_junction_reconstructs_its_fill() {
        assert_eq!(misclassified_texel_area(Junction::SelfIntersecting), 0.0);
    }

    /// A bar `thickness` font units thick, and beside it a square the same distance away.
    struct BarBesideSquare {
        thickness: f32,
    }

    impl OutlineSource for BarBesideSquare {
        type Error = Infallible;

        fn units_per_em(&self) -> f32 {
            1_000.0
        }

        fn bounds(&self) -> Bounds {
            Bounds::new(100.0, 100.0, 900.0, 900.0)
        }

        fn emit(&self, sink: &mut OutlineSink<'_>) -> Result<(), Self::Error> {
            let top = 100.0 + self.thickness;
            sink.move_to(100.0, 100.0);
            sink.line_to(100.0, top);
            sink.line_to(900.0, top);
            sink.line_to(900.0, 100.0);
            sink.close();
            let bottom = top + self.thickness;
            sink.move_to(100.0, bottom);
            sink.line_to(100.0, 900.0);
            sink.line_to(900.0, 900.0);
            sink.line_to(900.0, bottom);
            sink.close();
            Ok(())
        }
    }

    /// The width of the narrowest feature the field for `outline` does not hold, framed so
    /// that its 800-unit bounds span `texels` texels.
    fn unresolved(outline: &impl OutlineSource<Error = Infallible>, texels: usize) -> Option<f32> {
        let region = AtlasRegion {
            inner_width: texels,
            inner_height: texels,
            padding_x: 4,
            padding_y: 4,
        };
        let transform = MtsdfTransform::new(outline.bounds(), 200.0).expect("transform");
        let mut generator = MtsdfGenerator::default();
        let mut outline = generator.read_outline(outline).expect("outline");
        outline
            .generate_mtsdf_with_transform(region, transform)
            .expect("MTSDF");
        outline.unresolved_feature(region, transform)
    }

    /// A bar along the bottom of the frame with a square above it, the bar's long sides cut into
    /// `pieces` edges each.
    struct BarAndSquare {
        thickness: f32,
        gap: f32,
        pieces: usize,
    }

    impl OutlineSource for BarAndSquare {
        type Error = Infallible;

        fn units_per_em(&self) -> f32 {
            1_000.0
        }

        fn bounds(&self) -> Bounds {
            Bounds::new(100.0, 100.0, 900.0, 900.0)
        }

        fn emit(&self, sink: &mut OutlineSink<'_>) -> Result<(), Self::Error> {
            let top = 100.0 + self.thickness;
            let piece = 800.0 / self.pieces as f32;
            sink.move_to(100.0, 100.0);
            sink.line_to(100.0, top);
            for index in 1..=self.pieces {
                sink.line_to(100.0 + piece * index as f32, top);
            }
            sink.line_to(900.0, 100.0);
            for index in (1..self.pieces).rev() {
                sink.line_to(100.0 + piece * index as f32, 100.0);
            }
            sink.close();
            let bottom = top + self.gap;
            sink.move_to(100.0, bottom);
            sink.line_to(100.0, 900.0);
            sink.line_to(900.0, 900.0);
            sink.line_to(900.0, bottom);
            sink.close();
            Ok(())
        }
    }

    #[test]
    fn a_dropped_hairline_is_found_whatever_edges_it_is_made_of() {
        // Forty edges of 0.8 texel along each side of a bar 0.4 texel thick.
        let segmented = BarAndSquare {
            thickness: 10.0,
            gap: 10.0,
            pieces: 40,
        };
        let narrowest = unresolved(&segmented, 32).expect("a dropped hairline");
        assert!((narrowest - 0.4).abs() < 0.01, "{narrowest}");
    }

    #[test]
    fn a_hairline_an_eighth_of_a_texel_thick_is_found_and_a_thinner_one_is_left() {
        let hairline = |thickness| BarAndSquare {
            thickness,
            gap: 24.0,
            pieces: 1,
        };
        let narrowest = unresolved(&hairline(4.0), 32).expect("a dropped hairline");
        assert!((narrowest - 0.16).abs() < 0.005, "{narrowest}");
        assert_eq!(unresolved(&hairline(1.0), 32), None);
    }

    #[test]
    fn a_width_is_the_stroke_or_the_gap_and_not_a_mix_of_the_two() {
        // A bar 0.4 texel thick and a gap of 0.16 texel beside it.
        let crowded = BarAndSquare {
            thickness: 10.0,
            gap: 4.0,
            pieces: 1,
        };
        let narrowest = unresolved(&crowded, 32).expect("a dropped feature");
        assert!(
            (narrowest - 0.4).abs() < 0.01 || (narrowest - 0.16).abs() < 0.01,
            "{narrowest}"
        );
    }

    #[test]
    fn a_stroke_under_a_texel_that_the_field_drops_is_reported_with_its_width() {
        // 25 font units to the texel: the square's 800-unit sides are 32 texels.
        assert_eq!(unresolved(&Square, 32), None);
        assert_eq!(unresolved(&BarBesideSquare { thickness: 50.0 }, 32), None);

        // A bar 0.4 texel thick lying between two rows of texel centres is not drawn at all.
        let hairline = BarBesideSquare { thickness: 10.0 };
        let narrowest = unresolved(&hairline, 32).expect("a dropped hairline");
        assert!((narrowest - 0.4).abs() < 0.01, "{narrowest}");
        // Baked two and a half times larger the bar is a texel thick and is drawn.
        assert_eq!(unresolved(&hairline, 80), None);
    }

    /// Two contours along quadratics between the same ends whose controls are a thousandth
    /// of a unit apart: they overlap, and are nowhere far enough apart to be followed.
    struct CurvesAHairApart;

    impl OutlineSource for CurvesAHairApart {
        type Error = Infallible;

        fn units_per_em(&self) -> f32 {
            1_000.0
        }

        fn bounds(&self) -> Bounds {
            Bounds::new(0.0, 0.0, 600.0, 400.0)
        }

        fn emit(&self, sink: &mut OutlineSink<'_>) -> Result<(), Self::Error> {
            sink.move_to(0.0, 0.0);
            sink.quad_to(400.0, 0.0, 400.0, 400.0);
            sink.line_to(0.0, 400.0);
            sink.close();
            sink.move_to(0.0, 0.0);
            sink.quad_to(400.0, 0.001, 400.0, 400.0);
            sink.line_to(600.0, 400.0);
            sink.line_to(600.0, 0.0);
            sink.close();
            Ok(())
        }
    }

    #[test]
    fn an_outline_whose_overlap_cannot_be_followed_says_so() {
        let mut generator = MtsdfGenerator::default();
        assert!(
            generator
                .read_outline(&Square)
                .expect("square")
                .bounds_its_fill()
        );
        assert!(
            !generator
                .read_outline(&CurvesAHairApart)
                .expect("outline")
                .bounds_its_fill()
        );
    }

    #[test]
    fn invalid_regions_are_typed_errors() {
        let mut generator = MtsdfGenerator::default();
        let mut outline = generator.read_outline(&Square).expect("square");
        assert_eq!(
            outline.generate_mtsdf(AtlasRegion {
                inner_width: 0,
                ..REGION
            }),
            Err(GenerateError::InvalidRegion)
        );
    }

    #[test]
    fn fixed_transform_preserves_scale_and_rejects_clipping() {
        let mut generator = MtsdfGenerator::default();
        let baseline = generator
            .read_outline(&Square)
            .expect("square")
            .generate_mtsdf(REGION)
            .expect("baseline")
            .to_vec();
        let equivalent = generator
            .read_outline(&Square)
            .expect("square")
            .generate_mtsdf_with_transform(
                REGION,
                MtsdfTransform::new(Square.bounds(), Square.units_per_em()).expect("transform"),
            )
            .expect("equivalent")
            .to_vec();
        assert_eq!(baseline, equivalent);

        let clipped = MtsdfTransform::new(Bounds::new(200.0, 200.0, 800.0, 800.0), 125.0)
            .expect("finite transform");
        assert_eq!(
            generator
                .read_outline(&Square)
                .expect("square")
                .generate_mtsdf_with_transform(REGION, clipped),
            Err(GenerateError::InvalidTransform)
        );
    }

    #[test]
    fn corner_and_output_scratch_are_reused_between_glyphs() {
        let mut generator = MtsdfGenerator::default();
        generator
            .read_outline(&Square)
            .expect("first square")
            .generate_mtsdf(REGION)
            .expect("first MTSDF");
        let first_capacities = (
            generator.scratch.corners.capacity(),
            generator.scratch.output.capacity(),
        );
        generator
            .read_outline(&Square)
            .expect("second square")
            .generate_mtsdf(REGION)
            .expect("second MTSDF");
        assert!(first_capacities.0 > 0);
        assert!(first_capacities.1 > 0);
        assert_eq!(
            first_capacities,
            (
                generator.scratch.corners.capacity(),
                generator.scratch.output.capacity(),
            )
        );
    }
}
