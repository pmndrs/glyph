//! Texts that HarfRust 0.12.0 shapes unlike HarfBuzz, with what `hb-shape --no-glyph-names` 15.2.0 gives.
//!
//! Noto Sans Bengali forms the ra-phala and the ba-phala with a coverage-based contextual lookup
//! in `blwf`. The Indic shaper asks whether that lookup would apply before it picks the base
//! consonant; HarfRust 0.12.0 always answered no (harfbuzz/harfrust#482).
//!
//! `fonts/NotoSansBengali-Conjuncts.ttf` holds the glyphs of `WORDS` and of one more word: `hb-subset --text=...
//! --layout-features='*' --layout-scripts='*'` on Noto Sans Bengali 3.011, under the OFL beside it.
//!
//! `fonts/HangulCalt.ttf` has empty glyphs for a space, U+1100, U+1161 and U+AC00, and a `calt` that widens a
//! space after a syllable (glyph 5) and replaces U+1100 (by glyph 6). HarfRust 0.12.0 switched `calt` off for
//! Hangul; HarfBuzz keeps it off the jamo only.
//!
//! `fonts/HebrewYodPatah.ttf` has empty glyphs for U+05B7, U+05D9, U+05F2 and U+FB1F, and no layout tables. HarfRust
//! 0.12.0 made U+FB1F, a double yod with patah, of a single yod.
//!
//! `fonts/NotoNaskhArabic-Allah.ttf` has the word for God as one glyph of `liga`: `hb-subset --unicodes=20,627,644,647
//! --layout-features='*' --layout-scripts='*'` on Noto Naskh Arabic 1.08. The Arabic shaper asks for `liga` itself.
//!
//! `cargo test --release --features oracle --test shaping_matches_harfbuzz`
#![cfg(feature = "oracle")]

use pmndrs_glyph_shaper::engine::oracle::{
    capture::capture,
    fonts::FontLibrary,
    matrix::utf16,
    model::{Layout, Model},
    session::{Route, Session},
};

const BENGALI: &[u8] = include_bytes!("fonts/NotoSansBengali-Conjuncts.ttf");
const HANGUL: &[u8] = include_bytes!("fonts/HangulCalt.ttf");
const HEBREW: &[u8] = include_bytes!("fonts/HebrewYodPatah.ttf");
const NASKH: &[u8] = include_bytes!("fonts/NotoNaskhArabic-Allah.ttf");
const FONT_SIZE: f32 = 16.0;

/// Each word and its glyphs and advances, in units of 1000 to the em.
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

/// `text` has these glyphs and advances, in units of 1000 to the em, on this many lines.
fn assert_glyphs(font: &[u8], text: &str, width: f32, lines: usize, expected: &[(u32, f32)]) {
    assert_glyphs_with(true, font, text, width, lines, expected);
}

fn assert_glyphs_with(
    ligatures: bool,
    font: &[u8],
    text: &str,
    width: f32,
    lines: usize,
    expected: &[(u32, f32)],
) {
    let mut library = FontLibrary::default();
    library
        .insert("font", font.to_vec())
        .expect("prepare the font");
    let mut session = Session::new(&library, &[&["font"]]).expect("session");
    let mut model = Model {
        text: utf16(text),
        layout: Layout {
            width,
            ..Layout::default()
        },
        ..Model::default()
    };
    model.root.ligatures = ligatures;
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
        .map(|(glyph, advance)| (glyph, f32::from_bits(advance) * 1000.0 / FONT_SIZE))
        .collect();
    assert_eq!(drawn.len(), expected.len(), "{text} at {width}: {drawn:?}");
    for (drawn, expected) in drawn.iter().zip(expected) {
        assert_eq!(drawn.0, expected.0, "{text} at {width}");
        assert!(
            (drawn.1 - expected.1).abs() < 1.0,
            "{text} at {width}: {drawn:?} is not {expected:?}"
        );
    }
}

#[test]
fn bengali_conjuncts_match_harfbuzz_on_one_line_and_on_three() {
    let text = WORDS.map(|(word, _)| word).join(" ");
    let expected = WORDS.map(|(_, glyphs)| glyphs.to_vec()).join(&SPACE);
    for (width, lines) in [(1000.0, 1), (45.0, 3)] {
        assert_glyphs(BENGALI, &text, width, lines, &expected);
    }
}

#[test]
fn hangul_has_contextual_alternates_except_on_jamo() {
    let syllables = [(4, 900.0), (5, 300.0), (4, 900.0)];
    let jamo = [(2, 900.0), (5, 300.0), (2, 900.0)];
    assert_glyphs(HANGUL, "\u{ac00} \u{ac00}", 1000.0, 1, &syllables);
    assert_glyphs(HANGUL, "\u{1100}\u{1161} \u{ac00}", 1000.0, 1, &syllables);
    assert_glyphs(HANGUL, "\u{1100} \u{1100}", 1000.0, 1, &jamo);
}

#[test]
fn yiddish_double_yod_takes_patah_and_a_single_yod_does_not() {
    let two = [(1, 0.0), (2, 300.0)];
    assert_glyphs(HEBREW, "\u{5d9}\u{5b7}", 1000.0, 1, &two);
    assert_glyphs(HEBREW, "\u{5f2}\u{5b7}", 1000.0, 1, &[(4, 700.0)]);
}

#[test]
fn a_join_in_liga_is_drawn_in_arabic_with_and_without_ligatures() {
    for ligatures in [true, false] {
        let word = "\u{644}\u{644}\u{647}";
        assert_glyphs_with(ligatures, NASKH, word, 1000.0, 1, &[(14, 952.0)]);
    }
}

#[test]
fn hangul_has_no_contextual_alternates_without_ligatures() {
    let plain = [(4, 900.0), (1, 200.0), (4, 900.0)];
    assert_glyphs_with(false, HANGUL, "\u{ac00} \u{ac00}", 1000.0, 1, &plain);
}
