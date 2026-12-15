use pmndrs_glyph_font_baker::{BakeDescriptorV0, BakeErrorCode, abi_json, bake_font};

const INTER: &[u8] =
    include_bytes!("../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");

#[test]
fn generated_abi_is_valid_and_names_the_public_exports() {
    let abi: serde_json::Value = serde_json::from_str(abi_json()).expect("valid ABI JSON");

    assert_eq!(abi["name"], "pmndrs-glyph-font-baker");
    assert_eq!(abi["version"], 0);
    assert_eq!(abi["versions"]["harfrust"], "0.12.0");
    assert_eq!(
        abi["versions"]["harfrustCommit"],
        "60b28ea22b5261710018d69c168a762bcb28794c"
    );
    assert_eq!(abi["versions"]["harfbuzzReference"], "13.0.0");
    assert_eq!(abi["versions"]["unicode"], "17.0.0");
    assert_eq!(abi["versions"]["gltfSpec"], "2.0");
    assert_eq!(abi["versions"]["binaryen"], "129.0.0");
    assert_eq!(abi["pointerWidth"], 32);
    assert_eq!(abi["functions"]["bake"]["export"], "pmndrs_font_baker_bake");
    assert_eq!(
        abi["functions"]["prepare"]["export"],
        "pmndrs_font_baker_prepare"
    );
    assert_eq!(
        abi["functions"]["inspect"]["export"],
        "pmndrs_font_baker_inspect"
    );
    assert_eq!(abi["response"]["payloadOffset"], 16);
}

#[test]
fn public_api_rejects_webfont_envelopes_before_sfnt_parsing() {
    for signature in [b"wOFF", b"wOF2"] {
        let error = bake_font(signature, BakeDescriptorV0::new(0))
            .expect_err("webfont containers must be decoded by the host");
        assert_eq!(error.code, BakeErrorCode::UnsupportedContainer);
    }

    let error = bake_font(&[0, 1, 2, 3], BakeDescriptorV0::new(0))
        .expect_err("invalid font bytes must be rejected");
    assert_eq!(error.code, BakeErrorCode::InvalidFont);
    assert!(!error.message.is_empty());
}

#[test]
fn public_api_validates_required_and_unsupported_shaping_tables() {
    let mut missing_os2 = INTER.to_vec();
    let os2 = table_record(&missing_os2, *b"OS/2");
    missing_os2[os2 + 12..os2 + 16].copy_from_slice(&0_u32.to_be_bytes());
    assert_eq!(
        bake_font(&missing_os2, BakeDescriptorV0::new(0))
            .expect_err("an empty required table must fail")
            .code,
        BakeErrorCode::MissingTable,
    );

    let mut variable = INTER.to_vec();
    let cvt = table_record(&variable, *b"cvt ");
    variable[cvt..cvt + 4].copy_from_slice(b"cvar");
    assert_eq!(
        bake_font(&variable, BakeDescriptorV0::new(0))
            .expect_err("a variable-font table must fail")
            .code,
        BakeErrorCode::UnsupportedVariableFont,
    );

    let mut aat = INTER.to_vec();
    let name = table_record(&aat, *b"name");
    aat[name..name + 4].copy_from_slice(b"morx");
    assert_eq!(
        bake_font(&aat, BakeDescriptorV0::new(0))
            .expect_err("an AAT shaping table must fail")
            .code,
        BakeErrorCode::UnsupportedShapingSystem,
    );
}

#[test]
fn public_api_refuses_outlines_for_a_face_that_draws_none() {
    let mut without_outlines = INTER.to_vec();
    for (tag, renamed) in [(*b"glyf", *b"glyg"), (*b"loca", *b"locb")] {
        let record = table_record(&without_outlines, tag);
        without_outlines[record..record + 4].copy_from_slice(&renamed);
    }
    bake_font(&without_outlines, BakeDescriptorV0::new(0)).expect("the face still shapes");
    assert_eq!(
        bake_font(&without_outlines, outlined_descriptor())
            .expect_err("a face without outlines has none to store")
            .code,
        BakeErrorCode::MissingTable,
    );
}

#[test]
fn outlines_cost_about_the_face_outline_tables() {
    let plain = bake_font(INTER, BakeDescriptorV0::new(0)).expect("plain Inter");
    let outlined = bake_font(INTER, outlined_descriptor()).expect("outlined Inter");
    let plain_extension = font_extension(&plain.artifacts[0].bytes);
    let outlined_extension = font_extension(&outlined.artifacts[0].bytes);
    assert_eq!(plain_extension["version"], 0);
    assert!(plain_extension.get("outlines").is_none());
    assert_eq!(outlined_extension["version"], 1);
    assert!(outlined_extension["outlines"].is_object());

    let added = outlined.artifacts[0].bytes.len() - plain.artifacts[0].bytes.len();
    let outline_tables: usize = [*b"glyf", *b"loca"]
        .into_iter()
        .map(|tag| {
            let record = table_record(INTER, tag);
            u32::from_be_bytes(INTER[record + 12..record + 16].try_into().expect("length")) as usize
        })
        .sum();
    assert!(
        added < outline_tables + 1_024,
        "{added} bytes for {outline_tables} bytes of outline tables"
    );
}

#[test]
fn the_artifact_records_the_layout_features_its_preparation_dropped() {
    let plain = bake_font(INTER, BakeDescriptorV0::new(0)).expect("plain Inter");
    let plain_extension = font_extension(&plain.artifacts[0].bytes);
    assert!(plain_extension.get("layoutFeatures").is_none());
    // Independently parsed from Inter-Regular 4.1: post.underlinePosition/Thickness
    // and OS/2.yStrikeoutPosition/Size at 2048 units per em.
    let metrics = &plain_extension["metrics"];
    assert_eq!(metrics["unitsPerEm"], 2048);
    assert_eq!(metrics["underlinePosition"], -348);
    assert_eq!(metrics["underlineThickness"], 140);
    assert_eq!(metrics["strikeoutPosition"], 671);
    assert_eq!(metrics["strikeoutSize"], 140);

    let dropped = bake_font(
        INTER,
        BakeDescriptorV0 {
            dropped_layout_features: vec!["ss01".into(), "smcp".into(), "ss01".into()],
            ..BakeDescriptorV0::new(0)
        },
    )
    .expect("Inter with dropped features");
    assert_eq!(
        font_extension(&dropped.artifacts[0].bytes)["layoutFeatures"],
        serde_json::json!({ "dropped": ["smcp", "ss01"], "family": "Inter" })
    );

    let error = bake_font(
        INTER,
        BakeDescriptorV0 {
            dropped_layout_features: vec!["smcpx".into()],
            ..BakeDescriptorV0::new(0)
        },
    )
    .expect_err("malformed tag");
    assert_eq!(error.code, BakeErrorCode::InvalidDescriptor);

    let error = bake_font(
        &[],
        BakeDescriptorV0 {
            format_version: 1,
            ..BakeDescriptorV0::new(0)
        },
    )
    .expect_err("descriptor version 1 must be rejected before font parsing");
    assert_eq!(error.code, BakeErrorCode::InvalidDescriptor);
}

fn outlined_descriptor() -> BakeDescriptorV0 {
    BakeDescriptorV0 {
        outlines: true,
        ..BakeDescriptorV0::new(0)
    }
}

fn font_extension(glb: &[u8]) -> serde_json::Value {
    let json_length = u32::from_le_bytes(glb[12..16].try_into().expect("chunk length")) as usize;
    let mut document: serde_json::Value =
        serde_json::from_slice(&glb[20..20 + json_length]).expect("GLB JSON chunk");
    document["extensions"]["PMNDRS_font"].take()
}

fn table_record(font: &[u8], wanted: [u8; 4]) -> usize {
    let count = u16::from_be_bytes(font[4..6].try_into().expect("table count"));
    (0..usize::from(count))
        .map(|index| 12 + index * 16)
        .find(|record| font[*record..*record + 4] == wanted)
        .expect("fixture table")
}
