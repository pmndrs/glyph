//! Building a paragraph's flow layout from nothing, thread by thread.

use super::*;

impl FlowLayoutArena {
    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn build(
        &mut self,
        geometry: &FlowGeometryArena,
        clusters: &ClusterArena,
        styles: &[StyleSegment],
        slots: &mut InlineSlotArena,
        max_lines: usize,
        max_slots_per_band: usize,
        metrics_for: impl Fn(u32) -> Option<FontMetrics> + Copy,
        first_font_for_stack: impl Fn(u32) -> Option<u32> + Copy,
    ) -> Result<(), EngineError> {
        self.build_with_drop_cap_context(
            None,
            geometry,
            clusters,
            &[],
            styles,
            slots,
            &BidiAnalysis::default(),
            max_lines,
            max_slots_per_band,
            metrics_for,
            first_font_for_stack,
            &mut crate::engine::line_composition::NoCorrections,
        )
    }

    #[allow(clippy::too_many_arguments)]
    /// Composes every line. `same_clusters` is a flow composed over these same clusters,
    /// runs and corrections, whatever its geometry: its fits stand for this build's wherever
    /// the measure stays inside what they tested.
    pub(crate) fn build_with_drop_cap_context(
        &mut self,
        same_clusters: Option<&Self>,
        geometry: &FlowGeometryArena,
        clusters: &ClusterArena,
        runs: &[ShapingRun],
        styles: &[StyleSegment],
        slots: &mut InlineSlotArena,
        bidi: &BidiAnalysis,
        max_lines: usize,
        max_slots_per_band: usize,
        metrics_for: impl Fn(u32) -> Option<FontMetrics> + Copy,
        first_font_for_stack: impl Fn(u32) -> Option<u32> + Copy,
        corrections: &mut impl BreakCorrections,
    ) -> Result<(), EngineError> {
        let paragraph_level = first_paragraph_level(bidi);
        self.clear();
        // A text with no cluster and no style has no face to take a line box from.
        if geometry.constraints.is_empty() || (clusters.starts.is_empty() && styles.is_empty()) {
            return Ok(());
        }
        // Limits reject excess work; they are not allocation requests. A line consumes at
        // least one cluster, and ordinary lines need one fragment. Exceptional flows grow.
        let likely_lines = clusters.starts.len().min(max_lines);
        self.reserve(likely_lines, likely_lines)?;
        let mut reuse = same_clusters.map(|flow| FitReuse {
            witnesses: &flow.fit_witnesses,
            next: 0,
        });
        for constraint in geometry.constraints.iter().copied() {
            let (first_region, first_block) = thread_start(geometry, &constraint)?;
            let mut drop_cap = prepare_drop_cap(
                constraint,
                geometry.regions[first_region].record,
                clusters,
                runs,
                paragraph_level,
                first_block,
                styles,
                metrics_for,
                first_font_for_stack,
            )?;
            // A text with no cluster is still a paragraph: one line, empty, with its strut.
            let mut cursor = if clusters.starts.is_empty() {
                if constraint.resume_cluster != 0 {
                    return Err(EngineError::InvalidRequest);
                }
                LineCursor::empty_paragraph()
            } else {
                let resume = if let Some(cap) = drop_cap.as_ref() {
                    usize::try_from(cap.body_resume_cluster)
                        .map_err(|_| EngineError::InvalidRequest)?
                } else {
                    cluster_for_offset(clusters, constraint.resume_cluster)?
                };
                let mut cursor = LineCursor::at_cluster(resume);
                cursor.start_correction = corrections.right(resume)?;
                cursor
            };
            let thread_line_start = self.lines.len();
            self.compose_regions(
                geometry,
                (first_region, first_block),
                &constraint,
                clusters,
                bidi,
                styles,
                slots,
                &mut cursor,
                &mut drop_cap,
                thread_line_start,
                max_lines,
                max_slots_per_band,
                metrics_for,
                first_font_for_stack,
                corrections,
                reuse.as_mut(),
                None,
            )?;
            if constraint.overflow == OVERFLOW_ELLIPSIS {
                let final_fragment_overflows = self.lines.iter().next_back().is_some_and(|line| {
                    line.flow_thread_id == constraint.flow_thread_id
                        && self
                            .line_fragment_start(self.lines.len().saturating_sub(1))
                            .and_then(|start| start.checked_add(usize::from(line.fragment_count)))
                            .and_then(|end| end.checked_sub(1))
                            .and_then(|index| self.fragments.get(index))
                            .is_some_and(|fragment| fragment.line.advance > fragment.room())
                });
                if (!cursor.is_complete(clusters.starts.len()) || final_fragment_overflows)
                    && self.lines.len() > thread_line_start
                {
                    self.ellipsis_threads.push(constraint.flow_thread_id);
                }
            }
            self.resolve_flexible_inline_end(&constraint)?;
            if self.lines.len() > thread_line_start
                && let Some(cap) = drop_cap
            {
                self.drop_caps.push(cap);
            }
        }
        Ok(())
    }
}

/// Asked after each line a thread composes, with the cursor after it and the thread's drop cap:
/// whether to compose no further.
pub(super) type LineStop<'a> = &'a mut dyn FnMut(
    &FlowLayoutArena,
    &LineCursor,
    Option<&FlowDropCap>,
) -> Result<bool, EngineError>;

impl FlowLayoutArena {
    /// Composes the lines of `constraint`'s thread down its regions from `block` in region
    /// `first_region`, until the text, the regions or the line limits end, or `stop` says so.
    /// Out of line: the full build and the rebuild after a change place lines with the same
    /// loop, and only the rebuild passes a `stop`.
    #[allow(clippy::too_many_arguments)]
    #[inline(never)]
    pub(super) fn compose_regions(
        &mut self,
        geometry: &FlowGeometryArena,
        (first_region, mut block): (usize, f64),
        constraint: &FlowConstraint,
        clusters: &ClusterArena,
        bidi: &BidiAnalysis,
        styles: &[StyleSegment],
        slots: &mut InlineSlotArena,
        cursor: &mut LineCursor,
        drop_cap: &mut Option<FlowDropCap>,
        thread_line_start: usize,
        max_lines: usize,
        max_slots_per_band: usize,
        metrics_for: impl Fn(u32) -> Option<FontMetrics> + Copy,
        first_font_for_stack: impl Fn(u32) -> Option<u32> + Copy,
        corrections: &mut impl BreakCorrections,
        mut reuse: Option<&mut FitReuse<'_>>,
        mut stop: Option<LineStop<'_>>,
    ) -> Result<(), EngineError> {
        let mut line_end = max_lines;
        if constraint.max_lines != 0 {
            let limit =
                usize::try_from(constraint.max_lines).map_err(|_| EngineError::ResultTooLarge)?;
            line_end = line_end.min(thread_line_start.saturating_add(limit));
        }
        let region_end = usize::try_from(constraint.region_start)
            .ok()
            .and_then(|start| start.checked_add(usize::from(constraint.region_count)))
            .ok_or(EngineError::InvalidRequest)?;
        // Kept from a place that refused a line for the line placed below it: both read it.
        let mut read_end = 0;
        for region_index in first_region..region_end {
            if cursor.is_complete(clusters.starts.len()) || self.lines.len() >= line_end {
                break;
            }
            let region = geometry
                .regions
                .get(region_index)
                .ok_or(EngineError::InvalidRequest)?
                .record;
            if region.writing_mode != WRITING_HORIZONTAL_TB {
                return Err(EngineError::InvalidRequest);
            }
            if region_index != first_region {
                block = f64::from(region.block_start);
            }
            // A band starts only inside the region; `fit_end` is how far its line box may reach.
            let slack = offset_slack(region.block_start.into(), region.block_end.into());
            let foot = f64::from(region.block_end) - slack;
            let fit_end = composition_block_end(constraint, region_index, region.block_end) + slack;
            let mut word_fit = WordFit::BesideShape;
            // A later search for a line as high that comes to a place of the last one in vain goes on
            // as that one did, so a word that needs more than the widest slot there fits nowhere.
            let mut search = WordSearch::default();
            let mut in_vain = WordSearch::default();
            while !cursor.is_complete(clusters.starts.len())
                && self.lines.len() < line_end
                && block < foot
            {
                let estimate = estimated_line_extents(
                    clusters,
                    styles,
                    cursor.cluster(),
                    metrics_for,
                    first_font_for_stack,
                )?;
                let line_index = self.lines.len();
                let searching = matches!(word_fit, WordFit::BelowShape(_));
                if searching {
                    reserve_amortized(&mut search.places)?;
                    search.places.push(block);
                }
                let (next_block, deferred) = self.compose_band(
                    geometry,
                    region_index,
                    constraint.flow_thread_id,
                    region.id,
                    region.transform_index,
                    clusters,
                    bidi,
                    styles,
                    slots,
                    cursor,
                    block,
                    // Below a shape a word has to fit in the region, whatever may spill over its foot.
                    if searching {
                        fit_end.min(foot + 2.0 * slack)
                    } else {
                        fit_end
                    },
                    estimate,
                    match drop_cap.as_ref() {
                        Some(cap) => cap.cut_for_band(
                            geometry,
                            self.lines.len().saturating_sub(thread_line_start),
                            block,
                            block + estimate.height(),
                        )?,
                        None => None,
                    },
                    &mut read_end,
                    &in_vain,
                    &mut search.widest,
                    constraint.wrap,
                    word_fit,
                    constraint.align,
                    constraint.width_mode != AXIS_EXACT,
                    f64::from(constraint.first_line_indent),
                    constraint_word_space_shrink(constraint),
                    max_slots_per_band,
                    metrics_for,
                    first_font_for_stack,
                    corrections,
                    reuse.as_deref_mut(),
                )?;
                if self.lines.len() == line_index {
                    if deferred && matches!(word_fit, WordFit::BesideShape) {
                        word_fit = WordFit::BelowShape(block);
                    }
                    // Search only down this region. If it holds no full word, retry the first
                    // refused band once with the ordinary word-wrap fallback.
                    block = if next_block > block { next_block } else { foot };
                    if block >= foot
                        && let WordFit::BelowShape(first) = word_fit
                    {
                        if searching && drop_cap.is_none() {
                            search.height = estimate.height();
                            in_vain = core::mem::take(&mut search);
                        }
                        block = first;
                        word_fit = WordFit::AllowSplit;
                    }
                    continue;
                }
                block = next_block;
                word_fit = WordFit::BesideShape;
                search = WordSearch::default();
                if self.lines.len() == thread_line_start + 1
                    && let (Some(cap), Some(line)) =
                        (drop_cap.as_mut(), self.lines.iter().next_back())
                {
                    cap.align_to_body_baseline(line.block_start + line.baseline);
                }
                if let Some(stop) = stop.as_mut()
                    && stop(self, cursor, drop_cap.as_ref())?
                {
                    return Ok(());
                }
            }
        }
        Ok(())
    }
}
