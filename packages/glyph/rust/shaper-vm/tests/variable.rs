//! Variable fonts and vertical text: a program moved along the axes of its font against HarfBuzz
//! at the same place.

#[path = "support/made.rs"]
mod made;
mod support;

use pmndrs_glyph_harfbuzz_oracle as hb;
use pmndrs_glyph_shaper_vm::program::{self, Program, LIBRARY};
use read_fonts::tables::layout::Condition;
use read_fonts::tables::os2::SelectionFlags;
use read_fonts::types::{Fixed, Tag};
use read_fonts::{FontRef, TableProvider};
use std::cell::RefCell;
use std::{env, fs};
use support::*;

type Settings = Vec<(Tag, f32)>;

fn axes(font: &FontRef) -> Vec<(Tag, [Fixed; 3])> {
    let Ok(fvar) = font.fvar() else {
        return Vec::new();
    };
    let axes = fvar.axes().unwrap_or_default().iter();
    axes.map(|a| {
        (
            a.axis_tag(),
            [a.min_value(), a.default_value(), a.max_value()],
        )
    })
    .collect()
}

/// The default position, both ends of every axis at once and one after another, and places in
/// between, now and then past an end, at a repeated axis or at one the font lacks.
fn settings(axes: &[(Tag, [Fixed; 3])], rng: &mut Rng, count: usize) -> Vec<Settings> {
    let at = |side: usize| {
        axes.iter()
            .map(|a| (a.0, a.1[side].to_f32()))
            .collect::<Settings>()
    };
    let mut all = vec![Vec::new(), at(1), at(0), at(2)];
    for axis in axes {
        all.extend([0, 2].map(|side| vec![(axis.0, axis.1[side].to_f32())]));
    }
    for _ in 0..count {
        let mut settings = Settings::new();
        for (tag, range) in axes {
            let [least, _, most] = range.map(|v| v.to_bits() as i64);
            let value = match rng.below(6) {
                0 => continue,
                1 => *rng.pick(range),
                _ => {
                    let span = (most - least).max(1);
                    let place = rng.below(span as usize * 12 / 10 + 1) as i64 - span / 10;
                    Fixed::from_bits((least + place) as i32)
                }
            };
            settings.push((*tag, value.to_f32()));
        }
        if rng.chance(10) {
            settings.push((Tag::new(b"none"), 7.0));
            settings.extend(axes.first().map(|axis| (axis.0, axis.1[2].to_f32())));
        }
        all.push(settings);
    }
    all
}

/// Where settings put a font.
fn place(data: &[u8], face: u32, program: &Program, settings: &Settings) -> Vec<i16> {
    let tag = |tag: &Tag| u32::from_be_bytes(tag.to_be_bytes());
    let ours: Vec<_> = settings.iter().map(|(name, v)| (tag(name), *v)).collect();
    let theirs: Vec<_> = settings
        .iter()
        .map(|(name, v)| (name.to_be_bytes(), *v))
        .collect();
    let expected = hb::Font::new(data, face).unwrap().at(&theirs).coordinates();
    assert_eq!(program.normalize(&ours), expected, "{settings:?}");
    expected
}

/// The last places inside every condition on features and the first ones outside.
fn borders(font: &FontRef, axes: usize, rng: &mut Rng) -> Vec<Vec<i16>> {
    let gsub = font.gsub().ok().and_then(|t| t.feature_variations()?.ok());
    let gpos = font.gpos().ok().and_then(|t| t.feature_variations()?.ok());
    let mut all = Vec::new();
    for table in [gsub, gpos].into_iter().flatten() {
        for record in table.feature_variation_records() {
            let Some(Ok(set)) = record.condition_set(table.offset_data()) else {
                continue;
            };
            for condition in set.conditions().iter().flatten() {
                let Condition::Format1AxisRange(range) = condition else {
                    continue;
                };
                let ends = [
                    range.filter_range_min_value(),
                    range.filter_range_max_value(),
                ];
                for (end, out) in ends.into_iter().zip([-1, 1]) {
                    for step in [0, out] {
                        let mut place = vec![0; axes];
                        if rng.chance(50) {
                            place.fill_with(|| rng.below(0x8001) as u16 as i16);
                        }
                        if let Some(at) = place.get_mut(range.axis_index() as usize) {
                            *at = end.to_bits().saturating_add(step);
                        }
                        all.push(place);
                    }
                }
            }
        }
    }
    all.sort();
    all.dedup();
    all
}

/// The numbers of every glyph and of the font. False if a metric is one off because the exact sum
/// is all but halfway: without `HVAR`, HarfBuzz adds up the points around a glyph in single
/// precision, and what that loses decides the last unit. A step away on the axis they agree again.
fn assert_numbers(font: &FontRef, program: &Program, data: &[u8], index: u32) -> bool {
    let axes = font.fvar().and_then(|t| t.axes()).unwrap().len();
    let mut at = program.coordinates().to_vec();
    at.resize(axes, 0);
    let judge = &hb::Font::new(data, index).unwrap().at_normalized(&at);
    let from_outlines = font.hvar().is_err() || font.vvar().is_err();
    let mut is_same = true;
    // The font may have been given Apple's way to name glyphs that are not there.
    for glyph in 0..font.maxp().unwrap().num_glyphs() {
        let id = glyph as u32;
        let actual = program.metrics(glyph).expect("a glyph");
        let expected = judge.metrics(id);
        let near = |step: i16| {
            let at: Vec<_> = at.iter().map(|v| v.saturating_add(step)).collect();
            let judge = hb::Font::new(data, index).unwrap().at_normalized(&at);
            judge.metrics(id) == actual
        };
        let is_close = || from_outlines && (near(-1) || near(1));
        assert!(
            actual == expected || is_close(),
            "metrics of glyph {glyph} at {at:?}: {actual:?}, not {expected:?}"
        );
        is_same &= actual == expected;
        if let Some(actual) = program.bounds(glyph) {
            let mut expected = judge.extents(id).unwrap_or_default();
            if (actual[0], actual[2]) == (0, 0) {
                // Fonts that only need heights say nothing across.
                (expected[0], expected[2]) = (0, 0);
            }
            assert_eq!(actual, expected, "box of glyph {glyph} at {at:?}");
        }
        let mut expected = judge.carets(id);
        let mut actual: Vec<_> = program.ligature_carets(glyph).collect();
        expected.sort();
        actual.sort();
        assert_eq!(actual, expected, "carets of glyph {glyph} at {at:?}");
    }
    let facts = program.facts();
    let os2 = font.os2().ok();
    let typographic = os2.as_ref().is_some_and(|os2| {
        let asks = SelectionFlags::USE_TYPO_METRICS;
        os2.fs_selection().contains(asks)
    });
    // HarfBuzz gives the typographic ones instead where a font asks for them.
    if !typographic {
        assert_eq!(Some(facts.ascender as i32), judge.metric(*b"hasc"));
        assert_eq!(Some(facts.descender as i32), judge.metric(*b"hdsc"));
        assert_eq!(Some(facts.line_gap as i32), judge.metric(*b"hlgp"));
    }
    let given = |of: fn(&read_fonts::tables::os2::Os2) -> Option<i16>| {
        let height = os2.as_ref().and_then(of);
        height.is_some_and(|height| height > 0)
    };
    if given(|os2| os2.s_cap_height()) {
        assert_eq!(Some(facts.cap_height as i32), judge.metric(*b"cpht"));
    }
    if given(|os2| os2.sx_height()) {
        assert_eq!(Some(facts.x_height as i32), judge.metric(*b"xhgt"));
    }
    is_same
}

struct Outcome {
    positions: usize,
    tally: Tally,
    refused: usize,
    /// Places not shaped at, where a metric is one off by HarfBuzz's own precision.
    close: usize,
    /// Glyphs that lack a flag of HarfBuzz's, and those with one it does not set.
    flagged: [usize; 2],
}

/// Shapes a font at seeded places like HarfBuzz, half of the texts running down or up.
fn sweep(data: &[u8], index: u32, seed: u64, cases: usize) -> Result<Outcome, String> {
    thread_local!(static RUN: RefCell<program::Run> = Default::default());
    let font = FontRef::from_index(data, index).map_err(|e| e.to_string())?;
    let has = |tag| font.table_data(Tag::new(tag)).is_some();
    if has(b"morx") && !has(b"GSUB") || has(b"kerx") && !has(b"GPOS") {
        return Err("shaped by Apple's tables".into());
    }
    if has(b"trak") {
        // HarfBuzz spaces letters by the size, which is for others to do.
        return sweep(&with_tables(&font, &[(*b"trak", &[])]), 0, seed, cases);
    }
    let bytes = lower_program(&font, true)?;
    let mut program = Program::new(LIBRARY, &bytes).map_err(|e| e.to_string())?;
    let mut inventory = Inventory::new(&font);
    inventory.vertical = true;
    let mut rng = Rng(seed);
    let axes = axes(&font);
    let settings = settings(&axes, &mut rng, number("GLYPH_VM_PLACES", 8) as usize);
    let places = settings.iter().map(|s| place(data, index, &program, s));
    let mut places: Vec<_> = places.collect();
    places.extend(borders(&font, axes.len(), &mut rng).into_iter().take(200));
    let mut outcome = Outcome {
        positions: places.len(),
        tally: Tally::default(),
        refused: 0,
        close: 0,
        flagged: [0; 2],
    };
    let counts = std::sync::Mutex::new([0; 3]);
    for (i, place) in places.iter().enumerate() {
        program.set_position(place);
        let judge = hb::Font::new(data, index)?.at_normalized(place);
        if !assert_numbers(&font, &program, data, index) {
            // Text would only show the same again.
            outcome.close += 1;
            continue;
        }
        let program = &program;
        let tally = run(
            &inventory,
            seed + i as u64,
            cases / places.len() + 6,
            &[],
            |r, _, gap| {
                // More vertical text than the judge asks for by itself.
                let mut r = r.clone();
                if gap % 3 == 0 && r.direction < 2 {
                    r.direction += 2;
                }
                let Some(plan) = program_plan(program, &r) else {
                    counts.lock().unwrap()[0] += 1;
                    let none = || Shaped {
                        kern_flagged: None,
                        glyphs: Vec::new(),
                    };
                    return (none(), none());
                };
                RUN.with_borrow_mut(|run| {
                    let ranges = ranges(&r);
                    let text = &program_text(&r, &ranges, gap);
                    program::shape(program, &plan, text, run).expect("shapes");
                    let actual = program_shaped(run);
                    let (expected, flagged) = harfbuzz(&judge, &r, &actual);
                    let mut counts = counts.lock().unwrap();
                    counts[1] += flagged[0];
                    counts[2] += flagged[1];
                    (expected, actual)
                })
            },
        )?;
        if let (None, Some(first)) = (&outcome.tally.first, &tally.first) {
            outcome.tally.first = Some(format!("at {place:?}\n{first}"));
        }
        outcome.tally.merge(tally);
    }
    let [refused, lacking, more] = counts.into_inner().unwrap();
    // Coming back leaves nothing behind.
    program.set_position(&program.normalize(&[]));
    let fresh = Program::new(LIBRARY, &bytes).unwrap();
    let mut at = fresh.coordinates().to_vec();
    at.resize(axes.len(), 0);
    assert_eq!(at, hb::Font::new(data, index)?.at(&[]).coordinates());
    for glyph in 0..fresh.glyph_count() as u16 {
        assert_eq!(program.metrics(glyph), fresh.metrics(glyph));
        assert_eq!(program.bounds(glyph), fresh.bounds(glyph));
    }
    assert_eq!(program.facts(), fresh.facts());
    outcome.refused = refused;
    outcome.flagged = [lacking, more];
    Ok(outcome)
}

/// Shapes every face of `GLYPH_VM_FONTS`, printing the ones that are refused.
#[test]
fn other_fonts() {
    let Ok(paths) = env::var("GLYPH_VM_FONTS") else {
        return;
    };
    let (mut failed, mut cases) = (0, 0);
    for path in paths.split(':') {
        let name = path.rsplit('/').next().unwrap();
        let data = fs::read(path).unwrap();
        let faces = match read_fonts::FileRef::new(&data) {
            Ok(read_fonts::FileRef::Collection(all)) => all.len(),
            _ => 1,
        };
        for face in 0..faces.min(number("GLYPH_VM_FACES", 1) as u32) {
            let seed = number("GLYPH_VM_SEED", 1);
            let outcome = sweep(&data, face, seed, number("GLYPH_VM_CASES", 6_000) as usize);
            match outcome {
                Ok(outcome) => {
                    println!(
                        "{name} {face}: {} places, {} cases, {:?}, refused {}, one off at {}, flags lacking and more {:?}",
                        outcome.positions,
                        outcome.tally.cases,
                        outcome.tally.classes,
                        outcome.refused,
                        outcome.close,
                        outcome.flagged,
                    );
                    cases += outcome.tally.cases;
                    if let Some(first) = outcome.tally.first {
                        failed += 1;
                        if failed <= number("GLYPH_VM_SHOW", 3) {
                            println!("{first}");
                        }
                    }
                }
                Err(reason) => println!("{name} {face}: REFUSED {reason}"),
            }
        }
    }
    println!("all fonts: {cases} cases, {failed} fonts differ");
    assert_eq!(failed, 0);
}

/// Fonts made to vary in everything. `GLYPH_VM_MADE` says how many, from the seed on.
#[test]
fn made_fonts() {
    const FONTS: [&str; 3] = [
        "inter-v4.1/Inter-Regular.ttf",
        "fredoka-issue-216/Fredoka-Regular.ttf",
        "noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf",
    ];
    let first = number("GLYPH_VM_SEED", 1);
    for seed in first..first + number("GLYPH_VM_MADE", 9) {
        let name = FONTS[seed as usize % 3];
        let data = fs::read(repository(&format!("benches/fixtures/fonts/{name}"))).unwrap();
        let varied = made::varied(&FontRef::new(&data).unwrap(), seed);
        if let Ok(folder) = env::var("GLYPH_VM_KEEP") {
            fs::write(format!("{folder}/{seed}.ttf"), &varied).unwrap();
        }
        match sweep(&varied, 0, seed, number("GLYPH_VM_CASES", 1_500) as usize) {
            Ok(outcome) => {
                let first = outcome.tally.first;
                assert!(first.is_none(), "{name}, seed {seed}: {}", first.unwrap());
                assert!(outcome.tally.cases > outcome.refused);
            }
            Err(reason) => panic!("{name}, seed {seed}: {reason}"),
        }
    }
}

/// Tables with bytes changed at random are refused, or read without a panic. HarfBuzz
/// refuses other ones, so what is made of them is not compared.
#[test]
fn damaged_tables() {
    let path = "benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf";
    let data = fs::read(repository(path)).unwrap();
    let font = FontRef::new(&data).unwrap();
    let first = number("GLYPH_VM_SEED", 1);
    let (mut refused, mut like, mut all) = (0, 0, 0);
    let count = number("GLYPH_VM_MADE", 24);
    for seed in first..first + count {
        let whole = made::varied(&font, seed);
        let whole = FontRef::new(&whole).unwrap();
        let mut rng = Rng(seed);
        let tables = [
            b"HVAR", b"VVAR", b"MVAR", b"avar", b"gvar", b"fvar", b"vmtx", b"VORG",
        ];
        let mut changed = Vec::new();
        for name in tables {
            let Some(table) = whole.table_data(Tag::new(name)) else {
                continue;
            };
            let mut table = table.as_bytes().to_vec();
            if rng.chance(20) {
                table.truncate(1 + rng.below(table.len()));
            }
            for _ in 0..rng.below(4) {
                // Mostly where the structure is.
                let near = if rng.chance(70) { 200 } else { table.len() };
                let at = rng.below(near.min(table.len()));
                table[at] = rng.next() as u8;
            }
            changed.push((*name, table));
        }
        let changed: Vec<_> = changed
            .iter()
            .map(|(name, table)| (*name, &table[..]))
            .collect();
        let damaged = with_tables(&whole, &changed);
        let font = FontRef::new(&damaged).unwrap();
        let bytes = match lower_program(&font, true) {
            Ok(bytes) => bytes,
            Err(reason) => {
                println!("seed {seed}: {reason}");
                refused += 1;
                continue;
            }
        };
        let mut program = Program::new(LIBRARY, &bytes).expect("what the compiler wrote");
        let inventory = Inventory::new(&font);
        for place in [vec![], vec![ONE; 3], vec![-ONE; 3], vec![5000, -9000, 1]] {
            program.set_position(&place);
            let judge = hb::Font::new(&damaged, 0).unwrap().at_normalized(&place);
            let is_like = |g: u16| program.metrics(g) == Some(judge.metrics(g as u32));
            like += (0..font.maxp().unwrap().num_glyphs()).all(is_like) as usize;
            all += 1;
            for _ in 0..40 {
                let request = inventory.request(&mut rng);
                if let Some(plan) = program_plan(&program, &request) {
                    let ranges = ranges(&request);
                    let text = program_text(&request, &ranges, 0);
                    let shaped = program::shape(&program, &plan, &text, &mut Default::default());
                    assert_eq!(shaped, Ok(()), "seed {seed}: {request:?}");
                }
            }
        }
    }
    println!("{refused} of {count} refused, {like} of {all} places like HarfBuzz");
    assert!(refused < count / 2);
}

/// Programs with bytes changed at random where they say how the font varies are refused, or
/// move somewhere without a panic.
#[test]
fn damaged_programs() {
    let path = "benches/fixtures/fonts/fredoka-issue-216/Fredoka-Regular.ttf";
    let data = fs::read(repository(path)).unwrap();
    let varied = made::varied(&FontRef::new(&data).unwrap(), number("GLYPH_VM_SEED", 3));
    let font = FontRef::new(&varied).unwrap();
    let bytes = lower_program(&font, true).unwrap();
    // What a font that stays put leaves out is at the end.
    let extra = bytes.len() - lower_program(&font, false).unwrap().len();
    let mut rng = Rng(1);
    let mut loaded = 0;
    for _ in 0..number("GLYPH_VM_CASES", 4_000) {
        let mut damaged = bytes.clone();
        for _ in 0..1 + rng.below(3) {
            let at = damaged.len() - 1 - rng.below(extra);
            damaged[at] = rng.next() as u8;
        }
        let Ok(mut program) = Program::new(LIBRARY, &damaged) else {
            continue;
        };
        loaded += 1;
        for place in [
            vec![i16::MIN; 3],
            vec![i16::MAX; 3],
            vec![5000, -9000, 1],
            vec![0; 9],
        ] {
            program.set_position(&place);
        }
        program.normalize(&[(program.axes().first().map_or(0, |a| a.tag), f32::MAX)]);
    }
    assert!(loaded > 0);
}

/// A font baked to stay put equals one that can move and has not, also where a condition on
/// features holds from the start.
#[test]
fn fixed_programs_are_at_rest() {
    let path = "benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf";
    let data = fs::read(repository(path)).unwrap();
    let (mut elsewhere, mut at_rest) = (0, 0);
    for seed in 1..=number("GLYPH_VM_MADE", 9) {
        let varied = made::varied(&FontRef::new(&data).unwrap(), seed);
        let font = FontRef::new(&varied).unwrap();
        let [fixed, moving] = [false, true].map(|varies| {
            let bytes = lower_program(&font, varies).unwrap();
            Program::new(LIBRARY, &bytes).unwrap()
        });
        assert!(!moving.axes().is_empty());
        elsewhere += !fixed.axes().is_empty() as usize;
        at_rest += fixed.axes().is_empty() as usize;
        assert!(assert_numbers(&font, &fixed, &varied, 0));
        let inventory = Inventory::new(&font);
        let mut rng = Rng(seed);
        for _ in 0..200 {
            let request = inventory.request(&mut rng);
            let [a, b] = [&fixed, &moving].map(|program| {
                let plan = program_plan(program, &request)?;
                let mut run = program::Run::default();
                let ranges = ranges(&request);
                program::shape(
                    program,
                    &plan,
                    &program_text(&request, &ranges, 0),
                    &mut run,
                )
                .unwrap();
                Some(program_shaped(&run))
            });
            assert_eq!(a.is_some(), b.is_some());
            if let (Some(a), Some(b)) = (a, b) {
                assert_eq!(difference(&a, &b), None, "seed {seed}: {request:?}");
            }
        }
    }
    assert!(elsewhere > 0 && at_rest > 0, "{elsewhere} and {at_rest}");
}

/// A plan made where other features apply is an error, not a wrong result.
#[test]
fn stale_plans_are_errors() {
    let path = "benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf";
    let data = fs::read(repository(path)).unwrap();
    let request = Request::new("Text", 0, b"Latn");
    let mut moved = 0;
    for seed in 1..12 {
        let varied = made::varied(&FontRef::new(&data).unwrap(), seed);
        let bytes = lower_program(&FontRef::new(&varied).unwrap(), true).unwrap();
        let mut program = Program::new(LIBRARY, &bytes).unwrap();
        let plan = program_plan(&program, &request).unwrap();
        let shape = |program: &Program, plan: &program::Plan| {
            let text = program_text(&request, &[], 0);
            program::shape(program, plan, &text, &mut program::Run::default())
        };
        for place in [[ONE; 3], [-ONE; 3], [ONE / 2; 3]] {
            program.set_position(&place);
            let expected = if plan.serves(&program) {
                Ok(())
            } else {
                moved += 1;
                Err(program::Error::Moved)
            };
            assert_eq!(shape(&program, &plan), expected);
            assert_eq!(
                shape(&program, &program_plan(&program, &request).unwrap()),
                Ok(())
            );
        }
    }
    assert!(moved > 0);
}

const ONE: i16 = 0x4000;
