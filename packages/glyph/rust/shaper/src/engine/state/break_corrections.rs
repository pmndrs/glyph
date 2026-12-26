//! Break corrections from shaping each line edge alone and comparing it with the paragraph.

use super::*;
use crate::engine::{
    cluster_state::{CLUSTER_NO_LETTER_SPACING, PricedEdge},
    line_composition::is_corrected,
};

pub(in crate::engine) struct ShapedBreakCorrections<'a, 'b> {
    pub(super) shaper: &'a RefCell<&'b mut ShaperRegistry>,
    pub(super) text: &'a [u16],
    pub(super) runs: &'a [ShapingRun],
    pub(super) styles: &'a StyleArena,
    pub(super) clusters: &'a ClusterArena,
}
impl ShapedBreakCorrections<'_, '_> {
    /// The correction on `side` (0 = L, 1 = R) of `boundary`, zero unless it needs one, priced on first use.
    pub(super) fn correction(
        &mut self,
        boundary: usize,
        side: usize,
    ) -> Result<PricedEdge, EngineError> {
        let c = self.clusters;
        if !is_corrected(&c.flags, boundary) || (side == 0 && self.keeps_end(boundary)) {
            return Ok((Correction::ZERO, false));
        }
        if let Some(correction) = c.break_correction(boundary, side) {
            return Ok(correction);
        }
        let (start, end) = self.island(boundary);
        let range = if side == 0 {
            (start, boundary)
        } else {
            (boundary, end)
        };
        let correction = self.delta(range, (side != 0, side == 0), Some((boundary, side)))?;
        c.set_break_correction(boundary, side, correction);
        Ok(correction)
    }

    /// As Chromium reshapes line ends, a space ending the line leaves its end as is.
    fn keeps_end(&self, line_end: usize) -> bool {
        self.clusters.flags[line_end - 1] & CLUSTER_HANGS != 0
    }

    /// The clusters around `boundary` that a line edge there reshapes, up to a tab: that has the
    /// direction of the paragraph, so the text on its two sides need not stand side by side.
    fn island(&self, boundary: usize) -> (usize, usize) {
        let (c, text) = (self.clusters, self.text);
        let (start, end) = c.island(boundary);
        let before = (start + 1..boundary).rfind(|index| c.is_tab(text, index - 1));
        let after = (boundary..end).find(|index| c.is_tab(text, *index));
        (before.unwrap_or(start), after.unwrap_or(end))
    }

    /// The clusters of the island `[start, end)` whose new shapes count. Where a chain goes on past an edge, the
    /// character there is shaped with its neighbor missing, so the paragraph's glyphs stay. A tab ends a chain.
    pub(super) fn shaped_whole(
        &self,
        (mut start, mut end): (usize, usize),
        (lead, trail): (bool, bool),
    ) -> (usize, usize) {
        let c = self.clusters;
        let drawn = |index: usize| c.glyph_counts[index] != 0;
        let cut = |index: usize| {
            c.joined_before(index) && !c.is_tab(self.text, index - 1) && !c.is_tab(self.text, index)
        };
        if !lead && cut(start) {
            start = (start + 1..end).find(|index| drawn(*index)).unwrap_or(end);
        }
        if !trail && cut(end) {
            end = (start..end).rfind(|index| drawn(*index)).unwrap_or(start);
        }
        (start, end)
    }

    /// Shapes clusters `[start, end)` and hands the glyphs to `consume`. `lead`/`trail` say the
    /// range begins/ends its line; any other edge shapes with [`SHAPING_CONTEXT`] clusters of context.
    pub(super) fn shape_range(
        &mut self,
        (start, end): (usize, usize),
        (lead, trail): (bool, bool),
        consume: &mut dyn FnMut(&harfrust::GlyphBuffer) -> Result<(), u32>,
    ) -> Result<(), EngineError> {
        let c = self.clusters;
        let run = self.runs[c.source_runs[start] as usize];
        let (item_start, item_end) = (c.starts[start], c.ends[end - 1]);
        let before = c.starts[start.saturating_sub(SHAPING_CONTEXT)].max(run.text_start);
        let after = c.ends[(end + SHAPING_CONTEXT).min(c.starts.len()) - 1].min(run.text_end);
        self.shaper
            .borrow_mut()
            .with_shaped_range(
                c.font_handles[start],
                self.text,
                ShapeRunRef {
                    text_start: run.text_start,
                    text_end: run.text_end,
                    script: run.script,
                    language: self.styles.resolved_language(run.style),
                    features: self.styles.resolved_features(run.style),
                    direction: run.direction,
                    graphemes: &c.starts,
                    flags: 0x40,
                },
                ShapeRangeRef {
                    item_start,
                    item_end,
                    context_start: if lead { item_start } else { before },
                    context_end: if trail { item_end } else { after },
                    flags: 0x40
                        | u32::from(lead || start == 0)
                        | (u32::from(trail || end == c.starts.len()) << 1),
                },
                consume,
            )
            .map_err(shaper_error)
    }

    /// Hands `consume` the arena and run holding clusters `[start, end)` shaped alone with `edges`. A corrected
    /// boundary's own island, `slot` = (boundary, side), is shaped once per cluster build and kept, so the fitter
    /// that prices it and every line edge that draws it, on any relayout, share one shaping.
    /// An overlapping line edge can also retry the last temporary range. Cache one exact range
    /// with its line-edge flags, since the same text can shape differently with different context.
    pub(super) fn with_island(
        &mut self,
        (start, end): (usize, usize),
        edges: (bool, bool),
        slot: Option<(usize, usize)>,
        consume: &mut dyn FnMut(&ShapeArena, usize) -> Result<(), EngineError>,
    ) -> Result<(), EngineError> {
        let c = self.clusters;
        let mut islands = c.islands.borrow_mut();
        let islands = &mut *islands;
        let kept =
            slot.and_then(|(boundary, side)| islands.slots.get(boundary - 1)?[side].checked_sub(1));
        if let Some(run) = kept {
            return consume(&islands.shape, run as usize);
        }
        let (text_start, text_end) = (c.starts[start], c.ends[end - 1]);
        let arena = if slot.is_some() {
            &mut islands.shape
        } else {
            if islands.once_edges == Some(edges)
                && islands
                    .once
                    .runs
                    .first()
                    .is_some_and(|run| run.text_start == text_start && run.text_end == text_end)
            {
                return consume(&islands.once, 0);
            }
            islands.once_edges = None;
            islands.once.clear();
            &mut islands.once
        };
        let run = arena.runs.len();
        let (source_run, binding, font) = (
            c.source_runs[start],
            c.binding_handles[start],
            c.font_handles[start],
        );
        self.shape_range((start, end), edges, &mut |shaped| {
            arena.append(
                source_run as usize,
                font,
                binding,
                text_start,
                text_end,
                shaped,
            )
        })?;
        if let Some((boundary, side)) = slot {
            islands.slots.resize(c.starts.len(), [0; 2]);
            islands.slots[boundary - 1][side] =
                u32::try_from(run + 1).map_err(|_| EngineError::ResultTooLarge)?;
        } else {
            islands.once_edges = Some(edges);
        }
        consume(arena, run)
    }

    /// The records shaping the islands a corrected line opens and closes (`NO_BOUNDARY` when that edge is
    /// uncorrected), alone as [`Self::delta`] priced them, so the line draws what it would shaped by itself.
    /// Islands that meet shape the whole line once. An ellipsis keeps only the clusters before its cut.
    pub(super) fn line_edge_records(
        &mut self,
        fragment: FlowFragment,
        flow_thread_id: u32,
        (out, previous): (&mut BoundaryShapeArena, &[EdgeId]),
        next_glyph_id: &mut u32,
    ) -> Result<(u32, u32), EngineError> {
        let c = self.clusters;
        let index =
            |cluster: u32| usize::try_from(cluster).map_err(|_| EngineError::InvalidRequest);
        let (line_start, line_end) = (
            index(fragment.line.cluster_start)?,
            index(fragment.line.cluster_end)?,
        );
        // The island a line edge at `boundary` reshapes, when that boundary is a corrected break.
        let island =
            |boundary: usize| is_corrected(&c.flags, boundary).then(|| self.island(boundary));
        let cut = out.record(fragment.boundary_index);
        let island_end = island(line_start).map(|(_, end)| end);
        let tail_island = island(line_end).filter(|_| !self.keeps_end(line_end) && cut.is_none());
        let tail_start = tail_island.map(|(start, _)| start.max(line_start));
        let whole = island_end
            .zip(tail_start)
            .is_some_and(|(lead, tail)| lead > tail);
        // Each edge: its clusters, how it shapes, and the boundary side whose island it is exactly, which that
        // boundary's pricing already shaped.
        let lead = match island_end {
            Some(island_end) => {
                let cut_end = cut.map_or(Ok(line_end), |cut| index(cut.cluster_start))?;
                let end = if whole {
                    line_end
                } else {
                    island_end.min(cut_end)
                };
                let edges = (true, whole || end < island_end);
                Some((
                    (line_start, end),
                    edges,
                    (!edges.1).then_some((line_start, 1)),
                ))
            }
            None => None,
        };
        let tail = tail_start.filter(|_| !whole).map(|start| {
            let exact = tail_island.is_some_and(|(first, _)| first == start);
            (
                (start, line_end),
                (false, true),
                exact.then_some((line_end, 0)),
            )
        });
        let mut record = |edge: Option<LineEdge>| {
            let Some(((start, end), edges, slot)) = edge.filter(|edge| edge.0.0 < edge.0.1) else {
                return Ok(NO_BOUNDARY);
            };
            let (source_run, binding, font) = (
                c.source_runs[start],
                c.binding_handles[start],
                c.font_handles[start],
            );
            let mut glyphs = (0, 0);
            self.with_island((start, end), edges, slot, &mut |shaped, run| {
                glyphs = out.shape.append_from(shaped, run)?;
                append_boundary_source_ids(out, (c, previous), next_glyph_id)
            })?;
            let (start, end) = self.shaped_whole((start, end), edges);
            // What hangs at the end of the line or before a tab keeps the paragraph's glyphs: in a
            // line of two directions it stands apart from the word before it.
            let at = |index: usize| (c.flags[index], c.advance_units[index]);
            let end = if end == line_end || c.is_tab(self.text, end) {
                crate::engine::line_composition::hanging_run(at, start, end)
                    .0
                    .max(start + 1)
            } else {
                end
            };
            let (text_start, text_end) = (c.starts[start], c.ends[end - 1]);
            let outside = |cluster: &&u32| !(text_start..text_end).contains(*cluster);
            let (mut glyph_start, mut glyph_count) = glyphs;
            let shaped = &out.shape.clusters[glyph_start as usize..];
            glyph_start += shaped.iter().take_while(outside).count() as u32;
            glyph_count -= shaped.iter().filter(outside).count() as u32;
            let record =
                u32::try_from(out.records.len()).map_err(|_| EngineError::ResultTooLarge)?;
            out.records.push(BoundaryShape {
                flow_thread_id,
                source_run,
                cluster_start: u32::try_from(start).map_err(|_| EngineError::ResultTooLarge)?,
                cluster_end: u32::try_from(end).map_err(|_| EngineError::ResultTooLarge)?,
                text_end,
                source_binding_handle: binding,
                source_font_handle: font,
                ellipsis_binding_handle: binding,
                ellipsis_font_handle: font,
                source_glyph_start: glyph_start,
                source_glyph_count: glyph_count,
                ellipsis_glyph_start: glyph_start + glyph_count,
                ellipsis_glyph_count: 0,
                line_start: true,
            });
            Ok::<_, EngineError>(record)
        };
        Ok((record(lead)?, record(tail)?))
    }

    /// How far reshaping clusters `[start, end)` moves their base sums, and whether it draws other glyphs.
    pub(super) fn delta(
        &mut self,
        (start, end): (usize, usize),
        edges: (bool, bool),
        slot: Option<(usize, usize)>,
    ) -> Result<PricedEdge, EngineError> {
        let trail = edges.1;
        let c = self.clusters;
        let (from, to) = self.shaped_whole((start, end), edges);
        let kept = from..to;
        let style = self.runs[c.source_runs[start] as usize].style;
        let scale = f64::from(style.font_size) / c.units_per_em[start];
        let mut advances = alloc::vec![0.0; end - start];
        let (mut last, mut ordinal) = (None, 0);
        let mut drawn: u32 = c.glyph_counts[kept.clone()].iter().sum();
        let mut same = true;
        self.with_island((start, end), edges, slot, &mut |shaped, run| {
            let run = shaped.runs[run];
            let glyphs = run.glyph_start as usize..(run.glyph_start + run.glyph_count) as usize;
            for ((cluster, advance), id) in shaped.clusters[glyphs.clone()]
                .iter()
                .zip(&shaped.x_advances[glyphs.clone()])
                .zip(&shaped.glyph_ids[glyphs])
            {
                let owner = c.index_at[*cluster as usize] as usize;
                if !kept.contains(&owner) {
                    continue;
                }
                // Spacing first, then glyphs in order, as the arena sums: unchanged shapes correct by zero. A
                // character whose glyph another one draws takes no spacing, as positioning lays the edge.
                if last != Some(owner) {
                    advances[owner - start] = style.spacing(c.flags[owner]);
                    (last, ordinal) = (Some(owner), 0);
                }
                // The paragraph keeps the glyphs of a cluster together, whatever the direction.
                same &= ordinal < c.glyph_counts[owner]
                    && c.glyph_ids[(c.glyph_starts[owner] + ordinal) as usize] == *id;
                ordinal += 1;
                drawn = drawn.wrapping_sub(1);
                advances[owner - start] += f64::from(advance.unsigned_abs()) * scale;
            }
            Ok(())
        })?;
        // Terminating spaces hang, laid at base width until shaping substitutes glyphs: skipped.
        let (mut advance, mut space, mut hung) = (0_i64, 0_i64, trail);
        for i in kept.rev() {
            let is_space = c.flags[i] & CLUSTER_SPACE != 0;
            hung &= c.flags[i] & CLUSTER_HANGS != 0;
            let change = crate::engine::layout_units::layout_units_from_scaled(advances[i - start])
                - c.advance_units[i];
            advance += change * i64::from(!hung);
            space += change * i64::from(!hung && is_space);
        }
        let unit = |value: i64| i32::try_from(value).map_err(|_| EngineError::ResultTooLarge);
        let correction = Correction {
            advance: unit(advance)?,
            space: unit(space)?,
        };
        Ok((correction, !same || drawn != 0))
    }
}

impl BreakCorrections for ShapedBreakCorrections<'_, '_> {
    fn left(&mut self, boundary: usize) -> Result<Correction, EngineError> {
        Ok(self.correction(boundary, 0)?.0)
    }

    fn right(&mut self, boundary: usize) -> Result<Correction, EngineError> {
        Ok(self.correction(boundary, 1)?.0)
    }

    fn whole_line(&mut self, start: usize, end: usize) -> Result<Option<Correction>, EngineError> {
        let c = self.clusters;
        let tail = if end < c.starts.len() && !self.keeps_end(end) {
            self.island(end)
        } else {
            (end, end)
        };
        // Only islands that meet.
        if self.island(start).1 <= tail.0 {
            return Ok(None);
        }
        Ok(Some(self.delta((start, end), (true, true), None)?.0))
    }

    /// Signs are joined when the text on each side draws other glyphs alone. Spaces join nothing, and an island cut
    /// out of a longer chain cannot tell: the cut alone changes its glyphs.
    fn joined(&mut self, boundary: usize) -> Result<bool, EngineError> {
        let (c, before) = (self.clusters, boundary - 1);
        if c.flags[before] & (CLUSTER_HANGS | CLUSTER_NO_LETTER_SPACING) != 0
            || matches!(
                self.text[c.starts[before] as usize],
                0x1680 | 0x2000..=0x200a | 0x205f
            )
        {
            return Ok(false);
        }
        let island = self.island(boundary);
        Ok(self.shaped_whole(island, (false, false)) == island
            && self.correction(boundary, 0)?.1
            && self.correction(boundary, 1)?.1)
    }
}
