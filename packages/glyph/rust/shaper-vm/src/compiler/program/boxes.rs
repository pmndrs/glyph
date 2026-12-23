//! Boxes of outlines.

use read_fonts::ps::{cff::CffFontRef, cs::CommandSink};
use read_fonts::types::{Fixed, GlyphId, Tag};
use read_fonts::{FontRef, TableProvider};

/// Left, bottom, right and top.
pub type Sides = [f64; 4];

pub fn joined(a: Sides, b: Sides) -> Sides {
    [
        a[0].min(b[0]),
        a[1].min(b[1]),
        a[2].max(b[2]),
        a[3].max(b[3]),
    ]
}

/// The least and greatest place of any point, control points included. HarfBuzz does not look for
/// where a curve really ends either.
#[derive(Default)]
struct Points {
    /// Where the pen was put down. That counts once something is drawn from there.
    start: Option<(Fixed, Fixed)>,
    sides: Option<[Fixed; 4]>,
}

impl Points {
    fn add(&mut self, points: &[(Fixed, Fixed)]) {
        for (x, y) in self.start.take().iter().chain(points) {
            let [left, bottom, right, top] = self.sides.unwrap_or([*x, *y, *x, *y]);
            self.sides = Some([left.min(*x), bottom.min(*y), right.max(*x), top.max(*y)]);
        }
    }
}

impl CommandSink for Points {
    fn move_to(&mut self, x: Fixed, y: Fixed) {
        self.start = Some((x, y));
    }
    fn line_to(&mut self, x: Fixed, y: Fixed) {
        self.add(&[(x, y)]);
    }
    fn curve_to(&mut self, ax: Fixed, ay: Fixed, bx: Fixed, by: Fixed, x: Fixed, y: Fixed) {
        self.add(&[(ax, ay), (bx, by), (x, y)]);
    }
    fn close(&mut self) {}
}

pub struct Outlines<'a> {
    font: &'a FontRef<'a>,
    cubic: Option<CffFontRef<'a>>,
}

impl<'a> Outlines<'a> {
    pub fn new(font: &'a FontRef<'a>, em: u16) -> Self {
        let table = |tag| Some(font.table_data(Tag::new(tag))?.as_bytes());
        let of = |tag| CffFontRef::new(table(tag)?, 0, Some(em as i32)).ok();
        Self {
            font,
            cubic: of(b"CFF2").or_else(|| of(b"CFF ")),
        }
    }

    /// Of a glyph that can be drawn; all zero where nothing is.
    pub fn sides(&self, glyph: u32) -> Option<Sides> {
        let id = GlyphId::new(glyph);
        if self.font.glyf().is_ok() {
            return self.quadratic(id);
        }
        let cubic = self.cubic.as_ref()?;
        let part = cubic.subfont(cubic.subfont_index(id)?, &[]).ok()?;
        let mut points = Points::default();
        cubic
            .evaluate_charstring(&part, id, &[], &mut points)
            .ok()?;
        let [mut left, mut bottom, mut right, mut top] =
            points.sides.unwrap_or_default().map(Fixed::to_f64);
        // What has no width or no height is at the origin.
        if left == right {
            (left, right) = (0.0, 0.0);
        }
        if bottom == top {
            (bottom, top) = (0.0, 0.0);
        }
        Some([left, bottom, right, top])
    }

    fn quadratic(&self, id: GlyphId) -> Option<Sides> {
        let glyf = self.font.glyf().ok()?;
        let Some(outline) = self.font.loca(None).ok()?.get_glyf(id, &glyf).ok()? else {
            return Some([0.0; 4]);
        };
        let [x_min, x_max] = [outline.x_min(), outline.x_max()].map(i32::from);
        let [y_min, y_max] = [outline.y_min(), outline.y_max()].map(i32::from);
        // An outline starts where the metrics say, not where its box does.
        let bearing = self.font.hmtx().ok().and_then(|hmtx| hmtx.side_bearing(id));
        let left = bearing.map_or(x_min.min(x_max), i32::from);
        let right = left + (x_max - x_min).abs();
        Some([left, y_min.min(y_max), right, y_max.max(y_min)].map(f64::from))
    }
}
