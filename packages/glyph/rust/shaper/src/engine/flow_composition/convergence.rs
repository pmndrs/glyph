//! Rebuilding only the lines a change of the text or of an exclusion reaches, until the new flow
//! rejoins the previous one.

use super::*;

impl FlowLayoutArena {
    fn supports_local_convergence(
        previous: &Self,
        max_lines: usize,
        max_slots_per_band: usize,
    ) -> bool {
        previous.ellipsis_threads.is_empty()
            && !previous.lines.is_empty()
            && previous.lines.len() <= max_lines
            && previous
                .lines
                .iter()
                .all(|line| usize::from(line.fragment_count) <= max_slots_per_band)
    }

    /// The text of the lines a change of the exclusions in `band` can move: from the first line
    /// that reaches into the band, or was placed by every shape down to the foot, to the first one
    /// below it, which may move up. `None` when no line reaches into it.
    pub(crate) fn text_in_band(&self, band: ExclusionDirtyBand) -> Option<Range<u32>> {
        let first = self.lines.iter().position(|line| {
            line.region_id == band.region_id
                && (line.to_foot || line.block_start + line.height > band.block_start)
        })?;
        let below = self.lines.iter().skip(first).position(|line| {
            line.region_id != band.region_id || line.block_start >= band.block_end
        });
        let last = below.map_or(self.lines.len() - 1, |below| first + below);
        let start = self.line_fragments(first).ok()?.first()?.line.text_start;
        let end = self.line_fragments(last).ok()?.last()?.line.text_end;
        Some(start..end)
    }

    /// Composes `previous` again where `dirty_ranges`, in ascending order, change it: from the first
    /// line whose fit read a range until a line past it ends where its predecessor did, in the same
    /// state. Every other line is kept. A localized exclusion move can also keep its prefix
    /// while rebuilding the entire suffix. Returns `false` when neither reuse is possible.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn rebuild_until_state_converges(
        &mut self,
        previous: &Self,
        geometry: &FlowGeometryArena,
        previous_clusters: &ClusterArena,
        clusters: &ClusterArena,
        runs: &[ShapingRun],
        styles: &[StyleSegment],
        slots: &mut InlineSlotArena,
        dirty_ranges: &[Range<u32>],
        exclusion_move: bool,
        (bidi, previous_bidi): (&BidiAnalysis, &BidiAnalysis),
        max_lines: usize,
        max_slots_per_band: usize,
        metrics_for: impl Fn(u32) -> Option<FontMetrics> + Copy,
        first_font_for_stack: impl Fn(u32) -> Option<u32> + Copy,
        corrections: &mut impl BreakCorrections,
    ) -> Result<bool, EngineError> {
        self.clear();
        if !reading_order_retained(geometry, previous_bidi, bidi)
            || !Self::supports_local_convergence(previous, max_lines, max_slots_per_band)
            || previous_clusters.starts.len() != clusters.starts.len()
        {
            return Ok(false);
        }
        // Whether a line that read up to `read_end` read the start of `dirty`.
        let read = |read_end: u32, dirty: &Range<u32>| {
            let edited = previous_clusters.index_at.get(dirty.start as usize);
            edited.is_some_and(|edited| *edited < read_end)
        };
        let mut dirty_ranges = dirty_ranges.iter().peekable();
        let Some(first) = dirty_ranges.peek().and_then(|dirty| {
            previous
                .lines
                .iter()
                .find(|line| read(line.read_end, dirty))
        }) else {
            return Ok(false);
        };
        let flow_thread_id = first.flow_thread_id;
        let constraint = *geometry
            .constraints
            .iter()
            .find(|constraint| constraint.flow_thread_id == flow_thread_id)
            .ok_or(EngineError::InvalidRequest)?;
        let thread_line_start = previous
            .lines
            .iter()
            .position(|line| line.flow_thread_id == flow_thread_id)
            .ok_or(EngineError::InvalidRequest)?;
        let thread_start = thread_start(geometry, &constraint)?;
        let previous_cap = previous
            .drop_caps
            .iter()
            .find(|cap| cap.line.flow_thread_id == flow_thread_id);
        let mut drop_cap = prepare_drop_cap(
            constraint,
            geometry.regions[thread_start.0].record,
            clusters,
            runs,
            first_paragraph_level(bidi),
            thread_start.1,
            styles,
            metrics_for,
            first_font_for_stack,
        )?;
        let mut retained = 0;
        while let Some(dirty) = dirty_ranges.next() {
            let Some((line_index, _)) = previous
                .lines
                .iter()
                .enumerate()
                .skip(retained)
                .find(|(_, line)| read(line.read_end, dirty))
                .filter(|(_, line)| line.flow_thread_id == flow_thread_id)
            else {
                return Ok(false);
            };
            self.append_retained_range(previous, retained..line_index)?;
            // As a full layout does, the line starts below the one kept above it.
            let above = self.lines.iter().next_back().copied();
            let (start, cluster) =
                if let Some(above) = above.filter(|_| line_index != thread_line_start) {
                    if let Some(cap) = drop_cap.as_mut() {
                        let body = self.lines[thread_line_start];
                        cap.align_to_body_baseline(body.block_start + body.baseline);
                    }
                    let region = geometry
                        .regions
                        .iter()
                        .position(|region| region.record.id == above.region_id)
                        .ok_or(EngineError::InvalidRequest)?;
                    let fragments = previous.line_fragments(line_index)?;
                    let first = fragments.first().ok_or(EngineError::InvalidRequest)?;
                    (
                        (region, above.block_start + above.height),
                        first.line.cluster_start as usize,
                    )
                } else {
                    let cluster = match drop_cap.as_ref() {
                        Some(cap) => cap.body_resume_cluster as usize,
                        None => cluster_for_offset(clusters, constraint.resume_cluster)?,
                    };
                    (thread_start, cluster)
                };
            let mut cursor = LineCursor::at_cluster(cluster);
            cursor.start_correction = corrections.right(cluster)?;
            let mut dirty_end = dirty.end;
            let mut converged = None;
            // With only one thread, finishing its shifted suffix cannot change the line budget
            // of any other thread. An exclusion move still leaves the lines above it valid.
            let keep_prefix =
                exclusion_move && geometry.constraints.len() == 1 && line_index > thread_line_start;
            let mut seeking_rejoin = true;
            self.compose_regions(
                geometry,
                start,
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
                None,
                Some(&mut |flow, cursor, cap| {
                    if !seeking_rejoin
                        || keep_prefix
                            && cursor
                                .cluster()
                                .checked_sub(1)
                                .and_then(|last| clusters.ends.get(last))
                                .is_some_and(|end| *end < dirty_end)
                    {
                        return Ok(false);
                    }
                    let Some(rejoin) = flow.rejoin(
                        previous,
                        geometry,
                        cursor,
                        (previous_clusters, clusters),
                        (previous_cap, cap),
                        thread_line_start,
                    )?
                    else {
                        seeking_rejoin = false;
                        return Ok(!keep_prefix);
                    };
                    while let Some(next) = dirty_ranges.next_if(|next| read(rejoin.read_end, next))
                    {
                        dirty_end = next.end;
                    }
                    #[cfg(test)]
                    crate::engine::work_attribution::record(|work| {
                        work.flow_convergence_checks += 1;
                        work.flow_dirty_end_blocks += usize::from(rejoin.text_end < dirty_end);
                        work.flow_metric_mismatches += usize::from(!rejoin.in_place);
                    });
                    if rejoin.complete && rejoin.text_end >= dirty_end {
                        converged = Some(rejoin.line_index);
                    }
                    // Below the change, a line that moved usually shifts the rest. Stop
                    // comparing with the old suffix once it is cheaper to compose it.
                    if !rejoin.in_place && rejoin.text_end >= dirty_end {
                        seeking_rejoin = false;
                        return Ok(!keep_prefix);
                    }
                    Ok(converged.is_some())
                }),
            )?;
            let Some(converged) = converged else {
                if !keep_prefix {
                    return Ok(false);
                }
                self.mark_recomposed_lines(line_index..self.lines.len())?;
                retained = previous.lines.len();
                break;
            };
            retained = converged + 1;
            self.mark_recomposed_lines(line_index..retained)?;
        }
        self.finish_retained_thread(previous, geometry, &constraint, drop_cap, retained)?;
        Ok(true)
    }

    /// Compares the last line composed with the line of its index in `previous`; `None` when the
    /// thread had no such line.
    fn rejoin(
        &self,
        previous: &Self,
        geometry: &FlowGeometryArena,
        cursor: &LineCursor,
        (previous_clusters, clusters): (&ClusterArena, &ClusterArena),
        (previous_cap, cap): (Option<&FlowDropCap>, Option<&FlowDropCap>),
        thread_line_start: usize,
    ) -> Result<Option<Rejoin>, EngineError> {
        let line_index = self.lines.len() - 1;
        let new_line = *self
            .lines
            .iter()
            .next_back()
            .ok_or(EngineError::InvalidRequest)?;
        let old_lines = previous
            .lines
            .range(line_index..previous.lines.len().min(line_index + 2));
        let mut old_lines = old_lines
            .iter()
            .flat_map(|lines| lines.iter())
            .filter(|line| line.flow_thread_id == new_line.flow_thread_id);
        let Some(old_line) = old_lines.next() else {
            return Ok(None);
        };
        let in_place = new_line.region_id == old_line.region_id
            && new_line.block_start == old_line.block_start
            && new_line.height == old_line.height
            && new_line.baseline == old_line.baseline;
        let old_fragments =
            previous.line_fragments_with_count(line_index, old_line.fragment_count)?;
        let old_last = old_fragments.last().ok_or(EngineError::InvalidRequest)?;
        let old_end =
            usize::try_from(old_last.line.cluster_end).map_err(|_| EngineError::InvalidRequest)?;
        let unmoved = cursor.start_correction
            == previous_clusters
                .break_correction(old_end, 1)
                .unwrap_or_default()
                .0
            && inside_word(previous_clusters, old_end) == inside_word(clusters, cursor.cluster());
        // The cursor also carries the empty line a final hard break still owes. The old
        // flow continues in this thread exactly when its cursor was not complete here,
        // so the new one must agree before the old tail can stand for its own.
        let old_next = old_lines.next();
        // A drop cap that moved or changed cuts the lines beside it elsewhere.
        let mut cap_cuts_next = false;
        if previous_cap != cap
            && let Some(next) = old_next
        {
            for cap in [previous_cap, cap].into_iter().flatten() {
                cap_cuts_next |= cap
                    .cut_for_band(
                        geometry,
                        line_index + 1 - thread_line_start,
                        next.block_start.min(new_line.block_start + new_line.height),
                        next.block_start + next.height,
                    )?
                    .is_some();
            }
        }
        #[cfg(test)]
        crate::engine::work_attribution::record(|work| {
            work.flow_cursor_mismatches += usize::from(cursor.cluster() != old_end);
            work.flow_correction_mismatches += usize::from(!unmoved);
            work.flow_drop_cap_blocks += usize::from(cap_cuts_next);
        });
        Ok(Some(Rejoin {
            line_index,
            text_end: old_last.line.text_end,
            read_end: old_line.read_end,
            in_place,
            complete: in_place
                && unmoved
                && !cap_cuts_next
                && cursor.cluster() == old_end
                && cursor.is_complete(clusters.starts.len()) != old_next.is_some(),
        }))
    }

    /// Retains any remaining old lines, reconciles the thread's drop caps and
    /// marks the whole thread recomposed when its flexible inline end moved.
    fn finish_retained_thread(
        &mut self,
        previous: &Self,
        geometry: &FlowGeometryArena,
        constraint: &FlowConstraint,
        drop_cap: Option<FlowDropCap>,
        retained_line_cursor: usize,
    ) -> Result<(), EngineError> {
        let flow_thread_id = constraint.flow_thread_id;
        self.append_retained_range(previous, retained_line_cursor..previous.lines.len())?;
        self.append_reconciled_drop_caps(previous, geometry, flow_thread_id, drop_cap)?;
        let previous_flexible_end = previous.flexible_inline_end(flow_thread_id);
        let next_flexible_end = self.resolve_flexible_inline_end(constraint)?;
        if previous_flexible_end.map(f64::to_bits) != next_flexible_end.map(f64::to_bits) {
            self.recomposed_lines.clear();
            self.recomposed_lines_retained = false;
            if let Some((start, end)) = self.flow_thread_line_range(flow_thread_id) {
                self.mark_recomposed_lines(start..end)?;
            }
        }
        Ok(())
    }
}

/// Whether every line `previous_bidi` ordered still fills its slots in the order `bidi` asks
/// for, so a retained line needs no recomposition on that account. A band has more than one
/// slot only around an exclusion or a drop cap; there, lines are retained only while every
/// paragraph, before and after, reads the same way.
pub(super) fn reading_order_retained(
    geometry: &FlowGeometryArena,
    previous_bidi: &BidiAnalysis,
    bidi: &BidiAnalysis,
) -> bool {
    let from_right = |bidi: &BidiAnalysis| {
        let mut levels = bidi.paragraph_levels.iter().map(|level| level & 1 != 0);
        let first = levels.next().unwrap_or(false);
        levels.all(|level| level == first).then_some(first)
    };
    let one_slot_bands = geometry.exclusions.is_empty()
        && geometry
            .constraints
            .iter()
            .all(|constraint| constraint.drop_cap_lines == 0);
    one_slot_bands || from_right(bidi).is_some_and(|side| from_right(previous_bidi) == Some(side))
}

/// How a line composed again compares with the previous line of its index.
struct Rejoin {
    line_index: usize,
    /// Where the previous line's text ended.
    text_end: u32,
    /// How far the previous line read.
    read_end: u32,
    /// The line stands where the previous one did, and is as high.
    in_place: bool,
    /// It also ends in the same state, so the lines below are the previous ones.
    complete: bool,
}
