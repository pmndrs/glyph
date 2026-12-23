//! How far glyphs move the pen, where vertical text hangs them, and how far they reach.

use super::cover::{cover, Cover};
use super::pictures::Pictures;
use super::Out;
use read_fonts::ps::cff::CffFontRef;
use read_fonts::ps::cs::CommandSink;
use read_fonts::tables::glyf::{Component, CompositeGlyphFlags, Glyf, Glyph};
use read_fonts::tables::hmtx::Hmtx;
use read_fonts::tables::loca::Loca;
use read_fonts::tables::os2::SelectionFlags;
use read_fonts::tables::vmtx::Vmtx;
use read_fonts::types::{Fixed, GlyphId};
use read_fonts::{FontRef, TableProvider};

/// Parts of parts of glyphs nested deeper are not followed.
const MOST_DEPTH: usize = 16;

/// Left, top, width, and height, which is negative.
pub type Box = [i32; 4];

/// Left, bottom, right and top.
type Sides = [f32; 4];

/// Heights and origins of the font's own glyphs, then those of the ones it only names, which are
/// empty.
pub fn vertical(font: &FontRef, shapes: &Shapes, em: i32, real: u32, all: u32, out: &mut Out) {
    let vmtx = font.vmtx().ok();
    let vorg = font.vorg().ok();
    let [above, below] = line(font, em);
    let height = |g| match &vmtx {
        None => above + below,
        Some(_) if g >= real => 0,
        Some(vmtx) => vmtx.advance(GlyphId::new(g)).map_or(em, |v| v as i32),
    };
    let origin = |g| match (&vorg, &vmtx) {
        (Some(vorg), _) => vorg.vertical_origin_y(GlyphId::new(g)) as i32,
        (None, Some(vmtx)) if shapes.outlines.is_some() => match shapes.outline(g) {
            Some([.., top]) => shapes.top(vmtx, g, MOST_DEPTH).unwrap_or(top as i32),
            None => em,
        },
        // In the middle of the line.
        _ => shapes.shape(g).map_or(above, |[_, top, _, height]| {
            top + ((above + below + height) >> 1)
        }),
    };
    out.deltas((0..all).map(height));
    out.deltas((0..all).map(origin));
}

/// How far lines reach above and below the baseline.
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
            return [above, em - above];
        }
    };
    sides.map(|side| (side as i32).abs())
}

pub fn write_boxes(shapes: &Shapes, glyphs: u32, out: &mut Out) {
    let boxes: Vec<_> = (0..glyphs).map(|g| shapes.shape(g)).collect();
    out.num(glyphs);
    out.all(boxes.iter().map(|shape| shape.is_some() as u32));
    for side in 0..4 {
        out.deltas(boxes.iter().flatten().map(|shape| shape[side]));
    }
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
            has_colors: font.colr().is_ok(),
        }
    }

    pub fn shape(&self, glyph: u32) -> Option<Box> {
        if let Some(shape) = self.pictures.shape(glyph) {
            return Some(shape);
        }
        let cover = self.has_colors.then(|| cover(self.font, glyph)).flatten();
        let sides = match cover {
            // The whole units around an outline.
            None => {
                let [left, bottom, right, top] = self.outline(glyph)?;
                [left.floor(), bottom.floor(), right.ceil(), top.ceil()].map(|v| v as i32)
            }
            Some(Cover::Box(sides)) => sides,
            // Those nearest to what is painted.
            Some(Cover::Glyphs(layers)) => {
                let all = layers.iter().filter_map(|layer| self.outline(*layer));
                let all = all.filter(|sides| *sides != [0.0; 4]).reduce(|a, b| {
                    [
                        a[0].min(b[0]),
                        a[1].min(b[1]),
                        a[2].max(b[2]),
                        a[3].max(b[3]),
                    ]
                });
                all.unwrap_or_default().map(|v| (v + 0.5).floor() as i32)
            }
        };
        let [left, bottom, right, top] = sides;
        Some([left, top, right - left, bottom - top])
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
