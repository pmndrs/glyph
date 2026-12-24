//! An override sets text against the direction of its script, and the shaper turns such a run
//! around before it shapes it. The characters keep their order, none loses its glyph, a letter
//! joins the one beside it, and an edited run equals a cold one.
//!
//! `cargo test --release --features oracle --test turned_runs`

use std::{fs, path::PathBuf};

use pmndrs_glyph_shaper::engine::oracle::{
    capture::capture,
    fonts::{FontLibrary, font_spec},
    fuzz::incremental_differences,
    lanes::Capture,
    matrix::utf16,
    model::{Model, TextEdit},
    session::{Route, Session},
};

fn library(key: &'static str) -> FontLibrary {
    let fonts =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../benches/fixtures/fonts");
    let font = font_spec(key).expect("a font the oracle names");
    let mut library = FontLibrary::default();
    let bytes = fs::read(fonts.join(font.path)).expect("read the font");
    library.insert(key, bytes).expect("prepare the font");
    library
}

/// The layout of `text`, after `edit` when there is one; the edited layout must equal a cold one.
fn lay_out(font: &'static str, text: &str, edit: Option<(u32, u32, &str)>) -> Capture {
    let library = library(font);
    let stacks: [&[&str]; 1] = [&[font]];
    let mut model = Model {
        text: utf16(text),
        ..Model::default()
    };
    let mut session = Session::new(&library, &stacks).expect("session");
    let output = session.step(&model, &[], Route::FULL).expect("cold layout");
    let Some((start, delete, insert)) = edit else {
        return capture(&session, &output).expect("capture");
    };
    let edit = TextEdit {
        start,
        delete,
        insert: utf16(insert),
    };
    edit.apply(&mut model.text);
    let output = session
        .step(&model, std::slice::from_ref(&edit), Route::FULL)
        .expect("edited layout");
    let edited = capture(&session, &output).expect("capture");
    let mut cold = Session::new(&library, &stacks).expect("session");
    let output = cold.step(&model, &[], Route::FULL).expect("cold layout");
    let cold = capture(&cold, &output).expect("capture");
    let (differences, _) = incremental_differences(&edited, &cold);
    let differences: Vec<String> = differences.iter().map(|d| d.render()).collect();
    assert!(
        differences.is_empty(),
        "{text:?} with {edit:?}:\n{}",
        differences.join("\n")
    );
    edited
}

/// Every glyph behind the override with the place it is drawn at, in font units.
fn drawn(layout: &Capture) -> String {
    let lane = |name: &str| &layout.lane(name).expect(name).bytes;
    let units = |name: &str| -> Vec<i32> {
        let units = lane(name).chunks_exact(4);
        units
            .map(|unit| i32::from_le_bytes(unit.try_into().unwrap()))
            .collect()
    };
    let (advances, x_offsets, y_offsets) = (
        units("shape.glyph.x_advance"),
        units("shape.glyph.x_offset"),
        units("shape.glyph.y_offset"),
    );
    let mut pen = 0;
    let mut drawn = Vec::new();
    for (glyph, id) in lane("shape.glyph.id").chunks_exact(2).enumerate().skip(1) {
        let id = u16::from_le_bytes([id[0], id[1]]);
        drawn.push((id, pen + x_offsets[glyph], y_offsets[glyph]));
        pen += advances[glyph];
    }
    drawn.sort_unstable();
    let drawn: Vec<String> = drawn
        .iter()
        .map(|(id, x, y)| format!("{id}@{x},{y}"))
        .collect();
    drawn.join(" ")
}

/// The places are what `hb-shape --no-glyph-names` 15.2.0 gives for the text behind the override in
/// its direction, with a space for the tab.
#[test]
fn the_glyphs_of_a_turned_run_stand_where_harfbuzz_draws_them() {
    for (font, text, places) in [
        (
            "inter",
            "\u{202e}a\t\u{301}b",
            "507@1830,0 578@0,0 1770@1830,0 1777@1254,0",
        ),
        (
            "inter",
            "\u{202e}a\t\u{200d}\u{301}b",
            "507@1830,0 578@0,0 1770@1830,0 1777@1254,0 1777@1830,0",
        ),
        (
            "inter",
            "\u{202e}a\t\u{301}\u{308}b",
            "507@1830,0 578@0,0 1770@1830,0 1777@1254,0 2704@1472,440",
        ),
        (
            "inter",
            "\u{202e}a\u{200d}\u{a9}b",
            "507@1274,0 578@0,0 1550@2424,0 1777@2424,0",
        ),
        (
            "inter",
            "\u{202e}AV\t\u{301}AV",
            "2@1273,0 2@4535,0 456@0,0 456@3262,0 1770@3262,0 1777@2686,0",
        ),
        (
            "amiri",
            "\u{202e}a\t\u{301}b",
            "1@486,0 6256@778,0 6257@0,0 6519@778,0",
        ),
        (
            "amiri",
            "\u{202e}a\t\u{200d}\u{301}b",
            "1@486,0 1@778,0 6256@778,0 6257@0,0 6519@778,0",
        ),
        (
            "amiri",
            "\u{202e}a\t\u{301}\u{308}b",
            "1@486,0 6256@778,0 6257@0,0 6519@778,0 6526@778,0",
        ),
        (
            "amiri",
            "\u{202e}a\u{200d}\u{a9}b",
            "1@906,0 6256@486,0 6257@0,0 6290@906,0",
        ),
        (
            "amiri",
            "\u{202e}AV\t\u{301}AV",
            "1@1235,0 6227@623,0 6227@2150,0 6248@0,0 6248@1527,0 6519@1527,0",
        ),
        (
            "amiri",
            "\u{202d}\u{64a}\t\u{64e}\u{644}",
            "1@764,0 84@1056,0 90@0,0 94@764,0",
        ),
        (
            "amiri",
            "\u{202d}\u{64a}\t\u{64e}\u{651}\u{628}",
            "1@764,0 56@1056,0 90@0,0 97@764,0 1439@964,51",
        ),
        // The joiner joins the letter behind it in the text, as in HarfBuzz since its pull request
        // 7022. 15.2.0 joins the one before the tab.
        (
            "amiri",
            "\u{202d}\u{628}\t\u{200d}\u{64e}\u{644}",
            "1@926,0 1@926,0 56@0,0 94@926,0 1843@1218,0",
        ),
    ] {
        let layout = lay_out(font, text, None);
        assert_eq!(drawn(&layout), places, "{text:?} in {font}");
        let clusters = layout.u32_rows("shape.glyph.cluster");
        let backward = text.starts_with('\u{202e}');
        assert!(
            clusters[1..]
                .windows(2)
                .all(|pair| pair[0] == pair[1] || (pair[0] > pair[1]) == backward),
            "{text:?} in {font}: {clusters:?}"
        );
    }
}

/// A mark after a tab, and a sign after a letter and a joiner, are characters of their own.
#[test]
fn the_characters_of_a_turned_run_keep_their_order() {
    for (font, text, characters) in [
        ("inter", "\u{202e}a\t\u{301}b", [0, 4, 3, 2, 1].as_slice()),
        ("amiri", "\u{202e}a\t\u{301}b", &[0, 4, 3, 2, 1]),
        ("inter", "\u{202e}a\u{200d}\u{a9}b", &[0, 4, 3, 1]),
        // Turned without an override: an Arabic sign that has no direction of its own.
        ("amiri", "\u{6e9}\u{200d}\u{a9}", &[0, 2]),
    ] {
        let mut clusters = lay_out(font, text, None).u32_rows("shape.glyph.cluster");
        clusters.dedup();
        assert_eq!(clusters, characters, "{text:?} in {font}");
    }
}

#[test]
fn an_edit_in_a_turned_run_equals_a_cold_layout() {
    for font in ["inter", "amiri"] {
        for text in [
            "\u{202e}a\t\u{301}bc",
            "\u{202e}\t\u{301}b",
            "\u{202e}a\u{200d}\u{a9}bc",
            "\u{202e}AV\t\u{301}\u{308}AVA",
            "\u{202e}VA\u{200d}\u{a9}b",
            "\u{202e}\u{301}\t\u{301}V",
            "\u{6e9}\u{200d}\u{a9}b",
            "\u{644}\u{627} \u{202d}\u{628}\t\u{64e}\u{644}\u{627}\u{202c} \u{644}\u{627}",
        ] {
            let length = utf16(text).len() as u32;
            for at in 1..length {
                lay_out(font, text, Some((at, 1, "")));
                lay_out(font, text, Some((at, 1, "x")));
                lay_out(font, text, Some((at, 0, "x")));
            }
        }
    }
}

/// The kerning between V and what follows it is part of the place of A, so the run must not be cut
/// between them, though the shaper says so at the last of the three characters it turned as one.
#[test]
fn a_kerned_letter_before_a_turned_group_is_unsafe_to_cut() {
    let layout = lay_out("inter", "\u{202e}VA\u{200d}\u{a9}", None);
    let flags = &layout.lane("shape.glyph.flags").expect("flags").bytes;
    let unsafe_to_break = layout
        .u32_rows("shape.glyph.cluster")
        .iter()
        .zip(flags.chunks_exact(2))
        .any(|(cluster, flags)| *cluster == 2 && flags[0] & 1 != 0);
    assert!(unsafe_to_break);
}

/// The text beside the part that is reshaped is turned around with it.
#[test]
fn an_edit_in_turned_arabic_joins_the_letters_beside_it() {
    lay_out(
        "amiri",
        "\u{202d}\u{64a}   \u{60c} \u{628}",
        Some((2, 0, "\u{644}")),
    );
}
