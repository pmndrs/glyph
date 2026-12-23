//! Text that runs down, compared with HarfBuzz: how far each glyph moves the pen and where it hangs
//! from, for every glyph of a font, then generated texts.
//!
//! `GLYPH_VM_FACES` names a file with a font on each line, as `path` or `path#face`, after a tab if
//! something comes before it. `GLYPH_VM_CASES` and `GLYPH_VM_SEED` set the texts of each.

mod support;

use pmndrs_glyph_harfbuzz_oracle as hb;
use pmndrs_glyph_shaper_vm::program;
use read_fonts::types::Tag;
use read_fonts::{FontRef, TableProvider};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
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

#[derive(Default)]
struct Found {
    glyphs: usize,
    texts: usize,
    /// Texts HarfBuzz forms other glyphs for, which say nothing of where they go.
    others: usize,
    wrong: Vec<String>,
}

fn check(data: &[u8], index: u32, seed: u64, cases: usize) -> Result<Found, String> {
    let font = FontRef::from_index(data, index).map_err(|e| e.to_string())?;
    let compiled = load_program(&font)?;
    let reference = hb::Font::new(data, index)?;
    let mut found = Found::default();
    let count = font.maxp().map_err(|e| e.to_string())?.num_glyphs();
    for glyph in 0..count {
        found.glyphs += 1;
        let expected = reference.vertical_metrics(glyph as u32);
        let actual = compiled.vertical_metrics(glyph).unwrap_or_default();
        if expected != actual {
            found.wrong.push(format!(
                "glyph {glyph}: expected {expected:?}, actual {actual:?}"
            ));
        }
    }
    // HarfBuzz would shape by these, or change advances.
    let shapes_otherwise = [b"morx", b"mort", b"kerx", b"trak"]
        .iter()
        .any(|tag| font.table_data(Tag::new(tag)).is_some());
    if shapes_otherwise {
        return Ok(found);
    }
    let inventory = Inventory::new(&font);
    if inventory.scripts.is_empty() {
        return Ok(found);
    }
    let mut rng = Rng(seed);
    let mut run = program::Run::default();
    for case in 0..cases {
        let mut r = inventory.request(&mut rng);
        r.direction = 2 + (case % 4 == 3) as u8;
        let Some(plan) = program_plan(&compiled, &r) else {
            continue;
        };
        program::shape(
            &compiled,
            &plan,
            &program_text(&r, &ranges(&r), 0),
            &mut run,
        )
        .map_err(|e| e.to_string())?;
        let actual = program_shaped(&run);
        let expected = harfbuzz(&reference, &r);
        found.texts += 1;
        let ids = expected.iter().map(|g| (g.id, g.cluster));
        if !ids.eq(actual.glyphs.iter().map(|g| (g.id, g.cluster))) {
            found.others += 1;
            continue;
        }
        let places = expected.iter().map(|g| (g.advance, g.offset));
        if !places.eq(actual.glyphs.iter().map(|g| (g.advance, g.offset))) {
            let text = String::from_utf16_lossy(&r.text);
            found.wrong.push(format!(
                "text {text:?}, {r:?}\nexpected {expected:?}\nactual {:?}",
                actual.glyphs
            ));
        }
    }
    Ok(found)
}

#[test]
fn places_glyphs_like_harfbuzz() {
    let faces: Vec<String> = match std::env::var("GLYPH_VM_FACES") {
        Ok(list) => {
            let list = std::fs::read_to_string(list).expect("a list of fonts");
            let path = |line: &str| line.rsplit('\t').next().unwrap_or_default().to_owned();
            list.lines().map(path).collect()
        }
        Err(_) => FIXTURES
            .iter()
            .map(|name| repository(&format!("benches/fixtures/fonts/{name}")))
            .collect(),
    };
    let (seed, cases) = (
        number("GLYPH_VM_SEED", 1),
        number("GLYPH_VM_CASES", 100) as usize,
    );
    let (next, total) = (AtomicUsize::new(0), Mutex::new([0; 5]));
    let work = || {
        while let Some(face) = faces.get(next.fetch_add(1, Ordering::Relaxed)) {
            let (path, index) = match face.rsplit_once('#') {
                Some((path, index)) => (path, index.parse().unwrap_or(0)),
                None => (&face[..], 0),
            };
            let checked = std::fs::read(path)
                .map_err(|e| e.to_string())
                .and_then(|data| check(&data, index, seed, cases));
            let mut total = total.lock().unwrap();
            match checked {
                Err(why) => {
                    total[0] += 1;
                    println!("REFUSED {face}: {why}");
                }
                Ok(found) => {
                    let numbers = [
                        0,
                        found.glyphs,
                        found.texts,
                        found.others,
                        !found.wrong.is_empty() as usize,
                    ];
                    for (total, n) in total.iter_mut().zip(numbers) {
                        *total += n;
                    }
                    if let Some(first) = found.wrong.first() {
                        println!("WRONG {face}: {} places, {first}", found.wrong.len());
                    }
                }
            }
        }
    };
    std::thread::scope(|scope| {
        for _ in 0..2 {
            scope.spawn(work);
        }
    });
    let [refused, glyphs, texts, others, wrong] = *total.lock().unwrap();
    println!(
        "{} fonts, {refused} refused, {wrong} wrong; {glyphs} glyphs, {texts} texts, {others} of \
         them with other glyphs",
        faces.len()
    );
    assert_eq!(wrong, 0, "fonts that place glyphs otherwise");
    assert!(texts > 0, "nothing was shaped");
}
