//! What moves with the axes of a variable font: the numbers of its glyphs, values and attachment
//! points, how far glyphs reach, and which features stand in for others.
//!
//! Every difference a font gives ends up in one kind of row, summed as fractions and rounded where
//! it is used. Metrics and synthetic values follow HarfBuzz.

use super::cover::{Cover, Given, Number, Shape};
use super::ir::Ir;
use super::metrics::{self, Boxed, Shapes, Upright};
use super::outline::{least, tents_of, Alike, Form, Order, Outlines, Place, Sum, Terms};
use super::{advances, Out, Pool};
use crate::compiler::variations::trimmed;
use crate::compiler::Result;
use crate::format::*;
use crate::program::area::Step;
use crate::program::spanned;
use crate::program::wire::*;
use read_fonts::tables::colr::Colr;
use read_fonts::tables::layout::DeviceOrVariationIndex;
use read_fonts::tables::variations::{DeltaSetIndex, DeltaSetIndexMap, ItemVariationStore};
use read_fonts::types::{MajorMinor, Tag};
use read_fonts::{FontRef, ReadError, TableProvider};
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// Axis, start, peak and end.
type Tent = [i16; 4];

/// Part of the design space. Without tents it reaches everywhere.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Region {
    tents: Vec<Tent>,
    /// Regions before it. With any here it is reached in full where one of them is at all.
    any: Vec<usize>,
}

impl Region {
    fn new(tents: Vec<Tent>) -> Self {
        let any = Vec::new();
        Self { tents, any }
    }

    /// What says how long it is, and whether it lists others.
    fn length(&self) -> u32 {
        let (is_any, count) = match self.any.len() {
            0 => (0, self.tents.len()),
            count => (1, count),
        };
        (count as u32) << 1 | is_any
    }

    fn is_everywhere(&self) -> bool {
        self.tents.is_empty() && self.any.is_empty()
    }
}

/// What a region adds to a number.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Added {
    region: usize,
    order: Order,
    /// The bits of a fraction.
    by: u32,
}

/// What regions add, in the order the font lists them.
type Row = Vec<Added>;

#[derive(Clone, PartialEq, Eq, Hash)]
enum Entry {
    Regions(Row),
    /// Two rows from before.
    Rows([usize; 2]),
}

/// Regions and when each is added, and the rows over just those.
type Block<'a> = (Vec<(usize, Order)>, Vec<&'a Row>);

/// Row zero is no difference.
struct Rows(Pool<Entry>);

impl Rows {
    fn new() -> Self {
        let mut rows = Pool::new();
        rows.add(Entry::Regions(Row::new()));
        Self(rows)
    }

    fn add(&mut self, row: Row) -> usize {
        self.0.add(Entry::Regions(row))
    }

    /// The places rows are written at: those over the same regions stand together, before those that
    /// add up others.
    fn blocks(&self) -> (Vec<u32>, Vec<Block<'_>>, Vec<[u32; 2]>) {
        let mut blocks: BTreeMap<Vec<(usize, Order)>, Vec<usize>> = BTreeMap::new();
        for (id, row) in self.own() {
            let regions = row.iter().map(|term| (term.region, term.order)).collect();
            blocks.entry(regions).or_default().push(id);
        }
        let mut places = vec![0; self.0.items.len()];
        let mut next = 1;
        for ids in blocks.values() {
            for id in ids {
                places[*id] = next;
                next += 1;
            }
        }
        let mut joined = Vec::new();
        for (id, row) in self.0.items.iter().enumerate() {
            if let Entry::Rows(parts) = row {
                joined.push(parts.map(|part| places[part]));
                places[id] = next;
                next += 1;
            }
        }
        let own: BTreeMap<usize, &Row> = self.own().collect();
        let rows = |ids: Vec<usize>| ids.iter().map(|id| own[id]).collect();
        let blocks = blocks
            .into_iter()
            .map(|(regions, ids)| (regions, rows(ids)));
        (places, blocks.collect(), joined)
    }

    /// Those over regions, but for the one that is no difference.
    fn own(&self) -> impl Iterator<Item = (usize, &Row)> {
        let all = self.0.items.iter().enumerate().skip(1);
        all.filter_map(|(id, row)| match row {
            Entry::Regions(row) => Some((id, row)),
            Entry::Rows(_) => None,
        })
    }
}

/// How the numbers of a lane move: see `program::design`.
#[derive(Default)]
struct Moves {
    way: u32,
    /// The row of every number.
    rows: Vec<usize>,
}

/// The numbers that can be a glyph's least or most along or across the line somewhere, those that
/// can be the most negated. All are rows, and so is where the glyph starts.
struct Reach {
    glyph: u32,
    start: usize,
    sides: [Vec<usize>; 4],
}

/// A glyph that is painted, with rows for numbers. Shapes are places among all, times two, and one
/// more for a given box.
struct Picture {
    glyph: u32,
    /// Whether how far it reaches along the line counts too.
    along: bool,
    steps: Vec<Step<usize, usize>>,
}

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
    bends: Vec<Vec<[i16; 2]>>,
    /// The row each axis takes from the others, if any.
    leans: Vec<Option<usize>>,
    regions: Pool<Region>,
    rows: Rows,
    advances: Vec<i32>,
    upright: Option<Upright>,
    moves: [Moves; LANES],
    /// The rows of the sides of the line.
    line: [usize; 2],
    /// Glyphs that have a box.
    boxed: Option<Boxed>,
    /// Left, top, width and height of those, where they are known.
    boxes: Vec<Option<[i32; 4]>>,
    reaches: Vec<Reach>,
    /// Shapes and boxes that pictures are put together from.
    shapes: Vec<Reach>,
    frames: Vec<([i16; 4], [usize; 4])>,
    pictures: Vec<Picture>,
    /// Glyphs whose boxes the font gives, and the rows its sides move with: left, right, bottom and
    /// top, those of the right and the top negated.
    clips: Vec<(u32, [usize; 4])>,
    /// Glyphs that are painted.
    covers: BTreeMap<u32, Cover>,
    /// Rows the front end's stand for.
    front: Vec<usize>,
    cases: [Vec<Vec<Tent>>; 2],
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
            regions: Pool::new(),
            rows: Rows::new(),
            advances: advances(ir, real as usize),
            upright,
            moves: Default::default(),
            line: [0; 2],
            boxed,
            boxes,
            reaches: Vec::new(),
            shapes: Vec::new(),
            frames: Vec::new(),
            pictures: Vec::new(),
            clips: Vec::new(),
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
            let bends: Vec<[i16; 2]> = map.map_or(Vec::new(), |map| {
                let pairs = map.axis_value_maps().iter();
                pairs
                    .map(|m| [m.from_coordinate().to_bits(), m.to_coordinate().to_bits()])
                    .collect()
            });
            self.bends.push(trimmed(&bends).to_vec());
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
            let row = self.store_row(&store, at);
            self.leans[axis] = Some(self.rows.add(row));
        }
    }

    /// The row of a delta set. What cannot be read adds nothing.
    fn store_row(&mut self, store: &ItemVariationStore, at: DeltaSetIndex) -> Row {
        let mut row = Row::new();
        let Some(Ok(data)) = store.item_variation_data().get(at.outer as usize) else {
            return row;
        };
        let Ok(regions) = store.variation_region_list() else {
            return row;
        };
        let regions = regions.variation_regions();
        for (difference, index) in data.delta_set(at.inner).zip(data.region_indexes()) {
            let Ok(region) = regions.get(index.get() as usize) else {
                continue;
            };
            if difference == 0 {
                continue;
            }
            let region = self.regions.add(Region::new(tents_of(&region)));
            row.push(Added {
                region,
                order: Order::default(),
                by: (difference as f32).to_bits(),
            });
        }
        row
    }

    /// The row of an item in a table of metrics.
    fn metric(&mut self, source: &Source, at: Option<DeltaSetIndex>) -> usize {
        let at = at.filter(|at| *at != DeltaSetIndex::NO_VARIATION_INDEX);
        let row = match (&source.store, at) {
            (Ok(store), Some(at)) => self.store_row(store, at),
            _ => Row::new(),
        };
        self.rows.add(row)
    }

    /// The row of a number that starts from nothing.
    fn sum_row(&mut self, terms: &Terms, sum: &Sum) -> usize {
        match &sum.parts {
            None => self.form_row(terms, &sum.whole),
            Some(parts) => {
                let parts = parts.each_ref().map(|part| self.sum_row(terms, part));
                self.rows.0.add(Entry::Rows(parts))
            }
        }
    }

    fn form_row(&mut self, terms: &Terms, by: &Form) -> usize {
        let mut row = Row::new();
        if by.base != 0.0 {
            row.push(self.added(&[], by.base, Order::default()));
        }
        let adds = |i: usize| by.by.get(i).is_some_and(|by| *by != 0.0);
        let last = by.by.iter().rposition(|by| *by != 0.0);
        let count = last.map_or(0, |last| last + 1);
        let late: Vec<usize> = (0..count)
            .filter(|i| adds(*i) && terms.all[*i].order.is_late)
            .collect();
        let can_meet = late.iter().enumerate().any(|(n, a)| {
            let mut after = late[n + 1..].iter();
            after.any(|b| terms.can_meet(*a, *b))
        });
        for (i, term) in terms.all.iter().enumerate().take(count) {
            if can_meet && late[0] == i {
                // Whether these join each other goes by all others, even those that add nothing.
                let others: Vec<usize> = terms
                    .least_early()
                    .into_iter()
                    .map(|i| self.region(&terms.all[i].tents))
                    .collect();
                let mut any = Region::new(Vec::new());
                any.any = others;
                row.push(Added {
                    region: self.regions.add(any),
                    order: Order {
                        joins: true,
                        is_late: false,
                    },
                    by: 0,
                });
            }
            // One that starts anew ends what came before it even where it adds nothing.
            let parts =
                !term.order.joins && terms.all.get(i + 1).is_some_and(|next| next.order.joins);
            let is_first = row
                .iter()
                .all(|term| self.regions.items[term.region].is_everywhere());
            if adds(i) || parts && !is_first {
                let by = by.by[i];
                row.push(self.added(&term.tents, by, term.order));
            }
        }
        self.rows.add(row)
    }

    fn region(&mut self, tents: &[Tent]) -> usize {
        self.regions.add(Region::new(tents.to_vec()))
    }

    fn added(&mut self, tents: &[Tent], by: f32, order: Order) -> Added {
        Added {
            region: self.region(tents),
            order,
            by: by.to_bits(),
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
        let row = |g| self.metric(&source, places(hvar.advance_width_mapping(), g, true));
        self.moves[ADVANCES].rows = (0..real).map(row).collect();
    }

    /// Rows of the line, and of heights and origins the font lists.
    fn listed_uprights(&mut self, font: &FontRef, real: u32) {
        if self.upright.is_none() {
            return;
        }
        if let Ok(mvar) = font.mvar() {
            if let Some(store) = mvar.item_variation_store() {
                let source = Source { store };
                self.line =
                    [b"hasc", b"hdsc"].map(|name| self.metric(&source, mvar_place(&mvar, name)));
            }
        }
        let Ok(vvar) = font.vvar() else { return };
        let source = Source {
            store: vvar.item_variation_store(),
        };
        if font.vmtx().is_ok() {
            let row = |g| self.metric(&source, places(vvar.advance_height_mapping(), g, true));
            self.moves[HEIGHTS].rows = (0..real).map(row).collect();
        }
        if font.vorg().is_ok() {
            let row = |g| self.metric(&source, places(vvar.v_org_mapping(), g, false));
            self.moves[ORIGINS] = Moves {
                way: ROUNDED_TOGETHER,
                rows: (0..real).map(row).collect(),
            };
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
            for (lane, is_needed) in [
                (ADVANCES, needs.advance),
                (HEIGHTS, needs.height),
                (ORIGINS, needs.origin),
            ] {
                if is_needed {
                    self.moves[lane].way = ANEW;
                }
            }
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
            if needs.advance {
                self.moves[ADVANCES].rows.push(0);
            }
            if needs.height {
                self.moves[HEIGHTS].rows.push(0);
            }
            if needs.origin {
                self.moves[ORIGINS].rows.push(0);
            }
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
                let stays = sum.whole.is_fixed() && sum.whole.base == from[lane] as f32;
                let row = if stays { 0 } else { self.sum_row(&terms, &sum) };
                self.moves[lane].rows.push(row);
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
        let Some((colors, place)) = place else {
            return 0;
        };
        let mut row = self.store_row(&colors.store, place);
        for term in &mut row {
            term.by = (f32::from_bits(term.by) * sign).to_bits();
        }
        self.rows.add(row)
    }

    /// The rows of the sides of a box that a font gives: left, right, bottom and top, those of the
    /// right and the top negated.
    fn given_rows(&mut self, colors: Option<&Colors>, given: &Given) -> [usize; 4] {
        [(0, 1.0), (2, -1.0), (1, 1.0), (3, -1.0)].map(|(i, sign)| {
            let item = given.first.map(|first| first.wrapping_add(i));
            self.color_row(colors, item, sign)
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
            let [left, right, bottom, top] = self.given_rows(colors, &given);
            let sides = match self.is_mark(glyph) {
                true => [left, right, bottom, top],
                false => [0, 0, bottom, top],
            };
            self.clips.push((glyph, sides));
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
            let steps: Vec<Step<usize, usize>> = steps
                .iter()
                .map(|step| {
                    let step = step.with(
                        |number| number,
                        |shape| match shape {
                            Shape::Glyph(glyph) => *known.entry(glyph).or_insert_with(|| {
                                let shape = self.whole(outlines, glyph);
                                self.shapes.push(shape);
                                (self.shapes.len() - 1) * 2
                            }),
                            Shape::Given(given) => {
                                let rows = self.given_rows(colors, &given);
                                self.frames.push((given.sides, rows));
                                self.frames.len() * 2 - 1
                            }
                        },
                    );
                    step.with(|number| self.number_row(colors, number), |shape| shape)
                })
                .collect();
            if steps.iter().all(|step| self.is_still(step)) {
                continue;
            }
            self.pictures.push(Picture {
                glyph: *glyph,
                along: self.is_mark(*glyph),
                steps,
            });
        }
        self.covers = covers;
    }

    fn number_row(&mut self, colors: Option<&Colors>, number: Number) -> usize {
        let base = Sum::from(Form::of(number.base as f32));
        let base = self.sum_row(&Terms::default(), &base);
        match (base, self.color_row(colors, number.item, 1.0)) {
            (row, 0) | (0, row) => row,
            rows => self.rows.0.add(Entry::Rows(rows.into())),
        }
    }

    /// How far a glyph reaches every way, whatever its default is.
    fn whole(&mut self, outlines: &mut Outlines, glyph: u32) -> Reach {
        let Some((outline, terms)) = outlines.read(glyph, true) else {
            return Reach {
                glyph,
                start: 0,
                sides: Default::default(),
            };
        };
        let sides = farthest(&terms, &outline.points);
        Reach {
            glyph,
            start: self.sum_row(&terms, &outline.sides[0]),
            sides: sides.map(|side| side.iter().map(|end| self.sum_row(&terms, end)).collect()),
        }
    }

    /// Whether nothing in a step moves.
    fn is_still(&self, step: &Step<usize, usize>) -> bool {
        let mut rows = Vec::new();
        let mut open = None;
        step.with(|row| rows.push(row), |shape| open = Some(shape));
        match open.map(|shape| (shape & 1, shape / 2)) {
            Some((0, shape)) => {
                let shape = &self.shapes[shape];
                rows.push(shape.start);
                rows.extend(shape.sides.iter().flatten());
            }
            Some((_, frame)) => rows.extend(self.frames[frame].1),
            None => {}
        }
        rows.iter().all(|row| self.is_fixed_row(*row))
    }

    fn is_fixed_row(&self, row: usize) -> bool {
        match &self.rows.0.items[row] {
            Entry::Rows(parts) => parts.iter().all(|part| self.is_fixed_row(*part)),
            Entry::Regions(row) => {
                let is_base = |added: &Added| self.regions.items[added.region].is_everywhere();
                row.iter().all(is_base)
            }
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
            let there = spanned(start.whole.base, [at(0), at(1), at(2), at(3)], false);
            if there == *shape || !along && (there[1], there[3]) == (shape[1], shape[3]) {
                return;
            }
        }
        if !along {
            // A glyph without width reaches nowhere, so where there is always some, how much it
            // is does not count.
            let is_wide = sides[0].iter().any(|first| {
                let mut wide = sides[1].iter();
                wide.any(|last| first.plus(last).negated().whole.least() > 0.0)
            });
            if is_wide {
                sides[0].clear();
                sides[1].clear();
            }
        }
        if std::env::var("G").is_ok_and(|g| g == glyph.to_string()) {
            for s in &sides {
                for f in s {
                    eprintln!("PROBE {f:?}");
                }
            }
            for t in &terms.all {
                eprintln!("PROBE {:?} {:?}", t.tents, t.order);
            }
        }
        let sides = sides.map(|side| side.iter().map(|end| self.sum_row(terms, end)).collect());
        let start = match along {
            true => self.sum_row(terms, start),
            false => 0,
        };
        self.reaches.push(Reach {
            glyph,
            start,
            sides,
        });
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
        let mut rows = Vec::new();
        for (name, is_given) in names.into_iter().zip(given) {
            let at = mvar_place(&mvar, name).filter(|_| is_given);
            rows.push(self.metric(&source, at));
        }
        self.moves[FACTS] = Moves {
            way: ROUNDED_TOGETHER,
            rows,
        };
        Ok(())
    }

    fn carets(&mut self, font: &FontRef) {
        let Some(store) = font.gdef().ok().and_then(|gdef| gdef.item_var_store()) else {
            return;
        };
        let source = Source { store };
        let carets = super::facts::carets(font).unwrap_or_default();
        let carets = carets.into_iter().flat_map(|(_, carets)| carets);
        let rows = carets.map(|(_, device)| {
            let at = match device {
                Some(DeviceOrVariationIndex::VariationIndex(at)) => Some(DeltaSetIndex {
                    outer: at.delta_set_outer_index(),
                    inner: at.delta_set_inner_index(),
                }),
                _ => None,
            };
            self.metric(&source, at)
        });
        self.moves[CARETS].rows = rows.collect();
    }

    /// Takes over the rows of values and attachment points, which the front end has read.
    fn front_rows(&mut self, ir: Ir) -> Result<()> {
        let section = ir.section(S_VAR);
        if section == 0 {
            return Ok(());
        }
        let regions: Vec<usize> = (0..ir.w(section + 2) as usize)
            .map(|i| {
                let at = ir.d(ir.d(section + 3) + i * 2);
                let word = |i: usize| ir.w(at + 1 + i) as i16;
                let tents =
                    (0..ir.w(at) as usize).map(|i| [0, 1, 2, 3].map(|side| word(i * 4 + side)));
                self.regions.add(Region::new(tents.collect()))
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
                Added {
                    region: regions[ir.w(at) as usize],
                    order: Order::default(),
                    by: (difference as f32).to_bits(),
                }
            });
            let row = self.rows.add(row.collect());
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

    fn write_reaches(&self, out: &mut Out, places: &[u32]) {
        out.all(self.line.map(|row| places[row]));
        out.num(self.reaches.len() as u32);
        out.ascending(self.reaches.iter().map(|reach| reach.glyph));
        out.num(self.shapes.len() as u32);
        let shapes = || self.reaches.iter().chain(&self.shapes);
        out.deltas(shapes().map(|shape| places[shape.start] as i32));
        for side in 0..4 {
            out.all(shapes().map(|shape| shape.sides[side].len() as u32));
        }
        let all = || shapes().flat_map(|shape| shape.sides.iter().flatten());
        out.num(all().count() as u32);
        out.deltas(all().map(|row| places[*row] as i32));
        let near = |reach: &&Reach| self.covers.contains_key(&reach.glyph);
        out.num(self.reaches.iter().filter(near).count() as u32);
        out.ascending(self.reaches.iter().filter(near).map(|reach| reach.glyph));
        out.num(self.clips.len() as u32);
        out.ascending(self.clips.iter().map(|clip| clip.0));
        for side in 0..4 {
            out.deltas(self.clips.iter().map(|clip| places[clip.1[side]] as i32));
        }
        out.num(self.frames.len() as u32);
        for side in 0..4 {
            out.deltas(self.frames.iter().map(|frame| frame.0[side] as i32));
            out.deltas(self.frames.iter().map(|frame| places[frame.1[side]] as i32));
        }
        out.num(self.pictures.len() as u32);
        for picture in &self.pictures {
            out.num(picture.glyph << 1 | picture.along as u32);
            out.num(picture.steps.len() as u32);
            for step in &picture.steps {
                write_step(out, step, places);
            }
        }
    }

    /// Writes what the font does away from its default position. `values` and `points` are those
    /// that name rows of the front end, in ascending order.
    pub fn write(&self, out: &mut Out, values: &[(u32, [u16; 4])], points: &[(u32, [u16; 2])]) {
        out.num(self.axes.len() as u32);
        if self.axes.is_empty() {
            return;
        }
        for axis in &self.axes {
            out.num(axis[0]);
            axis[1..].iter().for_each(|v| out.signed(*v as i32));
        }
        for bends in &self.bends {
            out.num(bends.len() as u32);
            for side in 0..2 {
                out.deltas(bends.iter().map(|b| b[side] as i32));
            }
        }
        let (places, blocks, joined) = self.rows.blocks();
        let lean = |row: &Option<usize>| row.map_or(0, |row| places[row] + 1);
        out.all(self.leans.iter().map(lean));
        let regions = &self.regions.items;
        out.num(regions.len() as u32);
        out.all(regions.iter().map(Region::length));
        let tents = || regions.iter().flat_map(|region| &region.tents);
        out.all(tents().map(|tent| tent[0] as u16 as u32));
        for side in 1..4 {
            out.deltas(tents().map(|tent| tent[side] as i32));
        }
        out.deltas(regions.iter().flat_map(|r| &r.any).map(|i| *i as i32));
        let kinds = regions;
        out.num(blocks.len() as u32);
        for (regions, rows) in blocks {
            out.num(regions.len() as u32);
            out.all(
                regions
                    .iter()
                    .map(|(region, order)| (*region as u32) << 2 | order.bits()),
            );
            out.num(rows.len() as u32);
            let adds = |i: &usize| kinds[regions[*i].0].any.is_empty();
            let columns = (0..regions.len()).filter(adds);
            let all = || {
                let columns = columns.clone();
                columns.flat_map(|i| rows.iter().map(move |row| row[i].by))
            };
            out.fractions(all().map(f32::from_bits));
        }
        out.num(joined.len() as u32);
        for side in 0..2 {
            out.deltas(joined.iter().map(|parts| parts[side] as i32));
        }
        for moves in &self.moves {
            let moved = (0..).zip(moves.rows.iter().map(|row| places[*row]));
            let moved: Vec<(u32, u32)> = moved.filter(|use_| use_.1 != 0).collect();
            out.num(moves.way);
            out.num(moved.len() as u32);
            out.ascending(moved.iter().map(|u| u.0));
            out.deltas(moved.iter().map(|u| u.1 as i32));
        }
        self.write_reaches(out, &places);
        // One more than the place of a row, or zero where the font names none.
        let row = |row: u16| match row {
            0 => 0,
            row => places[self.front[row as usize]] as i32 + 1,
        };
        out.num(values.len() as u32);
        out.ascending(values.iter().map(|v| v.0));
        for side in 0..4 {
            out.deltas(values.iter().map(|v| row(v.1[side])));
        }
        let place = |row: u16| places[self.front[row as usize]] as i32;
        let points = points.iter().map(|(point, rows)| (point, rows.map(place)));
        let points: Vec<_> = points.filter(|p| p.1 != [0; 2]).collect();
        out.num(points.len() as u32);
        out.ascending(points.iter().map(|p| *p.0));
        for side in 0..2 {
            out.deltas(points.iter().map(|p| p.1[side]));
        }
        for cases in &self.cases {
            out.num(cases.len() as u32);
            for case in cases {
                out.num(case.len() as u32);
                for [axis, least, most, _] in case {
                    out.num(*axis as u16 as u32);
                    out.signed(*least as i32);
                    out.signed(*most as i32);
                }
            }
        }
    }
}

fn write_step(out: &mut Out, step: &Step<usize, usize>, places: &[u32]) {
    let (kind, rows): (u32, &[usize]) = match step {
        Step::Shift(rows) => (STEP_SHIFT, rows),
        Step::Scale(rows) => (STEP_SCALE, rows),
        Step::ScaleAround(rows) => (STEP_SCALE_AROUND, rows),
        Step::Turn(rows) => (STEP_TURN, rows),
        Step::TurnAround(rows) => (STEP_TURN_AROUND, rows),
        Step::Lean(rows) => (STEP_LEAN, rows),
        Step::LeanAround(rows) => (STEP_LEAN_AROUND, rows),
        Step::Matrix(rows) => (STEP_MATRIX, rows),
        Step::Back => (STEP_BACK, &[]),
        Step::Open(_) => (STEP_OPEN, &[]),
        Step::Close => (STEP_CLOSE, &[]),
        Step::Fill => (STEP_FILL, &[]),
        Step::Group => (STEP_GROUP, &[]),
        Step::Join(_) => (STEP_JOIN, &[]),
    };
    out.num(kind);
    out.all(rows.iter().map(|row| places[*row]));
    match step {
        Step::Open(shape) => out.num(*shape as u32),
        Step::Join(way) => out.num(*way),
        _ => {}
    }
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
fn cases(ir: Ir, table: usize) -> Vec<Vec<Tent>> {
    let records = variations(ir, table);
    let of = |(conditions, _): (usize, usize)| match conditions {
        0 => Vec::new(),
        at if ir.w(at) == crate::format::NEVER => vec![[0, 1, 0, 0]],
        at => (0..ir.w(at) as usize)
            .map(|i| {
                let [axis, least, most] = [1, 2, 3].map(|side| ir.w(at + i * 3 + side) as i16);
                [axis, least, most, 0]
            })
            .collect(),
    };
    records.into_iter().map(of).collect()
}

/// The case that holds at the default position.
pub fn case_at_rest(ir: Ir, table: usize) -> Option<usize> {
    let holds = |case: &Vec<Tent>| {
        case.iter()
            .all(|[_, least, most, _]| (*least..=*most).contains(&0))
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
