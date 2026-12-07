//! Atlas framing for one glyph, mirroring `mtsdf-baker`'s `QuantizedGlyph`: the source bounds are
//! snapped outward to whole texels on the `em_size` grid, so texels per em is the same for every
//! glyph of a font.

use pmndrs_glyph_mtsdf_core::{AtlasRegion, Bounds, MtsdfTransform};

use crate::FieldFrame;

/// The baker's default texels per em.
pub const EM_SIZE: u16 = 64;

/// The baker's default distance range in texels.
pub const PIXEL_RANGE: u16 = 8;

pub struct GlyphFraming {
    pub region: AtlasRegion,
    pub transform: MtsdfTransform,
    pub plane_left: i32,
    pub plane_bottom: i32,
    units_per_texel: f32,
}

impl GlyphFraming {
    /// `None` when the glyph's box is empty or inverted, or its range is not representable.
    pub fn new(bounds: Bounds, units_per_em: f32, em_size: u16, pixel_range: u16) -> Option<Self> {
        let scale = f32::from(em_size) / units_per_em;
        let left = (bounds.min_x * scale).floor() as i32;
        let bottom = (bounds.min_y * scale).floor() as i32;
        let right = (bounds.max_x * scale).ceil() as i32;
        let top = (bounds.max_y * scale).ceil() as i32;
        let padding = usize::from(pixel_range / 2 + pixel_range % 2);
        let inner_width = usize::try_from(right - left).ok()?;
        let inner_height = usize::try_from(top - bottom).ok()?;
        let units_per_texel = units_per_em / f32::from(em_size);
        let transform_bounds = Bounds::new(
            left as f32 * units_per_texel,
            bottom as f32 * units_per_texel,
            right as f32 * units_per_texel,
            top as f32 * units_per_texel,
        );
        let transform =
            MtsdfTransform::new(transform_bounds, units_per_texel * f32::from(pixel_range))?;
        Some(Self {
            region: AtlasRegion {
                inner_width,
                inner_height,
                padding_x: padding,
                padding_y: padding,
            },
            transform,
            plane_left: left - padding as i32,
            plane_bottom: bottom - padding as i32,
            units_per_texel,
        })
    }

    pub fn total_width(&self) -> usize {
        self.region.inner_width + self.region.padding_x * 2
    }

    pub fn total_height(&self) -> usize {
        self.region.inner_height + self.region.padding_y * 2
    }

    /// Where the generated field's texels lie in font units.
    pub fn frame(&self) -> FieldFrame {
        let units_per_texel = f64::from(self.units_per_texel);
        FieldFrame {
            width: self.total_width(),
            height: self.total_height(),
            left: f64::from(self.plane_left) * units_per_texel,
            top: (f64::from(self.plane_bottom) + self.total_height() as f64) * units_per_texel,
            units_per_texel_x: units_per_texel,
            units_per_texel_y: units_per_texel,
            distance_range: f64::from(self.transform.full_distance_range_font_units()),
        }
    }
}
