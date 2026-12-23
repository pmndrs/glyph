//! Rebuilding the lines of one region after its exclusions changed, until the flow converges.

use super::*;

impl FlowLayoutArena {
    pub(super) fn append_converged_suffix(
        &mut self,
        previous: &Self,
        geometry: &FlowGeometryArena,
        flow_thread_id: u32,
        replacement_cap: Option<FlowDropCap>,
        converged_line: usize,
    ) -> Result<(), EngineError> {
        self.append_retained_range(previous, converged_line + 1..previous.lines.len())?;
        self.append_reconciled_drop_caps(previous, geometry, flow_thread_id, replacement_cap)
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn rebuild_after_exclusion_change_until_state_converges(
        &mut self,
        previous: &Self,
        geometry: &FlowGeometryArena,
        clusters: &ClusterArena,
        runs: &[ShapingRun],
        styles: &[StyleSegment],
        slots: &mut InlineSlotArena,
        dirty: ExclusionDirtyBand,
        (bidi, previous_bidi): (&BidiAnalysis, &BidiAnalysis),
        max_lines: usize,
        max_slots_per_band: usize,
        metrics_for: impl Fn(u32) -> Option<FontMetrics> + Copy,
        first_font_for_stack: impl Fn(u32) -> Option<u32> + Copy,
        corrections: &mut impl BreakCorrections,
    ) -> Result<bool, EngineError> {
        let paragraph_level = first_paragraph_level(bidi);
        self.clear();
        if !reading_order_retained(geometry, previous_bidi, bidi) {
            return Ok(false);
        }
        if !Self::supports_local_convergence(previous, max_lines, max_slots_per_band) {
            return Ok(false);
        }
        let Some(region_index) = geometry
            .regions
            .iter()
            .position(|region| region.record.id == dirty.region_id)
        else {
            return Ok(false);
        };
        let region = geometry
            .regions
            .get(region_index)
            .ok_or(EngineError::InvalidRequest)?;
        let Some(constraint) = geometry.constraints.iter().copied().find(|constraint| {
            let Ok(start) = usize::try_from(constraint.region_start) else {
                return false;
            };
            start <= region_index
                && region_index < start.saturating_add(usize::from(constraint.region_count))
        }) else {
            return Ok(false);
        };
        if constraint.width_mode != AXIS_EXACT || constraint.overflow == OVERFLOW_ELLIPSIS {
            return Ok(false);
        }
        let (mut drop_cap, _, thread_line_start) = Self::convergence_context(
            previous,
            geometry,
            constraint,
            clusters,
            runs,
            styles,
            paragraph_level,
            metrics_for,
            first_font_for_stack,
        )?;
        let Some(region_line_start) = previous
            .lines
            .iter()
            .position(|line| line.region_id == dirty.region_id)
        else {
            return Ok(false);
        };
        let region_line_end = previous
            .lines
            .iter()
            .rposition(|line| line.region_id == dirty.region_id)
            .ok_or(EngineError::InvalidRequest)?
            .checked_add(1)
            .ok_or(EngineError::ResultTooLarge)?;
        if previous
            .lines
            .range(region_line_start..region_line_end)
            .ok_or(EngineError::InvalidRequest)?
            .iter()
            .any(|line| {
                line.region_id != dirty.region_id
                    || line.flow_thread_id != constraint.flow_thread_id
            })
        {
            return Ok(false);
        }
        let mut prefix_end = region_line_start;
        let mut last_prefix_line = None;
        for line in previous
            .lines
            .range(region_line_start..region_line_end)
            .ok_or(EngineError::InvalidRequest)?
            .iter()
            .copied()
        {
            if line.region_id != dirty.region_id
                || line.block_start + line.height > dirty.block_start
            {
                break;
            }
            prefix_end = prefix_end
                .checked_add(1)
                .ok_or(EngineError::ResultTooLarge)?;
            last_prefix_line = Some(line);
        }
        self.reserve(previous.lines.len(), previous.fragments.len())?;
        reserve(&mut self.drop_caps, previous.drop_caps.len().max(1))?;
        self.append_retained_range(previous, 0..prefix_end)?;
        if let Some(cap) = drop_cap.as_mut()
            && let Some(first_line) = self
                .lines
                .iter()
                .find(|line| line.flow_thread_id == constraint.flow_thread_id)
        {
            cap.align_to_body_baseline(first_line.block_start + first_line.baseline);
        }
        let previous_thread_line = previous
            .lines
            .range(0..prefix_end)
            .ok_or(EngineError::InvalidRequest)?
            .iter()
            .rposition(|line| line.flow_thread_id == constraint.flow_thread_id);
        let cursor_start = if let Some(line_index) = previous_thread_line {
            previous
                .line_fragments(line_index)?
                .last()
                .and_then(|fragment| usize::try_from(fragment.line.cluster_end).ok())
                .ok_or(EngineError::InvalidRequest)?
        } else {
            if let Some(cap) = drop_cap.as_ref() {
                usize::try_from(cap.body_resume_cluster).map_err(|_| EngineError::InvalidRequest)?
            } else {
                cluster_for_offset(clusters, constraint.resume_cluster)?
            }
        };
        let mut cursor = LineCursor::at_cluster(cursor_start);
        if constraint.wrap == WRAP_WORD {
            cursor.start_correction = corrections.right(cursor_start)?;
        }
        let block = if let Some(line) = last_prefix_line {
            line.block_start + line.height
        } else {
            let (first_region, first_block) = thread_start(geometry, &constraint)?;
            if region_index == first_region {
                first_block
            } else {
                f64::from(region.record.block_start)
            }
        };
        // The line the new flow rejoins the previous one at, at or below the dirty band.
        let mut converged_line = None;
        self.compose_regions(
            geometry,
            (region_index, block),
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
            Some(&mut |flow, cursor, _, composed_block| {
                let region_left = flow
                    .lines
                    .iter()
                    .next_back()
                    .is_none_or(|line| line.region_id != dirty.region_id);
                if region_left || composed_block < dirty.block_end {
                    return Ok(region_left);
                }
                let Some(rejoin) = flow.rejoin(previous, cursor, (clusters, clusters))? else {
                    return Ok(true);
                };
                converged_line = rejoin.complete.then_some(rejoin.line_index);
                Ok(rejoin.complete)
            }),
        )?;
        if let Some(old_line_index) = converged_line {
            self.append_converged_suffix(
                previous,
                geometry,
                constraint.flow_thread_id,
                drop_cap,
                old_line_index,
            )?;
            self.mark_recomposed_lines(
                prefix_end
                    ..old_line_index
                        .checked_add(1)
                        .ok_or(EngineError::ResultTooLarge)?,
            )?;
            return Ok(true);
        }
        self.clear();
        Ok(false)
    }
}
