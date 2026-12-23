//! How far the points of quadratic outlines reach. What a glyph says of its own box can be out of
//! date, and does not matter where it is painted.

use super::metrics::Sides;
use read_fonts::tables::glyf::{Anchor, Component, CompositeGlyphFlags, Glyf, Glyph};
use read_fonts::tables::hmtx::Hmtx;
use read_fonts::tables::loca::Loca;
use read_fonts::types::{GlyphId, Point};

/// Glyphs nested deeper, or in more parts, are not drawn.
const MOST_DEPTH: usize = 64;
const MOST_PARTS: usize = 2048;

type Place = [f32; 2];

pub struct Pen<'a> {
    pub loca: &'a Loca<'a>,
    pub glyf: &'a Glyf<'a>,
    pub hmtx: Option<&'a Hmtx<'a>>,
}

/// Points of the parts drawn so far, and the glyphs that the next part is within.
#[derive(Default)]
struct Drawn {
    points: Vec<Place>,
    within: Vec<GlyphId>,
    parts: usize,
}

impl Pen<'_> {
    /// Left, bottom, right and top of all points, those that only pull at curves among them.
    pub fn reach(&self, glyph: GlyphId) -> Option<Sides> {
        let mut drawn = Drawn::default();
        let start = self.draw(glyph, &mut drawn)?;
        let first = drawn.points.first()?;
        let sides = [first[0], first[1], first[0], first[1]];
        let [left, bottom, right, top] = drawn.points.iter().fold(sides, |all, [x, y]| {
            [
                all[0].min(*x),
                all[1].min(*y),
                all[2].max(*x),
                all[3].max(*y),
            ]
        });
        Some([left - start, bottom, right - start, top])
    }

    /// Adds the points of a glyph and tells where along the line it starts.
    fn draw(&self, id: GlyphId, drawn: &mut Drawn) -> Option<f32> {
        drawn.parts += 1;
        if drawn.within.len() > MOST_DEPTH || drawn.parts > MOST_PARTS {
            return None;
        }
        let Some(outline) = self.loca.get_glyf(id, self.glyf).ok()? else {
            return Some(0.0);
        };
        let bearing = self.hmtx.and_then(|t| t.side_bearing(id)).unwrap_or(0);
        let mut start = outline.x_min() as f32 - bearing as f32;
        let whole = match outline {
            // The library fails on outlines without points.
            Glyph::Simple(outline) if outline.num_points() == 0 => return Some(start),
            Glyph::Simple(outline) => {
                let mut points = vec![Point::<i32>::default(); outline.num_points()];
                let mut flags = vec![Default::default(); points.len()];
                outline.read_points_fast(&mut points, &mut flags).ok()?;
                let points = points.iter().map(|p| [p.x as f32, p.y as f32]);
                drawn.points.extend(points);
                return Some(start);
            }
            Glyph::Composite(whole) => whole,
        };
        drawn.within.push(id);
        for part in whole.components() {
            let glyph = GlyphId::from(part.glyph);
            // A glyph that is a part of itself is left out.
            if drawn.within.contains(&glyph) {
                continue;
            }
            let first = drawn.points.len();
            let own = self.draw(glyph, drawn)?;
            if part.flags.contains(CompositeGlyphFlags::USE_MY_METRICS) {
                start = own;
            }
            place(&part, &mut drawn.points, first);
        }
        drawn.within.pop();
        Some(start)
    }
}

/// Moves the points of a part, which are the last, to where the whole has them.
fn place(part: &Component, points: &mut [Place], first: usize) {
    let by = part.transform;
    let [xx, yx, xy, yy] = [by.xx, by.yx, by.xy, by.yy].map(|v| v.to_f32());
    let turned = |[x, y]: Place| [x * xx + y * xy, x * yx + y * yy];
    let moved = |[x, y]: Place, [dx, dy]: Place| [x + dx, y + dy];
    let offset = match part.anchor {
        Anchor::Offset { x, y } => [x as f32, y as f32],
        Anchor::Point { .. } => [0.0; 2],
    };
    let flags = part.flags;
    let is_turned_too = flags.contains(CompositeGlyphFlags::SCALED_COMPONENT_OFFSET)
        && !flags.contains(CompositeGlyphFlags::UNSCALED_COMPONENT_OFFSET);
    for point in &mut points[first..] {
        *point = match is_turned_too {
            true => turned(moved(*point, offset)),
            false => moved(turned(*point), offset),
        };
    }
    if let Anchor::Point { base, component } = part.anchor {
        let of = points[first..].get(component as usize).copied();
        if let (Some(on), Some(of)) = (points.get(base as usize).copied(), of) {
            let by = [on[0] - of[0], on[1] - of[1]];
            for point in &mut points[first..] {
                *point = moved(*point, by);
            }
        }
    }
}
