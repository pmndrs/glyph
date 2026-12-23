//! Advances, where glyphs go in vertical text, and how large they are.

use super::boxes::{joined, Outlines};
use super::cover::{cover, Cover};
use super::ir::Ir;
use super::Out;
use crate::format::*;
use crate::program::wire::{HAS_VERTICAL, LISTS_HEIGHTS, LISTS_ORIGINS};
use read_fonts::tables::bitmap::{BitmapData, BitmapMetrics};
use read_fonts::tables::glyf::{CompositeGlyphFlags, Glyph};
use read_fonts::tables::os2::SelectionFlags;
use read_fonts::types::{GlyphId, Tag};
use read_fonts::{FontRef, TableProvider};
use std::collections::BTreeMap;
use std::ops::Range;

/// Left, top, width and height, with y up, so heights are negative.
type Box = [i32; 4];

/// `real` glyphs are the font's own; others have no advance. A deleted glyph has the metrics after
/// those of all others. Boxes are written where marks are placed by them.
pub fn write(font: &FontRef, ir: Ir, real: usize, places_marks: bool, out: &mut Out) {
    let glyphs = 0..ir.glyphs() as u32 + 1;
    let at = ir.section(S_ADVANCES);
    let half = ir.w(H_UPEM) as i32 / 2;
    let advance = |g: u32| match ir.w(at) as usize {
        _ if g as usize >= real => 0,
        0 => half,
        n => ir.w(at + 1 + (g as usize).min(n - 1)) as i32,
    };
    out.deltas(glyphs.clone().map(advance));
    let has_vertical = ir.section(S_VERTICAL) != 0;
    let vertical =
        has_vertical.then(|| Vertical::new(font, ir.w(H_UPEM) as i32, glyphs.clone(), real));
    let centers = vertical.as_ref().is_some_and(|v| v.origins.is_none());
    let boxes: Vec<_> = if places_marks || centers {
        let shapes = Shapes::new(font);
        (0..ir.glyphs() as u32).map(|g| shapes.around(g)).collect()
    } else {
        Vec::new()
    };
    match vertical {
        Some(vertical) => vertical.write(&boxes, places_marks, out),
        None => out.num(0),
    }
    if !places_marks {
        out.num(0);
        return;
    }
    out.num(boxes.len() as u32);
    out.all(boxes.iter().map(|b| b.is_some() as u32));
    for side in 0..4 {
        out.deltas(boxes.iter().flatten().map(|b| b[side]));
    }
}

struct Vertical {
    /// How far the line reaches above and below: what the font has no numbers for goes by it.
    line: [i32; 2],
    heights: Option<Vec<i32>>,
    origins: Option<Vec<i32>>,
}

impl Vertical {
    fn new(font: &FontRef, em: i32, glyphs: Range<u32>, real: usize) -> Self {
        let vmtx = font.vmtx().ok();
        let origins = match (font.vorg(), &vmtx, font.glyf()) {
            (Ok(vorg), ..) => {
                let origin = |g| vorg.vertical_origin_y(GlyphId::new(g)) as i32;
                Some(glyphs.clone().map(origin).collect())
            }
            (_, Some(_), Ok(_)) => {
                let origin = |g| top(font, GlyphId::new(g), &mut Vec::new());
                Some(glyphs.clone().map(|g| origin(g).unwrap_or(em)).collect())
            }
            _ => None,
        };
        let heights = vmtx.map(|vmtx| {
            let height = |g| match vmtx.advance(GlyphId::new(g)) {
                _ if g as usize >= real => 0,
                height => height.map_or(em, i32::from),
            };
            glyphs.map(height).collect()
        });
        Self {
            line: line(font, em).map(i32::abs),
            heights,
            origins,
        }
    }

    fn write(&self, boxes: &[Option<Box>], has_boxes: bool, out: &mut Out) {
        let [above, below] = self.line;
        // With boxes in the program, it can center glyphs itself.
        let origins = self.origins.clone().or_else(|| {
            let origin =
                |b: &Option<Box>| b.map_or(above, |b| b[1] + ((above + below + b[3]) >> 1));
            let deleted = std::iter::once(above);
            (!has_boxes).then(|| boxes.iter().map(origin).chain(deleted).collect())
        });
        let lists = |column: &Option<Vec<i32>>, flag| if column.is_some() { flag } else { 0 };
        out.num(
            HAS_VERTICAL | lists(&self.heights, LISTS_HEIGHTS) | lists(&origins, LISTS_ORIGINS),
        );
        self.line.into_iter().for_each(|side| out.signed(side));
        for column in [&self.heights, &origins].into_iter().flatten() {
            mostly_one(column, out);
        }
    }
}

/// A column by its most common value and the others, or if that is longer, as differences.
fn mostly_one(column: &[i32], out: &mut Out) {
    let mut counts = BTreeMap::new();
    for value in column {
        *counts.entry(*value).or_insert(0) += 1;
    }
    let most = counts.iter().max_by_key(|c| c.1).map_or(0, |c| *c.0);
    let others = || column.iter().enumerate().filter(|c| *c.1 != most);
    let mut short = Out::default();
    short.num(others().count() as u32 + 1);
    short.signed(most);
    short.ascending(others().map(|c| c.0 as u32));
    short.deltas(others().map(|c| *c.1));
    let mut long = Out::default();
    long.num(0);
    long.deltas(column.iter().copied());
    let shorter = if short.0.len() < long.0.len() {
        short
    } else {
        long
    };
    out.0.extend(shorter.0);
}

/// The ascender and descender the font asks to be set by.
fn line(font: &FontRef, em: i32) -> [i32; 2] {
    let os2 = font.os2().ok().filter(|os2| {
        let asks = SelectionFlags::USE_TYPO_METRICS;
        os2.fs_selection().contains(asks)
    });
    match (os2, font.hhea()) {
        (Some(os2), _) => [os2.s_typo_ascender(), os2.s_typo_descender()].map(i32::from),
        (_, Ok(hhea)) => [hhea.ascender(), hhea.descender()].map(|side| side.to_i16() as i32),
        _ => {
            let above = (em as f32 * 0.8) as i32;
            [above, above - em]
        }
    }
}

/// Where the vertical bearing of an outline starts. Outlines made of others can take theirs.
fn top(font: &FontRef, id: GlyphId, above: &mut Vec<GlyphId>) -> Option<i32> {
    if above.len() > 64 {
        return None;
    }
    let glyf = font.glyf().ok()?;
    let outline = font.loca(None).ok()?.get_glyf(id, &glyf).ok()?;
    let bearing = font.vmtx().ok()?.side_bearing(id).unwrap_or(0) as i32;
    let mut place = outline.as_ref().map_or(0, |g| g.y_max() as i32) + bearing;
    if let Some(Glyph::Composite(outline)) = outline {
        above.push(id);
        for part in outline.components() {
            let gives = part.flags.contains(CompositeGlyphFlags::USE_MY_METRICS);
            if gives && !above.contains(&part.glyph.into()) {
                place = top(font, part.glyph.into(), above)?;
            }
        }
        above.pop();
    }
    Some(place)
}

/// The ways a font can show glyphs.
struct Shapes<'a> {
    font: &'a FontRef<'a>,
    em: f32,
    outlines: Outlines<'a>,
}

impl<'a> Shapes<'a> {
    fn new(font: &'a FontRef<'a>) -> Self {
        let em = font.head().map_or(1000, |head| head.units_per_em());
        Self {
            font,
            em: em as f32,
            outlines: Outlines::new(font, em),
        }
    }

    fn around(&self, glyph: u32) -> Option<Box> {
        if let Some(found) = self.picture(glyph).or_else(|| self.bitmap(glyph)) {
            return Some(found);
        }
        let nearest = |v: f64| (v + 0.5).floor() as i32;
        match cover(self.font, glyph) {
            None => {
                let [left, bottom, right, top] = self.outlines.sides(glyph)?;
                // In single precision a sum just past a whole number is that number.
                let [left, bottom] = [left, bottom].map(|v| (v as f32).floor() as i32);
                let [right, top] = [right, top].map(|v| (v as f32).ceil() as i32);
                Some([left, top, right - left, bottom - top])
            }
            Some(Cover::Box([left, bottom, right, top])) => {
                Some([left, top, right - left, bottom - top])
            }
            Some(Cover::Glyphs(layers)) => {
                let layers = layers
                    .iter()
                    .filter_map(|layer| self.outlines.sides(*layer));
                let all = layers.filter(|sides| *sides != [0.0; 4]).reduce(joined);
                let [left, bottom, right, top] = all.unwrap_or_default().map(nearest);
                Some([left, top, right - left, bottom - top])
            }
        }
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
        let most = |size: &read_fonts::tables::bitmap::BitmapSize| size.ppem_x().max(size.ppem_y());
        let sizes = places.bitmap_sizes().iter();
        let size = sizes.reduce(|a, b| if most(b) > most(a) { b } else { a })?;
        if size.ppem_x() == 0 || size.ppem_y() == 0 {
            return None;
        }
        let place = size.location(places.offset_data(), GlyphId::new(glyph));
        let place = place.ok().filter(|place| matches!(place.format, 17 | 18))?;
        let BitmapData { metrics, .. } = data.data(&place).ok()?;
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

fn scaled(v: i32, by: f32) -> i32 {
    (v as f32 * by + 0.5).floor() as i32
}
