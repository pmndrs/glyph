//! Languages lead to the systems of a font that HarfBuzz 15.2.0 takes for them: in fonts where
//! every system makes another glyph of `a`.

mod support;

use pmndrs_glyph_harfbuzz_oracle as oracle;
use pmndrs_glyph_shaper_vm::program::{self, Direction, Plan};
use read_fonts::{FontRef, TableProvider};
use std::collections::{BTreeMap, BTreeSet};
use support::*;

/// Names that Unicode has retired. HarfBuzz knows them only by themselves; we know them with a region
/// or a script too, where it takes `zh-min-nan-tw` for Minangkabau.
const RETIRED: [&str; 8] = [
    "art-lojban-",
    "i-hak-",
    "i-lux-",
    "i-navajo-",
    "no-bok-",
    "no-nyn-",
    "zh-min-",
    "zh-min-nan-",
];

/// A substitution table with these systems of one script. The first glyph after `a` is for the
/// default system, and the others follow in order, but every third does as the default one.
fn systems(tags: &[[u8; 4]], a: u16) -> Vec<u8> {
    let count = tags.len() as u16 + 1;
    let mut out: Vec<u16> = vec![1, 0, 10, 0, 0, 1];
    let name = |tag: &[u8; 4]| [[tag[0], tag[1]], [tag[2], tag[3]]].map(u16::from_be_bytes);
    out.extend(name(b"DFLT"));
    out.push(8);
    // Each system has nothing but the feature it requires.
    out.extend([4 + (count - 1) * 6, count - 1]);
    for (i, tag) in tags.iter().enumerate() {
        out.extend(name(tag));
        out.push(4 + (count - 1) * 6 + (i as u16 + 1) * 6);
    }
    (0..count).for_each(|i| out.extend([0, if i % 3 == 1 { 0 } else { i }, 0]));
    out[3] = out.len() as u16 * 2;
    out.push(count);
    for i in 0..count {
        out.extend(name(b"test"));
        out.push(2 + count * 6 + i * 6);
    }
    (0..count).for_each(|i| out.extend([0, 1, i]));
    out[4] = out.len() as u16 * 2;
    out.push(count);
    out.extend((0..count).map(|i| 2 + count * 2 + i * 20));
    (0..count).for_each(|i| out.extend([1, 0, 1, 8, 1, 6, i + 1, 1, 1, a]));
    out.iter().flat_map(|word| word.to_be_bytes()).collect()
}

/// `languages.txt` is what `generate-language-tag-data.mjs` writes for this HarfBuzz.
#[test]
fn rules_are_those_of_harfbuzz() {
    let mut rules: BTreeMap<_, _> = language_names().collect();
    let letters = || 'a'..='z';
    for (a, b) in letters().flat_map(|a| letters().map(move |b| (a, b))) {
        rules.entry(format!("{a}{b}")).or_default();
        for c in letters() {
            rules
                .entry(format!("{a}{b}{c}"))
                .or_insert_with(|| vec![format!("{a}{b}{c}").to_uppercase()]);
        }
    }
    for (name, tags) in rules {
        let tags: Vec<_> = tags.iter().map(|tag| format!("{tag:4}")).collect();
        let expected = oracle::language_systems(&name);
        let expected: Vec<_> = expected
            .iter()
            .map(|tag| String::from_utf8_lossy(tag))
            .collect();
        assert_eq!(tags, expected, "{name}");
    }
}

#[test]
fn languages_lead_where_harfbuzz_takes_them() {
    let path = repository("benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
    let inter = std::fs::read(path).unwrap();
    let inter = FontRef::new(&inter).unwrap();
    let a = inter.cmap().unwrap().map_codepoint('a').unwrap().to_u32() as u16;
    let mut tags = BTreeSet::from([*b"ABC ", *b"XYZ ", *b"QQQ ", *b"AB  ", *b"A1B "]);
    let mut names = BTreeSet::new();
    for (name, own) in language_names() {
        tags.extend(own.iter().map(|tag| {
            let mut all = [b' '; 4];
            all[..tag.len()].copy_from_slice(tag.as_bytes());
            all
        }));
        names.insert(name);
    }
    let tags: Vec<_> = tags.into_iter().collect();
    let words = "abc xyz qqq ab und zh ar hant hans latn hk mo tw md th gb 419 yue bok fonipa polyton geok a x \
        hbotdeu hbot-5a485420 hbotdflt hbotq-x min nan u-co-phonebk 1abc abcd";
    let words: Vec<_> = words.split_whitespace().collect();
    names.extend(words.iter().map(|word| word.to_string()));
    let mut names: Vec<_> = names.into_iter().collect();
    let mut rng = Rng(number("GLYPH_VM_SEED", 1));
    for _ in 0..number("GLYPH_VM_CASES", 20_000) {
        let mut name = rng.pick(&names[..1600.min(names.len())]).clone();
        for _ in 0..rng.below(4) {
            name = format!("{name}-{}", rng.pick(&words));
        }
        names.push(name);
    }
    // A language of three letters has no closer one: the compiler leaves out what would only matter
    // for `hak-yue-tw`.
    let is_double = |name: &str| {
        let mut parts = name.split('-').map(str::len);
        parts.next() == Some(3) && parts.next() == Some(3)
    };
    names.retain(|name| {
        let is_retired = RETIRED.iter().any(|retired| name.starts_with(retired));
        name == "zh-min-nan" || !is_retired && !is_double(name)
    });
    let mut wrong = BTreeMap::<_, usize>::new();
    let letter = Request::new("a", 0, b"Latn");
    let text = program_text(&letter, &[], 0);
    for font in 0..number("GLYPH_VM_MADE", 60) {
        let chance = [100, 50, 10, 2, 1][font as usize % 5];
        let own: Vec<_> = tags
            .iter()
            .copied()
            .filter(|_| rng.chance(chance))
            .collect();
        let table = systems(&own, a);
        let data = with_tables(&inter, &[(*b"GSUB", &table)]);
        let program = load_program(&FontRef::new(&data).unwrap()).unwrap();
        let reference = oracle::Font::new(&data, 0).unwrap();
        let mut run = program::Run::default();
        for name in names.iter().filter(|_| font < 5 || rng.chance(10)) {
            let mut request = oracle::Request::new("a", 0, *b"Latn");
            request.language = Some(name.clone());
            let expected = reference.shape(&request)[0].id;
            let latin = u32::from_be_bytes(*b"Latn");
            let plan = Plan::new(
                &program,
                Direction::LeftToRight,
                latin,
                name.as_bytes(),
                &[],
            );
            program::shape(&program, &plan.unwrap(), &text, &mut run).unwrap();
            let actual = u32::from(run.glyphs()[0].glyph());
            if actual != expected {
                let system = |glyph: u32| match glyph.checked_sub(u32::from(a) + 2) {
                    None => "default".to_owned(),
                    Some(at) => String::from_utf8_lossy(&own[at as usize]).into_owned(),
                };
                let what = format!("{name}: {} for {}", system(actual), system(expected));
                *wrong.entry(what).or_default() += 1;
            }
        }
    }
    assert!(
        wrong.is_empty(),
        "{} {:#?}",
        wrong.len(),
        wrong.iter().take(60).collect::<Vec<_>>()
    );
}
