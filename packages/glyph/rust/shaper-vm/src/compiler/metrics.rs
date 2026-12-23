//! Advances, vertical metrics and glyph boxes, by the rules of HarfRust's `glyph_metrics.rs`.

use super::out::Out;
use super::{refuse, Result};
use read_fonts::tables::vmtx::Vmtx;
use read_fonts::types::GlyphId;
use read_fonts::{FontRef, TableProvider};

pub(super) struct Basics<'a> {
    font: &'a FontRef<'a>,
    pub num_glyphs: u32,
    pub units_per_em: u16,
    pub ascent: i16,
    pub descent: i16,
}

impl<'a> Basics<'a> {
    pub fn new(font: &'a FontRef<'a>) -> Self {
        let hhea = font.hhea().ok();
        let (ascent, descent) = if let Ok(os2) = font.os2() {
            (os2.s_typo_ascender(), os2.s_typo_descender())
        } else {
            hhea.as_ref().map_or((0, 0), |hhea| {
                (hhea.ascender().to_i16(), hhea.descender().to_i16())
            })
        };
        Self {
            font,
            num_glyphs: font.maxp().map_or(0, |maxp| maxp.num_glyphs() as u32),
            units_per_em: font.head().map_or(1000, |head| head.units_per_em()),
            ascent,
            descent,
        }
    }

    /// `n advance[n]`, the last covering later glyphs.
    pub fn advances(&self, out: &mut Out) -> Result<u32> {
        let count = self.font.hhea().map_or(0, |h| h.number_of_h_metrics());
        let mut advances: Vec<u16> = self
            .font
            .hmtx()
            .map(|hmtx| hmtx.h_metrics().iter().map(|m| m.advance()).collect())
            .unwrap_or_default();
        if advances.len() < count as usize && !advances.is_empty() {
            return refuse("a truncated hmtx table");
        }
        trim(&mut advances);
        advances.insert(0, advances.len() as u16);
        Ok(out.blob(advances))
    }

    fn bounds(&self, glyph: u32) -> Option<[i16; 4]> {
        let loca = self.font.loca(None).ok()?;
        let glyf = self.font.glyf().ok()?;
        let glyph = loca.get_glyf(GlyphId::new(glyph), &glyf).ok()?;
        Some(glyph.map_or([0; 4], |g| [g.x_min(), g.y_min(), g.x_max(), g.y_max()]))
    }

    /// `n (x min, y min, x max, y max)…`, an unavailable box having x min 32767 and x max -32768.
    pub fn extents(&self, out: &mut Out) -> u32 {
        let mut words = vec![self.num_glyphs as u16];
        for glyph in 0..self.num_glyphs {
            let bounds = self.bounds(glyph).unwrap_or([i16::MAX, 0, i16::MIN, 0]);
            words.extend(bounds.map(|v| v as u16));
        }
        out.blob(words)
    }

    /// Whether a glyph is known to have no outline.
    pub fn is_empty(&self, glyph: u32) -> bool {
        let (Ok(loca), Ok(glyf)) = (self.font.loca(None), self.font.glyf()) else {
            return false;
        };
        matches!(loca.get_glyf(GlyphId::new(glyph), &glyf), Ok(None))
    }

    /// Vertical advances and origins of a number of glyphs.
    pub fn vertical_metrics(&self, count: u32) -> (Vec<i32>, Vec<i32>) {
        let vmtx: Option<Vmtx> = self.font.vmtx().ok();
        let vorg = self.font.vorg().ok();
        let line = self.ascent as i32 - self.descent as i32;
        let mut heights = Vec::new();
        let mut origins = Vec::new();
        for glyph in 0..count {
            let id = GlyphId::new(glyph);
            let height = vmtx.as_ref().and_then(|v| v.advance(id));
            heights.push(height.map_or(line, |h| h as i32));
            origins.push(match (&vorg, self.bounds(glyph)) {
                (Some(vorg), _) => vorg.vertical_origin_y(id) as i32,
                (None, Some([_, y_min, _, y_max])) => match &vmtx {
                    Some(v) => y_max as i32 + v.side_bearing(id).unwrap_or(0) as i32,
                    None => y_max as i32 + ((line - (y_max as i32 - y_min as i32)) >> 1),
                },
                (None, None) => self.ascent as i32,
            });
        }
        (heights, origins)
    }

    /// `n heights[n], n origins[n]`, each last value covering later glyphs.
    pub fn vertical(&self, out: &mut Out) -> Result<u32> {
        let (heights, origins) = self.vertical_metrics(self.num_glyphs + 1);
        let mut words = Vec::new();
        for column in [heights, origins] {
            let mut values = Vec::new();
            for value in column {
                let Ok(value) = i16::try_from(value) else {
                    return refuse("a vertical metric outside 16 bits");
                };
                values.push(value as u16);
            }
            trim(&mut values);
            words.push(values.len() as u16);
            words.extend(values);
        }
        Ok(out.blob(words))
    }
}

/// Drops trailing values equal to the one before them.
fn trim(values: &mut Vec<u16>) {
    while values.len() > 1 && values[values.len() - 1] == values[values.len() - 2] {
        values.pop();
    }
}
