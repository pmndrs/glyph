//! What hosts ask of a font besides glyphs: its line metrics, and where carets go in ligatures.

use super::{metrics::line, Out};
use crate::compiler::{base, coverage, definitions};
use read_fonts::tables::gdef::CaretValue;
use read_fonts::tables::glyf::Glyph;
use read_fonts::tables::layout::DeviceOrVariationIndex;
use read_fonts::types::GlyphId;
use read_fonts::{FontRef, TableProvider};

/// Line metrics, and which heights the font leaves out: cap 1, x 2.
pub struct Lines {
    pub units_per_em: u16,
    /// Ascender, descender, line gap, cap height and x height.
    pub metrics: [i32; 5],
    pub missing: u32,
}

pub fn lines(font: &FontRef) -> Lines {
    let os2 = font.os2().ok();
    // Fonts leave these out by writing nothing, zero or less.
    let height = |height: Option<i16>| height.map_or(0, |h| h.max(0) as i32);
    let cap = height(os2.as_ref().and_then(|t| t.s_cap_height()));
    let x = height(os2.as_ref().and_then(|t| t.sx_height()));
    let em = base::units_per_em(font) as i32;
    let [above, below, gap] = line(font, em);
    let or = |height: i32, other: i32| if height == 0 { other } else { height };
    Lines {
        units_per_em: em as u16,
        metrics: [
            above,
            below,
            gap,
            or(cap, ((em * 66 + 50) / 100).min(u16::MAX as i32)),
            or(x, em / 2),
        ],
        missing: (cap == 0) as u32 | ((x == 0) as u32) << 1,
    }
}

/// Writes what a font says, with its metrics as they are by default.
pub fn write(font: &FontRef, metrics: [i32; 5], out: &mut Out) {
    let lines = lines(font);
    out.num(lines.units_per_em as u32);
    out.num(lines.missing);
    let carets = carets(font).unwrap_or_default();
    out.num(carets.len() as u32);
    out.ascending(carets.iter().map(|c| c.0));
    out.all(carets.iter().map(|c| c.1.len() as u32));
    out.deltas(metrics);
    out.deltas(carets.iter().flat_map(|c| &c.1).map(|caret| caret.0));
}

/// Where a caret is, and what else the font says of it.
type Caret<'a> = (i32, Option<DeviceOrVariationIndex<'a>>);

/// Ligatures whose carets are all known, with their places in ascending order.
pub fn carets<'a>(font: &FontRef<'a>) -> Option<Vec<(u32, Vec<Caret<'a>>)>> {
    let list = definitions(font)?.lig_caret_list()?.ok()?;
    let covered = coverage(&list.coverage().ok()?);
    let mut all = Vec::new();
    for (glyph, index) in covered {
        let glyph = GlyphId::from(glyph);
        if glyph.to_u32() >= base::glyph_count(font) {
            break;
        }
        let Ok(ligature) = list.lig_glyphs().get(index as usize) else {
            continue;
        };
        let place = |caret: Option<CaretValue<'a>>| match caret? {
            CaretValue::Format1(caret) => Some((caret.coordinate() as i32, None)),
            CaretValue::Format2(caret) => {
                Some((point(font, glyph, caret.caret_value_point_index())?, None))
            }
            CaretValue::Format3(caret) => Some((caret.coordinate() as i32, caret.device().ok())),
        };
        let carets = ligature.caret_values();
        let places: Option<Vec<_>> = carets.iter().map(|c| place(c.ok())).collect();
        if let Some(mut places) = places.filter(|p| !p.is_empty()) {
            places.sort_by_key(|caret| caret.0);
            all.push((glyph.to_u32(), places));
        }
    }
    Some(all)
}

/// Where a point of a simple outline is along the line.
fn point(font: &FontRef, glyph: GlyphId, point: u16) -> Option<i32> {
    match base::Glyphs::new(font)?.get(glyph)?? {
        Glyph::Simple(outline) => Some(outline.points().nth(point as usize)?.x as i32),
        Glyph::Composite(_) => None,
    }
}
