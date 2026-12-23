//! Text that runs down, compared with HarfBuzz: how far each glyph moves the pen and where it hangs
//! from, for every glyph of a font, then generated texts.
//!
//! `GLYPH_VM_FACES` names a file with a font on each line, as `path` or `path#face`, after a tab if
//! something comes before it. `GLYPH_VM_CASES` and `GLYPH_VM_SEED` set the texts of each, and with
//! `GLYPH_VM_ACROSS` they run across instead.

#[path = "support/judge.rs"]
mod judge;
mod support;

use judge::*;
use pmndrs_glyph_harfbuzz_oracle as hb;
use pmndrs_glyph_shaper_vm::program;
use read_fonts::{FontRef, TableProvider};
use support::*;

/// Fonts that say where glyphs go in vertical text in different ways: not at all, with and without
/// outlines in quadratic curves, and with a table for origins.
const FIXTURES: &[&str] = &[
    "inter-v4.1/Inter-Regular.ttf",
    "amiri-1.002/Amiri-Regular.ttf",
    "dancing-script-3.000/DancingScript-Regular.otf",
    "dot-gothic-16/DotGothic16-Regular.ttf",
    "font-awesome-free-6.7.2/fa-solid-900.ttf",
    "fredoka-issue-216/Fredoka-Regular.ttf",
    "noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf",
];

fn check(data: &[u8], index: u32, seed: u64, cases: usize) -> Result<Counts, String> {
    let font = FontRef::from_index(data, index).map_err(|e| e.to_string())?;
    let compiled = load_program(&font)?;
    // HarfBuzz would shape by Apple's tables first.
    let without: Vec<_> = APPLE_TABLES.iter().map(|tag| (**tag, &[][..])).collect();
    let data = with_tables(&font, &without);
    let reference = hb::Font::new(&data, 0)?;
    let mut found = Counts::default();
    let count = font.maxp().map_err(|e| e.to_string())?.num_glyphs();
    for glyph in 0..count {
        let expected = reference.vertical_metrics(glyph as u32);
        let actual = compiled.vertical_metrics(glyph).unwrap_or_default();
        found.count("glyphs");
        if expected != actual {
            found.count("glyphs wrong");
            found.wrong.push(format!(
                "glyph {glyph}: expected {expected:?}, actual {actual:?}"
            ));
        }
    }
    let inventory = Inventory::new(&font);
    if inventory.scripts.is_empty() {
        found.count("fonts without characters");
        return Ok(found);
    }
    let mut rng = Rng(seed);
    let mut run = program::Run::default();
    let is_across = std::env::var_os("GLYPH_VM_ACROSS").is_some();
    for case in 0..cases {
        let mut r = inventory.request(&mut rng);
        if !is_across {
            r.direction = 2 + (case % 2) as u8;
        }
        compare_text(&font, &compiled, &reference, &r, &mut run, &mut found);
    }
    Ok(found)
}

#[test]
fn places_glyphs_like_harfbuzz() {
    let (faces, is_list) = listed(FIXTURES);
    let seed = number("GLYPH_VM_SEED", 1);
    let cases = number("GLYPH_VM_CASES", 100) as usize;
    let total = check_all(&faces, is_list, |data, index| {
        check(data, index, seed, cases)
    });
    total.print();
    assert_eq!(
        total.of("fonts wrong"),
        0,
        "fonts that place glyphs otherwise"
    );
    let is_across = std::env::var_os("GLYPH_VM_ACROSS").is_some();
    let ways = if is_across { &WAYS[..2] } else { &WAYS[2..] };
    assert!(ways.iter().all(|way| total.of(&format!("texts {way}")) > 0));
}
