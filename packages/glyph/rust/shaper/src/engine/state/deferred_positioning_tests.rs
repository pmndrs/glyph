// Included into `state::tests`: positioning a summary-only read leaves owed equals positioning
// the read itself, through publication, revisions and retention included.

/// One read of a script step: a new width, a text replacement, or both.
#[derive(Clone, Copy)]
struct DeferredRead {
    width: Option<f32>,
    /// `(start, delete, insert)` in UTF-16 units of the text before the read.
    edit: Option<(usize, usize, &'static str)>,
}

fn deferred_positioning_engines() -> [(TextEngine, ShaperRegistry); 2] {
    let text = "Every summary-only read answers from flow layout. ".repeat(24);
    let geometry = multiline_root_geometry_bytes();
    let styles = root_style_bytes_for_text(7, text.encode_utf16().count() as u32);
    [
        shaped_outlined_engine_with_styles_geometry(&text, &styles, &geometry),
        shaped_outlined_engine_with_styles_geometry(&text, &styles, &geometry),
    ]
}

fn geometry_with_width(width: f32) -> Vec<u8> {
    let mut geometry = multiline_root_geometry_bytes();
    let constraint = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
    let region = constraint + abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
    write_f32(
        &mut geometry,
        constraint + abi::ENGINE_CONSTRAINT_WIDTH,
        width,
    );
    write_f32(&mut geometry, region + abi::ENGINE_REGION_INLINE_END, width);
    write_f32(
        &mut geometry,
        region + abi::ENGINE_REGION_CLIP_INLINE_END,
        width,
    );
    geometry
}

fn deferred_read(
    engine: &mut TextEngine,
    shaper: &mut ShaperRegistry,
    text: &mut Vec<u16>,
    read: DeferredRead,
    view_mask: u32,
) {
    let geometry = read.width.map(geometry_with_width);
    let (edit_bytes, style_bytes) = match read.edit {
        Some((start, delete, insert)) => {
            let insert = utf16(insert);
            text.splice(start..start + delete, insert.iter().copied());
            (
                Some(text_mutation_bytes(&[(
                    start as u32,
                    delete as u32,
                    &insert,
                )])),
                Some(root_style_bytes_for_text(7, text.len() as u32)),
            )
        }
        None => (None, None),
    };
    let revision = engine.root_revision(4).unwrap();
    let mut request = update(revision.engine, revision.root, revision.root);
    request.limits.max_clusters = 4_096;
    request.limits.max_lines = 4_096;
    request.limits.max_output_bytes = 1 << 22;
    request.semantic_view_mask = view_mask;
    if let Some(geometry) = &geometry {
        request.geometry = parse_root_geometry(geometry, request.limits);
    }
    if let (Some(edit), Some(styles)) = (&edit_bytes, &style_bytes) {
        request.text_mutations =
            parse_text_mutations(edit, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        request.style_mutations =
            parse_style_mutations(styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
    }
    let measured = engine
        .measure_paragraph_with_shaper(shaper, request, 1)
        .unwrap();
    engine.commit_measure(measured).unwrap();
}

/// The records one read returns.
fn deferred_read_records(
    engine: &mut TextEngine,
    shaper: &mut ShaperRegistry,
    text: &mut Vec<u16>,
    read: DeferredRead,
    view_mask: u32,
) -> Vec<super::super::semantic_view::SemanticRecord> {
    deferred_read(engine, shaper, text, read, view_mask);
    engine.planners.get(&4).unwrap().semantic_records.clone()
}

fn deferred_publish(engine: &mut TextEngine, shaper: &mut ShaperRegistry) {
    let revision = engine.root_revision(4).unwrap();
    let mut publication = update(revision.engine, revision.root, revision.root);
    publication.limits.max_clusters = 4_096;
    publication.limits.max_lines = 4_096;
    publication.limits.max_output_bytes = 1 << 22;
    let prepared = engine
        .prepare_update_with_shaper(shaper, publication, revision.root + 1)
        .unwrap();
    engine.commit_update(prepared).unwrap();
}

#[test]
fn a_read_of_glyphs_settles_owed_positioning_and_keeps_no_predecessor() {
    let measure = super::super::frame::SEMANTIC_VIEW_MEASUREMENT
        | super::super::frame::SEMANTIC_VIEW_BORROWED_LAYOUT;
    let [(mut engine, mut shaper), _] = deferred_positioning_engines();
    let mut text = utf16(&"Every summary-only read answers from flow layout. ".repeat(24));
    let mut owed = 0;
    for cycle in 0..32 {
        let read = DeferredRead {
            width: Some(if cycle % 2 == 0 { 400.0 } else { 900.0 }),
            edit: (cycle % 3 == 0).then_some((cycle * 7, 0, "z")),
        };
        deferred_read(&mut engine, &mut shaper, &mut text, read, measure);
        let paragraph = engine
            .planners
            .get(&4)
            .unwrap()
            .first_paragraph_state()
            .unwrap();
        if paragraph.positioning_owed() {
            owed += 1;
            // A glyph read refuses to answer from a superseded arena; its entry settles first.
            assert_eq!(
                engine.borrowed_paragraph_layout(4, 1),
                Err(EngineError::InvalidRequest)
            );
        }
        engine.settle_paragraph_positioning(&shaper, 4, 1).unwrap();
        let count = engine.borrowed_paragraph_layout(4, 1).unwrap();
        assert!(count > 0);
        let paragraph = engine
            .planners
            .get(&4)
            .unwrap()
            .first_paragraph_state()
            .unwrap();
        assert!(!paragraph.positioning_owed());
        // Settled, the kept predecessors are released: no stage holds a second generation.
        assert!(!paragraph.clusters.is_prepared() && !paragraph.flow_layout.is_prepared());
        assert_eq!(paragraph.flow_layout.pending().lines.len(), 0);
        assert!(paragraph.clusters.pending().starts.is_empty());
        assert!(paragraph.pending_boundary_shape.records.is_empty());
        if cycle % 4 == 0 {
            deferred_publish(&mut engine, &mut shaper);
        }
    }
    assert!(owed >= 16, "the cycles defer positioning: {owed} reads");
}

#[test]
fn available_glyph_info_is_carried_exactly_when_positioning_is_current() {
    let measure = super::super::frame::SEMANTIC_VIEW_MEASUREMENT
        | super::super::frame::SEMANTIC_VIEW_BORROWED_LAYOUT;
    let available = measure | super::super::frame::SEMANTIC_VIEW_AVAILABLE_GLYPH_INFO;
    let required = measure | super::super::frame::SEMANTIC_VIEW_GLYPH_INFO;
    let [(mut engine, mut shaper), (mut eager, mut eager_shaper)] = deferred_positioning_engines();
    let mut text = utf16(&"Every summary-only read answers from flow layout. ".repeat(24));
    let mut eager_text = text.clone();
    let narrower = DeferredRead {
        width: Some(300.0),
        edit: None,
    };
    let unchanged = DeferredRead {
        width: None,
        edit: None,
    };
    let deferred_flag = super::super::layout_query::MEASUREMENT_FLAG_GLYPHS_DEFERRED;

    // A new width leaves positioning owed: the facts are not free, so they stay deferred, exactly
    // as a read without the bit defers them.
    let owed = deferred_read_records(&mut engine, &mut shaper, &mut text, narrower, available);
    assert!(
        engine
            .planners
            .get(&4)
            .unwrap()
            .first_paragraph_state()
            .unwrap()
            .positioning_owed()
    );
    assert_ne!(owed[0].flags & deferred_flag, 0);
    let [(mut plain, mut plain_shaper), _] = deferred_positioning_engines();
    let mut plain_text = utf16(&"Every summary-only read answers from flow layout. ".repeat(24));
    assert_eq!(
        owed,
        deferred_read_records(
            &mut plain,
            &mut plain_shaper,
            &mut plain_text,
            narrower,
            measure
        ),
        "owed facts are deferred whether or not the read accepts available ones"
    );

    // Positioned, the same paragraph answers the facts as a read that requires them does.
    engine.settle_paragraph_positioning(&shaper, 4, 1).unwrap();
    let current = deferred_read_records(&mut engine, &mut shaper, &mut text, unchanged, available);
    deferred_read(
        &mut eager,
        &mut eager_shaper,
        &mut eager_text,
        narrower,
        required,
    );
    let positioned = deferred_read_records(
        &mut eager,
        &mut eager_shaper,
        &mut eager_text,
        unchanged,
        required,
    );
    assert_eq!(current[0].flags & deferred_flag, 0);
    assert_eq!(current, positioned);
}
