//! Per-thread layout settings read from the flow geometry, and cluster lookups by text offset.

use super::*;

/// The text offset the line at `cursor` begins at; the end of the text for the empty line
/// after a final hard break.
pub(super) fn line_text_start(clusters: &ClusterArena, cursor: LineCursor) -> u32 {
    clusters
        .starts
        .get(cursor.cluster())
        .or(clusters.ends.last())
        .copied()
        .unwrap_or(0)
}

/// The region `constraint`'s thread starts in, and the block offset it starts at.
pub(super) fn thread_start(
    geometry: &FlowGeometryArena,
    constraint: &FlowConstraint,
) -> Result<(usize, f64), EngineError> {
    let region_index = usize::try_from(constraint.region_start)
        .ok()
        .and_then(|start| start.checked_add(usize::from(constraint.resume_region)))
        .ok_or(EngineError::InvalidRequest)?;
    let region = geometry
        .regions
        .get(region_index)
        .ok_or(EngineError::InvalidRequest)?;
    let mut block =
        f64::from(region.record.block_start) + f64::from(constraint.resume_block_offset);
    // Paragraph space-before applies once, where the thread truly
    // starts; a resumed thread or a region break swallows it.
    if constraint.resume_cluster == 0 && constraint.resume_region == 0 {
        block += f64::from(constraint.space_before);
    }
    Ok((region_index, block))
}

/// How far down region `region_index` (whose own foot is `region_block_end`) a line box of
/// `constraint`'s thread may reach. A band is only ever started above the foot, so this decides
/// the one line that starts inside the region and ends past it (`block_start < foot <
/// block_start + height`, line-height box, not ink). `clip` and `ellipsis` drop it in every
/// region; `visible` keeps it in the thread's last region only, where it spills over the edge.
/// In an earlier region it moves to the next one, as in every mode.
pub(super) fn composition_block_end(
    constraint: &FlowConstraint,
    region_index: usize,
    region_block_end: f32,
) -> f64 {
    let last_region = usize::try_from(constraint.region_start)
        .ok()
        .and_then(|start| start.checked_add(usize::from(constraint.region_count)))
        .and_then(|end| end.checked_sub(1));
    if constraint.overflow == OVERFLOW_VISIBLE && last_region == Some(region_index) {
        f64::from(region_block_end.max(UNBOUNDED_BLOCK_END))
    } else {
        f64::from(region_block_end)
    }
}

pub(super) fn flexible_for_flow_thread(
    geometry: &FlowGeometryArena,
    flow_thread_id: u32,
) -> Result<bool, EngineError> {
    geometry
        .constraints
        .iter()
        .find(|constraint| constraint.flow_thread_id == flow_thread_id)
        .map(|constraint| constraint.width_mode != AXIS_EXACT)
        .ok_or(EngineError::InvalidRequest)
}

pub(super) fn inline_limit_for_flow_thread(
    geometry: &FlowGeometryArena,
    flow_thread_id: u32,
) -> Result<Option<f64>, EngineError> {
    geometry
        .constraints
        .iter()
        .find(|constraint| constraint.flow_thread_id == flow_thread_id)
        .map(flexible_inline_limit)
        .ok_or(EngineError::InvalidRequest)
}

pub(super) fn indent_for_flow_thread(
    geometry: &FlowGeometryArena,
    flow_thread_id: u32,
) -> Result<f64, EngineError> {
    geometry
        .constraints
        .iter()
        .find(|constraint| constraint.flow_thread_id == flow_thread_id)
        .map(|constraint| f64::from(constraint.first_line_indent))
        .ok_or(EngineError::InvalidRequest)
}

/// The breaker's shrink fraction: only a justified thread that wraps, with a declared
/// minimum word-space ratio, may compress spaces to admit one more word.
pub(crate) fn constraint_word_space_shrink(constraint: &FlowConstraint) -> f64 {
    if constraint.align == ALIGN_JUSTIFY
        && constraint.wrap != WRAP_NONE
        && constraint.justify_min_word_space_ratio > 0.0
    {
        1.0 - f64::from(constraint.justify_min_word_space_ratio)
    } else {
        0.0
    }
}

pub(super) fn cluster_for_offset(
    clusters: &ClusterArena,
    offset: u32,
) -> Result<usize, EngineError> {
    let offset = usize::try_from(offset).map_err(|_| EngineError::InvalidRequest)?;
    let index = usize::try_from(
        *clusters
            .index_at
            .get(offset)
            .ok_or(EngineError::InvalidRequest)?,
    )
    .map_err(|_| EngineError::InvalidRequest)?;
    if offset != 0
        && index < clusters.starts.len()
        && clusters.starts[index]
            != u32::try_from(offset).map_err(|_| EngineError::InvalidRequest)?
    {
        return Err(EngineError::InvalidRequest);
    }
    Ok(index)
}
