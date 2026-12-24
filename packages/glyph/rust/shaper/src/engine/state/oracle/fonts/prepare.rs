//! Prepares font files, which takes the compiler.

use alloc::{
    string::{String, ToString},
    vec,
    vec::Vec,
};

use read_fonts::{FontRef, TableProvider, types::GlyphId};

use super::PreparedFont;

impl PreparedFont {
    pub fn new(sfnt: Vec<u8>) -> Result<Self, String> {
        let font = FontRef::new(&sfnt).map_err(|error| error.to_string())?;
        let glyph_count = u32::from(font.maxp().map_err(|e| e.to_string())?.num_glyphs());
        let boxes = GlyphBoxes::new(&font)?;
        let mut extents = vec![0_u8; glyph_count as usize * 8];
        let mut availability = vec![0_u8; (glyph_count as usize).div_ceil(8)];
        // Glyph 0 stays unavailable and boxless, as a baked font reports its missing glyph.
        for glyph in 1..glyph_count {
            let Some(ink) = boxes.ink(glyph) else {
                continue;
            };
            let at = glyph as usize * 8;
            for (slot, value) in ink.into_iter().enumerate() {
                extents[at + slot * 2..at + slot * 2 + 2].copy_from_slice(&value.to_le_bytes());
            }
            availability[glyph as usize >> 3] |= 1 << (glyph & 7);
        }
        Ok(Self {
            bytes: sfnt,
            extents,
            availability,
            glyph_count,
        })
    }

    /// What `new` reads in a build without the compiler.
    pub fn packed(&self) -> Result<Vec<u8>, String> {
        let program =
            crate::shaping::compile_font(&self.bytes).ok_or("the font does not compile")?;
        let count = self.glyph_count.to_le_bytes();
        Ok([&count[..], &self.extents, &self.availability, &program].concat())
    }
}

struct GlyphBoxes<'a> {
    font: &'a FontRef<'a>,
    outlines: Option<(
        read_fonts::tables::loca::Loca<'a>,
        read_fonts::tables::glyf::Glyf<'a>,
    )>,
    cap_height: i16,
}

impl<'a> GlyphBoxes<'a> {
    fn new(font: &'a FontRef<'a>) -> Result<Self, String> {
        let outlines = match (font.loca(None), font.glyf()) {
            (Ok(loca), Ok(glyf)) => Some((loca, glyf)),
            _ => None,
        };
        let units_per_em = font.head().map_err(|e| e.to_string())?.units_per_em();
        Ok(Self {
            font,
            outlines,
            cap_height: i16::try_from(u32::from(units_per_em) * 7 / 10).unwrap_or(i16::MAX),
        })
    }

    /// `[x_min, y_min, x_max, y_max]`, or `None` for a glyph that draws nothing.
    fn ink(&self, glyph: u32) -> Option<[i16; 4]> {
        match &self.outlines {
            Some((loca, glyf)) => {
                let outline = loca.get_glyf(GlyphId::new(glyph), glyf).ok()??;
                let ink = [
                    outline.x_min(),
                    outline.y_min(),
                    outline.x_max(),
                    outline.y_max(),
                ];
                (ink[0] < ink[2] && ink[1] < ink[3]).then_some(ink)
            }
            None => self.synthetic_ink(glyph),
        }
    }

    fn synthetic_ink(&self, glyph: u32) -> Option<[i16; 4]> {
        let hmtx = self.font.hmtx().ok()?;
        let advance = i32::from(hmtx.advance(GlyphId::new(glyph))?);
        if advance == 0 {
            return None;
        }
        let bearing = i32::from(hmtx.side_bearing(GlyphId::new(glyph)).unwrap_or(0));
        let right = (advance - bearing).max(bearing + 1);
        // Vary the vertical box by glyph id so line ink is not one constant per font.
        let descent = (glyph % 7) as i32 * 30;
        let ascent = i32::from(self.cap_height) + (glyph % 5) as i32 * 40;
        Some([
            i16::try_from(bearing).ok()?,
            i16::try_from(-descent).ok()?,
            i16::try_from(right).ok()?,
            i16::try_from(ascent).ok()?,
        ])
    }
}
