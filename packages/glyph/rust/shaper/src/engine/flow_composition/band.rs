//! Composing one band: fitting a line between the band's cuts, with fit reuse across attempts.

use super::*;

#[derive(Clone, Copy)]
pub(super) enum WordFit {
    BesideShape,
    BelowShape(f64),
    AllowSplit,
}

/// The places a search below a shape has tried for one word, and the widest slot it met.
#[derive(Default)]
pub(super) struct WordSearch {
    pub height: f64,
    pub widest: i64,
    pub places: Vec<f64>,
}

/// Whether a line that starts at `cluster` starts with the rest of a split word.
pub(super) fn inside_word(clusters: &ClusterArena, cluster: usize) -> bool {
    clusters.flags[..cluster]
        .last()
        .is_some_and(|flags| flags & (CLUSTER_ALLOWED_BREAK | CLUSTER_HARD_BREAK) == 0)
}

impl FitReuse<'_> {
    /// The line the old flow fitted from `cursor`, when a fit at `max_width_units` repeats it.
    pub(super) fn repeated(
        &mut self,
        cursor: LineCursor,
        max_width_units: Option<i64>,
        wrap: u8,
        word_space_shrink: f64,
    ) -> Option<(ComposedLine, FitWitness)> {
        let start = cursor.cluster();
        while self
            .witnesses
            .get(self.next)
            .is_some_and(|(line, _)| (line.cluster_start as usize) < start)
        {
            self.next += 1;
        }
        // The match stays current: a band that retries asks for it again.
        self.witnesses
            .get(self.next)
            .copied()
            .filter(|(line, witness)| {
                line.cluster_start as usize == start
                    && witness.repeats(cursor, max_width_units, wrap, word_space_shrink)
            })
    }
}

impl FlowLayoutArena {
    /// Composes a line at `block_start` and returns the offset the next one starts at. When the line
    /// does not fit it adds none, and reports the next offset and whether a word was deferred. It has
    /// none for a word that needs more than `in_vain` met from there on. `widest` grows to the widest slot.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn compose_band(
        &mut self,
        geometry: &FlowGeometryArena,
        region_index: usize,
        flow_thread_id: u32,
        region_id: u32,
        transform_index: u32,
        clusters: &ClusterArena,
        bidi: &BidiAnalysis,
        styles: &[StyleSegment],
        slot_arena: &mut InlineSlotArena,
        cursor: &mut LineCursor,
        block_start: f64,
        region_block_end: f64,
        initial_extents: LineExtents,
        extra_cut: Option<InlineCut>,
        read_end: &mut u32,
        in_vain: &WordSearch,
        widest: &mut i64,
        wrap: u8,
        word_fit: WordFit,
        align: u8,
        flexible_width: bool,
        first_line_indent: f64,
        word_space_shrink: f64,
        max_slots: usize,
        metrics_for: impl Fn(u32) -> Option<FontMetrics> + Copy,
        first_font_for_stack: impl Fn(u32) -> Option<u32> + Copy,
        corrections: &mut impl BreakCorrections,
        mut reuse: Option<&mut FitReuse<'_>>,
    ) -> Result<(f64, bool), EngineError> {
        let saved_cursor = *cursor;
        let fragment_start = self.fragments.len();
        let witness_start = self.fit_witnesses.len();
        let mut extents = initial_extents;
        let mut next_block = f64::INFINITY;
        let mut deferred = None;
        for attempt in 0..2 {
            deferred = None;
            let height = extents.height();
            if block_start + height > region_block_end {
                break;
            }
            let band = slot_arena.resolve_band_with_cut(
                geometry,
                region_index,
                block_start,
                block_start + height,
                max_slots,
                extra_cut,
            )?;
            next_block = band.next_block;
            let available = band.slots;
            let region = geometry
                .regions
                .get(region_index)
                .ok_or(EngineError::InvalidRequest)?
                .record;
            let region_inline_end = f64::from(region.inline_end);
            if available.is_empty() {
                if matches!(word_fit, WordFit::BelowShape(_)) {
                    next_block = band.exclusion_clearance;
                }
                break;
            }
            // Seed from the estimate so valid negative half-leading is not clamped against zero.
            let mut measured = LineExtents {
                typography: LineTypography::default(),
                ..initial_extents
            };
            let mut composed = false;
            // A drop cap reserves a number of body lines. Advancing without composing one
            // cannot clear that reservation the way it can clear an authored shape.
            let prefer_whole = wrap == WRAP_WORD
                && extra_cut.is_none()
                && match word_fit {
                    WordFit::BesideShape => band.exclusion_clearance.is_finite(),
                    WordFit::BelowShape(_) => true,
                    WordFit::AllowSplit => false,
                };
            // A line fills its slots in reading order: from the left in a left-to-right
            // paragraph, from the right in a right-to-left one. The paragraph is the one
            // the line begins in; the direction of the text inside it does not matter.
            let from_right = paragraph_level_at(bidi, line_text_start(clusters, *cursor)) & 1 != 0;
            // An indent takes its width from the start side of the line, whichever slots that is.
            let first_indent = if cursor.cluster() == 0 {
                first_line_indent
            } else {
                0.0
            };
            for ordinal in 0..available.len() {
                let slot = available[if from_right {
                    available.len() - 1 - ordinal
                } else {
                    ordinal
                }];
                *widest = (*widest).max(layout_units_from_scaled(slot.end - slot.start));
                let before = if from_right {
                    available[available.len() - 1].end - slot.end
                } else {
                    slot.start - available[0].start
                };
                let indent = (first_indent - before).max(0.0);
                if indent >= slot.end - slot.start && ordinal + 1 < available.len() {
                    continue;
                }
                // Slice 2b of the integer-layout-units plan: the available width
                // quantizes to F16.16 once at this boundary and the integer fit is
                // authoritative; the f64 twin remains only as the parity reference.
                let width = layout_units_from_scaled((slot.end - slot.start - indent).max(0.0));
                let measure = Some(width);
                let before_fit = *cursor;
                let fitted = match reuse
                    .as_deref_mut()
                    .and_then(|reuse| reuse.repeated(*cursor, measure, wrap, word_space_shrink))
                {
                    Some(repeated) => {
                        repeat_line(clusters, cursor, &repeated.0, &mut *corrections)?;
                        Some(repeated)
                    }
                    None => layout_next_line_witnessed(
                        &ClusterLineFacts::from(clusters),
                        cursor,
                        measure,
                        wrap,
                        word_space_shrink,
                        &mut *corrections,
                    )?,
                };
                let Some((line, witness)) = fitted else {
                    break;
                };
                *read_end = (*read_end).max(witness.read_end);
                // The rest of a split word goes on where it stands.
                let split = inside_word(clusters, before_fit.cluster());
                let needs_more = |room| witness.first_word_needs_more_room(&line, clusters, room);
                if prefer_whole && !split && needs_more(width) {
                    let below = band.exclusion_clearance;
                    let nowhere = matches!(word_fit, WordFit::BesideShape)
                        && initial_extents.height() == in_vain.height
                        && in_vain.places.contains(&below)
                        && needs_more(in_vain.widest);
                    deferred = Some(if nowhere { f64::INFINITY } else { below });
                    *cursor = before_fit;
                    continue;
                }
                reserve_amortized(&mut self.fit_witnesses)?;
                self.fit_witnesses.push((line, witness));
                include_range_extents(
                    &mut measured,
                    clusters,
                    styles,
                    line,
                    metrics_for,
                    first_font_for_stack,
                )?;
                self.fragments
                    .push(FlowFragment {
                        line,
                        slot_start: slot.start,
                        slot_end: slot.end,
                        indent,
                        flexible_end: flexible_width && slot.end == region_inline_end,
                        boundary_index: NO_BOUNDARY,
                        lead_index: NO_BOUNDARY,
                        tail_index: NO_BOUNDARY,
                    })
                    .map_err(|()| EngineError::ResultTooLarge)?;
                composed = true;
                if line.hard_break || cursor.is_complete(clusters.starts.len()) {
                    break;
                }
            }
            if !composed {
                next_block = deferred.unwrap_or(next_block);
                break;
            }
            if attempt == 0 && measured.height() > height {
                self.fragments
                    .truncate(fragment_start)
                    .map_err(|()| EngineError::ResultTooLarge)?;
                self.fit_witnesses.truncate(witness_start);
                *cursor = saved_cursor;
                extents = measured;
                continue;
            }
            // A line containing only a hard break still inherits its authored font's strut.
            if !measured.typography.present {
                measured.typography = initial_extents.typography;
            }
            let fragment_count = self.fragments.len() - fragment_start;
            self.lines
                .push(FlowLine {
                    flow_thread_id,
                    region_id,
                    transform_index,
                    // No overflow mode draws outside its box, so no line marks a clip
                    // boundary; the field survives because primitives still publish it.
                    clip_id: 0,
                    fragment_count: u16::try_from(fragment_count)
                        .map_err(|_| EngineError::ResultTooLarge)?,
                    align,
                    block_start,
                    baseline: extents.above,
                    height: extents.height(),
                    typography: measured.typography,
                    read_end: core::mem::take(read_end),
                    to_foot: matches!(word_fit, WordFit::AllowSplit),
                })
                .map_err(|()| EngineError::ResultTooLarge)?;
            #[cfg(test)]
            crate::engine::work_attribution::record(|work| work.recomposed_flow_lines += 1);
            return Ok((block_start + extents.height(), false));
        }
        self.fragments
            .truncate(fragment_start)
            .map_err(|()| EngineError::ResultTooLarge)?;
        self.fit_witnesses.truncate(witness_start);
        *cursor = saved_cursor;
        Ok((next_block, deferred.is_some()))
    }
}
