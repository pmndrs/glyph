//! What moves with the axes of a variable font: the numbers of its glyphs, values and attachment
//! points, how far glyphs reach, and which features stand in for others.
//!
//! Every difference a font gives ends up in one kind of row, summed as fractions and rounded where
//! it is used. Metrics and synthetic values follow HarfBuzz.

use super::area::Step;
use super::cells::{Added, Bounds, Cells, Painted};
use super::cover::{Cover, Given, Number, Shape};
use super::ir::{Ir, Value};
use super::metrics::{self, Boxed, Shapes, Upright};
use super::outline::{least, tents_of, Alike, Outlines, Place, Sum, Terms};
use super::{advances, Out};
use crate::compiler::variations::trimmed;
use crate::compiler::Result;
use crate::format::*;
use crate::program::round;
use crate::program::wire::*;
use read_fonts::tables::colr::Colr;
use read_fonts::tables::layout::DeviceOrVariationIndex;
use read_fonts::tables::variations::{DeltaSetIndex, DeltaSetIndexMap, ItemVariationStore};
use read_fonts::types::{MajorMinor, Tag};
use read_fonts::{FontRef, ReadError, TableProvider};
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// The store that varies the numbers of a color table.
struct Colors<'a> {
    colr: Colr<'a>,
    store: ItemVariationStore<'a>,
}

impl<'a> Colors<'a> {
    fn new(font: &FontRef<'a>) -> Option<Self> {
        let colr = font.colr().ok()?;
        let store = colr.item_variation_store()?.ok()?;
        Some(Self { colr, store })
    }

    fn place(&self, item: u32) -> Option<DeltaSetIndex> {
        match self.colr.var_index_map() {
            Some(map) => map.ok().and_then(|map| map.get(item).ok()),
            None => Some(DeltaSetIndex {
                outer: (item >> 16) as u16,
                inner: item as u16,
            }),
        }
    }
}

/// Glyph metrics at the default position, and how they move.
pub struct Design {
    axes: Vec<[u32; 4]>,
    bends: Vec<Vec<[i32; 5]>>,
    /// The cell each axis takes from the others, if any.
    leans: Vec<Option<usize>>,
    cells: Cells,
    /// Metrics of lines, as `Facts` lists them.
    pub facts: [i32; 5],
    advances: Vec<i32>,
    upright: Option<Upright>,
    /// Numbers of a lane that move in one way, and the cell each moves by.
    moves: BTreeMap<(usize, u32), Vec<(u32, usize)>>,
    /// Glyphs that have a box.
    boxed: Option<Boxed>,
    /// Left, top, width and height of those, where they are known.
    boxes: Vec<Option<[i32; 4]>>,
    /// Glyphs that are painted.
    covers: BTreeMap<u32, Cover>,
    /// Cells the front end's rows stand for.
    front: Vec<usize>,
    cases: [Vec<Vec<[i16; 3]>>; 2],
}

/// What a program is to have.
pub struct Asks {
    pub vertical: bool,
    /// Whether the font is to move from its default position.
    pub varies: bool,
    /// Glyphs whose boxes marks are placed by.
    pub boxed: Option<Boxed>,
}

/// Whether the font has any axes. Those that cannot be read are none.
pub fn varies(font: &FontRef) -> bool {
    let fvar = font.fvar().ok();
    fvar.is_some_and(|fvar| fvar.axes().is_ok_and(|axes| !axes.is_empty()))
}

/// A store and the ways into it.
struct Source<'a> {
    store: std::result::Result<ItemVariationStore<'a>, ReadError>,
}

type Mapping<'a> = Option<std::result::Result<DeltaSetIndexMap<'a>, ReadError>>;

fn places(map: Mapping, item: u32, or_itself: bool) -> Option<DeltaSetIndex> {
    match map {
        Some(Ok(map)) => map.get(item).ok(),
        _ if or_itself => Some(DeltaSetIndex {
            outer: 0,
            inner: item as u16,
        }),
        _ => None,
    }
}

impl Design {
    /// Reads metrics, and unless the font is to stay at its default position, how it varies. `real`
    /// glyphs are the font's own.
    pub fn new(font: &FontRef, ir: Ir, real: u32, asks: Asks) -> Result<Self> {
        let shapes = Shapes::new(font);
        let mut boxed = asks.boxed;
        let upright = asks.vertical.then(|| {
            let count = [real, ir.glyphs() as u32 + 1];
            let has_boxes = boxed.is_some() || asks.varies;
            metrics::vertical(font, &shapes, ir.w(H_UPEM) as i32, count, has_boxes)
        });
        let centers = upright.as_ref().is_some_and(|up| up.origins.is_none());
        if centers {
            boxed.get_or_insert_default().is_whole = true;
        }
        let shape = |g| match &boxed {
            Some(boxed) if boxed.has(g) => shapes.shape(g),
            _ => None,
        };
        let boxes = match &boxed {
            Some(_) => (0..ir.glyphs() as u32).map(shape).collect(),
            None => Vec::new(),
        };
        let mut design = Self {
            axes: Vec::new(),
            bends: Vec::new(),
            leans: Vec::new(),
            cells: Cells::new(),
            facts: super::facts::lines(font)?.metrics,
            advances: advances(ir, real as usize),
            upright,
            moves: BTreeMap::new(),
            boxed,
            boxes,
            covers: BTreeMap::new(),
            front: vec![0],
            cases: Default::default(),
        };
        let axes = font.fvar().ok().filter(|_| asks.varies);
        if let Some(fvar) = &axes {
            design.axes(font, fvar.axes().unwrap_or_default());
            design.listed_advances(font, ir, real);
            design.listed_uprights(font, real);
            design.shapes(font, ir, &shapes, real);
            design.facts(font)?;
            design.carets(font);
            design.front_rows(ir)?;
            design.cases = [S_GSUB, S_GPOS].map(|table| cases(ir, table));
        }
        Ok(design)
    }

    fn axes(&mut self, font: &FontRef, axes: &[read_fonts::tables::fvar::VariationAxisRecord]) {
        let avar = font.avar().ok();
        let segments = avar.as_ref().map(|avar| avar.axis_segment_maps());
        for (i, axis) in axes.iter().enumerate() {
            let range = [axis.min_value(), axis.default_value(), axis.max_value()];
            let [min, default, max] = range.map(|v| v.to_bits() as u32);
            let tag = u32::from_be_bytes(axis.axis_tag().to_be_bytes());
            self.axes.push([tag, min, default, max]);
            let map = segments.as_ref().and_then(|maps| maps.get(i)?.ok());
            let places: Vec<[i16; 2]> = map.map_or(Vec::new(), |map| {
                let pairs = map.axis_value_maps().iter();
                pairs
                    .map(|m| [m.from_coordinate().to_bits(), m.to_coordinate().to_bits()])
                    .collect()
            });
            self.bends.push(pieces(trimmed(&places)));
            self.leans.push(None);
        }
        let Some(avar) = avar.filter(|avar| avar.version() != MajorMinor::VERSION_1_0) else {
            return;
        };
        let Some(Ok(store)) = avar.var_store() else {
            return;
        };
        for axis in 0..self.leans.len() {
            let Some(at) = places(avar.axis_index_map(), axis as u32, true) else {
                continue;
            };
            // Even a row without differences keeps the position within bounds.
            self.leans[axis] = Some(self.store_row(&store, at, 1.0));
        }
    }

    fn moves(&mut self, lane: usize, way: u32, number: usize, by: usize) {
        // Where nothing is added, nothing has to be said.
        if by != 0 || way >= ANEW {
            let moves = self.moves.entry((lane, way)).or_default();
            moves.push((number as u32, by));
        }
    }

    /// The row of a delta set, times `sign`. What cannot be read adds nothing.
    fn store_row(&mut self, store: &ItemVariationStore, at: DeltaSetIndex, sign: f32) -> usize {
        let Some(Ok(data)) = store.item_variation_data().get(at.outer as usize) else {
            return 0;
        };
        let Ok(regions) = store.variation_region_list() else {
            return 0;
        };
        let regions = regions.variation_regions();
        let mut row = Vec::new();
        for (difference, index) in data.delta_set(at.inner).zip(data.region_indexes()) {
            let Ok(region) = regions.get(index.get() as usize) else {
                continue;
            };
            if difference != 0 {
                let by = difference as f32 * sign;
                row.push(self.cells.added(&tents_of(&region), false, by));
            }
        }
        self.cells.row(row)
    }

    /// The row of an item in a table of metrics.
    fn metric(&mut self, source: &Source, at: Option<DeltaSetIndex>) -> usize {
        let at = at.filter(|at| *at != DeltaSetIndex::NO_VARIATION_INDEX);
        match (&source.store, at) {
            (Ok(store), Some(at)) => self.store_row(store, at, 1.0),
            _ => 0,
        }
    }

    /// Rows of advances the font lists. Without widths to add to, half an em stays what it is.
    fn listed_advances(&mut self, font: &FontRef, ir: Ir, real: u32) {
        let Ok(hvar) = font.hvar() else { return };
        if ir.w(ir.section(S_ADVANCES)) == 0 {
            return;
        }
        let source = Source {
            store: hvar.item_variation_store(),
        };
        for g in 0..real {
            let row = self.metric(&source, places(hvar.advance_width_mapping(), g, true));
            self.moves(ADVANCES, ADDED, g as usize, row);
        }
    }

    /// Rows of heights and origins the font lists.
    fn listed_uprights(&mut self, font: &FontRef, real: u32) {
        if self.upright.is_none() {
            return;
        }
        let Ok(vvar) = font.vvar() else { return };
        let source = Source {
            store: vvar.item_variation_store(),
        };
        if font.vmtx().is_ok() {
            for g in 0..real {
                let row = self.metric(&source, places(vvar.advance_height_mapping(), g, true));
                self.moves(HEIGHTS, ADDED, g as usize, row);
            }
        }
        if font.vorg().is_ok() {
            for g in 0..real {
                let row = self.metric(&source, places(vvar.v_org_mapping(), g, false));
                self.moves(ORIGINS, ROUNDED_TOGETHER, g as usize, row);
            }
        }
    }

    /// What outlines say: how glyphs move where no table does, how far they reach, and where
    /// their tops are.
    fn shapes(&mut self, font: &FontRef, ir: Ir, shapes: &Shapes, real: u32) {
        let has_box =
            |boxes: &[Option<_>], g: u32| boxes.get(g as usize).is_some_and(Option::is_some);
        let has_boxes = self.boxes.iter().any(Option::is_some);
        if has_boxes {
            let covers = (0..real)
                .filter(|g| has_box(&self.boxes, *g) && !shapes.is_picture(*g))
                .filter_map(|g| Some((g, Cover::new(font, g)?)));
            self.covers = covers.collect();
        }
        let has_widths = ir.w(ir.section(S_ADVANCES)) != 0;
        // Without this, parts of glyphs do not give the whole their metrics either.
        let moves = font.gvar().is_ok();
        let lists = |of: fn(&Upright) -> bool| self.upright.as_ref().is_some_and(of);
        let needs = Needs {
            advance: moves && has_widths && font.hvar().is_err(),
            height: moves && lists(|up| up.heights.is_some()) && font.vvar().is_err(),
            origin: lists(|up| up.origins.is_some()) && font.vorg().is_err(),
            along: false,
            across: has_boxes,
        };
        if let (true, Some(mut outlines)) = (needs.any(), Outlines::new(font)) {
            for glyph in 0..real {
                let is_mark = |boxed: &Boxed| boxed.marks.has(glyph as u16);
                let across = has_box(&self.boxes, glyph) && !shapes.is_picture(glyph);
                let needs = Needs {
                    across,
                    along: across && self.boxed.as_ref().is_some_and(is_mark),
                    ..needs
                };
                self.shape(&mut outlines, glyph, &needs);
            }
        }
        if has_boxes {
            let store = Colors::new(font);
            self.clips(store.as_ref());
            if let Some(mut outlines) = Outlines::new(font) {
                self.pictures(store.as_ref(), &mut outlines);
            }
        }
    }

    fn shape(&mut self, outlines: &mut Outlines, glyph: u32, needs: &Needs) {
        let g = glyph as usize;
        let Some((outline, terms)) = outlines.read(glyph, needs.across) else {
            return;
        };
        let [left, right, top, bottom] = &outline.sides;
        let listed = |of: fn(&Upright) -> &Option<Vec<i32>>| {
            let list = self.upright.as_ref().and_then(|up| of(up).as_ref());
            list.map_or(0, |list| list[g])
        };
        let from = [
            self.advances[g],
            listed(|up| &up.heights),
            listed(|up| &up.origins),
        ];
        for (lane, is_needed, sum) in [
            (ADVANCES, needs.advance, right.minus(left)),
            (HEIGHTS, needs.height, top.minus(bottom)),
            (ORIGINS, needs.origin, top.clone()),
        ] {
            if is_needed {
                // Where it stays what it is nothing has to be said.
                if !(sum.whole.is_fixed() && sum.whole.base == from[lane] as f32) {
                    let cell = self.cells.sum(&terms, &sum);
                    self.moves(lane, ANEW, g, cell);
                }
            }
        }
        if needs.across {
            match self.covers.get(&glyph) {
                None => self.reach(
                    &terms,
                    glyph,
                    &outline.sides[0],
                    &outline.points,
                    needs.along,
                ),
                Some(Cover::Given(_) | Cover::Picture(_)) => {}
                Some(Cover::Glyphs(layers)) => {
                    if let Some((points, terms)) = outlines.stack(layers) {
                        self.reach(&terms, glyph, &Sum::default(), &points, needs.along);
                    }
                }
            }
        }
    }

    /// The row of what varies a number of the color table, times `sign`.
    fn color_row(&mut self, colors: Option<&Colors>, item: Option<u32>, sign: f32) -> usize {
        let place = colors
            .zip(item)
            .and_then(|(colors, item)| Some((colors, colors.place(item)?)));
        place.map_or(0, |(colors, place)| {
            self.store_row(&colors.store, place, sign)
        })
    }

    /// By how much the sides of a box that a font gives move, in whole units outward: left, right,
    /// bottom and top, those of the right and the top negated.
    fn given_moves(&mut self, colors: Option<&Colors>, given: &Given) -> Bounds {
        [(0, 1.0), (2, -1.0), (1, 1.0), (3, -1.0)].map(|(i, sign)| {
            let item = given.first.map(|first| first.wrapping_add(i));
            let row = self.color_row(colors, item, sign);
            self.cells.step(CELL_BELOW, &[row])
        })
    }

    fn is_mark(&self, glyph: u32) -> bool {
        let is_mark = |boxed: &Boxed| boxed.marks.has(glyph as u16);
        self.boxed.as_ref().is_some_and(is_mark)
    }

    /// Boxes that a font gives and varies.
    fn clips(&mut self, colors: Option<&Colors>) {
        let given = self.covers.iter().filter_map(|(glyph, cover)| match cover {
            Cover::Given(given) if given.first.is_some() => Some((*glyph, *given)),
            _ => None,
        });
        for (glyph, given) in given.collect::<Vec<_>>() {
            let moves = self.given_moves(colors, &given);
            let first = if self.is_mark(glyph) { 0 } else { 2 };
            for (side, by) in self.outward(moves).into_iter().enumerate().skip(first) {
                self.moves(BOXES, ADDED, glyph as usize * 4 + side, by);
            }
        }
    }

    /// Glyphs that are painted by more than other glyphs on top of each other.
    fn pictures(&mut self, colors: Option<&Colors>, outlines: &mut Outlines) {
        let covers = std::mem::take(&mut self.covers);
        let mut known = BTreeMap::new();
        for (glyph, cover) in &covers {
            let Cover::Picture(steps) = cover else {
                continue;
            };
            let mut painted = Painted::new(&mut self.cells);
            for step in steps {
                let step: Step<usize, Option<Bounds>> = step
                    .with(
                        |number| number,
                        |shape| match shape {
                            Shape::Glyph(glyph) => *known
                                .entry(glyph)
                                .or_insert_with(|| self.whole(outlines, glyph)),
                            Shape::Given(given) => Some(self.frame(colors, &given)),
                        },
                    )
                    .with(|number| self.number(colors, number), |shape| shape);
                painted.step(&mut self.cells, step);
            }
            let sides = painted.finish();
            // The box is of this place already where nothing moves.
            let mut cells = sides.iter().flatten();
            if cells.any(|cell| self.cells.fixed(*cell).is_none()) {
                self.bounds(*glyph, sides, true);
            }
        }
        self.covers = covers;
    }

    fn number(&mut self, colors: Option<&Colors>, number: Number) -> usize {
        let base = self.cells.number(number.base as f32);
        let row = self.color_row(colors, number.item, 1.0);
        self.cells.step(CELL_ADD, &[base, row])
    }

    /// A box that a font gives.
    fn frame(&mut self, colors: Option<&Colors>, given: &Given) -> Bounds {
        let [left, bottom, right, top] = given.sides.map(f32::from);
        let moves = self.given_moves(colors, given);
        let from = [left, -right, bottom, -top].map(|side| self.cells.number(side));
        let mut sides = [0; 4];
        for (side, cell) in sides.iter_mut().enumerate() {
            *cell = self.cells.step(CELL_ADD, &[from[side], moves[side]]);
        }
        // Sides that have crossed change places.
        let [left, right, bottom, top] = sides;
        [(left, right), (right, left), (bottom, top), (top, bottom)].map(|(side, other)| {
            let other = self.cells.negated(other);
            self.cells.step(CELL_LEAST, &[side, other])
        })
    }

    /// How far a glyph reaches every way, whatever its default is.
    fn whole(&mut self, outlines: &mut Outlines, glyph: u32) -> Option<Bounds> {
        let (outline, terms) = outlines.read(glyph, true)?;
        let sides = farthest(&terms, &outline.points);
        self.farthest(&terms, &sides, &outline.sides[0])
    }

    /// The least of each side, from where the glyph starts. `None` for one without points.
    fn farthest(&mut self, terms: &Terms, sides: &[Vec<Sum>; 4], start: &Sum) -> Option<Bounds> {
        let starts = [start.negated(), start.clone()].map(|start| self.cells.sum(terms, &start));
        let mut bounds = [0; 4];
        for (i, (bound, side)) in bounds.iter_mut().zip(sides).enumerate() {
            let ends: Vec<usize> = side.iter().map(|end| self.cells.sum(terms, end)).collect();
            let least = ends
                .into_iter()
                .reduce(|a, b| self.cells.step(CELL_LEAST, &[a, b]))?;
            *bound = match starts.get(i) {
                Some(start) => self.cells.step(CELL_ADD, &[least, *start]),
                None => least,
            };
        }
        Some(bounds)
    }

    /// The sides themselves, of which the right and the top are kept negated.
    fn outward(&mut self, [left, right, bottom, top]: Bounds) -> Bounds {
        let [right, top] = [right, top].map(|side| self.cells.negated(side));
        [left, right, bottom, top]
    }

    /// Moves the box of a glyph to the whole units nearest to some sides, or around them. One that
    /// is without width or height anywhere is nothing there.
    fn bounds(&mut self, glyph: u32, sides: Option<Bounds>, is_near: bool) {
        let first = if self.is_mark(glyph) { 0 } else { 2 };
        let step = if is_near { CELL_NEAREST } else { CELL_BELOW };
        let sides = match sides {
            Some(sides) => {
                let is_there = self.cells.is_there(&sides);
                let sides = match is_near {
                    true => self.cells.without_end(sides),
                    false => sides,
                };
                sides.map(|side| {
                    let side = self.cells.step(step, &[side]);
                    self.cells.step(CELL_UNDER, &[0, is_there, side, 0])
                })
            }
            None => [0; 4],
        };
        for (side, cell) in self.outward(sides).into_iter().enumerate().skip(first) {
            self.moves(BOXES, ANEW, glyph as usize * 4 + side, cell);
        }
    }

    /// Keeps the points that can be the first or last of a glyph along either way.
    fn reach(&mut self, terms: &Terms, glyph: u32, start: &Sum, points: &[Place], along: bool) {
        let Some(Some(shape)) = self.boxes.get(glyph as usize) else {
            return;
        };
        let mut sides = farthest(terms, points);
        let mut ends = sides.iter().flatten();
        let is_fixed = start.whole.is_fixed() && ends.all(|end| end.whole.is_fixed());
        if is_fixed {
            let at = |side: usize| sides[side].first().map(|end| end.whole.base);
            let there = around(start.whole.base, [at(0), at(1), at(2), at(3)]);
            if there == *shape || !along && (there[1], there[3]) == (shape[1], shape[3]) {
                return;
            }
        }
        // A glyph without width or height is nothing, which most cannot come to.
        let is_apart = |first: &[Sum], last: &[Sum]| {
            first.iter().any(|first| {
                let mut last = last.iter();
                last.any(|last| first.plus(last).negated().whole.least() > 0.0)
            })
        };
        let is_near = self.covers.contains_key(&glyph);
        let is_there = is_apart(&sides[0], &sides[1]) && is_apart(&sides[2], &sides[3]);
        if is_near || !is_there {
            let bounds = self.farthest(terms, &sides, start);
            return self.bounds(glyph, bounds, is_near);
        }
        if !along {
            sides[0].clear();
            sides[1].clear();
        }
        let starts = [start.negated(), start.clone()];
        for (side, ends) in sides.iter().enumerate() {
            for (i, end) in ends.iter().enumerate() {
                let end = match starts.get(side) {
                    Some(start) => end.plus(start),
                    None => end.clone(),
                };
                let (end, ways) = match side % 2 {
                    0 => (end, [ANEW_BELOW, ANEW_LEAST]),
                    _ => (end.negated(), [ANEW_ABOVE, ANEW_MOST]),
                };
                let cell = self.cells.sum(terms, &end);
                let way = ways[(i != 0) as usize];
                self.moves(BOXES, way, glyph as usize * 4 + side, cell);
            }
        }
    }

    /// Metrics of lines, for those the font gives.
    fn facts(&mut self, font: &FontRef) -> Result<()> {
        let lines = super::facts::lines(font)?;
        let Some(mvar) = font.mvar().ok() else {
            return Ok(());
        };
        let Some(store) = mvar.item_variation_store() else {
            return Ok(());
        };
        let source = Source { store };
        let names = [b"hasc", b"hdsc", b"hlgp", b"cpht", b"xhgt"];
        // What stands in for a missing height goes by the em, which does not vary.
        let given = [
            true,
            true,
            true,
            lines.missing & 1 == 0,
            lines.missing & 2 == 0,
        ];
        for (i, (name, is_given)) in names.into_iter().zip(given).enumerate() {
            let at = mvar_place(&mvar, name).filter(|_| is_given);
            self.facts[i] = self.fact(&source, i, self.facts[i], at);
        }
        if let Some(line) = self.upright.as_ref().map(|upright| upright.line) {
            let line = [0, 1].map(|i| {
                let at = mvar_place(&mvar, names[i]);
                self.fact(&source, 5 + i, line[i], at)
            });
            self.upright.iter_mut().for_each(|up| up.line = line);
        }
        Ok(())
    }

    /// Moves a metric of lines, and returns what it is by default. Unlike those of glyphs, regions
    /// that are everywhere count there too.
    fn fact(&mut self, source: &Source, i: usize, from: i32, at: Option<DeltaSetIndex>) -> i32 {
        let row = self.metric(source, at);
        let by = self.cells.at_rest(row);
        if by == 0.0 {
            self.moves(FACTS, ROUNDED_TOGETHER, i, row);
            return from;
        }
        let base = self.cells.number(from as f32);
        let whole = self.cells.step(CELL_ADD, &[base, row]);
        self.moves(FACTS, ANEW, i, whole);
        round(from as f32 + by)
    }

    fn carets(&mut self, font: &FontRef) {
        let Some(store) = font.gdef().ok().and_then(|gdef| gdef.item_var_store()) else {
            return;
        };
        let source = Source { store };
        let carets = super::facts::carets(font).unwrap_or_default();
        let carets = carets.into_iter().flat_map(|(_, carets)| carets);
        for (i, (_, device)) in carets.enumerate() {
            let at = match device {
                Some(DeviceOrVariationIndex::VariationIndex(at)) => Some(DeltaSetIndex {
                    outer: at.delta_set_outer_index(),
                    inner: at.delta_set_inner_index(),
                }),
                _ => None,
            };
            let row = self.metric(&source, at);
            self.moves(CARETS, ADDED, i, row);
        }
    }

    /// Takes over the rows of values and attachment points, which the front end has read.
    fn front_rows(&mut self, ir: Ir) -> Result<()> {
        let section = ir.section(S_VAR);
        if section == 0 {
            return Ok(());
        }
        let regions: Vec<Vec<[i16; 4]>> = (0..ir.w(section + 2) as usize)
            .map(|i| {
                let at = ir.d(ir.d(section + 3) + i * 2);
                let word = |i: usize| ir.w(at + 1 + i) as i16;
                let tents =
                    (0..ir.w(at) as usize).map(|i| [0, 1, 2, 3].map(|side| word(i * 4 + side)));
                tents.collect()
            })
            .collect();
        let rows = ir.d(section + 5);
        for i in 1..ir.w(section + 7) as usize {
            let at = ir.d(rows + i * 2);
            let head = ir.w(at);
            let size = if head & ROW_WIDE != 0 { 3 } else { 2 };
            let row = (0..(head & !ROW_WIDE) as usize).map(|i| {
                let at = at + 1 + i * size;
                let difference = match size {
                    3 => ir.d(at + 1) as i32,
                    _ => ir.w(at + 1) as i16 as i32,
                };
                let tents = &regions[ir.w(at) as usize];
                self.cells.added(tents, false, difference as f32)
            });
            let row: Vec<Added> = row.collect();
            let row = self.cells.row(row);
            self.front.push(row);
        }
        Ok(())
    }

    /// Writes metrics at the default position.
    pub fn write_metrics(&self, out: &mut Out) {
        out.deltas(self.advances.iter().copied());
        match &self.upright {
            Some(upright) => upright.write(out),
            None => out.num(0),
        }
        match &self.boxed {
            Some(boxed) => metrics::write_boxes(&self.boxes, boxed, out),
            None => out.num(0),
        }
    }

    /// Moves values and attachment points by the rows of the front end that they name.
    pub fn place(&mut self, values: &[Value], points: &[(u32, [u16; 2])]) {
        if self.axes.is_empty() {
            return;
        }
        for (i, value) in values.iter().enumerate() {
            for (side, row) in value.rows.iter().enumerate() {
                self.moves(VALUES, ADDED, i * 6 + side, self.front[*row as usize]);
            }
            // What is added counts even when it is nothing.
            let says = |sides: &[usize]| {
                let is_named = sides.iter().any(|side| value.rows[*side] != 0);
                is_named && sides.iter().all(|side| value.sides[*side] == 0)
            };
            for (flag, sides) in [(4, [0, 1, 2]), (5, [0, 1, 3])] {
                if says(&sides) {
                    let one = self.cells.number(1.0);
                    self.moves(VALUES, ANEW, i * 6 + flag, one);
                }
            }
        }
        for (point, rows) in points {
            for (side, row) in rows.iter().enumerate() {
                let number = *point as usize * 2 + side;
                self.moves(POINTS, FRACTION, number, self.front[*row as usize]);
            }
        }
    }

    /// Writes what the font does away from its default position.
    pub fn write(&self, out: &mut Out) {
        out.num(self.axes.len() as u32);
        if self.axes.is_empty() {
            return;
        }
        for axis in &self.axes {
            out.num(axis[0]);
            axis[1..].iter().for_each(|v| out.signed(*v as i32));
        }
        let mut moves = Out::default();
        let places = self.cells.write(self.axes.len(), &mut moves);
        let mut bends = Out::default();
        for pieces in &self.bends {
            bends.num(pieces.len() as u32);
            pieces.iter().flatten().for_each(|v| bends.signed(*v));
        }
        let lean = |cell: &Option<usize>| cell.map_or(0, |cell| places[cell] + 1);
        bends.all(self.leans.iter().map(lean));
        out.num(bends.0.len() as u32);
        out.0.extend(bends.0);
        for cases in &self.cases {
            moves.num(cases.len() as u32);
            for case in cases {
                moves.num(case.len() as u32);
                for [axis, least, most] in case {
                    moves.num(*axis as u16 as u32);
                    moves.signed(*least as i32);
                    moves.signed(*most as i32);
                }
            }
        }
        moves.num(self.moves.len() as u32);
        for ((lane, way), numbers) in &self.moves {
            let mut numbers = numbers.clone();
            numbers.sort_by_key(|number| number.0);
            moves.all([*lane as u32, *way, numbers.len() as u32]);
            moves.ascending(numbers.iter().map(|number| number.0));
            moves.deltas(numbers.iter().map(|number| places[number.1] as i32));
        }
        out.0.extend(moves.0);
    }
}

/// The straight pieces between the places that an axis is bent at: where each begins to count, in
/// 16.16, a place on it, and how much it rises over how much.
fn pieces(places: &[[i16; 2]]) -> Vec<[i32; 5]> {
    let wide = |v: i16| v as i32 * 4;
    let shifted = |[from, to]: [i16; 2]| [wide(from), wide(to), 1, 1];
    // The piece that `at` is on.
    let piece = |at: i32| -> [i32; 4] {
        if let [only] = places {
            return shifted(*only);
        }
        let is_here = |place: &&[i16; 2]| wide(place[0]) == at;
        if let Some(first) = places.iter().position(|place| is_here(&place)) {
            let here: Vec<i16> = places[first..]
                .iter()
                .take_while(is_here)
                .map(|place| place[1])
                .collect();
            let (a, b) = (here[0], here[here.len() - 1]);
            let to = match here.len() {
                1 => a,
                3 => here[1],
                _ if at < 0 => b,
                _ if at > 0 => a,
                _ if (a as i32).abs() < (b as i32).abs() => a,
                _ => b,
            };
            // What comes next may go through here.
            let next = places.get(first + here.len());
            return match next.filter(|next| b == to && wide(next[0]) > at) {
                Some(next) => between([places[first][0], b], *next),
                None => [at, wide(to), 0, 1],
            };
        }
        match places.iter().position(|place| at < wide(place[0])) {
            Some(0) => shifted(places[0]),
            None => shifted(places[places.len() - 1]),
            Some(next) => between(places[next - 1], places[next]),
        }
    };
    fn between(a: [i16; 2], b: [i16; 2]) -> [i32; 4] {
        let [run, rise] = [0, 1].map(|side| b[side] as i32 - a[side] as i32);
        [a[0] as i32 * 4, a[1] as i32 * 4, rise, run]
    }
    if places.is_empty() {
        return Vec::new();
    }
    let turns = places.iter().flat_map(|p| [wide(p[0]), wide(p[0]) + 1]);
    let mut turns: Vec<i32> = [-1 << 16].into_iter().chain(turns).collect();
    turns.sort_unstable();
    let mut pieces: Vec<[i32; 5]> = Vec::new();
    for first in turns {
        let [from, to, rise, run] = piece(first);
        if pieces
            .last()
            .is_none_or(|last| last[1..] != [from, to, rise, run])
        {
            pieces.push([first, from, to, rise, run]);
        }
    }
    pieces
}

/// The box in whole units around the least of each side of a glyph that starts at `start`. Those at
/// the right and the top are negated.
fn around(start: f32, ends: [Option<f32>; 4]) -> [i32; 4] {
    let [Some(left), Some(right), Some(bottom), Some(top)] = ends else {
        return [0; 4];
    };
    let (left, right, top) = (left - start, -right - start, -top);
    if left >= right || bottom >= top {
        return [0; 4];
    }
    let [left, right] = [left.floor(), right.ceil()].map(|v| v as i32);
    let [bottom, top] = [bottom.floor(), top.ceil()].map(|v| v as i32);
    [left, top, right - left, bottom - top]
}

/// The points that can be the first or the last of all along the line, or the lowest or highest,
/// somewhere. Those of the last and the highest are negated.
fn farthest(terms: &Terms, points: &[Place]) -> [Vec<Sum>; 4] {
    let alike = Alike::new(terms);
    [(0, false), (0, true), (1, false), (1, true)].map(|(way, is_last)| match is_last {
        false => least(points.iter().map(|p| &p[way]), &alike),
        true => {
            let back: Vec<Sum> = points.iter().map(|p| p[way].negated()).collect();
            least(back.iter(), &alike)
        }
    })
}

/// What is to be found in outlines.
struct Needs {
    advance: bool,
    height: bool,
    origin: bool,
    along: bool,
    across: bool,
}

impl Needs {
    fn any(&self) -> bool {
        self.advance || self.height || self.origin || self.along || self.across
    }
}

/// Where a font keeps how one of its metrics varies. The way records are halved shows in a font
/// that has them out of order.
fn mvar_place(mvar: &read_fonts::tables::mvar::Mvar, name: &[u8; 4]) -> Option<DeltaSetIndex> {
    let mut records = mvar.value_records();
    loop {
        let middle = records.len().checked_sub(1)? / 2;
        let (before, rest) = records.split_at(middle);
        let (record, after) = rest.split_first()?;
        records = match Tag::new(name).cmp(&record.value_tag()) {
            Ordering::Less => before,
            Ordering::Greater => after,
            Ordering::Equal => {
                return Some(DeltaSetIndex {
                    outer: record.delta_set_outer_index(),
                    inner: record.delta_set_inner_index(),
                })
            }
        };
    }
}

/// Axis, least and most of what has to hold in each case. One that never holds asks for the
/// impossible, so that those after it keep their places.
fn cases(ir: Ir, table: usize) -> Vec<Vec<[i16; 3]>> {
    let records = variations(ir, table);
    let of = |(conditions, _): (usize, usize)| match conditions {
        0 => Vec::new(),
        at if ir.w(at) == crate::format::NEVER => vec![[0, 1, 0]],
        at => (0..ir.w(at) as usize)
            .map(|i| [1, 2, 3].map(|side| ir.w(at + i * 3 + side) as i16))
            .collect(),
    };
    records.into_iter().map(of).collect()
}

/// The case that holds at the default position.
pub fn case_at_rest(ir: Ir, table: usize) -> Option<usize> {
    let holds = |case: &Vec<[i16; 3]>| {
        case.iter()
            .all(|[_, least, most]| (*least..=*most).contains(&0))
    };
    cases(ir, table).iter().position(holds)
}

/// Conditions and substitutions of a table's feature variations.
pub fn variations(ir: Ir, table: usize) -> Vec<(usize, usize)> {
    let at = match ir.section(table) {
        0 => 0,
        section => ir.d(section + 6),
    };
    let count = if at == 0 { 0 } else { ir.w(at) as usize };
    (0..count)
        .map(|i| (ir.d(at + 1 + i * 4), ir.d(at + 3 + i * 4)))
        .collect()
}
