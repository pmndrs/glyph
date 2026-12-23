//! A line edge that shaping reaches across draws the clusters around it shaped alone. Each still
//! starts where a grapheme does, and every glyph of the edge has to be drawn.
//!
//! `cargo test --release --features oracle --test corrected_edge_graphemes`
#![cfg(feature = "oracle")]

use std::{collections::BTreeSet, fs, path::PathBuf};

use pmndrs_glyph_shaper::engine::oracle::{
    capture::capture,
    fonts::{FontLibrary, font_spec},
    matrix::utf16,
    model::{Layout, Model},
    rng::Rng,
    session::{Route, Session},
};

const PIECES: &[&str] = &[
    "\u{915}\u{94d}\u{937}",
    "\u{928}\u{92e}\u{938}\u{94d}\u{924}\u{947} ",
    "\u{939}\u{93f}\u{928}\u{94d}\u{926}\u{940} ",
    "\u{930}\u{94d}",
    "\u{93f}",
    "\u{94d}",
    "\u{915}",
    " ",
];

/// Where each cluster of `text` that draws a glyph at `width` starts.
fn drawn_clusters(library: &FontLibrary, text: &[u16], width: f32) -> BTreeSet<u32> {
    let mut session = Session::new(library, &[&["devanagari"]]).expect("session");
    let model = Model {
        text: text.to_vec(),
        layout: Layout {
            width,
            ..Layout::default()
        },
        ..Model::default()
    };
    let output = session.step(&model, &[], Route::FULL).expect("layout");
    let cold = capture(&session, &output).expect("capture");
    let starts = cold.u32_rows("cluster.text_start");
    cold.u32_rows("positioned.glyph.cluster")
        .into_iter()
        .inspect(|unit| {
            assert!(
                starts.binary_search(unit).is_ok(),
                "{unit} is inside a grapheme"
            )
        })
        .filter(|start| text[*start as usize] != 0x20)
        .collect()
}

fn devanagari() -> FontLibrary {
    let font = font_spec("devanagari").expect("a font the oracle names");
    let fonts =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../benches/fixtures/fonts");
    let mut library = FontLibrary::default();
    library
        .insert("devanagari", fs::read(fonts.join(font.path)).unwrap())
        .expect("prepare the font");
    library
}

/// Another width that breaks the lines at the same places draws the same glyphs, so each keeps its id.
#[test]
fn the_glyphs_of_a_line_edge_keep_their_ids_when_the_width_changes() {
    let library = devanagari();
    let mut session = Session::new(&library, &[&["devanagari"]]).expect("session");
    let mut ids = Vec::new();
    for width in [40.0, 41.0, 40.0] {
        let model = Model {
            text: utf16("\u{938}\u{94d}\u{924}\u{930} \u{938}\u{94d}\u{924}\u{930}"),
            layout: Layout {
                width,
                ..Layout::default()
            },
            ..Model::default()
        };
        let output = session.step(&model, &[], Route::FULL).expect("layout");
        let layout = capture(&session, &output).expect("capture");
        assert_eq!(layout.u32_rows("positioned.line.glyph_start").len(), 2);
        ids.push(layout.u32_rows("positioned.glyph.stable_id"));
    }
    // Three glyphs a word and the space between them.
    assert_eq!(ids[0].len(), 7);
    assert_eq!(ids[0].iter().collect::<BTreeSet<_>>().len(), 7);
    assert_eq!(ids[1], ids[0]);
    assert_eq!(ids[2], ids[0]);
}

/// A conjunct is one cluster, and what is unsafe inside it says nothing about the break before it.
#[test]
fn a_line_may_break_before_a_conjunct() {
    let library = devanagari();
    let mut session = Session::new(&library, &[&["devanagari"]]).expect("session");
    let model = Model {
        text: utf16("\u{915}\u{915}\u{928}\u{94d}\u{926}\u{940}"),
        layout: Layout {
            width: 30.0,
            wrap: 3,
            ..Layout::default()
        },
        ..Model::default()
    };
    let output = session.step(&model, &[], Route::FULL).expect("layout");
    let layout = capture(&session, &output).expect("capture");
    assert_eq!(layout.u32_rows("flow.fragment.text_start"), [0, 2]);
}

#[test]
fn every_cluster_of_a_corrected_line_edge_is_drawn() {
    let library = devanagari();
    let mut rng = Rng::new(1);
    let mut missing = Vec::new();
    for _ in 0..400 {
        let mut text = String::new();
        for _ in 0..12 {
            text.push_str(rng.pick(PIECES).unwrap());
        }
        let text = utf16(&text);
        let whole = drawn_clusters(&library, &text, 100_000.0);
        for width in [40.0, 60.0, 90.0] {
            for lost in whole.difference(&drawn_clusters(&library, &text, width)) {
                missing.push(format!(
                    "{:?} at {width}: the cluster at unit {lost}",
                    String::from_utf16_lossy(&text)
                ));
            }
        }
    }
    assert!(
        missing.is_empty(),
        "{} clusters are not drawn:\n{}",
        missing.len(),
        missing[..missing.len().min(8)].join("\n")
    );
}
