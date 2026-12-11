// A ligature's glyph belongs to its first grapheme, so the graphemes it absorbs are clusters
// without glyphs. Run-local blocks are cut every `LAYOUT_CHUNK` clusters and at hard breaks, and
// a cut can leave such clusters with no glyph to share a block with: the kernel gives them no
// block. Placement must then locate them as it locates a hard break, not refuse the paragraph.

/// `font` in one region too wide to wrap, so a line ends only at a hard break.
fn unwrapped_engine(text: &str, font: &[u8]) -> (TextEngine, ShaperRegistry) {
    let glyph_count = u32::from(
        read_fonts::FontRef::new(font)
            .unwrap()
            .maxp()
            .unwrap()
            .num_glyphs(),
    );
    let mut geometry = multiline_root_geometry_bytes();
    let constraint = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
    let region = constraint + abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
    write_f32(&mut geometry, constraint + abi::ENGINE_CONSTRAINT_WIDTH, 1e6);
    for field in [
        abi::ENGINE_REGION_INLINE_END,
        abi::ENGINE_REGION_CLIP_INLINE_END,
    ] {
        write_f32(&mut geometry, region + field, 1e6);
    }
    let styles = root_style_bytes_for_text(7, text.encode_utf16().count() as u32);
    shaped_engine_with_font_styles_and_geometry(
        text,
        font,
        glyph_count,
        &styles,
        1,
        Some((&geometry, 0)),
    )
}

fn unwrapped_inter_engine(text: &str) -> (TextEngine, ShaperRegistry) {
    const INTER: &[u8] =
        include_bytes!("../../../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
    unwrapped_engine(text, INTER)
}

/// What placement recorded for a committed paragraph, in segment order.
fn placed_segments(state: &ParagraphState) -> Vec<(u32, u32, u32, u32, u64)> {
    let positioned = state.positioned.committed();
    positioned
        .placement_segments()
        .iter()
        .zip(positioned.placement_translations())
        .map(|(segment, translation)| {
            (
                segment.layout_run_index,
                segment.run_cluster_start,
                segment.run_cluster_count,
                segment.numeric_block_ordinal,
                translation.translation_inline.to_bits(),
            )
        })
        .collect()
}

/// Requires the segments of a left-to-right paragraph to cover every cluster once, in order,
/// each at the pen its clusters' advances put it: a block's segment through the block's anchor
/// and the cluster's prefix, a blockless one directly. Returns the blockless clusters that are
/// not hard breaks.
fn assert_segments_follow_the_pen(state: &ParagraphState, context: &str) -> Vec<usize> {
    use super::super::cluster_state::CLUSTER_HARD_BREAK as HARD_BREAK;
    let clusters = state.clusters.committed();
    let positioned = state.positioned.committed();
    let run_local = clusters.run_local();
    let mut next_cluster = 0usize;
    let mut pen = 0.0f64;
    let mut detached = Vec::new();
    for (segment, translation) in positioned
        .placement_segments()
        .iter()
        .zip(positioned.placement_translations())
    {
        let run = clusters.layout_runs()[segment.layout_run_index as usize];
        let start = (run.cluster_start + segment.run_cluster_start) as usize;
        let end = start + segment.run_cluster_count as usize;
        assert_eq!(start, next_cluster, "{context}: segments tile the clusters");
        let glyphs: u32 = clusters.glyph_counts[start..end].iter().sum();
        assert_eq!(
            segment.source_glyph_count, glyphs,
            "{context}: cluster {start}"
        );
        let expected = if segment.numeric_block_ordinal == u32::MAX {
            assert_eq!(glyphs, 0, "{context}: cluster {start} has rows but no block");
            detached.extend(
                (start..end).filter(|cluster| clusters.flags[*cluster] & HARD_BREAK == 0),
            );
            pen
        } else {
            let block = run_local.blocks()
                [(run.numeric_blocks.start + segment.numeric_block_ordinal) as usize];
            let lane = (run.numeric_blocks.cluster_start + segment.run_cluster_start) as usize;
            pen - run_local.cluster_prefixes()[lane] + block.anchor_inline
        };
        assert!(
            (translation.translation_inline - expected).abs() < 1e-6,
            "{context}: cluster {start} is placed at {} and its pen is at {expected}",
            translation.translation_inline
        );
        for cluster in start..end {
            pen += clusters.advances[cluster];
            if clusters.flags[cluster] & HARD_BREAK != 0 {
                pen = 0.0;
            }
        }
        next_cluster = end;
    }
    assert_eq!(
        next_cluster,
        clusters.starts.len(),
        "{context}: segments tile the clusters"
    );
    detached
}

#[test]
fn a_ligature_tail_a_block_cut_isolates_is_placed_at_the_pen() {
    let words = "word ".repeat(260);
    // Text that ends in a ligature, alone, before a hard break and before a second line.
    let tails = [" =>", "->", " =>\n", " =>\nab"];
    let mut isolated = Vec::new();
    let mut expected = Vec::new();
    // Every length across the first five block cuts, then the cuts at 512, 1024 and 1088.
    for length in (1..=330usize).chain([513, 514, 516, 1_025, 1_026, 1_028, 1_089]) {
        for tail in tails {
            let Some(body) = length.checked_sub(tail.len()) else {
                continue;
            };
            let text = format!("{}{tail}", &words[..body]);
            let (engine, _shaper) = unwrapped_inter_engine(&text);
            let state = engine.planners.get(&4).unwrap().first_paragraph_state().unwrap();
            let context = format!("{length} units ending {tail:?}");
            let detached = assert_segments_follow_the_pen(state, &context);
            if !detached.is_empty() {
                isolated.push((length, tail, detached));
            }
            // The absorbed `>` is the last cluster of its line in every tail, so it is alone
            // exactly when it is also the first cluster of a block.
            let absorbed = body + tail.find('>').unwrap();
            if absorbed % super::super::cluster_state::LAYOUT_CHUNK == 0 {
                expected.push((length, tail, vec![absorbed]));
            }
        }
    }
    assert_eq!(isolated, expected);
    assert_eq!(expected.len(), 4 * 5 + 10, "each tail meets every cut swept");
}

#[test]
fn edits_that_move_a_ligature_tail_across_a_block_cut_equal_a_cold_build() {
    for cut in [64usize, 128] {
        // One unit short of the ligature whose absorbed `>` will be cluster `cut`.
        let start = format!("{} =", &"word ".repeat(40)[..cut - 2]);
        let (mut engine, mut shaper) = unwrapped_inter_engine(&start);
        let mut current = utf16(&start);
        let end = current.len();
        // (label, range, insert, whether the absorbed cluster is left alone in a block)
        let edits: [(&str, (usize, usize), &str, bool); 9] = [
            ("type the ligature", (end, end), ">", true),
            ("type after it", (end + 1, end + 1), "x", false),
            ("delete that", (end + 1, end + 2), "", true),
            ("break the line after it", (end + 1, end + 1), "\n", true),
            ("type on the next line", (end + 2, end + 2), "ab", true),
            ("join the lines", (end + 1, end + 2), "", false),
            ("insert before it", (0, 0), "y", false),
            ("delete what follows it", (end + 2, end + 4), "", false),
            ("delete before it", (0, 1), "", true),
        ];
        for (index, (label, (from, to), insert, alone)) in edits.into_iter().enumerate() {
            let insert = utf16(insert);
            current.splice(from..to, insert.iter().copied());
            replace_with_styles(
                &mut engine,
                &mut shaper,
                1 + index as u32,
                (from, to),
                &insert,
                current.len(),
            );
            let context = format!("cut {cut}, {label}");
            let (cold, _) = unwrapped_inter_engine(&String::from_utf16(&current).unwrap());
            let warm = engine.planners.get(&4).unwrap().first_paragraph_state().unwrap();
            let cold = cold.planners.get(&4).unwrap().first_paragraph_state().unwrap();
            assert_visible_shape_equal(warm, cold, &context);
            assert_run_local_equal(warm, cold, &context);
            assert_eq!(placed_segments(warm), placed_segments(cold), "{context}");
            let detached = assert_segments_follow_the_pen(warm, &context);
            assert_eq!(!detached.is_empty(), alone, "{context}: {detached:?}");
        }
    }
}
