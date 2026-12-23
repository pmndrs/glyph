//! The shaping program against the same judge as the VM: `support` generates and compares, this
//! only supplies the other shaper.

mod support;

use pmndrs_glyph_shaper_vm::{compiler, program};
use read_fonts::FontRef;
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::{env, fs};
use support::*;

const OPTIONS: compiler::Options = compiler::Options {
    extents: true,
    vertical: true,
    variations: false,
};

fn load(font: &FontRef) -> Result<program::Program, String> {
    let words = compiler::compile(font, OPTIONS).map_err(|e| e.to_string())?;
    let bytes = compiler::program::lower(&words).map_err(|e| e.to_string())?;
    program::Program::new(&bytes).ok_or("the program does not load".into())
}

fn plan(font: &program::Program, r: &Request) -> Option<program::Plan> {
    use program::Direction::*;
    let features: Vec<_> = r
        .features
        .iter()
        .map(|(tag, value, start, end)| program::Feature {
            tag: u32::from_be_bytes(*tag),
            value: *value,
            start: *start,
            end: *end,
        })
        .collect();
    let direction = [LeftToRight, RightToLeft, TopToBottom, BottomToTop][r.direction as usize];
    let languages: Vec<u32> = r
        .language
        .iter()
        .map(|t| u32::from_be_bytes(t.to_be_bytes()))
        .collect();
    program::Plan::new(
        font,
        direction,
        u32::from_be_bytes(r.script),
        &languages,
        &features,
    )
}

fn text(r: &Request, gap: usize) -> program::Text<'_> {
    let gap = gap.clamp(r.item.start, r.item.end);
    program::Text {
        units: [&r.text[r.item.start..gap], &r.text[gap..r.item.end]],
        first_cluster: r.item.start as u32,
        continues: r.item.start > 0,
        flags: r.flags,
        level: r.level,
    }
}

fn shaped(run: &program::Run) -> Shaped {
    let glyphs = run.glyphs().iter().zip(run.positions());
    Shaped {
        // Fonts with a `kern` table are refused.
        kern_flagged: None,
        glyphs: glyphs
            .map(|(glyph, position)| Glyph {
                id: glyph.glyph() as u32,
                cluster: glyph.cluster,
                flags: glyph.flags() as u32,
                advance: (position.x_advance, position.y_advance),
                offset: (position.x_offset, position.y_offset),
            })
            .collect(),
    }
}

/// Refused requests by script, which are not compared.
type Refused = BTreeMap<String, usize>;

fn fuzz_program(
    data: &[u8],
    seed: u64,
    cases: usize,
    extra: &[Request],
) -> Result<(Tally, Refused), String> {
    let font = FontRef::new(data).map_err(|e| e.to_string())?;
    let compiled = load(&font)?;
    let reference = harfrust::ShaperData::new(&font);
    let mut inventory = Inventory::new(&font);
    inventory.vertical = true;
    let refused = Mutex::new(Refused::new());
    thread_local!(static RUN: std::cell::RefCell<program::Run> = Default::default());
    let tally = run(&inventory, seed, cases, extra, |r, _, gap| {
        let expected = harfrust(&reference.shaper(&font).build(), r);
        let Some(plan) = plan(&compiled, r) else {
            let script = String::from_utf8_lossy(&r.script).into_owned();
            *refused.lock().unwrap().entry(script).or_default() += 1;
            let same = Shaped {
                glyphs: expected.glyphs.clone(),
                ..expected
            };
            return (expected, same);
        };
        RUN.with_borrow_mut(|run| {
            program::shape(&compiled, &plan, &text(r, gap), run);
            (expected, shaped(run))
        })
    })?;
    Ok((tally, refused.into_inner().unwrap()))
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
