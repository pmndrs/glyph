//! The shaping program against the same judge as the VM: `support` generates and compares, this
//! only supplies the other shaper.

mod support;

use pmndrs_glyph_shaper_vm::program;
use read_fonts::tables::gdef::CaretValue;
use read_fonts::tables::glyf::Glyph as Outline;
use read_fonts::types::{GlyphId, Tag};
use read_fonts::{FontRef, TableProvider};
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::{env, fs};
use support::*;

/// Tables of Apple's own shaping, which the compiler has no operations for yet.
const APPLE_TABLES: &[&[u8; 4]] = &[b"morx", b"mort", b"kerx", b"trak"];

/// Refused requests by script, which are not compared.
type Refused = BTreeMap<String, usize>;

/// Texts HarfBuzz judges instead of the reference, whose command line cannot be asked them.
const UNASKED: &str = "defects not asked of HarfBuzz";

/// Among them, cases the reference decides by glyphs that are no longer there. To see whether a
/// kern subtable matters to a run it searches its whole array, past the end that ligatures and
/// deletions have moved; what it finds there makes it mark every glyph unsafe to concatenate.
/// These are compared with those marks added, and counted.
const STALE: &str = "stale kern glyphs";

/// More of them than one in a thousand cases would hide kern subtables that are really missed.
fn assert_few_stale(cases: usize, refused: &Refused) {
    let stale = refused.get(STALE).copied().unwrap_or_default();
    assert!(stale <= cases / 1000 + 1, "{stale} stale of {cases}");
}

fn is_stale(expected: &Shaped, actual: &mut Shaped, flags: u32) -> bool {
    const WANT_CONCAT: u32 = 0x40;
    let is = (expected.kern_flagged, actual.kern_flagged) == (Some(true), Some(false));
    if is {
        actual.kern_flagged = Some(true);
        if flags & WANT_CONCAT != 0 {
            // It kerns too, and marks beyond pairs where it passes over marks.
            for (actual, expected) in actual.glyphs.iter_mut().zip(&expected.glyphs) {
                actual.flags |= 2 | expected.flags & 4;
            }
        }
    }
    is
}

/// A font as a file, for the command line of HarfBuzz, without Apple's tables, which would go first.
struct OnDisk<'a>(&'a [u8], std::sync::OnceLock<std::path::PathBuf>);

impl<'a> OnDisk<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self(data, Default::default())
    }

    fn path(&self) -> &str {
        let path = self.1.get_or_init(|| {
            let name = format!("glyph-{}-{:p}.ttf", std::process::id(), self.0);
            let path = env::temp_dir().join(name);
            let font = FontRef::from_index(self.0, 0).unwrap();
            let without: Vec<_> = APPLE_TABLES.iter().map(|tag| (**tag, &[][..])).collect();
            fs::write(&path, with_tables(&font, &without)).unwrap();
            path
        });
        path.to_str().unwrap()
    }
}

impl Drop for OnDisk<'_> {
    fn drop(&mut self) {
        if let Some(path) = self.1.get() {
            // A file left behind harms nothing.
            let _ = fs::remove_file(path);
        }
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
    let reference = harfrust::ShaperData::new(&font);
    let mut inventory = Inventory::new(&font).with_absent();
    inventory.vertical = true;
    let refused = Mutex::new(Refused::new());
    let count = |what: &str| *refused.lock().unwrap().entry(what.into()).or_default() += 1;
    let defects = defects::Defects::new(&font);
    let on_disk = OnDisk::new(data);
    thread_local!(static RUN: std::cell::RefCell<program::Run> = Default::default());
    let tally = run(&inventory, seed, cases, extra, |r, _, gap| {
        let expected = harfrust(&reference.shaper(&font).build(), r);
        let Some(plan) = program_plan(&compiled, r) else {
            let script = String::from_utf8_lossy(&r.script).into_owned();
            *refused.lock().unwrap().entry(script).or_default() += 1;
            let same = Shaped {
                glyphs: expected.glyphs.clone(),
                ..expected
            };
            return (expected, same);
        };
        RUN.with_borrow_mut(|run| {
            program::shape(&compiled, &plan, &program_text(r, &ranges(r), gap), run)
                .expect("shapes");
            let mut actual = program_shaped(run);
            if is_stale(&expected, &mut actual, r.flags) {
                count(STALE);
            }
            if difference(&expected, &actual).is_some() {
                if let Some(defect) = defects.of(r, &expected) {
                    if let Some(expected) = defects::corrected(on_disk.path(), r, &actual) {
                        count(defect);
                        return (expected, actual);
                    }
                    // Nothing says what is right here.
                    count(UNASKED);
                    return (program_shaped(run), actual);
                }
            }
            (expected, actual)
        })
    })?;
    Ok((tally, refused.into_inner().unwrap()))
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
    if let Some(first) = &tally.first {
        panic!("{} of {} differ: {first}", tally.mismatches(), tally.cases);
    }
    assert_few_stale(tally.cases, &refused);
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
    if let Some(first) = &tally.first {
        panic!("{} of {} differ: {first}", tally.mismatches(), tally.cases);
    }
    assert_few_stale(tally.cases, &refused);
}

/// A font with some tables replaced, or removed when there is nothing to put in their place.
fn with_tables(font: &FontRef, changes: &[([u8; 4], &[u8])]) -> Vec<u8> {
    let records = font.table_directory().table_records();
    let mut tables: BTreeMap<[u8; 4], &[u8]> = records
        .iter()
        .filter_map(|r| Some((r.tag().to_be_bytes(), font.table_data(r.tag())?.as_bytes())))
        .collect();
    tables.extend(changes.iter().copied());
    tables.retain(|_, data| !data.is_empty());
    let mut head = 0x0001_0000u32.to_be_bytes().to_vec();
    head.extend((tables.len() as u16).to_be_bytes());
    head.extend([0; 6]);
    let (mut body, start) = (Vec::new(), 12 + tables.len() * 16);
    for (tag, data) in tables {
        head.extend(tag);
        for number in [0, start + body.len(), data.len()] {
            head.extend((number as u32).to_be_bytes());
        }
        body.extend(data);
        body.resize(body.len().next_multiple_of(4), 0);
    }
    head.extend(body);
    head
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

#[test]
fn apple_tables_are_refused() {
    let data = inter_file();
    let font = FontRef::new(&data).unwrap();
    let options = pmndrs_glyph_shaper_vm::compiler::Options::default();
    let compile =
        |font: &FontRef| pmndrs_glyph_shaper_vm::compiler::program::compile(font, options);
    assert!(compile(&font).is_ok());
    for table in APPLE_TABLES {
        let data = with_tables(&font, &[(**table, &[0; 8])]);
        let refused = compile(&FontRef::new(&data).unwrap()).unwrap_err();
        assert!(refused.to_string().contains("Apple"), "{refused}");
    }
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

/// Shapes `GLYPH_VM_FONTS`, printing which fonts and scripts are refused. Fonts with Apple's
/// tables are compared without them, as the reference here is built, and listed apart: the
/// compiler refuses them.
#[test]
fn other_fonts() {
    let Ok(paths) = env::var("GLYPH_VM_FONTS") else {
        return;
    };
    let mut failed = 0;
    let (mut cases, mut all_refused) = (0, Refused::new());
    for path in paths.split(':') {
        let name = path.rsplit('/').next().unwrap();
        let mut data = fs::read(path).unwrap();
        // Tables to leave out, so that scripts a font covers without listing them are tried too.
        if let Ok(without) = env::var("GLYPH_VM_WITHOUT") {
            let names = without.split(',').map(|t| t.as_bytes().try_into().unwrap());
            let without: Vec<_> = names.map(|tag: [u8; 4]| (tag, &[][..])).collect();
            data = with_tables(&FontRef::from_index(&data, 0).unwrap(), &without);
        }
        let font = FontRef::from_index(&data, 0).unwrap();
        let has = |tag: &&[u8; 4]| font.table_data(Tag::new(tag)).is_some();
        let apple = if APPLE_TABLES.iter().any(has) {
            " REFUSED for Apple tables, without them"
        } else {
            ""
        };
        match fuzz_program(
            &data,
            number("GLYPH_VM_SEED", 1),
            number("GLYPH_VM_CASES", 6_000) as usize,
            &[],
        ) {
            Ok((tally, refused)) => {
                println!(
                    "{name}:{apple} {} cases, {:?}, refused {refused:?}",
                    tally.cases, tally.classes
                );
                cases += tally.cases;
                for (reason, count) in refused {
                    *all_refused.entry(reason).or_default() += count;
                }
                if let Some(first) = tally.first {
                    failed += 1;
                    if failed <= number("GLYPH_VM_SHOW", 3) {
                        println!("{first}");
                    }
                }
            }
            Err(reason) => println!("{name}: REFUSED {reason}"),
        }
    }
    println!("all fonts: {cases} cases, refused {all_refused:?}");
    assert_eq!(failed, 0);
    assert_few_stale(cases, &all_refused);
}
