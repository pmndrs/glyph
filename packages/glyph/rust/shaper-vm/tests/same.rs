//! A record of what the program core gives, to compare builds of it: a hash of the output of each
//! request goes to `GLYPH_VM_RECORD`. The requests are those frozen from HarfBuzz, and made up ones
//! for each of `GLYPH_VM_FONTS`; the same seed makes the same requests whatever the build.
//! What is refused goes there too, and is counted by reason: a request that should have been shaped,
//! or a font that should have loaded, fails the test. `bench/same.sh` compares commits with it.

mod support;

use pmndrs_glyph_harfbuzz_oracle as harfbuzz;
use pmndrs_glyph_shaper_vm::program;
use read_fonts::FontRef;
use std::collections::BTreeMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::Write;
use support::*;

fn hash(shaped: &Shaped) -> u64 {
    let mut hasher = DefaultHasher::new();
    for g in &shaped.glyphs {
        (g.id, g.cluster, g.flags, g.advance, g.offset).hash(&mut hasher);
    }
    hasher.finish()
}

fn from_frozen(r: &harfbuzz::Request) -> Request {
    let language = r.language.as_deref();
    let features = r.features.iter();
    Request {
        text: r.text.clone(),
        item: r.item.clone(),
        direction: r.direction,
        script: r.script,
        // Those of the frozen requests name an OpenType system: `language_of` ends in its tag.
        language: language.and_then(|l| {
            let tag = l
                .rsplit('-')
                .find(|part| part.len() == 4 || part.len() == 3)?;
            Some(read_fonts::types::Tag::new_checked(tag.to_uppercase().as_bytes()).ok()?)
        }),
        features: features.map(|f| (f.tag, f.value, f.start, f.end)).collect(),
        level: r.level,
        flags: r.flags,
    }
}

#[test]
fn record() {
    let Ok(path) = std::env::var("GLYPH_VM_RECORD") else {
        return;
    };
    let mut out = std::io::BufWriter::new(std::fs::File::create(path).unwrap());
    let mut run = program::Run::default();
    let mut left_out = BTreeMap::<String, usize>::new();
    let mut shape =
        |name: &str, font: &program::Program, tables: &FontRef, number: usize, r: &Request, gap| {
            let Some(plan) = program_plan(font, r) else {
                // This fails for what is not known to be unfinished.
                let reason = refusal(tables, r);
                writeln!(out, "{name} {number} refused: {reason}").unwrap();
                *left_out.entry(reason).or_default() += 1;
                return None;
            };
            program::shape(font, &plan, &program_text(r, &ranges(r), gap), &mut run)
                .expect("shapes");
            let shaped = program_shaped(&run);
            writeln!(out, "{name} {number} {:016x}", hash(&shaped)).unwrap();
            Some(shaped)
        };
    let (mut right, mut all) = (0, 0);
    for font in harfbuzz::frozen::all().unwrap() {
        let tables = FontRef::from_index(&font.data, 0).unwrap();
        let program = load_program(&tables).unwrap_or_else(|e| panic!("{}: {e}", font.font));
        for (number, (request, expected)) in font.cases.iter().enumerate() {
            let request = from_frozen(request);
            let Some(shaped) = shape(&font.font, &program, &tables, number, &request, 0) else {
                continue;
            };
            let glyphs = shaped.glyphs.iter().map(|g| harfbuzz::Glyph {
                id: g.id,
                cluster: g.cluster,
                flags: g.flags & 7,
                advance: g.advance,
                offset: g.offset,
            });
            all += 1;
            right += harfbuzz::compare(expected, &glyphs.collect::<Vec<_>>()).is_ok() as usize;
        }
    }
    println!("frozen: {right} of {all} as HarfBuzz");
    let (mut fonts_left_out, mut shaped) = (Vec::new(), 0);
    let fonts = std::env::var("GLYPH_VM_FONTS").unwrap_or_default();
    for path in fonts.split(':').filter(|p| !p.is_empty()) {
        let data = std::fs::read(path).unwrap();
        let font = FontRef::from_index(&data, 0).unwrap();
        let program = match load_program(&font) {
            Ok(program) => program,
            Err(error) => {
                fonts_left_out.push(format!("{path}: {error}"));
                continue;
            }
        };
        let mut inventory = Inventory::new(&font).with_absent();
        inventory.vertical = true;
        let mut rng = Rng(number("GLYPH_VM_SEED", 1));
        for case in 0..number("GLYPH_VM_CASES", 6_000) as usize {
            let request = inventory.request(&mut rng);
            let gap = rng.below(request.text.len() + 1);
            shaped += shape(path, &program, &font, case, &request, gap).is_some() as usize;
        }
    }
    println!("made up: {shaped} shaped; left out of all: {left_out:?}");
    fonts_left_out
        .iter()
        .for_each(|f| println!("font left out: {f}"));
    let unexpected = |f: &&String| !may_refuse(f.split_once(": ").unwrap().1);
    assert_eq!(fonts_left_out.iter().find(unexpected), None);
}
