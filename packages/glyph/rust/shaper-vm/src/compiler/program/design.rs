//! What moves with the axes of a variable font: the numbers of its glyphs, values and attachment
//! points, and which features stand in for others.
//!
//! Every difference a font gives ends up in one of two kinds of rows. The first are summed to
//! whole numbers in fixed point, as metrics are, and the second to fractions, as positioning is.

use super::ir::Ir;
use super::{Out, Pool};
use crate::compiler::metrics::Basics;
use crate::compiler::variations::trimmed;
use crate::compiler::{refuse, Result};
use crate::format::*;
use crate::program::wire::*;
use read_fonts::tables::glyf::{CompositeGlyphFlags, Glyf, Glyph};
use read_fonts::tables::gvar::GlyphVariationData;
use read_fonts::tables::layout::DeviceOrVariationIndex;
use read_fonts::tables::loca::Loca;
use read_fonts::tables::variations::{DeltaSetIndex, DeltaSetIndexMap, ItemVariationStore, Tuple};
use read_fonts::types::{GlyphId, MajorMinor, Tag};
use read_fonts::{FontRef, ReadError, TableProvider};
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// Axis, start, peak and end. A region without any reaches everywhere.
type Tent = [i16; 4];
type Region = Vec<Tent>;
/// A difference for each region.
type Row = Vec<(usize, i32)>;

/// Regions, and the rows over just those.
type Block<'a> = (Vec<usize>, Vec<&'a Row>);

/// Rows of one kind. Row zero is no difference.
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
    away: Vec<i32>,
    shift: u32,
    /// Times, and the row of every number.
    passes: Vec<(i32, Vec<usize>)>,
}

/// Glyph metrics at the default position, and how they move.
pub struct Design {
    axes: Vec<[u32; 4]>,
    bends: Vec<Vec<[i16; 2]>>,
    /// The row each axis takes from the others, if any.
    leans: Vec<Option<usize>>,
    regions: Pool<Region>,
    whole: Rows,
    part: Rows,
    lanes: [Vec<i32>; LANES],
    moves: [Moves; LANES],
    /// Rows the front end's stand for.
    front: Vec<usize>,
    cases: [Vec<Region>; 2],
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
            whole: Rows::new(),
            part: Rows::new(),
            lanes: Default::default(),
            moves: Default::default(),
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
        design.advances(font, ir, varies)?;
        if vertical {
            design.vertical(font, varies)?;
        }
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
            self.leans[axis] = row.map(|row| self.part.0.add(row));
        }
    }

    /// The row of a delta set that evaluates as the parser would, `None` if it cannot be read.
    fn store_row(&mut self, store: &ItemVariationStore, at: DeltaSetIndex) -> Option<Row> {
        let mut row = Row::new();
        let Some(data) = store.item_variation_data().get(at.outer as usize) else {
            return Some(row);
        };
        let data = data.ok()?;
        let regions = store.variation_region_list().ok()?;
        let regions = regions.variation_regions();
        for (i, difference) in data.delta_set(at.inner).enumerate() {
            let index = data.region_indexes().get(i).map(|index| index.get());
            let region = regions.get(index? as usize).ok()?;
            if difference == 0 {
                continue;
            }
            let axes = region.region_axes().iter().enumerate();
            let tents = axes.filter_map(|(axis, tent)| {
                let [start, peak, end] =
                    [tent.start_coord(), tent.peak_coord(), tent.end_coord()].map(|c| c.to_bits());
                // An axis of these shapes does not restrict the region.
                let is_open = peak == 0 || start > peak || peak > end || start < 0 && end > 0;
                (!is_open).then_some([axis as i16, start, peak, end])
            });
            let region = self.regions.add(tents.collect());
            row.push((region, difference));
        }
        Some(row)
    }

    /// The row of an item in a table of metrics.
    fn metric(&mut self, source: &Source, at: Option<DeltaSetIndex>) -> usize {
        let at = at.filter(|at| *at != DeltaSetIndex::NO_VARIATION_INDEX);
        let row = match (&source.store, at) {
            (Ok(store), Some(at)) => self.store_row(store, at),
            _ => None,
        };
        self.whole_row(row.unwrap_or_default())
    }

    /// Whole sums do not depend on the order of the terms.
    fn whole_row(&mut self, row: Row) -> usize {
        let mut terms: BTreeMap<usize, i64> = BTreeMap::new();
        for (region, difference) in &row {
            *terms.entry(*region).or_default() += *difference as i64;
        }
        let merged = terms.iter().filter(|t| *t.1 != 0);
        let merged: Option<Row> = merged
            .map(|(region, difference)| Some((*region, i32::try_from(*difference).ok()?)))
            .collect();
        self.whole.0.add(merged.unwrap_or(row))
    }

    fn advances(&mut self, font: &FontRef, ir: Ir, varies: bool) -> Result<()> {
        let glyphs = ir.glyphs() as usize;
        let at = ir.section(S_ADVANCES);
        let count = ir.w(at) as usize;
        self.lanes[ADVANCES] = (0..glyphs)
            .map(|g| match count {
                0 => ir.w(H_UPEM) as i32 / 2,
                count => ir.w(at + 1 + g.min(count - 1)) as i32,
            })
            .collect();
        // Without widths to add to, half an em stays what it is.
        if !varies || count == 0 {
            return Ok(());
        }
        if let Ok(hvar) = font.hvar() {
            let source = Source {
                store: hvar.item_variation_store(),
            };
            let rows = (0..glyphs as u32)
                .map(|g| self.metric(&source, places(hvar.advance_width_mapping(), g, true)))
                .collect();
            self.moves[ADVANCES].passes = vec![(1, rows)];
        } else {
            let sides = self.outlines(font, glyphs)?;
            self.moves[ADVANCES].passes = vec![
                (1, sides.iter().map(|s| s[1]).collect()),
                (-1, sides.iter().map(|s| s[0]).collect()),
            ];
        }
        Ok(())
    }

    fn vertical(&mut self, font: &FontRef, varies: bool) -> Result<()> {
        let metrics = Basics::new(font);
        let glyphs = metrics.num_glyphs;
        (self.lanes[HEIGHTS], self.lanes[ORIGINS]) = metrics.vertical_metrics(glyphs);
        if !varies {
            return Ok(());
        }
        let vmtx = font.vmtx().ok();
        let vvar = font.vvar().ok();
        let has_origins = font.vorg().is_ok();
        let source = vvar.as_ref().map(|vvar| Source {
            store: vvar.item_variation_store(),
        });
        let sides = match (&vmtx, &vvar) {
            (Some(_), None) => self.outlines(font, glyphs as usize)?,
            _ => vec![[0; 4]; glyphs as usize],
        };
        let mvar = font.mvar().ok();
        let [ascender, descender] = [b"hasc", b"hdsc"].map(|name| {
            let mvar = mvar.as_ref()?;
            let at = mvar_place(mvar, name)?;
            Some((mvar.item_variation_store()?, at))
        });
        let mut line = |found: Option<(_, DeltaSetIndex)>| match found {
            Some((store, at)) => self.metric(&Source { store }, Some(at)),
            None => 0,
        };
        let (ascender, descender) = (line(ascender), line(descender));
        let ascent = metrics.ascent as i32;
        let line = ascent - metrics.descent as i32;
        // Half of a difference takes a bit more until the end.
        let shift = (vmtx.is_none() && !has_origins) as u32;
        let mut heights = [Vec::new(), Vec::new()];
        let mut away = Vec::new();
        let mut origins: [Vec<usize>; 3] = Default::default();
        for g in 0..glyphs {
            let id = GlyphId::new(g);
            let [_, _, top, bottom] = sides[g as usize];
            let has_height = vmtx.as_ref().is_some_and(|vmtx| vmtx.advance(id).is_some());
            let mut moves = [0; 2];
            let (mut bearing, mut origin) = (0, 0);
            if let (Some(vvar), Some(source)) = (&vvar, &source) {
                if has_height {
                    let at = places(vvar.advance_height_mapping(), g, true);
                    moves[0] = self.metric(source, at);
                }
                bearing = self.metric(source, places(vvar.tsb_mapping(), g, false));
                origin = self.metric(source, places(vvar.v_org_mapping(), g, false));
            } else if vmtx.is_some() {
                if has_height {
                    moves = [bottom, top];
                }
                // The reference adds the last of the four points to a top bearing.
                bearing = bottom;
            }
            heights
                .iter_mut()
                .zip(moves)
                .for_each(|(rows, row)| rows.push(row));
            let (base, rows) = if has_origins {
                (0, [origin, 0, 0])
            } else if !metrics.is_empty(g) {
                // Away from the default position boxes are unknown, and the line stands in.
                (ascent << shift, [ascender, 0, 0])
            } else if let Some(vmtx) = &vmtx {
                let bearing_there = vmtx.side_bearing(id).unwrap_or_default() as i32;
                (bearing_there, [bearing, origin, 0])
            } else {
                (line, [0, ascender, descender])
            };
            away.push(base);
            origins
                .iter_mut()
                .zip(rows)
                .for_each(|(rows, row)| rows.push(row));
        }
        let [plus, minus] = heights;
        self.moves[HEIGHTS].passes = vec![(1, plus), (-1, minus)];
        let [first, second, last] = origins;
        self.moves[ORIGINS] = Moves {
            away: if has_origins { Vec::new() } else { away },
            shift,
            passes: vec![(1 << shift, first), (1, second), (-1, last)],
        };
        Ok(())
    }

    /// Rows of the four points that stand for a glyph's sides: left and right along the line, top
    /// and bottom across it. An outline can leave them to a component.
    fn outlines(&mut self, font: &FontRef, glyphs: usize) -> Result<Vec<[usize; 4]>> {
        let mut all = vec![[0; 4]; glyphs];
        let (Ok(loca), Ok(glyf), Ok(gvar)) = (font.loca(None), font.glyf(), font.gvar()) else {
            return Ok(all);
        };
        for (glyph, sides) in all.iter_mut().enumerate() {
            let Some((glyph, points)) = metrics_owner(&loca, &glyf, glyph as u32) else {
                continue;
            };
            let Ok(Some(data)) = gvar.glyph_variation_data(glyph) else {
                continue;
            };
            let rows = self.side_rows(&data, points, gvar.axis_count() as usize);
            for (row, side) in rows.into_iter().zip(sides) {
                let most: u64 = row.iter().map(|term| term.1.unsigned_abs() as u64).sum();
                if most > i16::MAX as u64 {
                    return refuse("an outline whose sides move by more than 16 bits");
                }
                *side = self.whole_row(row);
            }
        }
        Ok(all)
    }

    /// What the tuples of a glyph add to the points after its own `points`.
    fn side_rows(&mut self, data: &GlyphVariationData, points: usize, axes: usize) -> [Row; 4] {
        let mut rows: [Row; 4] = Default::default();
        for tuple in data.tuples() {
            let peak = tuple.peak();
            if peak.len() != axes {
                continue;
            }
            let ends = tuple.intermediate_start().zip(tuple.intermediate_end());
            let tents = (0..axes).filter_map(|axis| {
                let of = |tuple: &Tuple| tuple.get(axis).unwrap_or_default().to_bits();
                let peak = of(&peak);
                let (start, end) = match &ends {
                    Some((start, end)) => (of(start), of(end)),
                    None => (peak.min(0), peak.max(0)),
                };
                (peak != 0).then_some([axis as i16, start, peak, end])
            });
            let region = self.regions.add(tents.collect());
            for delta in tuple.deltas() {
                match (delta.position as usize).checked_sub(points) {
                    Some(side @ 0..2) => rows[side].push((region, delta.x_delta)),
                    Some(side @ 2..4) => rows[side].push((region, delta.y_delta)),
                    _ => {}
                }
            }
        }
        rows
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
        self.moves[FACTS].passes = vec![(1, rows)];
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
            self.moves[CARETS].passes = vec![(1, rows)];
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
                self.regions.add(tents.collect())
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
                (regions[ir.w(at) as usize], difference)
            });
            let row = self.part.0.add(row.collect());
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
        let (wholes, whole) = self.whole.blocks();
        let (parts, part) = self.part.blocks();
        out.all(
            self.leans
                .iter()
                .map(|row| row.map_or(0, |row| parts[row] + 1)),
        );
        let regions = &self.regions.items;
        out.num(regions.len() as u32);
        out.all(regions.iter().map(|region| region.len() as u32));
        out.all(regions.iter().flatten().map(|tent| tent[0] as u16 as u32));
        for side in 1..4 {
            out.deltas(regions.iter().flatten().map(|tent| tent[side] as i32));
        }
        for blocks in [whole, part] {
            out.num(blocks.len() as u32);
            for (regions, rows) in blocks {
                out.num(regions.len() as u32);
                out.all(regions.iter().map(|region| *region as u32));
                out.num(rows.len() as u32);
                for i in 0..regions.len() {
                    rows.iter().for_each(|row| out.signed(row[i].1));
                }
            }
        }
        for moves in &self.moves {
            out.num(!moves.away.is_empty() as u32);
            out.deltas(moves.away.iter().copied());
            out.num(moves.shift);
            let uses = |rows: &Vec<usize>| -> Vec<(u32, u32)> {
                let places = rows.iter().map(|row| wholes[*row]);
                (0..).zip(places).filter(|use_| use_.1 != 0).collect()
            };
            let passes = moves.passes.iter().map(|(times, rows)| (times, uses(rows)));
            let passes: Vec<_> = passes.filter(|pass| !pass.1.is_empty()).collect();
            out.num(passes.len() as u32);
            for (times, uses) in passes {
                out.signed(*times);
                out.num(uses.len() as u32);
                out.ascending(uses.iter().map(|u| u.0));
                out.deltas(uses.iter().map(|u| u.1 as i32));
            }
        }
        let row = |row: u16| parts[self.front[row as usize]] as i32;
        out.num(values.len() as u32);
        out.ascending(values.iter().map(|v| v.0));
        for side in 0..4 {
            out.deltas(values.iter().map(|v| row(v.1[side])));
        }
        out.num(points.len() as u32);
        out.ascending(points.iter().map(|p| p.0));
        for side in 0..2 {
            out.deltas(points.iter().map(|p| row(p.1[side])));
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

/// The glyph whose outline a glyph takes its sides from, and how many points come before them.
fn metrics_owner(loca: &Loca, glyf: &Glyf, glyph: u32) -> Option<(GlyphId, usize)> {
    let mut glyph = GlyphId::new(glyph);
    for _ in 0..=64 {
        let outline = match loca.get_glyf(glyph, glyf).ok()? {
            None => return Some((glyph, 0)),
            Some(Glyph::Simple(outline)) => return Some((glyph, outline.num_points())),
            Some(Glyph::Composite(outline)) => outline,
        };
        let is_owner = CompositeGlyphFlags::USE_MY_METRICS;
        let parts = || outline.component_glyphs_and_flags();
        match parts().filter(|part| part.1.contains(is_owner)).last() {
            Some(part) => glyph = part.0.into(),
            None => return Some((glyph, parts().count())),
        }
    }
    None
}

/// Where a font keeps how one of its metrics varies. Halves the records as the parser does, which
/// shows in a font that has them out of order.
fn mvar_place(mvar: &read_fonts::tables::mvar::Mvar, name: &[u8; 4]) -> Option<DeltaSetIndex> {
    let mut records = mvar.value_records();
    loop {
        let (before, rest) = records.split_at(records.len() / 2);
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
fn cases(ir: Ir, table: usize) -> Vec<Region> {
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
    let holds = |case: &Region| {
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
