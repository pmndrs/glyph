//! Variable fonts and vertical text: a program moved along the axes of its font against the
//! reference at the same place.

#[path = "support/made.rs"]
mod made;
mod support;

use pmndrs_glyph_shaper_vm::program::{self, Program, LIBRARY};
use read_fonts::tables::gdef::CaretValue;
use read_fonts::tables::layout::{Condition, DeviceOrVariationIndex};
use read_fonts::tables::variations::DeltaSetIndex;
use read_fonts::types::{F2Dot14, Fixed, GlyphId, Tag};
use read_fonts::{FontRef, TableProvider};
use std::cell::RefCell;
use std::{env, fs};
use support::*;

type Settings = Vec<(Tag, Fixed)>;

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
    let at = |side: usize| axes.iter().map(|a| (a.0, a.1[side])).collect::<Settings>();
    let mut all = vec![Vec::new(), at(1), at(0), at(2)];
    for axis in axes {
        all.extend([0, 2].map(|side| vec![(axis.0, axis.1[side])]));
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
            settings.push((*tag, value));
        }
        if rng.chance(10) {
            settings.push((Tag::new(b"none"), Fixed::from_i32(7)));
            settings.extend(axes.first().map(|axis| (axis.0, axis.1[2])));
        }
        all.push(settings);
    }
    all
}

/// Where settings put a font, which is where the parser puts it.
fn place(font: &FontRef, program: &Program, settings: &Settings) -> Vec<F2Dot14> {
    let ours: Vec<_> = settings
        .iter()
        .map(|(tag, v)| (u32::from_be_bytes(tag.to_be_bytes()), v.to_bits()))
        .collect();
    let mut expected = vec![F2Dot14::ZERO; axes(font).len()];
    if let Ok(fvar) = font.fvar() {
        let avar = font.avar().ok();
        fvar.user_to_normalized(avar.as_ref(), settings.clone(), &mut expected);
    }
    let expected_bits: Vec<i16> = expected.iter().map(|c| c.to_bits()).collect();
    assert_eq!(program.normalize(&ours), expected_bits, "{settings:?}");
    expected
}

/// The last places inside every condition on features and the first ones outside.
fn borders(font: &FontRef, axes: usize, rng: &mut Rng) -> Vec<Vec<F2Dot14>> {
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
                        let mut place = vec![F2Dot14::ZERO; axes];
                        if rng.chance(50) {
                            place.fill_with(|| F2Dot14::from_bits(rng.below(0x8001) as u16 as i16));
                        }
                        if let Some(at) = place.get_mut(range.axis_index() as usize) {
                            *at = F2Dot14::from_bits(end.to_bits().saturating_add(step));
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

/// Asks the reference for the metrics of every glyph rather than those of a text.
struct Metrics {
    glyphs: u32,
    all: Vec<[i32; 3]>,
}

impl harfrust::font::FontFuncs for &mut Metrics {
    fn nominal_glyph(
        &mut self,
        font: &harfrust::font::BuiltinFontFuncs,
        c: u32,
    ) -> Option<GlyphId> {
        let of = |g: u32| {
            let g = GlyphId::new(g);
            [
                font.advance_width(g),
                -font.advance_height(g),
                font.vertical_origin(g).1,
            ]
        };
        self.all = (0..self.glyphs).map(of).collect();
        font.nominal_glyph(c)
    }
}

/// Whole numbers against what the parser and the reference make of the same tables.
fn assert_numbers(
    font: &FontRef,
    program: &Program,
    data: &harfrust::ShaperData,
    instance: &harfrust::ShaperInstance,
) {
    let mut metrics = Metrics {
        glyphs: program.glyph_count() as u32,
        all: Vec::new(),
    };
    let shaper = data.shaper(font).instance(Some(instance)).build();
    let mut buffer = harfrust::UnicodeBuffer::new();
    buffer.push_str("a");
    buffer.guess_segment_properties();
    let mut funcs = &mut metrics;
    let options = harfrust::ShapeOptions::new().font_funcs(Some(&mut funcs));
    let _ = shaper.shape(buffer, options);
    let coords = instance.coords();
    for (glyph, expected) in metrics.all.iter().enumerate() {
        let actual = program.metrics(glyph as u16).expect("a glyph");
        assert_eq!(actual, *expected, "metrics of glyph {glyph} at {coords:?}");
    }

    let facts = program.facts();
    let mvar = font.mvar().ok();
    let moved = |name: &[u8; 4], base: i32| {
        let by = mvar
            .as_ref()
            .map(|t| t.metric_delta(Tag::new(name), coords));
        base + by.map_or(0, |by| by.unwrap_or_default().to_i32())
    };
    let hhea = font.hhea().unwrap();
    assert_eq!(
        facts.ascender as i32,
        moved(b"hasc", hhea.ascender().to_i16() as i32)
    );
    assert_eq!(
        facts.descender as i32,
        moved(b"hdsc", hhea.descender().to_i16() as i32)
    );
    assert_eq!(
        facts.line_gap as i32,
        moved(b"hlgp", hhea.line_gap().to_i16() as i32)
    );
    let os2 = font.os2().ok();
    let heights = [
        (
            b"cpht",
            os2.as_ref().and_then(|t| t.s_cap_height()),
            facts.cap_height,
        ),
        (
            b"xhgt",
            os2.as_ref().and_then(|t| t.sx_height()),
            facts.x_height,
        ),
    ];
    for (name, base, actual) in heights {
        if let Some(base) = base.filter(|base| *base > 0) {
            assert_eq!(actual as i32, moved(name, base as i32));
        }
    }
    assert_carets(font, program, coords);
}

/// Carets that vary, each against its own delta.
fn assert_carets(font: &FontRef, program: &Program, coords: &[F2Dot14]) {
    let Some(gdef) = font.gdef().ok() else { return };
    let (Some(Ok(list)), Some(Ok(store))) = (gdef.lig_caret_list(), gdef.item_var_store()) else {
        return;
    };
    let glyphs = list.coverage().unwrap();
    for (glyph, ligature) in glyphs.iter().zip(list.lig_glyphs().iter()) {
        let values: Vec<_> = ligature.unwrap().caret_values().iter().flatten().collect();
        let mut expected = Vec::new();
        for value in &values {
            let CaretValue::Format3(caret) = value else {
                expected.clear();
                break;
            };
            let by = match caret.device() {
                Ok(DeviceOrVariationIndex::VariationIndex(at)) => store.compute_delta(
                    DeltaSetIndex {
                        outer: at.delta_set_outer_index(),
                        inner: at.delta_set_inner_index(),
                    },
                    coords,
                ),
                _ => Ok(0),
            };
            expected.push(caret.coordinate() as i32 + by.unwrap_or(0));
        }
        if !expected.is_empty() {
            let mut actual: Vec<_> = program.ligature_carets(glyph.to_u16()).collect();
            actual.sort();
            expected.sort();
            assert_eq!(actual, expected, "carets of {glyph:?} at {coords:?}");
        }
    }
}

struct Outcome {
    positions: usize,
    tally: Tally,
    refused: usize,
    stale: usize,
}

/// Shapes a font at seeded places with both shapers, half of the texts running down or up.
fn sweep(data: &[u8], index: u32, seed: u64, cases: usize) -> Result<Outcome, String> {
    thread_local!(static RUN: RefCell<program::Run> = Default::default());
    let font = FontRef::from_index(data, index).map_err(|e| e.to_string())?;
    let bytes = lower_program(&font, true)?;
    let mut program = Program::new(LIBRARY, &bytes).map_err(|e| e.to_string())?;
    let reference = harfrust::ShaperData::new(&font);
    let rest = at_rest(&font);
    let rest = rest
        .as_ref()
        .map_or(font.clone(), |data| FontRef::new(data).unwrap());
    let reference_at_rest = harfrust::ShaperData::new(&rest);
    let mut inventory = Inventory::new(&font);
    inventory.vertical = true;
    let mut rng = Rng(seed);
    let axes = axes(&font);
    let settings = settings(&axes, &mut rng, number("GLYPH_VM_PLACES", 8) as usize);
    let mut places: Vec<_> = settings.iter().map(|s| place(&font, &program, s)).collect();
    places.extend(borders(&font, axes.len(), &mut rng).into_iter().take(200));
    let mut outcome = Outcome {
        positions: places.len(),
        tally: Tally::default(),
        refused: 0,
        stale: 0,
    };
    let counts = std::sync::Mutex::new([0; 2]);
    for (i, place) in places.iter().enumerate() {
        let bits: Vec<i16> = place.iter().map(|c| c.to_bits()).collect();
        program.set_position(&bits);
        let instance = harfrust::ShaperInstance::from_coords(&font, place.iter().copied());
        let there: Vec<_> = instance.coords().iter().map(|c| c.to_bits()).collect();
        assert_eq!(program.coordinates(), there);
        assert_numbers(&font, &program, &reference, &instance);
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
                let shaper = if instance.coords().is_empty() {
                    reference_at_rest.shaper(&rest).build()
                } else {
                    reference.shaper(&font).instance(Some(&instance)).build()
                };
                let expected = harfrust(&shaper, &r);
                let Some(plan) = program_plan(program, &r) else {
                    counts.lock().unwrap()[0] += 1;
                    let same = Shaped {
                        glyphs: expected.glyphs.clone(),
                        ..expected
                    };
                    return (expected, same);
                };
                RUN.with_borrow_mut(|run| {
                    let ranges = ranges(&r);
                    let text = &program_text(&r, &ranges, gap);
                    program::shape(program, &plan, text, run).expect("shapes");
                    let mut actual = program_shaped(run);
                    if is_stale(&expected, &mut actual, r.flags) {
                        counts.lock().unwrap()[1] += 1;
                    }
                    (expected, actual)
                })
            },
        )?;
        if let (None, Some(first)) = (&outcome.tally.first, &tally.first) {
            outcome.tally.first = Some(format!("at {place:?}\n{first}"));
        }
        outcome.tally.merge(tally);
    }
    let [refused, stale] = counts.into_inner().unwrap();
    // Coming back leaves nothing behind.
    program.set_position(&[]);
    let fresh = Program::new(LIBRARY, &bytes).unwrap();
    for glyph in 0..fresh.glyph_count() as u16 {
        assert_eq!(program.metrics(glyph), fresh.metrics(glyph));
    }
    assert_eq!(program.facts(), fresh.facts());
    outcome.refused = refused;
    outcome.stale = stale;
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
                        "{name} {face}: {} places, {} cases, {:?}, refused {}, stale {}",
                        outcome.positions,
                        outcome.tally.cases,
                        outcome.tally.classes,
                        outcome.refused,
                        outcome.stale,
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

/// Tables with bytes changed at random are refused or read as the reference reads them.
#[test]
fn damaged_tables() {
    let path = "benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf";
    let data = fs::read(repository(path)).unwrap();
    let font = FontRef::new(&data).unwrap();
    let first = number("GLYPH_VM_SEED", 1);
    let mut refused = 0;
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
        match sweep(&damaged, 0, seed, 300) {
            Ok(outcome) => {
                let first = outcome.tally.first;
                assert!(first.is_none(), "seed {seed}: {}", first.unwrap());
            }
            Err(reason) => {
                println!("seed {seed}: {reason}");
                refused += 1;
            }
        }
    }
    println!("{refused} of {count} refused");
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
        program.normalize(&[(program.axes().first().map_or(0, |a| a.tag), i32::MAX)]);
    }
    assert!(loaded > 0);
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
