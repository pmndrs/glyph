//! Boxes of PostScript outlines.

use read_fonts::ps::{cff::CffFontRef, cs::CommandSink};
use read_fonts::types::{Fixed, GlyphId};
use read_fonts::{FontRef, TableProvider};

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

/// Left, bottom, right and top of every glyph that can be drawn; all zero where nothing is.
pub fn postscript(font: &FontRef) -> Option<Vec<Option<[i32; 4]>>> {
    let cff = match (font.cff(), font.cff2()) {
        (Ok(table), _) => CffFontRef::new_cff(table.offset_data().as_bytes(), 0, None),
        (_, Ok(table)) => CffFontRef::new_cff2(table.offset_data().as_bytes(), None),
        _ => return None,
    }
    .ok()?;
    let subfonts: Vec<_> = (0..cff.num_subfonts())
        .map(|i| cff.subfont(i, &[]).ok())
        .collect();
    let bounds = |glyph: GlyphId| {
        let subfont = subfonts.get(cff.subfont_index(glyph)? as usize)?.as_ref()?;
        let mut points = Points::default();
        cff.evaluate_charstring(subfont, glyph, &[], &mut points)
            .ok()?;
        let [left, bottom, right, top] = points.sides.unwrap_or_default();
        let down = |side: Fixed| side.to_bits() >> 16;
        let up = |side: Fixed| -(-side.to_bits() >> 16);
        let [mut left, mut right] = [down(left), up(right)];
        let [mut bottom, mut top] = [down(bottom), up(top)];
        // What has no width or no height is at the origin.
        if left == right {
            (left, right) = (0, 0);
        }
        if bottom == top {
            (bottom, top) = (0, 0);
        }
        Some([left, bottom, right, top])
    };
    Some(
        (0..cff.num_glyphs())
            .map(|glyph| bounds(GlyphId::new(glyph)))
            .collect(),
    )
}
