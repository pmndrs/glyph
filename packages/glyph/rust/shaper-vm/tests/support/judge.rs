//! HarfBuzz as the judge of a whole font, and what came of each of its glyphs and texts.

use super::support::*;
use pmndrs_glyph_harfbuzz_oracle as hb;
use std::collections::BTreeMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

/// What was compared, left out and found wrong.
#[derive(Default)]
pub struct Counts {
    pub counts: BTreeMap<String, usize>,
    pub wrong: Vec<String>,
}

impl Counts {
    pub fn add(&mut self, what: impl Into<String>, n: usize) {
        *self.counts.entry(what.into()).or_default() += n;
    }
    pub fn count(&mut self, what: impl Into<String>) {
        self.add(what, 1);
    }
    pub fn of(&self, what: &str) -> usize {
        self.counts.get(what).copied().unwrap_or(0)
    }
    pub fn merge(&mut self, other: Self) {
        for (what, n) in other.counts {
            self.add(what, n);
        }
        self.wrong.extend(other.wrong);
    }
    pub fn print(&self) {
        for (what, n) in &self.counts {
            println!("COUNT {n} {what}");
        }
    }
}

pub const WAYS: [&str; 4] = ["to the right", "to the left", "down", "up"];

/// Compares a text with HarfBuzz, and counts it by its way, or by why it is left out.
pub fn compare_text(
    font: &read_fonts::FontRef,
    program: &pmndrs_glyph_shaper_vm::program::Program,
    judge: &hb::Font,
    r: &Request,
    run: &mut pmndrs_glyph_shaper_vm::program::Run,
    found: &mut Counts,
) {
    let way = WAYS[r.direction as usize];
    let Some(plan) = program_plan(program, r) else {
        match refusal_of(font, r) {
            Ok(why) => found.count(format!("texts left out: {why}")),
            Err(why) => {
                found.count(format!("texts wrong, {way}: {why}"));
                found.wrong.push(format!("{why}: {r:?}"));
            }
        }
        return;
    };
    let ranges = ranges(r);
    let text = program_text(r, &ranges, r.text.len() / 2);
    let done = pmndrs_glyph_shaper_vm::program::shape(program, &plan, &text, run);
    // Where one of them gives up, the other has to.
    let ends = judge.try_shape(&asked(r)).is_some();
    let trouble = match done {
        Err(_) if !ends => return found.count(format!("texts {way} without an end")),
        Err(why) => Some(why.to_string()),
        Ok(()) if !ends => Some("a text HarfBuzz finds no end of".to_owned()),
        Ok(()) => None,
    };
    if let Some(why) = trouble {
        found.count(format!("texts wrong, {way}: {why}"));
        found.wrong.push(format!("{way}, {why}: {r:?}"));
        return;
    }
    let actual = program_shaped(run).glyphs;
    found.count(format!("texts {way}"));
    let differs = differs(judge, r, &actual);
    if let Some(known @ (CIRCLES | AROUND | UNPROVED | JOINERS | MODIFIERS)) = differs {
        found.count(format!("texts {way}: {known}"));
    } else if let Some(what) = differs {
        found.count(format!("texts wrong, {way}: {what}"));
        let text = String::from_utf16_lossy(&r.text);
        let expected = judge.shape(&asked(r));
        found.wrong.push(format!(
            "{way}, {what}: {text:?}, {r:?}\nexpected {expected:?}\nactual {actual:?}"
        ));
    }
}

/// A request in HarfBuzz's terms.
pub fn asked(r: &Request) -> hb::Request {
    let feature = |f: &([u8; 4], u32, u32, u32)| hb::Feature::ranged(f.0, f.1, f.2, f.3);
    hb::Request {
        text: r.text.clone(),
        item: r.item.clone(),
        direction: r.direction,
        script: r.script,
        language: r.language.map(|l| hb::language_of(l.to_be_bytes())),
        features: r.features.iter().map(feature).collect(),
        starts: Vec::new(),
        level: r.level,
        flags: r.flags,
    }
}

/// Text against its script with text around it, for which HarfBuzz 15.2.0 differs from itself: as
/// part of the whole it gives what the program does. https://github.com/harfbuzz/harfbuzz/pull/7022
/// corrects that and the next two.
pub const AROUND: &str = "corrected after 15.2.0: what is around turned text";
/// The same where HarfBuzz does not call the ends safe to break, so that nothing is proved.
pub const UNPROVED: &str = "corrected after 15.2.0, not proved: what is around turned text";
/// Turned text with a joiner, which 15.2.0 lets join the letter on the wrong side of its own. Only
/// `HARFBUZZ_LIBRARY` with the correction can prove it.
pub const JOINERS: &str = "corrected after 15.2.0, not proved: joiners in turned text";

/// Letters with an emoji modifier in turned text. HarfBuzz joins them over it, with the correction
/// too, but not when the text has a joiner anywhere.
pub const MODIFIERS: &str = "waiting for the owner: letters with emoji modifiers in turned text";

/// Which of these a difference is, if any.
pub fn corrected(font: &hb::Font, r: &hb::Request, actual: &[hb::Glyph]) -> Option<&'static str> {
    let bare = |glyphs: &[hb::Glyph]| -> Vec<_> {
        let bare = |g: &hb::Glyph| (g.id, g.cluster, g.advance, g.offset);
        glyphs.iter().map(bare).collect()
    };
    if !font.is_turned(r) {
        return None;
    }
    if r.text[r.item.clone()].contains(&0x200D) {
        return Some(JOINERS);
    }
    let is_modifier = |pair: &[u16]| pair[0] == 0xD83C && (0xDFFB..=0xDFFF).contains(&pair[1]);
    if r.text[r.item.clone()].windows(2).any(is_modifier) {
        return Some(MODIFIERS);
    }
    if r.item.len() == r.text.len() {
        return None;
    }
    match font.within(r) {
        None => Some(UNPROVED),
        Some(whole) => (bare(&whole) == bare(actual)).then_some(AROUND),
    }
}

const CIRCLES: &str = "circles that HarfBuzz leaves out";

/// What a result falls short in. More flags than HarfBuzz sets are right.
pub fn differs(font: &hb::Font, r: &Request, actual: &[Glyph]) -> Option<&'static str> {
    let request = asked(r);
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
        return Some(CIRCLES);
    }
    if let Some(why) = corrected(font, &request, &actual) {
        return Some(why);
    }
    let expected = font.shape(&request);
    let ids =
        |glyphs: &[hb::Glyph]| -> Vec<_> { glyphs.iter().map(|g| (g.id, g.cluster)).collect() };
    let places =
        |glyphs: &[hb::Glyph]| -> Vec<_> { glyphs.iter().map(|g| (g.advance, g.offset)).collect() };
    Some(if ids(&expected) != ids(&actual) {
        "other glyphs"
    } else if places(&expected) != places(&actual) {
        "places"
    } else {
        "flags"
    })
}

/// The fonts of the list `GLYPH_VM_FACES` names, and whether there is one.
pub fn listed(fixtures: &[&str]) -> (Vec<String>, bool) {
    match std::env::var("GLYPH_VM_FACES") {
        Ok(list) => {
            let list = std::fs::read_to_string(list).expect("a list of fonts");
            let path = |line: &str| line.rsplit('\t').next().unwrap_or_default().to_owned();
            (list.lines().map(path).collect(), true)
        }
        Err(_) => {
            let path = |name: &&str| repository(&format!("benches/fixtures/fonts/{name}"));
            (fixtures.iter().map(path).collect(), false)
        }
    }
}

/// Checks each font, two at a time, and prints what came of it. Fonts of a list may be refused for
/// the reasons `may_refuse` knows, others for none.
pub fn check_all(
    faces: &[String],
    is_list: bool,
    check: impl Fn(&[u8], u32) -> Result<Counts, String> + Sync,
) -> Counts {
    let (next, total) = (AtomicUsize::new(0), Mutex::new(Counts::default()));
    let work = || {
        while let Some(face) = faces.get(next.fetch_add(1, Ordering::Relaxed)) {
            let (path, index) = match face.rsplit_once('#') {
                Some((path, index)) => (path, index.parse().unwrap_or(0)),
                None => (&face[..], 0),
            };
            let checked = std::fs::read(path)
                .map_err(|e| e.to_string())
                .and_then(|data| {
                    let checked = AssertUnwindSafe(|| check(&data, index));
                    catch_unwind(checked).unwrap_or_else(|_| Err("a panic".into()))
                });
            let mut total = total.lock().unwrap();
            total.count("fonts");
            match checked {
                Ok(mut found) => {
                    if let Some(first) = found.wrong.first() {
                        println!("WRONG {face}: {} places, {first}", found.wrong.len());
                        total.count("fonts wrong");
                        found.wrong.truncate(1);
                    }
                    total.merge(found);
                }
                Err(why) => {
                    println!("REFUSED {face}: {why}");
                    total.count(format!("fonts refused: {why}"));
                    if !is_list || !may_refuse(&why) {
                        total.count("fonts wrong");
                    }
                }
            }
        }
    };
    std::thread::scope(|scope| {
        for _ in 0..2 {
            scope.spawn(work);
        }
    });
    total.into_inner().unwrap()
}
