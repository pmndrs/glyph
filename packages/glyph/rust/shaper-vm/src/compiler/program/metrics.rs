//! How far glyphs move the pen, where vertical text hangs them, and how far they reach.

use super::colors::is_sound;
use super::cover::Cover;
use super::drawn::Pen;
use super::pictures::Pictures;
use super::{Out, Set};
use crate::program::wire::{HAS_VERTICAL, LISTS_HEIGHTS, LISTS_ORIGINS};
use read_fonts::ps::cff::CffFontRef;
use read_fonts::ps::cs::CommandSink;
use read_fonts::tables::glyf::{Component, CompositeGlyphFlags, Glyf, Glyph};
use read_fonts::tables::hmtx::Hmtx;
use read_fonts::tables::loca::Loca;
use read_fonts::tables::os2::SelectionFlags;
use read_fonts::tables::vmtx::Vmtx;
use read_fonts::types::{Fixed, GlyphId};
use read_fonts::{FontRef, TableProvider};
use std::collections::BTreeMap;

/// Parts of parts of glyphs nested deeper are not followed.
const MOST_DEPTH: usize = 16;

/// Left, top, width, and height, which is negative.
pub type Box = [i32; 4];

/// Left, bottom, right and top.
pub type Sides = [f32; 4];

/// What a font says of vertical text, but for what follows from the line and the boxes of glyphs.
pub struct Upright {
    /// How far above the baseline the line starts and ends.
    pub line: [i32; 2],
    pub heights: Option<Vec<i32>>,
    pub origins: Option<Vec<i32>>,
}

/// Heights and origins of the font's own glyphs, then those of the ones it only names, which are
/// empty, as deleted ones are.
pub fn vertical(
    font: &FontRef,
    shapes: &Shapes,
    em: i32,
    [real, all]: [u32; 2],
    has_boxes: bool,
) -> Upright {
    let vmtx = font.vmtx().ok();
    let vorg = font.vorg().ok();
    let line = line(font, em);
    let [above, below] = line.map(i32::abs);
    let height = |g| match &vmtx {
        None => above + below,
        Some(_) if g >= real => 0,
        Some(vmtx) => vmtx.advance(GlyphId::new(g)).map_or(em, |v| v as i32),
    };
    let origin = |g| match (&vorg, &vmtx) {
        (Some(vorg), _) => vorg.vertical_origin_y(GlyphId::new(g)) as i32,
        (None, Some(_))
            if shapes
                .outlines
                .as_ref()
                .is_some_and(|(loca, _)| g >= real.min(loca.len() as u32)) =>
        {
            0
        }
        (None, Some(vmtx)) if shapes.outlines.is_some() => match shapes.outline(g) {
            Some([.., top]) => shapes.top(vmtx, g, MOST_DEPTH).unwrap_or(top as i32),
            None => em,
        },
        // In the middle of the line.
        _ => shapes.shape(g).map_or(above, |[_, top, _, height]| {
            top + ((above + below + height) >> 1)
        }),
    };
    let centers = vorg.is_none() && (vmtx.is_none() || shapes.outlines.is_none());
    Upright {
        line,
        heights: vmtx.is_some().then(|| (0..all).map(height).collect()),
        origins: (!centers || !has_boxes).then(|| (0..all).map(origin).collect()),
    }
}

/// Glyphs that have a box.
#[derive(Default)]
pub struct Boxed {
    pub glyphs: Set,
    /// Those that may be marks, the glyph for missing characters among them.
    pub marks: Set,
    /// Whether the font has characters that are marks.
    pub has_marks: bool,
    /// Whether all glyphs have one, since vertical text is centered by them.
    pub is_whole: bool,
}

impl Boxed {
    pub fn has(&self, glyph: u32) -> bool {
        self.is_whole || self.glyphs.has(glyph as u16)
    }
}

impl Upright {
    pub fn write(&self, out: &mut Out) {
        let lists = [
            (&self.heights, LISTS_HEIGHTS),
            (&self.origins, LISTS_ORIGINS),
        ];
        let flags = lists.iter().filter(|(list, _)| list.is_some());
        out.num(flags.fold(HAS_VERTICAL, |all, (_, flag)| all | flag));
        self.line.iter().for_each(|side| out.signed(*side));
        for list in lists.iter().filter_map(|(list, _)| list.as_ref()) {
            mostly_one(list, out);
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

/// How far above the baseline lines start and end.
fn line(font: &FontRef, em: i32) -> [i32; 2] {
    let hhea = font.hhea().ok();
    let os2 = font.os2().ok().filter(|os2| {
        let asks = SelectionFlags::USE_TYPO_METRICS;
        hhea.is_none() || os2.fs_selection().contains(asks)
    });
    let sides = match (os2, hhea) {
        (Some(os2), _) => [os2.s_typo_ascender(), os2.s_typo_descender()],
        (_, Some(hhea)) => [hhea.ascender().to_i16(), hhea.descender().to_i16()],
        _ => {
            let above = (em as f32 * 0.8) as i32;
            return [above, above - em];
        }
    };
    sides.map(i32::from)
}

/// Top and bottom of glyphs, left and right where a mark may ask for them.
pub fn write_boxes(boxes: &[Option<Box>], boxed: &Boxed, out: &mut Out) {
    let drawn = (0..).zip(boxes);
    let boxes: Vec<_> = drawn
        .filter_map(|(g, shape)| Some((boxed.marks.has(g as u16), g, (*shape)?)))
        .collect();
    // Some, where no glyph has a box, says so. A program without the list does not know.
    let count = boxes.last().map_or(1, |last| last.1 as usize + 1);
    let mut present = vec![0; count];
    for (is_mark, g, _) in &boxes {
        present[*g as usize] = 1 + *is_mark as u32;
    }
    out.num(count as u32);
    out.all(present);
    // Glyphs stand on few heights, so these say more than distances from the last glyph.
    let mut side = |only_marks: bool, of: fn(&Box) -> i32| {
        let boxes = boxes.iter().filter(|b| b.0 || !only_marks);
        boxes.for_each(|(.., shape)| out.signed(of(shape)));
    };
    side(false, |shape| shape[1]);
    side(false, |shape| shape[1].wrapping_add(shape[3]));
    side(true, |shape| shape[0]);
    side(true, |shape| shape[0].wrapping_add(shape[2]));
}

/// Finds the boxes of glyphs.
pub struct Shapes<'a> {
    font: &'a FontRef<'a>,
    hmtx: Option<Hmtx<'a>>,
    outlines: Option<(Loca<'a>, Glyf<'a>)>,
    curves: Option<CffFontRef<'a>>,
    pictures: Pictures<'a>,
    has_colors: bool,
}

impl<'a> Shapes<'a> {
    pub fn new(font: &'a FontRef<'a>) -> Self {
        let cff2 = || {
            let data = font.cff2().ok()?.offset_data().as_bytes();
            CffFontRef::new_cff2(data, None).ok()
        };
        let cff = || {
            let data = font.cff().ok()?.offset_data().as_bytes();
            CffFontRef::new_cff(data, 0, None).ok()
        };
        Self {
            font,
            hmtx: font.hmtx().ok(),
            outlines: font.loca(None).ok().zip(font.glyf().ok()),
            curves: cff2().or_else(cff),
            pictures: Pictures::new(font),
            has_colors: font
                .colr()
                .is_ok_and(|t| is_sound(t.offset_data().as_bytes())),
        }
    }

    /// Whether the glyph is as large as a picture of it.
    pub fn is_picture(&self, glyph: u32) -> bool {
        self.pictures.shape(glyph).is_some()
    }

    pub fn shape(&self, glyph: u32) -> Option<Box> {
        if let Some(shape) = self.pictures.shape(glyph) {
            return Some(shape);
        }
        let outline = |glyph| self.drawn(glyph);
        let painted = self.has_colors.then(|| Cover::new(self.font, glyph));
        let sides = match painted.flatten() {
            // The whole units nearest to what is painted, halves away from zero, and those around
            // an outline.
            Some(cover) => cover.sides(&outline).map(|v| v.round()),
            None => {
                let [left, bottom, right, top] = self.outline(glyph)?;
                [left.floor(), bottom.floor(), right.ceil(), top.ceil()]
            }
        };
        let [left, bottom, right, top] = sides.map(|v| v as i32);
        Some([left, top, right - left, bottom - top])
    }

    /// How far what is drawn of a glyph reaches, whatever box it says it has.
    fn drawn(&self, glyph: u32) -> Option<Sides> {
        let id = GlyphId::new(glyph);
        let Some((loca, glyf)) = &self.outlines else {
            return self.curve(id);
        };
        let hmtx = self.hmtx.as_ref();
        Pen { loca, glyf, hmtx }.reach(id)
    }

    fn outline(&self, glyph: u32) -> Option<Sides> {
        let id = GlyphId::new(glyph);
        let Some((loca, glyf)) = &self.outlines else {
            return self.curve(id);
        };
        let Some(outline) = loca.get_glyf(id, glyf).ok()? else {
            return Some([0.0; 4]);
        };
        let [x_min, y_min, x_max, y_max] = [
            outline.x_min(),
            outline.y_min(),
            outline.x_max(),
            outline.y_max(),
        ]
        .map(i32::from);
        let (width, height) = ((x_max - x_min).abs(), (y_max - y_min).abs());
        if outline.number_of_contours() == 0 {
            return Some([0.0; 4]);
        }
        // Outlines are drawn from where the metrics say they start.
        let bearing = self.hmtx.as_ref().and_then(|t| t.side_bearing(id));
        let left = bearing.map_or(x_min.min(x_max), i32::from);
        let top = y_max.max(y_min);
        Some([left, top - height, left + width, top].map(|v| v as f32))
    }

    /// Where a glyph is hung from: over its top, or where one of its parts is that gives the whole
    /// its metrics.
    fn top(&self, vmtx: &Vmtx, glyph: u32, depth: usize) -> Option<i32> {
        let (loca, glyf) = self.outlines.as_ref()?;
        let id = GlyphId::new(glyph);
        let over = vmtx.side_bearing(id).map_or(0, |v| v as i32);
        let Some(outline) = loca.get_glyf(id, glyf).ok()? else {
            return Some(over);
        };
        let own = over + outline.y_max() as i32;
        let Glyph::Composite(whole) = outline else {
            return Some(own);
        };
        let gives = |part: &Component| part.flags.contains(CompositeGlyphFlags::USE_MY_METRICS);
        let part = whole.components().filter(gives).last();
        let part = part.filter(|_| depth > 0);
        part.map_or(Some(own), |part| {
            self.top(vmtx, part.glyph.to_u32(), depth - 1)
        })
    }

    fn curve(&self, glyph: GlyphId) -> Option<Sides> {
        let curves = self.curves.as_ref()?;
        let subfont = curves.subfont(curves.subfont_index(glyph)?, &[]).ok()?;
        let mut hull = Hull::default();
        let drawn = curves.evaluate_charstring(&subfont, glyph, &[], &mut hull);
        drawn.ok()?;
        let sides = hull.sides.unwrap_or_default();
        // What has no width or no height is at the origin.
        let [(left, right), (bottom, top)] = sides.map(|(low, high)| {
            if low < high {
                (low.to_f32(), high.to_f32())
            } else {
                (0.0, 0.0)
            }
        });
        Some([left, bottom, right, top])
    }
}

/// The least and most of the points of curves, those that only pull at them among them.
#[derive(Default)]
struct Hull {
    at: [Fixed; 2],
    sides: Option<[(Fixed, Fixed); 2]>,
}

impl Hull {
    fn see(&mut self, point: [Fixed; 2]) {
        let sides = self.sides.get_or_insert(point.map(|v| (v, v)));
        for ((low, high), v) in sides.iter_mut().zip(point) {
            (*low, *high) = ((*low).min(v), (*high).max(v));
        }
    }
    fn draw(&mut self, points: &[[Fixed; 2]]) {
        self.see(self.at);
        for point in points {
            self.see(*point);
            self.at = *point;
        }
    }
}

impl CommandSink for Hull {
    fn move_to(&mut self, x: Fixed, y: Fixed) {
        self.at = [x, y];
    }
    fn line_to(&mut self, x: Fixed, y: Fixed) {
        self.draw(&[[x, y]]);
    }
    fn curve_to(&mut self, ax: Fixed, ay: Fixed, bx: Fixed, by: Fixed, x: Fixed, y: Fixed) {
        self.draw(&[[ax, ay], [bx, by], [x, y]]);
    }
    fn close(&mut self) {}
}
