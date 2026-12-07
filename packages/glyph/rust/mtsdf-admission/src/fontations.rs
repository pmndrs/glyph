use std::{hint::black_box, time::Instant};

use pmndrs_glyph_mtsdf_core::MtsdfGenerator;
pub use pmndrs_glyph_mtsdf_fontations::{
    FontationsOutlineSource, font_outline_source, glyph_count,
};
use skrifa::{FontRef, GlyphId};

use crate::{FillOutline, REGION, fnv1a};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FontPassEvidence {
    pub elapsed_nanoseconds: u128,
    pub generated_glyphs: u32,
    pub skipped_glyphs: u32,
    pub rejected_glyphs: u32,
    pub checksum: u32,
}

pub fn measure_font_pass(
    font: FontRef<'_>,
    glyph_count: u16,
    generator: &mut MtsdfGenerator,
) -> FontPassEvidence {
    let start = Instant::now();
    let mut generated_glyphs = 0_u32;
    let mut skipped_glyphs = 0_u32;
    let mut rejected_glyphs = 0_u32;
    let mut checksum = 2_166_136_261_u32;
    for raw_glyph_id in 0..glyph_count {
        let glyph_id = GlyphId::new(u32::from(raw_glyph_id));
        let Some(source) = font_outline_source(&font, glyph_id) else {
            skipped_glyphs += 1;
            continue;
        };
        let Ok(mut outline) = generator.read_outline(&source) else {
            rejected_glyphs += 1;
            continue;
        };
        let Ok(bytes) = outline.generate_mtsdf(REGION) else {
            rejected_glyphs += 1;
            continue;
        };
        checksum ^= fnv1a(bytes);
        checksum = checksum.wrapping_mul(16_777_619);
        generated_glyphs += 1;
    }
    black_box(checksum);
    FontPassEvidence {
        elapsed_nanoseconds: start.elapsed().as_nanos(),
        generated_glyphs,
        skipped_glyphs,
        rejected_glyphs,
        checksum,
    }
}

impl skrifa::outline::OutlinePen for FillOutline {
    fn move_to(&mut self, x: f32, y: f32) {
        FillOutline::move_to(self, f64::from(x), f64::from(y));
    }

    fn line_to(&mut self, x: f32, y: f32) {
        FillOutline::line_to(self, f64::from(x), f64::from(y));
    }

    fn quad_to(&mut self, control_x: f32, control_y: f32, x: f32, y: f32) {
        FillOutline::quad_to(
            self,
            [f64::from(control_x), f64::from(control_y)],
            [f64::from(x), f64::from(y)],
        );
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
        self.cubic_to(
            [f64::from(first_control_x), f64::from(first_control_y)],
            [f64::from(second_control_x), f64::from(second_control_y)],
            [f64::from(x), f64::from(y)],
        );
    }

    fn close(&mut self) {
        FillOutline::close(self);
    }
}

#[cfg(test)]
mod tests {
    use pmndrs_glyph_mtsdf_core::MtsdfGenerator;
    use skrifa::{FontRef, GlyphId};

    use crate::{
        EM_SIZE, FillOutline, GlyphFraming, PIXEL_RANGE, TOLERANCE, font_outline_source, measure,
        test_font,
    };

    #[test]
    fn a_glyph_drawn_away_from_its_stored_box_is_framed_where_it_is_drawn() {
        let bytes = test_font::squares_font();
        let font = FontRef::new(&bytes).expect("font");
        let mut generator = MtsdfGenerator::default();
        // Glyph 1 is stored at x 100 to 500 and drawn at its side bearing of zero.
        for glyph in [0, 1] {
            let source = font_outline_source(&font, GlyphId::new(glyph)).expect("glyph");
            let framing =
                GlyphFraming::new(source.bounds(), 1_000.0, EM_SIZE, PIXEL_RANGE).expect("framing");
            let frame = framing.frame();
            let mut fill = FillOutline::new(frame.units_per_texel_x);
            source.draw(&mut fill).expect("outline");
            fill.close();
            let mut outline = generator.read_outline(&source).expect("outline");
            let field = outline
                .generate_mtsdf_with_transform(framing.region, framing.transform)
                .expect("field");
            let agreement = measure(field, &frame, &fill);
            assert!(agreement.holds(TOLERANCE), "glyph {glyph}: {agreement:?}");
        }
    }
}
