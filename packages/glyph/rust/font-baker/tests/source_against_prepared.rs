//! What a prepared font shapes against the font it was made from, by the same compiler and machine. `shaping.rs`
//! compares a few requests with HarfBuzz; this makes up texts, so a rule the subsetter loses shows when no request
//! has it. A rule may be lost only with an error, which the Node bake answers by keeping the whole font.

#![cfg(feature = "subsetting")]

use std::collections::BTreeMap;
use std::path::Path;

use pmndrs_glyph_font_baker::{BakeError, FontSelectionV0, UnicodeRangeV0, prepare_font};
use pmndrs_glyph_shaper_vm::compiler::{self, program::compile};
use pmndrs_glyph_shaper_vm::program::{self, Direction, Plan, Program, Run, Text};
use skrifa::MetadataProvider;
use write_fonts::{FontBuilder, read::FontRef, types::Tag};

type Placed = Vec<(u32, u32, [i32; 4])>;

fn read(path: &str) -> Vec<u8> {
    let repository = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../..");
    std::fs::read(repository.join(path)).expect("font")
}

fn program(font: &[u8]) -> Program {
    let font = compiler::FontRef::new(font).expect("font");
    Program::new(&compile(&font, Default::default()).expect("program")).expect("loaded")
}

fn prepare(source: &[u8], ranges: &[(u32, u32)]) -> Result<Vec<u8>, BakeError> {
    let range = |&(start, end): &(u32, u32)| UnicodeRangeV0 { start, end };
    let selection = FontSelectionV0 {
        format_version: 0,
        font_face_index: 0,
        unicode_ranges: ranges.iter().map(range).collect(),
        layout_features: None,
    };
    prepare_font(source, selection).map(|prepared| prepared.bytes)
}

/// Glyph, cluster, advance and offset of each glyph.
fn shape(program: &Program, script: &[u8; 4], text: &str) -> Placed {
    let direction = match script {
        b"Arab" => Direction::RightToLeft,
        _ => Direction::LeftToRight,
    };
    let script = u32::from_be_bytes(*script);
    let plan = Plan::new(program, direction, script, b"", &[]).expect("steps for the script");
    let units: Vec<u16> = text.encode_utf16().collect();
    let text = Text {
        units: [&units, &[]],
        first_cluster: 0,
        starts: &[],
        around: [&[], &[]],
        ranges: &[],
        flags: 0,
        level: 0,
    };
    let mut run = Run::default();
    program::shape(program, &plan, &text, &mut run).expect("shapes");
    let glyphs = run.glyphs().iter().zip(run.positions());
    let place = |(g, p): (&program::Glyph, &program::Position)| {
        let place = [p.x_advance, p.y_advance, p.x_offset, p.y_offset];
        (u32::from(g.glyph()), g.cluster, place)
    };
    glyphs.map(place).collect()
}

/// Each character alone, then texts of two to seven neighbours, the same in every run. A character the font lacks is
/// left out: shaping makes some of others, which a subset does not keep.
fn texts(font: &[u8], ranges: &[(u32, u32)]) -> Vec<String> {
    let charmap = FontRef::new(font).expect("font").charmap();
    let kept = ranges.iter().flat_map(|&(start, end)| start..=end);
    let kept: Vec<char> = kept
        .filter_map(char::from_u32)
        .filter(|&c| charmap.map(c).is_some())
        .collect();
    let mut state = 1_u32;
    let mut next = |below: usize| {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (state >> 8) as usize % below
    };
    let mut texts: Vec<String> = kept.iter().map(|c| c.to_string()).collect();
    for _ in 0..4_000 {
        let near = next(kept.len());
        let mut letter = |_| match next(6) {
            0 => ' ',
            _ => kept[(near + next(40)) % kept.len()],
        };
        texts.push((0..2 + near % 6).map(&mut letter).collect());
    }
    texts
}

/// The first text that differs. A subset has numbers of its own, each for one glyph of the source.
fn difference(
    source: &[u8],
    prepared: &[u8],
    script: &[u8; 4],
    texts: &[String],
) -> Option<String> {
    let (source, prepared) = (program(source), program(prepared));
    let mut original = BTreeMap::new();
    texts.iter().find_map(|text| {
        let expected = shape(&source, script, text);
        let mut actual = shape(&prepared, script, text);
        for (a, e) in actual.iter_mut().zip(&expected) {
            a.0 = *original.entry(a.0).or_insert(e.0);
        }
        (actual != expected).then(|| format!("{text:?} is {actual:?}, not {expected:?}"))
    })
}

/// A font, its script, and the ranges a subset has.
type Case = (&'static str, &'static [u8; 4], &'static [(u32, u32)]);

const FULL: &[(u32, u32)] = &[(0, 0x10_ffff)];
const LATIN: &[(u32, u32)] = &[(0x20, 0x7e), (0xa1, 0x17f), (0x25cc, 0x25cc)];

#[test]
fn a_prepared_font_shapes_as_its_source() {
    let cases: [Case; 9] = [
        (
            "amiri-1.002/Amiri-Regular.ttf",
            b"Arab",
            &[(0x20, 0x20), (0x600, 0x6ff), (0x25cc, 0x25cc)],
        ),
        (
            "dancing-script-3.000/DancingScript-Regular.otf",
            b"Latn",
            LATIN,
        ),
        (
            "dot-gothic-16/DotGothic16-Regular.ttf",
            b"Kana",
            &[(0x20, 0x20), (0x3041, 0x3096), (0x309b, 0x30ff)],
        ),
        (
            "font-awesome-free-6.7.2/fa-solid-900.ttf",
            b"Latn",
            &[(0x20, 0x7e), (0xf000, 0xf2ff)],
        ),
        ("inter-v4.1/Inter-Regular.ttf", b"Latn", LATIN),
        (
            "noto-sans-cjk-2.004/NotoSansCJKjp-Regular.otf",
            b"Hang",
            &[(0x20, 0x20), (0xac00, 0xadff)],
        ),
        (
            "noto-sans-cjk-2.004/NotoSansCJKjp-Regular.otf",
            b"Hani",
            &[(0x20, 0x20), (0x3000, 0x3029), (0x4e00, 0x4fff)],
        ),
        (
            "noto-sans-devanagari/NotoSansDevanagari.ttf",
            b"Deva",
            &[
                (0x20, 0x20),
                (0x900, 0x97f),
                (0x200c, 0x200d),
                (0x25cc, 0x25cc),
            ],
        ),
        (
            "source-serif-4.005/SourceSerif4-Regular.ttf",
            b"Latn",
            LATIN,
        ),
    ];
    let mut wrong = Vec::new();
    for (font, script, ranges) in cases {
        let source = read(&format!("benches/fixtures/fonts/{font}"));
        let texts = texts(&source, ranges);
        for selection in [ranges, FULL] {
            // Preparing the whole of the 16 MB font takes longer than all the others; `shaping.rs` does it.
            if selection == FULL && source.len() > 4_000_000 {
                continue;
            }
            let prepared = prepare(&source, selection).expect("prepared font");
            let found = difference(&source, &prepared, script, &texts);
            wrong.extend(found.map(|found| format!("{font}, {selection:x?}: {found}")));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// Each font has one rule that skera 0.5.1 loses. `lost-layout-rules.md` tells of them.
#[test]
fn a_rule_is_kept_or_the_font_refused() {
    let cases = [
        ("cursive-null-record", "AC", true),
        ("context-class-past-sets", "A", true),
        ("chain-class-past-sets", "A", true),
        ("value-dangling-variation", "A", true),
        ("anchor-dangling-variation", "AC", true),
        ("single-pos-long-coverage", "A", false),
    ];
    for (name, text, is_kept) in cases {
        let source = read(&format!(
            ".agents/docs/planning/lost-layout-rules/{name}.ttf"
        ));
        let prepared = prepare(&source, &[(0x20, 0x7e)]);
        assert_eq!(prepared.is_ok(), is_kept, "{name}");
        if let Ok(prepared) = prepared {
            assert_eq!(
                difference(&source, &prepared, b"Latn", &[text.into()]),
                None,
                "{name}"
            );
        }
    }
}

/// A table with an offset that points nowhere is no empty table, whether planning or writing the subset finds it.
#[test]
fn a_font_with_a_table_that_cannot_be_read_is_refused() {
    let font = read(".agents/docs/planning/lost-layout-rules/cursive-null-record.ttf");
    let font = FontRef::new(&font).expect("font");
    // Version 1.0 with a class definition at 12, which makes glyph 1 a base. The list of carets is past the end.
    let gdef = [1, 0, 12, 0, 0xfff0, 0, 1, 1, 1, 1].to_vec();
    let rules = |tag: [u16; 2]| {
        [
            &[1, 0, 10, 30, 44][..],       // version, ScriptList, FeatureList, LookupList
            &[1, 0x4446, 0x4c54, 8, 4, 0], // DFLT and its default language system
            &[0, 0xffff, 1, 0],            // which has feature 0
            &[1, tag[0], tag[1], 8, 0, 1, 0], // which has lookup 0
            &[1, 0xfff0],                  // which is past the end
        ]
        .concat()
    };
    for (tag, words) in [
        (b"GDEF", gdef),
        (b"GSUB", rules([0x6363, 0x6d70])),
        (b"GPOS", rules([0x6b65, 0x726e])),
    ] {
        let table: Vec<u8> = words
            .iter()
            .flat_map(|word: &u16| word.to_be_bytes())
            .collect();
        let mut builder = FontBuilder::new();
        builder.add_raw(Tag::new(tag), table);
        let source = builder.copy_missing_tables(font.clone()).build();
        for ranges in [&[(0x20, 0x7e)][..], FULL] {
            assert!(prepare(&source, ranges).is_err(), "{:?}", Tag::new(tag));
        }
    }
}

/// Some old fonts call `"` a mark. HarfBuzz knows their GDEF by its length and those of GSUB and GPOS, and leaves it
/// out; no subset has these lengths. The lengths are those of Times New Roman Italic, the rules are none.
#[test]
fn a_gdef_known_to_be_wrong_is_left_out() {
    let font = read(".agents/docs/planning/lost-layout-rules/cursive-null-record.ttf");
    let font = FontRef::new(&font).expect("font");
    let quote = font.charmap().map('"').expect("glyph").to_u32() as u16;
    // Version 1.0 with a class definition at 12: format 2, one range, class 3.
    let marks = [1, 0, 12, 0, 0, 0, 2, 1, quote, quote, 3];
    let mut builder = FontBuilder::new();
    for (tag, words, length) in [
        (b"GDEF", &marks[..], 490),
        (b"GSUB", &[1], 3046),
        (b"GPOS", &[1], 41638),
    ] {
        let mut table: Vec<u8> = words.iter().flat_map(|word| word.to_be_bytes()).collect();
        table.resize(length, 0);
        builder.add_raw(Tag::new(tag), table);
    }
    let source = builder.copy_missing_tables(font).build();
    for ranges in [&[(0x20, 0x7e)][..], FULL] {
        let prepared = prepare(&source, ranges).expect("prepared font");
        assert_eq!(
            difference(&source, &prepared, b"Latn", &["A\"B".into()]),
            None
        );
    }
}
