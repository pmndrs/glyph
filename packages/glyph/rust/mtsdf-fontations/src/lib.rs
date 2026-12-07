//! Shared Fontations provider for the repository-owned MTSDF core.

#![cfg_attr(not(feature = "std"), no_std)]

use pmndrs_glyph_mtsdf_core::{Bounds, OutlineSink, OutlineSource};
use skrifa::{
    FontRef, GlyphId, MetadataProvider,
    outline::{DrawSettings, OutlineGlyphFormat, OutlinePen},
    prelude::{LocationRef, Size},
    raw::TableProvider,
};

/// One unscaled Fontations glyph presented through the MTSDF outline contract.
pub struct FontationsOutlineSource<'font> {
    glyph: skrifa::outline::OutlineGlyph<'font>,
    bounds: Bounds,
    units_per_em: f32,
    reversed: bool,
}

impl FontationsOutlineSource<'_> {
    pub fn draw(&self, pen: &mut impl OutlinePen) -> Result<(), skrifa::outline::DrawError> {
        self.glyph
            .draw(
                DrawSettings::unhinted(Size::unscaled(), LocationRef::default()),
                pen,
            )
            .map(|_| ())
    }

    pub fn bounds(&self) -> Bounds {
        self.bounds
    }

    pub fn units_per_em(&self) -> f32 {
        self.units_per_em
    }

    pub fn reversed(&self) -> bool {
        self.reversed
    }
}

impl OutlineSource for FontationsOutlineSource<'_> {
    type Error = skrifa::outline::DrawError;

    fn units_per_em(&self) -> f32 {
        self.units_per_em
    }

    fn bounds(&self) -> Bounds {
        self.bounds
    }

    fn emit(&self, sink: &mut OutlineSink<'_>) -> Result<(), Self::Error> {
        sink.set_reversed(self.reversed);
        self.draw(&mut CollectorPen(sink))
    }
}

/// Resolve one glyph without reparsing or flattening its maintained font outline.
pub fn font_outline_source<'font>(
    font: &'font FontRef<'font>,
    glyph_id: GlyphId,
) -> Option<FontationsOutlineSource<'font>> {
    let outlines = font.outline_glyphs();
    let glyph = outlines.get(glyph_id)?;
    let metrics = font.glyph_metrics(Size::unscaled(), LocationRef::default());
    let glyph_bounds = metrics.bounds(glyph_id)?;
    // Skrifa draws a `glyf` outline with its left edge at the `hmtx` side bearing, so moved by
    // `lsb - xMin` from the stored coordinates. It measures the box of a variable or CFF font
    // from that drawing, but reports a static `glyf` font's box as the glyph header stores it.
    let reported_as_stored =
        matches!(outlines.format(), Some(OutlineGlyphFormat::Glyf)) && font.gvar().is_err();
    let drawn_offset = if reported_as_stored {
        metrics
            .left_side_bearing(glyph_id)
            .map_or(0.0, |left_side_bearing| {
                left_side_bearing - glyph_bounds.x_min
            })
    } else {
        0.0
    };
    Some(FontationsOutlineSource {
        glyph,
        bounds: Bounds::new(
            glyph_bounds.x_min + drawn_offset,
            glyph_bounds.y_min,
            glyph_bounds.x_max + drawn_offset,
            glyph_bounds.y_max,
        ),
        units_per_em: font
            .metrics(Size::unscaled(), LocationRef::default())
            .units_per_em as f32,
        reversed: matches!(
            outlines.format(),
            Some(OutlineGlyphFormat::Cff | OutlineGlyphFormat::Cff2)
        ),
    })
}

/// Read the font-local glyph count used by shaping and dense raster records.
pub fn glyph_count(font: &FontRef<'_>) -> Result<u16, skrifa::raw::ReadError> {
    Ok(font.maxp()?.num_glyphs())
}

struct CollectorPen<'sink, 'storage>(&'sink mut OutlineSink<'storage>);

impl OutlinePen for CollectorPen<'_, '_> {
    fn move_to(&mut self, x: f32, y: f32) {
        self.0.move_to(x, y);
    }

    fn line_to(&mut self, x: f32, y: f32) {
        self.0.line_to(x, y);
    }

    fn quad_to(&mut self, control_x: f32, control_y: f32, x: f32, y: f32) {
        self.0.quad_to(control_x, control_y, x, y);
    }

    fn curve_to(
        &mut self,
        first_control_x: f32,
        first_control_y: f32,
        second_control_x: f32,
        second_control_y: f32,
        x: f32,
        y: f32,
    ) {
        self.0.cubic_to(
            first_control_x,
            first_control_y,
            second_control_x,
            second_control_y,
            x,
            y,
        );
    }

    fn close(&mut self) {
        self.0.close();
    }
}

#[cfg(test)]
mod tests {
    extern crate alloc;

    use alloc::vec::Vec;

    use super::*;

    /// A static TrueType font of two 400 by 700 squares stored at x 100 to 500. Glyph 0 has the
    /// side bearing its header implies; glyph 1 has a side bearing of zero.
    fn squares_font() -> Vec<u8> {
        fn square() -> Vec<u8> {
            let mut glyph = Vec::new();
            for value in [1_i16, 100, 0, 500, 700] {
                glyph.extend(value.to_be_bytes());
            }
            // One contour ending at point 3, no instructions, four on-curve points.
            glyph.extend([0, 3, 0, 0, 1, 1, 1, 1]);
            for delta in [100_i16, 0, 400, 0, 0, 700, 0, -700] {
                glyph.extend(delta.to_be_bytes());
            }
            glyph
        }
        fn words(values: &[u16]) -> Vec<u8> {
            values
                .iter()
                .flat_map(|value| value.to_be_bytes())
                .collect()
        }

        let glyf = [square(), square()].concat();
        let glyph_length = (glyf.len() / 2) as u16;
        let mut head = words(&[1, 0, 1, 0, 0, 0, 0x5F0F, 0x3CF5, 0, 1_000]);
        head.extend([0; 16]);
        head.extend(words(&[100, 0, 500, 700, 0, 8, 2, 0, 0]));
        let mut hhea = words(&[1, 0, 800, 0xFF38, 0, 600, 0, 0, 500, 1, 0, 0]);
        hhea.extend(words(&[0, 0, 0, 0, 0, 2]));
        let mut maxp = words(&[1, 0, 2, 4, 1]);
        maxp.extend([0; 22]);
        let tables: [(&[u8; 4], Vec<u8>); 6] = [
            (b"glyf", glyf),
            (b"head", head),
            (b"hhea", hhea),
            (b"hmtx", words(&[600, 100, 600, 0])),
            // Short offsets count pairs of bytes.
            (b"loca", words(&[0, glyph_length / 2, glyph_length])),
            (b"maxp", maxp),
        ];

        let directory_length = 12 + 16 * tables.len();
        let mut font = words(&[1, 0, tables.len() as u16, 64, 2, 32]);
        let mut data = Vec::new();
        for (tag, table) in &tables {
            font.extend(*tag);
            // Nothing here reads the checksum.
            font.extend(0_u32.to_be_bytes());
            font.extend(((directory_length + data.len()) as u32).to_be_bytes());
            font.extend((table.len() as u32).to_be_bytes());
            data.extend(table);
            data.resize(data.len().next_multiple_of(4), 0);
        }
        font.extend(data);
        font
    }

    #[derive(Default)]
    struct Extent {
        min_x: f32,
        max_x: f32,
        points: usize,
    }

    impl OutlinePen for Extent {
        fn move_to(&mut self, x: f32, _y: f32) {
            self.line_to(x, 0.0);
        }

        fn line_to(&mut self, x: f32, _y: f32) {
            if self.points == 0 {
                (self.min_x, self.max_x) = (x, x);
            }
            self.min_x = self.min_x.min(x);
            self.max_x = self.max_x.max(x);
            self.points += 1;
        }

        fn quad_to(&mut self, _cx: f32, _cy: f32, x: f32, y: f32) {
            self.line_to(x, y);
        }

        fn curve_to(&mut self, _ax: f32, _ay: f32, _bx: f32, _by: f32, x: f32, y: f32) {
            self.line_to(x, y);
        }

        fn close(&mut self) {}
    }

    #[test]
    fn bounds_frame_the_outline_where_it_is_drawn() {
        let bytes = squares_font();
        let font = FontRef::new(&bytes).expect("font");
        for (glyph, left) in [(0, 100.0), (1, 0.0)] {
            let source = font_outline_source(&font, GlyphId::new(glyph)).expect("glyph");
            let mut drawn = Extent::default();
            source.draw(&mut drawn).expect("outline");
            assert_eq!((drawn.min_x, drawn.max_x), (left, left + 400.0));
            let bounds = source.bounds();
            assert_eq!(
                (bounds.min_x, bounds.min_y, bounds.max_x, bounds.max_y),
                (left, 0.0, left + 400.0, 700.0)
            );
        }
    }
}
