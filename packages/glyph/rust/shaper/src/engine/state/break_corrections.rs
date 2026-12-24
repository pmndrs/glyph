//! Break corrections from shaping each line edge alone and comparing it with the paragraph.

use super::*;
use crate::engine::line_composition::is_corrected;

pub(in crate::engine) struct ShapedBreakCorrections<'a, 'b> {
    pub(super) shaper: &'a RefCell<&'b mut ShaperRegistry>,
    pub(super) text: &'a [u16],
    pub(super) runs: &'a [ShapingRun],
    pub(super) styles: &'a StyleArena,
    pub(super) clusters: &'a ClusterArena,
}
impl ShapedBreakCorrections<'_, '_> {
    /// The correction on `side` (0 = L, 1 = R) of `boundary`, zero unless it needs one, priced on first use.
    /// An island too long to reshape is never corrected, as on main.
    pub(super) fn correction(
        &mut self,
        boundary: usize,
        side: usize,
    ) -> Result<Correction, EngineError> {
        let c = self.clusters;
        if !is_corrected(&c.flags, self, boundary) || (side == 0 && self.keeps_end(boundary)) {
            return Ok(Correction::ZERO);
        }
        let slots = &c.break_corrections[boundary - 1];
        if let Some(correction) = slots[side].get() {
            return Ok(correction);
        }
        let Some((start, end)) = self.island(boundary) else {
            // Too long to reshape: uncorrected, and refused as a break.
            slots[2].set(Some(Correction::ZERO));
            return Ok(Correction::ZERO);
        };
        let range = if side == 0 {
            (start, boundary)
        } else {
            (boundary, end)
        };
        let (correction, drawn_alone) =
            self.delta(range, (side != 0, side == 0), Some((boundary, side)))?;
        slots[side].set(Some(correction));
        if side == 0 && !drawn_alone {
            slots[2].set(Some(Correction::ZERO));
        }
        Ok(correction)
    }

    /// As Chromium reshapes line ends, a space ending the line leaves its end as is.
    fn keeps_end(&self, line_end: usize) -> bool {
        self.clusters.flags[line_end - 1] & CLUSTER_HANGS != 0
    }

    /// The clusters around `boundary` that a line edge there reshapes, up to a tab: that has the
    /// direction of the paragraph, so the text on its two sides need not stand side by side.
    fn island(&self, boundary: usize) -> Option<(usize, usize)> {
        let (c, text) = (self.clusters, self.text);
        let (start, end) = c.reshapable_island(boundary)?;
        let before = (start + 1..boundary).rfind(|index| c.is_tab(text, index - 1));
        let after = (boundary..end).find(|index| c.is_tab(text, *index));
        Some((before.unwrap_or(start), after.unwrap_or(end)))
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
        let arena = if slot.is_some() {
            &mut islands.shape
        } else {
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
                c.starts[start],
                c.ends[end - 1],
                shaped,
            )
        })?;
        if let Some((boundary, side)) = slot {
            islands.slots.resize(c.starts.len(), [0; 2]);
            islands.slots[boundary - 1][side] =
                u32::try_from(run + 1).map_err(|_| EngineError::ResultTooLarge)?;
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
        let island = |boundary: usize| {
            let corrected = is_corrected(&c.flags, self, boundary);
            corrected.then(|| self.island(boundary)).flatten()
        };
        if line_start >= c.starts.len() {
            return Ok((NO_BOUNDARY, NO_BOUNDARY));
        }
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
            let text_end = c.ends[end - 1];
            let hangs = |cluster: &&u32| **cluster >= text_end;
            let (mut glyph_start, mut glyph_count) = glyphs;
            let shaped = &out.shape.clusters[glyph_start as usize..];
            glyph_start += shaped.iter().take_while(hangs).count() as u32;
            glyph_count -= shaped.iter().filter(hangs).count() as u32;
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

    /// How far reshaping clusters `[start, end)` moves their base sums, and whether the paragraph's glyphs
    /// there are the ones it draws.
    pub(super) fn delta(
        &mut self,
        (start, end): (usize, usize),
        edges: (bool, bool),
        slot: Option<(usize, usize)>,
    ) -> Result<(Correction, bool), EngineError> {
        let trail = edges.1;
        let c = self.clusters;
        let style = self.runs[c.source_runs[start] as usize].style;
        let scale = f64::from(style.font_size) / c.units_per_em[start];
        let mut advances = alloc::vec![0.0; end - start];
        let (mut same, mut last, mut ordinal) = (true, None, 0);
        self.with_island((start, end), edges, slot, &mut |shaped, run| {
            let run = shaped.runs[run];
            let glyphs = run.glyph_start as usize..(run.glyph_start + run.glyph_count) as usize;
            let drawn: u32 = c.glyph_counts[start..end].iter().sum();
            same = drawn == run.glyph_count;
            for ((cluster, advance), id) in shaped.clusters[glyphs.clone()]
                .iter()
                .zip(&shaped.x_advances[glyphs.clone()])
                .zip(&shaped.glyph_ids[glyphs])
            {
                let owner = c.index_at[*cluster as usize] as usize;
                // Spacing first, then glyphs in order, as the arena sums: unchanged shapes correct by zero. A
                // character whose glyph another one draws takes no spacing, as positioning lays the edge.
                if last != Some(owner) {
                    advances[owner - start] = style.spacing(c.flags[owner]);
                    (last, ordinal) = (Some(owner), 0);
                }
                // The paragraph keeps the glyphs of a cluster together, whatever the direction.
                same = same
                    && ordinal < c.glyph_counts[owner]
                    && c.glyph_ids[(c.glyph_starts[owner] + ordinal) as usize] == *id;
                ordinal += 1;
                advances[owner - start] += f64::from(advance.unsigned_abs()) * scale;
            }
            Ok(())
        })?;
        // Terminating spaces hang, laid at base width until shaping substitutes glyphs: skipped.
        let (mut advance, mut space, mut hung) = (0_i64, 0_i64, trail);
        for (i, shaped) in (start..end).zip(&advances).rev() {
            let is_space = c.flags[i] & CLUSTER_SPACE != 0;
            hung &= c.flags[i] & CLUSTER_HANGS != 0;
            let change =
                crate::engine::layout_units::layout_units_from_scaled(*shaped) - c.advance_units[i];
            advance += change * i64::from(!hung);
            space += change * i64::from(!hung && is_space);
        }
        let unit = |value: i64| i32::try_from(value).map_err(|_| EngineError::ResultTooLarge);
        let correction = Correction {
            advance: unit(advance)?,
            space: unit(space)?,
        };
        Ok((correction, same))
    }
}

impl BreakCorrections for ShapedBreakCorrections<'_, '_> {
    fn left(&mut self, boundary: usize) -> Result<Correction, EngineError> {
        self.correction(boundary, 0)
    }

    fn right(&mut self, boundary: usize) -> Result<Correction, EngineError> {
        self.correction(boundary, 1)
    }

    fn whole_line(&mut self, start: usize, end: usize) -> Result<Option<Correction>, EngineError> {
        let c = self.clusters;
        let tail = if end < c.starts.len() && !self.keeps_end(end) {
            self.island(end)
        } else {
            Some((end, end))
        };
        // Only islands that meet, and each short enough to reshape.
        match (self.island(start), tail) {
            (Some(head), Some(tail)) if head.1 > tail.0 => self
                .delta((start, end), (true, true), None)
                .map(|(whole, _)| Some(whole)),
            _ => Ok(None),
        }
    }

    /// Left to right only: joined letters keep their forms where a line parts them.
    fn parts_word(&self, boundary: usize) -> bool {
        let c = self.clusters;
        (1..c.starts.len()).contains(&boundary)
            && c.flags[boundary] & (CLUSTER_SAFE_BEFORE | CLUSTER_HANGS) == 0
            && c.flags[boundary - 1] & CLUSTER_HARD_BREAK == 0
            && c.same_owner(boundary - 1, boundary)
            && self.runs[c.source_runs[boundary] as usize].bidi_level & 1 == 0
    }

    /// A corrected break that the font shapes as one unit, or whose island is too long to tell: `left` found the
    /// paragraph's glyphs there differ from those the island draws as a line end. UAX #14 allows a break
    /// behind a space or an invisible character whatever the font does there, and no letters are parted.
    fn refused(&self, boundary: usize) -> bool {
        let (c, before) = (self.clusters, boundary - 1);
        c.break_corrections[before][2].get().is_some()
            && c.flags[before] & (CLUSTER_HANGS | CLUSTER_NO_LETTER_SPACING) == 0
            && !matches!(
                self.text[c.starts[before] as usize],
                0x1680 | 0x2000..=0x200a | 0x205f
            )
    }
}
