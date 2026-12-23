//! Exact comparison with HarfRust: glyphs, clusters, advances, offsets and every flag.
//!
//! `GLYPH_VM_CASES` sets the seeded cases per font, `GLYPH_VM_SEED` the seed, and
//! `GLYPH_VM_FONTS` (paths separated by `:`) adds fonts to `other_fonts`.

mod support;

use pmndrs_glyph_shaper_vm::compiler::Options;
use std::{env, fs, path::Path};
use support::*;

const OPTIONS: Options = Options {
    extents: true,
    vertical: true,
    variations: false,
};

fn number(name: &str, default: u64) -> u64 {
    env::var(name).map_or(default, |v| v.parse().expect(name))
}

fn repository(path: &str) -> String {
    format!("{}/../../../../{path}", env!("CARGO_MANIFEST_DIR"))
}

/// The committed shaping cases of a font, in every cluster level and split at every boundary.
fn corpus(name: &str) -> Vec<Request> {
    let path = repository(&format!("benches/fixtures/shaping/{name}/cases.json"));
    let json: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    let defaults = &json["defaults"];
    let mut requests = Vec::new();
    for case in json["cases"].as_array().unwrap() {
        let get = |key: &str| case.get(key).unwrap_or(&defaults[key]);
        let script: [u8; 4] = get("script")
            .as_str()
            .unwrap()
            .as_bytes()
            .try_into()
            .unwrap();
        let direction = (get("direction") == "rtl") as u8;
        let whole = Request::new(case["text"].as_str().unwrap(), direction, &script);
        for level in 0..4 {
            let request = Request {
                level,
                ..whole.clone()
            };
            for at in 1..request.text.len() {
                for item in [0..at, at..request.text.len()] {
                    requests.push(Request {
                        item,
                        ..request.clone()
                    });
                }
            }
            requests.push(request);
        }
    }
    requests
}

fn check(name: &str, path: &str, cases: u64, extra: &[Request]) {
    let data = fs::read(path).unwrap();
    let cases = number("GLYPH_VM_CASES", cases) as usize;
    let tally = fuzz(&data, 0, OPTIONS, number("GLYPH_VM_SEED", 1), cases, extra).unwrap();
    println!(
        "{name}: {} cases, {} glyphs, {:?}",
        tally.cases, tally.glyphs, tally.classes
    );
    if let Some(first) = &tally.first {
        panic!(
            "{name}: {} of {} differ: {first}",
            tally.mismatches(),
            tally.cases
        );
    }
}

#[test]
fn inter() {
    let path = repository("benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
    check("inter", &path, 60_000, &corpus("inter-regular"));
}

#[test]
fn amiri() {
    let path = repository("benches/fixtures/fonts/amiri-1.002/Amiri-Regular.ttf");
    check("amiri", &path, 60_000, &corpus("amiri-regular"));
}

/// Shapes extra fonts, printing one line each; used to sweep fonts that cannot be committed.
#[test]
fn other_fonts() {
    let Ok(paths) = env::var("GLYPH_VM_FONTS") else {
        return;
    };
    let mut failed = 0;
    let (mut fonts, mut cases) = (0, 0);
    for path in paths.split(':') {
        let data = fs::read(path).unwrap();
        let name = Path::new(path).file_name().unwrap().to_string_lossy();
        let count = match read_fonts::FileRef::new(&data) {
            Ok(read_fonts::FileRef::Collection(c)) => c.len(),
            _ => 1,
        };
        for index in 0..count.min(number("GLYPH_VM_FACES", 1) as u32) {
            let budget = number("GLYPH_VM_CASES", 6_000) as usize;
            match fuzz(
                &data,
                index,
                OPTIONS,
                number("GLYPH_VM_SEED", 1),
                budget,
                &[],
            ) {
                Ok(tally) => {
                    fonts += 1;
                    cases += tally.cases;
                    let bad = tally.mismatches();
                    println!(
                        "{name}#{index}: {} cases, {bad} differ {:?}",
                        tally.cases, tally.classes
                    );
                    if let Some(first) = tally.first {
                        failed += 1;
                        if failed <= number("GLYPH_VM_SHOW", 3) {
                            println!("{first}");
                        }
                    }
                }
                Err(error) => println!("{name}#{index}: REFUSED {error}"),
            }
        }
    }
    println!("{fonts} fonts, {cases} cases, {failed} fonts differ");
    assert_eq!(failed, 0);
}

/// Shapes the variable fonts among `GLYPH_VM_FONTS` at seeded instances.
#[cfg(feature = "variations")]
#[test]
fn instances() {
    let Ok(paths) = env::var("GLYPH_VM_FONTS") else {
        return;
    };
    let (mut fonts, mut cases, mut glyphs, mut failed, mut refused) = (0, 0, 0, 0, 0);
    for path in paths.split(':') {
        let data = fs::read(path).unwrap();
        let name = Path::new(path).file_name().unwrap().to_string_lossy();
        let budget = number("GLYPH_VM_CASES", 6_000) as usize;
        match fuzz_instances(&data, 0, number("GLYPH_VM_SEED", 1), budget) {
            Ok(None) => {}
            Ok(Some(tally)) => {
                fonts += 1;
                cases += tally.cases;
                glyphs += tally.glyphs;
                if let Some(first) = &tally.first {
                    failed += 1;
                    println!("{name}: {:?} of {}: {first}", tally.classes, tally.cases);
                }
            }
            Err(reason) => {
                refused += 1;
                println!("{name}: REFUSED {reason}");
            }
        }
    }
    println!("instances: {fonts} fonts, {cases} cases, {glyphs} glyphs, {failed} fonts differ, {refused} refused");
    assert_eq!(failed, 0);
}
