//! What moves with the axes of a variable font: the numbers of its glyphs, values and attachment
//! points, how far glyphs reach, and which features stand in for others.
//!
//! Every difference a font gives ends up in one kind of row, summed as fractions and rounded where
//! it is used. Metrics and synthetic values follow HarfBuzz.

use super::cover::{cover, Cover};
use super::ir::Ir;
use super::outline::{least, negated, Form, Outlines, Place, Tents};
use super::{Out, Pool};
use crate::compiler::variations::trimmed;
use crate::compiler::{refuse, Result};
use crate::format::*;
use crate::program::spanned;
use crate::program::wire::*;
use read_fonts::tables::layout::DeviceOrVariationIndex;
use read_fonts::tables::os2::SelectionFlags;
use read_fonts::tables::variations::{DeltaSetIndex, DeltaSetIndexMap, ItemVariationStore};
use read_fonts::types::{GlyphId, MajorMinor, Tag};
use read_fonts::{FontRef, ReadError, TableProvider};
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// Axis, start, peak and end.
type Tent = [i16; 4];

/// Part of the design space. Without tents it reaches everywhere.
#[derive(Clone, PartialEq, Eq, Hash)]
struct Region {
    /// Whether how far it reaches is found in double precision, as that of outlines is.
    is_fine: bool,
    tents: Vec<Tent>,
}

/// What each region adds, as the bits of a fraction, in the order the font lists them.
type Row = Vec<(usize, u32)>;

/// Regions, and the rows over just those.
type Block<'a> = (Vec<usize>, Vec<&'a Row>);

/// Row zero is no difference.
struct Rows(Pool<Row>);

impl Rows {
    fn new() -> Self {
        let mut rows = Pool::new();
        rows.add(Row::new());
        Self(rows)
    }

    /// The places rows are written at: those over the same regions stand together.
    fn blocks(&self) -> (Vec<u32>, Vec<Block<'_>>) {
        let mut blocks: BTreeMap<Vec<usize>, Vec<usize>> = BTreeMap::new();
        for (id, row) in self.0.items.iter().enumerate().skip(1) {
            let regions = row.iter().map(|term| term.0).collect();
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
        let rows = |ids: Vec<usize>| ids.iter().map(|id| &self.0.items[*id]).collect();
        let blocks = blocks
            .into_iter()
            .map(|(regions, ids)| (regions, rows(ids)));
        (places, blocks.collect())
    }
}

/// How the numbers of a lane move: see `program::design`.
#[derive(Default)]
struct Moves {
    is_whole: bool,
    /// The row of every number.
    rows: Vec<usize>,
}

/// What is above the line, below it, and between: metrics a font without vertical ones is set by.
struct Line {
    sides: [i32; 2],
    rows: [usize; 2],
    gives_heights: bool,
    gives_origins: bool,
}

/// The numbers that can be a glyph's least or most along or across the line somewhere, those that
/// can be the most negated. All are rows, and so is where the glyph starts.
struct Reach {
    glyph: u32,
    start: usize,
    sides: [Vec<usize>; 4],
}

/// Glyph metrics at the default position, and how they move.
pub struct Design {
    axes: Vec<[u32; 4]>,
    bends: Vec<Vec<[i16; 2]>>,
    /// The row each axis takes from the others, if any.
    leans: Vec<Option<usize>>,
    regions: Pool<Region>,
    rows: Rows,
    lanes: [Vec<i32>; LANES],
    moves: [Moves; LANES],
    line: Line,
    /// Left, top, width and height of glyphs, where they are known. Empty where nothing asks.
    boxes: Vec<Option<[i32; 4]>>,
    reaches: Vec<Reach>,
    /// Glyphs that are painted.
    covers: BTreeMap<u32, Cover>,
    /// Rows the front end's stand for.
    front: Vec<usize>,
    cases: [Vec<Vec<Tent>>; 2],
    pub has_vertical: bool,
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
    /// Reads metrics, and unless the font is to stay at its default position, how it varies.
    pub fn new(font: &FontRef, ir: Ir, vertical: bool, varies: bool) -> Result<Self> {
        let mut design = Self {
            axes: Vec::new(),
            bends: Vec::new(),
            leans: Vec::new(),
            regions: Pool::new(),
            rows: Rows::new(),
            lanes: Default::default(),
            moves: Default::default(),
            line: Line {
                sides: [0; 2],
                rows: [0; 2],
                gives_heights: false,
                gives_origins: false,
            },
            boxes: Vec::new(),
            reaches: Vec::new(),
            covers: BTreeMap::new(),
            front: vec![0],
            cases: Default::default(),
            has_vertical: vertical,
        };
        let axes = font.fvar().ok().filter(|_| varies);
        if let Some(fvar) = &axes {
            // Axes that cannot be read are none.
            design.axes(font, fvar.axes().unwrap_or_default());
        }
        let varies = !design.axes.is_empty();
        design.advances(ir);
        if varies {
            design.listed_advances(font, ir);
        }
        if vertical {
            design.vertical(font, ir, varies);
        }
        design.shapes(font, ir, varies)?;
        design.facts(font, varies)?;
        design.carets(font, varies)?;
        if varies {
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
            self.leans[axis] = Some(self.rows.0.add(row));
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
            let axes = region.region_axes().iter().enumerate();
            let tents = axes.filter_map(|(axis, along)| {
                let along = [along.start_coord(), along.peak_coord(), along.end_coord()]
                    .map(|c| c.to_bits());
                tent(axis, along, false)
            });
            let region = self.regions.add(Region {
                is_fine: false,
                tents: tents.collect(),
            });
            row.push((region, (difference as f32).to_bits()));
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
        self.rows.0.add(row)
    }

    /// The row of a number that is `by.base` more as soon as the font moves, and then moves.
    fn form_row(&mut self, terms: &[Tents], by: &Form) -> usize {
        let everywhere = (by.base != 0.0).then_some((&[][..], by.base));
        let terms = terms
            .iter()
            .map(|tents| &tents[..])
            .zip(by.by.iter().copied());
        let terms = everywhere
            .into_iter()
            .chain(terms.filter(|term| term.1 != 0.0));
        let row = terms.map(|(tents, by)| {
            let region = Region {
                is_fine: true,
                tents: tents.to_vec(),
            };
            (self.regions.add(region), by.to_bits())
        });
        let row = row.collect();
        self.rows.0.add(row)
    }

    fn advances(&mut self, ir: Ir) {
        let glyphs = ir.glyphs() as usize;
        let at = ir.section(S_ADVANCES);
        let count = ir.w(at) as usize;
        self.lanes[ADVANCES] = (0..glyphs)
            .map(|g| match count {
                0 => ir.w(H_UPEM) as i32 / 2,
                count => ir.w(at + 1 + g.min(count - 1)) as i32,
            })
            .collect();
    }

    /// Rows of advances the font lists. Without widths to add to, half an em stays what it is.
    fn listed_advances(&mut self, font: &FontRef, ir: Ir) {
        let Ok(hvar) = font.hvar() else { return };
        if ir.w(ir.section(S_ADVANCES)) == 0 {
            return;
        }
        let source = Source {
            store: hvar.item_variation_store(),
        };
        let row = |g| self.metric(&source, places(hvar.advance_width_mapping(), g, true));
        self.moves[ADVANCES].rows = (0..ir.glyphs() as u32).map(row).collect();
    }

    /// Heights and origins, but for those that come from outlines.
    fn vertical(&mut self, font: &FontRef, ir: Ir, varies: bool) {
        let glyphs = 0..ir.glyphs() as u32;
        let vmtx = font.vmtx().ok();
        let vorg = font.vorg().ok();
        self.line(font, ir, varies);
        self.line.gives_heights = vmtx.is_none();
        self.line.gives_origins = vorg.is_none() && !(vmtx.is_some() && font.glyf().is_ok());
        let [above, below] = self.line.sides.map(i32::abs);
        self.lanes[HEIGHTS] = match &vmtx {
            None => vec![above + below; glyphs.len()],
            Some(vmtx) => {
                let height = |g| vmtx.advance(GlyphId::new(g));
                let height = |g| height(g).unwrap_or(ir.w(H_UPEM)) as i32;
                glyphs.clone().map(height).collect()
            }
        };
        self.lanes[ORIGINS] = match &vorg {
            None => vec![0; glyphs.len()],
            Some(vorg) => {
                let origin = |g| vorg.vertical_origin_y(GlyphId::new(g)) as i32;
                glyphs.clone().map(origin).collect()
            }
        };
        let vvar = font.vvar().ok().filter(|_| varies);
        let Some(vvar) = &vvar else { return };
        let source = Source {
            store: vvar.item_variation_store(),
        };
        if vmtx.is_some() {
            let row = |g| self.metric(&source, places(vvar.advance_height_mapping(), g, true));
            self.moves[HEIGHTS].rows = glyphs.clone().map(row).collect();
        }
        if vorg.is_some() {
            let row = |g| self.metric(&source, places(vvar.v_org_mapping(), g, false));
            self.moves[ORIGINS] = Moves {
                is_whole: true,
                rows: glyphs.map(row).collect(),
            };
        }
    }

    /// The ascender and descender the font asks to be set by.
    fn line(&mut self, font: &FontRef, ir: Ir, varies: bool) {
        let os2 = font.os2().ok().filter(|os2| {
            let asks = SelectionFlags::USE_TYPO_METRICS;
            os2.fs_selection().contains(asks)
        });
        let given = match (os2, font.hhea()) {
            (Some(os2), _) => [os2.s_typo_ascender(), os2.s_typo_descender()],
            (_, Ok(hhea)) => [hhea.ascender().to_i16(), hhea.descender().to_i16()],
            _ => {
                let em = ir.w(H_UPEM) as i32;
                let above = (em as f32 * 0.8) as i32;
                self.line.sides = [above, above - em];
                return;
            }
        };
        self.line.sides = given.map(|side| side as i32);
        let Some(mvar) = font.mvar().ok().filter(|_| varies) else {
            return;
        };
        if let Some(store) = mvar.item_variation_store() {
            let source = Source { store };
            self.line.rows =
                [b"hasc", b"hdsc"].map(|name| self.metric(&source, mvar_place(&mvar, name)));
        }
    }

    /// What outlines say: how glyphs move where no table does, how far they reach, and where
    /// their tops are.
    fn shapes(&mut self, font: &FontRef, ir: Ir, varies: bool) -> Result<()> {
        let glyphs = ir.glyphs() as u32;
        let flags = ir.w(H_FLAGS);
        let places_marks =
            ir.section(S_GPOS) == 0 && (flags & F_KERN == 0 || flags & F_KERN_CROSS == 0);
        let centers = self.has_vertical && self.line.gives_origins;
        if places_marks || centers {
            let covers = (0..glyphs).filter_map(|g| Some((g, cover(font, g)?)));
            self.covers = covers.collect();
            self.boxes = boxes(font, ir, &self.covers)?;
        }
        let mut outlines = Outlines::new(font);
        let has_widths = ir.w(ir.section(S_ADVANCES)) != 0;
        let finds = |table: bool| table && varies && outlines.is_some();
        let needs = Needs {
            advance: finds(has_widths && font.hvar().is_err()),
            height: finds(self.has_vertical && !self.line.gives_heights && font.vvar().is_err()),
            origin: self.has_vertical && !self.line.gives_origins && font.vorg().is_err(),
            along: finds(places_marks),
            across: finds(places_marks || centers),
        };
        for (lane, is_needed) in [
            (ADVANCES, needs.advance),
            (HEIGHTS, needs.height),
            (ORIGINS, needs.origin && varies),
        ] {
            if is_needed {
                self.moves[lane].is_whole = true;
            }
        }
        if let (true, Some(outlines)) = (needs.any(), &mut outlines) {
            for glyph in 0..glyphs {
                self.shape(outlines, glyph, &needs, ir.w(H_UPEM) as i32);
            }
        }
        if varies && !self.boxes.is_empty() {
            self.clips(font);
        }
        if centers {
            let [above, below] = self.line.sides.map(i32::abs);
            let origin = |shape: &Option<[i32; 4]>| match shape {
                Some([_, top, _, height]) => top + ((above + below + height) >> 1),
                None => above,
            };
            self.lanes[ORIGINS] = self.boxes.iter().map(origin).collect();
        }
        if !places_marks {
            if !varies {
                self.boxes.clear();
            }
            // Only how high and deep glyphs reach is asked for.
            for shape in self.boxes.iter_mut().flatten() {
                (shape[0], shape[2]) = (0, 0);
            }
        }
        Ok(())
    }

    fn shape(&mut self, outlines: &mut Outlines, glyph: u32, needs: &Needs, em: i32) {
        let g = glyph as usize;
        let Some(outline) = outlines.read(glyph, needs.across) else {
            if needs.advance {
                self.moves[ADVANCES].rows.push(0);
            }
            if needs.height {
                self.moves[HEIGHTS].rows.push(0);
            }
            if needs.origin {
                self.moves[ORIGINS].rows.push(0);
                self.lanes[ORIGINS][g] = em;
            }
            return;
        };
        let terms = &outlines.terms;
        let [left, right, top, bottom] = &outline.sides;
        if needs.origin {
            self.lanes[ORIGINS][g] = top.base as i32;
        }
        if self.axes.is_empty() {
            return;
        }
        let away = |form: Form, from: i32| Form {
            base: form.base - from as f32,
            by: form.by,
        };
        for (lane, is_needed, form) in [
            (ADVANCES, needs.advance, right.minus(left)),
            (HEIGHTS, needs.height, top.minus(bottom)),
            (ORIGINS, needs.origin, top.clone()),
        ] {
            if is_needed {
                let row = self.form_row(terms, &away(form, self.lanes[lane][g]));
                self.moves[lane].rows.push(row);
            }
        }
        if needs.across {
            match self.covers.get(&glyph) {
                None => self.reach(
                    terms,
                    glyph,
                    &outline.sides[0],
                    &outline.points,
                    needs.along,
                ),
                Some(Cover::Box(..)) => {}
                Some(Cover::Glyphs(layers)) => {
                    if let Some(points) = outlines.stack(layers) {
                        self.reach(
                            &outlines.terms,
                            glyph,
                            &Form::default(),
                            &points,
                            needs.along,
                        );
                    }
                }
            }
        }
    }

    /// Boxes that a font gives and varies.
    fn clips(&mut self, font: &FontRef) {
        let Ok(colr) = font.colr() else { return };
        let Some(Ok(store)) = colr.item_variation_store() else {
            return;
        };
        let clips = self.covers.iter().filter_map(|(glyph, cover)| match cover {
            Cover::Box(sides, Some(first)) => Some((*glyph, *sides, *first)),
            _ => None,
        });
        for (glyph, [left, bottom, right, top], first) in clips.collect::<Vec<_>>() {
            let mut side = |from: i32, i: u32, sign: f32| {
                let item = first.wrapping_add(i);
                let at = match colr.var_index_map() {
                    Some(map) => map.ok().and_then(|map| map.get(item).ok()),
                    None => Some(DeltaSetIndex {
                        outer: (item >> 16) as u16,
                        inner: item as u16,
                    }),
                };
                let mut row = at.map_or(Row::new(), |at| self.store_row(&store, at));
                let everywhere = Region {
                    is_fine: false,
                    tents: Vec::new(),
                };
                row.insert(0, (self.regions.add(everywhere), (from as f32).to_bits()));
                for (_, by) in &mut row {
                    *by = (f32::from_bits(*by) * sign).to_bits();
                }
                vec![self.rows.0.add(row)]
            };
            let sides = [
                side(left, 0, 1.0),
                side(right, 2, -1.0),
                side(bottom, 1, 1.0),
                side(top, 3, -1.0),
            ];
            self.reaches.push(Reach {
                glyph,
                start: 0,
                sides,
            });
        }
        self.reaches.sort_by_key(|reach| reach.glyph);
    }

    /// Keeps the points that can be the first or last of a glyph along either way.
    fn reach(&mut self, terms: &[Tents], glyph: u32, start: &Form, points: &[Place], along: bool) {
        let Some(Some(shape)) = self.boxes.get(glyph as usize) else {
            return;
        };
        let first = least(points.iter().map(|p| &p[0]));
        let back: Vec<Form> = points.iter().map(|p| negated(&p[0])).collect();
        let last = least(back.iter());
        let up: Vec<Form> = points.iter().map(|p| negated(&p[1])).collect();
        let bottom = least(points.iter().map(|p| &p[1]));
        let mut sides = [first, last, bottom, least(up.iter())];
        let is_fixed = start.is_fixed() && sides.iter().flatten().all(Form::is_fixed);
        if is_fixed {
            let at = |side: usize| sides[side].first().map(|form| form.base);
            let there = spanned(start.base, [at(0), at(1), at(2), at(3)], false);
            if there == *shape || !along && (there[1], there[3]) == (shape[1], shape[3]) {
                return;
            }
        }
        if !along {
            // A glyph without width reaches nowhere, so where there is always some, how much it
            // is does not count.
            let is_wide = sides[0].iter().any(|first| {
                let mut wide = sides[1].iter();
                wide.any(|last| negated(first).minus(last).least() > 0.0)
            });
            if is_wide {
                sides[0].clear();
                sides[1].clear();
            }
        }
        let sides = sides.map(|side| side.iter().map(|end| self.form_row(terms, end)).collect());
        let start = match along {
            true => self.form_row(terms, start),
            false => 0,
        };
        self.reaches.push(Reach {
            glyph,
            start,
            sides,
        });
    }

    /// Metrics of lines, for those the font gives.
    fn facts(&mut self, font: &FontRef, varies: bool) -> Result<()> {
        let lines = super::facts::lines(font)?;
        self.lanes[FACTS] = lines.metrics.to_vec();
        let Some(mvar) = font.mvar().ok().filter(|_| varies) else {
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
            is_whole: true,
            rows,
        };
        Ok(())
    }

    fn carets(&mut self, font: &FontRef, varies: bool) -> Result<()> {
        let store = font.gdef().ok().and_then(|gdef| gdef.item_var_store());
        let source = store.filter(|_| varies).map(|store| Source { store });
        let mut rows = Vec::new();
        for (_, carets) in super::facts::carets(font).unwrap_or_default() {
            for (caret, device) in carets {
                self.lanes[CARETS].push(caret);
                let at = match device {
                    Some(DeviceOrVariationIndex::VariationIndex(at)) => Some(DeltaSetIndex {
                        outer: at.delta_set_outer_index(),
                        inner: at.delta_set_inner_index(),
                    }),
                    _ => None,
                };
                rows.push(match &source {
                    Some(source) => self.metric(source, at),
                    None => 0,
                });
            }
        }
        if varies {
            self.moves[CARETS].rows = rows;
        }
        Ok(())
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
                self.regions.add(Region {
                    is_fine: false,
                    tents: tents.collect(),
                })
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
                (regions[ir.w(at) as usize], (difference as f32).to_bits())
            });
            let row = self.rows.0.add(row.collect());
            self.front.push(row);
        }
        Ok(())
    }

    pub fn varies(&self) -> bool {
        !self.axes.is_empty()
    }

    pub fn lane(&self, lane: usize) -> &[i32] {
        &self.lanes[lane]
    }

    /// Writes the boxes glyphs have at the default position, where anything asks for them.
    pub fn write_boxes(&self, out: &mut Out) {
        out.num(self.boxes.len() as u32);
        out.all(self.boxes.iter().map(|shape| shape.is_some() as u32));
        for side in 0..4 {
            out.deltas(self.boxes.iter().flatten().map(|shape| shape[side]));
        }
    }

    fn write_reaches(&self, out: &mut Out, places: &[u32]) {
        let line = &self.line;
        let gives = [line.gives_heights, line.gives_origins].map(|g| g && self.has_vertical);
        out.num(gives[0] as u32 | (gives[1] as u32) << 1);
        for (side, row) in line.sides.iter().zip(line.rows) {
            out.signed(*side);
            out.num(places[row]);
        }
        out.num(self.reaches.len() as u32);
        out.ascending(self.reaches.iter().map(|reach| reach.glyph));
        out.deltas(self.reaches.iter().map(|reach| places[reach.start] as i32));
        for side in 0..4 {
            out.all(self.reaches.iter().map(|r| r.sides[side].len() as u32));
        }
        let near = |reach: &&Reach| self.covers.contains_key(&reach.glyph);
        let all = || self.reaches.iter().flat_map(|r| r.sides.iter().flatten());
        out.num(all().count() as u32);
        out.deltas(all().map(|row| places[*row] as i32));
        out.num(self.reaches.iter().filter(near).count() as u32);
        out.ascending(self.reaches.iter().filter(near).map(|reach| reach.glyph));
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
        let (places, blocks) = self.rows.blocks();
        let lean = |row: &Option<usize>| row.map_or(0, |row| places[row] + 1);
        out.all(self.leans.iter().map(lean));
        let regions = &self.regions.items;
        out.num(regions.len() as u32);
        let length = |region: &Region| region.tents.len() as u32 * 2 + region.is_fine as u32;
        out.all(regions.iter().map(length));
        let tents = || regions.iter().flat_map(|region| &region.tents);
        out.all(tents().map(|tent| tent[0] as u16 as u32));
        for side in 1..4 {
            out.deltas(tents().map(|tent| tent[side] as i32));
        }
        out.num(blocks.len() as u32);
        for (regions, rows) in blocks {
            out.num(regions.len() as u32);
            out.all(regions.iter().map(|region| *region as u32));
            out.num(rows.len() as u32);
            let all = || (0..regions.len()).flat_map(|i| rows.iter().map(move |row| row[i].1));
            out.fractions(all().map(f32::from_bits));
        }
        for moves in &self.moves {
            let moved = (0..).zip(moves.rows.iter().map(|row| places[*row]));
            let moved: Vec<(u32, u32)> = moved.filter(|use_| use_.1 != 0).collect();
            out.num(moves.is_whole as u32);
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

/// Boxes of glyphs at the default position.
fn boxes(font: &FontRef, ir: Ir, covers: &BTreeMap<u32, Cover>) -> Result<Vec<Option<[i32; 4]>>> {
    let at = ir.section(S_EXTENTS);
    if at == 0 {
        return refuse("glyphs placed by their boxes, compiled without any");
    }
    let hmtx = font.hmtx().ok();
    let has_outlines = font.glyf().is_ok();
    let of = |g: u32| {
        let word = |i: usize| ir.w(at + 1 + g as usize * 4 + i) as i16 as i32;
        let [x_min, y_min, x_max, y_max] = [0, 1, 2, 3].map(word);
        if (x_min, x_max) == (i16::MAX as i32, i16::MIN as i32) {
            return None;
        }
        let shape = [
            x_min,
            y_max.max(y_min),
            (x_max - x_min).abs(),
            -(y_max - y_min).abs(),
        ];
        if !has_outlines || shape == [0; 4] {
            return Some(shape);
        }
        // Outlines are drawn from where the metrics say they start.
        let bearing = hmtx.as_ref().and_then(|t| t.side_bearing(GlyphId::new(g)));
        let [_, top, width, height] = shape;
        Some([
            bearing.map_or(x_min.min(x_max), i32::from),
            top,
            width,
            height,
        ])
    };
    let glyphs = 0..ir.glyphs() as u32;
    let around = |cover: &Cover| {
        let layers = match cover {
            Cover::Glyphs(layers) => layers,
            Cover::Box([left, bottom, right, top], _) => {
                return Some([*left, *top, right - left, bottom - top]);
            }
        };
        let all = layers.iter().filter(|layer| glyphs.contains(*layer));
        let all = all
            .filter_map(|layer| of(*layer))
            .filter(|shape| *shape != [0; 4]);
        let all = all.reduce(|a, b| {
            let (left, top) = (a[0].min(b[0]), a[1].max(b[1]));
            let right = (a[0] + a[2]).max(b[0] + b[2]);
            let bottom = (a[1] + a[3]).min(b[1] + b[3]);
            [left, top, right - left, bottom - top]
        });
        Some(all.unwrap_or_default())
    };
    let all = glyphs
        .clone()
        .map(|g| covers.get(&g).map_or_else(|| of(g), around));
    Ok(all.collect())
}

/// How a region narrows along an axis, `None` for one that does not. A shape that makes no sense
/// does not either, but in outlines, for `is_fine`, it leaves out the middle. That is written as a
/// peak there.
pub fn tent(axis: usize, [start, peak, end]: [i16; 3], is_fine: bool) -> Option<Tent> {
    let axis = axis as i16;
    if peak == 0 {
        None
    } else if start > peak || peak > end || start < 0 && end > 0 {
        is_fine.then_some([axis, 0, 0, 0])
    } else {
        Some([axis, start, peak, end])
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
