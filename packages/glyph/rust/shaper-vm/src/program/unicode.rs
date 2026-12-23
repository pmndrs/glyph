//! The Unicode properties shaping reads, unpacked from `unicode.bin`.
//!
//! The file holds one column after another of LEB128 numbers, ascending values as gaps, so that
//! the module compresses well. `tests::file_is_current` writes and checks it.

use super::record::*;
use alloc::vec::Vec;

static PACKED: &[u8] = include_bytes!("unicode.bin");

const HANGUL: u32 = 0xAC00;
const LEAD: u32 = 0x1100;
const VOWEL: u32 = 0x1161;
const TAIL: u32 = 0x11A7;

/// Characters `first..=last` and what they share.
struct Run {
    first: u32,
    last: u32,
    value: u32,
}

struct Pair {
    whole: u32,
    first: u32,
    /// Zero when the character stands for one other.
    second: u32,
}

pub(super) struct Unicode {
    /// Marks with their reordering class.
    marks: Vec<Run>,
    digits: Vec<Run>,
    pictographs: Vec<Run>,
    mirrors: Vec<(u32, u32)>,
    pairs: Vec<Pair>,
    /// Open addressing from the two halves to a pair's index plus one.
    composed: Vec<u16>,
}

struct Columns<'a>(&'a [u8]);

impl Columns<'_> {
    fn next(&mut self) -> u32 {
        let (mut value, mut shift) = (0, 0);
        loop {
            let byte = self.0[0] as u32;
            self.0 = &self.0[1..];
            value |= (byte & 127) << shift;
            shift += 7;
            if byte < 128 {
                return value;
            }
        }
    }

    /// Starts as gaps from the previous end, lengths, and values when there are any.
    fn runs(&mut self, valued: bool) -> Vec<Run> {
        let mut runs = Vec::new();
        for _ in 0..self.next() {
            let first = self.next();
            runs.push(Run {
                first,
                last: 0,
                value: 0,
            });
        }
        let mut end = 0;
        for run in &mut runs {
            run.first += end;
            run.last = run.first + self.next();
            end = run.last;
        }
        if valued {
            runs.iter_mut().for_each(|run| run.value = self.next());
        }
        runs
    }
}

fn unzigzag(v: u32) -> u32 {
    (v >> 1) ^ (v & 1).wrapping_neg()
}

fn slot(first: u32, second: u32, slots: usize) -> usize {
    (first.wrapping_mul(0x9E37_79B1) ^ second.wrapping_mul(0x85EB_CA77)) as usize >> 7 & (slots - 1)
}

fn find(runs: &[Run], c: u32) -> Option<u32> {
    let run = &runs[runs.partition_point(|run| run.first <= c).checked_sub(1)?];
    (c <= run.last).then_some(run.value)
}

impl Unicode {
    pub fn new() -> Self {
        let mut columns = Columns(PACKED);
        let marks = columns.runs(true);
        let digits = columns.runs(false);
        let pictographs = columns.runs(false);
        let mut mirrors = Vec::new();
        let mut last = 0;
        for _ in 0..columns.next() {
            last += columns.next();
            mirrors.push((last, 0));
        }
        for (c, other) in &mut mirrors {
            *other = c.wrapping_add(unzigzag(columns.next()));
        }
        let mut pairs = Vec::new();
        last = 0;
        for _ in 0..columns.next() {
            last += columns.next();
            pairs.push(Pair {
                whole: last,
                first: 0,
                second: 0,
            });
        }
        last = 0;
        for pair in &mut pairs {
            last = last.wrapping_add(unzigzag(columns.next()));
            pair.first = last;
        }
        pairs
            .iter_mut()
            .for_each(|pair| pair.second = columns.next());
        let mut composed = alloc::vec![0; 4096];
        for (i, pair) in pairs.iter_mut().enumerate() {
            // The low bit tells whether the halves compose again.
            if pair.second & 1 != 0 {
                let mut at = slot(pair.first, pair.second >> 1, composed.len());
                while composed[at] != 0 {
                    at = (at + 1) & 4095;
                }
                composed[at] = i as u16 + 1;
            }
            pair.second >>= 1;
        }
        Self {
            marks,
            digits,
            pictographs,
            mirrors,
            pairs,
            composed,
        }
    }

    pub fn is_pictograph(&self, c: u32) -> bool {
        find(&self.pictographs, c).is_some()
    }

    pub fn mirror(&self, c: u32) -> Option<u32> {
        let i = self.mirrors.binary_search_by_key(&c, |m| m.0).ok()?;
        Some(self.mirrors[i].1)
    }

    /// Record properties of a character.
    pub fn props(&self, c: u32) -> u32 {
        let mut props = match c {
            // Hidden from substitution contexts no more than any other letter, and never ignored:
            // the Mongolian selectors, tags and the grapheme joiner are matched when a rule names
            // them.
            0x034F | 0x180B..=0x180D | 0xE0020..=0xE007F => IGNORABLE | HIDDEN,
            0x200C => IGNORABLE | NON_JOINER,
            0x200D => IGNORABLE | JOINER,
            0x00AD | 0x061C | 0x17B4 | 0x17B5 | 0x180E | 0x200B | 0x200E | 0x200F => IGNORABLE,
            0x202A..=0x202E | 0x2060..=0x206F | 0xFE00..=0xFE0F | 0xFEFF => IGNORABLE,
            0xFFF0..=0xFFF8 | 0x1D173..=0x1D17A | 0xE0000..=0xE0FFF => IGNORABLE,
            0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A | 0x202F | 0x205F | 0x3000 => SPACE,
            _ => 0,
        };
        if c >= 0x80 {
            if let Some(class) = find(&self.marks, c) {
                props |= CHARACTER_MARK | CONTINUES | class << CLASS_SHIFT;
            }
        }
        if find(&self.digits, c).is_some() {
            props |= DIGIT;
        }
        props
    }

    /// Whether a character with a glyph still needs the whole text path: it may join a cluster,
    /// be ignored, reorder, or change its neighbours' features.
    pub fn steers(&self, c: u32) -> bool {
        self.props(c) & (CHARACTER_MARK | IGNORABLE) != 0
            || matches!(c, 0x2044 | 0xFF9E | 0xFF9F | 0x1F1E6..=0x1F1FF | 0x1F3FB..=0x1F3FF)
    }

    pub fn split(&self, c: u32) -> Option<(u32, u32)> {
        let index = c.wrapping_sub(HANGUL);
        if index < 11172 {
            return Some(match index % 28 {
                0 => (LEAD + index / 588, VOWEL + index % 588 / 28),
                tail => (c - tail, TAIL + tail),
            });
        }
        let i = self.pairs.binary_search_by_key(&c, |p| p.whole).ok()?;
        Some((self.pairs[i].first, self.pairs[i].second))
    }

    pub fn join(&self, first: u32, second: u32) -> Option<u32> {
        let (lead, vowel) = (first.wrapping_sub(LEAD), second.wrapping_sub(VOWEL));
        if lead < 19 && vowel < 21 {
            return Some(HANGUL + (lead * 21 + vowel) * 28);
        }
        let (syllable, tail) = (first.wrapping_sub(HANGUL), second.wrapping_sub(TAIL));
        if syllable < 11172 && syllable % 28 == 0 && tail < 28 {
            return Some(first + tail);
        }
        let mut at = slot(first, second, self.composed.len());
        while let Some(i) = self.composed[at].checked_sub(1) {
            let pair = &self.pairs[i as usize];
            if (pair.first, pair.second) == (first, second) {
                return Some(pair.whole);
            }
            at = (at + 1) & 4095;
        }
        None
    }
}

/// How wide a space without a glyph of its own is: one over this part of the em, or a rule below.
pub(super) const WIDTH_NARROW: u32 = 21;
pub(super) const WIDTH_PUNCTUATION: u32 = 20;
pub(super) const WIDTH_FIGURE: u32 = 19;
pub(super) const WIDTH_SPACE: u32 = 18;
pub(super) const WIDTH_MATHEMATICAL: u32 = 17;

pub(super) fn space_width(c: u32) -> u32 {
    match c {
        0x20 | 0xA0 => WIDTH_SPACE,
        0x2000..=0x200A => {
            [2, 1, 2, 1, 3, 4, 6, WIDTH_FIGURE, WIDTH_PUNCTUATION, 5, 16][c as usize - 0x2000]
        }
        0x202F => WIDTH_NARROW,
        0x205F => WIDTH_MATHEMATICAL,
        0x3000 => 1,
        _ => 0,
    }
}

pub(super) fn is_selector(c: u32) -> bool {
    matches!(c, 0xFE00..=0xFE0F | 0xE0100..=0xE01EF)
}

/// The presentation form of a character in vertical text, for fonts without a `vert` feature.
pub(super) fn upright(c: u32) -> Option<u32> {
    const FORMS: [(u16, u16); 33] = [
        (0x2013, 0xFE32),
        (0x2014, 0xFE31),
        (0x2025, 0xFE30),
        (0x2026, 0xFE19),
        (0x3001, 0xFE11),
        (0x3002, 0xFE12),
        (0x3008, 0xFE3F),
        (0x3009, 0xFE40),
        (0x300A, 0xFE3D),
        (0x300B, 0xFE3E),
        (0x300C, 0xFE41),
        (0x300D, 0xFE42),
        (0x300E, 0xFE43),
        (0x300F, 0xFE44),
        (0x3010, 0xFE3B),
        (0x3011, 0xFE3C),
        (0x3014, 0xFE39),
        (0x3015, 0xFE3A),
        (0x3016, 0xFE17),
        (0x3017, 0xFE18),
        (0xFE4F, 0xFE34),
        (0xFF01, 0xFE15),
        (0xFF08, 0xFE35),
        (0xFF09, 0xFE36),
        (0xFF0C, 0xFE10),
        (0xFF1A, 0xFE13),
        (0xFF1B, 0xFE14),
        (0xFF1F, 0xFE16),
        (0xFF3B, 0xFE47),
        (0xFF3D, 0xFE48),
        (0xFF3F, 0xFE33),
        (0xFF5B, 0xFE37),
        (0xFF5D, 0xFE38),
    ];
    let form = FORMS.iter().find(|form| form.0 as u32 == c)?;
    Some(form.1 as u32)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vm::unicode::{self as reference, CharExt};

    fn varint(out: &mut Vec<u8>, mut v: u32) {
        while v >= 128 {
            out.push(v as u8 | 128);
            v >>= 7;
        }
        out.push(v as u8);
    }
    fn zigzag(v: u32) -> u32 {
        v << 1 ^ ((v as i32) >> 31) as u32
    }

    fn runs(out: &mut Vec<u8>, valued: bool, value: impl Fn(u32) -> Option<u32>) {
        let mut runs: Vec<Run> = Vec::new();
        for c in 0..=0x10FFFF {
            let Some(value) = value(c) else { continue };
            match runs.last_mut() {
                Some(run) if run.last + 1 == c && run.value == value => run.last = c,
                _ => runs.push(Run {
                    first: c,
                    last: c,
                    value,
                }),
            }
        }
        varint(out, runs.len() as u32);
        let mut end = 0;
        for run in &runs {
            varint(out, run.first - end);
            end = run.last;
        }
        runs.iter()
            .for_each(|run| varint(out, run.last - run.first));
        if valued {
            runs.iter().for_each(|run| varint(out, run.value));
        }
    }

    fn pack() -> Vec<u8> {
        let mut out = Vec::new();
        runs(&mut out, true, |c| {
            let mark = c.general_category().is_mark();
            mark.then(|| c.modified_combining_class() as u32)
        });
        let decimal = reference::GeneralCategory::DECIMAL_NUMBER;
        runs(&mut out, false, |c| {
            (c.general_category() == decimal).then_some(0)
        });
        runs(&mut out, false, |c| {
            c.is_emoji_extended_pictographic().then_some(0)
        });
        let mirrors: Vec<_> = (0..=0x10FFFFu32)
            .filter_map(|c| Some((c, c.mirrored()?)))
            .collect();
        varint(&mut out, mirrors.len() as u32);
        let mut last = 0;
        for (c, _) in &mirrors {
            varint(&mut out, c - last);
            last = *c;
        }
        mirrors
            .iter()
            .for_each(|(c, m)| varint(&mut out, zigzag(m.wrapping_sub(*c))));
        let pairs: Vec<_> = (0..=0x10FFFF)
            .filter(|c| !(0xAC00..0xD7A4).contains(c))
            .filter_map(|c| Some((c, reference::decompose(c)?)))
            .collect();
        varint(&mut out, pairs.len() as u32);
        last = 0;
        for (c, _) in &pairs {
            varint(&mut out, c - last);
            last = *c;
        }
        last = 0;
        for (_, (a, _)) in &pairs {
            varint(&mut out, zigzag(a.wrapping_sub(last)));
            last = *a;
        }
        for (c, (a, b)) in &pairs {
            let composes = *b != 0 && reference::compose(*a, *b) == Some(*c);
            varint(&mut out, b << 1 | composes as u32);
        }
        out
    }

    #[test]
    fn file_is_current() {
        let packed = pack();
        if std::env::var_os("GLYPH_VM_WRITE_UNICODE").is_some() {
            let path = concat!(env!("CARGO_MANIFEST_DIR"), "/src/program/unicode.bin");
            std::fs::write(path, &packed).unwrap();
        }
        assert!(packed == PACKED, "run again with GLYPH_VM_WRITE_UNICODE=1");
    }

    #[test]
    fn every_character_agrees_with_the_full_tables() {
        use reference::GeneralCategory as Category;
        let unicode = Unicode::new();
        for c in 0..=0x10FFFFu32 {
            let category = c.general_category();
            let props = unicode.props(c);
            let has = |bit: u32| props & bit != 0;
            let class = c.modified_combining_class() as u32;
            assert_eq!(has(CHARACTER_MARK), category.is_mark(), "{c:x}");
            assert_eq!(
                props >> CLASS_SHIFT & 255,
                if category.is_mark() { class } else { 0 }
            );
            assert_eq!(has(IGNORABLE), c.is_default_ignorable(), "{c:x}");
            assert_eq!(has(DIGIT), category == Category::DECIMAL_NUMBER);
            assert_eq!(has(SPACE), category == Category::SPACE_SEPARATOR);
            assert_eq!(space_width(c), c.space_fallback() as u32);
            assert_eq!(unicode.is_pictograph(c), c.is_emoji_extended_pictographic());
            assert_eq!(unicode.mirror(c), c.mirrored());
            assert_eq!(upright(c), c.vertical());
            assert_eq!(is_selector(c), c.is_variation_selector());
            assert_eq!(unicode.split(c), reference::decompose(c), "{c:x}");
            if let Some((a, b)) = reference::decompose(c) {
                assert_eq!(unicode.join(a, b), reference::compose(a, b), "{a:x} {b:x}");
            }
        }
        // Halves that never meet in a character.
        for a in (0..0x3100).chain(0xAC00..0xAC40) {
            for b in (0x300..0x346)
                .chain(0x1160..0x11C4)
                .chain([0x3099, 0x309A, 0x653])
            {
                assert_eq!(unicode.join(a, b), reference::compose(a, b), "{a:x} {b:x}");
            }
        }
    }
}
