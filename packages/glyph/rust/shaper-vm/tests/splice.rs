//! Editing: a reshaped window spliced into the old glyphs must equal a cold shape of the text.
//!
//! The window ends where the engine may cut: at a cluster no glyph marks unsafe to concatenate,
//! or between clusters only a simple pair reaches (`engine/state/shape_scope.rs`), and the fresh
//! shape has to agree to both ends.

#[path = "support/made.rs"]
mod made;
mod support;

use pmndrs_glyph_shaper_vm as vm;
use read_fonts::FontRef;
use std::{env, fs};
use support::*;

/// Clusters shaped beyond each end of a window.
const MARGIN: usize = 4;
/// Times a refused end moves outwards before the whole run is shaped.
const WIDENINGS: usize = 3;

/// Glyphs in text order.
#[derive(Clone, Copy)]
struct Run<'a>(&'a [Glyph], usize);

impl Run<'_> {
    fn len(self) -> usize {
        self.0.len()
    }
    fn text(self, i: usize) -> usize {
        self.0.get(i).map_or(self.1, |g| g.cluster as usize)
    }
    fn at_or_after(self, text: usize) -> usize {
        self.0.partition_point(|g| (g.cluster as usize) < text)
    }
    fn after(self, i: usize) -> usize {
        let text = self.text(i);
        (i..self.len())
            .find(|i| self.text(*i) != text)
            .unwrap_or(self.len())
    }
    fn before(self, i: usize) -> usize {
        self.at_or_after(self.text(i - 1))
    }
    fn free(self, i: usize, mask: u32) -> bool {
        i == 0 || i == self.len() || self.0[i..self.after(i)].iter().all(|g| g.flags & mask == 0)
    }
    fn stands_alone(self, i: usize) -> bool {
        i > 0
            && i < self.len()
            && self.free(self.before(i), 4)
            && self.free(i, 4)
            && self.free(self.after(i), 4)
    }
}

/// A boundary and whether it holds only because a simple pair is all that crosses it.
type Cut = (usize, bool);

fn cuts(old: Run, edit: &std::ops::Range<usize>, widen: [usize; 2]) -> [Cut; 2] {
    let mut start = old.at_or_after(edit.start);
    let mut start_alone = false;
    let mut skip = widen[0];
    while start > 0 {
        let inner = start;
        start = old.before(start);
        if start == 0 {
            break;
        }
        let free = old.free(start, 6);
        let alone = !free && old.text(inner) <= edit.start && old.stands_alone(start);
        if free || alone {
            if skip == 0 {
                start_alone = alone;
                break;
            }
            skip -= 1;
        }
    }
    let mut end = old.at_or_after(edit.end);
    if end < old.len() && old.text(end) == edit.end {
        end = old.after(end);
    }
    let mut end_alone = false;
    let mut skip = widen[1];
    while end < old.len() {
        let free = old.free(end, 6);
        let alone = !free && old.stands_alone(end) && old.text(old.before(end)) >= edit.end;
        if free || alone {
            if skip == 0 {
                end_alone = alone;
                break;
            }
            skip -= 1;
        }
        end = old.after(end);
    }
    [(start, start_alone), (end, end_alone)]
}

fn holds(old: Run, fresh: Run, (cut, alone): Cut, delta: isize) -> bool {
    let moved = |i: usize| old.text(i).wrapping_add_signed(delta);
    let at = fresh.at_or_after(moved(cut));
    if at == fresh.len() || fresh.text(at) != moved(cut) {
        return false;
    }
    if !alone {
        return fresh.free(at, 6);
    }
    if !fresh.stands_alone(at) {
        return false;
    }
    let (a, b) = (old.before(cut), old.after(cut));
    let (c, d) = (fresh.before(at), fresh.after(at));
    moved(a) == fresh.text(c)
        && moved(b) == fresh.text(d)
        && cut - a == at - c
        && old.0[a..b]
            .iter()
            .map(|g| g.id)
            .eq(fresh.0[c..d].iter().map(|g| g.id))
}

struct Shaper<'a> {
    /// Shapes what the program refuses too, which the port has to equal.
    reference: &'a harfrust::Shaper<'a>,
    port: Option<(&'a vm::Font<'a>, vm::Plan, Vec<vm::Feature>, vm::Buffer)>,
    /// The same font as a shaping program, when that covers it and the script.
    program: Option<(
        &'a vm::program::Program,
        vm::program::Plan,
        vm::program::Run,
    )>,
    shaped: usize,
    /// Shapes the program made.
    programmed: usize,
}

impl Shaper<'_> {
    fn shape(&mut self, r: &Request, gap: usize) -> Shaped {
        self.shaped += r.item.len();
        let mut out = if let Some((program, plan, run)) = &mut self.program {
            let ranges = ranges(r);
            vm::program::shape(program, plan, &program_text(r, &ranges, gap), run).expect("shapes");
            self.programmed += 1;
            program_shaped(run)
        } else {
            let (font, plan, features, buffer) = self.port.as_mut().expect("a shaper");
            load(buffer, r, gap);
            let out = collect(&vm::shape(font, plan, features, buffer).unwrap());
            assert_eq!(
                difference(&harfrust(self.reference, r), &out),
                None,
                "{r:?}"
            );
            out
        };
        if r.direction & 1 == 1 {
            out.glyphs.reverse();
        }
        out
    }
}

/// Reshapes around an edit. `None` when no window holds and the run must be shaped whole.
fn edit(
    shaper: &mut Shaper,
    old: &[Glyph],
    old_len: usize,
    new: &Request,
    edited: std::ops::Range<usize>,
) -> Option<Vec<Glyph>> {
    let delta = new.text.len() as isize - old_len as isize;
    let old = Run(old, old_len);
    let mut widen = [0; 2];
    loop {
        let [start, end] = cuts(old, &edited, widen);
        let (mut from, mut to) = (start.0, end.0);
        for _ in 0..MARGIN {
            from = if from > 0 { old.before(from) } else { 0 };
            to = if to < old.len() { old.after(to) } else { to };
        }
        let from = if from == 0 { 0 } else { old.text(from) };
        let to = old.text(to).wrapping_add_signed(delta);
        let window_end = old.text(end.0).wrapping_add_signed(delta);
        let window_start = if start.0 == 0 { 0 } else { old.text(start.0) };
        if window_end <= window_start {
            return None;
        }
        let probe = Request {
            item: from..to,
            ..new.clone()
        };
        let gap = (edited.end as isize + delta) as usize;
        let shaped = shaper.shape(&probe, gap);
        let fresh = Run(&shaped.glyphs, to);
        let start_holds = start.0 == 0 || holds(old, fresh, start, 0);
        let end_holds = end.0 == old.len() || holds(old, fresh, end, delta);
        if start_holds && end_holds {
            // A legacy `kern` table flags a whole buffer or none of it.
            let flagged = |g: &Glyph| g.flags & 2 != 0;
            let kept = match shaped.kern_flagged {
                None => true,
                Some(true) => old.0.iter().all(flagged),
                Some(false) => !old.0.iter().all(flagged),
            };
            if !kept {
                return None;
            }
            let (a, b) = (
                fresh.at_or_after(window_start),
                fresh.at_or_after(window_end),
            );
            let mut glyphs = old.0[..start.0].to_vec();
            glyphs.extend(&fresh.0[a..b]);
            glyphs.extend(old.0[end.0..].iter().map(|g| Glyph {
                cluster: g.cluster.wrapping_add_signed(delta as i32),
                ..*g
            }));
            return Some(glyphs);
        }
        for (widen, held) in widen.iter_mut().zip([start_holds, end_holds]) {
            if !held {
                *widen += 1;
                if *widen > WIDENINGS {
                    return None;
                }
            }
        }
    }
}

#[derive(Default, Debug)]
struct Outcome {
    edits: usize,
    windows: usize,
    whole: usize,
    mismatches: usize,
    syllabic_mismatches: usize,
    /// Shapes the program made.
    programmed: usize,
    /// Texts the program refuses, which only the port edits, if the font has not moved.
    refused: std::collections::BTreeMap<String, usize>,
    units: usize,
    window_units: usize,
    classes: std::collections::BTreeMap<&'static str, usize>,
}

/// Whether a script is shaped by syllable (Indic, Khmer, Myanmar and universal shapers).
///
/// The engine's cuts are not exact there with HarfRust or its port, because HarfRust carries state across the whole buffer that no glyph
/// flag reports:
/// - the normalizer recomposes only if some cluster of the buffer has several characters, which
///   also reaches well-formed text;
/// - a broken syllable gets no dotted circle when its serial, which wraps after 15, is that of
///   the last broken one.
///
/// Removing both leaves only rare Javanese and Bengali cases of unknown cause. Such mismatches are
/// counted and printed. Every other script must have none, and programs none in any script.
fn syllabic(script: &[u8; 4]) -> bool {
    const OTHER: &[&[u8; 4]] = &[
        b"Latn", b"Cyrl", b"Grek", b"Armn", b"Geor", b"Arab", b"Syrc", b"Hebr", b"Thai", b"Laoo",
        b"Hang", b"Hani", b"Hira", b"Kana", b"Bopo", b"Copt", b"Cher", b"Zyyy", b"Zinh",
    ];
    !OTHER.contains(&script)
}

fn continue_with(glyphs: &mut Vec<Glyph>, request: &mut Request, cold: Vec<Glyph>, next: Request) {
    *glyphs = cold;
    *request = next;
}

fn new_worst(worst: &mut usize, len: usize) -> bool {
    let shorter = len < *worst;
    *worst = len.min(*worst);
    shorter
}

/// Edits texts of a font at its default position, or of a program that was moved.
fn run(
    data: &[u8],
    index: u32,
    moved: Option<&vm::program::Program>,
    cases: usize,
    seed: u64,
) -> Result<Outcome, String> {
    let font = FontRef::from_index(data, index).unwrap();
    let options = vm::compiler::Options {
        extents: true,
        ..Default::default()
    };
    let words = match moved {
        Some(_) => Vec::new(),
        None => vm::compiler::compile(&font, options).map_err(|e| e.to_string())?,
    };
    let compiled = (!words.is_empty()).then(|| vm::Font::new(&words).unwrap());
    let reference_data = harfrust::ShaperData::new(&font);
    let reference = reference_data.shaper(&font).build();
    // Either a program for every script or, when asked, the one that ships.
    let every_script = env::var_os("GLYPH_VM_SHIPPED").is_none();
    let own = match moved {
        Some(_) => None,
        None => Some(load_with(&font, every_script)?),
    };
    let program = moved.or(own.as_ref()).ok_or("no program")?;
    let inventory = Inventory::new(&font);
    let mut rng = Rng(seed);
    let mut outcome = Outcome::default();
    let mut worst = usize::MAX;
    while outcome.edits < cases {
        let mut request = inventory.request(&mut rng);
        for _ in 0..rng.below(8) {
            let more = inventory.request(&mut rng);
            if more.script == request.script {
                request.text.push(32);
                request.text.extend(more.text);
            }
        }
        // Whole-run features and monotone clusters, as the engine splices.
        request.features.retain(|f| (f.2, f.3) == (0, u32::MAX));
        request.level = 1 - (rng.below(4) == 0) as u8;
        request.direction = is_rtl(&request.script) as u8;
        // Only programs are asked for text that runs down or up.
        if !UNFINISHED.contains(&&request.script) && rng.below(4) == 0 {
            request.direction = 2 + rng.below(2) as u8;
        }
        request.flags = ENGINE_FLAGS;
        request.item = 0..request.text.len();
        let plan = program_plan(program, &request);
        if plan.is_none() {
            let why = refusal(&font, &request);
            *outcome.refused.entry(why).or_default() += 1;
            if compiled.is_none() {
                continue;
            }
        }
        let mut shaper = Shaper {
            reference: &reference,
            port: compiled.as_ref().map(|font| {
                let (plan, features) = vm_plan(font, &request);
                (font, plan, features, vm::Buffer::default())
            }),
            program: plan.map(|plan| (program, plan, vm::program::Run::default())),
            shaped: 0,
            programmed: 0,
        };
        let mut glyphs = shaper.shape(&request, 0).glyphs;
        for _ in 0..12 {
            let len = request.text.len();
            let is_low =
                |t: &[u16], i: usize| t.get(i).is_some_and(|u| (0xDC00..0xE000).contains(u));
            let mut start = rng.below(len + 1);
            let mut end = (start + rng.below(4)).min(len);
            start = start.saturating_sub(is_low(&request.text, start) as usize);
            end += is_low(&request.text, end) as usize;
            let mut insert: Vec<u16> = inventory.request(&mut rng).text;
            insert.truncate(rng.below(4));
            if insert.last().is_some_and(|u| (0xD800..0xDC00).contains(u)) || is_low(&insert, 0) {
                insert.clear();
            }
            if start == end && insert.is_empty() || len - (end - start) + insert.len() == 0 {
                continue;
            }
            let mut next = request.clone();
            next.text.splice(start..end, insert);
            next.item = 0..next.text.len();
            shaper.shaped = 0;
            let spliced = edit(&mut shaper, &glyphs, len, &next, start..end);
            let window_units = shaper.shaped;
            let cold = shaper.shape(&next, 0).glyphs;
            outcome.edits += 1;
            outcome.units += next.text.len();
            outcome.window_units += window_units;
            match spliced {
                None => outcome.whole += 1,
                Some(spliced) => {
                    outcome.windows += 1;
                    if spliced != cold {
                        if syllabic(&next.script) && shaper.program.is_none() {
                            outcome.syllabic_mismatches += 1;
                            continue_with(&mut glyphs, &mut request, cold, next);
                            continue;
                        }
                        outcome.mismatches += 1;
                        let shaped = |glyphs| Shaped {
                            glyphs,
                            kern_flagged: None,
                            skipped: None,
                        };
                        let (a, b) = (shaped(cold.clone()), shaped(spliced));
                        let class = difference(&a, &b).unwrap();
                        *outcome.classes.entry(class).or_default() += 1;
                        if new_worst(&mut worst, next.text.len()) {
                            let rows = a.glyphs.iter().zip(&b.glyphs).filter(|(a, b)| a != b);
                            let rows: Vec<_> = rows.take(6).collect();
                            eprintln!(
                                "{class}: {next:?} old {:04X?}\nedit {start}..{end} {rows:#?}",
                                request.text
                            );
                        }
                    }
                }
            }
            glyphs = cold;
            request = next;
        }
        outcome.programmed += shaper.programmed;
    }
    Ok(outcome)
}

#[test]
fn spliced_windows_equal_cold_shapes() {
    let root = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../../benches/fixtures/fonts/"
    );
    let mut paths: Vec<String> = [
        "inter-v4.1/Inter-Regular.ttf",
        "amiri-1.002/Amiri-Regular.ttf",
        "fredoka-issue-216/Fredoka-Regular.ttf",
        "noto-sans-devanagari/NotoSansDevanagari.ttf",
    ]
    .map(|p| format!("{root}{p}"))
    .into();
    if let Ok(more) = env::var("GLYPH_VM_FONTS") {
        paths.extend(more.split(':').map(String::from));
    }
    let cases = env::var("GLYPH_VM_CASES").map_or(20_000, |v| v.parse().unwrap());
    let results: Vec<_> = std::thread::scope(|scope| {
        let chunks = paths.chunks(paths.len().div_ceil(number("GLYPH_VM_THREADS", 6) as usize));
        let workers: Vec<_> = chunks
            .map(|chunk| {
                scope.spawn(move || {
                    let one = |face: &String| {
                        // A face of a collection is named by its number.
                        let (path, index) = match face.rsplit_once('#') {
                            Some((path, index)) => (path, index.parse().unwrap()),
                            None => (&face[..], 0),
                        };
                        let data = fs::read(path).unwrap();
                        (face.clone(), run(&data, index, None, cases, 7))
                    };
                    chunk.iter().map(one).collect::<Vec<_>>()
                })
            })
            .collect();
        workers
            .into_iter()
            .flat_map(|w| w.join().unwrap())
            .collect()
    });
    let mut bad = 0;
    for (path, outcome) in results {
        let outcome = outcome.unwrap();
        println!("{}: {outcome:?}", path.rsplit('/').next().unwrap());
        bad += outcome.mismatches;
    }
    assert_eq!(bad, 0, "spliced windows differ from cold shapes");
}

/// The same for fonts that vary, somewhere in their design spaces and also down the page.
#[test]
fn spliced_windows_equal_cold_shapes_when_moved() {
    let mut fonts: Vec<(String, Vec<u8>)> = Vec::new();
    for (seed, path) in [
        "inter-v4.1/Inter-Regular.ttf",
        "fredoka-issue-216/Fredoka-Regular.ttf",
        "noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf",
    ]
    .into_iter()
    .cycle()
    .take(6)
    .enumerate()
    {
        let data = fs::read(repository(&format!("benches/fixtures/fonts/{path}"))).unwrap();
        let varied = made::varied(&FontRef::new(&data).unwrap(), seed as u64 + 50);
        fonts.push((format!("{path} {seed}"), varied));
    }
    if let Ok(more) = env::var("GLYPH_VM_FONTS") {
        fonts.extend(more.split(':').map(|p| (p.into(), fs::read(p).unwrap())));
    }
    let cases = number("GLYPH_VM_CASES", 2_000) as usize;
    let mut bad = 0;
    for (name, data) in &fonts {
        let font = FontRef::from_index(data, 0).unwrap();
        let bytes = lower_program(&font, true).unwrap();
        let mut program = vm::program::Program::new(&bytes).unwrap();
        let mut rng = Rng(11);
        for seed in 0..3 {
            let axes = 0..program.axes().len();
            let place: Vec<_> = axes.map(|_| rng.below(0x8001) as i32 - 0x4000).collect();
            let place: Vec<_> = place.into_iter().map(|at| at as i16).collect();
            program.set_position(&place);
            let outcome = run(data, 0, Some(&program), cases, seed).unwrap();
            println!("{name} at {place:?}: {outcome:?}");
            bad += outcome.mismatches;
        }
    }
    assert_eq!(bad, 0, "spliced windows differ from cold shapes");
}
