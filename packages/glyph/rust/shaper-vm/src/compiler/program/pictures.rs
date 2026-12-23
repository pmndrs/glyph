//! Boxes of glyphs that a font has pictures of.

use super::metrics::Box;
use crate::compiler::base::units_per_em;
use crate::program::round;
use read_fonts::tables::bitmap::{BitmapData, BitmapMetrics, BitmapSize};
use read_fonts::types::{GlyphId, Tag};
use read_fonts::{FontRef, TableProvider};

pub struct Pictures<'a> {
    font: &'a FontRef<'a>,
    em: f32,
}

impl<'a> Pictures<'a> {
    pub fn new(font: &'a FontRef<'a>) -> Self {
        let em = units_per_em(font);
        Self {
            font,
            em: em as f32,
        }
    }

    pub fn shape(&self, glyph: u32) -> Option<Box> {
        self.picture(glyph).or_else(|| self.bitmap(glyph))
    }

    /// Of a picture in the largest size the font has.
    fn picture(&self, glyph: u32) -> Option<Box> {
        let sbix = self.font.sbix().ok()?;
        let strikes = sbix.strikes().iter().filter_map(|strike| strike.ok());
        // The first of equals.
        let strike = strikes.reduce(|a, b| if b.ppem() > a.ppem() { b } else { a })?;
        let mut data = strike.glyph_data(GlyphId::new(glyph)).ok()??;
        for _ in 0..8 {
            if data.graphic_type() != Tag::new(b"dupe") {
                break;
            }
            let other = data.data().get(..2)?;
            let other = u16::from_be_bytes([other[0], other[1]]);
            data = strike.glyph_data(GlyphId::from(other)).ok()??;
        }
        if data.graphic_type() != Tag::new(b"png ") || strike.ppem() == 0 {
            return None;
        }
        // Width and height come first in a file after its name and that of the chunk.
        let side = |at| {
            Some(u32::from_be_bytes(
                data.data().get(at..at + 4)?.try_into().ok()?,
            ))
        };
        let [width, height] = [side(16)?, side(20)?].map(|v| v as i32);
        if width >> 16 != 0 || height >> 16 != 0 {
            return None;
        }
        let (left, bottom) = (data.origin_offset_x(), data.origin_offset_y());
        let scale = self.em / strike.ppem() as f32;
        Some([left as i32, height + bottom as i32, width, -height].map(|v| scaled(v, scale)))
    }

    /// Of a bitmap in the largest size the font has.
    fn bitmap(&self, glyph: u32) -> Option<Box> {
        let (places, data) = (self.font.cblc().ok()?, self.font.cbdt().ok()?);
        let most = |size: &BitmapSize| size.ppem_x().max(size.ppem_y());
        let sizes = places.bitmap_sizes().iter();
        let size = sizes.reduce(|a, b| if most(b) > most(a) { b } else { a })?;
        if size.ppem_x() == 0 || size.ppem_y() == 0 {
            return None;
        }
        let place = size.location(places.offset_data(), GlyphId::new(glyph));
        let place = place.ok()?;
        let end = place.data_offset.checked_add(place.data_size)?;
        if place.data_size == 0 || end > data.offset_data().len() {
            return None;
        }
        // Glyphs of one size have it said once, whatever their pictures are.
        let metrics = match place.metrics {
            Some(metrics) if place.format == 19 => BitmapMetrics::Big(metrics),
            None if matches!(place.format, 17 | 18) => {
                let BitmapData { metrics, .. } = data.data(&place).ok()?;
                metrics
            }
            _ => return None,
        };
        let [left, top, width, height] = match metrics {
            BitmapMetrics::Small(m) => {
                let bearings = [m.bearing_x(), m.bearing_y()].map(i32::from);
                [
                    bearings[0],
                    bearings[1],
                    m.width() as i32,
                    m.height() as i32,
                ]
            }
            BitmapMetrics::Big(m) => {
                let bearings = [m.hori_bearing_x(), m.hori_bearing_y()].map(i32::from);
                [
                    bearings[0],
                    bearings[1],
                    m.width() as i32,
                    m.height() as i32,
                ]
            }
        };
        let [x, y] = [size.ppem_x(), size.ppem_y()].map(|ppem| self.em / ppem as f32);
        Some([
            scaled(left, x),
            scaled(top, y),
            scaled(width, x),
            scaled(-height, y),
        ])
    }
}

/// The nearest whole number, halves up, below zero too.
fn scaled(v: i32, by: f32) -> i32 {
    round(v as f32 * by)
}

#[cfg(test)]
mod tests {
    use super::scaled;

    /// A picture 9 pixels high where a pixel is 12.5 units, seen in a font of planets.
    #[test]
    fn half_a_unit_rounds_up_below_zero_too() {
        assert_eq!([scaled(-9, 12.5), scaled(9, 12.5)], [-112, 113]);
    }
}
