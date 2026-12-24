//! HarfRust as the reference for the compiled-font VM.
#![allow(dead_code)]

pub mod apple;

use pmndrs_glyph_harfbuzz_oracle as hb;
use pmndrs_glyph_shaper_vm as vm;
use read_fonts::{types::Tag, FontRef, TableProvider};
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;
use std::sync::OnceLock;
use std::{env, fs};

/// SplitMix64.
pub struct Rng(pub u64);
impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        z ^ (z >> 31)
    }
    pub fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }
    pub fn chance(&mut self, percent: usize) -> bool {
        self.below(100) < percent
    }
    pub fn pick<'a, T>(&mut self, from: &'a [T]) -> &'a T {
        &from[self.below(from.len())]
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Glyph {
    pub id: u32,
    pub cluster: u32,
    pub flags: u32,
    pub advance: (i32, i32),
    pub offset: (i32, i32),
}

#[derive(Clone, Debug)]
pub struct Request {
    pub text: Vec<u16>,
    /// UTF-16 range of the run; the rest is context.
    pub item: std::ops::Range<usize>,
    /// 0 left to right, 1 right to left, 2 top to bottom, 3 bottom to top.
    pub direction: u8,
    pub script: [u8; 4],
    pub language: Option<Tag>,
    pub features: Vec<([u8; 4], u32, u32, u32)>,
    pub level: u8,
    pub flags: u32,
}

/// Unsafe-to-concat and beyond-pairs, as the engine asks for them, over a whole paragraph.
pub const ENGINE_FLAGS: u32 = 0x3 | 0x40 | 0x100;

impl Request {
    pub fn new(text: &str, direction: u8, script: &[u8; 4]) -> Self {
        let text: Vec<u16> = text.encode_utf16().collect();
        Self {
            item: 0..text.len(),
            text,
            direction,
            script: *script,
            language: None,
            features: Vec::new(),
            level: 1,
            flags: ENGINE_FLAGS,
        }
    }
}

#[derive(Clone)]
pub struct Shaped {
    pub glyphs: Vec<Glyph>,
    pub kern_flagged: Option<bool>,
    /// Why there is nothing to compare.
    pub skipped: Option<String>,
}

fn decode(units: &[u16], first: usize) -> Vec<(char, u32)> {
    let mut at = first as u32;
    char::decode_utf16(units.iter().copied())
        .map(|c| {
            let c = c.unwrap_or(char::REPLACEMENT_CHARACTER);
            let cluster = at;
            at += c.len_utf16() as u32;
            (c, cluster)
        })
        .collect()
}

pub fn harfrust(shaper: &harfrust::Shaper, r: &Request) -> Shaped {
    harfrust_with(shaper, r, None)
}

/// What the compiler knows of languages: how each rule names one, and its tags.
pub fn language_names() -> impl Iterator<Item = (String, Vec<String>)> {
    let rules = include_str!("../../src/compiler/languages.txt").lines();
    rules.map(|rule| {
        let mut words = rule.split(' ');
        let name = words.next().unwrap().replace("-*", "");
        (name.replace('*', "und"), words.map(String::from).collect())
    })
}

/// A language that leads to a system: its name, which Apple's tables go by, and the tag outright.
pub fn language_of(tag: Tag) -> String {
    let tag = tag.to_be_bytes();
    let text = String::from_utf8_lossy(&tag).trim_end().to_owned();
    let name = language_names().find(|(_, tags)| tags.first() == Some(&text));
    let name = name.map_or_else(|| text.to_ascii_lowercase(), |name| name.0);
    format!("{name}-{}", hb::language_of(tag))
}

/// What HarfBuzz makes of a request.
pub fn harfbuzz(font: &hb::Font, r: &Request) -> Vec<hb::Glyph> {
    let mut request = hb::Request::new("", r.direction, r.script);
    request.text = r.text.clone();
    request.item = r.item.clone();
    request.language = r.language.map(language_of);
    let features = r.features.iter();
    request.features = features
        .map(|(tag, value, start, end)| hb::Feature::ranged(*tag, *value, *start, *end))
        .collect();
    request.level = r.level;
    request.flags = r.flags;
    font.shape(&request)
}

/// Glyph boxes a host supplies to both shapers, in the engine's layout.
#[derive(Clone, Copy)]
pub struct Boxes<'a>(pub &'a [u8], pub &'a [u8]);

impl harfrust::font::FontFuncs for Boxes<'_> {
    fn extents(
        &mut self,
        _: &harfrust::font::BuiltinFontFuncs,
        glyph: read_fonts::types::GlyphId,
    ) -> Option<harfrust::GlyphExtents> {
        let glyph = glyph.to_u32() as usize;
        if self.1.get(glyph / 8)? >> (glyph % 8) & 1 == 0 {
            return None;
        }
        let side = |i: usize| {
            let at = glyph * 8 + i * 2;
            i16::from_le_bytes([self.0[at], self.0[at + 1]]) as i32
        };
        Some(harfrust::GlyphExtents {
            x_bearing: side(0),
            y_bearing: side(3),
            width: side(2) - side(0),
            height: side(1) - side(3),
        })
    }
}

pub fn harfrust_with(shaper: &harfrust::Shaper, r: &Request, boxes: Option<Boxes>) -> Shaped {
    use harfrust::{BufferClusterLevel as Level, Direction};
    let direction = [
        Direction::LeftToRight,
        Direction::RightToLeft,
        Direction::TopToBottom,
        Direction::BottomToTop,
    ][r.direction as usize];
    let script = harfrust::Script::from_iso15924_tag(Tag::new(&r.script)).unwrap();
    let features: Vec<_> = r
        .features
        .iter()
        .map(|(tag, value, start, end)| harfrust::Feature {
            tag: Tag::new(tag),
            value: *value,
            start: *start,
            end: *end,
        })
        .collect();
    let tags: Vec<Tag> = r.language.into_iter().collect();
    let plan = harfrust::ShapePlan::new_with_language_tags(
        shaper,
        direction,
        Some(script),
        None,
        &tags,
        &features,
    );
    let mut buffer = harfrust::UnicodeBuffer::new();
    for (c, cluster) in decode(&r.text[r.item.clone()], r.item.start) {
        buffer.add(c, cluster);
    }
    let before = decode(&r.text[..r.item.start], 0);
    let before: Vec<u32> = before.iter().rev().take(5).map(|c| c.0 as u32).collect();
    let after = decode(&r.text[r.item.end..], 0);
    let after: Vec<u32> = after.iter().take(5).map(|c| c.0 as u32).collect();
    buffer.set_pre_context_codepoints(&before);
    buffer.set_post_context_codepoints(&after);
    buffer.set_direction(direction);
    buffer.set_script(script);
    buffer.set_cluster_level(
        [
            Level::MonotoneGraphemes,
            Level::MonotoneCharacters,
            Level::Characters,
            Level::Graphemes,
        ][r.level as usize],
    );
    buffer.set_flags(harfrust::BufferFlags::from_bits(r.flags).unwrap());
    let options = harfrust::ShapeOptions::new()
        .plan(Some(&plan))
        .features(&features);
    let mut boxes = boxes;
    let options = match &mut boxes {
        Some(boxes) => options.font_funcs(Some(boxes)),
        None => options,
    };
    let out = shaper.shape(buffer, options);
    let glyphs = out.glyph_infos().iter().zip(out.glyph_positions());
    Shaped {
        kern_flagged: out.kern_table_flagged(),
        skipped: None,
        glyphs: glyphs
            .map(|(info, pos)| Glyph {
                id: info.glyph_id,
                cluster: info.cluster,
                flags: info.flags().to_bits(),
                advance: (pos.x_advance, pos.y_advance),
                offset: (pos.x_offset, pos.y_offset),
            })
            .collect(),
    }
}

pub fn vm_plan(font: &vm::Font, r: &Request) -> (vm::Plan, Vec<vm::Feature>) {
    use vm::Direction;
    let direction = [
        Direction::LeftToRight,
        Direction::RightToLeft,
        Direction::TopToBottom,
        Direction::BottomToTop,
    ][r.direction as usize];
    let features: Vec<_> = r
        .features
        .iter()
        .map(|(tag, value, start, end)| vm::Feature {
            tag: vm::Tag::new(tag),
            value: *value,
            start: *start,
            end: *end,
        })
        .collect();
    let script = vm::Script::from_iso15924_tag(vm::Tag::new(&r.script)).unwrap();
    let tags: Vec<_> = r
        .language
        .iter()
        .map(|t| vm::Tag::from_be_bytes(t.to_be_bytes()))
        .collect();
    let plan = vm::Plan::new(font, direction, Some(script), None, &tags, &features)
        .expect("script supported");
    (plan, features)
}

/// Loads a request, its text split at `gap` as a gap buffer would hold it.
pub fn load(buffer: &mut vm::Buffer, r: &Request, gap: usize) {
    let split = |range: std::ops::Range<usize>| {
        let at = gap.clamp(range.start, range.end);
        (&r.text[range.start..at], &r.text[at..range.end])
    };
    let (a, b) = split(r.item.clone());
    buffer.set_text(a, b, r.item.start as u32);
    let (a, b) = split(0..r.item.start);
    buffer.set_pre_context(a, b);
    let (a, b) = split(r.item.end..r.text.len());
    buffer.set_post_context(a, b);
    buffer.set_flags(vm::BufferFlags::from_bits(r.flags).unwrap());
    buffer.set_cluster_level(
        [
            vm::BufferClusterLevel::MonotoneGraphemes,
            vm::BufferClusterLevel::MonotoneCharacters,
            vm::BufferClusterLevel::Characters,
            vm::BufferClusterLevel::Graphemes,
        ][r.level as usize],
    );
}

pub fn collect(out: &vm::Glyphs) -> Shaped {
    let glyphs = out.infos().iter().zip(out.positions());
    Shaped {
        kern_flagged: out.kern_table_flagged(),
        skipped: None,
        glyphs: glyphs
            .map(|(info, pos)| Glyph {
                id: info.glyph_id,
                cluster: info.cluster,
                flags: info.flags().to_bits(),
                advance: (pos.x_advance, pos.y_advance),
                offset: (pos.x_offset, pos.y_offset),
            })
            .collect(),
    }
}

pub fn compiled(font: &vm::Font, buffer: &mut vm::Buffer, r: &Request, gap: usize) -> Shaped {
    let (plan, features) = vm_plan(font, r);
    load(buffer, r, gap);
    collect(&vm::shape(font, &plan, &features, buffer).expect("direction supported"))
}

/// The first thing that differs, as a mismatch class.
pub fn difference(a: &Shaped, b: &Shaped) -> Option<&'static str> {
    let column = |f: fn(&Glyph) -> (i32, i32)| a.glyphs.iter().map(f).ne(b.glyphs.iter().map(f));
    if a.glyphs.len() != b.glyphs.len() || column(|g| (g.id as i32, 0)) {
        Some("glyphs")
    } else if column(|g| (g.cluster as i32, 0)) {
        Some("clusters")
    } else if column(|g| g.advance) {
        Some("advances")
    } else if column(|g| g.offset) {
        Some("offsets")
    } else if column(|g| ((g.flags & 1) as i32, 0)) {
        Some("unsafe to break")
    } else if column(|g| ((g.flags & 2) as i32, 0)) {
        Some("unsafe to concat")
    } else if column(|g| ((g.flags & 4) as i32, 0)) {
        Some("beyond pairs or tatweel")
    } else if a.kern_flagged != b.kern_flagged {
        Some("kern table use")
    } else {
        None
    }
}

/// The first way a program's result falls short of what is expected of it. It may mark more than
/// that as unsafe, since a text joined where it says nothing has to come out right.
pub fn shortfall(expected: &Shaped, actual: &Shaped) -> Option<&'static str> {
    let mut wider = Shaped {
        skipped: None,
        glyphs: expected.glyphs.clone(),
        kern_flagged: expected.kern_flagged,
    };
    for (wider, actual) in wider.glyphs.iter_mut().zip(&actual.glyphs) {
        wider.flags |= actual.flags & 7;
    }
    difference(&wider, actual)
}

/// What a font can shape, grouped for generating text.
pub struct Inventory {
    /// Characters by script tag.
    pub scripts: Vec<([u8; 4], Vec<char>)>,
    pub common: Vec<char>,
    pub features: Vec<[u8; 4]>,
    pub languages: Vec<Tag>,
    pub vertical: bool,
    /// The same of scripts the font has no character of.
    pub absent: Vec<([u8; 4], Vec<char>)>,
}

/// The script the reference takes a character to be of.
fn script_of(c: char) -> [u8; 4] {
    let mut buffer = harfrust::UnicodeBuffer::new();
    buffer.push_str(c.encode_utf8(&mut [0; 4]));
    buffer.guess_segment_properties();
    buffer.script().tag().to_be_bytes()
}

/// Characters of every script, some of each large one.
fn every_script() -> &'static BTreeMap<[u8; 4], Vec<char>> {
    static ALL: OnceLock<BTreeMap<[u8; 4], Vec<char>>> = OnceLock::new();
    ALL.get_or_init(|| {
        let mut all: BTreeMap<_, Vec<char>> = BTreeMap::new();
        for c in '\0'..=char::MAX {
            all.entry(script_of(c)).or_default().push(c);
        }
        for common in [b"Zzzz", b"Zyyy", b"Zinh"] {
            all.remove(common);
        }
        for chars in all.values_mut() {
            *chars = chars
                .iter()
                .copied()
                .step_by(1 + chars.len() / 400)
                .collect();
        }
        all
    })
}

/// Characters that steer shaping without belonging to a script.
const CONTROLS: &[char] = &[
    '\u{200C}',
    '\u{200D}',
    '\u{034F}',
    '\u{00AD}',
    '\u{2060}',
    '\u{FE0E}',
    '\u{FE0F}',
    '\u{25CC}',
    '\u{0640}',
    '\u{200B}',
    '\u{200E}',
    '\u{00A0}',
    '\u{2011}',
    '\u{0301}',
    '\u{0308}',
    '\u{0323}',
    '\u{064B}',
    '\u{0651}',
    '\u{0654}',
    '\u{1F3FB}',
    '\u{2044}',
    '\u{2010}',
    '\u{3099}',
];

impl Inventory {
    pub fn new(font: &FontRef) -> Self {
        let charmap = read_fonts_charmap(font);
        let mut scripts: BTreeMap<[u8; 4], Vec<char>> = BTreeMap::new();
        let mut common = Vec::new();
        for c in charmap {
            let tag = script_of(c);
            if tag == *b"Zzzz" || tag == *b"Zyyy" || tag == *b"Zinh" {
                common.push(c);
            } else {
                scripts.entry(tag).or_default().push(c);
            }
        }
        if scripts.is_empty() {
            scripts.insert(*b"Latn", common.clone());
        }
        let mut features = BTreeSet::new();
        let mut languages = BTreeSet::new();
        let lists = [
            font.gsub()
                .ok()
                .map(|t| (t.feature_list(), t.script_list())),
            font.gpos()
                .ok()
                .map(|t| (t.feature_list(), t.script_list())),
        ];
        for (list, scripts) in lists.into_iter().flatten() {
            if let Ok(list) = list {
                let records = list.feature_records().iter();
                features.extend(records.map(|r| r.feature_tag().to_be_bytes()));
            }
            if let Ok(scripts) = scripts {
                for record in scripts.script_records() {
                    if let Ok(script) = record.script(scripts.offset_data()) {
                        languages
                            .extend(script.lang_sys_records().iter().map(|r| r.lang_sys_tag()));
                    }
                }
            }
        }
        features.extend([*b"kern", *b"liga", *b"calt", *b"ccmp", *b"mark"]);
        let kerns = |tag: &[u8; 4]| font.table_data(Tag::new(tag)).is_some();
        if kerns(b"kern") || kerns(b"kerx") {
            features.insert(*b"vkrn");
        }
        Self {
            scripts: scripts.into_iter().collect(),
            common,
            features: features.into_iter().collect(),
            languages: languages.into_iter().collect(),
            vertical: false,
            absent: Vec::new(),
        }
    }

    /// Lets requests ask for scripts the font has no character of too.
    pub fn with_absent(mut self) -> Self {
        let has = |script: &[u8; 4]| self.scripts.iter().any(|s| s.0 == *script);
        let absent = every_script().iter().filter(|s| !has(s.0));
        self.absent = absent.map(|(s, chars)| (*s, chars.clone())).collect();
        self
    }

    /// A seeded request over the font's own characters, features and languages.
    pub fn request(&self, rng: &mut Rng) -> Request {
        let is_absent = !self.absent.is_empty() && rng.chance(15);
        let from = if is_absent {
            &self.absent
        } else {
            &self.scripts
        };
        let (script, chars) = rng.pick(from).clone();
        // A few characters repeated often reach rules a uniform draw almost never does.
        let window = rng.below(chars.len());
        let stride = 1 + rng.below(3);
        let near: Vec<char> = (0..8)
            .map(|i| chars[(window + i * stride) % chars.len()])
            .collect();
        let longest = if rng.chance(10) { 120 } else { 16 };
        let len = 1 + rng.below(longest);
        let mut text = String::new();
        for _ in 0..len {
            text.push(match rng.below(20) {
                0 => *rng.pick(CONTROLS),
                1 | 2 => ' ',
                3 if !self.common.is_empty() => *rng.pick(&self.common),
                4 => {
                    let other = rng_script(self, rng.0);
                    *rng.pick(&other.1)
                }
                5..=11 => *rng.pick(&near),
                _ => *rng.pick(&chars),
            });
        }
        let mut text: Vec<u16> = text.encode_utf16().collect();
        if rng.chance(2) {
            let at = rng.below(text.len());
            text.insert(at, 0xD800 + rng.below(0x800) as u16);
        }
        let mut item = 0..text.len();
        if rng.chance(40) {
            let a = rng.below(text.len());
            let b = rng.below(text.len() + 1);
            item = a.min(b)..a.max(b).max(a.min(b) + 1);
        }
        let native = is_rtl(&script) as u8;
        let direction = match rng.below(20) {
            0 => 1 - native,
            1 | 2 if self.vertical => 2,
            3 if self.vertical => 3,
            _ => native,
        };
        let mut features = Vec::new();
        if rng.chance(50) {
            for _ in 0..1 + rng.below(4) {
                let (start, end) = if rng.chance(50) {
                    (0, u32::MAX)
                } else {
                    let a = rng.below(text.len() + 1);
                    let b = rng.below(text.len() + 1);
                    (a.min(b) as u32, a.max(b) as u32)
                };
                let value = *rng.pick(&[0, 1, 1, 1, 2, 3]);
                features.push((*rng.pick(&self.features), value, start, end));
            }
        }
        let script = match rng.below(40) {
            0 => rng.pick(&self.scripts).0,
            1 => *b"Zyyy",
            _ => script,
        };
        let language =
            (!self.languages.is_empty() && rng.chance(25)).then(|| *rng.pick(&self.languages));
        let mut flags = ENGINE_FLAGS;
        if rng.chance(20) {
            flags = rng.below(0x200) as u32 & !0x20;
        }
        Request {
            text,
            item,
            direction,
            script,
            language,
            features,
            level: rng.below(4) as u8,
            flags,
        }
    }
}

fn rng_script(inventory: &Inventory, seed: u64) -> &([u8; 4], Vec<char>) {
    &inventory.scripts[seed as usize % inventory.scripts.len()]
}

pub fn is_rtl(script: &[u8; 4]) -> bool {
    let script = harfrust::Script::from_iso15924_tag(Tag::new(script)).unwrap();
    const RTL: &[&[u8; 4]] = &[
        b"Arab", b"Hebr", b"Syrc", b"Thaa", b"Cprt", b"Khar", b"Phnx", b"Nkoo", b"Lydi", b"Avst",
        b"Armi", b"Phli", b"Prti", b"Sarb", b"Orkh", b"Samr", b"Mand", b"Merc", b"Mero", b"Mani",
        b"Mend", b"Nbat", b"Narb", b"Palm", b"Phlp", b"Hatr", b"Adlm", b"Rohg", b"Sogo", b"Sogd",
        b"Elym", b"Chrs", b"Yezi", b"Ougr", b"Gara", b"Sidt",
    ];
    RTL.iter().any(|t| script.tag() == Tag::new(t))
}

pub fn read_fonts_charmap(font: &FontRef) -> Vec<char> {
    let data = harfrust::ShaperData::new(font);
    let _ = &data;
    use read_fonts::tables::cmap::CmapSubtable;
    let Ok(cmap) = font.cmap() else {
        return vec!['a'];
    };
    let mut chars = BTreeSet::new();
    for record in cmap.encoding_records() {
        match record.subtable(cmap.offset_data()) {
            Ok(CmapSubtable::Format4(t)) => chars.extend(t.iter().map(|(c, _)| c)),
            Ok(CmapSubtable::Format12(t)) => chars.extend(t.iter().map(|(c, _)| c)),
            Ok(CmapSubtable::Format0(_)) => chars.extend(0x20..0x7F),
            _ => {}
        }
    }
    let chars: Vec<char> = chars.into_iter().filter_map(char::from_u32).collect();
    if chars.is_empty() {
        vec!['a']
    } else {
        chars
    }
}

#[derive(Default)]
pub struct Tally {
    pub cases: usize,
    pub glyphs: usize,
    pub classes: BTreeMap<&'static str, usize>,
    pub first: Option<String>,
    /// The first of each class.
    pub samples: BTreeMap<&'static str, String>,
    /// Texts along a line, then those down a column.
    pub sides: [Side; 2],
}

#[derive(Default, Debug)]
pub struct Side {
    pub cases: usize,
    pub classes: BTreeMap<&'static str, usize>,
    /// Cases nothing was compared for, by the reason.
    pub skipped: BTreeMap<String, usize>,
}

impl Tally {
    pub fn mismatches(&self) -> usize {
        self.classes.values().sum()
    }
    pub fn merge(&mut self, other: Tally) {
        self.cases += other.cases;
        self.glyphs += other.glyphs;
        for (class, n) in other.classes {
            *self.classes.entry(class).or_default() += n;
        }
        if self.first.is_none() {
            self.first = other.first;
        }
        for (side, other) in self.sides.iter_mut().zip(other.sides) {
            side.cases += other.cases;
            for (class, n) in other.classes {
                *side.classes.entry(class).or_default() += n;
            }
            for (why, n) in other.skipped {
                *side.skipped.entry(why).or_default() += n;
            }
        }
        for (class, sample) in other.samples {
            self.samples.entry(class).or_insert(sample);
        }
    }
}

/// Compiles a font and shapes seeded requests with both shapers on several threads. Where they
/// differ HarfBuzz judges: the vendored HarfRust and the programs give each mark without a letter its
/// circle, and the port leaves out one that comes 15 syllables after another, as HarfBuzz does.
pub fn fuzz(
    data: &[u8],
    index: u32,
    options: vm::compiler::Options,
    seed: u64,
    cases: usize,
    extra: &[Request],
) -> Result<Tally, String> {
    let font = FontRef::from_index(data, index).map_err(|e| e.to_string())?;
    let words = vm::compiler::compile(&font, options).map_err(|e| e.to_string())?;
    let compiled_font = vm::Font::new(&words).ok_or("the compiled font does not load")?;
    let shaper_data = harfrust::ShaperData::new(&font);
    let judge = hb::Font::new(data, index)?;
    let mut inventory = Inventory::new(&font);
    inventory.vertical = options.vertical;
    run(&inventory, seed, cases, extra, |r, buffer, gap| {
        let shaper = shaper_data.shaper(&font).build();
        let (expected, actual) = (
            harfrust(&shaper, r),
            compiled(&compiled_font, buffer, r, gap),
        );
        if difference(&expected, &actual).is_none() {
            return (expected, actual);
        }
        let glyphs = harfbuzz(&judge, r).into_iter().map(|g| Glyph {
            id: g.id,
            cluster: g.cluster,
            flags: g.flags,
            advance: g.advance,
            offset: g.offset,
        });
        let judged = Shaped {
            glyphs: glyphs.collect(),
            ..actual.clone()
        };
        // The port has HarfRust's flags for joining, which are not all of HarfBuzz's.
        let is_right = matches!(shortfall(&judged, &actual), None | Some("unsafe to concat"));
        (if is_right { actual.clone() } else { expected }, actual)
    })
}

/// Shapes a variable font at seeded instances, both shapers reading the same glyph boxes. `None`
/// for a font that does not vary.
#[cfg(feature = "variations")]
pub fn fuzz_instances(
    data: &[u8],
    index: u32,
    seed: u64,
    cases: usize,
) -> Result<Option<Tally>, String> {
    use read_fonts::types::{F2Dot14, Fixed, GlyphId};
    let font = FontRef::from_index(data, index).map_err(|e| e.to_string())?;
    let Ok(fvar) = font.fvar() else {
        return Ok(None);
    };
    let options = vm::compiler::Options {
        variations: true,
        ..Default::default()
    };
    let words = vm::compiler::compile(&font, options).map_err(|e| e.to_string())?;
    let compiled_font = vm::Font::new(&words).ok_or("the compiled font does not load")?;
    let shaper_data = harfrust::ShaperData::new(&font);
    let inventory = Inventory::new(&font);
    let glyphs = font.maxp().map_err(|e| e.to_string())?.num_glyphs() as usize;
    let (mut records, mut available) = (vec![0; glyphs * 8], vec![0; glyphs.div_ceil(8)]);
    if let (Ok(loca), Ok(glyf)) = (font.loca(None), font.glyf()) {
        for glyph in 0..glyphs {
            if let Ok(Some(g)) = loca.get_glyf(GlyphId::new(glyph as u32), &glyf) {
                available[glyph / 8] |= 1 << (glyph % 8);
                for (i, v) in [g.x_min(), g.y_min(), g.x_max(), g.y_max()]
                    .iter()
                    .enumerate()
                {
                    records[glyph * 8 + i * 2..][..2].copy_from_slice(&v.to_le_bytes());
                }
            }
        }
    }
    let boxes = Boxes(&records, &available);
    let host = vm::HostExtents {
        records: &records,
        availability: &available,
    };
    let axes = fvar.axes().map_err(|e| e.to_string())?;
    let mut rng = Rng(seed);
    let mut total = Tally::default();
    const INSTANCES: usize = 24;
    for i in 0..INSTANCES {
        let settings: Vec<_> = axes
            .iter()
            .filter_map(|axis| {
                let range = [axis.min_value(), axis.default_value(), axis.max_value()];
                let span = (range[2].to_bits() as i64 - range[0].to_bits() as i64).max(1);
                let value = match rng.below(5) {
                    0 => return None,
                    1 => *rng.pick(&range),
                    // Past either end now and then.
                    _ => {
                        let offset = rng.below(span as usize * 11 / 10) as i64;
                        Fixed::from_bits((range[0].to_bits() as i64 + offset) as i32)
                    }
                };
                Some((axis.axis_tag(), value))
            })
            .collect();
        let ours: Vec<_> = settings
            .iter()
            .map(|(tag, v)| (vm::Tag::new(&tag.to_be_bytes()), v.to_bits()))
            .collect();
        let coords = compiled_font.normalize(&ours);
        let mut expected = vec![F2Dot14::ZERO; axes.len()];
        fvar.user_to_normalized(font.avar().ok().as_ref(), settings.clone(), &mut expected);
        let expected: Vec<i16> = expected.iter().map(|c| c.to_bits()).collect();
        if coords != expected {
            return Err(format!(
                "{settings:?} normalizes to {coords:?}, not {expected:?}"
            ));
        }
        let there = harfrust::ShaperInstance::from_coords(
            &font,
            coords.iter().map(|c| F2Dot14::from_bits(*c)),
        );
        let here = compiled_font.instance(&coords).ok_or("no instance")?;
        let varied = compiled_font.at(&here).with_extents(host);
        let tally = run(
            &inventory,
            seed + i as u64,
            cases / INSTANCES,
            &[],
            |r, buffer, gap| {
                let shaper = shaper_data.shaper(&font).instance(Some(&there)).build();
                let expected = harfrust_with(&shaper, r, Some(boxes));
                (expected, compiled(&varied, buffer, r, gap))
            },
        )?;
        total.merge(tally);
    }
    Ok(Some(total))
}

pub fn run(
    inventory: &Inventory,
    seed: u64,
    cases: usize,
    extra: &[Request],
    both: impl Fn(&Request, &mut vm::Buffer, usize) -> (Shaped, Shaped) + Sync,
) -> Result<Tally, String> {
    let both = &both;
    let threads = number("GLYPH_VM_THREADS", 6) as usize;
    let mut total = Tally::default();
    std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads)
            .map(|worker| {
                scope.spawn(move || {
                    let mut rng = Rng(seed ^ (worker as u64) << 40);
                    let mut buffer = vm::Buffer::default();
                    let mut tally = Tally::default();
                    let fixed = extra.iter().skip(worker).step_by(threads).cloned();
                    let count = cases / threads;
                    let fixed: Vec<_> = fixed.collect();
                    for i in 0..fixed.len() + count {
                        let request = match fixed.get(i) {
                            Some(r) => r.clone(),
                            None => inventory.request(&mut rng),
                        };
                        let gap = rng.below(request.text.len() + 1);
                        let (expected, actual) = both(&request, &mut buffer, gap);
                        tally.cases += 1;
                        tally.glyphs += expected.glyphs.len();
                        let side = &mut tally.sides[(request.direction > 1) as usize];
                        side.cases += 1;
                        if let Some(why) = &actual.skipped {
                            *side.skipped.entry(why.clone()).or_default() += 1;
                            continue;
                        }
                        if let Some(class) = difference(&expected, &actual) {
                            *side.classes.entry(class).or_default() += 1;
                            *tally.classes.entry(class).or_default() += 1;
                            let size = request.text.len();
                            if !tally.samples.contains_key(class) || size < 6 {
                                let request = shrink(request, |r| {
                                    let gap = gap.min(r.text.len());
                                    let (expected, actual) = both(r, &mut buffer, gap);
                                    difference(&expected, &actual).is_some()
                                });
                                let gap = gap.min(request.text.len());
                                let (expected, actual) = both(&request, &mut buffer, gap);
                                let class = difference(&expected, &actual).unwrap();
                                let sample = format!(
                                    "{class}\n{request:?}\n{:?}\nexpected {:#?}\nactual {:#?}",
                                    String::from_utf16_lossy(&request.text),
                                    Rows(&expected.glyphs),
                                    Rows(&actual.glyphs),
                                );
                                tally.samples.insert(class, sample.clone());
                                tally.first = Some(sample);
                            }
                        }
                    }
                    tally
                })
            })
            .collect();
        for worker in workers {
            total.merge(worker.join().map_err(|_| "a shaper panicked".to_string())?);
        }
        Ok::<_, String>(())
    })?;
    Ok(total)
}

/// The least that is left of a request while it still differs.
fn shrink(mut request: Request, mut differs: impl FnMut(&Request) -> bool) -> Request {
    let mut tries: Vec<Request> = Vec::new();
    loop {
        tries.clear();
        for size in [16, 4, 1] {
            for at in 0..request.text.len().saturating_sub(size - 1) {
                let mut less = request.clone();
                less.text.drain(at..at + size);
                let moved = |i: usize| if i > at { i.max(at + size) - size } else { i };
                less.item = moved(less.item.start)..moved(less.item.end);
                if !less.item.is_empty() {
                    tries.push(less);
                }
            }
        }
        for i in 0..request.features.len() {
            let mut less = request.clone();
            less.features.remove(i);
            tries.push(less);
        }
        let mut plain = [(); 4].map(|_| request.clone());
        plain[0].level = 0;
        plain[1].language = None;
        plain[2].flags = 323;
        plain[3].item = 0..request.text.len();
        tries.extend(plain);
        let size = |r: &Request| {
            let options = (r.level != 0) as usize + r.language.is_some() as usize;
            let outside = r.text.len() - r.item.len();
            let flags = (r.flags != 323) as usize;
            (r.text.len() + r.features.len() + options + flags, outside)
        };
        let now = size(&request);
        let found = tries.iter().find(|less| size(less) < now && differs(less));
        match found {
            Some(less) => request = less.clone(),
            None => return request,
        }
    }
}

pub struct Rows<'a>(pub &'a [Glyph]);
impl std::fmt::Debug for Rows<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        for g in self.0 {
            write!(
                f,
                "\n  {:5} @{:<3} flags {:03b} advance {:?} offset {:?}",
                g.id, g.cluster, g.flags, g.advance, g.offset
            )?;
        }
        Ok(())
    }
}

pub fn number(name: &str, default: u64) -> u64 {
    env::var(name).map_or(default, |v| v.parse().expect(name))
}

pub fn repository(path: &str) -> String {
    format!("{}/../../../../{path}", env!("CARGO_MANIFEST_DIR"))
}

/// Every font of the repository.
const FONTS: &[&str] = &[
    "amiri-1.002/Amiri-Regular.ttf",
    "dancing-script-3.000/DancingScript-Regular.otf",
    "dot-gothic-16/DotGothic16-Regular.ttf",
    "font-awesome-free-6.7.2/fa-solid-900.ttf",
    "fredoka-issue-216/Fredoka-Regular.ttf",
    "inter-v4.1/Inter-Regular.ttf",
    "noto-sans-cjk-2.004/NotoSansCJKjp-Regular.otf",
    "noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf",
    "noto-sans-devanagari/NotoSansDevanagari.ttf",
    "source-serif-4.005/SourceSerif4-Regular.ttf",
];

/// The fonts `GLYPH_VM_FONTS` lists, or else those of the repository, so that a run without a list
/// checks something; and whether there is a list.
pub fn listed_fonts() -> (Vec<String>, bool) {
    match env::var("GLYPH_VM_FONTS") {
        Ok(paths) => (paths.split(':').map(String::from).collect(), true),
        Err(_) => {
            let path = |name: &&str| repository(&format!("benches/fixtures/fonts/{name}"));
            (FONTS.iter().map(path).collect(), false)
        }
    }
}

/// The committed shaping cases of a font, in every cluster level and split at every boundary.
pub fn corpus(name: &str) -> Vec<Request> {
    let path = repository(&format!("benches/fixtures/shaping/{name}/cases.json"));
    let json: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    let defaults = &json["defaults"];
    let mut requests = Vec::new();
    for case in json["cases"].as_array().unwrap() {
        let get = |key: &str| case.get(key).unwrap_or(&defaults[key]);
        let script: [u8; 4] = get("script")
            .as_str()
            .unwrap()
            .as_bytes()
            .try_into()
            .unwrap();
        let direction = (get("direction") == "rtl") as u8;
        let whole = Request::new(case["text"].as_str().unwrap(), direction, &script);
        for level in 0..4 {
            let request = Request {
                level,
                ..whole.clone()
            };
            for at in 1..request.text.len() {
                for item in [0..at, at..request.text.len()] {
                    requests.push(Request {
                        item,
                        ..request.clone()
                    });
                }
            }
            requests.push(request);
        }
    }
    requests
}

pub const PROGRAM_OPTIONS: vm::compiler::Options = vm::compiler::Options {
    extents: true,
    vertical: true,
    variations: false,
    every_script: true,
};

/// Compiles a font to a shaping program.
pub fn load_program(font: &FontRef) -> Result<vm::program::Program, String> {
    load_with(font, true)
}

pub fn load_with(font: &FontRef, every_script: bool) -> Result<vm::program::Program, String> {
    let options = vm::compiler::Options {
        every_script,
        ..PROGRAM_OPTIONS
    };
    let bytes = vm::compiler::program::compile(font, options).map_err(|e| e.to_string())?;
    vm::program::Program::new(&bytes).map_err(|e| e.to_string())
}

/// The bytes of a program, with or without what the font does away from its default position.
pub fn lower_program(font: &FontRef, variations: bool) -> Result<Vec<u8>, String> {
    let options = vm::compiler::Options {
        variations,
        ..PROGRAM_OPTIONS
    };
    vm::compiler::program::compile(font, options).map_err(|e| e.to_string())
}

pub fn program_plan(font: &vm::program::Program, r: &Request) -> Option<vm::program::Plan> {
    use vm::program::Direction::*;
    let features: Vec<_> = r
        .features
        .iter()
        .map(|(tag, value, start, end)| vm::program::Feature {
            tag: u32::from_be_bytes(*tag),
            value: *value,
            is_whole: (*start, *end) == WHOLE,
        })
        .collect();
    let direction = [LeftToRight, RightToLeft, TopToBottom, BottomToTop][r.direction as usize];
    let language = r.language.map(language_of).unwrap_or_default();
    vm::program::Plan::new(
        font,
        direction,
        u32::from_be_bytes(r.script),
        language.as_bytes(),
        &features,
    )
}

/// Scripts no program has steps for yet. No other request may be refused.
pub const UNFINISHED: [&[u8; 4]; 1] = [b"Qaag"];

/// What a refused request is counted under. It fails for one that should have been shaped.
pub fn refusal(font: &FontRef, r: &Request) -> String {
    refusal_of(font, r).unwrap_or_else(|why| panic!("{why}: {r:?}"))
}

/// The same, or an error for a request that should have been shaped.
pub fn refusal_of(_font: &FontRef, r: &Request) -> Result<String, String> {
    let script = String::from_utf8_lossy(&r.script);
    let way = ["to the right", "to the left", "down", "up"][r.direction as usize];
    if UNFINISHED.contains(&&r.script) {
        Ok(format!("{script} {way}, not finished"))
    } else {
        Err(format!("{script} {way}, refused"))
    }
}

/// How the compiler begins to say why it refuses a font that it may refuse for now. No font of the
/// repository is one of these.
const REFUSED_FONTS: &[&str] = &["U+", "a glyph map value of 0xFFFF"];

/// Whether a font may be refused for a reason.
pub fn may_refuse(why: &str) -> bool {
    let why = why.strip_prefix("font cannot be compiled: ").unwrap_or(why);
    REFUSED_FONTS.iter().any(|start| why.starts_with(start))
}

const WHOLE: (u32, u32) = (0, u32::MAX);

/// Where the features go that are not over the whole text.
pub fn ranges(r: &Request) -> Vec<Range<u32>> {
    let ranges = r.features.iter().map(|f| (f.2, f.3));
    ranges.filter(|r| *r != WHOLE).map(|r| r.0..r.1).collect()
}

pub fn program_text<'a>(
    r: &'a Request,
    ranges: &'a [Range<u32>],
    gap: usize,
) -> vm::program::Text<'a> {
    let gap = gap.clamp(r.item.start, r.item.end);
    vm::program::Text {
        units: [&r.text[r.item.start..gap], &r.text[gap..r.item.end]],
        first_cluster: r.item.start as u32,
        starts: &[],
        around: [&r.text[..r.item.start], &r.text[r.item.end..]],
        ranges,
        flags: r.flags,
        level: r.level,
    }
}

pub fn program_shaped(run: &vm::program::Run) -> Shaped {
    let glyphs = run.glyphs().iter().zip(run.positions());
    Shaped {
        kern_flagged: run.kern_table(),
        skipped: None,
        glyphs: glyphs
            .map(|(glyph, position)| Glyph {
                id: glyph.glyph() as u32,
                cluster: glyph.cluster,
                flags: glyph.flags() as u32,
                advance: (position.x_advance, position.y_advance),
                offset: (position.x_offset, position.y_offset),
            })
            .collect(),
    }
}

/// A font with some tables replaced, or removed when there is nothing to put in their place.
pub fn with_tables(font: &FontRef, changes: &[([u8; 4], &[u8])]) -> Vec<u8> {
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
