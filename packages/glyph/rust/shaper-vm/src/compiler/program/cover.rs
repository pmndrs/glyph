//! How far the paint reaches that a font's color table puts in place of a glyph.
//!
//! Paint covers what the glyphs it goes through leave open, each moved and turned by all that it is
//! nested in. What paint covers without such a glyph has no end, and a glyph with that is not drawn.

use super::metrics::Sides;
use core::f32::consts::PI;
use read_fonts::tables::colr::{ClipBox, Colr, CompositeMode, Paint};
use read_fonts::types::{F2Dot14, FWord, GlyphId};
use read_fonts::FontRef;
use read_fonts::{ReadError, TableProvider};
use std::cell::Cell;

/// Paint nested deeper, or in more parts, is not followed.
const MOST_DEPTH: usize = 64;
const MOST_PARTS: usize = 1 << 16;

#[derive(Clone, Copy)]
enum Area {
    Nothing,
    Within(Sides),
    Everything,
}

impl Area {
    fn new(sides: Sides) -> Self {
        let [left, bottom, right, top] = sides;
        if left < right && bottom < top {
            Self::Within(sides)
        } else {
            Self::Nothing
        }
    }

    fn and(self, other: Self) -> Self {
        match (self, other) {
            (Self::Nothing, _) | (_, Self::Nothing) => Self::Nothing,
            (Self::Everything, area) | (area, Self::Everything) => area,
            (Self::Within(a), Self::Within(b)) => Self::new([
                a[0].max(b[0]),
                a[1].max(b[1]),
                a[2].min(b[2]),
                a[3].min(b[3]),
            ]),
        }
    }

    fn or(self, other: Self) -> Self {
        match (self, other) {
            (Self::Everything, _) | (_, Self::Everything) => Self::Everything,
            (Self::Nothing, area) | (area, Self::Nothing) => area,
            (Self::Within(a), Self::Within(b)) => Self::Within([
                a[0].min(b[0]),
                a[1].min(b[1]),
                a[2].max(b[2]),
                a[3].max(b[3]),
            ]),
        }
    }
}

/// `x` goes to `x * m[0] + y * m[2] + m[4]`, and `y` to `x * m[1] + y * m[3] + m[5]`.
type Matrix = [f32; 6];

const STILL: Matrix = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

/// What `inner` does, then `outer`.
fn after(outer: Matrix, inner: Matrix) -> Matrix {
    let [a, b, c, d, e, f] = outer;
    let [xx, yx, xy, yy, x, y] = inner;
    [
        a * xx + c * yx,
        b * xx + d * yx,
        a * xy + c * yy,
        b * xy + d * yy,
        a * x + c * y + e,
        b * x + d * y + f,
    ]
}

fn moved([a, b, c, d, e, f]: Matrix, sides: Sides) -> Sides {
    let [left, bottom, right, top] = sides;
    let corners = [(left, bottom), (left, top), (right, bottom), (right, top)];
    let corners = corners.map(|(x, y)| (e + a * x + c * y, f + b * x + d * y));
    let nothing = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
    corners.iter().fold(nothing, |all, (x, y)| {
        [
            all[0].min(*x),
            all[1].min(*y),
            all[2].max(*x),
            all[3].max(*y),
        ]
    })
}

fn scale(x: F2Dot14, y: F2Dot14) -> Matrix {
    [x.to_f32(), 0.0, 0.0, y.to_f32(), 0.0, 0.0]
}

fn rotate(angle: F2Dot14) -> Matrix {
    let (sin, cos) = (angle.to_f32() * PI).sin_cos();
    [cos, sin, -sin, cos, 0.0, 0.0]
}

fn skew(x: F2Dot14, y: F2Dot14) -> Matrix {
    let [x, y] = [x, y].map(|angle| (angle.to_f32() * PI).tan());
    [1.0, y, -x, 1.0, 0.0, 0.0]
}

fn shift(x: FWord, y: FWord) -> Matrix {
    let [x, y] = [x, y].map(|v| v.to_i16() as f32);
    [1.0, 0.0, 0.0, 1.0, x, y]
}

fn around(x: FWord, y: FWord, turn: Matrix) -> Matrix {
    let there = shift(x, y);
    let back = [1.0, 0.0, 0.0, 1.0, -there[4], -there[5]];
    after(after(there, turn), back)
}

/// Left, bottom, right and top of what is painted for a glyph, or `None` if it is not painted.
pub fn cover(font: &FontRef, glyph: u32, outline: &dyn Fn(u32) -> Option<Sides>) -> Option<Sides> {
    let colr = font.colr().ok()?;
    let id = GlyphId::new(glyph);
    if let Some(sides) = clip(&colr, id) {
        return Some(sides);
    }
    let brush = Brush {
        colr: &colr,
        outline,
        parts: Cell::new(MOST_PARTS),
    };
    let area = if let Ok(Some((paint, _))) = colr.v1_base_glyph(id) {
        brush.paint(Ok(paint), STILL, Area::Everything, MOST_DEPTH)
    } else {
        let layers = colr.v0_base_glyph(id).ok()??;
        layers.fold(Area::Nothing, |all, layer| match colr.v0_layer(layer) {
            Ok((glyph, _)) => all.or(brush.shape(glyph.to_u32(), STILL)),
            Err(_) => all,
        })
    };
    Some(match area {
        Area::Within(sides) => sides,
        Area::Nothing | Area::Everything => Sides::default(),
    })
}

fn clip(colr: &Colr, glyph: GlyphId) -> Option<Sides> {
    let sides = match colr.v1_clip_box(glyph).ok()?? {
        ClipBox::Format1(clip) => [clip.x_min(), clip.y_min(), clip.x_max(), clip.y_max()],
        ClipBox::Format2(clip) => [clip.x_min(), clip.y_min(), clip.x_max(), clip.y_max()],
    };
    Some(sides.map(|v| v.to_i16() as f32))
}

struct Brush<'a> {
    colr: &'a Colr<'a>,
    outline: &'a dyn Fn(u32) -> Option<Sides>,
    /// How many more parts are followed.
    parts: Cell<usize>,
}

impl Brush<'_> {
    fn shape(&self, glyph: u32, at: Matrix) -> Area {
        match (self.outline)(glyph) {
            Some(sides) if sides != Sides::default() => Area::new(moved(at, sides)),
            _ => Area::Nothing,
        }
    }

    /// What paint covers, seen through `open`.
    fn paint(&self, paint: Result<Paint, ReadError>, at: Matrix, open: Area, depth: usize) -> Area {
        let (Ok(paint), Some(parts), Some(depth)) =
            (paint, self.parts.get().checked_sub(1), depth.checked_sub(1))
        else {
            return Area::Nothing;
        };
        self.parts.set(parts);
        let on = |by, paint| self.paint(paint, after(at, by), open, depth);
        match paint {
            Paint::Solid(_)
            | Paint::VarSolid(_)
            | Paint::LinearGradient(_)
            | Paint::VarLinearGradient(_)
            | Paint::RadialGradient(_)
            | Paint::VarRadialGradient(_)
            | Paint::SweepGradient(_)
            | Paint::VarSweepGradient(_) => open,
            Paint::ColrLayers(layers) => {
                let first = layers.first_layer_index() as usize;
                let layers = first..first + layers.num_layers() as usize;
                layers.fold(Area::Nothing, |all, layer| {
                    let paint = self.colr.v1_layer(layer).map(|layer| layer.0);
                    all.or(self.paint(paint, at, open, depth))
                })
            }
            Paint::Glyph(shape) => {
                let open = open.and(self.shape(shape.glyph_id().to_u32(), at));
                self.paint(shape.paint(), at, open, depth)
            }
            Paint::ColrGlyph(other) => {
                let id = GlyphId::from(other.glyph_id());
                let open = match clip(self.colr, id) {
                    Some(sides) => open.and(Area::new(moved(at, sides))),
                    None => open,
                };
                match self.colr.v1_base_glyph(id) {
                    Ok(Some((paint, _))) => self.paint(Ok(paint), at, open, depth),
                    _ => Area::Nothing,
                }
            }
            Paint::Composite(both) => {
                let below = self.paint(both.backdrop_paint(), at, open, depth);
                let above = self.paint(both.source_paint(), at, open, depth);
                match both.composite_mode() {
                    CompositeMode::Clear => Area::Nothing,
                    CompositeMode::Src | CompositeMode::SrcOut => above,
                    CompositeMode::Dest | CompositeMode::DestOut => below,
                    CompositeMode::SrcIn | CompositeMode::DestIn => below.and(above),
                    _ => below.or(above),
                }
            }
            Paint::Transform(p) => match p.transform() {
                Ok(m) => on(
                    [m.xx(), m.yx(), m.xy(), m.yy(), m.dx(), m.dy()].map(|v| v.to_f32()),
                    p.paint(),
                ),
                Err(_) => Area::Nothing,
            },
            Paint::VarTransform(p) => match p.transform() {
                Ok(m) => on(
                    [m.xx(), m.yx(), m.xy(), m.yy(), m.dx(), m.dy()].map(|v| v.to_f32()),
                    p.paint(),
                ),
                Err(_) => Area::Nothing,
            },
            Paint::Translate(p) => on(shift(p.dx(), p.dy()), p.paint()),
            Paint::VarTranslate(p) => on(shift(p.dx(), p.dy()), p.paint()),
            Paint::Scale(p) => on(scale(p.scale_x(), p.scale_y()), p.paint()),
            Paint::VarScale(p) => on(scale(p.scale_x(), p.scale_y()), p.paint()),
            Paint::ScaleAroundCenter(p) => {
                let by = scale(p.scale_x(), p.scale_y());
                on(around(p.center_x(), p.center_y(), by), p.paint())
            }
            Paint::VarScaleAroundCenter(p) => {
                let by = scale(p.scale_x(), p.scale_y());
                on(around(p.center_x(), p.center_y(), by), p.paint())
            }
            Paint::ScaleUniform(p) => on(scale(p.scale(), p.scale()), p.paint()),
            Paint::VarScaleUniform(p) => on(scale(p.scale(), p.scale()), p.paint()),
            Paint::ScaleUniformAroundCenter(p) => {
                let by = scale(p.scale(), p.scale());
                on(around(p.center_x(), p.center_y(), by), p.paint())
            }
            Paint::VarScaleUniformAroundCenter(p) => {
                let by = scale(p.scale(), p.scale());
                on(around(p.center_x(), p.center_y(), by), p.paint())
            }
            Paint::Rotate(p) => on(rotate(p.angle()), p.paint()),
            Paint::VarRotate(p) => on(rotate(p.angle()), p.paint()),
            Paint::RotateAroundCenter(p) => {
                let by = rotate(p.angle());
                on(around(p.center_x(), p.center_y(), by), p.paint())
            }
            Paint::VarRotateAroundCenter(p) => {
                let by = rotate(p.angle());
                on(around(p.center_x(), p.center_y(), by), p.paint())
            }
            Paint::Skew(p) => on(skew(p.x_skew_angle(), p.y_skew_angle()), p.paint()),
            Paint::VarSkew(p) => on(skew(p.x_skew_angle(), p.y_skew_angle()), p.paint()),
            Paint::SkewAroundCenter(p) => {
                let by = skew(p.x_skew_angle(), p.y_skew_angle());
                on(around(p.center_x(), p.center_y(), by), p.paint())
            }
            Paint::VarSkewAroundCenter(p) => {
                let by = skew(p.x_skew_angle(), p.y_skew_angle());
                on(around(p.center_x(), p.center_y(), by), p.paint())
            }
        }
    }
}
