//! Noto Sans Bengali forms the ra-phala and the ba-phala with a coverage-based contextual lookup
//! in `blwf`. The Indic shaper asks whether that lookup would apply before it picks the base
//! consonant; HarfRust 0.12.0 always answered no (harfbuzz/harfrust#482).
//!
//! `fonts/NotoSansBengali-Conjuncts.ttf` holds the glyphs of `WORDS` and of one more word: `hb-subset --text=...
//! --layout-features='*' --layout-scripts='*'` on Noto Sans Bengali 3.011, under the OFL beside it.
//!
//! `cargo test --release --features oracle --test conjuncts_match_harfbuzz`
#![cfg(feature = "oracle")]

use pmndrs_glyph_shaper::engine::oracle::{
    capture::capture,
    fonts::FontLibrary,
    matrix::utf16,
    model::{Layout, Model},
    session::{Route, Session},
};

const FONT: &[u8] = include_bytes!("fonts/NotoSansBengali-Conjuncts.ttf");
const FONT_SIZE: f32 = 16.0;

/// Each word and what `hb-shape --no-glyph-names` 15.2.0 gives for it: glyph and advance, in
/// units of 1000 to the em.
const WORDS: [(&str, &[(u32, f32)]); 3] = [
    (
        "\u{9a6}\u{9cd}\u{9ac}\u{9be}\u{9b0}\u{9be}",
        &[(35, 531.0), (66, 0.0), (13, 266.0), (8, 596.0), (13, 266.0)],
    ),
    (
        "\u{997}\u{9cd}\u{9b0}\u{9b9}\u{9a3}",
        &[(29, 695.0), (53, 0.0), (11, 534.0), (4, 620.0)],
    ),
    (
        "\u{995}\u{9cd}\u{9b7}\u{9c7}\u{9a4}\u{9cd}\u{9b0}",
        &[(85, 321.0), (17, 859.0), (21, 662.0)],
    ),
];
const SPACE: (u32, f32) = (1, 260.0);

#[test]
fn bengali_conjuncts_match_harfbuzz_on_one_line_and_on_three() {
    let mut library = FontLibrary::default();
    library
        .insert("bengali", FONT.to_vec())
        .expect("prepare the font");
    let text = WORDS.map(|(word, _)| word).join(" ");
    let expected: Vec<(u32, f32)> = WORDS
        .map(|(_, glyphs)| glyphs.to_vec())
        .join(&SPACE)
        .into_iter()
        .map(|(glyph, units)| (glyph, units * FONT_SIZE / 1000.0))
        .collect();
    for (width, lines) in [(1000.0, 1), (45.0, 3)] {
        let mut session = Session::new(&library, &[&["bengali"]]).expect("session");
        let model = Model {
            text: utf16(&text),
            layout: Layout {
                width,
                ..Layout::default()
            },
            ..Model::default()
        };
        let output = session.step(&model, &[], Route::FULL).expect("layout");
        let cold = capture(&session, &output).expect("capture");
        // A short text on one line is laid out on a path of its own, under other lane names.
        let rows = |long: &str, short: &str| {
            let rows = cold.u32_rows(long);
            if rows.is_empty() {
                cold.u32_rows(short)
            } else {
                rows
            }
        };
        assert_eq!(
            rows("positioned.line.glyph_start", "inline.line.region_id").len(),
            lines
        );
        let drawn: Vec<(u32, f32)> = rows("positioned.glyph.glyph_id", "inline.row.glyph_id")
            .into_iter()
            .zip(rows(
                "positioned.glyph.inline_advance",
                "inline.row.inline_advance",
            ))
            .map(|(glyph, advance)| (glyph, f32::from_bits(advance)))
            .collect();
        assert_eq!(drawn.len(), expected.len(), "width {width}: {drawn:?}");
        for (drawn, expected) in drawn.iter().zip(&expected) {
            assert_eq!(drawn.0, expected.0, "width {width}");
            assert!(
                (drawn.1 - expected.1).abs() < 1.0 / 64.0,
                "width {width}: {drawn:?} is not {expected:?}"
            );
        }
    }
}
