//! Where words break, and what their lines draw: right-to-left words, and signs that a programming font joins.
//!
//! `cargo test --release --features oracle --test break_inside_words`. The Hebrew font and Fira Code are in the fetched
//! adversarial set, so their tests pass vacuously when `GLYPH_ADVERSARIAL_FONTS` is unset.
#![cfg(feature = "oracle")]

use std::{env, fs, path::PathBuf};

use pmndrs_glyph_shaper::engine::oracle::{
    capture::capture,
    fonts::{FontLibrary, FontRoot, font_spec},
    model::{Layout, Model},
    rng::Rng,
    session::{Route, Session},
};

const WRAP_WORD: u8 = 2;
const WRAP_CHARACTER: u8 = 3;

/// One line: the text it holds, how wide it is, and its glyphs from left to right, each with its place in the line.
struct Line {
    text: (usize, usize),
    advance: f32,
    glyphs: Vec<(u32, f32)>,
}

fn library(key: &str) -> Option<FontLibrary> {
    let font = font_spec(key).expect("a font the oracle names");
    let root = match font.root {
        FontRoot::Adversarial => PathBuf::from(env::var_os("GLYPH_ADVERSARIAL_FONTS")?),
        _ => PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../benches/fixtures/fonts"),
    };
    let mut library = FontLibrary::default();
    library
        .insert(font.key, fs::read(root.join(font.path)).unwrap())
        .expect("prepare the font");
    Some(library)
}

fn lines(
    library: &FontLibrary,
    key: &'static str,
    text: &[u16],
    width: f32,
    wrap: u8,
) -> Vec<Line> {
    let mut session = Session::new(library, &[&[key]]).expect("session");
    let model = Model {
        text: text.to_vec(),
        layout: Layout {
            width,
            wrap,
            ..Layout::default()
        },
        ..Model::default()
    };
    let output = session.step(&model, &[], Route::FULL).expect("layout");
    let cold = capture(&session, &output).expect("capture");
    let doubles = |name: &str| -> Vec<f32> {
        let rows = cold.u32_rows(name);
        let bits = rows
            .chunks_exact(2)
            .map(|half| u64::from(half[1]) << 32 | u64::from(half[0]));
        bits.map(|bits| f64::from_bits(bits) as f32).collect()
    };
    let starts = cold.u32_rows("flow.fragment.text_start");
    let ends = cold.u32_rows("flow.fragment.text_end");
    let advances = doubles("positioned.line.inline_extent");
    let first = cold.u32_rows("positioned.line.glyph_start");
    let count = cold.u32_rows("positioned.line.glyph_count");
    let ids = cold.u32_rows("positioned.glyph.glyph_id");
    let origins = cold.u32_rows("positioned.glyph.inline_origin");
    let placements = cold.u32_rows("positioned.glyph.placement_segment");
    let shifts = doubles("positioned.placement.translation_inline");
    let place = |glyph: usize| f32::from_bits(origins[glyph]) + shifts[placements[glyph] as usize];
    assert_eq!(starts.len(), first.len(), "a line has one fragment here");
    (0..starts.len())
        .map(|line| {
            let glyphs = first[line] as usize..(first[line] + count[line]) as usize;
            let mut glyphs: Vec<_> = glyphs.map(|glyph| (ids[glyph], place(glyph))).collect();
            glyphs.sort_by(|a, b| a.1.total_cmp(&b.1));
            let left = glyphs.first().map_or(0.0, |glyph| glyph.1);
            glyphs.iter_mut().for_each(|glyph| glyph.1 -= left);
            Line {
                text: (starts[line] as usize, ends[line] as usize),
                advance: advances[line],
                glyphs,
            }
        })
        .collect()
}

/// Every line draws what its letters draw as a text of their own.
fn assert_drawn_alone(line: &Line, alone: &[Line], name: &str) {
    let [alone] = alone else {
        panic!("{name}: the letters of a line fit on one line")
    };
    assert!(
        (line.advance - alone.advance).abs() < 0.01,
        "{name}: its width"
    );
    assert_eq!(line.glyphs.len(), alone.glyphs.len(), "{name}");
    for (drawn, alone) in line.glyphs.iter().zip(&alone.glyphs) {
        assert_eq!(drawn.0, alone.0, "{name}: its glyphs");
        assert!((drawn.1 - alone.1).abs() < 0.01, "{name}: their places");
    }
}

#[test]
fn a_kerned_hebrew_word_fills_its_lines() {
    let Some(library) = library("hebrew") else {
        return;
    };
    // Letters that Noto Sans Hebrew kerns with one another.
    let letters: Vec<u16> = "יבדךףסתזרגפ".encode_utf16().collect();
    let mut rng = Rng::new(3);
    let mut kerned = 0;
    for case in 0..120 {
        let text: Vec<u16> = (0..24).map(|_| *rng.pick(&letters).unwrap()).collect();
        let width = 24.0 + rng.below(60) as f32;
        let wrap = [WRAP_WORD, WRAP_CHARACTER][case % 2];
        let alone = |start: usize, end: usize| {
            lines(&library, "hebrew", &text[start..end], 5000.0, WRAP_WORD)
        };
        for line in lines(&library, "hebrew", &text, width, wrap) {
            let (start, end) = line.text;
            let name = format!(
                "{} at {width}, {start}..{end}",
                String::from_utf16_lossy(&text)
            );
            assert!(line.advance <= width, "{name}: leaves its column");
            let drawn = alone(start, end);
            assert_drawn_alone(&line, &drawn, &name);
            if end < text.len() {
                let longer = alone(start, end + 1)[0].advance;
                assert!(longer > width, "{name}: one more letter fits");
                let apart = drawn[0].advance + alone(end, end + 1)[0].advance;
                kerned += usize::from((longer - apart).abs() > 0.01);
            }
        }
    }
    assert!(kerned > 40, "only {kerned} breaks part a kerned pair");
}

#[test]
fn an_arabic_word_breaks_only_behind_a_letter_that_does_not_join() {
    let library = library("amiri").unwrap();
    let mut broken = 0;
    for word in [
        "دارودار",
        "وردةوزرادة",
        "أدواردورينو",
        "الرازيداود",
        "مستقبل",
    ] {
        let text: Vec<u16> = word.encode_utf16().collect();
        for width in [12.0, 20.0, 30.0, 45.0] {
            for wrap in [WRAP_WORD, WRAP_CHARACTER] {
                for line in lines(&library, "amiri", &text, width, wrap) {
                    let (start, end) = line.text;
                    let name = format!("{word} at {width}, {start}..{end}");
                    if start > 0 {
                        broken += 1;
                        let before = char::from_u32(u32::from(text[start - 1])).unwrap();
                        assert!("اأدذرزوة".contains(before), "{name}: parts joined letters");
                    }
                    let alone = lines(&library, "amiri", &text[start..end], 5000.0, WRAP_WORD);
                    assert_drawn_alone(&line, &alone, &name);
                }
            }
        }
    }
    assert!(broken > 40, "only {broken} breaks");
}

/// The width of a ligature stands on its first letter, where no line ends. Where one ends it is priced: here the
/// letters before the break draw another ligature, and that one fits.
#[test]
fn a_line_is_as_wide_as_the_place_it_ends_at() {
    let library = library("source-serif").unwrap();
    let units: Vec<u16> = "feffTst".encode_utf16().collect();
    let lines = lines(&library, "source-serif", &units, 24.25, WRAP_CHARACTER);
    assert_eq!(lines[0].text, (0, 4));
    assert!(lines[0].advance <= 24.25);
}

/// The place behind a soft hyphen or a zero width space is a break, also inside a ligature.
#[test]
fn a_word_breaks_at_an_invisible_character_inside_a_ligature() {
    let library = library("source-serif").unwrap();
    let units = |text: &str| -> Vec<u16> { text.encode_utf16().collect() };
    let lines =
        |text: &str, width, wrap| lines(&library, "source-serif", &units(text), width, wrap);
    for (before, after) in [
        ("aa ef\u{ad}", "fect"),
        ("aa of\u{ad}", "fice"),
        ("aa f\u{200b}", "ine"),
    ] {
        let word = format!("{before}{after}");
        assert!(
            lines(&word, 5000.0, WRAP_WORD)[0].glyphs.len() < units(&word).len(),
            "{word}: no ligature"
        );
        // A text so short has its lines recorded only when a newline ends it.
        let alone = |text: &str| lines(&format!("{text}\n"), 5000.0, WRAP_WORD).swap_remove(0);
        let width = alone(before).advance + 0.5;
        for wrap in [WRAP_WORD, WRAP_CHARACTER] {
            let [first, second] = &lines(&format!("{word}\n"), width, wrap)[..2] else {
                unreachable!()
            };
            assert_eq!(first.text, (0, units(before).len()), "{word} {wrap}");
            assert_drawn_alone(first, &[alone(before)], &word);
            if wrap == WRAP_WORD {
                assert_drawn_alone(second, &[alone(after)], &word);
            }
        }
    }
}

#[test]
fn an_arrow_that_does_not_fit_parts_as_in_browsers() {
    let Some(library) = library("fira-code") else {
        return;
    };
    // Fira Code draws both characters of "->" otherwise when they stand together.
    let text: Vec<u16> = "foo->bar a/=b".encode_utf16().collect();
    let broken = lines(&library, "fira-code", &text, 45.0, WRAP_WORD);
    let ranges: Vec<_> = broken.iter().map(|line| line.text).collect();
    assert_eq!(ranges, [(0, 4), (4, 9), (9, 13)]);
    let [whole] = &lines(&library, "fira-code", &text, 5000.0, WRAP_WORD)[..] else {
        panic!("the whole word fits")
    };
    assert_ne!(broken[0].glyphs[3].0, whole.glyphs[3].0, "a plain hyphen");
    assert_ne!(broken[1].glyphs[0].0, whole.glyphs[4].0, "a plain sign");
}

/// Fira Code joins "/=" and the arrow "-<<"; Inter and "-=" in Fira Code do not join.
#[test]
fn word_wrap_keeps_signs_whole_that_the_font_joins() {
    let Some(fira) = library("fira-code") else {
        return;
    };
    let inter = library("inter").unwrap();
    for (library, key, sign, whole) in [
        (&fira, "fira-code", "/=", true),
        (&fira, "fira-code", "-<<", true),
        (&fira, "fira-code", "-=", false),
        (&inter, "inter", "/=", false),
    ] {
        let text: Vec<u16> = format!("foobar a{sign}b ")
            .repeat(2)
            .encode_utf16()
            .collect();
        // Whether some width that has room for the word "a/=b" parts it, and "a/=b" in a line for two of its letters.
        let parts = |widths: std::ops::Range<u8>, wrap: u8| {
            widths.into_iter().any(|width| {
                lines(library, key, &text, f32::from(width), wrap)
                    .iter()
                    .any(|line| line.text.0 == 9)
            })
        };
        assert_eq!(parts(50..110, WRAP_WORD), !whole, "{key} {sign}");
        assert!(parts(50..110, WRAP_CHARACTER), "{key} {sign}");
        assert!(
            parts(20..24, WRAP_WORD),
            "{key} {sign}: wider than its line"
        );
    }
}
