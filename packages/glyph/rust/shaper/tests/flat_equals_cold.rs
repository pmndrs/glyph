//! A flat paragraph after any edit must hold the bits the retained engine's cold layout of the
//! same text holds: clusters, breaks, advances, lines and every stored field of every record.
//! Positions are the exception: the two engines measure them from different origins, so they agree
//! to the rounding of the `f32`s they are stored in. Against a flat paragraph set at once, an
//! edited one draws the same bits, positions included.
//!
//! `FLAT_STEPS` and `FLAT_SEED` widen or replay a run.
//! `cargo test --release --features oracle,flat --test flat_equals_cold -- --nocapture`

use std::{
    collections::BTreeMap,
    fs,
    path::PathBuf,
    time::{Duration, Instant},
};

use pmndrs_glyph_shaper::engine::{
    flat::{FlatConfig, FlatError, FlatLine, FlatParagraph},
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

/// Characters whose levels depend on text far from them stand among the letters.
const BIDI: &[&str] = &[
    "\u{627}\u{644}\u{646}\u{635} ",
    "\u{643}\u{62a}\u{627}\u{628}",
    "\u{644}\u{627}",
    "\u{628}\u{64e}\u{651}",
    "\u{648}",
    "\u{647}\u{647}\u{647} ",
    " ",
    "  ",
    "the ",
    "office",
    "AV",
    "42",
    " 1,234.5 ",
    "\u{662}\u{660}",
    "(",
    ")",
    "[\u{641}\u{64a}]",
    "100% ",
    "\u{60c} ",
    ". ",
    "-",
    "+",
    "\n",
    "\r\n",
    "\u{2028}",
    "\u{200f}",
    "\u{200e}",
    "\u{200d}",
    "\u{200c}",
    "\u{202b}",
    "\u{202e}abc\u{202c}",
];

const ARABIC: &[&str] = &[
    "\u{627}\u{644}\u{646}\u{635} ",
    "\u{643}\u{62a}\u{627}\u{628} ",
    "\u{644}\u{627}",
    "\u{628}\u{64e}\u{651}",
    "\u{627}\u{644}\u{644}\u{647} ",
    "\u{64a}\u{645}\u{643}\u{646} ",
    "\u{639}\u{631}\u{628}\u{64a} ",
    "\u{648}",
    "\u{64e}",
    " ",
    "\u{60c} ",
    ". ",
    "\n",
];

const CASES: &[Case] = &[
    Case {
        font: "amiri",
        pieces: BIDI,
    },
    Case {
        font: "amiri",
        pieces: ARABIC,
    },
    Case {
        font: "inter",
        pieces: &[
            "the ",
            "AVATAR ",
            "office",
            "To",
            " ",
            "  ",
            "42 ",
            "1,5",
            "(",
            ")",
            "[a]",
            ". ",
            "+",
            "\n",
            "\u{200f}",
            "\u{200e}",
            "\u{202e}",
            "\u{202e}Wave\u{202c}",
            "\u{202d}",
            "\u{202c}",
            "\u{202b}",
            "e\u{301}",
        ],
    },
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

fn model(text: &[u16], width: f32, spacing: (f32, f32), direction: u8) -> Model {
    let mut root = RootStyle {
        font_size: FONT_SIZE,
        direction,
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

fn compare(flat: &FlatParagraph, cold: &Capture) -> Result<(), String> {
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
    let drawn = Drawn::of(flat)?;
    let translations =
        ["inline", "block"].map(|axis| cold.u32_rows(&format!("gpu.glyph.translation_{axis}")));
    if drawn.placements.len() != translations[0].len() {
        return Err(format!(
            "{} drawn, cold {}",
            drawn.placements.len(),
            translations[0].len()
        ));
    }
    for field in 0..FIELDS {
        let rows = cold.u32_rows(&format!("gather.f32.{field:02}"));
        let bits: Vec<u32> = drawn.rows.iter().map(|row| row[field]).collect();
        // A field that is a position on an axis; the two engines split it differently.
        let axis = match field {
            0 | 6 => 0,
            1 | 7 => 1,
            _ => {
                same(&format!("f32 {field}"), &bits, &rows)?;
                continue;
            }
        };
        for (at, (bits, row)) in bits.iter().zip(&rows).enumerate() {
            let (flat, flat_origin) = (f32::from_bits(*bits), drawn.placements[at][axis]);
            let (cold, cold_origin) =
                (f32::from_bits(*row), f32::from_bits(translations[axis][at]));
            let apart =
                f64::from(flat) + f64::from(flat_origin) - f64::from(cold) - f64::from(cold_origin);
            // Each side rounds two values to f32; nothing else may differ.
            let reach = flat_origin.abs().max(cold_origin.abs()) + flat.abs().max(cold.abs());
            if apart.abs() > f64::from(reach) * f64::from(f32::EPSILON) {
                return Err(format!(
                    "f32 {field} row {at}: {flat} from {flat_origin}, cold {cold} from {cold_origin}"
                ));
            }
        }
    }
    Ok(())
}

/// Whether `rtl` draws the lines of `ltr`, the same text in a left-to-right paragraph, each moved
/// to the right edge.
///
/// That is what a right-to-left paragraph of left-to-right runs looks like, and the retained
/// engine gets it wrong when the text also holds a newline, whose level is odd: it draws a line
/// start that shaping reaches across twice, which pushes the line out of its column, and puts the
/// space that ends a line on its other side.
fn moved_to_the_end(ltr: &FlatParagraph, rtl: &FlatParagraph, width: f32) -> bool {
    let (Ok(from), Ok(to)) = (Drawn::of(ltr), Drawn::of(rtl)) else {
        return false;
    };
    // Lines without glyphs have no baseline here; the ones with some are met in order.
    let free = |line: &FlatLine| (f64::from(width) - line.advance).max(0.0);
    let mut lines = ltr.lines().iter();
    let mut at = None;
    from.rows.len() == to.rows.len()
        && ltr.lines().len() == rtl.lines().len()
        && (0..from.rows.len()).all(|row| {
            let ([x, y], [to_x, to_y]) = (from.placements[row], to.placements[row]);
            let moved = f64::from(to_x) - f64::from(x);
            let near = |line: &FlatLine| {
                (moved - free(line)).abs() <= f64::from(width) * f64::from(f32::EPSILON) * 2.0
            };
            if at.is_none_or(|(baseline, _)| baseline != y) {
                at = lines.find(|line| near(line)).map(|line| (y, *line));
            }
            from.rows[row] == to.rows[row] && y == to_y && at.is_some_and(|(_, line)| near(&line))
        })
}

/// Fields the flat test codec stores, four to a buffer, before the placement slot.
const FIELDS: usize = 16;
/// The field with a glyph's origin along the line, from its segment's.
const INLINE_ORIGIN: usize = 6;

/// What a renderer that reads the buffers draws, record by record.
#[derive(Debug, PartialEq)]
struct Drawn {
    rows: Vec<[u32; FIELDS]>,
    placements: Vec<[f32; 2]>,
}

impl Drawn {
    fn of(flat: &FlatParagraph) -> Result<Self, String> {
        let words = |buffer: usize| -> Vec<u32> {
            flat.buffers().get(buffer).map_or_else(Vec::new, |bytes| {
                bytes
                    .chunks_exact(4)
                    .map(|word| u32::from_le_bytes(word.try_into().unwrap()))
                    .collect()
            })
        };
        let lanes: Vec<Vec<u32>> = (0..=FIELDS / 4).map(words).collect();
        let mut drawn = Self {
            rows: Vec::new(),
            placements: Vec::new(),
        };
        let mut next = 0;
        let empty = |records: std::ops::Range<usize>| {
            records.into_iter().all(|record| {
                (0..FIELDS).all(|field| lanes[field / 4][record * 4 + field % 4] == 0)
                    && lanes[FIELDS / 4][record] == 0
            })
        };
        for record in flat.drawn_records() {
            let record = record as usize;
            if record < next {
                return Err(format!("record {record} is drawn out of order"));
            }
            if !empty(next..record) {
                return Err(format!("slack before record {record} is not zero"));
            }
            next = record + 1;
            drawn.rows.push(std::array::from_fn(|field| {
                lanes[field / 4][record * 4 + field % 4]
            }));
            let slot = lanes[FIELDS / 4][record] as usize;
            drawn.placements.push(flat.placements()[slot]);
        }
        // A last segment without records can leave slack before it, which is drawn as nothing.
        if next > flat.record_count() as usize {
            return Err(format!("{next} records, {} counted", flat.record_count()));
        }
        if !empty(next..flat.record_capacity() as usize) {
            return Err("the records past the last are not zero".into());
        }
        Ok(drawn)
    }
}

/// What a renderer holds that reads only the dirty rows. Its buffers never shrink.
#[derive(Default)]
struct Uploaded {
    buffers: Vec<Vec<u8>>,
    placements: Vec<[f32; 2]>,
}

impl Uploaded {
    fn read(&mut self, flat: &FlatParagraph) {
        let capacity = flat.record_capacity();
        self.buffers.resize(flat.buffers().len(), Vec::new());
        for (held, bytes) in self.buffers.iter_mut().zip(flat.buffers()) {
            assert!(held.len() <= bytes.len(), "a buffer shrank");
            held.resize(bytes.len(), 0);
            let stride = bytes.len() / capacity.max(1) as usize;
            for span in flat.dirty().records.spans(capacity) {
                let span = span.start as usize * stride..span.end as usize * stride;
                held[span.clone()].copy_from_slice(&bytes[span]);
            }
            assert!(held == bytes, "dirty records miss a change");
        }
        let placements = flat.placements();
        if placements.len() < self.placements.len() {
            self.placements.clear();
        }
        self.placements.resize(placements.len(), [0.0; 2]);
        for span in flat.dirty().placements.spans(placements.len() as u32) {
            let span = span.start as usize..span.end as usize;
            self.placements[span.clone()].copy_from_slice(&placements[span]);
        }
        assert!(
            self.placements == placements,
            "dirty placements miss a change"
        );
    }
}

/// A character that is one unit and one cluster.
fn is_plain(unit: u16) -> bool {
    matches!(unit, 0x61..=0x7a | 0x3040..=0x30ff | 0x4e00..=0x9fff)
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
    let trace = std::env::var_os("FLAT_TRACE").is_some();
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
            let direction = ((round as u64 + seed) % 3) as u8;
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
                direction,
            };
            let mut flat = FlatParagraph::new(&mut own.flat_context().unwrap(), config).unwrap();
            let (mut history, mut original) = (Vec::<TextEdit>::new(), text.clone());
            // What a renderer holds that reads only the dirty ranges.
            let mut uploaded = Uploaded::default();
            let mut valid = false;
            // The run is a function of its seed, so a step that hangs hangs every time.
            let (mut slowest, mut began) = ((Duration::ZERO, 0), Instant::now());
            for step in 0..steps {
                slowest = slowest.max((began.elapsed(), step.saturating_sub(1)));
                began = Instant::now();
                let mut action = String::from("set");
                if trace {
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
                    // As many characters as were there, which moves no later glyph.
                    if rng.chance(1, 4)
                        && start < end
                        && text[start..end].iter().all(|unit| is_plain(*unit))
                    {
                        insert = text[start..end].to_vec();
                        for unit in &mut insert {
                            let other = text[rng.below(text.len())];
                            if is_plain(other) && (other < 0x80) == (*unit < 0x80) {
                                *unit = other;
                            }
                        }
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
                    .step(&model(&text, width, spacing, direction), &[], Route::FULL)
                    .expect("cold");
                let cold = capture(&fresh, &output).expect("capture");
                let set = {
                    let mut context = own.flat_context().unwrap();
                    let config = FlatConfig { width, ..config };
                    let mut set = FlatParagraph::new(&mut context, config).unwrap();
                    set.set_text(&mut context, &text).map(|()| set)
                };
                let compared = compare(&flat, &cold).and_then(|()| {
                    let set = set
                        .as_ref()
                        .map_err(|error| format!("set at once: {error:?}"))?;
                    if Drawn::of(&flat)? != Drawn::of(set)? {
                        return Err("the edited records are not the bits of a cold set".into());
                    }
                    Ok(())
                });
                if compared.is_err()
                    && direction == 2
                    && let Ok(set) = &set
                    && Drawn::of(&flat).is_ok_and(|drawn| Drawn::of(set).as_ref() == Ok(&drawn))
                {
                    let mut fresh = Session::new(&library, &stacks).expect("session");
                    let output = fresh
                        .step(&model(&text, width, spacing, 1), &[], Route::FULL)
                        .expect("cold");
                    let forward = capture(&fresh, &output).expect("capture");
                    let config = FlatConfig {
                        width,
                        direction: 1,
                        ..config
                    };
                    let mut context = own.flat_context().unwrap();
                    let mut plain = FlatParagraph::new(&mut context, config).unwrap();
                    plain.set_text(&mut context, &text).unwrap();
                    if compare(&plain, &forward).is_ok() && moved_to_the_end(&plain, set, width) {
                        *counts
                            .entry("retained engine misplaces left-to-right lines".into())
                            .or_default() += 1;
                        continue;
                    }
                }
                if let Err(error) = compared {
                    // Whether a flat paragraph set at once has the same difference.
                    let config = FlatConfig { width, ..config };
                    let mut context = own.flat_context().unwrap();
                    let mut again = FlatParagraph::new(&mut context, config).unwrap();
                    again.set_text(&mut context, &text).unwrap();
                    let whole = compare(&again, &cold);
                    // Whether the retained engine has it too after the same edits.
                    let mut kept = Session::new(&library, &stacks).expect("session");
                    let mut replayed = original.clone();
                    let mut output = kept
                        .step(
                            &model(&replayed, width, spacing, direction),
                            &[],
                            Route::FULL,
                        )
                        .expect("replay");
                    for edit in &history {
                        edit.apply(&mut replayed);
                        let next = model(&replayed, width, spacing, direction);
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
            println!(
                "{:<15} {length:>5} units: {counts:?}, slowest step {} took {:?}",
                case.font, slowest.1, slowest.0
            );
        }
    }
    assert!(failures.is_empty(), "\n{}", failures.join("\n"));
}

#[test]
fn a_substitution_redraws_the_segment_around_it() {
    for (font, text, other) in [
        ("cjk-jp", "\u{5b57}\u{3042}\u{6f22}".repeat(20), "\u{30a2}"),
        ("cjk-jp", "\u{5b57}".repeat(60), "\u{30a2}"),
        ("cjk-jp", "\u{3042}".repeat(60), "\u{5b57}"),
        ("cjk-jp", "\u{6f22}".repeat(60), "\u{30a2}"),
        ("inter", "extraordinarily".repeat(3), "o"),
        ("fredoka", "extraordinarily".repeat(3), "o"),
    ] {
        let library = library(font);
        let stack = [font];
        let stacks: [&[&str]; 1] = [&stack];
        let mut own = Session::new(&library, &stacks).expect("session");
        let mut context = own.flat_context().unwrap();
        let config = FlatConfig {
            font_size: FONT_SIZE,
            line_height: 1.2,
            letter_spacing: 0.0,
            word_spacing: 0.0,
            raster_pixel_ratio: 1.0,
            foreground_rgba: FOREGROUND,
            width: 2000.0,
            wrap: 2,
            direction: 0,
        };
        let other = utf16(other)[0];
        for at in 0..utf16(&text).len() {
            let mut units = utf16(&text);
            let mut edited = FlatParagraph::new(&mut context, config).unwrap();
            edited.set_text(&mut context, &units).unwrap();
            edited.replace(&mut context, at, 1, &[other]).unwrap();
            units[at] = other;
            let mut set = FlatParagraph::new(&mut context, config).unwrap();
            set.set_text(&mut context, &units).unwrap();
            assert!(
                Drawn::of(&edited).unwrap() == Drawn::of(&set).unwrap(),
                "{font}: unit {at}"
            );
        }
    }
}

/// A right-to-left paragraph whose text is left to right breaks where shaping reaches across, and
/// a newline, which alone has an odd level, does not change what its lines draw.
/// UAX #9 by hand, for left-to-right words in a right-to-left paragraph. Their letters share one
/// run, at level 2, which reads left to right on each line. The space that ends a line and the
/// newline take the paragraph's level (rule L1), so they lie left of the letters, and the last
/// letter ends at the column's right edge.
#[test]
fn left_to_right_words_end_at_the_right_edge() {
    let library = library("fredoka");
    let stacks: [&[&str]; 1] = [&["fredoka"]];
    let mut own = Session::new(&library, &stacks).expect("session");
    let mut context = own.flat_context().unwrap();
    // Each drawn letter's origin, and its baseline.
    let mut set = |text: &str, font_size: f32, width: f32| -> Vec<[f32; 2]> {
        let config = FlatConfig {
            font_size,
            line_height: 1.0,
            letter_spacing: 0.0,
            word_spacing: 0.0,
            raster_pixel_ratio: 1.0,
            foreground_rgba: FOREGROUND,
            width,
            wrap: 2,
            direction: 2,
        };
        let mut flat = FlatParagraph::new(&mut context, config).unwrap();
        flat.set_text(&mut context, &utf16(text)).unwrap();
        let drawn = Drawn::of(&flat).unwrap();
        let origins = drawn
            .rows
            .iter()
            .map(|row| f32::from_bits(row[INLINE_ORIGIN]));
        origins
            .zip(&drawn.placements)
            .map(|(x, [left, baseline])| [left + x, *baseline])
            .collect()
    };
    let near = |a: f32, b: f32| (a - b).abs() < 1e-3;

    // An A is 0.704 em wide: 11.264 at 16 px, which leaves 1.736 of 13. The space before the
    // second one reaches across the break, which is what makes the retained engine draw it twice.
    for text in ["A A", "A A\n", "A A\u{2028}"] {
        let drawn = set(text, 16.0, 13.0);
        assert_eq!(drawn.len(), 2, "{text:?}: {drawn:?}");
        assert!(
            drawn.iter().all(|[x, _]| near(*x, 1.736)),
            "{text:?}: {drawn:?}"
        );
        assert!(near(drawn[1][1] - drawn[0][1], 16.0), "{text:?}: {drawn:?}");
    }

    let text = "To Wa AV Yo ".repeat(12);
    let drawn = set(&format!("{}\n", text.trim_end()), 24.0, 120.0);
    assert_eq!(drawn.len(), 12 * 8, "each letter once");
    let mut lines = 0;
    for line in drawn.chunk_by(|a, b| a[1] == b[1]) {
        lines += 1;
        assert!(line.is_sorted_by(|a, b| a[0] < b[0]), "{line:?}");
        assert!(
            line[0][0] >= 0.0 && line[line.len() - 1][0] < 120.0,
            "{line:?}"
        );
    }
    assert!(lines > 1 && drawn.is_sorted_by(|a, b| a[1] <= b[1]));
}

#[test]
fn corrected_edges_in_a_right_to_left_paragraph() {
    let library = library("fredoka");
    let stacks: [&[&str]; 1] = [&["fredoka"]];
    let mut own = Session::new(&library, &stacks).expect("session");
    let mut context = own.flat_context().unwrap();
    let config = FlatConfig {
        font_size: FONT_SIZE,
        line_height: 1.2,
        letter_spacing: 0.0,
        word_spacing: 0.0,
        raster_pixel_ratio: 1.0,
        foreground_rgba: FOREGROUND,
        width: 120.0,
        wrap: 2,
        direction: 2,
    };
    let text = utf16(("To Wa AV Yo ".repeat(12)).trim_end());
    let mut set = |text: &[u16]| {
        let mut flat = FlatParagraph::new(&mut context, config).unwrap();
        flat.set_text(&mut context, text).unwrap();
        flat
    };
    let (plain, broken) = (set(&text), set(&[&text[..], &[0x0a]].concat()));
    assert!(plain.cluster_flags().any(|flags| flags & (1 << 6) != 0));
    assert!(Drawn::of(&plain).unwrap() == Drawn::of(&broken).unwrap());
    let cold = |text: &[u16]| {
        let mut fresh = Session::new(&library, &stacks).expect("session");
        let output = fresh
            .step(&model(text, 120.0, (0.0, 0.0), 2), &[], Route::FULL)
            .expect("cold");
        capture(&fresh, &output).expect("capture")
    };
    // With the newline the retained engine draws the glyphs of such a line start twice.
    compare(&plain, &cold(&text)).unwrap();
}
