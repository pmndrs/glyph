//! What hosts ask of a font besides glyphs: its line metrics, and where carets go in ligatures.

use super::{refuse, Out, Result};
use crate::compiler::sound;
use read_fonts::tables::gdef::CaretValue;
use read_fonts::tables::glyf::Glyph;
use read_fonts::types::GlyphId;
use read_fonts::{FontRef, TableProvider};

pub fn write(font: &FontRef, out: &mut Out) -> Result<()> {
    let (Ok(head), Ok(hhea)) = (font.head(), font.hhea()) else {
        return refuse("a font without head or hhea");
    };
    let os2 = font.os2().ok();
    // Fonts leave these out by writing nothing, zero or less.
    let height = |height: Option<i16>| height.and_then(|h| u16::try_from(h).ok()).unwrap_or(0);
    let cap = height(os2.as_ref().and_then(|t| t.s_cap_height()));
    let x = height(os2.as_ref().and_then(|t| t.sx_height()));
    let em = head.units_per_em() as u32;
    let or = |height: u16, other: u32| if height == 0 { other } else { height as u32 };
    out.num(em);
    out.signed(hhea.ascender().to_i16() as i32);
    out.signed(hhea.descender().to_i16() as i32);
    out.signed(hhea.line_gap().to_i16() as i32);
    out.num(or(cap, (em * 66 + 50) / 100).min(u16::MAX as u32));
    out.num(or(x, em / 2));
    out.num((cap == 0) as u32 | ((x == 0) as u32) << 1);
    let carets = carets(font).unwrap_or_default();
    out.num(carets.len() as u32);
    out.ascending(carets.iter().map(|c| c.0));
    out.all(carets.iter().map(|c| c.1.len() as u32));
    out.deltas(carets.iter().flat_map(|c| &c.1).copied());
    Ok(())
}

/// Ligatures whose carets are all known, with their places in ascending order.
fn carets(font: &FontRef) -> Option<Vec<(u32, Vec<i32>)>> {
    sound::table(font, b"GDEF", sound::has_gdef)?;
    let list = font.gdef().ok()?.lig_caret_list()?.ok()?;
    let coverage = list.coverage().ok()?;
    let mut all = Vec::new();
    for glyph in 0..font.maxp().ok()?.num_glyphs() as u32 {
        let glyph = GlyphId::new(glyph);
        let Some(index) = coverage.get(glyph) else {
            continue;
        };
        let Ok(ligature) = list.lig_glyphs().get(index as usize) else {
            continue;
        };
        let place = |caret: Option<CaretValue>| match caret? {
            CaretValue::Format1(caret) => Some(caret.coordinate() as i32),
            CaretValue::Format2(caret) => point(font, glyph, caret.caret_value_point_index()),
            // What its device table adds is for hinting, or nothing at the default instance.
            CaretValue::Format3(caret) => Some(caret.coordinate() as i32),
        };
        let places: Option<Vec<i32>> = ligature
            .caret_values()
            .iter()
            .map(|c| place(c.ok()))
            .collect();
        if let Some(mut places) = places.filter(|p| !p.is_empty()) {
            places.sort_unstable();
            all.push((glyph.to_u32(), places));
        }
    }
    Some(all)
}

/// Where a point of a simple outline is along the line.
fn point(font: &FontRef, glyph: GlyphId, point: u16) -> Option<i32> {
    let glyf = font.glyf().ok()?;
    match font.loca(None).ok()?.get_glyf(glyph, &glyf).ok()?? {
        Glyph::Simple(outline) => Some(outline.points().nth(point as usize)?.x as i32),
        Glyph::Composite(_) => None,
    }
}
