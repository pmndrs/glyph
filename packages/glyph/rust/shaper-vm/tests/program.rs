//! The shaping program against the same judge as the VM: `support` generates and compares, this
//! only supplies the other shaper.

mod support;

use pmndrs_glyph_shaper_vm::program;
use read_fonts::FontRef;
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::{env, fs};
use support::*;

/// Refused requests by script, which are not compared.
type Refused = BTreeMap<String, usize>;

/// Among them, cases the reference decides by glyphs that are no longer there. To see whether a
/// kern subtable matters to a run it searches its whole array, past the end that ligatures and
/// deletions have moved; what it finds there makes it mark every glyph unsafe to concatenate.
/// These are compared with those marks added, and counted.
const STALE: &str = "stale kern glyphs";

/// More of them than this, by thousand cases, would hide kern subtables that are really missed.
const MOST_STALE: usize = 1;

fn is_stale(expected: &Shaped, actual: &mut Shaped, flags: u32) -> bool {
    const WANT_CONCAT: u32 = 0x40;
    let is = (expected.kern_flagged, actual.kern_flagged) == (Some(true), Some(false));
    if is {
        actual.kern_flagged = Some(true);
        if flags & WANT_CONCAT != 0 {
            // It kerns too, and marks beyond pairs where it passes over marks.
            for (actual, expected) in actual.glyphs.iter_mut().zip(&expected.glyphs) {
                actual.flags |= 2 | expected.flags & 4;
            }
        }
    }
    is
}

fn fuzz_program(
    data: &[u8],
    seed: u64,
    cases: usize,
    extra: &[Request],
) -> Result<(Tally, Refused), String> {
    // The first font of a collection stands for the others.
    let font = FontRef::from_index(data, 0).map_err(|e| e.to_string())?;
    let compiled = load_program(&font)?;
    let reference = harfrust::ShaperData::new(&font);
    let mut inventory = Inventory::new(&font);
    inventory.vertical = true;
    let refused = Mutex::new(Refused::new());
    thread_local!(static RUN: std::cell::RefCell<program::Run> = Default::default());
    let tally = run(&inventory, seed, cases, extra, |r, _, gap| {
        let expected = harfrust(&reference.shaper(&font).build(), r);
        let Some(plan) = program_plan(&compiled, r) else {
            let script = String::from_utf8_lossy(&r.script).into_owned();
            *refused.lock().unwrap().entry(script).or_default() += 1;
            let same = Shaped {
                glyphs: expected.glyphs.clone(),
                ..expected
            };
            return (expected, same);
        };
        RUN.with_borrow_mut(|run| {
            program::shape(&compiled, &plan, &program_text(r, gap), run);
            let mut actual = program_shaped(run);
            if is_stale(&expected, &mut actual, r.flags) {
                *refused.lock().unwrap().entry(STALE.into()).or_default() += 1;
            }
            (expected, actual)
        })
    })?;
    let refused = refused.into_inner().unwrap();
    let stale = refused.get(STALE).copied().unwrap_or_default();
    assert!(
        stale <= tally.cases * MOST_STALE / 1000 + 1,
        "{stale} stale"
    );
    Ok((tally, refused))
}

/// Long lines of what people type, punctuation and digits first: the judge's own texts are short
/// and spread over all characters, so they seldom run many rules in one pass.
fn typed(seed: u64, count: usize) -> Vec<Request> {
    const PIECES: &[&str] = &[
        "->",
        "-->",
        "<-",
        "<->",
        "=>",
        "->>",
        "x",
        "X",
        "*",
        "2x3",
        "10:30",
        "(A)",
        "a(b)",
        "A-B",
        "a-b",
        "[X]",
        "{Y}",
        "1/2",
        "12\u{2044}345",
        "@A",
        "A@",
        "+",
        "-",
        "=",
        ":",
        "::",
        "!=",
        "<=",
        "...",
        "\"",
        "'",
        "\u{2019}",
        "e\u{301}",
        "A\u{30A}\u{323}",
        "fi",
        "ffl",
        "AVATAR",
        "To",
        "Wa",
        " ",
        " ",
        " ",
        "the",
        "Quick",
        "9",
        "0",
        "#1",
        "\u{200D}",
        "\u{AD}",
        "\u{2013}",
        "&",
        "|",
        "_",
        "i\u{308}",
        "\u{25CC}\u{301}",
        "\u{1D400}",
        "\u{FE0F}",
        "/",
        "\\",
        "S/M",
        "T:",
        "\u{B7}",
        "\u{2022}A",
    ];
    let mut rng = Rng(seed);
    (0..count)
        .map(|i| {
            let mut line = String::new();
            for _ in 0..1 + rng.below(if i % 8 == 0 { 900 } else { 40 }) {
                line.push_str(rng.pick(PIECES));
            }
            let mut request = Request::new(&line, *rng.pick(&[0, 0, 0, 1, 2, 3]), b"Latn");
            request.level = rng.below(4) as u8;
            if rng.chance(40) {
                let tags = [
                    *b"frac", *b"dlig", *b"case", *b"ss03", *b"calt", *b"kern", *b"tnum", *b"ordn",
                    *b"aalt",
                ];
                request
                    .features
                    .push((*rng.pick(&tags), rng.below(3) as u32, 0, u32::MAX));
            }
            request
        })
        .collect()
}

#[test]
fn inter_typed() {
    let path = repository("benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
    let lines = typed(
        number("GLYPH_VM_SEED", 1),
        number("GLYPH_VM_CASES", 60_000) as usize / 10,
    );
    let (tally, _) = fuzz_program(&fs::read(path).unwrap(), 1, 0, &lines).unwrap();
    println!(
        "typed: {} cases, {} glyphs, {:?}",
        tally.cases, tally.glyphs, tally.classes
    );
    assert!(
        tally.first.is_none(),
        "{} differ: {}",
        tally.mismatches(),
        tally.first.unwrap()
    );
}

#[test]
fn inter() {
    let path = repository("benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
    let cases = number("GLYPH_VM_CASES", 60_000) as usize;
    let seed = number("GLYPH_VM_SEED", 1);
    let (tally, refused) = fuzz_program(
        &fs::read(path).unwrap(),
        seed,
        cases,
        &corpus("inter-regular"),
    )
    .unwrap();
    println!(
        "inter: {} cases, {} glyphs, {:?}, refused {refused:?}",
        tally.cases, tally.glyphs, tally.classes
    );
    if let Some(first) = &tally.first {
        panic!("{} of {} differ: {first}", tally.mismatches(), tally.cases);
    }
}

#[test]
fn amiri() {
    let path = repository("benches/fixtures/fonts/amiri-1.002/Amiri-Regular.ttf");
    let cases = number("GLYPH_VM_CASES", 60_000) as usize;
    let seed = number("GLYPH_VM_SEED", 1);
    let texts = corpus("amiri-regular");
    let (tally, refused) = fuzz_program(&fs::read(path).unwrap(), seed, cases, &texts).unwrap();
    println!(
        "amiri: {} cases, {} glyphs, {:?}, refused {refused:?}",
        tally.cases, tally.glyphs, tally.classes
    );
    if let Some(first) = &tally.first {
        panic!("{} of {} differ: {first}", tally.mismatches(), tally.cases);
    }
}

/// Shapes `GLYPH_VM_FONTS`, printing which fonts and scripts are refused.
#[test]
fn other_fonts() {
    let Ok(paths) = env::var("GLYPH_VM_FONTS") else {
        return;
    };
    let mut failed = 0;
    for path in paths.split(':') {
        let name = path.rsplit('/').next().unwrap();
        match fuzz_program(
            &fs::read(path).unwrap(),
            number("GLYPH_VM_SEED", 1),
            number("GLYPH_VM_CASES", 6_000) as usize,
            &[],
        ) {
            Ok((tally, refused)) => {
                println!(
                    "{name}: {} cases, {:?}, refused {refused:?}",
                    tally.cases, tally.classes
                );
                if let Some(first) = tally.first {
                    failed += 1;
                    if failed <= number("GLYPH_VM_SHOW", 3) {
                        println!("{first}");
                    }
                }
            }
            Err(reason) => println!("{name}: REFUSED {reason}"),
        }
    }
    assert_eq!(failed, 0);
}
