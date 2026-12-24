//! A program for a font's own scripts gives what the program for every script gives, for all text
//! these scripts are written with, and shapes text of others as common characters.
//! Only the offset of the glyph for missing characters may differ.
//! `GLYPH_VM_FONTS` names more fonts, with `GLYPH_VM_CASES` and `GLYPH_VM_SEED`. With
//! `GLYPH_VM_OUTSIDE` text of any kind is compared too and differences are counted.

mod support;

use pmndrs_glyph_shaper_vm::compiler::{compile, program::own::Own, program::scripts_of, Options};
use pmndrs_glyph_shaper_vm::program::{self, Program};
use read_fonts::FontRef;
use std::collections::BTreeMap;
use support::*;

/// Glyph, cluster, flags, advance and offset.
type Glyphs = Vec<(u32, u32, u32, (i32, i32), (i32, i32))>;

/// 0 for scripts written from left to right, 1 from right to left, and 2 either way.
fn way(script: [u8; 4]) -> usize {
    match &script {
        b"Hung" | b"Ital" | b"Runr" | b"Tfng" => 2,
        _ => is_rtl(&script) as usize,
    }
}

fn shaped(font: &Program, r: &Request, gap: usize) -> Option<Glyphs> {
    let mut run = program::Run::default();
    let plan = program_plan(font, r)?;
    program::shape(font, &plan, &program_text(r, &ranges(r), gap), &mut run).expect("shapes");
    let glyphs = program_shaped(&run).glyphs.into_iter();
    Some(
        glyphs
            // Where a missing mark goes, and that it has no room, is not kept for fonts without marks.
            .map(|g| {
                let (advance, offset) = if g.id == 0 {
                    ((0, 0), (0, 0))
                } else {
                    (g.advance, g.offset)
                };
                (g.id, g.cluster, g.flags, advance, offset)
            })
            .collect(),
    )
}

/// Whether glyphs are the same, and marked at most where the others are: a program that knows which
/// characters there are has fewer to be wary of.
fn is_like(own: &Option<Glyphs>, whole: &Option<Glyphs>) -> bool {
    let (Some(own), Some(whole)) = (own, whole) else {
        return own.is_none() && whole.is_none();
    };
    let pairs = own.iter().zip(whole);
    own.len() == whole.len()
        && pairs
            .into_iter()
            .all(|(a, b)| (a.0, a.1, a.3, a.4) == (b.0, b.1, b.3, b.4) && a.2 & !b.2 == 0)
}

/// Leaves only what text of a script is written with, and the font has.
fn restrict(request: &mut Request, script: [u8; 4], font: &Own) {
    let text = Own::named([script].into());
    let mut at = 0;
    let all: Vec<_> = char::decode_utf16(request.text.iter().copied()).collect();
    for c in all {
        let units = c.as_ref().map_or(1, |c| c.len_utf16());
        if c.is_ok_and(|c| !(text.writes(c as u32) && font.is_for(c as u32))) {
            request.text[at..at + units].fill(b' ' as u16);
        }
        at += units;
    }
}

#[test]
fn own_scripts_are_whole() {
    let root = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../../benches/fixtures/fonts/"
    );
    let mut fonts: Vec<String> = [
        "inter-v4.1/Inter-Regular.ttf",
        "amiri-1.002/Amiri-Regular.ttf",
        "noto-sans-devanagari/NotoSansDevanagari.ttf",
    ]
    .map(|path| format!("{root}{path}"))
    .into();
    let more = std::env::var("GLYPH_VM_FONTS").unwrap_or_default();
    fonts.extend(more.split(':').filter(|p| !p.is_empty()).map(String::from));
    let mut different = 0;
    let (mut fonts_left_out, mut left_out) = (Vec::new(), BTreeMap::<String, usize>::new());
    for path in fonts {
        let data = std::fs::read(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
        let font = FontRef::from_index(&data, 0).unwrap();
        let [own, whole] = match [false, true].map(|every| load_with(&font, every)) {
            [Ok(own), Ok(whole)] => [own, whole],
            [own, whole] => {
                let [own, whole] = [own, whole].map(|p| p.err());
                assert_eq!(own, whole, "{path}");
                fonts_left_out.push(format!("{path}: {}", own.unwrap()));
                continue;
            }
        };
        let options = Options {
            extents: true,
            ..Default::default()
        };
        let scripts = scripts_of(&compile(&font, options).unwrap()).unwrap();
        let mut inventory = Inventory::new(&font).with_absent();
        inventory.vertical = true;
        let mut rng = Rng(number("GLYPH_VM_SEED", 1));
        let (mut compared, mut others) = (0, 0);
        let (mut outside, mut examples) = (BTreeMap::new(), Vec::new());
        for _ in 0..number("GLYPH_VM_CASES", 3_000) {
            let mut request = inventory.request(&mut rng);
            let gap = rng.below(request.text.len() + 1);
            if !scripts.has(&request.script) {
                // Its positions come from another place even in a font without it.
                if request.script == *b"Hebr" {
                    continue;
                }
                // Another script is common characters, but runs its own way: all of a way are alike.
                let mut common = request.clone();
                common.script = [*b"Zyyy", *b"Lydi", *b"Ital"][way(request.script)];
                others += 1;
                assert_eq!(
                    shaped(&own, &request, gap),
                    shaped(&own, &common, gap),
                    "{path}"
                );
                continue;
            }
            let Some(wanted) = shaped(&whole, &request, gap) else {
                assert_eq!(shaped(&own, &request, gap), None, "{path}: {request:?}");
                *left_out.entry(refusal(&font, &request)).or_default() += 1;
                continue;
            };
            if std::env::var_os("GLYPH_VM_OUTSIDE").is_some()
                && shaped(&own, &request, gap).as_ref() != Some(&wanted)
            {
                *outside
                    .entry(String::from_utf8_lossy(&request.script).into_owned())
                    .or_insert(0) += 1;
                if examples.len() < 3 {
                    examples.push(String::from_utf16_lossy(&request.text));
                }
            }
            let script = request.script;
            restrict(&mut request, script, &scripts);
            compared += 1;
            if !is_like(&shaped(&own, &request, gap), &shaped(&whole, &request, gap)) {
                different += 1;
                if different < 5 {
                    println!("{path}: {request:?}");
                    println!(
                        "{:?}\n{:?}",
                        shaped(&own, &request, gap),
                        shaped(&whole, &request, gap)
                    );
                }
            }
        }
        println!("{path}: {compared} compared, {others} of other scripts; outside {outside:?} {examples:?}");
    }
    println!("left out: {left_out:?}, fonts {fonts_left_out:?}");
    assert_eq!(different, 0);
    let unexpected = |f: &&String| !may_refuse(f.split_once(": ").unwrap().1);
    assert_eq!(fonts_left_out.iter().find(unexpected), None);
}

/// Signs that are never seen count for what they are among letters of any script.
#[test]
fn signs_of_other_scripts_that_are_never_seen_are_known() {
    let root = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../../benches/fixtures/fonts/"
    );
    for (path, script, letters) in [
        (
            "inter-v4.1/Inter-Regular.ttf",
            b"Latn",
            ["k", "e\u{301}", "\u{301}"],
        ),
        (
            "amiri-1.002/Amiri-Regular.ttf",
            b"Arab",
            ["\u{628}", "\u{64E}", "\u{627}"],
        ),
        (
            "noto-sans-devanagari/NotoSansDevanagari.ttf",
            b"Deva",
            ["\u{92F}\u{93F}", "\u{94D}", "\u{93F}"],
        ),
    ] {
        let data = std::fs::read(format!("{root}{path}")).unwrap();
        let font = FontRef::new(&data).unwrap();
        let [own, whole] = [false, true].map(|every| load_with(&font, every).unwrap());
        for sign in "\u{180B}\u{180F}\u{180E}\u{17B4}\u{34F}\u{200D}".chars() {
            for [a, b, c] in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 1, 0], [2, 2, 0]] {
                let [a, b, c] = [a, b, c].map(|i: usize| letters[i]);
                for text in [
                    format!("{sign}{a}{b}"),
                    format!("{a}{sign}{b}"),
                    format!("{a}{sign}{b}{sign}{c}"),
                ] {
                    for flags in [0x40, 0x44] {
                        let mut r = Request::new(&text, is_rtl(script) as u8, script);
                        (r.level, r.flags) = (1, flags);
                        let [own, whole] = [&own, &whole].map(|font| shaped(font, &r, 0));
                        assert!(is_like(&own, &whole), "{r:?}\n{own:?}\n{whole:?}");
                    }
                }
            }
        }
    }
}
