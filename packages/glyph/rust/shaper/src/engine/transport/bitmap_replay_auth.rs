//! Authentication-only replay of captured shipping Wasm calls. Invoked explicitly by the named Labs workflow.

use std::{fs, path::Path};

use serde_json::Value;

use crate::engine::work_attribution::Work;

fn field<'a>(event: &'a Value, key: &str) -> &'a Value {
    event
        .get(key)
        .unwrap_or_else(|| panic!("missing {key} in event {event}"))
}

fn number(event: &Value, key: &str) -> u32 {
    u32::try_from(field(event, key).as_u64().unwrap()).unwrap()
}

fn argument(event: &Value, index: usize) -> u32 {
    u32::try_from(
        field(event, "args").as_array().unwrap()[index]
            .as_u64()
            .unwrap(),
    )
    .unwrap()
}

fn blob(directory: &Path, event: &Value, key: &str) -> Vec<u8> {
    let name = field(event, key).as_str().unwrap();
    assert!(!name.contains('/') && !name.contains(".."));
    fs::read(directory.join("blobs").join(name)).unwrap()
}

fn compare_result(sequence: u64, event: &Value, expected: &[u8], actual: &[u8]) {
    if expected == actual {
        return;
    }
    let offset = expected
        .iter()
        .zip(actual)
        .position(|(a, b)| a != b)
        .unwrap_or(expected.len().min(actual.len()));
    panic!(
        "Bitmap replay result mismatch event={sequence} kind={} offset={offset} expected_len={} actual_len={} expected_byte={:?} actual_byte={:?}",
        field(event, "kind").as_str().unwrap(),
        expected.len(),
        actual.len(),
        expected.get(offset),
        actual.get(offset)
    );
}

#[derive(Clone, Copy, Default)]
struct WireTotals {
    result_bytes: usize,
    plan_write_patches: usize,
    plan_write_bytes: usize,
    session_write_patches: usize,
    session_write_bytes: usize,
    plan_payload_bytes: usize,
    session_payload_bytes: usize,
    plan_buffers: usize,
    session_buffers: usize,
    plan_retirements: usize,
    session_retirements: usize,
}

fn add_work(total: &mut Work, next: Work) {
    macro_rules! add {
        ($($name:ident),+ $(,)?) => {$(total.$name += next.$name;)+};
    }
    add!(
        harfrust_calls,
        harfrust_utf16_units,
        shape_scratch_arena_moves,
        shape_scratch_moved_glyphs,
        shape_range_copied_glyphs,
        cluster_full_builds,
        cluster_copied_old_rows,
        cluster_full_glyph_visits,
        cluster_retained_glyph_loop_visits,
        run_local_glyph_visits,
        recomposed_flow_lines,
        flow_shape_windows,
        flow_shape_window_units,
        flow_convergence_checks,
        flow_dirty_end_blocks,
        flow_cursor_mismatches,
        flow_correction_mismatches,
        flow_metric_mismatches,
        measurement_ink_glyph_visits,
        measurement_intrinsic_cluster_visits,
        intrinsic_flow_preparations,
        copied_positioned_records,
        copied_positioned_bytes,
        newly_positioned_glyphs,
        positioned_revision_visits,
        positioned_rows,
        positioned_new_identities,
        positioned_prior_identities,
        positioned_zero_masks,
        positioned_nonzero_masks,
        positioned_full_masks,
        gather_glyph_visits,
        gather_paragraph_visits,
        gather_range_skips,
        gather_retained_gap_rows,
        gather_envelope_splices,
        gather_suffix_copy_bytes,
        rope_record_pushes,
        rope_bulk_records,
        rope_bulk_chunks,
        rope_point_queries,
        rope_iterator_starts,
        fresh_selected_rows,
        fresh_recordless_rows,
        retained_selected_rows,
        retained_recordless_rows,
        retained_stable_id_matches,
        retained_stable_id_mismatches,
        gather_f32_reads,
        gather_u32_reads,
        gather_f32_default_fills,
        gather_u32_default_fills,
        gather_f32_slots_written,
        gather_u32_slots_written,
        gather_f32_changed_slots,
        gather_u32_changed_slots,
        retained_owner_admissions,
        gather_output_source_rows,
        gather_output_selected_rows,
        prepared_positioned_source_rows,
        prepare_reuse_modes,
        prepare_retained_sparse_modes,
        prepare_retained_replacement_modes,
        prepare_fresh_modes,
        prepare_checkpoints,
        prepare_changed,
        ordered_admission_visits,
        placement_key_owner_visits,
        placement_binding_owner_visits,
        placement_binding_glyph_visits,
        publication_commit_visits,
        codec_executed_records,
        codec_successful_runs,
        codec_run_count_bin_overflow,
        codec_simd_eligible_groups,
        codec_eligible_scalar_tails,
        codec_active_f32_store_group_operations,
        clean_buffer_copy_runs,
        clean_buffer_copy_bytes,
        ordered_instance_comparisons,
        ordered_instance_rewrites,
        ordered_state_derivations,
        ordered_shape_nodes,
        ordered_repacks,
        ordered_comparison_bytes,
        ordered_equal_suppressed_bytes,
        ordered_emitted_write_bytes,
        query_serialized_records,
        query_serialized_bytes,
        gather_mask_bits,
        gather_all_masks,
        gather_identity_mismatches,
    );
    for bit in 0..16 {
        total.positioned_mask_bit_counts[bit] += next.positioned_mask_bit_counts[bit];
        total.gather_mask_bit_counts[bit] += next.gather_mask_bit_counts[bit];
    }
    for bin in next
        .codec_run_count_bins
        .into_iter()
        .filter(|bin| bin.invocations != 0)
    {
        if let Some(existing) = total
            .codec_run_count_bins
            .iter_mut()
            .find(|item| item.records == bin.records && item.invocations != 0)
        {
            existing.invocations += bin.invocations;
        } else if let Some(empty) = total
            .codec_run_count_bins
            .iter_mut()
            .find(|item| item.invocations == 0)
        {
            *empty = bin;
        } else {
            total.codec_run_count_bin_overflow += bin.invocations;
        }
    }
}

fn work_json(work: Work, count: usize, wire: WireTotals, phase: &str, kind: &str) -> Value {
    serde_json::json!({
        "phase": phase, "kind": kind, "events": count,
        "shaping": {"harfrustCalls": work.harfrust_calls, "utf16Units": work.harfrust_utf16_units,
            "scratchArenaMoves": work.shape_scratch_arena_moves,
            "scratchMovedGlyphs": work.shape_scratch_moved_glyphs,
            "rangeCopiedGlyphs": work.shape_range_copied_glyphs,
            "clusterFullBuilds": work.cluster_full_builds,
            "clusterCopiedOldRows": work.cluster_copied_old_rows,
            "clusterFullGlyphVisits": work.cluster_full_glyph_visits,
            "clusterRetainedGlyphVisits": work.cluster_retained_glyph_loop_visits,
            "runLocalGlyphVisits": work.run_local_glyph_visits,
            "recomposedFlowLines": work.recomposed_flow_lines,
            "shapeWindows": work.flow_shape_windows,
            "shapeWindowUnits": work.flow_shape_window_units,
            "convergenceChecks": work.flow_convergence_checks,
            "dirtyEndBlocks": work.flow_dirty_end_blocks,
            "cursorMismatches": work.flow_cursor_mismatches,
            "correctionMismatches": work.flow_correction_mismatches,
            "metricMismatches": work.flow_metric_mismatches,
            "measurementInkGlyphVisits": work.measurement_ink_glyph_visits,
            "measurementIntrinsicClusterVisits": work.measurement_intrinsic_cluster_visits,
            "intrinsicFlowPreparations": work.intrinsic_flow_preparations},
        "positioning": {"rows": work.positioned_rows,
            "newIdentities": work.positioned_new_identities,
            "priorIdentities": work.positioned_prior_identities,
            "zeroMasks": work.positioned_zero_masks,
            "nonzeroMasks": work.positioned_nonzero_masks,
            "fullMasks": work.positioned_full_masks,
            "maskBitCounts": work.positioned_mask_bit_counts,
            "narrowerRevisionVisits": work.positioned_revision_visits,
            "copiedRecords": work.copied_positioned_records,
            "copiedBytes": work.copied_positioned_bytes,
            "newlyPositionedGlyphs": work.newly_positioned_glyphs},
        "preparation": {"reuse": work.prepare_reuse_modes,
            "retainedSparse": work.prepare_retained_sparse_modes,
            "retainedReplacement": work.prepare_retained_replacement_modes,
            "fresh": work.prepare_fresh_modes,
            "checkpoints": work.prepare_checkpoints,
            "preparationChanged": work.prepare_changed,
            "retainedOwnerAdmissions": work.retained_owner_admissions,
            "preparedPositionedSourceRows": if work.prepare_reuse_modes == 0 {
                Some(work.prepared_positioned_source_rows)
            } else { None },
            "positionedSourceRowsAvailableGatherEvents": work.prepare_fresh_modes
                + work.prepare_retained_sparse_modes + work.prepare_retained_replacement_modes,
            "sourceOutputRows": work.gather_output_source_rows,
            "selectedOutputRows": work.gather_output_selected_rows},
        "gather": {"visitedSourceRows": work.gather_glyph_visits,
            "paragraphVisits": work.gather_paragraph_visits,
            "retainedRangeSkips": work.gather_range_skips,
            "retainedGapRows": work.gather_retained_gap_rows,
            "envelopeSplices": work.gather_envelope_splices,
            "suffixCopyBytes": work.gather_suffix_copy_bytes,
            "ropeRecordPushes": work.rope_record_pushes,
            "ropeBulkRecords": work.rope_bulk_records,
            "ropeBulkChunks": work.rope_bulk_chunks,
            "ropePointQueries": work.rope_point_queries,
            "ropeIteratorStarts": work.rope_iterator_starts,
            "freshSelectedRows": work.fresh_selected_rows,
            "freshRecordlessRows": work.fresh_recordless_rows,
            "retainedSelectedVisits": work.retained_selected_rows,
            "retainedRecordlessVisits": work.retained_recordless_rows,
            "retainedStableIdMatches": work.retained_stable_id_matches,
            "retainedStableIdMismatches": work.retained_stable_id_mismatches,
            "f32Reads": work.gather_f32_reads, "u32Reads": work.gather_u32_reads,
            "f32DefaultFills": work.gather_f32_default_fills,
            "u32DefaultFills": work.gather_u32_default_fills,
            "f32SlotsWritten": work.gather_f32_slots_written,
            "u32SlotsWritten": work.gather_u32_slots_written,
            "f32ChangedSlots": work.gather_f32_changed_slots,
            "u32ChangedSlots": work.gather_u32_changed_slots,
            "generalRetainedMaskBits": work.gather_mask_bits,
            "generalRetainedMaskBitCounts": work.gather_mask_bit_counts,
            "generalRetainedFullMasks": work.gather_all_masks,
            "generalRetainedIdentityMismatches": work.gather_identity_mismatches},
        "codec": {"executedRecords": work.codec_executed_records,
            "successfulRuns": work.codec_successful_runs,
            "runHistogram": work.codec_run_count_bins.iter().filter(|bin| bin.invocations != 0)
                .map(|bin| serde_json::json!({"records": bin.records, "invocations": bin.invocations}))
                .collect::<Vec<_>>(),
            "runHistogramOverflow": work.codec_run_count_bin_overflow,
            "eligibleFourRowGroups": work.codec_simd_eligible_groups,
            "eligibleScalarTails": work.codec_eligible_scalar_tails,
            "activeF32StoreGroupOperations": work.codec_active_f32_store_group_operations},
        "ordered": {"admissionVisits": work.ordered_admission_visits,
            "placementKeyOwnerVisits": work.placement_key_owner_visits,
            "placementBindingOwnerVisits": work.placement_binding_owner_visits,
            "placementBindingGlyphVisits": work.placement_binding_glyph_visits,
            "publicationCommitVisits": work.publication_commit_visits,
            "stateDerivations": work.ordered_state_derivations,
            "shapeNodes": work.ordered_shape_nodes,
            "repacks": work.ordered_repacks,
            "instanceComparisons": work.ordered_instance_comparisons,
            "instanceRewrites": work.ordered_instance_rewrites,
            "cleanCopyRuns": work.clean_buffer_copy_runs,
            "cleanCopyBytes": work.clean_buffer_copy_bytes,
            "comparisonBytes": work.ordered_comparison_bytes,
            "equalSuppressedBytes": work.ordered_equal_suppressed_bytes,
            "emittedWriteBytes": work.ordered_emitted_write_bytes},
        "wire": {"encodedResultBytes": wire.result_bytes,
            "planWritePatches": wire.plan_write_patches,
            "planWriteBytes": wire.plan_write_bytes,
            "sessionWritePatches": wire.session_write_patches,
            "sessionWriteBytes": wire.session_write_bytes,
            "planPayloadBytes": wire.plan_payload_bytes,
            "sessionPayloadBytes": wire.session_payload_bytes,
            "planBuffers": wire.plan_buffers,
            "sessionBuffers": wire.session_buffers,
            "planRetirements": wire.plan_retirements,
            "sessionRetirements": wire.session_retirements,
            "querySerializedRecords": work.query_serialized_records,
            "querySerializedBytes": work.query_serialized_bytes}
    })
}
