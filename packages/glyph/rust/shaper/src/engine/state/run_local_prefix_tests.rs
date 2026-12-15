// Run-local geometry an edit starts from the committed arena: what it copies plus what the
// kernel lays out again must be the cold build of the edited text, bit for bit.

fn assert_run_local_equal(warm: &ParagraphState, cold: &ParagraphState, context: &str) {
    let (warm, cold) = (warm.clusters.committed(), cold.clusters.committed());
    let (warm_geometry, cold_geometry) = (warm.run_local(), cold.run_local());
    assert_eq!(
        warm_geometry.blocks(),
        cold_geometry.blocks(),
        "{context}: blocks"
    );
    assert_eq!(
        warm_geometry.cluster_blocks(),
        cold_geometry.cluster_blocks(),
        "{context}: cluster blocks"
    );
    let prefixes = |arena: &super::super::run_local::RunLocalArena| {
        arena
            .cluster_prefixes()
            .iter()
            .map(|prefix| prefix.to_bits())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        prefixes(warm_geometry),
        prefixes(cold_geometry),
        "{context}: cluster prefixes"
    );
    assert_eq!(warm_geometry.rows(), cold_geometry.rows(), "{context}: rows");
    let spans = |arena: &ClusterArena| {
        arena
            .layout_runs()
            .iter()
            .map(|run| run.numeric_blocks)
            .collect::<Vec<_>>()
    };
    assert_eq!(spans(warm), spans(cold), "{context}: run block spans");
}

/// Applies one replacement of `[start, end)` by `insert` and returns the glyphs whose rows the
/// rebuild copied.
fn replace_with_styles(
    engine: &mut TextEngine,
    shaper: &mut ShaperRegistry,
    revision: u32,
    (start, end): (usize, usize),
    insert: &[u16],
    new_len: usize,
) -> usize {
    let bytes = text_mutation_bytes(&[(start as u32, (end - start) as u32, insert)]);
    let styles = root_style_bytes_for_text(7, new_len as u32);
    let mut edit = update(revision, revision, revision);
    edit.limits.max_clusters = 1 << 16;
    edit.limits.max_lines = 1 << 16;
    edit.limits.max_output_bytes = 1 << 24;
    edit.text_mutations =
        parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
    edit.style_mutations =
        parse_style_mutations(&styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
    super::super::work_attribution::reset();
    let prepared = engine
        .prepare_update_with_shaper(shaper, edit, revision + 1)
        .unwrap();
    engine.commit_update(prepared).unwrap();
    super::super::work_attribution::snapshot().run_local_adopted_glyphs
}
