//! Outlines as sums over the regions of a design: what is needed of them is how far they reach,
//! at every position a font can take.

use super::curves::Curves;
use read_fonts::tables::glyf::{Anchor, CompositeGlyphFlags, Glyf, Glyph, SimpleGlyph, Transform};
use read_fonts::tables::gvar::{GlyphDelta, Gvar};
use read_fonts::tables::loca::Loca;
use read_fonts::tables::variations::{TupleVariation, VariationRegion};
use read_fonts::types::{GlyphId, Point};
use read_fonts::{FontRef, TableProvider};
use std::collections::HashMap;
use std::rc::Rc;

/// A number, and what each term adds to it where the term's region is reached in full. Terms past
/// the end add nothing.
#[derive(Clone, Default, PartialEq, Debug)]
pub struct Form {
    pub base: f32,
    pub by: Vec<f32>,
}

impl Form {
    pub fn of(base: f32) -> Self {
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
    fn after(&self, terms: usize) -> Self {
        let none = core::iter::repeat_n(0.0, terms);
        Self {
            base: self.base,
            by: none.chain(self.by.iter().copied()).collect(),
        }
    }

    fn minus(&self, other: &Self) -> Self {
        self.mix(1.0, other, -1.0)
    }

    /// The least this can be, each region being reached by anything from nothing to all.
    pub fn least(&self) -> f64 {
        let below = self.by.iter().map(|by| by.min(0.0) as f64);
        self.base as f64 + below.sum::<f64>()
    }

    /// Whether nothing in this is less than the same in another.
    fn has_all_over(&self, other: &Self) -> bool {
        let terms = self.by.len().max(other.by.len());
        self.base >= other.base && (0..terms).all(|term| self.at(term) >= other.at(term))
    }

    pub fn is_fixed(&self) -> bool {
        self.by.iter().all(|by| *by == 0.0)
    }
}

/// A number that single precision adds up as HarfBuzz does: some of it on its own, and then together.
/// Another order comes to a unit more or less where the sum is all but a whole number.
#[derive(Clone, Default, PartialEq, Debug)]
pub struct Sum {
    /// All of it.
    pub whole: Form,
    pub parts: Option<Rc<[Sum; 2]>>,
}

impl From<Form> for Sum {
    fn from(whole: Form) -> Self {
        Self { whole, parts: None }
    }
}

impl Sum {
    fn is_nothing(&self) -> bool {
        self.whole.base == 0.0 && self.whole.is_fixed()
    }

    /// Whether nothing in this is less than the same in another, added up in the same order.
    /// Rounding cannot turn such numbers around.
    fn has_all_over(&self, other: &Self) -> bool {
        match (&self.parts, &other.parts) {
            (None, None) => self.whole.has_all_over(&other.whole),
            (Some(a), Some(b)) => a[0].has_all_over(&b[0]) && a[1].has_all_over(&b[1]),
            _ => false,
        }
    }

    pub fn plus(&self, other: &Self) -> Self {
        if other.is_nothing() {
            return self.clone();
        }
        if self.is_nothing() {
            return other.clone();
        }
        Self {
            whole: self.whole.mix(1.0, &other.whole, 1.0),
            parts: Some(Rc::new([self.clone(), other.clone()])),
        }
    }

    pub fn minus(&self, other: &Self) -> Self {
        self.plus(&other.negated())
    }

    pub fn negated(&self) -> Self {
        self.each(&|form| Form::default().minus(form))
    }

    fn each(&self, change: &impl Fn(&Form) -> Form) -> Self {
        let parts = self.parts.as_ref();
        Self {
            whole: change(&self.whole),
            parts: parts.map(|parts| Rc::new(parts.each_ref().map(|part| part.each(change)))),
        }
    }

    /// `self * a + other * b`. Parts of numbers that are scaled are no longer kept apart.
    fn mix(&self, a: f32, other: &Self, b: f32) -> Self {
        match (a, b) {
            (1.0, 0.0) => self.clone(),
            (0.0, 1.0) => other.clone(),
            (-1.0, 0.0) => self.negated(),
            (0.0, -1.0) => other.negated(),
            _ => self.whole.mix(a, &other.whole, b).into(),
        }
    }
}

pub type Place = [Sum; 2];

/// Points of a glyph, and its sides along and across the line: left, right, top and bottom.
pub struct Outline {
    pub points: Vec<Place>,
    pub sides: [Sum; 4],
}

/// Where a region is along each axis: start, peak and end.
pub type Tents = Vec<[i16; 4]>;

#[derive(Clone)]
pub struct Term {
    /// Whose it is. Only with others of the same glyph is it added up.
    pub glyph: GlyphId,
    pub tents: Tents,
    pub order: Order,
}

/// When a term is added to a number.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Order {
    /// Whether it is added to those right before it first, and with them to the rest.
    pub joins: bool,
    /// Whether it joins only where some term that is not late is reached too.
    pub is_late: bool,
}

/// The regions of terms.
#[derive(Default)]
pub struct Terms {
    pub all: Vec<Term>,
    /// Whether HarfBuzz adds them up in double precision, as it does for cubic outlines.
    pub is_fine: bool,
}

impl Terms {
    /// Whether the second is reached wherever the first is.
    fn has_with_it(&self, a: usize, b: usize) -> bool {
        let [a, b] = [a, b].map(|i| &self.all[i].tents);
        b.iter().all(|tent| a.contains(tent))
    }

    /// Whether two can be reached at the same place.
    pub fn can_meet(&self, a: usize, b: usize) -> bool {
        let [a, b] = [a, b].map(|i| &self.all[i].tents);
        a.iter().all(|a| {
            let mut same = b.iter().filter(|b| b[0] == a[0]);
            // At its peak one is reached even where it ends.
            let peaks = |a: &[i16; 4], b: &[i16; 4]| b[1] < a[2] && a[2] < b[3];
            same.all(|b| {
                a[1].max(b[1]) < a[3].min(b[3])
                    || a[2] == b[2]
                    || a[2] == 0
                    || b[2] == 0
                    || peaks(a, b)
                    || peaks(b, a)
            })
        })
    }

    /// Whether a term has a say even where it adds nothing. One that starts anew ends what came
    /// before it, so those after that join do not join that, unless another starts anew between
    /// them wherever this one does.
    pub fn parts(&self, term: usize, adds: impl Fn(usize) -> bool) -> bool {
        if self.all[term].order.joins {
            return false;
        }
        for next in term + 1..self.all.len() {
            if self.all[next].order.joins {
                if adds(next) && self.can_meet(term, next) {
                    return true;
                }
            } else if self.has_with_it(term, next) {
                return false;
            }
        }
        false
    }

    /// Those of a glyph that are not late, but for any that is only reached where another of them
    /// is.
    pub fn least_early(&self, glyph: GlyphId) -> Vec<usize> {
        let early: Vec<usize> = (0..self.all.len())
            .filter(|i| self.all[*i].glyph == glyph && !self.all[*i].order.is_late)
            .collect();
        let is_least = |i: &usize| {
            let mut others = early.iter().filter(|other| *other != i);
            !others.any(|other| {
                self.has_with_it(*i, *other) && (other < i || !self.has_with_it(*other, *i))
            })
        };
        let least = early.iter().copied().filter(is_least);
        least.collect()
    }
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
                let is_fine = false;
                Some((outline, Terms { all, is_fine }))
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
                let is_fine = true;
                Some((outline, Terms { all, is_fine }))
            }
        }
    }

    /// The points of glyphs drawn on top of each other, from where each of them starts.
    pub fn stack(&mut self, layers: &[u32]) -> Option<(Vec<Place>, Terms)> {
        let (mut all, mut terms) = (Vec::new(), Terms::default());
        for layer in layers {
            let (outline, own) = self.read(*layer, true)?;
            let start = &outline.sides[0];
            let points = outline.points.iter().map(|[x, y]| {
                [x.minus(start), y.clone()].map(|sum| sum.each(&|form| form.after(terms.all.len())))
            });
            all.extend(points);
            terms.all.extend(own.all);
            terms.is_fine = own.is_fine;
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
    terms: Vec<Term>,
    /// Where those of each glyph drawn as a part of it start.
    starts: HashMap<GlyphId, usize>,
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
            starts: HashMap::new(),
            edges: 0,
        })
    }

    fn read(&mut self, glyph: u32, with_points: bool) -> Option<Outline> {
        self.terms.clear();
        self.starts.clear();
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
        let mut forms: Vec<[Form; 2]> = places.iter().map(|p| p.map(Form::of)).collect();
        self.vary(id, &places, &ends, &mut forms);
        let mut forms: Vec<Place> = forms.into_iter().map(|p| p.map(Sum::from)).collect();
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
                true => turned(&part.transform, &[x.plus(&moved[0]), y.plus(&moved[1])]),
                false => {
                    let [x, y] = turned(&part.transform, &[x.clone(), y.clone()]);
                    [x.plus(&moved[0]), y.plus(&moved[1])]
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
                        *point = [0, 1].map(|side| point[side].plus(&by[side]));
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
    fn vary(&mut self, id: GlyphId, places: &[[f32; 2]], ends: &[usize], forms: &mut [[Form; 2]]) {
        let Some(gvar) = &self.gvar else { return };
        let axes = gvar.axis_count() as usize;
        let Ok(Some(data)) = gvar.glyph_variation_data(id) else {
            return;
        };
        let raw = gvar.data_for_gid(id).ok().flatten();
        let last_own = raw.and_then(|raw| last_with_own_points(raw.as_bytes(), axes));
        // A glyph that is drawn again has the same terms.
        let mut next = *self.starts.entry(id).or_insert(self.terms.len());
        let first = next;
        for (i, tuple) in data.tuples().enumerate() {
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
            let term = next;
            next += 1;
            if term == self.terms.len() {
                // It is as good as one before where it is only reached with one of them.
                let is_with = |before: &Term| {
                    !before.order.is_late && before.tents.iter().all(|tent| tents.contains(tent))
                };
                let order = Order {
                    joins: last_own.is_some() && tuple.has_deltas_for_all_points(),
                    is_late: last_own.is_some_and(|last| i > last)
                        && !self.terms[first..].iter().any(is_with),
                };
                self.terms.push(Term {
                    glyph: id,
                    tents,
                    order,
                });
            }
            for (form, by) in forms.iter_mut().zip(given) {
                let [x, y] = by.unwrap_or_default();
                form[0].add(term, x);
                form[1].add(term, y);
            }
        }
    }
}

/// The last tuple of a glyph that names points of its own, rather than those all its tuples share.
fn last_with_own_points(data: &[u8], axes: usize) -> Option<usize> {
    let word = |at: usize| Some(u16::from_be_bytes([*data.get(at)?, *data.get(at + 1)?]));
    let count = word(0)? & 0xFFF;
    let mut at = 4;
    let mut last = None;
    for i in 0..count as usize {
        let index = word(at + 2)?;
        if index & 0x2000 != 0 {
            last = Some(i);
        }
        let places = (index >> 15) as usize + (index >> 14 & 1) as usize * 2;
        at += 4 + places * axes * 2;
    }
    last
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

fn turned(by: &Transform, [x, y]: &Place) -> Place {
    if *by == Transform::default() {
        return [x.clone(), y.clone()];
    }
    let [xx, yx, xy, yy] = [by.xx, by.yx, by.xy, by.yy].map(|v| v.to_f32());
    [x.mix(xx, y, xy), x.mix(yx, y, yy)]
}

fn simple(outline: &SimpleGlyph) -> (Vec<[f32; 2]>, Vec<usize>) {
    // The library fails on outlines without points.
    if outline.num_points() == 0 {
        return (Vec::new(), Vec::new());
    }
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

/// By more than this, single precision says as well which of two numbers is less.
const CLEARLY: f64 = 1.0 / 64.0;

/// A number for comparing: what is the same for all terms with the same region is together.
struct Weighed<'f> {
    sum: &'f Sum,
    base: f64,
    by: Vec<f64>,
    least: f64,
    most: f64,
}

impl<'f> Weighed<'f> {
    fn new(sum: &'f Sum, alike: &Alike) -> Self {
        let base = sum.whole.base as f64;
        let mut by = vec![0.0; alike.regions];
        for (term, term_by) in sum.whole.by.iter().enumerate() {
            by[alike.of[term]] += *term_by as f64;
        }
        let part = |keep: fn(f64) -> bool| base + by.iter().filter(|by| keep(**by)).sum::<f64>();
        let (least, most) = (part(|by| by < 0.0), part(|by| by > 0.0));
        Self {
            sum,
            base,
            by,
            least,
            most,
        }
    }

    /// Whether this is nowhere less than another, however they are rounded.
    fn is_over(&self, other: &Self) -> bool {
        let mut over = self.base - other.base;
        let mut pairs = self.by.iter().zip(&other.by);
        over >= 0.0
            && pairs.all(|(a, b)| {
                over += (a - b).min(0.0);
                over >= 0.0
            })
            && (over >= CLEARLY || self.sum.has_all_over(other.sum))
    }
}

/// Which terms have the same region.
pub struct Alike {
    of: Vec<usize>,
    regions: usize,
}

impl Alike {
    pub fn new(terms: &Terms) -> Self {
        let mut found = HashMap::new();
        let of = terms.all.iter().map(|term| {
            let next = found.len();
            *found.entry(&term.tents).or_insert(next)
        });
        Self {
            of: of.collect(),
            regions: found.len(),
        }
    }
}

/// Those of some numbers that can be the least of all somewhere.
pub fn least<'f>(sums: impl Iterator<Item = &'f Sum>, alike: &Alike) -> Vec<Sum> {
    let mut all: Vec<Weighed> = sums.map(|sum| Weighed::new(sum, alike)).collect();
    all.sort_by(|a, b| {
        let by_base = || a.base.total_cmp(&b.base);
        a.least.total_cmp(&b.least).then_with(by_base)
    });
    let mut kept: Vec<Weighed> = Vec::new();
    let mut lowest_most = f64::INFINITY;
    for sum in all {
        // Sorted, so all that follow are over the same one.
        if sum.least >= lowest_most + CLEARLY {
            break;
        }
        if kept.iter().any(|other| sum.is_over(other)) {
            continue;
        }
        kept.retain(|other| !other.is_over(&sum));
        lowest_most = lowest_most.min(sum.most);
        kept.push(sum);
    }
    kept.into_iter().map(|kept| kept.sum.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use read_fonts::{FontData, FontRead};

    /// A glyph of instructions alone, as subsets keep of one that is hinted.
    #[test]
    fn outline_without_points_is_empty() {
        let bytes = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0];
        let outline = SimpleGlyph::read(FontData::new(&bytes)).unwrap();
        assert_eq!(simple(&outline), (Vec::new(), Vec::new()));
    }

    /// Each part of a composite is added up on its own, and so rounds on its own.
    #[test]
    fn terms_of_other_parts_do_not_count_as_early() {
        let term = |glyph, peak, is_late| Term {
            glyph: GlyphId::new(glyph),
            tents: vec![[0, peak, 16384, 16384]],
            order: Order {
                joins: is_late,
                is_late,
            },
        };
        let all = vec![term(1, 0, false), term(2, 8192, false), term(2, 0, true)];
        let is_fine = false;
        let terms = Terms { all, is_fine };
        assert_eq!(terms.least_early(GlyphId::new(2)), [1]);
    }
}
