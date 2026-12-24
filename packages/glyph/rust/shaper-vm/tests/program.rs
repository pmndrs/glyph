//! The shaping program against the same judge as the VM: `support` generates and compares, this
//! only supplies the other shaper.

#[path = "support/judge.rs"]
#[allow(dead_code)]
mod judge;
mod support;

use pmndrs_glyph_harfbuzz_oracle as oracle;
use pmndrs_glyph_shaper_vm::{compiler::program::compile, program};
use read_fonts::tables::gdef::CaretValue;
use read_fonts::tables::glyf::Glyph as Outline;
use read_fonts::types::{GlyphId, Tag};
use read_fonts::{FontRef, TableProvider};
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::{env, fs};
use support::*;

/// Refused requests by reason, which are not compared.
type Refused = BTreeMap<String, usize>;

const BEYOND: u32 = 4;

/// Glyphs marked where the reference marks nothing. Many of its places are wrong to join at.
const MORE_BREAKS: &str = "glyphs more unsafe to break";
const MORE_CONCATS: &str = "glyphs more unsafe to concatenate";

/// What HarfBuzz makes of a request. Of the flags, only what this shaper alone says is taken from
/// its own result: `joined_wrong` checks that.
fn harfbuzz(font: &oracle::Font, r: &Request, actual: &Shaped) -> Shaped {
    let feature = |f: &([u8; 4], u32, u32, u32)| oracle::Feature::ranged(f.0, f.1, f.2, f.3);
    let request = oracle::Request {
        text: r.text.clone(),
        item: r.item.clone(),
        direction: r.direction,
        script: r.script,
        language: r.language.map(language_of),
        features: r.features.iter().map(feature).collect(),
        starts: Vec::new(),
        level: r.level,
        flags: r.flags,
    };
    let glyphs = font.shape(&request);
    let mut expected = given(&glyphs, actual);
    if r.flags & 0x180 == 0x100 {
        for (e, a) in expected.glyphs.iter_mut().zip(&actual.glyphs) {
            e.flags = e.flags & 3 | a.flags & BEYOND;
        }
    }
    if shortfall(&expected, actual).is_some() {
        // HarfBuzz takes some syllables for one far away and leaves their circles out. What it
        // calls unsafe to concatenate depends on them too, so there only the join check counts.
        let mut glyphs = plain(actual);
        glyphs.iter_mut().for_each(|g| g.flags |= 2);
        if font
            .check(&request, &glyphs)
            .is_ok_and(|extra| extra.circles != 0)
        {
            return actual.clone();
        }
    }
    expected
}

fn plain(shaped: &Shaped) -> Vec<oracle::Glyph> {
    let glyph = |g: &Glyph| oracle::Glyph {
        id: g.id,
        cluster: g.cluster,
        flags: g.flags,
        advance: g.advance,
        offset: g.offset,
    };
    shaped.glyphs.iter().map(glyph).collect()
}

fn given(glyphs: &[oracle::Glyph], actual: &Shaped) -> Shaped {
    let glyph = |g: &oracle::Glyph| Glyph {
        id: g.id,
        cluster: g.cluster,
        flags: g.flags,
        advance: g.advance,
        offset: g.offset,
    };
    Shaped {
        glyphs: glyphs.iter().map(glyph).collect(),
        kern_flagged: actual.kern_flagged,
        skipped: None,
    }
}

fn fuzz_program(
    data: &[u8],
    seed: u64,
    cases: usize,
    extra: &[Request],
) -> Result<(Tally, Refused), String> {
    // The first font of a collection stands for the others.
    let font = FontRef::from_index(data, 0).map_err(|e| e.to_string())?;
    let compiled = load_program(&font)?;
    assert_facts(&font, &compiled);
    let reference = oracle::Font::new(data, 0)?;
    let mut inventory = Inventory::new(&font).with_absent();
    inventory.vertical = true;
    let refused = Mutex::new(Refused::new());
    let more = [Mutex::new(0), Mutex::new(0)];
    thread_local!(static RUN: std::cell::RefCell<program::Run> = Default::default());
    let tally = run(&inventory, seed, cases, extra, |r, _, gap| {
        let Some(plan) = program_plan(&compiled, r) else {
            *refused
                .lock()
                .unwrap()
                .entry(refusal(&font, r))
                .or_default() += 1;
            let nothing = || Shaped {
                glyphs: Vec::new(),
                kern_flagged: None,
                skipped: None,
            };
            return (nothing(), nothing());
        };
        RUN.with_borrow_mut(|run| {
            program::shape(&compiled, &plan, &program_text(r, &ranges(r), gap), run)
                .expect("shapes");
            let actual = program_shaped(run);
            let mut expected = harfbuzz(&reference, r, &actual);
            if shortfall(&expected, &actual).is_none() {
                let mut wider = [0; 2];
                for (e, a) in expected.glyphs.iter_mut().zip(&actual.glyphs) {
                    wider[0] += (a.flags & !e.flags & 1 != 0) as usize;
                    wider[1] += (a.flags & !e.flags & 2 != 0) as usize;
                    e.flags |= a.flags & 7;
                }
                *more[0].lock().unwrap() += wider[0];
                *more[1].lock().unwrap() += wider[1];
                if let Some(wrong) = joined_wrong(&compiled, &plan, r, &actual, gap) {
                    return wrong;
                }
            } else if let Some(why) =
                judge::corrected(&reference, &judge::asked(r), &plain(&actual))
            {
                *refused.lock().unwrap().entry(why.into()).or_default() += 1;
                return (actual.clone(), actual);
            }
            (expected, actual)
        })
    })?;
    let [breaks, concats] = more.map(|n| n.into_inner().unwrap());
    for (what, n) in [(MORE_BREAKS, breaks), (MORE_CONCATS, concats)] {
        if n != 0 {
            refused.lock().unwrap().insert(what.into(), n);
        }
    }
    Ok((tally, refused.into_inner().unwrap()))
}

/// Takes a text apart at two places the program calls safe, joins what is before the one and after
/// the other, and compares that with the shape of such a text. What is wrong is given with flag 8.
fn joined_wrong(
    program: &program::Program,
    plan: &program::Plan,
    r: &Request,
    whole: &Shaped,
    chance: usize,
) -> Option<(Shaped, Shaped)> {
    const WHOLE: (u32, u32) = (0, u32::MAX);
    let is_whole = r.item == (0..r.text.len()) && r.features.iter().all(|f| (f.2, f.3) == WHOLE);
    if !is_whole || r.level != 0 || r.flags & 0x40 == 0 {
        return None;
    }
    let all = r.text.len() <= 12;
    let find = |r: &Request, whole: &Shaped, chance| {
        let beyond = || wrong_join(program, plan, r, whole, chance, BEYOND);
        let wrong = wrong_join(program, plan, r, whole, chance, 3);
        if r.flags & 0x180 == 0x100 {
            wrong.or_else(beyond)
        } else {
            wrong
        }
    };
    let mut wrong = find(r, whole, (!all).then_some(chance))?;
    // The shortest text that is still wrong, taking away one unit after another.
    let mut shortest = r.clone();
    let mut at = 0;
    while at < shortest.text.len() {
        let mut shorter = shortest.clone();
        shorter.text.remove(at);
        shorter.item = 0..shorter.text.len();
        let mut run = program::Run::default();
        let text = program_text(&shorter, &[], 0);
        program::shape(program, plan, &text, &mut run).expect("shapes");
        match find(&shorter, &program_shaped(&run), None) {
            Some(found) => (wrong, shortest, at) = (found, shorter, 0),
            None => at += 1,
        }
    }
    let ((i, j), wrong) = wrong;
    let hex = |units: &[u16]| units.iter().map(|u| format!("{u:x} ")).collect::<String>();
    let short = |shaped: &Shaped| -> String {
        let one = |g: &Glyph| format!("{}@{}{:?}{:?} ", g.id, g.cluster, g.advance, g.offset);
        shaped.glyphs.iter().map(one).collect()
    };
    let script = String::from_utf8_lossy(&r.script);
    println!(
        "JOIN {script} {} [{}] 0..{i} and {j}.. {:?}\n  whole  {}\n  joined {}",
        r.direction,
        hex(&shortest.text).trim_end(),
        r.features,
        short(&wrong.0),
        short(&wrong.1)
    );
    Some(wrong)
}

/// The first two places wrong to join at of some, or of all, with the shape of the text and what
/// joining gives. Where only `BEYOND` is not set, the clusters beside the two places have to be the
/// same, and the flag clear in them and in what the text is afterwards.
#[allow(clippy::type_complexity)]
fn wrong_join(
    program: &program::Program,
    plan: &program::Plan,
    r: &Request,
    whole: &Shaped,
    chance: Option<usize>,
    unsafe_flags: u32,
) -> Option<((usize, usize), (Shaped, Shaped))> {
    let backward = r.direction == 1 || r.direction == 3;
    let in_order = |shaped: &Shaped| {
        let mut glyphs = shaped.glyphs.clone();
        if backward {
            glyphs.reverse();
        }
        glyphs
    };
    let glyphs = in_order(whole);
    // Clusters that ascend, as they do at this level.
    let starts = 1..glyphs.len();
    let safe: Vec<usize> = starts
        .filter(|i| {
            glyphs[*i].cluster != glyphs[i - 1].cluster && glyphs[*i].flags & unsafe_flags == 0
        })
        .collect();
    // The clusters before and after a place, when the flag is clear in both.
    let beside = |glyphs: &[Glyph], at: usize| {
        let clusters: Vec<_> = glyphs.chunk_by(|a, b| a.cluster == b.cluster).collect();
        let here = clusters
            .iter()
            .position(|c| c[0].cluster == glyphs[at].cluster)?;
        let both = clusters.get(here - 1..=here)?;
        let is_clear = |c: &&[Glyph]| c.iter().all(|g| g.flags & BEYOND == 0);
        let after = clusters.get(here + 1);
        both.iter().chain(after).all(is_clear).then_some(())?;
        let end = after.map(|c| c[0].cluster as usize);
        Some((both[0][0].cluster as usize, end))
    };
    let around = |at: usize| {
        let (start, end) = beside(&glyphs, at)?;
        let (before, after) = r.text.split_at(glyphs[at].cluster as usize);
        let after = &r.text[r.text.len() - after.len()..end.unwrap_or(r.text.len())];
        Some((&before[start..], after))
    };
    let is_beyond = unsafe_flags == BEYOND;
    let all = safe.iter().flat_map(|a| safe.iter().map(move |b| (*a, *b)));
    let all = all.filter(|(a, b)| a != b);
    let is_same = |(a, b): &(usize, usize)| {
        !is_beyond || around(*a).is_some_and(|text| Some(text) == around(*b))
    };
    let all: Vec<_> = all.filter(is_same).collect();
    let some = chance.map_or((0, all.len()), |chance| (chance * 7, 6));
    for (a, b) in all
        .iter()
        .copied()
        .skip(some.0 % all.len().max(1))
        .take(some.1)
    {
        let [i, j] = [a, b].map(|at| glyphs[at].cluster as usize);
        let cut = |unit: &u16| (0xD800..0xDC00).contains(unit);
        if i == j || cut(&r.text[i - 1]) {
            continue;
        }
        let text = [&r.text[..i], &r.text[j..]].concat();
        let request = Request {
            item: 0..text.len(),
            text,
            ..r.clone()
        };
        let mut run = program::Run::default();
        program::shape(program, plan, &program_text(&request, &[], 0), &mut run).expect("shapes");
        let mut expected = in_order(&program_shaped(&run));
        let place = expected.iter().position(|g| g.cluster as usize == i);
        if is_beyond && place.and_then(|at| beside(&expected, at)).is_none() {
            continue;
        }
        let moved = glyphs[b..].iter().map(|g| Glyph {
            cluster: g.cluster + i as u32 - j as u32,
            ..*g
        });
        let mut actual: Vec<_> = glyphs[..a].iter().copied().chain(moved).collect();
        expected
            .iter_mut()
            .chain(&mut actual)
            .for_each(|g| g.flags = 8);
        if expected != actual {
            let shaped = |glyphs| Shaped {
                glyphs,
                kern_flagged: None,
                skipped: None,
            };
            return Some(((i, j), (shaped(expected), shaped(actual))));
        }
    }
    None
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

/// What HarfBuzz made of the repository's fonts, recorded for machines without it.
#[test]
fn recorded() {
    let mut extra = 0;
    let mut refused = 0;
    for file in oracle::frozen::all().unwrap() {
        let program = load_program(&FontRef::new(&file.data).unwrap()).unwrap();
        for (i, (request, expected)) in file.cases.iter().enumerate() {
            let language = request.language.as_ref().map(|language| {
                let tag = language.strip_prefix("x-hbot-").expect("an OpenType tag");
                read_fonts::types::Tag::from_u32(u32::from_str_radix(tag, 16).unwrap())
            });
            let r = Request {
                text: request.text.clone(),
                item: request.item.clone(),
                direction: request.direction,
                script: request.script,
                language,
                features: request
                    .features
                    .iter()
                    .map(|f| (f.tag, f.value, f.start, f.end))
                    .collect(),
                level: request.level,
                flags: request.flags,
            };
            let Some(plan) = program_plan(&program, &r) else {
                refusal(&FontRef::new(&file.data).unwrap(), &r);
                refused += 1;
                continue;
            };
            let mut run = program::Run::default();
            program::shape(&program, &plan, &program_text(&r, &ranges(&r), 0), &mut run).unwrap();
            let actual = program_shaped(&run);
            let actual = plain(&actual);
            match oracle::compare(expected, &actual) {
                Ok(more) => extra += more.to_break + more.to_concat,
                Err(wrong) => panic!("{} {i}: {request:?}\n{wrong}", file.font),
            }
        }
    }
    println!("{extra} glyphs more unsafe, {refused} refused");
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
    if !tally.samples.is_empty() {
        let samples: Vec<_> = tally.samples.into_values().collect();
        panic!(
            "differs: {}",
            samples.join(
                "
"
            )
        );
    }
}

#[test]
fn amiri() {
    let path = repository("benches/fixtures/fonts/amiri-1.002/Amiri-Regular.ttf");
    let cases = number("GLYPH_VM_CASES", 60_000) as usize;
    let seed = number("GLYPH_VM_SEED", 1);
    let texts = corpus("amiri-regular");
    let (tally, refused) = fuzz_program(&fs::read(path).unwrap(), seed, cases, &texts).unwrap();
    println!(
        "amiri: {} cases, {} glyphs, {:?}, refused {refused:?}",
        tally.cases, tally.glyphs, tally.classes
    );
    if !tally.samples.is_empty() {
        let samples: Vec<_> = tally.samples.into_values().collect();
        panic!(
            "differs: {}",
            samples.join(
                "
"
            )
        );
    }
}

/// A font that attaches marks keeps Hebrew letters and points apart, but not if it only attaches those
/// of other scripts, which HarfBuzz leaves unused for Hebrew.
#[test]
fn hebrew_without_positions_of_its_own() {
    let path = "benches/fixtures/fonts/fredoka-issue-216/Fredoka-Regular.ttf";
    let data = fs::read(repository(path)).unwrap();
    let font = FontRef::new(&data).unwrap();
    let mut table = font
        .table_data(Tag::new(b"GPOS"))
        .unwrap()
        .as_bytes()
        .to_vec();
    let at = table.windows(4).position(|tag| tag == b"hebr").unwrap();
    table[at..at + 4].copy_from_slice(b"hebq");
    let changed = with_tables(&font, &[(*b"GPOS", &table)]);
    let text = Request::new("\u{FB2E}\u{05B8}", 1, b"Hebr");
    let (tally, _) = fuzz_program(&changed, 1, 2_000, &[text]).unwrap();
    assert_eq!(tally.first, None);
}

/// Old and broken fonts: characters mapped to glyph 0, which are missing; segments that overlap;
/// and symbols of which the font says that they are really Arabic ones. All text is as if Latin, since
/// this is not about how letters join.
#[test]
fn character_maps_out_of_the_ordinary() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let one = |platform, encoding, map: &[u8]| {
        [&big_endian(&[0, 1, platform, encoding, 0, 12]), map].concat()
    };
    // Everything but one letter has a glyph of its own.
    let bytes = (0..=255).map(|c| if c == b'e' { 0 } else { c });
    let bytes = [big_endian(&[0, 262, 0]), bytes.collect()].concat();
    // Ends, a gap, starts, what is added, and no lists of glyphs.
    let segments = |ends: [u16; 5], starts: [u16; 5], from: u16| {
        let head = [4, 56, 0, 10, 0, 0, 0];
        let more = [10, 20, 30, 40].map(|by: u16| by.wrapping_sub(from));
        let words = [&head, &ends[..], &[0], &starts, &more, &[1], &[0; 5]];
        big_endian(&words.concat())
    };
    let ends = [0x20, 0x5A, 0x65, 0x7A, 0xFFFF];
    let overlapping = segments(ends, [0x20, 0x41, 0x43, 0x44, 0xFFFF], 0);
    let symbols = |from: u16| {
        let [ends, starts] = [
            [0x3A, 0x5F, 0x80, 0xE0, 0xFFFF - from],
            [0x20, 0x40, 0x60, 0x81, 0xFFFF - from],
        ];
        let private = |sides: [u16; 5]| sides.map(|c| from + c);
        one(3, 0, &segments(private(ends), private(starts), from))
    };
    let mut old = font.table_data(Tag::new(b"OS/2")).unwrap().as_bytes()[..78].to_vec();
    old[..2].fill(0);
    let texts = [
        Request::new("The Zebra, each.", 0, b"Latn"),
        Request::new(
            "\u{628}\u{64E}\u{627} \u{644}\u{627}\u{654}\u{661}",
            1,
            b"Latn",
        ),
    ];
    for (map, page) in [
        (one(1, 0, &bytes), 0),
        (one(3, 1, &overlapping), 0),
        (symbols(0xF000), 0),
        (symbols(0xF100), 0xB2),
        (symbols(0xF200), 0xB3),
        (symbols(0), 0xDE),
    ] {
        old[62] = page;
        let changed = with_tables(&font, &[(*b"cmap", &map), (*b"OS/2", &old)]);
        let compiled = load_program(&FontRef::new(&changed).unwrap()).unwrap();
        let reference = oracle::Font::new(&changed, 0).unwrap();
        let mut run = program::Run::default();
        let mut finds_any = false;
        for r in &texts {
            let plan = program_plan(&compiled, r).unwrap();
            program::shape(&compiled, &plan, &program_text(r, &[], 0), &mut run).unwrap();
            let actual = program_shaped(&run);
            finds_any |= actual.glyphs.iter().any(|glyph| glyph.id != 0);
            let expected = harfbuzz(&reference, r, &actual);
            let details = || format!("{page:X}: {:?}, not {:?}", actual.glyphs, expected.glyphs);
            assert_eq!(shortfall(&expected, &actual), None, "{}", details());
        }
        assert!(finds_any, "{page:X}");
    }
}

/// Two pictures of Noto's color font, with plain fills in place of gradients. The font they are from was
/// made to a draft: its table ends early, so that the last place it names is read from its lists and
/// lies outside of it. HarfBuzz then takes the glyphs by their outlines.
#[test]
fn colors_that_are_broken_anywhere_count_for_nothing() {
    let data = include_bytes!("../oracle/fonts/painted.ttf");
    let font = FontRef::new(data).unwrap();
    let mut draft = font
        .table_data(Tag::new(b"COLR"))
        .unwrap()
        .as_bytes()
        .to_vec();
    draft[30..34].copy_from_slice(&0x20000u32.to_be_bytes());
    let draft = with_tables(&font, &[(*b"COLR", &draft)]);
    // What layers say of their own boxes does not matter either way.
    let mut stale = font
        .table_data(Tag::new(b"glyf"))
        .unwrap()
        .as_bytes()
        .to_vec();
    let loca = font.loca(None).unwrap();
    for at in (3..loca.len()).filter_map(|glyph| loca.get_raw(glyph)) {
        if let Some(top) = stale.get_mut(at as usize + 8..at as usize + 10) {
            top.copy_from_slice(&2000i16.to_be_bytes());
        }
    }
    let stale = with_tables(&font, &[(*b"glyf", &stale)]);
    let texts = [
        Request::new("\u{1F9D4}", 2, b"Zyyy"),
        Request::new("\u{1F3FB}\u{301}", 0, b"Zyyy"),
    ];
    for (data, places) in [
        (&data[..], [-1128, 1056]),
        (&stale, [-1128, 1056]),
        (&draft, [-1126, 1088]),
    ] {
        let compiled = load_program(&FontRef::new(data).unwrap()).unwrap();
        let reference = oracle::Font::new(data, 0).unwrap();
        let mut run = program::Run::default();
        for (r, place) in texts.iter().zip(places) {
            let plan = program_plan(&compiled, r).unwrap();
            program::shape(&compiled, &plan, &program_text(r, &[], 0), &mut run).unwrap();
            let actual = program_shaped(&run);
            let expected = harfbuzz(&reference, r, &actual);
            assert_eq!(shortfall(&expected, &actual), None);
            assert_eq!(actual.glyphs.last().unwrap().offset.1, place);
        }
    }
}

/// A font without characters draws all of them as missing ones, whose marks still go by its box.
#[test]
fn marks_go_by_the_missing_glyph_of_a_font_without_characters() {
    let data = inter_file();
    let none = big_endian(&[
        0, 1, 3, 1, 0, 12, 4, 24, 0, 2, 0, 0, 0, 0xFFFF, 0, 0xFFFF, 1, 0,
    ]);
    let data = with_tables(
        &FontRef::new(&data).unwrap(),
        &[(*b"cmap", &none), (*b"GPOS", &[]), (*b"GDEF", &[])],
    );
    let compiled = load_program(&FontRef::new(&data).unwrap()).unwrap();
    let reference = oracle::Font::new(&data, 0).unwrap();
    let mut run = program::Run::default();
    for direction in [0, 1, 2] {
        let r = Request::new("e\u{301}\u{323}", direction, b"Latn");
        let plan = program_plan(&compiled, &r).unwrap();
        program::shape(&compiled, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
        let actual = program_shaped(&run);
        let expected = harfbuzz(&reference, &r, &actual);
        assert_eq!(shortfall(&expected, &actual), None, "direction {direction}");
    }
}

/// Texts that once came out otherwise than in HarfBuzz.
#[test]
fn texts_that_were_wrong() {
    let devanagari = "noto-sans-devanagari/NotoSansDevanagari.ttf";
    let texts: [&str; 4] = [
        // A reph after several matras and a halant.
        "\u{930}\u{94D}\u{930}\u{942}\u{942}\u{94D}",
        "\u{930}\u{94D}\u{930}\u{93F}\u{942}\u{942}\u{942}\u{94D}",
        // What is ignored after two letters kept apart by a circle.
        "\u{90F}\u{947}\u{2060}",
        "\u{90F}\u{947}\u{200B}\u{AD}\u{905}",
    ];
    let data = fs::read(repository(&format!("benches/fixtures/fonts/{devanagari}"))).unwrap();
    let compiled = load_program(&FontRef::new(&data).unwrap()).unwrap();
    let reference = oracle::Font::new(&data, 0).unwrap();
    let mut run = program::Run::default();
    for text in texts {
        let r = Request::new(text, 0, b"Deva");
        let plan = program_plan(&compiled, &r).unwrap();
        program::shape(&compiled, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
        let actual = program_shaped(&run);
        let expected = harfbuzz(&reference, &r, &actual);
        let details = || format!("{:?}, not {:?}", actual.glyphs, expected.glyphs);
        assert_eq!(
            shortfall(&expected, &actual),
            None,
            "{text:?}: {}",
            details()
        );
    }
}

/// A table whose languages each require some feature, whatever else they list.
fn requiring(font: &FontRef, name: &[u8; 4], rng: &mut Rng) -> Vec<u8> {
    let table = font.table_data(Tag::new(name)).unwrap();
    let mut table = table.as_bytes().to_vec();
    let word = |table: &[u8], at: usize| u16::from_be_bytes([table[at], table[at + 1]]) as usize;
    let [scripts, features] = [4, 6].map(|at| word(&table, at));
    let count = word(&table, features);
    for script in 0..word(&table, scripts) {
        let script = scripts + word(&table, scripts + 6 + script * 6);
        let others = (0..word(&table, script + 2)).map(|i| word(&table, script + 8 + i * 6));
        let languages: Vec<_> = others.chain([word(&table, script)]).collect();
        for language in languages.into_iter().filter(|at| *at != 0) {
            let at = script + language + 2;
            table[at..at + 2].copy_from_slice(&(rng.below(count) as u16).to_be_bytes());
        }
    }
    table
}

/// A table of version 1.1 in which other features stand in for some, under conditions of which the
/// first set never holds and the second does by default.
fn standing_in(table: &[u8], rng: &mut Rng) -> Vec<u8> {
    let word = |at: usize| u16::from_be_bytes([table[at], table[at + 1]]) as usize;
    let long = |at: usize| (at as u32).to_be_bytes();
    let [scripts, features, lookups] = [4, 6, 8].map(word);
    let [count, lookup_count] = [features, lookups].map(word);
    // The head is longer by the place of the variations, where it was not already.
    let more = if word(2) == 0 { 4 } else { 0 };
    let moved = [scripts, features, lookups].map(|at| (at + more) as u16);
    let mut out = big_endian(&[&[1, 1], &moved[..]].concat());
    out.extend(long(table.len() + more));
    out.extend(&table[14 - more..]);
    // One axis; from just above the default, and around it.
    out.extend(big_endian(&[1, 0, 0, 3]));
    let sets = [[1, 0x4000], [0xC000, 0x4000], [0, 0]];
    let set = |ends: [u16; 2]| big_endian(&[1, 0, 6, 1, 0, ends[0], ends[1]]);
    let mut body = Vec::new();
    for ends in sets {
        out.extend(long(32 + body.len()));
        body.extend(set(ends));
        out.extend(long(32 + body.len()));
        let changed: Vec<_> = (0..count).filter(|_| rng.chance(40)).collect();
        body.extend(big_endian(&[1, 0, changed.len() as u16]));
        for (i, feature) in changed.iter().enumerate() {
            body.extend((*feature as u16).to_be_bytes());
            body.extend(long(6 + changed.len() * 6 + i * 8));
        }
        for _ in changed {
            let lookups = [0; 2].map(|_| rng.below(lookup_count) as u16);
            body.extend(big_endian(&[0, 2, lookups[0], lookups[1]]));
        }
    }
    out.extend(body);
    out
}

/// Conditions on features can hold where a font is without being moved.
#[test]
fn features_changed_by_default() {
    let amiri = repository("benches/fixtures/fonts/amiri-1.002/Amiri-Regular.ttf");
    let fonts = [inter_file(), fs::read(amiri).unwrap()];
    let first = number("GLYPH_VM_SEED", 1);
    for seed in first..first + number("GLYPH_VM_MADE", 12) {
        let mut rng = Rng(seed);
        let data = &fonts[seed as usize % 2];
        let font = FontRef::new(data).unwrap();
        let tables = [*b"GSUB", *b"GPOS"].map(|name| {
            let table = font.table_data(Tag::new(&name)).unwrap();
            (name, standing_in(table.as_bytes(), &mut rng))
        });
        let changes = tables.each_ref().map(|(name, table)| (*name, &table[..]));
        let changed = with_tables(&font, &changes);
        let cases = number("GLYPH_VM_CASES", 3_000) as usize;
        let (tally, _) = fuzz_program(&changed, seed, cases, &[]).unwrap();
        assert_eq!(tally.first, None, "seed {seed}");
    }
}

/// What a language always does runs before the rest, or with the feature of its name.
#[test]
fn required_features() {
    let amiri = repository("benches/fixtures/fonts/amiri-1.002/Amiri-Regular.ttf");
    let fonts = [inter_file(), fs::read(amiri).unwrap()];
    let first = number("GLYPH_VM_SEED", 1);
    for seed in first..first + number("GLYPH_VM_MADE", 12) {
        let mut rng = Rng(seed);
        let data = &fonts[seed as usize % 2];
        let font = FontRef::new(data).unwrap();
        let tables = [*b"GSUB", *b"GPOS"].map(|name| (name, requiring(&font, &name, &mut rng)));
        let changes = tables.each_ref().map(|(name, table)| (*name, &table[..]));
        let changed = with_tables(&font, &changes);
        let cases = number("GLYPH_VM_CASES", 3_000) as usize;
        let (tally, _) = fuzz_program(&changed, seed, cases, &[]).unwrap();
        assert_eq!(tally.first, None, "seed {seed}");
    }
}

fn big_endian(words: &[u16]) -> Vec<u8> {
    words.iter().flat_map(|w| w.to_be_bytes()).collect()
}

fn inter_file() -> Vec<u8> {
    fs::read(repository(
        "benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf",
    ))
    .unwrap()
}

/// Line metrics and ligature carets are what the engine reads from the SFNT itself.
fn assert_facts(font: &FontRef, program: &program::Program) {
    let (head, hhea, os2) = (font.head().unwrap(), font.hhea().unwrap(), font.os2().ok());
    let height = |height: Option<i16>| height.filter(|h| *h > 0).map(|h| h as u16);
    let cap = height(os2.as_ref().and_then(|t| t.s_cap_height()));
    let x = height(os2.as_ref().and_then(|t| t.sx_height()));
    let em = head.units_per_em();
    let expected = program::Facts {
        units_per_em: em,
        ascender: hhea.ascender().to_i16(),
        descender: hhea.descender().to_i16(),
        line_gap: hhea.line_gap().to_i16(),
        cap_height: cap.unwrap_or(((em as u32 * 66 + 50) / 100) as u16),
        x_height: x.unwrap_or(em / 2),
        height_fallbacks: cap.is_none() as u8 | (x.is_none() as u8) << 1,
    };
    assert_eq!(program.facts(), expected);
    let glyphs = font.maxp().unwrap().num_glyphs();
    // More where rules write glyphs the font does not have.
    assert!(program.glyph_count() >= glyphs as usize);
    let list = font.gdef().ok().and_then(|t| t.lig_caret_list()?.ok());
    for glyph in 0..glyphs {
        let expected = list.as_ref().and_then(|list| {
            let index = list.coverage().ok()?.get(GlyphId::from(glyph))?;
            let ligature = list.lig_glyphs().get(index as usize).ok()?;
            let mut places = Vec::new();
            for caret in ligature.caret_values().iter() {
                places.push(match caret.ok()? {
                    CaretValue::Format1(caret) => caret.coordinate() as i32,
                    CaretValue::Format3(caret) => caret.coordinate() as i32,
                    CaretValue::Format2(caret) => {
                        let (loca, glyf) = (font.loca(None).ok()?, font.glyf().ok()?);
                        let outline = loca.get_glyf(glyph.into(), &glyf).ok()??;
                        let Outline::Simple(outline) = outline else {
                            return None;
                        };
                        let point = caret.caret_value_point_index() as usize;
                        outline.points().nth(point)?.x as i32
                    }
                });
            }
            places.sort();
            Some(places)
        });
        let carets: Vec<_> = program.ligature_carets(glyph).collect();
        assert_eq!(carets, expected.unwrap_or_default(), "glyph {glyph}");
    }
}

/// No local font puts a caret at a point of its outline.
#[test]
fn carets_at_points_are_resolved() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let a = font.cmap().unwrap().map_codepoint('a').unwrap();
    let glyf = font.glyf().unwrap();
    let outline = font.loca(None).unwrap().get_glyf(a, &glyf).unwrap();
    let Some(Outline::Simple(outline)) = outline else {
        panic!("not a simple glyph");
    };
    let point = outline.points().nth(3).unwrap().x as i32;
    #[rustfmt::skip]
    let gdef = big_endian(&[
        1, 0, 0, 0, 12, 0,
        // The caret list, the glyphs it covers, and the carets of the one there is.
        6, 1, 12, 1, 1, a.to_u32() as u16, 2, 6, 10, 2, 3, 1, 5000,
    ]);
    let data = with_tables(&font, &[(*b"GDEF", &gdef)]);
    let font = FontRef::new(&data).unwrap();
    let program = load_program(&font).unwrap();
    assert_facts(&font, &program);
    let carets: Vec<_> = program.ligature_carets(a.to_u32() as u16).collect();
    assert_eq!(carets, [point, 5000]);
}

/// When no rule of a set applies, what they looked at reaches as far as the last rule that got
/// past the next glyph, whichever rule failed first. Kerning in real fonts hides that.
#[test]
fn rules_that_fail_mark_what_they_saw() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let charmap = font.cmap().unwrap();
    let [a, b, c, d] =
        ['a', 'b', 'c', 'd'].map(|c| charmap.map_codepoint(c).unwrap().to_u32() as u16);
    let tag = |t: &[u8; 4]| {
        [
            u16::from_be_bytes([t[0], t[1]]),
            u16::from_be_bytes([t[2], t[3]]),
        ]
    };
    let ([d0, d1], [c0, c1]) = (tag(b"DFLT"), tag(b"calt"));
    #[rustfmt::skip]
    let gsub = big_endian(&[
        1, 0, 10, 30, 44,
        // The script list, its script and its language system.
        1, d0, d1, 8, 4, 0, 0, 0xFFFF, 1, 0,
        // The feature list and its feature.
        1, c0, c1, 8, 0, 1, 0,
        // The lookup list, its lookup of rules, and their subtable.
        1, 4, 5, 0, 1, 8, 1, 8, 1, 14, 1, 1, a,
        // `a b d d` and `a c d d`, neither of which does anything.
        2, 6, 16, 4, 0, b, d, d, 4, 0, c, d, d,
    ]);
    let none: &[u8] = &[];
    let data = with_tables(
        &font,
        &[(*b"GSUB", &gsub), (*b"GPOS", none), (*b"kern", none)],
    );
    let request = Request::new("acaaxab", 0, b"Latn");
    let font = FontRef::new(&data).unwrap();
    let expected = harfrust(
        &harfrust::ShaperData::new(&font).shaper(&font).build(),
        &request,
    );
    let flags: Vec<_> = expected.glyphs.iter().map(|g| g.flags & 2).collect();
    assert_eq!(flags[..3], [2; 3], "the reference does not run the rules");
    let (tally, _) = fuzz_program(&data, 1, 6_000, &[request]).unwrap();
    assert!(tally.first.is_none(), "{}", tally.first.unwrap());
}

const fn half(t: &[u8; 2]) -> u16 {
    u16::from_be_bytes(*t)
}

/// What comes before the lookups of a table whose first lookup is the only feature's.
#[rustfmt::skip]
const HEAD: [u16; 22] = [
    1, 0, 10, 30, 44,
    // The script list, its script and its language system.
    1, half(b"DF"), half(b"LT"), 8, 4, 0, 0, 0xFFFF, 1, 0,
    // The feature list and its feature, of the first lookup.
    1, half(b"ca"), half(b"lt"), 8, 0, 1, 0,
];

/// Glyph 65535, which some fonts name for one they lost, is as empty as the one before it.
#[test]
fn the_last_glyph_there_can_be_is_empty() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let a = font.cmap().unwrap().map_codepoint('a').unwrap().to_u32() as u16;
    let of = 0xFFFF - a;
    let lookup = [1, 4, 1, 0, 1, 8, 1, 6, of, 1, 1, a];
    let gsub = big_endian(&[&HEAD[..], &lookup].concat());
    let changed = with_tables(&font, &[(*b"GSUB", &gsub)]);
    let compiled = load_program(&FontRef::new(&changed).unwrap()).unwrap();
    let reference = oracle::Font::new(&changed, 0).unwrap();
    let r = Request::new("bab", 0, b"Latn");
    let plan = program_plan(&compiled, &r).unwrap();
    let mut run = program::Run::default();
    program::shape(&compiled, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
    let mut actual = program_shaped(&run);
    assert_eq!(actual.glyphs[1].id, 0xFFFE);
    actual.glyphs[1].id = 0xFFFF;
    let expected = harfbuzz(&reference, &r, &actual);
    assert_eq!(shortfall(&expected, &actual), None, "{:?}", actual.glyphs);

    // In a font with every glyph there can be the one before it is a real one.
    let mut maxp = font
        .table_data(Tag::new(b"maxp"))
        .unwrap()
        .as_bytes()
        .to_vec();
    maxp[4..6].fill(0xFF);
    let named = |gsub| {
        let full = with_tables(&font, &[(*b"GSUB", gsub), (*b"maxp", &maxp)]);
        load_program(&FontRef::new(&full).unwrap()).err()
    };
    let reason = named(&gsub).expect("it stands for another glyph");
    assert!(reason.contains("glyph 65535"), "{reason}");
    assert_eq!(named(&[]), None);
}

/// Which entry counts in a list that repeats some, or has them out of order, is up to how it is
/// searched.
#[test]
fn lists_out_of_order_are_searched_as_in_the_reference() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let charmap = font.cmap().unwrap();
    let glyph = |c| charmap.map_codepoint(c).unwrap().to_u32() as u16;
    let letters = ['a', 'b', 'c', 'd', 'e', 'f'].map(glyph);
    let r = Request::new("abcdefabcdefacebdf", 0, b"Latn");
    let mut rng = Rng(1);
    let mut wrong = Vec::new();
    for seed in 0..80 {
        let count = 1 + rng.below(8);
        let mut some = || *rng.pick(&letters);
        let listed: Vec<u16> = (0..count).map(|_| some()).collect();
        let ranges: Vec<[u16; 2]> = (0..count).map(|_| [some(), some()]).collect();
        let n = count as u16;
        // Entries of three words, the last of them a number of their own.
        let numbered = |by: u16| {
            let all = ranges.iter().zip(0..).map(|(r, i)| [r[0], r[1], i * by]);
            [&[2, n][..], &all.flatten().collect::<Vec<_>>()].concat()
        };
        let (tag, lookup) = match seed % 4 {
            0 => {
                let to = (0..n).map(|i| letters[i as usize % 6]).collect::<Vec<_>>();
                (
                    *b"GSUB",
                    [&[1, 0, 1, 8, 2, 6 + n * 2, n], &to[..], &[1, n], &listed].concat(),
                )
            }
            1 => {
                let to = (0..n).map(|i| letters[i as usize % 6]).collect::<Vec<_>>();
                (
                    *b"GSUB",
                    [&[1, 0, 1, 8, 2, 6 + n * 2, n], &to[..], &numbered(1)].concat(),
                )
            }
            2 => {
                let pairs = listed.iter().zip(1..).flat_map(|(g, i)| [*g, i * 10]);
                let pairs: Vec<_> = pairs.collect();
                let head = [2, 0, 1, 8, 1, 14 + n * 4, 4, 0, 1, 12, n];
                (*b"GPOS", [&head[..], &pairs, &[1, 1, letters[0]]].concat())
            }
            _ => {
                let classes = numbered(1);
                let values: Vec<u16> = (0..n).map(|i| i * 10).collect();
                let at = 16 + n * 2;
                let end = at + classes.len() as u16 * 2;
                let head = [2, 0, 1, 8, 2, end, 4, 0, end + 6, at, 1, n];
                let rest = [&[1, 1, letters[0]][..], &[2, 0]].concat();
                (*b"GPOS", [&head[..], &values, &classes, &rest].concat())
            }
        };
        let lookups = [&HEAD[..], &[1, 4], &lookup].concat();
        let changed = with_tables(&font, &[(tag, &big_endian(&lookups))]);
        let compiled = load_program(&FontRef::new(&changed).unwrap()).unwrap();
        let reference = oracle::Font::new(&changed, 0).unwrap();
        let plan = program_plan(&compiled, &r).unwrap();
        let mut run = program::Run::default();
        program::shape(&compiled, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
        let actual = plain(&program_shaped(&run));
        if let Err(error) = reference.check(&judge::asked(&r), &actual) {
            wrong.push(format!("{seed} {listed:?} {ranges:?}: {error}"));
        }
    }
    let kinds = [0, 1, 2, 3].map(|kind| {
        let of = |w: &&String| w.split(' ').next().unwrap().parse::<usize>().unwrap() % 4 == kind;
        wrong.iter().filter(of).count()
    });
    assert!(wrong.is_empty(), "{kinds:?} {}", wrong[0]);
}

/// Rules and ligatures of 64 glyphs apply, and those of more never do.
#[test]
fn rules_of_more_than_64_glyphs_never_apply() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let charmap = font.cmap().unwrap();
    let [a, b] = ['a', 'b'].map(|c| charmap.map_codepoint(c).unwrap().to_u32() as u16);
    let texts = [40, 64, 65, 140].map(|n| Request::new(&"a".repeat(n), 0, b"Latn"));
    for (length, is_ligature) in [(64, false), (65, false), (64, true), (65, true)] {
        let others = vec![a; length as usize - 1];
        // A lookup of one rule for `a`; the second lookup, which the rule names, makes it `b`.
        let kind = if is_ligature { 4 } else { 5 };
        let mut first = vec![kind, 0, 1, 8, 1, 8, 1, 14, 1, 1, a, 1, 4];
        if is_ligature {
            first.extend([&[b, length][..], &others].concat());
        } else {
            first.extend([&[length, 1][..], &others, &[0, 1]].concat());
        }
        let second = [1, 0, 1, 8, 1, 6, b.wrapping_sub(a), 1, 1, a];
        let lookups = [2, 6, 6 + first.len() as u16 * 2];
        let gsub = big_endian(&[&HEAD[..], &lookups, &first, &second].concat());
        let changed = with_tables(&font, &[(*b"GSUB", &gsub)]);
        let compiled = load_program(&FontRef::new(&changed).unwrap()).unwrap();
        let reference = oracle::Font::new(&changed, 0).unwrap();
        let mut run = program::Run::default();
        let mut applies = false;
        for r in &texts {
            let plan = program_plan(&compiled, r).unwrap();
            program::shape(&compiled, &plan, &program_text(r, &[], 0), &mut run).unwrap();
            let actual = program_shaped(&run);
            applies |= actual.glyphs.iter().any(|glyph| glyph.id == b as u32);
            let expected = harfbuzz(&reference, r, &actual);
            let details = || format!("{:?}, not {:?}", actual.glyphs, expected.glyphs);
            assert_eq!(shortfall(&expected, &actual), None, "{}", details());
        }
        assert_eq!(applies, length == 64, "{length} {is_ligature}");
    }
}

/// Shapes `GLYPH_VM_FONTS`, or the fonts of the repository, printing which fonts and scripts are
/// refused, and failing if one should not be. Fonts with Apple's tables are compared without them,
/// as the reference here is built, and listed apart: `aat` compares them with those.
#[test]
fn other_fonts() {
    let (paths, is_list) = listed_fonts();
    let most = if is_list { 6_000 } else { 600 };
    let (mut failed, mut unexpected) = (0, 0);
    let (mut cases, mut all_refused) = (0, Refused::new());
    for path in &paths {
        let name = path.rsplit('/').next().unwrap();
        let mut data = fs::read(path).unwrap();
        // Tables to leave out, so that scripts a font covers without listing them are tried too.
        if let Ok(without) = env::var("GLYPH_VM_WITHOUT") {
            let names = without.split(',').map(|t| t.as_bytes().try_into().unwrap());
            let without: Vec<_> = names.map(|tag: [u8; 4]| (tag, &[][..])).collect();
            data = with_tables(&FontRef::from_index(&data, 0).unwrap(), &without);
        }
        match fuzz_program(
            &data,
            number("GLYPH_VM_SEED", 1),
            number("GLYPH_VM_CASES", most) as usize,
            &[],
        ) {
            Ok((tally, refused)) => {
                println!(
                    "{name}: {} cases, {:?}, refused {refused:?}",
                    tally.cases, tally.classes
                );
                cases += tally.cases;
                for (reason, count) in refused {
                    *all_refused.entry(reason).or_default() += count;
                }
                if !tally.samples.is_empty() {
                    failed += 1;
                    if failed <= number("GLYPH_VM_SHOW", 3) {
                        tally
                            .samples
                            .values()
                            .for_each(|sample| println!("{sample}"));
                    }
                }
            }
            Err(reason) => {
                println!("{name}: REFUSED {reason}");
                unexpected += !(is_list && may_refuse(&reason)) as usize;
            }
        }
    }
    println!("all fonts: {cases} cases, refused {all_refused:?}");
    assert_eq!(
        (failed, unexpected),
        (0, 0),
        "fonts that differ, or are refused"
    );
}

/// The places in a text where it may be cut, all of which have to give the same glyphs when it is.
/// Where a cut is unsafe but no more than a pair reaches over it, only the cluster before moves.
fn cuts_that_hold(program: &program::Program, r: &Request) -> usize {
    let shape = |item: std::ops::Range<usize>| {
        let r = Request { item, ..r.clone() };
        let (plan, ranges) = (program_plan(program, &r).unwrap(), ranges(&r));
        let mut run = program::Run::default();
        program::shape(program, &plan, &program_text(&r, &ranges, 0), &mut run).unwrap();
        program_shaped(&run).glyphs
    };
    let bare = |glyphs: &[Glyph]| -> Vec<_> {
        let bare = |g: &Glyph| (g.id, g.cluster, g.advance, g.offset);
        glyphs.iter().map(bare).collect()
    };
    let whole = shape(r.item.clone());
    let mut held = 0;
    for i in 1..whole.len() {
        let at = whole[i].cluster.max(whole[i - 1].cluster);
        let says = |flag: u32| {
            let mut here = whole.iter().filter(|g| g.cluster == at);
            here.any(|g| g.flags & flag != 0)
        };
        let is_paired = says(1) && r.flags & 0x140 == 0x140 && !says(BEYOND);
        if whole[i].cluster == whole[i - 1].cluster || says(1) && !is_paired {
            continue;
        }
        let mut whole = whole.clone();
        let mut parts = shape(r.item.start..at as usize);
        parts.extend(shape(at as usize..r.item.end));
        if whole[0].cluster >= at {
            parts.sort_by_key(|g| g.cluster < at);
        }
        let before = whole.iter().map(|g| g.cluster).filter(|c| *c < at).max();
        for glyph in whole.iter_mut().chain(&mut parts) {
            if is_paired && Some(glyph.cluster) == before {
                (glyph.advance, glyph.offset) = Default::default();
            }
        }
        assert_eq!(bare(&whole), bare(&parts), "{r:?} cut at {at}");
        held += 1;
    }
    held
}

/// All scripts HarfBuzz 15.2.0 names.
#[rustfmt::skip]
const SCRIPTS: &[u8] = b"ZyyyZinhZzzzArabArmnBengCyrlDevaGeorGrekGujrGuruHangHaniHebrHiraKndaKanaLaooLatnMlymOryaTaml\
TeluThaiTibtBopoBraiCansCherEthiKhmrMongMymrOgamRunrSinhSyrcThaaYiiiDsrtGothItalBuhdHanoTglg\
TagbCprtLimbLinbOsmaShawTaleUgarBugiCoptGlagKharTaluXpeoSyloTfngBaliXsuxNkooPhagPhnxCariCham\
KaliLepcLyciLydiOlckRjngSaurSundVaiiAvstBamuEgypArmiPhliPrtiJavaKthiLisuMteiSarbOrkhSamrLana\
TavtBatkBrahMandCakmMercMeroPlrdShrdSoraTakrBassAghbDuplElbaGranKhojSindLinaMahjManiMendModi\
MrooNbatNarbPermHmngPalmPaucPhlpSiddTirhWaraAhomHluwHatrMultHungSgnwAdlmBhksMarcOsgeTangNewa\
GonmNshuSoyoZanbDogrGongRohgMakaMedfSogoSogdElymNandHmnpWchoChrsDiakKitsYeziCpmnOugrTnsaToto\
VithZmthKawiNagmGaraGukhKraiOnaoSunuTodrTutgBerfSidtTayoTolsJurcPcunSeal";

/// A program for a font's own scripts knows all the font maps: characters of no script, and marks
/// whether or not the font has any.
#[test]
fn own_programs_know_what_the_font_maps() {
    let (fonts, _) = listed_fonts();
    let mut texts = 0;
    for path in &fonts {
        let data = fs::read(path).unwrap();
        let font = FontRef::from_index(&data, 0).unwrap();
        let Ok(program) = load_with(&font, false) else {
            continue;
        };
        let reference = oracle::Font::new(&data, 0).unwrap();
        // Unassigned, for private use, and no characters.
        let of_none = |c: &char| matches!(*c as u32, 0xE000..=0xF8FF | 0xFFF0..=0xFFFF | 0xF0000..);
        let mapped = read_fonts_charmap(&font);
        let some = mapped.iter().copied().filter(of_none).take(20);
        for text in some
            .map(|c| format!("a{c}"))
            .chain(["a\u{34F}", "\u{34F} "].map(String::from))
        {
            for direction in 0..4 {
                for script in [b"Latn", b"Zyyy"] {
                    let r = Request::new(&text, direction, script);
                    let plan = program_plan(&program, &r).unwrap();
                    let mut run = program::Run::default();
                    program::shape(&program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
                    let actual = program_shaped(&run);
                    let expected = harfbuzz(&reference, &r, &actual);
                    assert_eq!(shortfall(&expected, &actual), None, "{r:?} {path:?}");
                    texts += 1;
                }
            }
        }
    }
    println!("{texts} texts");
}

/// Marks are placed by boxes on characters of no script too, where rules place them for another
/// script alone.
#[test]
fn marks_are_placed_on_characters_of_no_script() {
    let path = repository("benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
    let data = fs::read(path).unwrap();
    let base = FontRef::new(&data).unwrap();
    let words = |v: &[u16]| -> Vec<u8> { v.iter().flat_map(|v| v.to_be_bytes()).collect() };
    let tag = |t: &[u8; 4]| [0, 2].map(|i| u16::from_be_bytes([t[i], t[i + 1]]));
    let ([c, y], [m, a]) = (tag(b"cyrl"), tag(b"mark"));
    // One script with one feature, which has no rules.
    let rules = [
        &[1, 0, 10, 30, 42][..],
        &[1, c, y, 8, 4, 0, 0, 0xFFFF, 1, 0],
        &[1, m, a, 8, 0, 0],
        &[0],
    ];
    let made = with_tables(&base, &[(*b"GPOS", &words(&rules.concat()))]);
    let font = FontRef::new(&made).unwrap();
    let reference = oracle::Font::new(&made, 0).unwrap();
    let program = load_with(&font, false).unwrap();
    let is_private = |c: &char| matches!(*c as u32, 0xE000..=0xF8FF);
    let mapped = read_fonts_charmap(&font);
    let mut texts = 0;
    for c in mapped
        .iter()
        .copied()
        .filter(is_private)
        .take(20)
        .chain(['x'])
    {
        for script in [b"Latn", b"Cyrl", b"Zyyy"] {
            let r = Request::new(&format!("{c}\u{301}\u{323}"), 0, script);
            let plan = program_plan(&program, &r).unwrap();
            let mut run = program::Run::default();
            program::shape(&program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
            let actual = program_shaped(&run);
            let expected = harfbuzz(&reference, &r, &actual);
            assert_eq!(shortfall(&expected, &actual), None, "{r:?}");
            texts += 1;
        }
    }
    assert!(texts > 30);
}

/// Text beside words of a script the font lacks counts as that script, and runs its way.
#[test]
fn scripts_a_font_lacks_run_their_way() {
    let devanagari = "noto-sans-devanagari/NotoSansDevanagari.ttf";
    let inter = "inter-v4.1/Inter-Regular.ttf";
    for (name, every) in [devanagari, inter]
        .into_iter()
        .flat_map(|n| [(n, true), (n, false)])
    {
        let data = fs::read(repository(&format!("benches/fixtures/fonts/{name}"))).unwrap();
        let program = load_with(&FontRef::new(&data).unwrap(), every).unwrap();
        let reference = oracle::Font::new(&data, 0).unwrap();
        for script in SCRIPTS.as_chunks().0 {
            for text in [
                " ",
                "\u{5D0}\u{940}",
                "$9.99",
                "(T.",
                "\".",
                ") - \u{201C}",
                "\u{200F}To",
                "\u{202A}To",
                ".\u{202C}f",
                "f\u{202D}\"",
                "\u{B01}\u{2067}\u{663}",
            ] {
                // Only a program for every script makes syllables of marks from elsewhere.
                if !every && text.contains(['\u{940}', '\u{B01}']) {
                    continue;
                }
                for direction in 0..4 {
                    let r = Request::new(text, direction, script);
                    let plan = program_plan(&program, &r);
                    let Some(plan) = plan else { continue };
                    let mut run = program::Run::default();
                    let text = program_text(&r, &[], 0);
                    program::shape(&program, &plan, &text, &mut run).unwrap();
                    let actual = program_shaped(&run);
                    let expected = harfbuzz(&reference, &r, &actual);
                    assert_eq!(shortfall(&expected, &actual), None, "{r:?} {name}");
                    // The program alone forbids a break only where a part without a digit would run
                    // the other way, which HarfBuzz does not say and need not show in every font.
                    let is_digit = |c: &u16| matches!(*c, 0x30..=0x39 | 0x663);
                    for (a, e) in actual.glyphs.iter().zip(&expected.glyphs) {
                        let (before, after) = r.text.split_at(a.cluster as usize);
                        let digits = [before, after].map(|part| part.iter().any(is_digit));
                        assert!(
                            a.flags & !e.flags & 1 == 0 || digits[0] != digits[1],
                            "{r:?} {name}"
                        );
                    }
                    cuts_that_hold(&program, &r);
                }
            }
        }
    }
}

/// HarfBuzz turns such text around but not what is around it, and so gives a part of a text other
/// glyphs than the whole has there, though it calls the cut safe. What the program does instead is
/// what HarfBuzz gives for the whole.
#[test]
fn turned_text_is_as_in_its_whole() {
    let amiri = fs::read(repository(
        "benches/fixtures/fonts/amiri-1.002/Amiri-Regular.ttf",
    ))
    .unwrap();
    let program = load_program(&FontRef::new(&amiri).unwrap()).unwrap();
    let reference = oracle::Font::new(&amiri, 0).unwrap();
    let texts = [
        ("\u{628} \u{646}", 1..3),
        ("\u{628} \u{646}", 0..1),
        ("\u{628} \u{633}\u{644} \u{645}", 1..4),
    ];
    let mut others = 0;
    for (text, item) in texts {
        for direction in [0, 3] {
            let mut r = Request::new(text, direction, b"Arab");
            r.item = item.clone();
            let plan = program_plan(&program, &r).unwrap();
            let mut run = program::Run::default();
            program::shape(&program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
            let actual = plain(&program_shaped(&run));
            let asked = judge::asked(&r);
            assert_eq!(
                judge::corrected(&reference, &asked, &actual),
                Some(judge::AROUND),
                "{r:?}"
            );
            others += reference.check(&asked, &actual).is_err() as usize;
        }
    }
    assert!(others > 0, "HarfBuzz turns what is around text now");
}

/// Joiners stay between the letters they are between when text is turned around, whatever else is
/// behind the letter. The same letters written the other way tell which forms are right.
#[test]
fn turned_joiners_join_their_neighbors() {
    let amiri = fs::read(repository(
        "benches/fixtures/fonts/amiri-1.002/Amiri-Regular.ttf",
    ))
    .unwrap();
    let font = FontRef::new(&amiri).unwrap();
    // Joiners are drawn as spaces.
    let space = font.cmap().unwrap().map_codepoint(' ').unwrap().to_u32();
    let program = load_program(&font).unwrap();
    let reference = oracle::Font::new(&amiri, 0).unwrap();
    for text in [
        "\u{628}\u{200D}\u{627}",
        "\u{628}\u{627}\u{200D}",
        " \u{200D}\u{628}\u{200C}",
        "\u{200D}\u{628}",
        "\u{628}\u{200D}",
        "\u{628}\u{200D}\u{200D}\u{628}\u{628}\u{200D} \u{628}",
    ] {
        let reversed: String = text.chars().rev().collect();
        let expected = reference.shape(&oracle::Request::new(&reversed, 1, *b"Arab"));
        let mut r = Request::new(text, 0, b"Arab");
        r.level = 1;
        let plan = program_plan(&program, &r).unwrap();
        let mut run = program::Run::default();
        program::shape(&program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
        let actual: Vec<_> = run.glyphs().iter().map(|g| g.glyph() as u32).collect();
        let wanted: Vec<_> = expected.iter().map(|g| g.id).collect();
        let letters =
            |ids: Vec<u32>| -> Vec<_> { ids.into_iter().filter(|id| *id != space).collect() };
        assert_eq!(letters(actual), letters(wanted), "{text:?}");
    }
}

/// Forms that a font has no rules for are made up, and go by the lowest bit of a feature's value.
/// Rules of a font go by all of it.
#[test]
fn forms_go_by_the_value_of_their_feature() {
    let path = repository("benches/fixtures/fonts/amiri-1.002/Amiri-Regular.ttf");
    let amiri = fs::read(path).unwrap();
    let font = FontRef::new(&amiri).unwrap();
    let forms = [b"isol", b"init", b"medi", b"fina", b"rlig"];
    let gsub = font.table_data(Tag::new(b"GSUB")).unwrap();
    let lacking = |tags: &[&[u8; 4]]| {
        let mut gsub = gsub.as_bytes().to_vec();
        for tag in tags {
            while let Some(at) = gsub.windows(4).position(|there| there == *tag) {
                gsub[at + 3] = b'~';
            }
        }
        with_tables(&font, &[(*b"GSUB", &gsub)])
    };
    // Kashmiri with nothing but its own letters: script, language and feature lists by offset.
    let kashmiri = {
        let mut gsub = gsub.as_bytes().to_vec();
        let word =
            |gsub: &[u8], at: usize| usize::from(u16::from_be_bytes([gsub[at], gsub[at + 1]]));
        let after = |gsub: &[u8], tag: &[u8; 4], from: usize| {
            from + gsub[from..]
                .windows(4)
                .position(|there| there == tag)
                .unwrap()
                + 4
        };
        let scripts = word(&gsub, 4);
        let script = scripts + word(&gsub, after(&gsub, b"arab", scripts));
        let language = script + word(&gsub, after(&gsub, b"KSH ", script));
        let features = word(&gsub, 6);
        let count = word(&gsub, language + 4);
        let is_own = |at: &usize| {
            let feature = features + 2 + 6 * word(&gsub, *at);
            &gsub[feature..feature + 4] == b"locl"
        };
        let mut places = (0..count).map(|i| language + 6 + 2 * i);
        let own = places.find(is_own).unwrap();
        gsub.copy_within(own..own + 2, language + 6);
        gsub[language + 4..language + 6].copy_from_slice(&[0, 1]);
        with_tables(&font, &[(*b"GSUB", &gsub)])
    };
    let fonts = [
        ("as it is", amiri.clone()),
        ("Kashmiri", kashmiri),
        ("no rules", with_tables(&font, &[(*b"GSUB", &[])])),
        ("no medial forms", lacking(&[b"medi"])),
        ("no forms", lacking(&forms[..4])),
        ("no forms or ligatures", lacking(&forms)),
    ];
    let others = [b"calt", b"liga", b"ccmp", b"kern", b"mark"];
    let mut wrong = Vec::new();
    for (what, font) in &fonts {
        let program = load_program(&FontRef::new(font).unwrap()).unwrap();
        let reference = oracle::Font::new(font, 0).unwrap();
        for tag in forms.iter().chain(&others) {
            for value in 0..=4 {
                for range in [(0, u32::MAX), (1, 3)] {
                    for text in [
                        "\u{646}",
                        "\u{628}\u{646}\u{628}",
                        "\u{633}\u{644}\u{627}\u{645} \u{643}",
                    ] {
                        let mut r = Request::new(text, 1, b"Arab");
                        r.features = vec![(**tag, value, range.0, range.1)];
                        r.language = (*what == "Kashmiri").then_some(Tag::new(b"KSH "));
                        let plan = program_plan(&program, &r).unwrap();
                        let mut run = program::Run::default();
                        let ranges = ranges(&r);
                        let text = program_text(&r, &ranges, 0);
                        program::shape(&program, &plan, &text, &mut run).unwrap();
                        let actual = plain(&program_shaped(&run));
                        if let Err(error) = reference.check(&judge::asked(&r), &actual) {
                            let tag = String::from_utf8_lossy(*tag);
                            wrong.push(format!("{what} {tag}={value} {range:?}: {error}"));
                        }
                    }
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{} {wrong:#?}", wrong.len());
}

/// A tab can be shaped as a space is, and nothing else changes.
#[test]
fn a_character_can_be_shown_as_another() {
    let data = inter_file();
    let bytes = compile(&FontRef::new(&data).unwrap(), PROGRAM_OPTIONS).unwrap();
    let plain = program::Program::new(&bytes).unwrap();
    let showing = program::Program::showing(&bytes, b'\t', b' ').unwrap();
    let shape = |program: &program::Program, text: &str| {
        let r = Request::new(text, 0, b"Latn");
        let mut run = program::Run::default();
        let plan = program_plan(program, &r).unwrap();
        program::shape(program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
        let glyphs = program_shaped(&run).glyphs.into_iter();
        glyphs
            .map(|g| (g.id, g.cluster, g.advance, g.offset, g.flags))
            .collect::<Vec<_>>()
    };
    assert_eq!(shape(&showing, "a\tb V"), shape(&plain, "a b V"));
    assert_ne!(shape(&plain, "a\tb V"), shape(&plain, "a b V"));
}

/// Marks that start a text have no letter, and stay in the order their classes give them when text
/// is turned around. Hamzas go before the vowels of their class.
#[test]
fn turned_marks_without_a_letter_keep_their_order() {
    let path = repository("benches/fixtures/fonts/amiri-1.002/Amiri-Regular.ttf");
    let amiri = fs::read(path).unwrap();
    let program = load_program(&FontRef::new(&amiri).unwrap()).unwrap();
    let reference = oracle::Font::new(&amiri, 0).unwrap();
    let marks = [
        "\u{650}\u{64E}",
        "\u{651}\u{64E}\u{650}",
        "\u{65C}\u{655}",
        "\u{653}\u{654}\u{64E}",
        "\u{200C}\u{651}\u{650}\u{64E}",
    ];
    let mut wrong = Vec::new();
    for marks in marks {
        for text in [
            marks.to_string(),
            format!("{marks}\u{628}"),
            format!("{marks} {marks}"),
        ] {
            for (direction, level) in [(0, 0), (0, 1), (0, 2), (3, 0), (1, 0)] {
                let mut r = Request::new(&text, direction, b"Arab");
                r.level = level;
                // No dotted circle, which would stand for the letter.
                r.flags |= 0x10;
                let plan = program_plan(&program, &r).unwrap();
                let mut run = program::Run::default();
                program::shape(&program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
                let actual = plain(&program_shaped(&run));
                if let Err(error) = reference.check(&judge::asked(&r), &actual) {
                    wrong.push(format!("{text:?} {direction} level {level}: {error:?}"));
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{} {wrong:#?}", wrong.len());
}

/// Text asked for against the direction of its script is shaped from its end, and what is around
/// it goes with it.
#[test]
fn letters_against_their_direction_are_cut_as_others() {
    let amiri = fs::read(repository(
        "benches/fixtures/fonts/amiri-1.002/Amiri-Regular.ttf",
    ));
    let program = load_program(&FontRef::new(&amiri.unwrap()).unwrap()).unwrap();
    let mut held = 0;
    for text in ["بو", "لو حأ", "سلام عليكم", "بـب ب"] {
        for direction in [0, 3] {
            held += cuts_that_hold(&program, &Request::new(text, direction, b"Arab"));
        }
    }
    assert!(held > 0);
    // How far a letter is decomposed depends on a mark that belongs to the other cluster.
    let inter = inter_file();
    let program = load_program(&FontRef::new(&inter).unwrap()).unwrap();
    cuts_that_hold(&program, &Request::new("\u{343}\u{1F2D}", 1, b"Grek"));
}

/// Whether two texts shaped alone are the text of both, or one of the clusters that meet says that they
/// may not be.
fn joins_or_says_so(
    program: &program::Program,
    script: &[u8; 4],
    [before, after]: [&str; 2],
    level: u8,
    direction: u8,
) -> bool {
    let mut run = program::Run::default();
    let mut shaped = |text: &str, from: usize| {
        let mut r = Request::new(text, direction, script);
        (r.flags, r.level) = (0x140, level);
        let plan = program_plan(program, &r).unwrap();
        program::shape(program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
        let glyphs = run.glyphs().iter().zip(run.positions());
        let of = |(g, p): (&program::Glyph, &program::Position)| {
            let shape = (g.glyph(), g.cluster as usize + from, p.advance, p.offset);
            (shape, g.flags())
        };
        glyphs.map(of).collect::<Vec<_>>()
    };
    let from = before.encode_utf16().count();
    let mut parts = [shaped(before, 0), shaped(after, from)];
    parts.rotate_left(direction as usize);
    let meet = [parts[0].last(), parts[1].first()].map(|glyph| glyph.unwrap().0 .1);
    let glyphs = || parts.iter().flatten();
    let whole = shaped(&[before, after].concat(), 0);
    glyphs().any(|(g, flags)| meet.contains(&g.1) && flags & 2 != 0)
        || glyphs().map(|g| g.0).eq(whole.iter().map(|g| g.0))
}

/// What waits at an end of a text for what comes there says so, also once its cluster is one with
/// others.
#[test]
fn what_waits_at_an_end_says_so() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let glyph = |c: char| font.cmap().unwrap().map_codepoint(c).unwrap().to_u32() as u16;
    let [sign, letter, first, second, one, other] = ['\u{301}', 'b', 'f', 'x', 'q', 'z'].map(glyph);
    let to = [
        ('b' as u32, letter),
        ('f' as u32, first),
        ('x' as u32, second),
        (0x301, sign),
        (0x302, one),
        (0x930, letter),
        (0x939, letter),
        (0x94D, sign),
        (0xC95, letter),
        (0xCCD, sign),
        (0xCF1, first),
        (0x1B13, letter),
        (0x1B32, first),
        (0x1B35, second),
        (0x1B3E, second),
        (0x1B44, sign),
        (0x1F469, first),
        (0x1F4BB, letter),
    ];
    let count = to.len() as u16;
    let mut cmap = vec![
        0,
        1,
        3,
        10,
        0,
        12,
        12,
        0,
        0,
        16 + count * 12,
        0,
        0,
        0,
        count,
    ];
    cmap.extend(to.iter().flat_map(|(c, to)| {
        let c = [c >> 16, c & 0xFFFF].map(|half| half as u16);
        [c[0], c[1], c[0], c[1], 0, *to]
    }));
    let cmap = big_endian(&cmap);
    let ligature = |[a, b]: [u16; 2], to| [1, 8, 1, 14, 1, 1, a, 1, 4, to, 2, b];
    // Two lookups of one ligature each, or one lookup of both.
    let [waits, joins] = [[sign, letter], [first, second]];
    let two = |a, b| {
        let first = [&[2, 6, 38, 4, 0, 1, 8][..], &ligature(a, one)];
        [&first.concat()[..], &[4, 0, 1, 8], &ligature(b, other)].concat()
    };
    let apart = two(waits, joins);
    // What waits in the second is before what the first joins, in turned text.
    let before_joined = two([sign, second], [letter, first]);
    // What waits in the first is taken in by the second.
    let taken = two([second, letter], joins);
    let together = [
        &[1, 4, 4, 0, 2, 10, 34][..],
        &ligature(waits, one),
        &ligature([first, letter], other),
    ];
    let together = together.concat();
    // The letter goes, and its cluster is one with the next.
    let deleted = [
        &[2, 6, 30, 2, 0, 1, 8, 1, 8, 1, 14, 1, 1, letter, 0][..],
        &[4, 0, 1, 8],
        &ligature([sign, first], second),
    ];
    let deleted = deleted.concat();
    let load = |tag: [[u8; 2]; 2], lookups: &[u16]| {
        let mut head = HEAD.to_vec();
        if lookups[0] == 2 {
            (head[4], head[20]) = (46, 2);
            head.push(1);
        }
        head[6..8].copy_from_slice(&tag.map(|two| half(&two)));
        head[16..18].copy_from_slice(&[half(b"cc"), half(b"mp")]);
        let gsub = big_endian(&[&head[..], lookups].concat());
        let changes = [(*b"cmap", &cmap[..]), (*b"GSUB", &gsub), (*b"GPOS", &[])];
        let made = with_tables(&font, &changes);
        load_program(&FontRef::new(&made).unwrap()).unwrap()
    };
    let mut wrong = Vec::new();
    for (script, tag, lookups, before, after) in [
        (
            b"Bali",
            [*b"ba", *b"li"],
            &together,
            "\u{1B13}\u{1B44}",
            "\u{1B13}",
        ),
        (
            b"Bali",
            [*b"ba", *b"li"],
            &together,
            "\u{1B13}\u{1B44}\u{1B13}\u{1B44}",
            "\u{1B13}",
        ),
        (
            b"Deva",
            [*b"de", *b"v2"],
            &together,
            "\u{939}\u{94D}\u{930}\u{94D}",
            "\u{930}",
        ),
        (
            b"Knda",
            [*b"kn", *b"d2"],
            &together,
            "\u{CF1}\u{C95}\u{CCD}",
            "\u{C95}",
        ),
        (b"Latn", [*b"la", *b"tn"], &apart, "fx\u{301}", "b"),
        // Turned, the ligature is at the text's end.
        (
            b"Latn",
            [*b"la", *b"tn"],
            &apart,
            "x\u{1F469}\u{200D}",
            "\u{1F4BB}",
        ),
    ] {
        let program = load(tag, lookups);
        for (level, direction) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
            if !joins_or_says_so(&program, script, [before, after], level, direction) {
                wrong.push((before, level, direction));
            }
        }
    }
    let bali = [*b"ba", *b"li"];
    let mut other_than = Vec::new();
    for (script, tag, lookups, (level, direction), text, waits) in [
        // The second sign waits for a letter, however many come after it that wait for nothing.
        (
            b"Bali",
            bali,
            &together,
            (0, 0),
            "\u{1B13}\u{1B44}\u{1B13}\u{1B44}\u{1B3E}",
            true,
        ),
        (
            b"Bali",
            bali,
            &together,
            (0, 0),
            "\u{1B13}\u{1B44}\u{1B13}\u{1B44}\u{1B3E}\u{1B13}",
            true,
        ),
        (
            b"Bali",
            bali,
            &together,
            (0, 0),
            "\u{1B13}\u{1B44}\u{1B13}\u{1B44}\u{1B3E}\u{1B3E}",
            true,
        ),
        (
            b"Bali",
            bali,
            &together,
            (0, 0),
            "\u{1B13}\u{1B44}\u{1B13}\u{1B44}\u{1B3E}\u{1B3E}\u{1B13}",
            true,
        ),
        (
            b"Bali",
            bali,
            &together,
            (0, 0),
            "\u{1B13}\u{1B44}\u{1B13}\u{1B44}\u{1B3E}\u{1B3E}\u{1B3E}\u{1B3E}",
            true,
        ),
        (
            b"Latn",
            [*b"la", *b"tn"],
            &deleted,
            (0, 0),
            "bx\u{301}\u{301}x",
            true,
        ),
        (
            b"Latn",
            [*b"la", *b"tn"],
            &deleted,
            (1, 0),
            "bx\u{301}\u{301}x",
            false,
        ),
        (
            b"Latn",
            [*b"la", *b"tn"],
            &deleted,
            (0, 1),
            "bx \u{301}",
            true,
        ),
        (
            b"Latn",
            [*b"la", *b"tn"],
            &before_joined,
            (0, 1),
            "xb\u{302}\u{301}x",
            true,
        ),
        // A part of a ligature waits no more, nor does what is put in order.
        (b"Latn", [*b"la", *b"tn"], &taken, (0, 0), "fxf", false),
        (b"Latn", [*b"la", *b"tn"], &taken, (1, 0), "fxf", false),
        (
            b"Bali",
            bali,
            &taken,
            (1, 0),
            "\u{1B32}\u{1B35}\u{1B35}",
            false,
        ),
        (
            b"Bali",
            bali,
            &together,
            (1, 0),
            "\u{1B13}\u{1B41}\u{1B13}",
            false,
        ),
    ] {
        let program = load(tag, lookups);
        let mut r = Request::new(text, direction, script);
        (r.flags, r.level) = (0x140, level);
        let plan = program_plan(&program, &r).unwrap();
        let mut run = program::Run::default();
        program::shape(&program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
        let mut first = run.glyphs().iter().filter(|g| g.cluster == 0);
        if first.any(|g| g.flags() & 2 != 0) != waits {
            other_than.push((text, level, direction, waits));
        }
    }
    let program = load([*b"kn", *b"d2"], &deleted);
    for level in [0, 1] {
        let parts = [" ", "\u{C95}\u{CCD} "];
        if !joins_or_says_so(&program, b"Knda", parts, level, 0) {
            wrong.push((parts[1], level, 0));
        }
    }
    // A mark goes to the letter that is before it, which here is another one in the whole.
    let bare = with_tables(&font, &[(*b"GSUB", &[]), (*b"GPOS", &[])]);
    let program = load_program(&FontRef::new(&bare).unwrap()).unwrap();
    for [before, after] in [["h", "\u{301}ih"], [")\u{200B}\u{301}", ")"]] {
        for level in [0, 1] {
            if !joins_or_says_so(&program, b"Latn", [before, after], level, 1) {
                wrong.push((before, level, 1));
            }
        }
    }
    assert!(
        wrong.is_empty() && other_than.is_empty(),
        "{wrong:?} {other_than:?}"
    );
}

/// Pairs of a lookup leave the glyph after a cut as it was. Those of a `kern` table move it too.
#[test]
fn cuts_between_pairs_move_only_what_is_before() {
    for path in [
        "benches/fixtures/fonts/fredoka-issue-216/Fredoka-Regular.ttf",
        "vendor/harfrust-parity/fonts/cherry-cream-soda/CherryCreamSoda-Regular.ttf",
        "vendor/harfrust-parity/fonts/syncopate/Syncopate-Regular-kernonly-SYNTH.ttf",
    ] {
        let font = fs::read(repository(path)).unwrap();
        let program = load_program(&FontRef::new(&font).unwrap()).unwrap();
        let text = Request::new("To Way AV A Ty. P, Yo", 0, b"Latn");
        let held = [0x43, 0x143].map(|flags| {
            let r = Request {
                flags,
                ..text.clone()
            };
            cuts_that_hold(&program, &r)
        });
        assert_eq!(held[0] < held[1], path.contains("fredoka"), "{held:?}");
    }
}

/// Clusters descend in text shaped from its end, so a ligature meets the text before at its last
/// part.
#[test]
fn text_against_its_direction_joins_as_other_text() {
    let font = fs::read(repository(
        "benches/fixtures/fonts/noto-sans-devanagari/NotoSansDevanagari.ttf",
    ));
    let program = load_program(&FontRef::new(&font.unwrap()).unwrap()).unwrap();
    for text in ["कर क्", "क्क क् र", " त् तर", "र्क क् क"]
    {
        for direction in [1, 3] {
            let mut r = Request::new(text, direction, b"Deva");
            r.level = 0;
            let (plan, ranges) = (program_plan(&program, &r).unwrap(), ranges(&r));
            let mut run = program::Run::default();
            program::shape(&program, &plan, &program_text(&r, &ranges, 0), &mut run).unwrap();
            let whole = program_shaped(&run);
            for flags in [3, BEYOND] {
                let wrong = wrong_join(&program, &plan, &r, &whole, None, flags);
                let at = wrong.map(|(at, _)| at);
                assert_eq!(at, None, "{r:?} with {flags}");
            }
        }
    }
}

/// Letters are spaced by size, and signs go with their letter. A sign that moved before its letter
/// is spaced only where text starts with it.
#[test]
fn spacing_by_size_knows_where_text_starts() {
    let font = fs::read(repository(
        "benches/fixtures/fonts/noto-sans-devanagari/NotoSansDevanagari.ttf",
    ))
    .unwrap();
    let font = FontRef::new(&font).unwrap();
    // One track, the normal one, by two sizes. Twelve points are halfway between them.
    let track = |small: i16, large: i16| {
        let values = [small as u16, large as u16];
        let head = [1, 0, 0, 12, 0, 0, 1, 2, 0, 28, 0, 0, 256, 36, 10, 0, 14, 0];
        big_endian(&[&head[..], &values].concat())
    };
    // Only fonts that describe their style have tracks.
    let style = big_endian(&[1, 1, 8, 0, 0, 0, 0, 0, 0, 2]);
    let spaced = |small, large| {
        let changes: [(_, &[u8]); 2] = [(*b"trak", &track(small, large)), (*b"STAT", &style)];
        load_program(&FontRef::new(&with_tables(&font, &changes)).unwrap()).unwrap()
    };
    // Halves go up.
    let spaced = [(38, spaced(38, 38)), (-1, spaced(-2, -1))];
    let plain = load_program(&font).unwrap();
    for (text, letters) in [(" जि", 2), ("जि", 2), ("क जि कि", 5), ("कि कि", 4)]
    {
        let r = Request::new(text, 0, b"Deva");
        let width = |program| {
            let (plan, ranges) = (program_plan(program, &r).unwrap(), ranges(&r));
            let mut run = program::Run::default();
            program::shape(program, &plan, &program_text(&r, &ranges, 0), &mut run).unwrap();
            let glyphs = program_shaped(&run).glyphs;
            glyphs.iter().map(|g| g.advance.0).sum::<i32>()
        };
        for (by, spaced) in &spaced {
            cuts_that_hold(spaced, &r);
            assert_eq!(
                width(spaced),
                width(&plain) + by * letters,
                "{text} by {by}"
            );
        }
    }
}

/// What a long text costs grows with its length only, also where steps put glyphs in or take some
/// out all over it.
#[test]
fn work_grows_with_the_text_alone() {
    let system = "/System/Library/Fonts/Supplemental";
    let mut run = program::Run::default();
    let cases: [(&str, &[u8; 4], u8, &str); 5] = [
        (
            "NotoSansBatak-Regular.ttf",
            b"Batk",
            0,
            "\u{1BC2}\u{1BC2}\u{1BEE}\u{1BF2} ",
        ),
        (
            "NotoSansModi-Regular.ttf",
            b"Modi",
            0,
            "\u{11640} \u{11630}",
        ),
        (
            "NotoSansSyriac-Regular.ttf",
            b"Syrc",
            1,
            "\u{70F}\u{710}\u{712}\u{713} ",
        ),
        ("Khmer MN.ttc", b"Khmr", 0, "\u{17C1} \u{1780}\u{17D2}"),
        ("Tahoma.ttf", b"Thai", 0, "\u{E01}\u{E48}\u{E33}"),
    ];
    for (name, script, direction, piece) in cases {
        let Ok(font) = std::fs::read(format!("{system}/{name}")) else {
            println!("{name} is not here");
            continue;
        };
        let compiled = load_program(&FontRef::from_index(&font, 0).unwrap()).unwrap();
        let mut spent = |units: usize| {
            let text: String = piece.chars().cycle().take(units).collect();
            let r = Request::new(&text, direction, script);
            let plan = program_plan(&compiled, &r).unwrap();
            let done = program::shape(&compiled, &plan, &program_text(&r, &[], 0), &mut run);
            assert_eq!(done, Ok(()), "{name}, {units} characters");
            (r.text.len() * 4096 - run.work_left()) as f64 / r.text.len() as f64
        };
        let (short, long) = (spent(5_000), spent(320_000));
        println!("{name}: {short:.1} for each unit, {long:.1} in a long text");
        assert!(long < short * 1.5 + 32.0, "{name}: {short} becomes {long}");
    }
}

/// Text that a font makes longer and longer ends in an error of its own.
#[test]
fn text_of_too_many_glyphs_is_refused() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let a = font.cmap().unwrap().map_codepoint('a').unwrap().to_u32() as u16;
    let half = |t: [u8; 2]| u16::from_be_bytes(t);
    let long = Request::new(&"a".repeat(1200), 0, b"Latn");
    // Every lookup makes 132 glyphs of each, as Noto Sans Duployan does of U+1BC18.
    for (count, expected) in [(1, Ok(())), (3, Err(program::Error::TooLong))] {
        #[rustfmt::skip]
        let mut gsub = vec![
            1, 0, 10, 30, 42 + count * 2,
            1, half(*b"DF"), half(*b"LT"), 8, 4, 0, 0, 0xFFFF, 1, 0,
            1, half(*b"ca"), half(*b"lt"), 8, 0, count,
        ];
        gsub.extend(0..count);
        gsub.push(count);
        let lookup = [&[2, 0, 1, 8, 1, 8, 1, 14, 1, 1, a, 132][..], &[a; 132]].concat();
        gsub.extend((0..count).map(|i| 2 + count * 2 + i * lookup.len() as u16 * 2));
        (0..count).for_each(|_| gsub.extend(&lookup));
        let changed = with_tables(&font, &[(*b"GSUB", &big_endian(&gsub))]);
        let compiled = load_program(&FontRef::new(&changed).unwrap()).unwrap();
        let plan = program_plan(&compiled, &long).unwrap();
        let mut run = program::Run::default();
        let done = program::shape(&compiled, &plan, &program_text(&long, &[], 0), &mut run);
        assert_eq!(done, expected, "{count} lookups");
        assert!(
            run.glyphs().len() <= 1200 * 256 * 17 / 16,
            "{}",
            run.glyphs().len()
        );
    }
}

/// Clusters given by where they start, such as graphemes, come out as HarfBuzz has them when its
/// characters are given the same numbers.
#[test]
fn clusters_start_where_the_text_says() {
    let texts = [
        (
            "inter-v4.1/Inter-Regular.ttf",
            b"Latn",
            "e\u{301}ffi a\u{308}\u{323}1/2 \u{1F468}\u{200D}\u{1F469}",
        ),
        (
            "noto-sans-devanagari/NotoSansDevanagari.ttf",
            b"Deva",
            "\u{915}\u{94D}\u{937}\u{93F} \u{930}\u{94D}\u{924}\u{947}\u{93F}",
        ),
        // Spaces and brackets go with the script around them, which only the caller knows.
        (
            "inter-v4.1/Inter-Regular.ttf",
            b"Hebr",
            "\u{5E9}\u{5DC}\u{5D5}\u{5DD} (\u{5D0}\u{5B8}) 12, T",
        ),
        (
            "amiri-1.002/Amiri-Regular.ttf",
            b"Arab",
            "\u{644}\u{64E}\u{627} \u{628}\u{650}\u{633}\u{652}\u{645}",
        ),
    ];
    let (mut merged, mut kept_apart) = (0, 0);
    for (name, script, text) in texts {
        let data = fs::read(repository(&format!("benches/fixtures/fonts/{name}"))).unwrap();
        let program = load_program(&FontRef::new(&data).unwrap()).unwrap();
        let reference = oracle::Font::new(&data, 0).unwrap();
        let units: Vec<_> = text.encode_utf16().collect();
        let is_whole = |at: &u32| units[*at as usize] & 0xFC00 != 0xDC00;
        for seed in 0..200u32 {
            // Any starts will do, those of graphemes among them. Some are before the run.
            let starts: Vec<u32> = (0..units.len() as u32)
                .filter(is_whole)
                .filter(|at| seed == 0 || (seed * 7 + at * at * 13) % 5 < 2)
                .collect();
            for (direction, level, mut from) in [
                (0, 0, 0),
                (1, 0, 0),
                (0, 1, 2),
                (1, 1, 2),
                (2, 0, 1),
                (3, 0, 0),
            ] {
                let mut r = Request::new(text, direction, script);
                (r.level, r.item.start) = (level, from);
                let mut asked = oracle::Request {
                    starts: starts.clone(),
                    item: r.item.clone(),
                    level,
                    ..oracle::Request::new(text, direction, *script)
                };
                // What is around such text is in question, and not here.
                if reference.is_turned(&asked) {
                    (from, r.item.start, asked.item.start) = (0, 0, 0);
                }
                let plan = program_plan(&program, &r).unwrap();
                let mut run = program::Run::default();
                let given = program::Text {
                    starts: &starts,
                    ..program_text(&r, &[], 0)
                };
                program::shape(&program, &plan, &given, &mut run).unwrap();
                let actual = program_shaped(&run);
                let mut glyphs: Vec<_> = actual
                    .glyphs
                    .iter()
                    .map(|g| oracle::Glyph {
                        id: g.id,
                        cluster: g.cluster,
                        flags: g.flags,
                        advance: g.advance,
                        offset: g.offset,
                    })
                    .collect();
                if level == 1 && reference.is_turned(&asked) {
                    kept_apart += merge_as_turned(&reference.shape(&asked), &mut glyphs);
                }
                assert_eq!(
                    reference.check(&asked, &glyphs).err(),
                    None,
                    "{asked:?} {name}"
                );
                for cluster in actual.glyphs.chunk_by(|a, b| a.cluster == b.cluster) {
                    let first = starts.iter().find(|start| **start as usize >= from);
                    assert!(
                        starts.contains(&cluster[0].cluster)
                            || first.is_none_or(|first| cluster[0].cluster < *first)
                    );
                    assert!(cluster.iter().all(|g| g.flags == cluster[0].flags));
                    merged += (cluster.len() > 1) as usize;
                }
            }
        }
    }
    assert!(merged > 1000 && kept_apart > 0);
}

/// A deliberate difference: HarfBuzz merges the clusters of a grapheme when it turns text around at level 1,
/// also ones it was given. Does the same to a result, flags included, and returns how many glyphs had another.
fn merge_as_turned(expected: &[oracle::Glyph], actual: &mut [oracle::Glyph]) -> usize {
    let (mut from, mut apart) = (0, 0);
    for cluster in expected.chunk_by(|a, b| a.cluster == b.cluster) {
        let end = actual.len().min(from + cluster.len());
        let parts = &mut actual[from..end];
        from = end;
        let flags = parts.iter().fold(0, |flags, part| flags | part.flags);
        for part in parts {
            assert!(part.cluster >= cluster[0].cluster);
            apart += (part.cluster != cluster[0].cluster) as usize;
            (part.cluster, part.flags) = (cluster[0].cluster, flags);
        }
    }
    apart
}

/// A flag stays with its cluster when the glyph that had it goes into a ligature.
#[test]
fn ligatures_keep_the_flags_of_their_parts() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let charmap = font.cmap().unwrap();
    let [a, b, c, d, x] =
        ['a', 'b', 'c', 'd', 'x'].map(|c| charmap.map_codepoint(c).unwrap().to_u32() as u16);
    let half = |t: [u8; 2]| u16::from_be_bytes(t);
    #[rustfmt::skip]
    let gsub = big_endian(&[
        1, 0, 10, 30, 46,
        1, half(*b"DF"), half(*b"LT"), 8, 4, 0, 0, 0xFFFF, 1, 0,
        // The feature, of the first lookup and the last.
        1, half(*b"ca"), half(*b"lt"), 8, 0, 2, 0, 2,
        3, 8, 44, 64,
        // `b` before `c` becomes `d`, and `a d` one glyph.
        5, 0, 1, 8, 1, 8, 1, 14, 1, 1, b, 1, 4, 2, 1, c, 0, 1,
        1, 0, 1, 8, 1, 6, d.wrapping_sub(b), 1, 1, b,
        4, 0, 1, 8, 1, 8, 1, 14, 1, 1, a, 1, 4, x, 2, d,
    ]);
    let changed = with_tables(&font, &[(*b"GSUB", &gsub), (*b"GPOS", &[])]);
    let program = load_program(&FontRef::new(&changed).unwrap()).unwrap();
    // Nothing is kerned, which would hide it. From the text's end the ligature has the cluster of its last part.
    for (text, direction) in [("cabcab", 0), ("bacbac", 1), ("bacbac", 3)] {
        for level in [0, 1, 2] {
            let mut r = Request::new(text, direction, b"Latn");
            r.level = level;
            cuts_that_hold(&program, &r);
        }
    }
}

/// Marks at the start of a text go to the letter that text before it ends with, past signs that are
/// never seen: as rules or their boxes place them, or as one character with it.
#[test]
fn marks_that_start_a_text_wait_for_a_letter() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    // Rules for a pair of glyphs, and so none by boxes either.
    let other = [&HEAD[..], &[1, 4, 1, 0, 1, 8, 1, 8, 4, 10, 1, 1, 1]].concat();
    for rules in [None, Some(vec![]), Some(big_endian(&other))] {
        let data = rules.map_or(data.clone(), |r| with_tables(&font, &[(*b"GPOS", &r)]));
        let program = load_program(&FontRef::new(&data).unwrap()).unwrap();
        let of = |text: &str| {
            let mut r = Request::new(text, 0, b"Latn");
            r.flags = 0x40;
            let plan = program_plan(&program, &r).unwrap();
            let mut run = program::Run::default();
            program::shape(&program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
            program_shaped(&run).glyphs
        };
        let places = |glyphs: &[Glyph]| -> Vec<_> {
            glyphs.iter().map(|g| (g.id, g.advance, g.offset)).collect()
        };
        let signs = ["", "\u{200B}", "\u{200B}\u{200B}", "\u{301}\u{200B}"];
        let mut joined = 0;
        for text in signs.map(|signs| format!("{signs}\u{301}")) {
            let alone = of(&text);
            for letter in ["l", "e"] {
                let whole = of(&format!("{letter}{text}"));
                if [places(&of(letter)), places(&alone)].concat() != places(&whole) {
                    joined += 1;
                    assert!(alone[0].flags & 2 != 0, "{text:?} {alone:?} {whole:?}");
                }
            }
        }
        assert!(joined > 0);
    }
}

/// Forms for fonts of more than 65,535 glyphs, and the number of none, are no reason to go on
/// without the rules in them.
#[test]
fn forms_that_are_not_read_are_named() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let refusal = |tag: [u8; 4], words: &[u16]| {
        let changed = with_tables(&font, &[(tag, &big_endian(words))]);
        let refused = load_program(&FontRef::new(&changed).unwrap()).err();
        refused.map_or(String::new(), |e| format!("{e:?}"))
    };
    for (kind, format) in [(1, 3), (2, 2), (4, 2), (5, 6), (6, 5)] {
        // A coverage of no glyphs follows, for forms that start as the known ones.
        let lookup = [kind, 0, 1, 8, format, 6, 0, 1, 0];
        let words = [&HEAD[..], &[1, 4], &lookup].concat();
        let refused = refusal(*b"GSUB", &words);
        let expected = format!("format {format} in a lookup of type {kind} in GSUB");
        assert!(refused.contains(&expected), "{expected}: {refused}");
    }
    // HarfBuzz has no such form either.
    let unknown = [&HEAD[..], &[1, 4, 5, 0, 1, 8, 9, 6, 0, 1, 0]].concat();
    assert_eq!(refusal(*b"GSUB", &unknown), "");
    assert!(refusal(*b"MAXP", &[1]).contains("the table MAXP"));
}

/// Where a rule has no classes, or some of a form there is not, all glyphs are of class zero, and it
/// applies. Glyphs a rule starts with in such a form are none.
#[test]
fn rules_apply_without_their_classes() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let charmap = font.cmap().unwrap();
    let [a, b, x] = ['a', 'b', 'x'].map(|c| charmap.map_codepoint(c).unwrap().to_u32() as u16);
    let single = vec![1, 0, 1, 8, 1, 6, x.wrapping_sub(a), 1, 1, a];
    for (covers, classes, at, applies) in [
        (1, 2, 1, true),
        (1, 0, 1, true),
        (1, 9, 1, true),
        (1, 5, 1, true),
        (1, 2, 0, true),
        (9, 2, 1, false),
    ] {
        // `a` before another glyph, both of class zero.
        #[rustfmt::skip]
        let plain = vec![5, 0, 1, 8, 2, 10, at * 16, 1, 22, covers, 1, a, classes, 0, 0, 1, 4, 2, 1, 0, 0, 1];
        #[rustfmt::skip]
        let chain = vec![6, 0, 1, 8, 2, 14, at * 20, at * 20, at * 20, 1, 26, covers, 1, a, classes, 0, 0, 1, 4, 0, 2, 0, 0, 1, 0, 1];
        for rule in [plain, chain] {
            let kind = rule[0];
            let gsub = with_lookups(b"calt", 1, &[rule, single.clone()]);
            let changed = with_tables(&font, &[(*b"GSUB", &gsub), (*b"GPOS", &[])]);
            let program = load_program(&FontRef::new(&changed).unwrap()).unwrap();
            let r = Request::new("ab", 0, b"Latn");
            let mut run = program::Run::default();
            let plan = program_plan(&program, &r).unwrap();
            program::shape(&program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
            let glyphs: Vec<_> = run.glyphs().iter().map(|g| g.glyph()).collect();
            let first = if applies { x } else { a };
            assert_eq!(glyphs, [first, b], "{kind} {covers} {classes} {at}");
        }
    }
}

/// A place in a list of rules that has none ends the search where it stands, and takes no other rule
/// away.
#[test]
fn a_missing_rule_ends_the_search() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let charmap = font.cmap().unwrap();
    let [a, b, x] = ['a', 'b', 'x'].map(|c| charmap.map_codepoint(c).unwrap().to_u32() as u16);
    let single = vec![1, 0, 1, 8, 1, 6, x.wrapping_sub(a), 1, 1, a];
    // Rules for `a` in the order of their places: missing ones, and one before `b`.
    for (places, applies) in [
        (vec![true], true),
        (vec![true, false], true),
        (vec![false, true], false),
        (vec![true, false, false, false, false], true),
        (vec![false, false, false, false, true], false),
    ] {
        let count = places.len() as u16;
        for kind in [5, 6] {
            let rule: &[u16] = if kind == 5 {
                &[2, 1, b, 0, 1]
            } else {
                &[0, 2, b, 0, 1, 0, 1]
            };
            let mut words = vec![kind, 0, 1, 8, 1, 8, 1, 14, 1, 1, a, count];
            words.extend(
                places
                    .iter()
                    .map(|is_there| if *is_there { 2 + 2 * count } else { 0 }),
            );
            words.extend(rule);
            let gsub = with_lookups(b"calt", 1, &[words, single.clone()]);
            let changed = with_tables(&font, &[(*b"GSUB", &gsub), (*b"GPOS", &[])]);
            let program = load_program(&FontRef::new(&changed).unwrap()).unwrap();
            let r = Request::new("ab", 0, b"Latn");
            let mut run = program::Run::default();
            let plan = program_plan(&program, &r).unwrap();
            program::shape(&program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
            let glyphs: Vec<_> = run.glyphs().iter().map(|g| g.glyph()).collect();
            assert_eq!(
                glyphs,
                [if applies { x } else { a }, b],
                "{kind} {places:?}"
            );
        }
    }
}

/// What is picked by chance depends on how often that happened before in the text, so no part of
/// one may be put beside a part of another, not even where all of it is one cluster.
#[test]
fn what_is_picked_by_chance_joins_nothing() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let charmap = font.cmap().unwrap();
    let [a, b, x] = ['a', 'b', 'x'].map(|c| charmap.map_codepoint(c).unwrap().to_u32() as u16);
    let alternates = vec![3, 0, 1, 8, 1, 14, 1, 8, 2, b, x, 1, 1, a];
    let gsub = with_lookups(b"rand", 1, &[alternates]);
    let changed = with_tables(&font, &[(*b"GSUB", &gsub), (*b"GPOS", &[])]);
    let program = load_program(&FontRef::new(&changed).unwrap()).unwrap();
    let shaped = |text: &str| {
        let mut r = Request::new(text, 0, b"Latn");
        r.flags = 0x140;
        let mut run = program::Run::default();
        let plan = program_plan(&program, &r).unwrap();
        program::shape(&program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
        let glyphs = run.glyphs().iter();
        glyphs.map(|g| (g.glyph(), g.flags())).collect::<Vec<_>>()
    };
    let ids = |text| shaped(text).iter().map(|g| g.0).collect::<Vec<_>>();
    assert_ne!(ids("aa"), [ids("a"), ids("a")].concat());
    // Nothing meets the first glyph from the left, which is all the third flag speaks of.
    for text in ["a", "aa", "ca", "acc", "cca"] {
        let glyphs = shaped(text);
        assert!(glyphs.iter().all(|g| g.1 & 2 != 0), "{text}");
        assert!(glyphs[1..].iter().all(|g| g.1 & 4 != 0), "{text}");
    }
}

/// Where a text ends or starts inside what one letter or sign is made of, the next one may not be
/// put beside it, in a font without a word on any of them.
#[test]
fn parts_of_one_sign_join_nothing() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    // One script by its old name, without features or lookups.
    let named = b"\0\x01\0\0\0\x0A\0\x1C\0\x1E\0\x01deva\0\x08\0\x04\0\0\0\0\xFF\xFF\0\0\0\0\0\0";
    let bare = with_tables(
        &font,
        &[(*b"GSUB", named), (*b"GPOS", &[]), (*b"GDEF", &[])],
    );
    let program = load_program(&FontRef::new(&bare).unwrap()).unwrap();
    let mut unmarked = Vec::new();
    for (script, before, after) in [
        (b"Thai", "\u{E01}\u{E48}", "\u{E33}"),
        (b"Thai", "\u{E01}", "\u{E33}\u{E01}"),
        (b"Laoo", "\u{E81}\u{EC8}", "\u{EB3}"),
        (b"Zyyy", "\u{1F1EB}", "\u{1F1F7}"),
        (b"Zyyy", "\u{1F1EB}\u{1F1F7}\u{1F1FA}", "\u{1F1F8}a"),
        (b"Zyyy", "\u{1F469}\u{200D}", "\u{1F4BB}"),
        (b"Zyyy", "\u{1F44D}", "\u{1F3FD}"),
        (b"Kana", "\u{FF76}", "\u{FF9E}"),
        (b"Arab", "\u{628}\u{200D}", "\u{628}"),
        (b"Latn", "\u{1F469}\u{200D}", "\u{1F4BB}"),
        (b"Deva", "\u{915}\u{94D}", "\u{937}"),
    ] {
        for (level, direction) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
            if !joins_or_says_so(&program, script, [before, after], level, direction) {
                unmarked.push((before, after, level, direction));
            }
        }
    }
    assert!(unmarked.is_empty(), "{unmarked:?}");
}

/// What a neighbour alone keeps from happening does not reach past it, or one letter typed would
/// have a whole paragraph shaped again.
#[test]
fn a_refusal_by_the_neighbour_reaches_no_farther() {
    for (font, direction, script, text) in [
        (
            "inter-v4.1/Inter-Regular.ttf",
            0,
            b"Latn",
            "the quick brown fox",
        ),
        (
            "amiri-1.002/Amiri-Regular.ttf",
            1,
            b"Arab",
            "\u{627}\u{644}\u{633}\u{644}\u{627}\u{645} \u{639}\u{644}\u{64A}\u{643}\u{645}",
        ),
    ] {
        let data = fs::read(repository(&format!("benches/fixtures/fonts/{font}"))).unwrap();
        let program = load_program(&FontRef::new(&data).unwrap()).unwrap();
        let text: Vec<u16> = text.encode_utf16().collect();
        let r = Request {
            item: 0..text.len(),
            direction,
            script: *script,
            language: None,
            features: Vec::new(),
            level: 1,
            flags: ENGINE_FLAGS,
            text,
        };
        let mut run = program::Run::default();
        let plan = program_plan(&program, &r).unwrap();
        program::shape(&program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
        let glyphs = program_shaped(&run).glyphs;
        let space = |g: &&Glyph| r.text[g.cluster as usize] == 32;
        assert!(glyphs.iter().any(|g| space(&g)));
        assert!(glyphs.iter().filter(space).all(|g| g.flags & BEYOND == 0));
    }
}

/// A table whose only feature, of a name, runs the first lookups there are, as many as wanted.
fn with_lookups(feature: &[u8; 4], runs: u16, lookups: &[Vec<u16>]) -> Vec<u8> {
    let mut words = HEAD[..15].to_vec();
    words[4] += runs * 2 - 2;
    let name = [0, 2].map(|at| u16::from_be_bytes([feature[at], feature[at + 1]]));
    words.extend([1, name[0], name[1], 8, 0, runs]);
    words.extend(0..runs);
    words.push(lookups.len() as u16);
    let mut place = 2 + 2 * lookups.len() as u16;
    for lookup in lookups {
        words.push(place);
        place += 2 * lookup.len() as u16;
    }
    words.extend(lookups.concat());
    big_endian(&words)
}

/// A lookup that runs another at a glyph between others.
fn between(back: &[u16], glyph: u16, ahead: &[u16], runs: u16) -> Vec<u16> {
    let glyphs = [back, &[glyph], ahead];
    let mut words = vec![6, 0, 1, 8, 3];
    let mut place = 16 + 2 * (back.len() + ahead.len()) as u16;
    for part in glyphs {
        words.push(part.len() as u16);
        for _ in part {
            words.push(place);
            place += 6;
        }
    }
    words.extend([1, 0, runs]);
    words.extend(glyphs.concat().iter().flat_map(|glyph| [1, 1, *glyph]));
    words
}

/// What `BEYOND` promises of two shapes needs it clear in the cluster after the two at the boundary
/// as well: that alone says that nothing farther on had a say in the last of them, even where they
/// are the same glyphs in both.
#[test]
fn shapes_are_exchanged_between_clusters_that_stand_alone() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let charmap = font.cmap().unwrap();
    let [a, b, c, w, x, y] =
        ['a', 'b', 'c', 'w', 'x', 'y'].map(|c| charmap.map_codepoint(c).unwrap().to_u32() as u16);
    let single = |from: u16, to: u16| vec![1, 0, 1, 8, 1, 6, to.wrapping_sub(from), 1, 1, from];
    // `a` before `b` is wider.
    let pairs = vec![2, 0, 1, 8, 1, 12, 4, 0, 1, 18, 1, 1, a, 1, b, 500];
    let kern = with_lookups(b"kern", 1, &[pairs]);
    let none: &[u8] = &[];
    // Rules, their positions, the two texts and the letter their boundary is before, and whether
    // the glyphs beside it are the same in both.
    let cases = [
        // What follows has changed the second glyph.
        (
            with_lookups(b"calt", 1, &[between(&[], b, &[c], 1), single(b, y)]),
            &kern[..],
            ["abc", "abd"],
            'b',
            false,
        ),
        // The same, and what would change it otherwise is a rule that ends where a text starts.
        (
            with_lookups(
                b"calt",
                2,
                &[
                    between(&[], a, &[c], 2),
                    between(&[x, w], a, &[], 3),
                    single(a, b),
                    single(a, y),
                ],
            ),
            none,
            ["wxac", "xad"],
            'a',
            false,
        ),
        // It is changed back, and has kept the first one from changing in between.
        (
            with_lookups(
                b"calt",
                3,
                &[
                    between(&[], b, &[c], 3),
                    between(&[w], a, &[b], 4),
                    single(y, b),
                    single(b, y),
                    single(a, x),
                ],
            ),
            none,
            ["wabc", "abd"],
            'b',
            true,
        ),
    ];
    for (rules, positions, texts, at, are_same) in cases {
        let changed = with_tables(
            &font,
            &[(*b"GSUB", &rules), (*b"GPOS", positions), (*b"kern", none)],
        );
        let program = load_program(&FontRef::new(&changed).unwrap()).unwrap();
        let mut run = program::Run::default();
        let mut shape = |text: &str| {
            let mut r = Request::new(text, 0, b"Latn");
            (r.level, r.flags) = (1, ENGINE_FLAGS);
            let plan = program_plan(&program, &r).unwrap();
            program::shape(&program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
            program_shaped(&run).glyphs
        };
        let places = texts.map(|text| text.find(at).unwrap());
        let [one, other] = texts.map(|text| shape(text));
        let drawn = |glyphs: &[Glyph]| -> Vec<_> {
            glyphs.iter().map(|g| (g.id, g.advance, g.offset)).collect()
        };
        let joined = [&one[..places[0]], &other[places[1]..]].concat();
        let whole = shape(&[&texts[0][..places[0]], &texts[1][places[1]..]].concat());
        assert_ne!(drawn(&joined), drawn(&whole), "{texts:?}");
        let ids = |glyphs: &[Glyph], at: usize| [glyphs[at - 1].id, glyphs[at].id];
        assert_eq!(ids(&one, places[0]) == ids(&other, places[1]), are_same);
        // Whether the flag is clear in so many clusters from the one before the boundary.
        let clear = |count: usize| {
            let from = |glyphs: &[Glyph], at: usize| {
                let some = &glyphs[at - 1..at - 1 + count];
                some.iter().all(|g| g.flags & BEYOND == 0)
            };
            from(&one, places[0]) && from(&other, places[1])
        };
        assert!(clear(2), "{texts:?}: {one:?} {other:?}");
        assert!(!clear(3), "{texts:?}: {one:?} {other:?}");
    }
}

/// The same for rules drawn at random, that change what others need, with a mark and joiners in
/// between, in either direction.
#[test]
fn shapes_of_chained_rules_are_exchanged() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let charmap = font.cmap().unwrap();
    let letters = ['a', 'b', 'c', '\u{301}', '\u{200D}', '\u{200C}'];
    let ids = [0, 1, 2, 3].map(|at| charmap.map_codepoint(letters[at]).unwrap().to_u32() as u16);
    let fonts = number("GLYPH_VM_CHAINS", 300);
    // With all that is promised, and without one of it: the text, then a cluster of a shape.
    let mut wrong = [0; 8];
    let mut exchanged = 0;
    for seed in 0..fonts {
        let mut rng = Rng(seed * 2 + 1);
        let runs = 2 + rng.below(4);
        let singles = 3;
        // Mostly letters, which rules turn into each other.
        let mut lookups: Vec<Vec<u16>> = (0..runs)
            .map(|_| {
                let mut some = |most: usize| -> Vec<u16> {
                    let count = rng.below(most + 1);
                    (0..count).map(|_| ids[rng.below(4)]).collect()
                };
                let (back, ahead) = (some(2), some(2));
                let glyph = ids[rng.below(3)];
                let mut lookup = match rng.below(6) {
                    0 => vec![
                        1,
                        0,
                        1,
                        8,
                        1,
                        6,
                        ids[rng.below(3)].wrapping_sub(glyph),
                        1,
                        1,
                        glyph,
                    ],
                    1 => {
                        let [to, with] = [0; 2].map(|_| ids[rng.below(3)]);
                        vec![4, 0, 1, 8, 1, 8, 1, 14, 1, 1, glyph, 1, 4, to, 2, with]
                    }
                    _ => between(&back, glyph, &ahead, (runs + rng.below(singles)) as u16),
                };
                // Marks count, or are passed over.
                lookup[1] = 8 * rng.below(2) as u16;
                lookup
            })
            .collect();
        // Each makes one letter of all.
        for to in &ids[..singles] {
            let mut all = ids[..singles].to_vec();
            all.sort();
            let mut lookup = vec![1, 0, 1, 8, 2, 12, 3, *to, *to, *to, 1, 3];
            lookup.extend(all);
            lookups.push(lookup);
        }
        let rules = with_lookups(b"calt", runs as u16, &lookups);
        let pair = [0; 2].map(|_| ids[rng.below(3)]);
        let pairs = vec![
            2, 0, 1, 8, 1, 12, 4, 0, 1, 18, 1, 1, pair[0], 1, pair[1], 500,
        ];
        let positions = with_lookups(b"kern", 1, &[pairs]);
        let none: &[u8] = &[];
        let changed = with_tables(
            &font,
            &[(*b"GSUB", &rules), (*b"GPOS", &positions), (*b"kern", none)],
        );
        let program = load_program(&FontRef::new(&changed).unwrap()).unwrap();
        let mut run = program::Run::default();
        for _ in 0..number("GLYPH_VM_CHAIN_TEXTS", 400) {
            let direction = rng.below(2) as u8;
            let is_same = rng.chance(75);
            let mut text = |least: usize, most: usize| -> Vec<u16> {
                let count = least + rng.below(most - least + 1);
                let one = |_| {
                    let most = if rng.chance(75) { 3 } else { 6 };
                    letters[rng.below(most)] as u16
                };
                (0..count).map(one).collect()
            };
            let middle = text(2, 2);
            let other = if is_same { middle.clone() } else { text(2, 2) };
            let middles = [middle, other];
            let sides = [0; 2].map(|_| [text(0, 3), text(0, 3)]);
            let mut shape = |text: Vec<u16>| {
                let mut r = Request::new("", direction, b"Latn");
                (r.level, r.flags) = (1, ENGINE_FLAGS);
                (r.item, r.text) = (0..text.len(), text);
                let plan = program_plan(&program, &r).unwrap();
                program::shape(&program, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
                let mut glyphs = program_shaped(&run).glyphs;
                if direction == 1 {
                    glyphs.reverse();
                }
                glyphs
            };
            let whole = |n: usize, m: usize| {
                let [before, after] = [&middles[n][..1], &middles[m][1..]];
                [&sides[n][0][..], before, after, &sides[m][1]].concat()
            };
            let [one, other] = [0, 1].map(|n| shape(whole(n, n)));
            // The two clusters and the one after them, or the end.
            let places = |glyphs: &[Glyph], n: usize| {
                let first = sides[n][0].len();
                let end = first + 2 + sides[n][1].len();
                let at = |cluster: usize| match cluster == end {
                    true => Some(glyphs.len()),
                    false => glyphs.iter().position(|g| g.cluster as usize == cluster),
                };
                Some([at(first)?, at(first + 1)?, at(first + 2)?])
            };
            let (Some(from), Some(to)) = (places(&one, 0), places(&other, 1)) else {
                continue;
            };
            let clear = |(glyphs, at): (&[Glyph], usize)| {
                let cluster = glyphs.get(at).map(|g| g.cluster);
                let mut own = glyphs.iter().filter(|g| Some(g.cluster) == cluster);
                own.all(|g| g.flags & BEYOND == 0)
            };
            let clusters = from.map(|at| (&one[..], at)).into_iter();
            let clusters = clusters.chain(to.map(|at| (&other[..], at))).map(clear);
            let promised = std::iter::once(middles[0] == middles[1]).chain(clusters);
            let missing: Vec<usize> = (1..).zip(promised).filter(|p| !p.1).map(|p| p.0).collect();
            let missing = match missing[..] {
                [] => 0,
                [one] => one,
                _ => continue,
            };
            let drawn = |glyphs: &[Glyph]| -> Vec<_> {
                glyphs.iter().map(|g| (g.id, g.advance, g.offset)).collect()
            };
            let joined = [&one[..from[1]], &other[to[1]..]].concat();
            let is_wrong = drawn(&joined) != drawn(&shape(whole(0, 1)));
            exchanged += (missing == 0) as usize;
            wrong[missing] += is_wrong as usize;
            assert!(
                missing != 0 || !is_wrong || fonts > 1000,
                "font {seed}, {direction}: {:?} and {:?}",
                String::from_utf16_lossy(&whole(0, 0)),
                String::from_utf16_lossy(&whole(1, 1)),
            );
        }
    }
    println!("{exchanged} exchanged; wrong {wrong:?}");
    assert!(exchanged > 0 && wrong[0] == 0);
    // The text, the cluster before the boundary and the ones after the two all count alone. An attempt
    // that marks another one of them marks its neighbor too.
    assert!([1, 2, 4, 7].iter().all(|at| wrong[*at] > 0), "{wrong:?}");
}
