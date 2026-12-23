//! A flat paragraph after any edit must hold the bits the retained engine's cold layout of the
//! same text holds: clusters, breaks, advances, lines, gathered fields, drawn records and the
//! translation of every drawn glyph.
//!
//! `FLAT_STEPS` and `FLAT_SEED` widen or replay a run.
//! `cargo test --release --features oracle,flat --test flat_equals_cold -- --nocapture`

use std::{collections::BTreeMap, fs, path::PathBuf};

use pmndrs_glyph_shaper::engine::{
    flat::{FlatConfig, FlatError, FlatParagraph},
    oracle::{
        capture::capture,
        fonts::{FontLibrary, FontRoot, font_spec},
        lanes::Capture,
        matrix::utf16,
        model::{Layout, Model, RootStyle, TextEdit},
        rng::Rng,
        session::{Route, Session},
    },
};

const FONT_SIZE: f32 = 24.0;
const FOREGROUND: u32 = 0xff33_66cc;
/// The cluster flag of a chunk whose prefix is negative: a cache of the retained engine.
const CHUNK_NEGATIVE: u8 = 1 << 5;

fn library(key: &str) -> FontLibrary {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let font = font_spec(key).expect("a font the oracle names");
    assert!(font.root == FontRoot::Repository);
    let bytes = fs::read(
        root.join("../../../../benches/fixtures/fonts")
            .join(font.path),
    )
    .expect("read the font");
    let mut library = FontLibrary::default();
    library.insert(key, bytes).expect("prepare the font");
    library
}

struct Case {
    font: &'static str,
    /// What edits insert; the text starts as many of them.
    pieces: &'static [&'static str],
}

const LATIN: &[&str] = &[
    "the ",
    "quick ",
    "office ",
    "affluent ",
    "AVATAR ",
    "To ",
    "Wa",
    "fi",
    "ffi",
    "f",
    "i",
    "l",
    " ",
    "  ",
    "a",
    "e\u{301}",
    "o\u{308}\u{304}",
    ". ",
    ", ",
    "-",
    "\u{2014}",
    "1",
    "2/3 ",
    "\n",
    "\u{2028}",
    "extraordinarily",
    "(",
    ")",
    "\u{201c}",
    "\u{201d} ",
    "\u{a0}",
    "T",
    "y",
    "\r\n",
];

/// What every Latin fixture draws, so no edit needs a fallback font.
const PLAIN: &[&str] = &[
    "the ",
    "quick ",
    "office ",
    "affluent ",
    "AVATAR ",
    "To ",
    "Wa",
    "fi",
    "ffi",
    "f",
    "i",
    "l",
    " ",
    "  ",
    "a",
    ". ",
    ", ",
    "-",
    "1",
    "2 ",
    "\n",
    "extraordinarily",
    "(",
    ")",
    "T",
    "y",
    "love ",
    "th",
];

const CASES: &[Case] = &[
    Case {
        font: "inter",
        pieces: LATIN,
    },
    Case {
        font: "fredoka",
        pieces: PLAIN,
    },
    Case {
        font: "source-serif",
        pieces: LATIN,
    },
    Case {
        font: "dancing-script",
        pieces: PLAIN,
    },
    Case {
        font: "devanagari",
        pieces: &[
            "\u{915}\u{94d}\u{937}",
            "\u{928}\u{92e}\u{938}\u{94d}\u{924}\u{947} ",
            "\u{939}\u{93f}\u{928}\u{94d}\u{926}\u{940} ",
            "\u{930}\u{94d}",
            "\u{93f}",
            "\u{94d}",
            "\u{915}",
            " ",
            "\n",
            "\u{964} ",
        ],
    },
    Case {
        font: "cjk-jp",
        pieces: &[
            "\u{5b57}",
            "\u{6f22}\u{5b57}",
            "\u{3042}",
            "\u{30a2}\u{30fc}",
            "\u{3002}",
            "\u{300c}",
            "\u{300d}",
            "abc ",
            "\n",
            "\u{3001}",
        ],
    },
];

fn model(text: &[u16], width: f32, spacing: (f32, f32)) -> Model {
    let mut root = RootStyle {
        font_size: FONT_SIZE,
        ..RootStyle::default()
    };
    (root.letter_spacing, root.word_spacing) = spacing;
    root.paint.foreground = Some(FOREGROUND);
    Model {
        text: text.to_vec(),
        root,
        layout: Layout {
            width,
            ..Layout::default()
        },
        ..Model::default()
    }
}

fn u8_rows(capture: &Capture, name: &str) -> Vec<u8> {
    capture
        .lane(name)
        .map_or_else(Vec::new, |lane| lane.bytes.clone())
}

fn f64_rows(capture: &Capture, name: &str) -> Vec<u64> {
    capture.lane(name).map_or_else(Vec::new, |lane| {
        lane.bytes
            .chunks_exact(8)
            .map(|row| u64::from_le_bytes(row.try_into().unwrap()))
            .collect()
    })
}

fn same<T: PartialEq + std::fmt::Debug>(name: &str, flat: &[T], cold: &[T]) -> Result<(), String> {
    if flat == cold {
        return Ok(());
    }
    let at = flat.iter().zip(cold).position(|(a, b)| a != b);
    Err(format!(
        "{name}: flat {} rows, cold {} (last {:?} / {:?}), first difference {at:?}: {:?} / {:?}",
        flat.len(),
        cold.len(),
        &flat[flat.len().saturating_sub(2)..],
        &cold[cold.len().saturating_sub(2)..],
        at.map(|at| &flat[at]),
        at.map(|at| &cold[at]),
    ))
}

fn compare(flat: &FlatParagraph, session: &mut Session, cold: &Capture) -> Result<(), String> {
    if cold.lane("cluster.flags").is_some() {
        same(
            "starts",
            flat.cluster_starts(),
            &cold.u32_rows("cluster.text_start"),
        )?;
        let flags = |rows: Vec<u8>| -> Vec<u8> {
            rows.into_iter()
                .map(|flags| flags & !CHUNK_NEGATIVE)
                .collect()
        };
        let cold_flags = cold
            .lane("cluster.flags")
            .map_or(1, |lane| lane.kind.width());
        let raw: Vec<u8> = u8_rows(cold, "cluster.flags")
            .into_iter()
            .step_by(cold_flags)
            .collect();
        same("flags", &flags(flat.cluster_flags().collect()), &flags(raw))?;
        let advances: Vec<u64> = flat
            .cluster_advances()
            .iter()
            .map(|v| v.to_bits())
            .collect();
        same("advances", &advances, &f64_rows(cold, "cluster.advance"))?;
        let lines = flat.lines();
        let starts: Vec<u32> = lines.iter().map(|line| line.cluster_start).collect();
        let ends: Vec<u32> = lines.iter().map(|line| line.cluster_end).collect();
        same(
            "line starts",
            &starts,
            &cold.u32_rows("flow.fragment.cluster_start"),
        )?;
        same(
            "line ends",
            &ends,
            &cold.u32_rows("flow.fragment.cluster_end"),
        )?;
        let advances: Vec<u64> = lines.iter().map(|line| line.advance.to_bits()).collect();
        same(
            "line advances",
            &advances,
            &f64_rows(cold, "flow.fragment.advance"),
        )?;
        let hung: Vec<u64> = lines
            .iter()
            .map(|line| line.hung_advance.to_bits())
            .collect();
        same(
            "line hang",
            &hung,
            &f64_rows(cold, "flow.fragment.hung_advance"),
        )?;
    }
    let context = session.flat_context().ok_or("no context")?;
    let drawn = flat.drawn_placements();
    if drawn.len() != flat.record_count() as usize {
        return Err(format!(
            "{} drawn, {} records",
            drawn.len(),
            flat.record_count()
        ));
    }
    for field in 0..16 {
        let bits: Vec<u32> = flat
            .semantic_f32(&context, field)
            .map_err(|e| format!("{e:?}"))?
            .iter()
            .map(|value| value.to_bits())
            .collect();
        same(
            &format!("f32 {field}"),
            &bits,
            &cold.u32_rows(&format!("gather.f32.{field:02}")),
        )?;
    }
    for (axis, lane) in ["inline", "block"].into_iter().enumerate() {
        let bits: Vec<u32> = drawn.iter().map(|at| at[axis].to_bits()).collect();
        same(
            lane,
            &bits,
            &cold.u32_rows(&format!("gpu.glyph.translation_{lane}")),
        )?;
    }
    let bytes = flat
        .buffers()
        .first()
        .map_or(&[][..], |bytes| &bytes[..drawn.len() * 4]);
    same("drawn bytes", bytes, &u8_rows(cold, "gpu.drawn"))
}

#[derive(Default)]
struct Uploaded {
    records: Vec<u8>,
    placements: Vec<[f32; 2]>,
}

impl Uploaded {
    fn read(&mut self, flat: &FlatParagraph) {
        let records = flat.record_count() as usize * 4;
        let bytes = flat
            .buffers()
            .first()
            .map_or(&[][..], |bytes| &bytes[..records]);
        self.records.resize(records, 0);
        self.placements.resize(flat.placements().len(), [0.0; 2]);
        let dirty = flat.dirty();
        let range = dirty.records.start as usize * 4..dirty.records.end as usize * 4;
        self.records[range.clone()].copy_from_slice(&bytes[range]);
        let range = dirty.placements.start as usize..dirty.placements.end as usize;
        self.placements[range.clone()].copy_from_slice(&flat.placements()[range]);
        assert!(self.records == bytes, "dirty records miss a change");
        assert!(
            self.placements == flat.placements(),
            "dirty placements miss a change"
        );
    }
}

fn setting(name: &str, default: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(default)
}

#[test]
fn seeded_edits_equal_a_cold_layout() {
    let steps = setting("FLAT_STEPS", 120);
    let seed = setting("FLAT_SEED", 1);
    let mut failures = Vec::new();
    let only = std::env::var("FLAT_FONT").ok();
    for case in CASES {
        if only.as_ref().is_some_and(|only| only != case.font) {
            continue;
        }
        let library = library(case.font);
        let stack = [case.font];
        let stacks: [&[&str]; 1] = [&stack];
        for (round, length) in [30_usize, 400, 1500].into_iter().enumerate() {
            let mut rng = Rng::new(seed.wrapping_mul(1000) + round as u64);
            let mut text = Vec::new();
            while text.len() < length {
                text.extend(utf16(rng.pick(case.pieces).unwrap()));
            }
            let mut width = 300.0;
            let spacing = [(0.0, 0.0), (0.7, 3.1), (0.0, 0.0)][round];
            let mut own = Session::new(&library, &stacks).expect("session");
            let mut counts: BTreeMap<String, usize> = BTreeMap::new();
            let config = FlatConfig {
                font_size: FONT_SIZE,
                line_height: 1.2,
                letter_spacing: spacing.0,
                word_spacing: spacing.1,
                raster_pixel_ratio: 1.0,
                foreground_rgba: FOREGROUND,
                width,
                wrap: 2,
            };
            let mut flat = FlatParagraph::new(&mut own.flat_context().unwrap(), config).unwrap();
            let (mut history, mut original) = (Vec::<TextEdit>::new(), text.clone());
            // What a renderer holds that reads only the dirty ranges.
            let mut uploaded = Uploaded::default();
            let mut valid = false;
            for step in 0..steps {
                let mut action = String::from("set");
                if std::env::var_os("FLAT_TRACE").is_some() {
                    println!("{} {length} step {step} units {}", case.font, text.len());
                }
                let mut context = own.flat_context().unwrap();
                let result = if step == 0 {
                    flat.set_text(&mut context, &text)
                } else if rng.chance(1, 8) {
                    width = [120.0, 200.0, 300.0, 301.0, 640.0][rng.below(5)];
                    action = format!("resize {width}");
                    let resized = flat.resize(&mut context, width);
                    if valid {
                        resized
                    } else {
                        flat.set_text(&mut context, &text)
                    }
                } else {
                    let boundary = |text: &[u16], mut at: usize| {
                        while at > 0 && at < text.len() && (0xdc00..0xe000).contains(&text[at]) {
                            at -= 1;
                        }
                        at
                    };
                    let start = if rng.chance(1, 6) {
                        text.len()
                    } else {
                        boundary(&text, rng.below(text.len() + 1))
                    };
                    let most = if rng.chance(1, 10) { 80 } else { 4 };
                    let end = if rng.chance(1, 2) {
                        boundary(&text, (start + rng.below(most)).min(text.len())).max(start)
                    } else {
                        start
                    };
                    let mut insert = Vec::new();
                    for _ in 0..if rng.chance(1, 10) { 20 } else { rng.below(3) } {
                        insert.extend(utf16(rng.pick(case.pieces).unwrap()));
                    }
                    action = format!(
                        "replace {start}..{end} by {:?}",
                        String::from_utf16_lossy(&insert)
                    );
                    history.push(TextEdit {
                        start: start as u32,
                        delete: (end - start) as u32,
                        insert: insert.clone(),
                    });
                    text.splice(start..end, insert.iter().copied());
                    if valid {
                        flat.replace(&mut context, start, end - start, &insert)
                    } else {
                        flat.set_text(&mut context, &text)
                    }
                };
                match result {
                    Ok(()) => valid = true,
                    Err(FlatError::Unsupported(reason)) => {
                        valid = false;
                        // The width of an invalid paragraph still has to follow.
                        *counts.entry(format!("{reason:?}")).or_default() += 1;
                        continue;
                    }
                    Err(error) => {
                        failures.push(format!(
                            "{} {length} step {step} {action}: {error:?}",
                            case.font
                        ));
                        break;
                    }
                }
                uploaded.read(&flat);
                let mut fresh = Session::new(&library, &stacks).expect("session");
                let output = fresh
                    .step(&model(&text, width, spacing), &[], Route::FULL)
                    .expect("cold");
                let cold = capture(&fresh, &output).expect("capture");
                if let Err(error) = compare(&flat, &mut own, &cold) {
                    // Whether a flat paragraph set at once has the same difference.
                    let config = FlatConfig { width, ..config };
                    let mut context = own.flat_context().unwrap();
                    let mut again = FlatParagraph::new(&mut context, config).unwrap();
                    again.set_text(&mut context, &text).unwrap();
                    let whole = compare(&again, &mut own, &cold);
                    // Whether the retained engine has it too after the same edits.
                    let mut kept = Session::new(&library, &stacks).expect("session");
                    let mut replayed = original.clone();
                    let mut output = kept
                        .step(&model(&replayed, width, spacing), &[], Route::FULL)
                        .expect("replay");
                    for edit in &history {
                        edit.apply(&mut replayed);
                        let next = model(&replayed, width, spacing);
                        output = kept
                            .step(&next, std::slice::from_ref(edit), Route::FULL)
                            .expect("replay");
                    }
                    let kept = capture(&kept, &output).expect("capture");
                    let advances: Vec<u64> = flat
                        .cluster_advances()
                        .iter()
                        .map(|v| v.to_bits())
                        .collect();
                    let kept = f64_rows(&kept, "cluster.advance");
                    // HarfBuzz compares a broken syllable with the last one by a four-bit serial,
                    // so whether a stray mark gets a dotted circle depends on how many syllables
                    // the run holds before it. No edit window sees that, in either engine.
                    if whole.is_ok()
                        && case.font == "devanagari"
                        && kept == advances
                        && advances != f64_rows(&cold, "cluster.advance")
                    {
                        *counts
                            .entry("both engines differ from cold".into())
                            .or_default() += 1;
                        flat.set_text(&mut own.flat_context().unwrap(), &text)
                            .unwrap();
                        uploaded.read(&flat);
                        (original, history) = (text.clone(), Vec::new());
                        continue;
                    }
                    let whole = format!("{whole:?}; retained advances equal: {}", kept == advances);
                    let tail = String::from_utf16_lossy(&text[text.len().saturating_sub(12)..]);
                    let error = format!("{error}; set at once: {whole}; text ends {tail:?}");
                    failures.push(format!(
                        "{} {length} step {step} {action}: {error}",
                        case.font
                    ));
                    break;
                }
                *counts
                    .entry(if step == 0 {
                        "cold".into()
                    } else {
                        "equal".into()
                    })
                    .or_default() += 1;
            }
            println!("{:<15} {length:>5} units: {counts:?}", case.font);
        }
    }
    assert!(failures.is_empty(), "\n{}", failures.join("\n"));
}
