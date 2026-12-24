//! Unhinted glyph outlines at the default instance, decoded from the `glyf`/`loca` or `CFF ` table
//! a bake keeps in its outline SFNT. The font baker links this crate and exports the decoder to
//! the runtime, which decodes every glyph when an outline font loads.
//!
//! TrueType glyphs follow Skrifa's FreeType-style unscaled loader, so both draw the same segments:
//! 26.6 fixed-point points, 16.16 fixed-point composite transforms applied before matched-point
//! anchors, and FreeType's rules for off-curve contour starts. Like FreeType, and unlike Skrifa, an
//! anchor that names a point not yet placed is refused. A glyph nests composites at most 32 levels
//! deep and places at most 65,535 components and 65,535 points. CFF glyphs use read-fonts'
//! charstring evaluator. [`draw_glyph`] emits the raw segments, and
//! [`GlyphOutline`] turns them into the closed quadratic contours `outlineAt()` returns.

#![no_std]

extern crate alloc;

use alloc::vec::Vec;
use pmndrs_glyph_slug_core::{
    Cubic, DEFAULT_CUBIC_SUBDIVISIONS, MAX_CUBIC_SUBDIVISIONS, Point, Quadratic,
    cubic_to_quadratics_into,
};
use read_fonts::{
    FontRef, TableProvider,
    model::pen::OutlinePen,
    ps::cff::CffFontRef,
    tables::{
        glyf::{
            Anchor, CompositeGlyph, CompositeGlyphFlags, Glyf, Glyph, PointCoord, PointFlags,
            SimpleGlyph,
        },
        loca::Loca,
    },
    types::{F26Dot6, Fixed, GlyphId, Point as FontPoint, Tag},
};

/// The outline SFNT or one of its glyphs could not be drawn.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OutlineError {
    /// The bytes are not an SFNT with `head`, `maxp`, and a `glyf`/`loca` or `CFF ` outline table.
    InvalidFont,
    /// The glyph ID is outside the font, or its outline data is malformed.
    InvalidGlyph,
    /// Allocation failed while decoding.
    OutOfMemory,
}

/// Draws one glyph's raw segments to `pen`: lines, quadratics, and cubics in font units, y up.
pub fn draw_glyph(
    font: &[u8],
    glyph_id: u32,
    pen: &mut impl OutlinePen,
) -> Result<(), OutlineError> {
    let font = FontRef::new(font).map_err(|_| OutlineError::InvalidFont)?;
    let glyph_count = font
        .maxp()
        .map_err(|_| OutlineError::InvalidFont)?
        .num_glyphs();
    if glyph_id >= u32::from(glyph_count) {
        return Err(OutlineError::InvalidGlyph);
    }
    let glyph_id = GlyphId::new(glyph_id);
    if let (Ok(glyf), Ok(loca)) = (font.glyf(), font.loca(None)) {
        let mut loader = GlyfLoader {
            glyf,
            loca,
            points: Vec::new(),
            flags: Vec::new(),
            contour_last_points: Vec::new(),
            components: 0,
        };
        loader.load(glyph_id, 0)?;
        return loader.to_path(pen);
    }
    let cff = font
        .table_data(Tag::new(b"CFF "))
        .ok_or(OutlineError::InvalidFont)?;
    let upem = font
        .head()
        .map_err(|_| OutlineError::InvalidFont)?
        .units_per_em();
    let cff = CffFontRef::new_cff(cff.as_bytes(), 0, Some(i32::from(upem)))
        .map_err(|_| OutlineError::InvalidFont)?;
    let subfont = cff
        .subfont(cff.subfont_index(glyph_id).unwrap_or(0), &[])
        .map_err(|_| OutlineError::InvalidGlyph)?;
    cff.draw(&subfont, glyph_id, &[], None, pen)
        .map_err(|_| OutlineError::InvalidGlyph)?;
    Ok(())
}

struct GlyfLoader<'a> {
    glyf: Glyf<'a>,
    loca: Loca<'a>,
    points: Vec<FontPoint<F26Dot6>>,
    flags: Vec<PointFlags>,
    contour_last_points: Vec<usize>,
    components: usize,
}

impl GlyfLoader<'_> {
    fn load(&mut self, glyph_id: GlyphId, depth: usize) -> Result<(), OutlineError> {
        self.components += 1;
        if depth > 32 || self.components > 0xFFFF {
            return Err(OutlineError::InvalidGlyph);
        }
        match self
            .loca
            .get_glyf(glyph_id, &self.glyf)
            .map_err(|_| OutlineError::InvalidGlyph)?
        {
            None => Ok(()),
            Some(Glyph::Simple(glyph)) => self.load_simple(&glyph),
            Some(Glyph::Composite(glyph)) => self.load_composite(&glyph, depth),
        }
    }

    fn load_simple(&mut self, glyph: &SimpleGlyph<'_>) -> Result<(), OutlineError> {
        let start = self.points.len();
        let count = glyph.num_points();
        let ends = glyph.end_pts_of_contours();
        if start + count > 0xFFFF {
            return Err(OutlineError::InvalidGlyph);
        }
        self.points
            .try_reserve(count)
            .map_err(|_| OutlineError::OutOfMemory)?;
        self.flags
            .try_reserve(count)
            .map_err(|_| OutlineError::OutOfMemory)?;
        self.contour_last_points
            .try_reserve(ends.len())
            .map_err(|_| OutlineError::OutOfMemory)?;
        self.points.resize(start + count, FontPoint::default());
        self.flags.resize(start + count, PointFlags::default());
        glyph
            .read_points_fast(&mut self.points[start..], &mut self.flags[start..])
            .map_err(|_| OutlineError::InvalidGlyph)?;
        let mut previous = 0;
        for end in ends {
            let end = end.get();
            if end < previous {
                return Err(OutlineError::InvalidGlyph);
            }
            previous = end;
            self.contour_last_points.push(start + usize::from(end));
        }
        Ok(())
    }

    fn load_composite(
        &mut self,
        glyph: &CompositeGlyph<'_>,
        depth: usize,
    ) -> Result<(), OutlineError> {
        let glyph_start = self.points.len();
        for component in glyph.components() {
            let start = self.points.len();
            self.load(component.glyph.into(), depth + 1)?;
            let end = self.points.len();
            let matrix = component.transform;
            let [xx, yx, xy, yy] = [matrix.xx, matrix.yx, matrix.xy, matrix.yy]
                .map(|value| Fixed::from_bits(i32::from(value.to_bits()) * 4));
            let has_transform = component.flags.intersects(
                CompositeGlyphFlags::WE_HAVE_A_SCALE
                    | CompositeGlyphFlags::WE_HAVE_AN_X_AND_Y_SCALE
                    | CompositeGlyphFlags::WE_HAVE_A_TWO_BY_TWO,
            );
            if has_transform {
                for point in &mut self.points[start..end] {
                    let (x, y) = (
                        Fixed::from_bits(point.x.to_i32()),
                        Fixed::from_bits(point.y.to_i32()),
                    );
                    *point = FontPoint::new(
                        F26Dot6::from_i32((x * xx + y * xy).to_bits()),
                        F26Dot6::from_i32((x * yx + y * yy).to_bits()),
                    );
                }
            }
            let offset = match component.anchor {
                Anchor::Offset { x, y } => {
                    let (mut x, mut y) = (i32::from(x), i32::from(y));
                    let offset_flags = CompositeGlyphFlags::SCALED_COMPONENT_OFFSET
                        | CompositeGlyphFlags::UNSCALED_COMPONENT_OFFSET;
                    if has_transform
                        && component.flags & offset_flags
                            == CompositeGlyphFlags::SCALED_COMPONENT_OFFSET
                    {
                        x = (Fixed::from_bits(x) * freetype_hypot(xx, xy)).to_bits();
                        y = (Fixed::from_bits(y) * freetype_hypot(yy, yx)).to_bits();
                    }
                    FontPoint::new(F26Dot6::from_i32(x), F26Dot6::from_i32(y))
                }
                Anchor::Point { base, component } => {
                    let base = self.points[glyph_start..start]
                        .get(usize::from(base))
                        .ok_or(OutlineError::InvalidGlyph)?;
                    let component = self.points[start..end]
                        .get(usize::from(component))
                        .ok_or(OutlineError::InvalidGlyph)?;
                    *base - *component
                }
            };
            for point in &mut self.points[start..end] {
                *point += offset;
            }
        }
        Ok(())
    }

    fn to_path(&self, pen: &mut impl OutlinePen) -> Result<(), OutlineError> {
        let mut start = 0;
        for &end in &self.contour_last_points {
            if end < start || end >= self.points.len() {
                return Err(OutlineError::InvalidGlyph);
            }
            let points = &self.points[start..=end];
            let flags = &self.flags[start..=end];
            start = end + 1;
            let contour = points
                .iter()
                .zip(flags)
                .map(|(point, flags)| (*point, *flags));
            contour_to_path(contour, pen)?;
        }
        Ok(())
    }
}

fn freetype_hypot(a: Fixed, b: Fixed) -> Fixed {
    let (a, b) = (a.to_bits().abs(), b.to_bits().abs());
    Fixed::from_bits(if a > b {
        a + ((3 * b) >> 3)
    } else {
        b + ((3 * a) >> 3)
    })
}

fn contour_to_path<C: PointCoord>(
    mut contour: impl ExactSizeIterator<Item = (FontPoint<C>, PointFlags)> + Clone,
    pen: &mut impl OutlinePen,
) -> Result<(), OutlineError> {
    let (Some(first), Some(last)) = (contour.clone().next(), contour.clone().last()) else {
        return Ok(());
    };
    if first.1.is_off_curve_cubic() {
        return Err(OutlineError::InvalidGlyph);
    }
    let count = contour.len();
    let mut omit_last = false;
    let start = if first.1.is_off_curve_quad() {
        if last.1.is_on_curve() {
            omit_last = true;
            last.0
        } else {
            midpoint(last.0, first.0)
        }
    } else {
        contour.next();
        first.0
    };
    pen.move_to(start.x.to_f32(), start.y.to_f32());
    let mut pending = Pending::Empty;
    let remaining = if omit_last { count - 1 } else { contour.len() };
    for point in contour.take(remaining) {
        pending.emit(point, pen)?;
    }
    if !matches!(pending, Pending::Empty) {
        pending.emit((start, PointFlags::on_curve()), pen)?;
    }
    pen.close();
    Ok(())
}

fn midpoint<C: PointCoord>(a: FontPoint<C>, b: FontPoint<C>) -> FontPoint<C> {
    FontPoint::new(a.x.midpoint(b.x), a.y.midpoint(b.y))
}

#[derive(Clone, Copy)]
enum Pending<C> {
    Empty,
    Quad(FontPoint<C>),
    Cubic(FontPoint<C>),
    TwoCubics(FontPoint<C>, FontPoint<C>),
}

impl<C: PointCoord> Pending<C> {
    fn emit(
        &mut self,
        (point, flags): (FontPoint<C>, PointFlags),
        pen: &mut impl OutlinePen,
    ) -> Result<(), OutlineError> {
        let f = |point: FontPoint<C>| (point.x.to_f32(), point.y.to_f32());
        *self = match *self {
            Self::Empty if flags.is_off_curve_quad() => Self::Quad(point),
            Self::Empty if flags.is_off_curve_cubic() => Self::Cubic(point),
            Self::Empty => {
                let (x, y) = f(point);
                pen.line_to(x, y);
                Self::Empty
            }
            Self::Quad(control) if flags.is_off_curve_quad() => {
                let ((cx, cy), (x, y)) = (f(control), f(midpoint(control, point)));
                pen.quad_to(cx, cy, x, y);
                Self::Quad(point)
            }
            Self::Quad(_) if flags.is_off_curve_cubic() => return Err(OutlineError::InvalidGlyph),
            Self::Quad(control) => {
                let ((cx, cy), (x, y)) = (f(control), f(point));
                pen.quad_to(cx, cy, x, y);
                Self::Empty
            }
            Self::Cubic(first) if flags.is_off_curve_cubic() => Self::TwoCubics(first, point),
            Self::Cubic(_) => return Err(OutlineError::InvalidGlyph),
            Self::TwoCubics(..) if flags.is_off_curve_quad() => {
                return Err(OutlineError::InvalidGlyph);
            }
            Self::TwoCubics(first, second) if flags.is_off_curve_cubic() => {
                let ((ax, ay), (bx, by), (x, y)) =
                    (f(first), f(second), f(midpoint(second, point)));
                pen.curve_to(ax, ay, bx, by, x, y);
                Self::Cubic(point)
            }
            Self::TwoCubics(first, second) => {
                let ((ax, ay), (bx, by), (x, y)) = (f(first), f(second), f(point));
                pen.curve_to(ax, ay, bx, by, x, y);
                Self::Empty
            }
        };
        Ok(())
    }
}

/// One glyph as closed quadratic contours in em units, y down, reused across calls.
///
/// Points are endpoint-shared: a contour of `n` segments holds `2n + 1` points, `start, control,
/// end, control, end, ...`, and its last point repeats its first, so segment `s` of contour `c` uses
/// points `2s + c`, `2s + c + 1`, and `2s + c + 2`. A line becomes the quadratic whose control is its
/// midpoint and is flagged in [`GlyphOutline::segment_lines`]; a cubic becomes Slug's
/// [`DEFAULT_CUBIC_SUBDIVISIONS`] (four) equal-parameter quadratics, within about 1.15 font units of
/// the cubic on the CFF fixtures. Coordinates are font units divided by `unitsPerEm` with y negated,
/// so the origin is the glyph's pen position on the baseline.
#[derive(Default)]
pub struct GlyphOutline {
    points: Vec<Point>,
    contour_ends: Vec<u32>,
    segment_lines: Vec<u8>,
    open_contour: Option<OpenContour>,
    failure: Option<OutlineError>,
}

#[derive(Clone, Copy)]
struct OpenContour {
    first_point: usize,
    first_segment: usize,
}

impl GlyphOutline {
    /// Replaces the contents with one glyph of `font`.
    pub fn decode(&mut self, font: &[u8], glyph_id: u32) -> Result<(), OutlineError> {
        self.points.clear();
        self.contour_ends.clear();
        self.segment_lines.clear();
        self.open_contour = None;
        self.failure = None;
        let units_per_em = FontRef::new(font)
            .and_then(|font| font.head())
            .map_err(|_| OutlineError::InvalidFont)?
            .units_per_em();
        if units_per_em == 0 {
            return Err(OutlineError::InvalidFont);
        }
        let drawn = draw_glyph(font, glyph_id, self);
        if self.open_contour.is_some() {
            self.close();
        }
        drawn?;
        if let Some(error) = self.failure.take() {
            return Err(error);
        }
        let units_per_em = f32::from(units_per_em);
        for point in &mut self.points {
            // `0.0 - y` keeps a baseline point at +0 rather than -0.
            *point = Point::new(point.x / units_per_em, (0.0 - point.y) / units_per_em);
        }
        Ok(())
    }

    /// Replaces `out` with the little-endian words the host reads: contour count, segment count,
    /// each contour's exclusive end segment, every point as `f32` `x, y`, then one byte per segment
    /// (`1` for a line) padded to a whole word. The point count is `2 * segments + contours`.
    pub fn encode(&self, out: &mut Vec<u32>) -> Result<(), OutlineError> {
        let contours =
            u32::try_from(self.contour_ends.len()).map_err(|_| OutlineError::OutOfMemory)?;
        let segments =
            u32::try_from(self.segment_lines.len()).map_err(|_| OutlineError::OutOfMemory)?;
        let line_words = self.segment_lines.len().div_ceil(4);
        let length = 2 + self.contour_ends.len() + self.points.len() * 2 + line_words;
        out.clear();
        out.try_reserve_exact(length)
            .map_err(|_| OutlineError::OutOfMemory)?;
        out.extend_from_slice(&[contours, segments]);
        out.extend_from_slice(&self.contour_ends);
        for point in &self.points {
            out.extend_from_slice(&[point.x.to_bits(), point.y.to_bits()]);
        }
        for lines in self.segment_lines.chunks(4) {
            let mut word = [0; 4];
            word[..lines.len()].copy_from_slice(lines);
            out.push(u32::from_le_bytes(word));
        }
        Ok(())
    }

    /// Endpoint-shared points, `2 * segments + contours` of them.
    pub fn points(&self) -> &[Point] {
        &self.points
    }

    /// Exclusive end of each contour, as a segment index.
    pub fn contour_ends(&self) -> &[u32] {
        &self.contour_ends
    }

    /// One entry per segment: `1` for a line, `0` for a quadratic.
    pub fn segment_lines(&self) -> &[u8] {
        &self.segment_lines
    }

    fn current(&mut self) -> Option<Point> {
        if self.open_contour.is_none() {
            self.fail(OutlineError::InvalidGlyph);
            return None;
        }
        self.points.last().copied()
    }

    fn push_point(&mut self, point: Point) {
        if self.failure.is_some() {
            return;
        }
        if !is_finite(point) {
            self.fail(OutlineError::InvalidGlyph);
        } else if self.points.try_reserve(1).is_err() {
            self.fail(OutlineError::OutOfMemory);
        } else {
            self.points.push(point);
        }
    }

    /// Appends one segment from the current point through `control` to `end`.
    fn push_segment(&mut self, control: Point, end: Point, line: bool) {
        if self.failure.is_some() {
            return;
        }
        if !is_finite(control) || !is_finite(end) {
            self.fail(OutlineError::InvalidGlyph);
        } else if self.points.try_reserve(2).is_err() || self.segment_lines.try_reserve(1).is_err()
        {
            self.fail(OutlineError::OutOfMemory);
        } else {
            self.points.extend_from_slice(&[control, end]);
            self.segment_lines.push(u8::from(line));
        }
    }

    fn fail(&mut self, error: OutlineError) {
        self.failure.get_or_insert(error);
    }
}

impl OutlinePen for GlyphOutline {
    fn move_to(&mut self, x: f32, y: f32) {
        if self.open_contour.is_some() {
            self.close();
        }
        self.open_contour = Some(OpenContour {
            first_point: self.points.len(),
            first_segment: self.segment_lines.len(),
        });
        self.push_point(Point::new(x, y));
    }

    fn line_to(&mut self, x: f32, y: f32) {
        let Some(start) = self.current() else { return };
        let end = Point::new(x, y);
        self.push_segment(line_control(start, end), end, true);
    }

    fn quad_to(&mut self, control_x: f32, control_y: f32, x: f32, y: f32) {
        if self.current().is_none() {
            return;
        }
        self.push_segment(Point::new(control_x, control_y), Point::new(x, y), false);
    }

    fn curve_to(
        &mut self,
        first_x: f32,
        first_y: f32,
        second_x: f32,
        second_y: f32,
        x: f32,
        y: f32,
    ) {
        let Some(start) = self.current() else { return };
        let mut quadratics = [Quadratic {
            p0: start,
            p1: start,
            p2: start,
        }; MAX_CUBIC_SUBDIVISIONS];
        let count = cubic_to_quadratics_into(
            Cubic {
                p0: start,
                p1: Point::new(first_x, first_y),
                p2: Point::new(second_x, second_y),
                p3: Point::new(x, y),
            },
            DEFAULT_CUBIC_SUBDIVISIONS,
            &mut quadratics,
        );
        for quadratic in &quadratics[..count] {
            self.push_segment(quadratic.p1, quadratic.p2, false);
        }
    }

    fn close(&mut self) {
        let Some(open) = self.open_contour.take() else {
            self.fail(OutlineError::InvalidGlyph);
            return;
        };
        if self.failure.is_some() {
            return;
        }
        let first = self.points[open.first_point];
        let last = self.points[self.points.len() - 1];
        if last != first {
            self.push_segment(line_control(last, first), first, true);
        }
        if self.segment_lines.len() == open.first_segment {
            // A contour without a segment is a lone move; dropping its point keeps every contour at
            // `2n + 1` points.
            self.points.truncate(open.first_point);
            return;
        }
        match u32::try_from(self.segment_lines.len()) {
            Ok(end) if self.contour_ends.try_reserve(1).is_ok() => self.contour_ends.push(end),
            Ok(_) | Err(_) => self.fail(OutlineError::OutOfMemory),
        }
    }
}

fn is_finite(point: Point) -> bool {
    point.x.is_finite() && point.y.is_finite()
}

fn line_control(start: Point, end: Point) -> Point {
    Point::new((start.x + end.x) * 0.5, (start.y + end.y) * 0.5)
}

// TrueType features no bundled font carries, or that only a hostile one does: a sheared composite with a scaled
// offset, unevenly scaled composites, a one-point contour, and composites that nest or multiply without end.
// Cubic `glyf` points are not here: without `spec_next`, `read-fonts` reads them as quadratic.
#[cfg(test)]
mod tests {
    use alloc::{format, string::String, vec, vec::Vec};

    use super::*;

    const ON: u8 = 0x01;

    fn words(values: &[i32]) -> Vec<u8> {
        values
            .iter()
            .flat_map(|value| (*value as u16).to_be_bytes())
            .collect()
    }

    /// A one-contour simple glyph: every coordinate is a 16-bit delta.
    fn contour(points: &[(u8, i32, i32)]) -> Vec<u8> {
        let mut bytes = words(&[1, 0, 0, 0, 0, points.len() as i32 - 1, 0]);
        bytes.extend(points.iter().map(|point| point.0));
        for axis in [|p: &(u8, i32, i32)| p.1, |p: &(u8, i32, i32)| p.2] {
            let mut previous = 0;
            for point in points {
                bytes.extend(words(&[axis(point) - previous]));
                previous = axis(point);
            }
        }
        bytes
    }

    /// A font holding only the tables the decoder reads.
    fn font(glyphs: &[Vec<u8>]) -> Vec<u8> {
        let mut glyf = Vec::new();
        let mut loca = vec![0_u8; 2];
        for glyph in glyphs {
            glyf.extend_from_slice(glyph);
            glyf.resize(glyf.len().next_multiple_of(2), 0);
            loca.extend(words(&[glyf.len() as i32 / 2]));
        }
        let mut head = vec![0_u8; 54];
        head[18..20].copy_from_slice(&1000_u16.to_be_bytes());
        let mut maxp = 0x5000_u32.to_be_bytes().to_vec();
        maxp.extend(words(&[glyphs.len() as i32]));
        let tables = [
            (b"glyf", glyf),
            (b"head", head),
            (b"loca", loca),
            (b"maxp", maxp),
        ];
        let mut bytes = words(&[1, 0, tables.len() as i32, 0, 0, 0]);
        let mut offset = 12 + 16 * tables.len();
        for (tag, table) in &tables {
            bytes.extend_from_slice(*tag);
            for value in [0, offset, table.len()] {
                bytes.extend((value as u32).to_be_bytes());
            }
            offset += table.len().next_multiple_of(4);
        }
        for (_, table) in tables {
            bytes.extend(table);
            bytes.resize(bytes.len().next_multiple_of(4), 0);
        }
        bytes
    }

    #[derive(Default)]
    struct Segments(Vec<String>);

    impl OutlinePen for Segments {
        fn move_to(&mut self, x: f32, y: f32) {
            self.0.push(format!("M {x} {y}"));
        }
        fn line_to(&mut self, x: f32, y: f32) {
            self.0.push(format!("L {x} {y}"));
        }
        fn quad_to(&mut self, cx: f32, cy: f32, x: f32, y: f32) {
            self.0.push(format!("Q {cx} {cy} {x} {y}"));
        }
        fn curve_to(&mut self, ax: f32, ay: f32, bx: f32, by: f32, x: f32, y: f32) {
            self.0.push(format!("C {ax} {ay} {bx} {by} {x} {y}"));
        }
        fn close(&mut self) {
            self.0.push("Z".into());
        }
    }

    fn draw(font: &[u8], glyph_id: u32) -> Result<Vec<String>, OutlineError> {
        let mut segments = Segments::default();
        draw_glyph(font, glyph_id, &mut segments)?;
        Ok(segments.0)
    }

    #[test]
    fn draws_composites_and_lone_points_and_refuses_endless_ones() {
        // Words, offsets, a 2x2 matrix that shears x by half of y, and an offset scaled with it.
        let sheared = words(&[-1, 0, 0, 0, 0, 0x0883, 0, 16, 32, 0x4000, 0, 0x2000, 0x4000]);
        let itself = words(&[-1, 0, 0, 0, 0, 0x0003, 2, 0, 0]);
        let mut glyphs = vec![
            contour(&[(ON, 0, 0), (ON, 100, 0), (ON, 0, 200)]),
            sheared,
            itself,
            contour(&[(ON, 5, 7)]),
        ];
        // The same triangle halved by one scale, then by an x scale alone.
        let scaled = glyphs.len() as u32;
        glyphs.push(words(&[-1, 0, 0, 0, 0, 0x000b, 0, 0, 0, 0x2000]));
        glyphs.push(words(&[-1, 0, 0, 0, 0, 0x0043, 0, 0, 0, 0x2000, 0x4000]));
        // Sixteen composites, each placing the next twice, over an empty leaf: 131,071 components.
        let doubling = glyphs.len() as i32;
        for next in doubling + 1..=doubling + 16 {
            glyphs.push(words(&[
                -1, 0, 0, 0, 0, 0x0023, next, 0, 0, 0x0003, next, 0, 0,
            ]));
        }
        glyphs.push(Vec::new());
        let font = font(&glyphs);
        // FreeType scales the x offset by 1.1875, its estimate of the matrix column's length.
        assert_eq!(
            draw(&font, 1).unwrap(),
            ["M 19 32", "L 119 32", "L 119 232", "Z"]
        );
        assert_eq!(draw(&font, 2), Err(OutlineError::InvalidGlyph));
        assert_eq!(
            draw(&font, doubling as u32),
            Err(OutlineError::InvalidGlyph)
        );
        assert_eq!(draw(&font, 3).unwrap(), ["M 5 7", "Z"]);
        assert_eq!(
            draw(&font, scaled).unwrap(),
            ["M 0 0", "L 50 0", "L 0 100", "Z"]
        );
        assert_eq!(
            draw(&font, scaled + 1).unwrap(),
            ["M 0 0", "L 50 0", "L 0 200", "Z"]
        );
    }
}
