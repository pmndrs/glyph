//! Outlines as sums over the regions of a design: what is needed of them is how far they reach,
//! at every position a font can take.

use super::curves::Curves;
use read_fonts::tables::glyf::{Anchor, CompositeGlyphFlags, Glyf, Glyph, SimpleGlyph, Transform};
use read_fonts::tables::gvar::{GlyphDelta, Gvar};
use read_fonts::tables::loca::Loca;
use read_fonts::tables::variations::{TupleVariation, VariationRegion};
use read_fonts::types::{GlyphId, Point};
use read_fonts::{FontRef, TableProvider};

/// A number, and what each term adds to it where the term's region is reached in full. Terms past
/// the end add nothing.
#[derive(Clone, Default, PartialEq, Debug)]
pub struct Form {
    pub base: f32,
    pub by: Vec<f32>,
}

impl Form {
    fn of(base: f32) -> Self {
        Self {
            base,
            by: Vec::new(),
        }
    }

    fn at(&self, term: usize) -> f32 {
        self.by.get(term).copied().unwrap_or(0.0)
    }

    pub fn add(&mut self, term: usize, by: f32) {
        if by != 0.0 {
            if self.by.len() <= term {
                self.by.resize(term + 1, 0.0);
            }
            self.by[term] += by;
        }
    }

    /// `self * a + other * b`.
    fn mix(&self, a: f32, other: &Self, b: f32) -> Self {
        let terms = self.by.len().max(other.by.len());
        let mut by: Vec<f32> = (0..terms)
            .map(|term| self.at(term) * a + other.at(term) * b)
            .collect();
        while by.last() == Some(&0.0) {
            by.pop();
        }
        Self {
            base: self.base * a + other.base * b,
            by,
        }
    }

    /// The same with other terms before its own.
    fn after(mut self, terms: usize) -> Self {
        self.by.splice(0..0, core::iter::repeat_n(0.0, terms));
        self
    }

    pub fn minus(&self, other: &Self) -> Self {
        self.mix(1.0, other, -1.0)
    }

    /// The least this can be, each region being reached by anything from nothing to all.
    pub fn least(&self) -> f64 {
        let below = self.by.iter().map(|by| by.min(0.0) as f64);
        self.base as f64 + below.sum::<f64>()
    }

    pub fn is_fixed(&self) -> bool {
        self.by.iter().all(|by| *by == 0.0)
    }
}

pub type Place = [Form; 2];

/// Points of a glyph, and its sides along and across the line: left, right, top and bottom.
pub struct Outline {
    pub points: Vec<Place>,
    pub sides: [Form; 4],
}

/// Where a region is along each axis: start, peak and end.
pub type Tents = Vec<[i16; 4]>;

/// The regions of terms.
#[derive(Default)]
pub struct Terms {
    /// Whether how far they reach is found in double precision.
    pub is_fine: bool,
    pub all: Vec<Tents>,
}

pub enum Outlines<'a> {
    Quadratic(Quadratics<'a>),
    Cubic(Curves<'a>),
}

impl<'a> Outlines<'a> {
    pub fn new(font: &'a FontRef<'a>) -> Option<Self> {
        let quadratics = Quadratics::new(font).map(Self::Quadratic);
        quadratics.or_else(|| Curves::new(font).map(Self::Cubic))
    }

    /// A glyph away from the default position, and the regions of its forms, or nothing for one
    /// that cannot be read.
    pub fn read(&mut self, glyph: u32, with_points: bool) -> Option<(Outline, Terms)> {
        match self {
            Self::Quadratic(outlines) => {
                let outline = outlines.read(glyph, with_points)?;
                let all = std::mem::take(&mut outlines.terms);
                Some((outline, Terms { is_fine: true, all }))
            }
            Self::Cubic(curves) => {
                let points = match with_points {
                    true => curves.points(GlyphId::new(glyph))?,
                    false => Vec::new(),
                };
                let outline = Outline {
                    points,
                    sides: Default::default(),
                };
                let all = curves.regions.clone();
                Some((
                    outline,
                    Terms {
                        is_fine: false,
                        all,
                    },
                ))
            }
        }
    }

    /// The points of glyphs drawn on top of each other, from where each of them starts.
    pub fn stack(&mut self, layers: &[u32]) -> Option<(Vec<Place>, Terms)> {
        let (mut all, mut terms) = (Vec::new(), Terms::default());
        for layer in layers {
            let (outline, own) = self.read(*layer, true)?;
            let start = &outline.sides[0];
            let points = outline
                .points
                .iter()
                .map(|[x, y]| [x.minus(start), y.clone()].map(|form| form.after(terms.all.len())));
            all.extend(points);
            terms.is_fine = own.is_fine;
            terms.all.extend(own.all);
        }
        Some((all, terms))
    }
}

pub struct Quadratics<'a> {
    font: &'a FontRef<'a>,
    loca: Loca<'a>,
    glyf: Glyf<'a>,
    gvar: Option<Gvar<'a>>,
    /// Regions of the terms of the glyph being read.
    terms: Vec<Tents>,
    edges: usize,
}

impl<'a> Quadratics<'a> {
    fn new(font: &'a FontRef<'a>) -> Option<Self> {
        Some(Self {
            font,
            loca: font.loca(None).ok()?,
            glyf: font.glyf().ok()?,
            gvar: font.gvar().ok(),
            terms: Vec::new(),
            edges: 0,
        })
    }

    fn read(&mut self, glyph: u32, with_points: bool) -> Option<Outline> {
        self.terms.clear();
        self.edges = 0;
        self.glyph(GlyphId::new(glyph), &mut Vec::new(), with_points)
    }

    fn glyph(
        &mut self,
        id: GlyphId,
        above: &mut Vec<GlyphId>,
        with_points: bool,
    ) -> Option<Outline> {
        self.edges += 1;
        if above.len() > 64 || self.edges > 2048 {
            return None;
        }
        let outline = self.loca.get_glyf(id, &self.glyf).ok()?;
        let (mut places, ends): (Vec<[f32; 2]>, Vec<usize>) = match &outline {
            None => (Vec::new(), Vec::new()),
            Some(Glyph::Simple(outline)) => simple(outline),
            Some(Glyph::Composite(outline)) => {
                let place = |anchor| match anchor {
                    Anchor::Offset { x, y } => [x as f32, y as f32],
                    Anchor::Point { .. } => [0.0; 2],
                };
                let parts = outline.components().map(|part| place(part.anchor));
                (parts.collect(), Vec::new())
            }
        };
        let own = places.len();
        places.extend(self.sides(id, &outline).map(|side| side.map(|v| v as f32)));
        let mut forms: Vec<Place> = places.iter().map(|p| p.map(Form::of)).collect();
        self.vary(id, &places, &ends, &mut forms);
        let sides = forms.split_off(own);
        let [left, right, top, bottom]: [Place; 4] = sides.try_into().ok()?;
        let ([left, _], [right, _], [_, top], [_, bottom]) = (left, right, top, bottom);
        let mut sides = [left, right, top, bottom];
        let Some(Glyph::Composite(outline)) = outline else {
            return Some(Outline {
                points: forms,
                sides,
            });
        };
        let mut points: Vec<Place> = Vec::new();
        above.push(id);
        for (part, moved) in outline.components().zip(&forms) {
            // A glyph that is a part of itself is left out.
            if above.contains(&part.glyph.into()) {
                continue;
            }
            let gives_sides = part.flags.contains(CompositeGlyphFlags::USE_MY_METRICS);
            if !with_points && !gives_sides {
                continue;
            }
            let inner = self.glyph(part.glyph.into(), above, with_points)?;
            if gives_sides {
                sides = inner.sides;
            }
            let scaled = part
                .flags
                .contains(CompositeGlyphFlags::SCALED_COMPONENT_OFFSET)
                && !part
                    .flags
                    .contains(CompositeGlyphFlags::UNSCALED_COMPONENT_OFFSET);
            let place = |[x, y]: &Place| match scaled {
                true => turned(&part.transform, &[plus(x, &moved[0]), plus(y, &moved[1])]),
                false => {
                    let [x, y] = turned(&part.transform, &[x.clone(), y.clone()]);
                    [plus(&x, &moved[0]), plus(&y, &moved[1])]
                }
            };
            let first = points.len();
            points.extend(inner.points.iter().map(place));
            if let Anchor::Point { base, component } = part.anchor {
                let (on, of) = (
                    points.get(base as usize),
                    points[first..].get(component as usize),
                );
                if let (Some(on), Some(of)) = (on, of) {
                    let by = [0, 1].map(|side| on[side].minus(&of[side]));
                    for point in &mut points[first..] {
                        *point = [0, 1].map(|side| plus(&point[side], &by[side]));
                    }
                }
            }
        }
        above.pop();
        Some(Outline { points, sides })
    }

    /// The points that stand for the sides of a glyph.
    fn sides(&self, id: GlyphId, outline: &Option<Glyph>) -> [[i32; 2]; 4] {
        let (left, top) = outline
            .as_ref()
            .map_or((0, 0), |g| (g.x_min() as i32, g.y_max() as i32));
        let along = self.font.hmtx().ok();
        let across = self.font.vmtx().ok();
        let along = along.as_ref().map(|t| (t.side_bearing(id), t.advance(id)));
        let across = across.as_ref().map(|t| (t.side_bearing(id), t.advance(id)));
        let units = self.font.head().map_or(1000, |head| head.units_per_em()) as i32;
        let of = |found: Option<(Option<i16>, Option<u16>)>, or: i32| {
            let (bearing, advance) = found.unwrap_or_default();
            (
                bearing.unwrap_or(0) as i32,
                advance.map_or(or, |advance| advance as i32),
            )
        };
        let (bearing, advance) = of(along, units / 2);
        let left = left - bearing;
        let (bearing, height) = of(across, units);
        let top = top + bearing;
        [[left, 0], [left + advance, 0], [0, top], [0, top - height]]
    }

    /// Adds the terms of a glyph's own tuples to its points.
    fn vary(&mut self, id: GlyphId, places: &[[f32; 2]], ends: &[usize], forms: &mut [Place]) {
        let Some(gvar) = &self.gvar else { return };
        let axes = gvar.axis_count() as usize;
        let Ok(Some(data)) = gvar.glyph_variation_data(id) else {
            return;
        };
        for tuple in data.tuples() {
            let Some(tents) = tents(&tuple, axes) else {
                continue;
            };
            let mut given: Vec<Option<[f32; 2]>> = vec![None; places.len()];
            for delta in tuple.deltas() {
                if let Some(given) = given.get_mut(delta.position as usize) {
                    let [x, y] = given.unwrap_or_default();
                    *given = Some([x + delta.x_delta as f32, y + delta.y_delta as f32]);
                }
            }
            let mut start = 0;
            for end in ends {
                infer(&places[start..=*end], &mut given[start..=*end]);
                start = end + 1;
            }
            let term = self.terms.len();
            self.terms.push(tents);
            for (form, by) in forms.iter_mut().zip(given) {
                let [x, y] = by.unwrap_or_default();
                form[0].add(term, x);
                form[1].add(term, y);
            }
        }
    }
}

/// Where a region of a store is.
pub fn tents_of(region: &VariationRegion) -> Tents {
    let along = region.region_axes().iter().enumerate();
    let tents = along.filter_map(|(axis, along)| {
        let ends = [along.start_coord(), along.peak_coord(), along.end_coord()];
        crate::compiler::variations::tent(axis, ends.map(|end| end.to_bits()))
    });
    tents.collect()
}

fn plus(a: &Form, b: &Form) -> Form {
    a.mix(1.0, b, 1.0)
}

fn turned(by: &Transform, [x, y]: &Place) -> Place {
    if *by == Transform::default() {
        return [x.clone(), y.clone()];
    }
    let [xx, yx, xy, yy] = [by.xx, by.yx, by.xy, by.yy].map(|v| v.to_f32());
    [x.mix(xx, y, xy), x.mix(yx, y, yy)]
}

fn simple(outline: &SimpleGlyph) -> (Vec<[f32; 2]>, Vec<usize>) {
    let mut points = vec![Point::<i32>::default(); outline.num_points()];
    let mut flags = vec![Default::default(); points.len()];
    if outline.read_points_fast(&mut points, &mut flags).is_err() {
        return (Vec::new(), Vec::new());
    }
    let ends = outline.end_pts_of_contours().iter();
    let ends = ends.map(|end| end.get() as usize);
    (
        points.iter().map(|p| [p.x as f32, p.y as f32]).collect(),
        ends.scan(None, |last, end| {
            // Ends out of order close nothing.
            let is_next = last.is_none_or(|last| end > last);
            *last = Some(end);
            is_next.then_some(end)
        })
        .filter(|end| *end < outline.num_points())
        .collect(),
    )
}

fn tents(tuple: &TupleVariation<GlyphDelta>, axes: usize) -> Option<Tents> {
    let peak = tuple.peak();
    if peak.len() != axes {
        return None;
    }
    let ends = tuple.intermediate_start().zip(tuple.intermediate_end());
    let along = (0..axes).filter_map(|axis| {
        let peak = peak.get(axis)?.to_bits();
        let (start, end) = match &ends {
            Some((start, end)) => (start.get(axis)?.to_bits(), end.get(axis)?.to_bits()),
            None => (peak.min(0), peak.max(0)),
        };
        crate::compiler::variations::tent(axis, [start, peak, end])
    });
    Some(along.collect())
}

/// Moves the points of a contour that a tuple leaves out by what it does to those around them.
fn infer(places: &[[f32; 2]], given: &mut [Option<[f32; 2]>]) {
    let known: Vec<usize> = (0..given.len()).filter(|i| given[*i].is_some()).collect();
    if known.is_empty() || known.len() == given.len() {
        return;
    }
    for i in 0..given.len() {
        if given[i].is_some() {
            continue;
        }
        let after = known.partition_point(|k| *k < i);
        let next = known[after % known.len()];
        let before = known[(after + known.len() - 1) % known.len()];
        let side = |side: usize| {
            let [a, b] = [before, next].map(|k| given[k].unwrap_or_default()[side]);
            let [from, to, at] = [before, next, i].map(|k| places[k][side]);
            let (low, high) = if from < to { (a, b) } else { (b, a) };
            if from == to {
                return if a == b { a } else { 0.0 };
            }
            if at <= from.min(to) {
                low
            } else if at >= from.max(to) {
                high
            } else {
                a + (at - from) / (to - from) * (b - a)
            }
        };
        let by = [side(0), side(1)];
        // Kept apart from those given, which alone count for the points after.
        given[i] = Some(by);
    }
}

/// Those of some numbers that can be the least of all somewhere.
pub fn least<'f>(forms: impl Iterator<Item = &'f Form>) -> Vec<Form> {
    let mut all: Vec<&Form> = forms.collect();
    all.sort_by(|a, b| {
        a.least()
            .total_cmp(&b.least())
            .then(a.base.total_cmp(&b.base))
    });
    let mut kept: Vec<Form> = Vec::new();
    for form in all {
        if !kept.iter().any(|other| form.minus(other).least() >= 0.0) {
            kept.retain(|other| other.minus(form).least() < 0.0);
            kept.push(form.clone());
        }
    }
    kept
}

pub fn negated(form: &Form) -> Form {
    Form::default().minus(form)
}
