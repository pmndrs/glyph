//! Variable fonts and vertical text: a program moved along the axes of its font against HarfBuzz
//! at the same place.
//!
//! `GLYPH_VM_FACES` names a file with a font on each line, as in `vertical.rs`. `GLYPH_VM_CASES` sets
//! the texts of each, `GLYPH_VM_PLACES` how many places in between are tried, and `GLYPH_VM_SEED` all.

#[path = "support/judge.rs"]
mod judge;
#[path = "support/made.rs"]
mod made;
mod support;

use judge::*;
use pmndrs_glyph_harfbuzz_oracle as hb;
use pmndrs_glyph_shaper_vm::program::{self, Program};
use read_fonts::tables::layout::Condition;
use read_fonts::tables::os2::SelectionFlags;
use read_fonts::types::{Fixed, Tag};
use read_fonts::{FontRef, TableProvider};
use std::{env, fs};
use support::*;

type Settings = Vec<(Tag, f32)>;

/// The styles that a font names, or a dozen spread over them.
fn named(font: &FontRef, axes: &[(Tag, [Fixed; 3])]) -> Vec<Settings> {
    let Some(instances) = font.fvar().ok().and_then(|fvar| fvar.instances().ok()) else {
        return Vec::new();
    };
    let all: Vec<Settings> = instances
        .iter()
        .flatten()
        .map(|style| {
            let values = style.coordinates.iter().map(|v| v.get().to_f32());
            axes.iter().map(|axis| axis.0).zip(values).collect()
        })
        .collect();
    let step = all.len().div_ceil(12).max(1);
    all.into_iter().step_by(step).collect()
}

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

/// The default position, both ends of every axis at once and one after another, half way to them,
/// and places in between, now and then past an end, at a repeated axis or at one the font lacks.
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
    all.extend([0, 2].map(|side| {
        let middle = |a: &(Tag, [Fixed; 3])| (a.1[1].to_f32() + a.1[side].to_f32()) / 2.0;
        axes.iter().map(|a| (a.0, middle(a))).collect::<Settings>()
    }));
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

/// Advance, height, and how far the vertical origin is above the baseline.
fn metrics(program: &Program, glyph: u16) -> Option<[i32; 3]> {
    let [height, origin] = program.vertical_metrics(glyph)?;
    Some([program.advance(glyph)?, height, origin])
}

/// How the box of a glyph compares.
enum Shape {
    Same,
    OneOff,
    Other([i32; 4], [i32; 4]),
}

/// Whether a number of 64ths is all but half way between whole ones.
fn turns(fine: i32) -> bool {
    (fine.rem_euclid(64) - 32).abs() <= 2
}

fn compare_box(program: &Program, judge: &hb::Font, glyph: u16) -> Shape {
    let Some(actual) = program.extents(glyph) else {
        return Shape::Same;
    };
    let mut expected = judge.extents(glyph.into()).unwrap_or_default();
    if (actual[0], actual[2]) == (0, 0) {
        // Fonts that only need heights say nothing across.
        (expected[0], expected[2]) = (0, 0);
    }
    if actual == expected {
        return Shape::Same;
    }
    let sides =
        |[x, y, width, height]: [i32; 4]| [x, y.wrapping_add(height), x.wrapping_add(width), y];
    let (ours, theirs) = (sides(actual), sides(expected));
    // Boxes end at whole numbers around outlines, and at those nearest to paint.
    let is_close = |fine: [i32; 4]| {
        let mut all = ours.iter().zip(theirs).zip(sides(fine));
        all.all(|((a, e), fine)| *a == e || a.abs_diff(e) == 1 && (turns(fine) || turns(fine + 32)))
    };
    match judge.finely(|judge| judge.extents(glyph.into())) {
        Some(fine) if is_close(fine) => Shape::OneOff,
        _ => Shape::Other(actual, expected),
    }
}

/// Compares the numbers of every glyph and of the font where a program is now.
///
/// HarfBuzz adds up points in single precision, and where the exact sum is all but where rounding
/// turns, what that loses decides the last unit. Such metrics agree again a step away on some axis,
/// and such sides of boxes are all but a whole number. These are counted by themselves.
fn compare_numbers(font: &FontRef, program: &Program, data: &[u8], index: u32) -> Counts {
    let mut found = Counts::default();
    let axes = font.fvar().and_then(|t| t.axes()).unwrap().len();
    let mut at = program.coordinates().to_vec();
    at.resize(axes, 0);
    let judge = &hb::Font::new(data, index).unwrap().at_normalized(&at);
    let from_outlines = font.hvar().is_err() || font.vvar().is_err();
    let mut wrong = |found: &mut Counts, what: &str, details: String| {
        found.count(format!("glyphs or fonts wrong: {what}"));
        found.wrong.push(format!("{what} {details}"));
    };
    let paint = font.colr().ok();
    let is_painted = |glyph: u16| {
        paint
            .as_ref()
            .is_some_and(|colr| matches!(colr.v1_base_glyph(glyph.into()), Ok(Some(_))))
    };
    for glyph in 0..font.maxp().unwrap().num_glyphs() {
        let id = glyph as u32;
        found.count("glyphs at places");
        let actual = metrics(program, glyph).unwrap_or_default();
        let expected = judge.metrics(id);
        // Whether a step away on some axis agrees with what a program says here.
        let near = |agrees: &dyn Fn(&hb::Font) -> bool| {
            (0..axes)
                .flat_map(|axis| [(axis, -1), (axis, 1)])
                .any(|(axis, step)| {
                    let mut at = at.clone();
                    at[axis] = at[axis].saturating_add(step);
                    agrees(&hb::Font::new(data, index).unwrap().at_normalized(&at))
                })
        };
        let told = |a: &dyn std::fmt::Debug, e: &dyn std::fmt::Debug| {
            format!("of glyph {glyph} at {at:?}: {a:?}, not {e:?}")
        };
        let shape = compare_box(program, judge, glyph);
        if actual != expected {
            let fine = judge.finely(|judge| judge.metrics(id));
            let is_close = || {
                let mut all = actual.iter().zip(expected).zip(fine);
                all.all(|((a, e), fine)| *a == e || a.abs_diff(e) == 1 && turns(fine))
            };
            // Origins in the middle of a box go by its sides.
            let follows_box = matches!(shape, Shape::OneOff)
                && actual[..2] == expected[..2]
                && actual[2].abs_diff(expected[2]) == 1;
            let is_one_off = from_outlines
                && (follows_box || is_close() || near(&|judge| judge.metrics(id) == actual));
            if is_one_off {
                found.count(ONE_OFF);
            } else if is_painted(glyph) {
                found.count(UNFOLLOWED);
            } else {
                wrong(&mut found, "metrics", told(&actual, &expected));
            }
        }
        match shape {
            Shape::Same => {}
            Shape::OneOff => found.count(ONE_OFF),
            Shape::Other(..) if is_painted(glyph) => found.count(UNFOLLOWED),
            Shape::Other(actual, expected) => wrong(&mut found, "box", told(&actual, &expected)),
        }
        let mut expected = judge.carets(id);
        let mut actual: Vec<_> = program.ligature_carets(glyph).collect();
        expected.sort();
        actual.sort();
        if actual != expected {
            wrong(&mut found, "carets", told(&actual, &expected));
        }
    }
    let facts = program.facts();
    let os2 = font.os2().ok();
    let typographic = os2.as_ref().is_some_and(|os2| {
        let asks = SelectionFlags::USE_TYPO_METRICS;
        os2.fs_selection().contains(asks)
    });
    let given = |of: fn(&read_fonts::tables::os2::Os2) -> Option<i16>| {
        let height = os2.as_ref().and_then(of);
        height.is_some_and(|height| height > 0)
    };
    let [cap, x] = [
        given(|os2| os2.s_cap_height()),
        given(|os2| os2.sx_height()),
    ];
    for (tag, actual, is_compared) in [
        // HarfBuzz gives the typographic ones instead where a font asks for them.
        (b"hasc", facts.ascender as i32, !typographic),
        (b"hdsc", facts.descender as i32, !typographic),
        (b"hlgp", facts.line_gap as i32, !typographic),
        (b"cpht", facts.cap_height as i32, cap),
        (b"xhgt", facts.x_height as i32, x),
    ] {
        let name = String::from_utf8_lossy(tag);
        if !is_compared {
            found.count(format!("metrics of lines not compared: {name}"));
        } else if Some(actual) != judge.metric(*tag) {
            let expected = judge.metric(*tag);
            wrong(
                &mut found,
                &name,
                format!("at {at:?}: {actual}, not {expected:?}"),
            );
        }
    }
    found
}

/// Boxes of paint that varies or is moved, turned or cut stay those of the default position.
const UNFOLLOWED: &str = "painted glyphs with other numbers";
const ONE_OFF: &str = "glyphs with a metric or box one off by HarfBuzz's own precision";

/// Shapes a font at seeded places like HarfBuzz, half of the texts running down or up.
fn check(data: &[u8], index: u32, seed: u64, cases: usize) -> Result<Counts, String> {
    let font = FontRef::from_index(data, index).map_err(|e| e.to_string())?;
    let has = |tag: &&&[u8; 4]| font.table_data(Tag::new(tag)).is_some();
    if APPLE_TABLES.iter().any(|tag| has(&tag)) {
        // HarfBuzz would shape by these first.
        let without: Vec<_> = APPLE_TABLES.iter().map(|tag| (**tag, &[][..])).collect();
        let mut found = check(&with_tables(&font, &without), 0, seed, cases)?;
        found.count("fonts without their tables for Apple's shaping");
        return Ok(found);
    }
    let bytes = lower_program(&font, true)?;
    let mut program = Program::new(&bytes).map_err(|e| e.to_string())?;
    let mut found = Counts::default();
    let axes = axes(&font);
    if axes.is_empty() {
        found.count("fonts without axes");
        return Ok(found);
    }
    let inventory = Inventory::new(&font);
    let mut rng = Rng(seed);
    let mut settings = settings(&axes, &mut rng, number("GLYPH_VM_PLACES", 8) as usize);
    settings.extend(named(&font, &axes));
    let places = settings.iter().map(|s| place(data, index, &program, s));
    let mut places: Vec<_> = places.collect();
    places.extend(borders(&font, axes.len(), &mut rng).into_iter().take(200));
    let mut run = program::Run::default();
    for place in &places {
        found.count("places");
        program.set_position(place);
        let judge = hb::Font::new(data, index)?.at_normalized(place);
        let numbers = compare_numbers(&font, &program, data, index);
        let is_same =
            numbers.wrong.is_empty() && numbers.of(ONE_OFF) == 0 && numbers.of(UNFOLLOWED) == 0;
        found.merge(numbers);
        if inventory.scripts.is_empty() {
            found.count("places without text: no characters");
            continue;
        }
        if !is_same {
            // Text would only show the same again.
            found.count("places without text: a metric differs");
            continue;
        }
        for case in 0..cases / places.len() + 6 {
            let mut r = inventory.request(&mut rng);
            if case % 2 == 1 {
                r.direction = 2 + (case % 4 / 2) as u8;
            }
            let before = found.wrong.len();
            compare_text(&font, &program, &judge, &r, &mut run, &mut found);
            for wrong in &mut found.wrong[before..] {
                *wrong = format!("at {place:?}, {wrong}");
            }
        }
    }
    // Coming back leaves nothing behind.
    program.set_position(&program.normalize(&[]));
    let fresh = Program::new(&bytes).map_err(|e| e.to_string())?;
    let mut at = fresh.coordinates().to_vec();
    at.resize(axes.len(), 0);
    assert_eq!(at, hb::Font::new(data, index)?.at(&[]).coordinates());
    for glyph in 0..fresh.glyph_count() as u16 {
        assert_eq!(metrics(&program, glyph), metrics(&fresh, glyph));
        assert_eq!(program.extents(glyph), fresh.extents(glyph));
    }
    assert_eq!(program.facts(), fresh.facts());
    Ok(found)
}

/// Shapes the faces of the list `GLYPH_VM_FACES`.
#[test]
#[ignore = "needs variable fonts in GLYPH_VM_FACES, and the repository has none"]
fn faces() {
    let (faces, is_list) = listed(&[]);
    assert!(is_list, "GLYPH_VM_FACES names no list");
    let seed = number("GLYPH_VM_SEED", 1);
    let cases = number("GLYPH_VM_CASES", 6_000) as usize;
    let total = check_all(&faces, is_list, |data, index| {
        check(data, index, seed, cases)
    });
    total.print();
    assert_eq!(total.of("fonts wrong"), 0, "fonts that differ");
}

/// Axes bent so that the default is not where nothing varies, by a list out of order as in Apple's
/// PingFang UI.
#[test]
fn default_can_be_away_from_the_origin() {
    let path = "benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf";
    let data = fs::read(repository(path)).unwrap();
    let varied = made::varied(&FontRef::new(&data).unwrap(), 3);
    let font = FontRef::new(&varied).unwrap();
    let axes = font.fvar().unwrap().axes().unwrap().len();
    let bent = [[-ONE, -ONE], [0, -393], [-40, 0], [0, 0], [ONE, ONE]];
    let mut table = [1u16, 0, 0, axes as u16].map(u16::to_be_bytes).concat();
    for _ in 0..axes {
        table.extend((bent.len() as u16).to_be_bytes());
        table.extend(bent.iter().flatten().flat_map(|v| v.to_be_bytes()));
    }
    let data = with_tables(&font, &[(*b"avar", &table)]);
    let font = FontRef::new(&data).unwrap();
    let program = Program::new(&lower_program(&font, false).unwrap()).unwrap();
    assert!(program.coordinates().iter().any(|at| *at != 0));
    let found = check(&data, 0, 1, 3_000).unwrap();
    assert_eq!(found.wrong.first(), None);
    assert!(found.of("texts down") > 0);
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
    let mut total = Counts::default();
    for seed in first..first + number("GLYPH_VM_MADE", 9) {
        let name = FONTS[seed as usize % 3];
        let data = fs::read(repository(&format!("benches/fixtures/fonts/{name}"))).unwrap();
        let varied = made::varied(&FontRef::new(&data).unwrap(), seed);
        if let Ok(folder) = env::var("GLYPH_VM_KEEP") {
            fs::write(format!("{folder}/{seed}.ttf"), &varied).unwrap();
        }
        let cases = number("GLYPH_VM_CASES", 1_500) as usize;
        let found = check(&varied, 0, seed, cases)
            .unwrap_or_else(|why| panic!("{name}, seed {seed}, refused: {why}"));
        if let Some(wrong) = found.wrong.first() {
            panic!("{name}, seed {seed}: {wrong}");
        }
        total.merge(found);
    }
    total.print();
    for way in WAYS {
        assert!(total.of(&format!("texts {way}")) > 0, "no text {way}");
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
        let mut program = Program::new(&bytes).expect("what the compiler wrote");
        let inventory = Inventory::new(&font);
        for place in [vec![], vec![ONE; 3], vec![-ONE; 3], vec![5000, -9000, 1]] {
            program.set_position(&place);
            let judge = hb::Font::new(&damaged, 0).unwrap().at_normalized(&place);
            let is_like = |g: u16| metrics(&program, g) == Some(judge.metrics(g as u32));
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
        let Ok(mut program) = Program::new(&damaged) else {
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
            Program::new(&bytes).unwrap()
        });
        assert!(!moving.axes().is_empty());
        elsewhere += !fixed.axes().is_empty() as usize;
        at_rest += fixed.axes().is_empty() as usize;
        let numbers = compare_numbers(&font, &fixed, &varied, 0);
        assert_eq!(numbers.wrong, [""; 0]);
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
        let mut program = Program::new(&bytes).unwrap();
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
