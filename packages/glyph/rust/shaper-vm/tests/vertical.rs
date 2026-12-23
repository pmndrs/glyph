//! Text that runs down, compared with HarfBuzz: how far each glyph moves the pen and where it hangs
//! from, for every glyph of a font, then generated texts.
//!
//! `GLYPH_VM_FACES` names a file with a font on each line, as `path` or `path#face`, after a tab if
//! something comes before it. `GLYPH_VM_CASES` and `GLYPH_VM_SEED` set the texts of each, and with
//! `GLYPH_VM_ACROSS` they run across instead.

mod support;

use pmndrs_glyph_harfbuzz_oracle as hb;
use pmndrs_glyph_shaper_vm::program;
use read_fonts::{FontRef, TableProvider};
use std::collections::BTreeMap;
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

/// What came of each font, glyph and text.
#[derive(Default)]
struct Tally {
    counts: BTreeMap<String, usize>,
    wrong: Vec<String>,
}

impl Tally {
    fn count(&mut self, what: impl Into<String>) {
        *self.counts.entry(what.into()).or_default() += 1;
    }
}

fn check(data: &[u8], index: u32, seed: u64, cases: usize) -> Result<Tally, String> {
    let font = FontRef::from_index(data, index).map_err(|e| e.to_string())?;
    let compiled = load_program(&font)?;
    let reference = hb::Font::new(data, index)?;
    let mut found = Tally::default();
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
    let is_moved = moves_default(&font);
    let mut rng = Rng(seed);
    let mut run = program::Run::default();
    let is_across = std::env::var_os("GLYPH_VM_ACROSS").is_some();
    for case in 0..cases {
        let mut r = inventory.request(&mut rng);
        if !is_across {
            r.direction = 2 + (case % 2) as u8;
        }
        let way = ["to the right", "to the left", "down", "up"][usize::from(r.direction)];
        let Some(plan) = program_plan(&compiled, &r) else {
            match refusal_of(&font, &r) {
                Ok(why) => found.count(format!("texts left out: {why}")),
                Err(why) => {
                    found.count(format!("texts wrong, {way}: {why}"));
                    found.wrong.push(format!("{why}: {r:?}"));
                }
            }
            continue;
        };
        let ranges = ranges(&r);
        let text = program_text(&r, &ranges, 0);
        if let Err(why) = program::shape(&compiled, &plan, &text, &mut run) {
            found.count(format!("texts wrong, {way}: {why}"));
            found.wrong.push(format!("{way}, {why}: {r:?}"));
            continue;
        }
        let actual = program_shaped(&run).glyphs;
        found.count(format!("texts {way}"));
        let Some((what, expected)) = differs(&reference, &r, &actual) else {
            continue;
        };
        if what == CIRCLES {
            found.count(format!("texts {way}: {what}"));
            continue;
        }
        if what == "places" && is_moved {
            found.count("texts of fonts HarfBuzz moves off their default place");
            continue;
        }
        found.count(format!("texts wrong, {way}: {what}"));
        let text = String::from_utf16_lossy(&r.text);
        let wrong =
            format!("{way}, {what}: {text:?}, {r:?}\nexpected {expected:?}\nactual {actual:?}");
        found.wrong.push(wrong);
    }
    Ok(found)
}

const CIRCLES: &str = "circles that HarfBuzz leaves out";

/// What a result falls short in. More flags than HarfBuzz sets are right.
fn differs(
    font: &hb::Font,
    r: &Request,
    actual: &[Glyph],
) -> Option<(&'static str, Vec<hb::Glyph>)> {
    let feature = |f: &([u8; 4], u32, u32, u32)| hb::Feature::ranged(f.0, f.1, f.2, f.3);
    let request = hb::Request {
        text: r.text.clone(),
        item: r.item.clone(),
        direction: r.direction,
        script: r.script,
        language: r.language.map(|l| hb::language_of(l.to_be_bytes())),
        features: r.features.iter().map(feature).collect(),
        level: r.level,
        flags: r.flags,
    };
    let glyph = |g: &Glyph| hb::Glyph {
        id: g.id,
        cluster: g.cluster,
        flags: g.flags,
        advance: g.advance,
        offset: g.offset,
    };
    let actual: Vec<_> = actual.iter().map(glyph).collect();
    font.check(&request, &actual).err()?;
    // HarfBuzz takes some syllables for one far away, and leaves their circles out. What it calls
    // unsafe to concatenate depends on them too.
    let mut lenient = actual.clone();
    lenient.iter_mut().for_each(|g| g.flags |= 2);
    let extra = font.check(&request, &lenient);
    if extra.is_ok_and(|extra| extra.circles != 0) {
        return Some((CIRCLES, Vec::new()));
    }
    let expected = font.shape(&request);
    let ids =
        |glyphs: &[hb::Glyph]| -> Vec<_> { glyphs.iter().map(|g| (g.id, g.cluster)).collect() };
    let places =
        |glyphs: &[hb::Glyph]| -> Vec<_> { glyphs.iter().map(|g| (g.advance, g.offset)).collect() };
    let what = if ids(&expected) != ids(&actual) {
        "other glyphs"
    } else if places(&expected) != places(&actual) {
        "places"
    } else {
        "flags"
    };
    Some((what, expected))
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
    let is_list = std::env::var("GLYPH_VM_FACES").is_ok();
    let (seed, cases) = (
        number("GLYPH_VM_SEED", 1),
        number("GLYPH_VM_CASES", 100) as usize,
    );
    let (next, total) = (AtomicUsize::new(0), Mutex::new(Tally::default()));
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
            total.count("fonts");
            let found = match checked {
                Ok(found) => found,
                Err(why) => {
                    println!("REFUSED {face}: {why}");
                    let is_expected = is_list && may_refuse(&why);
                    total.count(format!("fonts refused: {why}"));
                    if !is_expected {
                        total.count("fonts wrong");
                    }
                    continue;
                }
            };
            for (what, n) in found.counts {
                *total.counts.entry(what).or_default() += n;
            }
            if let Some(first) = found.wrong.first() {
                println!("WRONG {face}: {} places, {first}", found.wrong.len());
                total.count("fonts wrong");
            }
        }
    };
    std::thread::scope(|scope| {
        for _ in 0..2 {
            scope.spawn(work);
        }
    });
    let counts = total.into_inner().unwrap().counts;
    for (what, n) in &counts {
        println!("COUNT {n} {what}");
    }
    let count = |what: &str| counts.get(what).copied().unwrap_or(0);
    assert_eq!(count("fonts wrong"), 0, "fonts that place glyphs otherwise");
    assert!(count("texts down") > 0 && count("texts up") > 0);
}
