//! The paint that a font's color table puts in place of a glyph, as steps of a picture.
//!
//! Paint covers what the glyphs it goes through leave open, each moved and turned by all that it is
//! nested in. What paint covers without such a glyph has no end, and a glyph with that is not drawn.

use super::area::{self, Step, JOIN_ABOVE, JOIN_BELOW, JOIN_BOTH, JOIN_NEITHER, JOIN_SHARED};
use super::metrics::Sides;
use read_fonts::tables::colr::{Affine2x3, ClipBox, Colr, CompositeMode, Paint, VarAffine2x3};
use read_fonts::types::{F2Dot14, FWord, GlyphId};
use read_fonts::{FontRef, ReadError, TableProvider};

/// Paint nested deeper, or in more parts, is not followed.
const MOST_DEPTH: usize = 64;
const MOST_PARTS: usize = 1 << 16;

/// The item of the store that is none.
const FIXED: u32 = u32::MAX;

/// A number of the color table, in the units of `area::Step`, and the item that varies it.
#[derive(Clone, Copy, Debug)]
pub struct Number {
    pub base: i32,
    pub item: Option<u32>,
}

#[derive(Clone, Copy, Debug)]
pub enum Shape {
    Glyph(u32),
    Given(Given),
}

/// A box a font gives as left, bottom, right and top, and the first of the items that vary them.
#[derive(Clone, Copy, Debug)]
pub struct Given {
    pub sides: [i16; 4],
    pub first: Option<u32>,
}

type Steps = Vec<Step<Number, Shape>>;

/// What the box of a painted glyph comes from.
pub enum Cover {
    /// Other glyphs, one on top of another.
    Glyphs(Vec<u32>),
    Given(Given),
    Picture(Steps),
}

impl Cover {
    /// Finds what is painted for a glyph, if anything is.
    pub fn new(font: &FontRef, glyph: u32) -> Option<Self> {
        let colr = font.colr().ok()?;
        let id = GlyphId::new(glyph);
        if let Some(given) = clip(&colr, id) {
            return Some(Self::Given(given));
        }
        let Ok(Some((paint, _))) = colr.v1_base_glyph(id) else {
            let layers = colr.v0_base_glyph(id).ok()??;
            let layers = layers.filter_map(|layer| Some(colr.v0_layer(layer).ok()?.0.to_u32()));
            return Some(Self::Glyphs(layers.collect()));
        };
        let mut brush = Brush {
            colr: &colr,
            steps: Vec::new(),
            parts: MOST_PARTS,
        };
        brush.paint(Ok(paint), MOST_DEPTH);
        Some(match stacked(&brush.steps) {
            Some(glyphs) => Self::Glyphs(glyphs),
            None => Self::Picture(brush.steps),
        })
    }

    /// Left, bottom, right and top where the font has its default position, for glyphs that reach
    /// as far as `outline` says.
    pub fn sides(&self, outline: &dyn Fn(u32) -> Option<Sides>) -> Sides {
        match self {
            Self::Given(given) => given.sides.map(f32::from),
            Self::Glyphs(glyphs) => {
                let steps = glyphs.iter().flat_map(|glyph| {
                    let shape = Step::Open(Shape::Glyph(*glyph));
                    [shape, Step::Fill, Step::Close]
                });
                reach(steps, outline)
            }
            Self::Picture(steps) => reach(steps.iter().copied(), outline),
        }
    }
}

fn reach(
    steps: impl Iterator<Item = Step<Number, Shape>>,
    outline: &dyn Fn(u32) -> Option<Sides>,
) -> Sides {
    let shape = |shape| match shape {
        Shape::Glyph(glyph) => outline(glyph),
        Shape::Given(given) => Some(given.sides.map(f32::from)),
    };
    area::reach(steps.map(|step| step.with(|number| number.base as f32, shape))).unwrap_or_default()
}

/// The glyphs of a picture that is nothing but glyphs on top of each other.
fn stacked(steps: &Steps) -> Option<Vec<u32>> {
    let mut glyphs = Vec::new();
    let mut open = None;
    for step in steps {
        match (step, open) {
            (Step::Open(Shape::Glyph(glyph)), None) => open = Some(*glyph),
            (Step::Fill, Some(glyph)) => {
                if glyphs.last() != Some(&glyph) {
                    glyphs.push(glyph);
                }
            }
            (Step::Close, Some(_)) => open = None,
            (Step::Group | Step::Join(JOIN_BOTH), _) => {}
            _ => return None,
        }
    }
    Some(glyphs)
}

fn clip(colr: &Colr, glyph: GlyphId) -> Option<Given> {
    let (sides, first) = match colr.v1_clip_box(glyph).ok()?? {
        ClipBox::Format1(clip) => (
            [clip.x_min(), clip.y_min(), clip.x_max(), clip.y_max()],
            FIXED,
        ),
        ClipBox::Format2(clip) => (
            [clip.x_min(), clip.y_min(), clip.x_max(), clip.y_max()],
            clip.var_index_base(),
        ),
    };
    Some(Given {
        sides: sides.map(|v| v.to_i16()),
        first: Some(first).filter(|first| *first != FIXED),
    })
}

/// Numbers in the order of the items that vary them, from the first.
fn numbers<const N: usize>(all: [i32; N], first: u32) -> [Number; N] {
    std::array::from_fn(|i| Number {
        base: all[i],
        item: Some(first)
            .filter(|first| *first != FIXED)
            .map(|first| first.wrapping_add(i as u32)),
    })
}

fn part(v: F2Dot14) -> i32 {
    v.to_bits() as i32
}

fn unit(v: FWord) -> i32 {
    v.to_i16() as i32
}

fn fixed_matrix(m: &Affine2x3) -> [Number; 6] {
    let all = [m.xx(), m.yx(), m.xy(), m.yy(), m.dx(), m.dy()];
    numbers(all.map(|v| v.to_bits()), FIXED)
}

fn varied_matrix(m: &VarAffine2x3) -> [Number; 6] {
    let all = [m.xx(), m.yx(), m.xy(), m.yy(), m.dx(), m.dy()];
    numbers(all.map(|v| v.to_bits()), m.var_index_base())
}

/// The same scale both ways.
fn uniform([scale, x, y]: [Number; 3]) -> [Number; 4] {
    [scale, scale, x, y]
}

struct Brush<'a> {
    colr: &'a Colr<'a>,
    steps: Steps,
    /// How many more parts are followed.
    parts: usize,
}

impl Brush<'_> {
    fn within(
        &mut self,
        first: Step<Number, Shape>,
        paint: Result<Paint, ReadError>,
        depth: usize,
    ) {
        let last = match first {
            Step::Open(_) => Step::Close,
            _ => Step::Back,
        };
        self.steps.push(first);
        self.paint(paint, depth);
        self.steps.push(last);
    }

    fn paint(&mut self, paint: Result<Paint, ReadError>, depth: usize) {
        let (Ok(paint), Some(parts), Some(depth)) =
            (paint, self.parts.checked_sub(1), depth.checked_sub(1))
        else {
            return;
        };
        self.parts = parts;
        let (turn, inner) = match &paint {
            Paint::Solid(_)
            | Paint::VarSolid(_)
            | Paint::LinearGradient(_)
            | Paint::VarLinearGradient(_)
            | Paint::RadialGradient(_)
            | Paint::VarRadialGradient(_)
            | Paint::SweepGradient(_)
            | Paint::VarSweepGradient(_) => return self.steps.push(Step::Fill),
            Paint::ColrLayers(layers) => {
                let first = layers.first_layer_index() as usize;
                for layer in first..first + layers.num_layers() as usize {
                    let paint = self.colr.v1_layer(layer).map(|layer| layer.0);
                    self.paint(paint, depth);
                }
                return;
            }
            Paint::ColrGlyph(other) => {
                let id = GlyphId::from(other.glyph_id());
                let Ok(Some((paint, _))) = self.colr.v1_base_glyph(id) else {
                    return;
                };
                return match clip(self.colr, id) {
                    Some(given) => self.within(Step::Open(Shape::Given(given)), Ok(paint), depth),
                    None => self.paint(Ok(paint), depth),
                };
            }
            Paint::Composite(both) => {
                self.steps.push(Step::Group);
                self.paint(both.backdrop_paint(), depth);
                self.steps.push(Step::Group);
                self.paint(both.source_paint(), depth);
                self.steps.push(Step::Join(match both.composite_mode() {
                    CompositeMode::Clear => JOIN_NEITHER,
                    CompositeMode::Src | CompositeMode::SrcOut => JOIN_ABOVE,
                    CompositeMode::Dest | CompositeMode::DestOut => JOIN_BELOW,
                    CompositeMode::SrcIn | CompositeMode::DestIn => JOIN_SHARED,
                    _ => JOIN_BOTH,
                }));
                return self.steps.push(Step::Join(JOIN_BOTH));
            }
            Paint::Glyph(p) => {
                let shape = Shape::Glyph(p.glyph_id().to_u32());
                (Step::Open(shape), p.paint())
            }
            Paint::Transform(p) => match p.transform() {
                Ok(m) => (Step::Matrix(fixed_matrix(&m)), p.paint()),
                Err(_) => return,
            },
            Paint::VarTransform(p) => match p.transform() {
                Ok(m) => (Step::Matrix(varied_matrix(&m)), p.paint()),
                Err(_) => return,
            },
            Paint::Translate(p) => {
                let by = [p.dx(), p.dy()].map(unit);
                (Step::Shift(numbers(by, FIXED)), p.paint())
            }
            Paint::VarTranslate(p) => {
                let by = [p.dx(), p.dy()].map(unit);
                (Step::Shift(numbers(by, p.var_index_base())), p.paint())
            }
            Paint::Scale(p) => {
                let by = [p.scale_x(), p.scale_y()].map(part);
                (Step::Scale(numbers(by, FIXED)), p.paint())
            }
            Paint::VarScale(p) => {
                let by = [p.scale_x(), p.scale_y()].map(part);
                (Step::Scale(numbers(by, p.var_index_base())), p.paint())
            }
            Paint::ScaleAroundCenter(p) => {
                let ([x, y], [at_x, at_y]) = (
                    [p.scale_x(), p.scale_y()].map(part),
                    [p.center_x(), p.center_y()].map(unit),
                );
                let by = numbers([x, y, at_x, at_y], FIXED);
                (Step::ScaleAround(by), p.paint())
            }
            Paint::VarScaleAroundCenter(p) => {
                let ([x, y], [at_x, at_y]) = (
                    [p.scale_x(), p.scale_y()].map(part),
                    [p.center_x(), p.center_y()].map(unit),
                );
                let by = numbers([x, y, at_x, at_y], p.var_index_base());
                (Step::ScaleAround(by), p.paint())
            }
            Paint::ScaleUniform(p) => {
                let [by] = numbers([part(p.scale())], FIXED);
                (Step::Scale([by; 2]), p.paint())
            }
            Paint::VarScaleUniform(p) => {
                let [by] = numbers([part(p.scale())], p.var_index_base());
                (Step::Scale([by; 2]), p.paint())
            }
            Paint::ScaleUniformAroundCenter(p) => {
                let by = [part(p.scale()), unit(p.center_x()), unit(p.center_y())];
                (Step::ScaleAround(uniform(numbers(by, FIXED))), p.paint())
            }
            Paint::VarScaleUniformAroundCenter(p) => {
                let by = [part(p.scale()), unit(p.center_x()), unit(p.center_y())];
                let by = uniform(numbers(by, p.var_index_base()));
                (Step::ScaleAround(by), p.paint())
            }
            Paint::Rotate(p) => (Step::Turn(numbers([part(p.angle())], FIXED)), p.paint()),
            Paint::VarRotate(p) => {
                let by = numbers([part(p.angle())], p.var_index_base());
                (Step::Turn(by), p.paint())
            }
            Paint::RotateAroundCenter(p) => {
                let by = [part(p.angle()), unit(p.center_x()), unit(p.center_y())];
                (Step::TurnAround(numbers(by, FIXED)), p.paint())
            }
            Paint::VarRotateAroundCenter(p) => {
                let by = [part(p.angle()), unit(p.center_x()), unit(p.center_y())];
                let by = numbers(by, p.var_index_base());
                (Step::TurnAround(by), p.paint())
            }
            Paint::Skew(p) => {
                let by = [p.x_skew_angle(), p.y_skew_angle()].map(part);
                (Step::Lean(numbers(by, FIXED)), p.paint())
            }
            Paint::VarSkew(p) => {
                let by = [p.x_skew_angle(), p.y_skew_angle()].map(part);
                (Step::Lean(numbers(by, p.var_index_base())), p.paint())
            }
            Paint::SkewAroundCenter(p) => {
                let ([x, y], [at_x, at_y]) = (
                    [p.x_skew_angle(), p.y_skew_angle()].map(part),
                    [p.center_x(), p.center_y()].map(unit),
                );
                let by = numbers([x, y, at_x, at_y], FIXED);
                (Step::LeanAround(by), p.paint())
            }
            Paint::VarSkewAroundCenter(p) => {
                let ([x, y], [at_x, at_y]) = (
                    [p.x_skew_angle(), p.y_skew_angle()].map(part),
                    [p.center_x(), p.center_y()].map(unit),
                );
                let by = numbers([x, y, at_x, at_y], p.var_index_base());
                (Step::LeanAround(by), p.paint())
            }
        };
        self.within(turn, inner, depth);
    }
}
