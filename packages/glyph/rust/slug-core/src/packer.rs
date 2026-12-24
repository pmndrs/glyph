//! Exact serialization of Slug V0 curve, header, reference, and glyph data.

use alloc::vec::Vec;

use crate::{Band, GlyphGeometry, Point};

pub const ABSENT_PAGE: u16 = 0xffff;
pub const DEFAULT_CURVE_WIDTH: u16 = 4096;
pub const DEFAULT_PAGE_CURVE_ROWS: u16 = 2048;
pub const SLUG_GLYPH_RECORD_STRIDE: usize = 40;
const HALF_FLOAT_MAX: f32 = 65_504.0;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PackerConfig {
    pub curve_width: u16,
    pub page_curve_rows: u16,
    pub header_width: u16,
    pub reference_width: u16,
}

impl Default for PackerConfig {
    fn default() -> Self {
        Self {
            curve_width: DEFAULT_CURVE_WIDTH,
            page_curve_rows: DEFAULT_PAGE_CURVE_ROWS,
            header_width: DEFAULT_CURVE_WIDTH,
            reference_width: DEFAULT_CURVE_WIDTH,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub enum GlyphForPacking<'a> {
    Missing,
    Present {
        plane_bounds: [i16; 4],
        geometry: &'a GlyphGeometry,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PackError {
    Allocation,
    ArithmeticOverflow,
    CoordinateOutOfRange,
    InvalidConfiguration,
    InvalidContour,
    InvalidCurveReference,
    GlyphTooLarge,
    TooManyPages,
    U16Overflow,
    U32Overflow,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(C)]
pub struct SlugGlyphRecord {
    pub plane_left: i16,
    pub plane_bottom: i16,
    pub plane_right: i16,
    pub plane_top: i16,
    pub page: u16,
    pub horizontal_band_count: u16,
    pub vertical_band_count: u16,
    pub flags: u16,
    pub curve_base_texel: u32,
    pub curve_span_texels: u32,
    pub horizontal_header_base: u32,
    pub vertical_header_base: u32,
    pub curve_reference_base: u32,
    pub curve_reference_count: u32,
}

impl SlugGlyphRecord {
    pub const ABSENT: Self = Self {
        plane_left: 0,
        plane_bottom: 0,
        plane_right: 0,
        plane_top: 0,
        page: ABSENT_PAGE,
        horizontal_band_count: 0,
        vertical_band_count: 0,
        flags: 0,
        curve_base_texel: 0,
        curve_span_texels: 0,
        horizontal_header_base: 0,
        vertical_header_base: 0,
        curve_reference_base: 0,
        curve_reference_count: 0,
    };

    fn write_le(self, output: &mut [u8]) {
        write_i16(output, 0, self.plane_left);
        write_i16(output, 2, self.plane_bottom);
        write_i16(output, 4, self.plane_right);
        write_i16(output, 6, self.plane_top);
        write_u16(output, 8, self.page);
        write_u16(output, 10, self.horizontal_band_count);
        write_u16(output, 12, self.vertical_band_count);
        write_u16(output, 14, self.flags);
        write_u32(output, 16, self.curve_base_texel);
        write_u32(output, 20, self.curve_span_texels);
        write_u32(output, 24, self.horizontal_header_base);
        write_u32(output, 28, self.vertical_header_base);
        write_u32(output, 32, self.curve_reference_base);
        write_u32(output, 36, self.curve_reference_count);
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SlugPageMetadata {
    pub curve_width: u16,
    pub curve_height: u16,
    pub header_count: u32,
    pub header_width: u16,
    pub header_height: u16,
    pub reference_count: u32,
    pub reference_width: u16,
    pub reference_height: u16,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SlugPage {
    pub metadata: SlugPageMetadata,
    /// RGBA16F texels in little-endian channel order.
    pub curve_bytes: Vec<u8>,
    /// R32UI texels in little-endian order, including zero grid padding.
    pub header_bytes: Vec<u8>,
    /// R16UI texels in little-endian order, including zero grid padding.
    pub reference_bytes: Vec<u8>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PackedSlug {
    pub records: Vec<SlugGlyphRecord>,
    pub record_bytes: Vec<u8>,
    pub pages: Vec<SlugPage>,
}

struct BandPlan {
    offsets: Vec<u16>,
    emit: Vec<bool>,
    reference_count: usize,
}

/// Pack dense font-local glyph slots into glyph-safe Slug V0 pages.
pub fn pack_glyphs(
    glyphs: &[GlyphForPacking<'_>],
    config: PackerConfig,
) -> Result<PackedSlug, PackError> {
    validate_config(config)?;
    let mut records = Vec::new();
    records
        .try_reserve_exact(glyphs.len())
        .map_err(|_| PackError::Allocation)?;
    records.resize(glyphs.len(), SlugGlyphRecord::ABSENT);

    let mut groups = Vec::<Vec<usize>>::new();
    groups
        .try_reserve(glyphs.len().min(16))
        .map_err(|_| PackError::Allocation)?;
    let mut current = Vec::new();
    current
        .try_reserve(glyphs.len())
        .map_err(|_| PackError::Allocation)?;
    let mut current_texels = 0_usize;
    let page_capacity = usize::from(config.curve_width)
        .checked_mul(usize::from(config.page_curve_rows))
        .ok_or(PackError::ArithmeticOverflow)?;

    for (glyph_index, glyph) in glyphs.iter().enumerate() {
        let GlyphForPacking::Present { geometry, .. } = glyph else {
            continue;
        };
        let estimate = estimate_curve_texels(geometry)?;
        if estimate > page_capacity {
            return Err(PackError::GlyphTooLarge);
        }
        let next = current_texels
            .checked_add(estimate)
            .ok_or(PackError::ArithmeticOverflow)?;
        if !current.is_empty() && next > page_capacity {
            groups.try_reserve(1).map_err(|_| PackError::Allocation)?;
            groups.push(current);
            current = Vec::new();
            current
                .try_reserve(glyphs.len().saturating_sub(glyph_index))
                .map_err(|_| PackError::Allocation)?;
            current_texels = 0;
        }
        current.try_reserve(1).map_err(|_| PackError::Allocation)?;
        current.push(glyph_index);
        current_texels = current_texels
            .checked_add(estimate)
            .ok_or(PackError::ArithmeticOverflow)?;
    }
    if !current.is_empty() || groups.is_empty() {
        groups.try_reserve(1).map_err(|_| PackError::Allocation)?;
        groups.push(current);
    }
    if groups.len() >= usize::from(ABSENT_PAGE) {
        return Err(PackError::TooManyPages);
    }

    let mut pages = Vec::new();
    pages
        .try_reserve_exact(groups.len())
        .map_err(|_| PackError::Allocation)?;
    for (page_index, group) in groups.iter().enumerate() {
        pages.push(pack_page(
            glyphs,
            group,
            u16::try_from(page_index).map_err(|_| PackError::TooManyPages)?,
            config,
            &mut records,
        )?);
    }

    let record_byte_len = records
        .len()
        .checked_mul(SLUG_GLYPH_RECORD_STRIDE)
        .ok_or(PackError::ArithmeticOverflow)?;
    let mut record_bytes = zeroed_bytes(record_byte_len)?;
    for (index, record) in records.iter().copied().enumerate() {
        let offset = index * SLUG_GLYPH_RECORD_STRIDE;
        record.write_le(&mut record_bytes[offset..offset + SLUG_GLYPH_RECORD_STRIDE]);
    }
    Ok(PackedSlug {
        records,
        record_bytes,
        pages,
    })
}

fn validate_config(config: PackerConfig) -> Result<(), PackError> {
    if config.curve_width < 2
        || config.page_curve_rows == 0
        || config.header_width == 0
        || config.reference_width == 0
        || !config.page_curve_rows.is_power_of_two()
    {
        return Err(PackError::InvalidConfiguration);
    }
    Ok(())
}

/// An upper bound on a glyph's curve texels wherever it starts (a curve, a possible row-end texel
/// before it, and one end point per contour), used only to assign glyphs to pages; a page is sized
/// to the texels `curves_end` lays out.
fn estimate_curve_texels(glyph: &GlyphGeometry) -> Result<usize, PackError> {
    validate_contours(glyph)?;
    glyph
        .curves
        .len()
        .checked_mul(2)
        .and_then(|value| value.checked_add(glyph.contour_starts.len()))
        .ok_or(PackError::ArithmeticOverflow)
}

fn validate_contours(glyph: &GlyphGeometry) -> Result<(), PackError> {
    if glyph.curves.is_empty() || glyph.contour_starts.first().copied() != Some(0) {
        return Err(PackError::InvalidContour);
    }
    let mut previous = None;
    for start in &glyph.contour_starts {
        let start = usize::from(*start);
        if start >= glyph.curves.len() || previous.is_some_and(|value| start <= value) {
            return Err(PackError::InvalidContour);
        }
        previous = Some(start);
    }
    Ok(())
}

fn pack_page(
    glyphs: &[GlyphForPacking<'_>],
    group: &[usize],
    page_index: u16,
    config: PackerConfig,
    records: &mut [SlugGlyphRecord],
) -> Result<SlugPage, PackError> {
    let mut plans = Vec::new();
    plans
        .try_reserve_exact(group.len())
        .map_err(|_| PackError::Allocation)?;
    let row = usize::from(config.curve_width);
    let mut curve_count = 0_usize;
    let mut header_count = 0_usize;
    let mut reference_count = 0_usize;
    for glyph_index in group {
        let GlyphForPacking::Present { geometry, .. } = glyphs[*glyph_index] else {
            return Err(PackError::InvalidContour);
        };
        curve_count = curves_end(geometry, row, curve_count)?;
        header_count = header_count
            .checked_add(geometry.bands.horizontal.len())
            .and_then(|value| value.checked_add(geometry.bands.vertical.len()))
            .ok_or(PackError::ArithmeticOverflow)?;
        let plan = plan_bands(geometry)?;
        reference_count = reference_count
            .checked_add(plan.reference_count)
            .ok_or(PackError::ArithmeticOverflow)?;
        plans.push(plan);
    }

    // The curve page holds exactly the rows written, like the header and reference grids: a page
    // shorter than one row is as wide as its texels, and the last row's unused tail is zero. A
    // reader addresses texels linearly with the declared width, which equals the packing row
    // width whenever a row end falls inside the page.
    let (curve_width, curve_height, curve_capacity) = grid(curve_count, config.curve_width)?;
    if curve_height > config.page_curve_rows {
        return Err(PackError::GlyphTooLarge);
    }
    let curve_byte_len = curve_capacity
        .checked_mul(8)
        .ok_or(PackError::ArithmeticOverflow)?;
    let mut curve_bytes = zeroed_bytes(curve_byte_len)?;

    let (header_width, header_height, header_capacity) = grid(header_count, config.header_width)?;
    let (reference_width, reference_height, reference_capacity) =
        grid(reference_count, config.reference_width)?;
    let mut headers = zeroed_u32(header_capacity)?;
    let mut references = zeroed_u16(reference_capacity)?;
    let mut curve_cursor = 0_usize;
    let mut header_cursor = 0_usize;
    let mut reference_cursor = 0_usize;

    for (group_index, glyph_index) in group.iter().copied().enumerate() {
        let GlyphForPacking::Present {
            plane_bounds,
            geometry,
        } = glyphs[glyph_index]
        else {
            return Err(PackError::InvalidContour);
        };
        let curve_base = curve_cursor;
        let curve_map = write_curves(
            geometry,
            config.curve_width,
            &mut curve_cursor,
            &mut curve_bytes,
        )?;
        let curve_span = curve_cursor
            .checked_sub(curve_base)
            .ok_or(PackError::ArithmeticOverflow)?;
        if curve_span > usize::from(u16::MAX) {
            return Err(PackError::U16Overflow);
        }

        let plan = &plans[group_index];
        let horizontal_header_base = header_cursor;
        let horizontal_count = geometry.bands.horizontal.len();
        let vertical_header_base = horizontal_header_base
            .checked_add(horizontal_count)
            .ok_or(PackError::ArithmeticOverflow)?;
        for band_index in 0..plan.offsets.len() {
            let band = flattened_band(geometry, band_index);
            let count =
                u16::try_from(band.curve_indices.len()).map_err(|_| PackError::U16Overflow)?;
            headers[header_cursor] = (u32::from(count) << 16) | u32::from(plan.offsets[band_index]);
            header_cursor += 1;
        }

        let glyph_reference_base = reference_cursor;
        for band_index in 0..plan.emit.len() {
            if !plan.emit[band_index] {
                continue;
            }
            for curve_index in &flattened_band(geometry, band_index).curve_indices {
                let local = curve_map
                    .get(usize::from(*curve_index))
                    .copied()
                    .ok_or(PackError::InvalidCurveReference)?;
                references[reference_cursor] = local;
                reference_cursor += 1;
            }
        }
        let glyph_reference_count = reference_cursor
            .checked_sub(glyph_reference_base)
            .ok_or(PackError::ArithmeticOverflow)?;
        records[glyph_index] = SlugGlyphRecord {
            plane_left: plane_bounds[0],
            plane_bottom: plane_bounds[1],
            plane_right: plane_bounds[2],
            plane_top: plane_bounds[3],
            page: page_index,
            horizontal_band_count: u16::try_from(horizontal_count)
                .map_err(|_| PackError::U16Overflow)?,
            vertical_band_count: u16::try_from(geometry.bands.vertical.len())
                .map_err(|_| PackError::U16Overflow)?,
            flags: 0,
            curve_base_texel: to_u32(curve_base)?,
            curve_span_texels: to_u32(curve_span)?,
            horizontal_header_base: to_u32(horizontal_header_base)?,
            vertical_header_base: to_u32(vertical_header_base)?,
            curve_reference_base: to_u32(glyph_reference_base)?,
            curve_reference_count: to_u32(glyph_reference_count)?,
        };
    }
    debug_assert_eq!(curve_cursor, curve_count);
    debug_assert_eq!(header_cursor, header_count);
    debug_assert_eq!(reference_cursor, reference_count);

    Ok(SlugPage {
        metadata: SlugPageMetadata {
            curve_width,
            curve_height,
            header_count: to_u32(header_count)?,
            header_width,
            header_height,
            reference_count: to_u32(reference_count)?,
            reference_width,
            reference_height,
        },
        curve_bytes,
        header_bytes: u32_bytes(&headers)?,
        reference_bytes: u16_bytes(&references)?,
    })
}

fn plan_bands(glyph: &GlyphGeometry) -> Result<BandPlan, PackError> {
    let band_count = glyph
        .bands
        .horizontal
        .len()
        .checked_add(glyph.bands.vertical.len())
        .ok_or(PackError::ArithmeticOverflow)?;
    if glyph.bands.horizontal.len() > usize::from(u16::MAX)
        || glyph.bands.vertical.len() > usize::from(u16::MAX)
    {
        return Err(PackError::U16Overflow);
    }
    let mut offsets = Vec::new();
    offsets
        .try_reserve_exact(band_count)
        .map_err(|_| PackError::Allocation)?;
    let mut emit = Vec::new();
    emit.try_reserve_exact(band_count)
        .map_err(|_| PackError::Allocation)?;
    let mut cursor = 0_usize;
    for band_index in 0..band_count {
        let band = flattened_band(glyph, band_index);
        if band.curve_indices.len() > usize::from(u16::MAX) {
            return Err(PackError::U16Overflow);
        }
        let shared = (0..band_index)
            .find(|prior| flattened_band(glyph, *prior).curve_indices == band.curve_indices);
        if let Some(prior) = shared {
            offsets.push(offsets[prior]);
            emit.push(false);
            continue;
        }
        let offset = u16::try_from(cursor).map_err(|_| PackError::U16Overflow)?;
        offsets.push(offset);
        emit.push(true);
        cursor = cursor
            .checked_add(band.curve_indices.len())
            .ok_or(PackError::ArithmeticOverflow)?;
    }
    Ok(BandPlan {
        offsets,
        emit,
        reference_count: cursor,
    })
}

fn flattened_band(glyph: &GlyphGeometry, index: usize) -> &Band {
    glyph
        .bands
        .horizontal
        .get(index)
        .unwrap_or_else(|| &glyph.bands.vertical[index - glyph.bands.horizontal.len()])
}

fn write_curves(
    glyph: &GlyphGeometry,
    width: u16,
    cursor: &mut usize,
    output: &mut [u8],
) -> Result<Vec<u16>, PackError> {
    let glyph_base = *cursor;
    let row = usize::from(width);
    let mut map = Vec::new();
    map.try_reserve_exact(glyph.curves.len())
        .map_err(|_| PackError::Allocation)?;
    map.resize(glyph.curves.len(), 0);
    for (contour_index, contour_start) in glyph.contour_starts.iter().enumerate() {
        let start = usize::from(*contour_start);
        let end = glyph
            .contour_starts
            .get(contour_index + 1)
            .map_or(glyph.curves.len(), |value| usize::from(*value));
        // The index addresses `glyph.curves` as well as `map`, so an iterator over `map`
        // alone would still need it. Clippy sees only the `map` use.
        #[allow(clippy::needless_range_loop)]
        for curve_index in start..end {
            let curve_texel = curve_start(*cursor, row)?;
            if curve_texel != *cursor && curve_index > start {
                // A curve never starts on a row's last texel. The curve before it in this contour
                // still reads its end point there, so the texel holds the point the two share.
                write_endpoint_texel(output, *cursor, glyph.curves[curve_index].p0)?;
            }
            *cursor = curve_texel;
            let local = cursor
                .checked_sub(glyph_base)
                .ok_or(PackError::ArithmeticOverflow)?;
            map[curve_index] = u16::try_from(local).map_err(|_| PackError::U16Overflow)?;
            write_curve_texel(
                output,
                *cursor,
                glyph.curves[curve_index].p0,
                glyph.curves[curve_index].p1,
            )?;
            *cursor = cursor.checked_add(1).ok_or(PackError::ArithmeticOverflow)?;
        }
        let last = glyph.curves.get(end - 1).ok_or(PackError::InvalidContour)?;
        // Bakes before the row-end texel carried the shared point left it zero, and the decoder
        // repairs a zero row-end texel inside a glyph from the texel after it
        // (`raster/internal/slug-decoder.ts`). A contour that ends at exactly (0, 0) there, with
        // another contour after it, would read the same, so the unused second half of such an end
        // texel is set.
        let before_next_contour = *cursor % row == row - 1 && end < glyph.curves.len();
        let unused = if before_next_contour { 1.0 } else { 0.0 };
        write_half_texel(output, *cursor, [last.p2.x, last.p2.y, unused, 0.0])?;
        *cursor = cursor.checked_add(1).ok_or(PackError::ArithmeticOverflow)?;
    }
    Ok(map)
}

/// The texel a curve starts on when the next free texel is `cursor`: the one after it when
/// `cursor` is the last texel of a `row`-texel row.
fn curve_start(cursor: usize, row: usize) -> Result<usize, PackError> {
    if cursor % row == row - 1 {
        cursor.checked_add(1).ok_or(PackError::ArithmeticOverflow)
    } else {
        Ok(cursor)
    }
}

/// The next free texel after `write_curves` lays `glyph` out from `cursor`, without writing it.
fn curves_end(glyph: &GlyphGeometry, row: usize, mut cursor: usize) -> Result<usize, PackError> {
    for (contour_index, contour_start) in glyph.contour_starts.iter().enumerate() {
        let start = usize::from(*contour_start);
        let end = glyph
            .contour_starts
            .get(contour_index + 1)
            .map_or(glyph.curves.len(), |value| usize::from(*value));
        for _ in start..end {
            cursor = curve_start(cursor, row)?
                .checked_add(1)
                .ok_or(PackError::ArithmeticOverflow)?;
        }
        // The contour's end point.
        cursor = cursor.checked_add(1).ok_or(PackError::ArithmeticOverflow)?;
    }
    Ok(cursor)
}

fn write_curve_texel(
    output: &mut [u8],
    texel: usize,
    start: Point,
    control: Point,
) -> Result<(), PackError> {
    let values = [start.x, start.y, control.x, control.y];
    write_half_texel(output, texel, values)
}

fn write_endpoint_texel(output: &mut [u8], texel: usize, end: Point) -> Result<(), PackError> {
    write_half_texel(output, texel, [end.x, end.y, 0.0, 0.0])
}

fn write_half_texel(output: &mut [u8], texel: usize, values: [f32; 4]) -> Result<(), PackError> {
    let offset = texel.checked_mul(8).ok_or(PackError::ArithmeticOverflow)?;
    let target = output
        .get_mut(offset..offset + 8)
        .ok_or(PackError::ArithmeticOverflow)?;
    for (channel, value) in values.into_iter().enumerate() {
        let bits = f32_to_f16_bits(value)?;
        target[channel * 2..channel * 2 + 2].copy_from_slice(&bits.to_le_bytes());
    }
    Ok(())
}

/// Round one coordinate through the exact binary16 representation written to
/// the curve texture. Generator geometry that controls band assignment and
/// early-exit ordering must use these decoded values so the acceleration data
/// describes what the shader actually reads.
pub fn quantize_f16(value: f32) -> Result<f32, PackError> {
    Ok(f16_bits_to_f32(f32_to_f16_bits(value)?))
}

fn f32_to_f16_bits(value: f32) -> Result<u16, PackError> {
    if !value.is_finite() || value.abs() > HALF_FLOAT_MAX {
        return Err(PackError::CoordinateOutOfRange);
    }
    let bits = value.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exponent = ((bits >> 23) & 0xff) as i32 - 127 + 15;
    let mantissa = bits & 0x7f_ffff;
    if exponent <= 0 {
        if exponent < -10 {
            return Ok(sign);
        }
        let normalized = mantissa | 0x80_0000;
        let shift = u32::try_from(14 - exponent).map_err(|_| PackError::ArithmeticOverflow)?;
        let mut half = normalized >> shift;
        let remainder_mask = (1_u32 << shift) - 1;
        let remainder = normalized & remainder_mask;
        let halfway = 1_u32 << (shift - 1);
        if remainder > halfway || (remainder == halfway && half & 1 != 0) {
            half += 1;
        }
        return Ok(sign | u16::try_from(half).map_err(|_| PackError::U16Overflow)?);
    }
    let mut half_exponent = exponent as u32;
    let mut half_mantissa = mantissa >> 13;
    let remainder = mantissa & 0x1fff;
    if remainder > 0x1000 || (remainder == 0x1000 && half_mantissa & 1 != 0) {
        half_mantissa += 1;
        if half_mantissa == 0x400 {
            half_mantissa = 0;
            half_exponent += 1;
        }
    }
    if half_exponent >= 31 {
        return Err(PackError::CoordinateOutOfRange);
    }
    Ok(sign | ((half_exponent as u16) << 10) | half_mantissa as u16)
}

fn f16_bits_to_f32(bits: u16) -> f32 {
    let sign = u32::from(bits & 0x8000) << 16;
    let exponent = u32::from((bits >> 10) & 0x1f);
    let mut mantissa = u32::from(bits & 0x03ff);
    let decoded = if exponent == 0 {
        if mantissa == 0 {
            sign
        } else {
            let mut normalized_exponent = 113_u32;
            while mantissa & 0x0400 == 0 {
                mantissa <<= 1;
                normalized_exponent -= 1;
            }
            sign | (normalized_exponent << 23) | ((mantissa & 0x03ff) << 13)
        }
    } else {
        sign | ((exponent + 112) << 23) | (mantissa << 13)
    };
    f32::from_bits(decoded)
}

fn grid(count: usize, requested_width: u16) -> Result<(u16, u16, usize), PackError> {
    let width = if count == 0 {
        1
    } else {
        usize::from(requested_width).min(count)
    };
    let height = div_ceil(count.max(1), width)?;
    let width = u16::try_from(width).map_err(|_| PackError::U16Overflow)?;
    let height = u16::try_from(height).map_err(|_| PackError::U16Overflow)?;
    let capacity = usize::from(width)
        .checked_mul(usize::from(height))
        .ok_or(PackError::ArithmeticOverflow)?;
    Ok((width, height, capacity))
}

fn div_ceil(value: usize, divisor: usize) -> Result<usize, PackError> {
    value
        .checked_add(divisor - 1)
        .map(|sum| sum / divisor)
        .ok_or(PackError::ArithmeticOverflow)
}

fn to_u32(value: usize) -> Result<u32, PackError> {
    u32::try_from(value).map_err(|_| PackError::U32Overflow)
}

fn zeroed_bytes(length: usize) -> Result<Vec<u8>, PackError> {
    let mut output = Vec::new();
    output
        .try_reserve_exact(length)
        .map_err(|_| PackError::Allocation)?;
    output.resize(length, 0);
    Ok(output)
}

fn zeroed_u16(length: usize) -> Result<Vec<u16>, PackError> {
    let mut output = Vec::new();
    output
        .try_reserve_exact(length)
        .map_err(|_| PackError::Allocation)?;
    output.resize(length, 0);
    Ok(output)
}

fn zeroed_u32(length: usize) -> Result<Vec<u32>, PackError> {
    let mut output = Vec::new();
    output
        .try_reserve_exact(length)
        .map_err(|_| PackError::Allocation)?;
    output.resize(length, 0);
    Ok(output)
}

fn u16_bytes(values: &[u16]) -> Result<Vec<u8>, PackError> {
    let length = values
        .len()
        .checked_mul(2)
        .ok_or(PackError::ArithmeticOverflow)?;
    let mut output = zeroed_bytes(length)?;
    for (index, value) in values.iter().enumerate() {
        output[index * 2..index * 2 + 2].copy_from_slice(&value.to_le_bytes());
    }
    Ok(output)
}

fn u32_bytes(values: &[u32]) -> Result<Vec<u8>, PackError> {
    let length = values
        .len()
        .checked_mul(4)
        .ok_or(PackError::ArithmeticOverflow)?;
    let mut output = zeroed_bytes(length)?;
    for (index, value) in values.iter().enumerate() {
        output[index * 4..index * 4 + 4].copy_from_slice(&value.to_le_bytes());
    }
    Ok(output)
}

fn write_i16(output: &mut [u8], offset: usize, value: i16) {
    output[offset..offset + 2].copy_from_slice(&value.to_le_bytes());
}

fn write_u16(output: &mut [u8], offset: usize, value: u16) {
    output[offset..offset + 2].copy_from_slice(&value.to_le_bytes());
}

fn write_u32(output: &mut [u8], offset: usize, value: u32) {
    output[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

#[cfg(test)]
mod tests {
    use alloc::vec;
    use core::mem::{align_of, size_of};

    use proptest::prelude::*;
    use proptest::test_runner::RngSeed;

    use super::*;
    use crate::{Bounds, GlyphBands, Quadratic};

    fn curve(x: f32) -> Quadratic {
        Quadratic {
            p0: Point::new(x, 0.0),
            p1: Point::new(x + 0.25, 0.5),
            p2: Point::new(x + 0.5, 0.0),
        }
    }

    fn geometry(
        curves: Vec<Quadratic>,
        starts: Vec<u16>,
        horizontal: Vec<Band>,
        vertical: Vec<Band>,
    ) -> GlyphGeometry {
        GlyphGeometry {
            curves,
            contour_starts: starts,
            bounds: Bounds::ZERO,
            bands: GlyphBands {
                horizontal,
                vertical,
            },
        }
    }

    fn u16_at(bytes: &[u8], offset: usize) -> u16 {
        u16::from_le_bytes([bytes[offset], bytes[offset + 1]])
    }

    fn u32_at(bytes: &[u8], offset: usize) -> u32 {
        u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
    }

    #[test]
    fn record_layout_and_bytes_are_exactly_v0() {
        assert_eq!(size_of::<SlugGlyphRecord>(), SLUG_GLYPH_RECORD_STRIDE);
        assert_eq!(align_of::<SlugGlyphRecord>(), 4);
        let glyph = geometry(
            vec![curve(0.0)],
            vec![0],
            vec![Band {
                curve_indices: vec![0],
            }],
            vec![],
        );
        let packed = pack_glyphs(
            &[
                GlyphForPacking::Present {
                    plane_bounds: [-1, -2, 3, 4],
                    geometry: &glyph,
                },
                GlyphForPacking::Missing,
            ],
            PackerConfig {
                curve_width: 4,
                page_curve_rows: 4,
                header_width: 4,
                reference_width: 4,
            },
        )
        .unwrap();
        assert_eq!(packed.record_bytes.len(), 80);
        assert_eq!(u16_at(&packed.record_bytes, 0), (-1_i16) as u16);
        assert_eq!(u16_at(&packed.record_bytes, 8), 0);
        assert_eq!(u32_at(&packed.record_bytes, 20), 2);
        assert_eq!(u16_at(&packed.record_bytes, 40 + 8), ABSENT_PAGE);
        assert!(packed.record_bytes[40..48].iter().all(|value| *value == 0));
    }

    fn row_config() -> PackerConfig {
        PackerConfig {
            curve_width: 4,
            page_curve_rows: 4,
            header_width: 4,
            reference_width: 4,
        }
    }

    fn pack_one(glyph: &GlyphGeometry) -> PackedSlug {
        pack_glyphs(
            &[GlyphForPacking::Present {
                plane_bounds: [0; 4],
                geometry: glyph,
            }],
            row_config(),
        )
        .unwrap()
    }

    fn texel(packed: &PackedSlug, index: usize) -> [f32; 4] {
        let bytes = &packed.pages[0].curve_bytes;
        core::array::from_fn(|channel| f16_bits_to_f32(u16_at(bytes, index * 8 + channel * 2)))
    }

    fn references(packed: &PackedSlug) -> Vec<u16> {
        let count = packed.records[0].curve_reference_count as usize;
        (0..count)
            .map(|index| u16_at(&packed.pages[0].reference_bytes, index * 2))
            .collect()
    }

    /// Every curve as a reader resolves it: the referenced texel and the first half of the next.
    fn resolved(packed: &PackedSlug) -> Vec<Quadratic> {
        references(packed)
            .into_iter()
            .map(|reference| {
                let [x0, y0, x1, y1] = texel(packed, usize::from(reference));
                let [x2, y2, ..] = texel(packed, usize::from(reference) + 1);
                Quadratic {
                    p0: Point::new(x0, y0),
                    p1: Point::new(x1, y1),
                    p2: Point::new(x2, y2),
                }
            })
            .collect()
    }

    /// Contours of chained curves: each curve starts where the one before it ends.
    fn contours(lengths: &[usize]) -> GlyphGeometry {
        let mut curves = Vec::new();
        let mut starts = Vec::new();
        for (contour, length) in lengths.iter().enumerate() {
            starts.push(curves.len() as u16);
            curves.extend((0..*length).map(|index| curve((contour * 16 + index) as f32 * 0.5)));
        }
        let curve_indices = (0..curves.len() as u16).collect();
        geometry(curves, starts, vec![Band { curve_indices }], vec![])
    }

    /// The layout a reader depends on, for one glyph on one page.
    fn check_layout(lengths: &[usize], curve_width: u16) {
        let glyph = contours(lengths);
        let packed = pack_glyphs(
            &[present(&glyph)],
            PackerConfig {
                curve_width,
                page_curve_rows: 256,
                header_width: curve_width,
                reference_width: curve_width,
            },
        )
        .unwrap();
        assert_eq!(resolved(&packed), glyph.curves);

        // A curve reads its end point from the next texel, so it cannot start on the last texel of
        // a row, and it wastes no texel but that one. Each contour ends in its own end point.
        let width = usize::from(curve_width);
        let mut texel_index = 0;
        let mut expected = Vec::new();
        for length in lengths {
            for curve_in_contour in 0..*length {
                if texel_index % width == width - 1 {
                    // No curve before it in this contour ends there, so nothing is written.
                    if curve_in_contour == 0 {
                        assert_eq!(texel(&packed, texel_index), [0.0; 4]);
                    }
                    texel_index += 1;
                }
                expected.push(texel_index as u16);
                texel_index += 1;
            }
            texel_index += 1;
        }
        assert_eq!(references(&packed), expected);
        assert_eq!(packed.records[0].curve_span_texels as usize, texel_index);

        // The page holds the texels written and no more rows; what follows them is zero.
        let page = &packed.pages[0];
        let columns = width.min(texel_index);
        let rows = texel_index.div_ceil(columns);
        assert_eq!(usize::from(page.metadata.curve_width), columns);
        assert_eq!(usize::from(page.metadata.curve_height), rows);
        assert_eq!(page.curve_bytes.len(), columns * rows * 8);
        assert!(
            page.curve_bytes[texel_index * 8..]
                .iter()
                .all(|byte| *byte == 0)
        );
    }

    #[test]
    fn curves_keep_clear_of_row_ends() {
        check_layout(&[4], 4); // the fourth curve skips a row end
        check_layout(&[2, 1], 4); // the second contour would start on one
        check_layout(&[8], 4); // one contour across several
        check_layout(&[7], 8); // the end point fills the row exactly
        check_layout(&[8], 8); // one more curve opens a second row
        check_layout(&[1], DEFAULT_CURVE_WIDTH); // a row no wider than what is in it
    }

    proptest! {
        #![proptest_config(ProptestConfig {
            cases: 128,
            rng_seed: RngSeed::Fixed(0x5041_434b),
            failure_persistence: None,
            ..ProptestConfig::default()
        })]

        #[test]
        fn any_contours_keep_clear_of_row_ends(
            lengths in proptest::collection::vec(1_usize..=12, 1..=4),
            curve_width in 2_u16..=16,
        ) {
            check_layout(&lengths, curve_width);
        }
    }

    #[test]
    fn a_contour_end_on_a_row_end_is_not_an_empty_texel_when_a_contour_follows() {
        // The first contour ends at exactly (0, 0) on texel 3, which a bake older than the shared
        // row-end point would have left zero when a contour continued past it.
        let closing = Quadratic {
            p0: Point::new(1.0, 0.0),
            p1: Point::new(0.5, 0.5),
            p2: Point::new(0.0, 0.0),
        };
        let curves = vec![curve(0.0), curve(0.5), closing, curve(2.0)];
        let glyph = geometry(
            curves.clone(),
            vec![0, 3],
            vec![Band {
                curve_indices: vec![0, 1, 2, 3],
            }],
            vec![],
        );
        let packed = pack_one(&glyph);
        assert_eq!(references(&packed), [0, 1, 2, 4]);
        assert_eq!(texel(&packed, 3), [0.0, 0.0, 1.0, 0.0]);
        assert_eq!(resolved(&packed), curves);

        // The glyph's last contour has nothing after it to be mistaken for.
        let alone = geometry(
            curves[..3].to_vec(),
            vec![0],
            vec![Band {
                curve_indices: vec![0, 1, 2],
            }],
            vec![],
        );
        assert_eq!(texel(&pack_one(&alone), 3), [0.0; 4]);
    }

    fn page_shape(glyphs: &[GlyphForPacking<'_>], curve_width: u16) -> (u16, u16, usize) {
        let packed = pack_glyphs(
            glyphs,
            PackerConfig {
                curve_width,
                page_curve_rows: 64,
                header_width: curve_width,
                reference_width: curve_width,
            },
        )
        .unwrap();
        assert_eq!(packed.pages.len(), 1);
        let page = &packed.pages[0];
        (
            page.metadata.curve_width,
            page.metadata.curve_height,
            page.curve_bytes.len(),
        )
    }

    fn present(geometry: &GlyphGeometry) -> GlyphForPacking<'_> {
        GlyphForPacking::Present {
            plane_bounds: [0; 4],
            geometry,
        }
    }

    #[test]
    fn a_curve_page_holds_only_the_texels_written() {
        // No glyph: one zero texel, the smallest page a reader accepts.
        assert_eq!(
            page_shape(&[GlyphForPacking::Missing], DEFAULT_CURVE_WIDTH),
            (1, 1, 8)
        );
        // A row-end texel a contour skips counts, as do the glyphs before it on the page.
        let skipping = contours(&[2, 1]);
        assert_eq!(page_shape(&[present(&skipping)], 4), (4, 2, 64));
        assert_eq!(
            page_shape(&[present(&contours(&[1])), present(&skipping)], 4),
            (4, 2, 64)
        );
    }

    #[test]
    fn deduplicates_equal_lists_across_horizontal_and_vertical_bands() {
        let repeated = Band {
            curve_indices: vec![1, 0],
        };
        let glyph = geometry(
            vec![curve(0.0), curve(0.5)],
            vec![0],
            vec![
                repeated.clone(),
                Band {
                    curve_indices: vec![0],
                },
            ],
            vec![repeated],
        );
        let packed = pack_glyphs(
            &[GlyphForPacking::Present {
                plane_bounds: [0; 4],
                geometry: &glyph,
            }],
            PackerConfig {
                curve_width: 8,
                page_curve_rows: 4,
                header_width: 8,
                reference_width: 8,
            },
        )
        .unwrap();
        let page = &packed.pages[0];
        assert_eq!(page.metadata.header_count, 3);
        assert_eq!(page.metadata.reference_count, 3);
        assert_eq!(u32_at(&page.header_bytes, 0), (2_u32 << 16));
        assert_eq!(u32_at(&page.header_bytes, 4), (1_u32 << 16) | 2);
        assert_eq!(u32_at(&page.header_bytes, 8), (2_u32 << 16));
    }

    #[test]
    fn paging_never_splits_a_glyph_and_resets_page_local_offsets() {
        let first = geometry(vec![curve(0.0), curve(0.5)], vec![0], vec![], vec![]);
        let second = geometry(vec![curve(1.0), curve(1.5)], vec![0], vec![], vec![]);
        let packed = pack_glyphs(
            &[
                GlyphForPacking::Present {
                    plane_bounds: [0; 4],
                    geometry: &first,
                },
                GlyphForPacking::Present {
                    plane_bounds: [0; 4],
                    geometry: &second,
                },
            ],
            PackerConfig {
                curve_width: 4,
                page_curve_rows: 2,
                header_width: 4,
                reference_width: 4,
            },
        )
        .unwrap();
        assert_eq!(packed.pages.len(), 2);
        assert_eq!(packed.records[0].page, 0);
        assert_eq!(packed.records[1].page, 1);
        assert_eq!(packed.records[0].curve_base_texel, 0);
        assert_eq!(packed.records[1].curve_base_texel, 0);
    }

    #[test]
    fn rejects_a_glyph_local_reference_offset_that_does_not_fit_u16() {
        let mut bands = Vec::new();
        bands.try_reserve_exact(257).unwrap();
        for index in 0..257_u16 {
            let mut indices = Vec::new();
            indices.try_reserve_exact(256).unwrap();
            indices.resize(256, index % 2);
            indices[255] = index;
            bands.push(Band {
                curve_indices: indices,
            });
        }
        let glyph = geometry(vec![curve(0.0); 258], vec![0], bands, vec![]);
        assert_eq!(
            pack_glyphs(
                &[GlyphForPacking::Present {
                    plane_bounds: [0; 4],
                    geometry: &glyph
                }],
                PackerConfig {
                    curve_width: 512,
                    page_curve_rows: 4,
                    header_width: 512,
                    reference_width: 512
                },
            ),
            Err(PackError::U16Overflow)
        );
    }

    #[test]
    fn half_float_encoding_is_finite_and_rounds_ties_even() {
        // Every finite half float of either sign decodes to its IEEE 754 value and encodes back.
        for bits in (0..=u16::MAX).filter(|bits| bits & 0x7c00 != 0x7c00) {
            let exponent = i32::from((bits >> 10) & 0x1f);
            let fraction = f64::from(bits & 0x03ff) / 1024.0;
            let magnitude = if exponent == 0 {
                fraction * 2.0_f64.powi(-14)
            } else {
                (1.0 + fraction) * 2.0_f64.powi(exponent - 15)
            };
            let value = if bits & 0x8000 == 0 {
                magnitude
            } else {
                -magnitude
            };
            let decoded = f16_bits_to_f32(bits);
            assert_eq!(f64::from(decoded).to_bits(), value.to_bits(), "{bits:#06x}");
            assert_eq!(f32_to_f16_bits(decoded), Ok(bits), "{bits:#06x}");
        }
        // Halfway between two neighbours goes to the even one; either side goes to the nearer.
        for low in 0..0x7bff_u16 {
            let halfway = (f16_bits_to_f32(low) + f16_bits_to_f32(low + 1)) / 2.0;
            let even = if low & 1 == 0 { low } else { low + 1 };
            assert_eq!(f32_to_f16_bits(halfway), Ok(even), "tie above {low:#06x}");
            assert_eq!(f32_to_f16_bits(-halfway), Ok(even | 0x8000));
            assert_eq!(f32_to_f16_bits(halfway.next_down()), Ok(low));
            assert_eq!(f32_to_f16_bits(halfway.next_up()), Ok(low + 1));
        }
        for unencodable in [f32::INFINITY, f32::NAN, 65_505.0, -65_505.0] {
            assert_eq!(
                f32_to_f16_bits(unencodable),
                Err(PackError::CoordinateOutOfRange)
            );
        }
        assert_eq!(quantize_f16(1.0), Ok(1.0));
        // Quantizing keeps the sign of zero, and a value between two halves moves onto one.
        assert_eq!(quantize_f16(-0.0).unwrap().to_bits(), (-0.0_f32).to_bits());
        assert_eq!(quantize_f16(0.1), Ok(f16_bits_to_f32(0x2e66)));
    }
}
