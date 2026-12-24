//! Which scripts a font is for. A program has what the library says of these alone, and shapes text
//! of others as it does common characters.

use super::scripts;
use super::tag;
use crate::vm::unicode::{decompose, CharExt, GeneralCategory};
use std::collections::{BTreeMap, BTreeSet};

/// The scripts of characters, from Unicode 18 as HarfBuzz 15.2.0 has it: how many names there are
/// and those, then runs as the distance from the last one, the length but one and the name's
/// number. Characters of no script are left out.
static SCRIPTS: &[u8] = include_bytes!("scripts.bin");

/// Letters and digits of one script that others write with too, from `ScriptExtensions`. Marks and
/// signs that several scripts share are common or inherited anyway.
const BORROWED: &[(u32, u32, &[u8])] = &[
    (0x375, 0x375, b"Copt"),
    (0x483, 0x483, b"Perm"),
    (0x484, 0x484, b"Glag"),
    (0x487, 0x487, b"Glag"),
    (0xA66F, 0xA66F, b"Glag"),
    (0x589, 0x589, b"GeorGlag"),
    (0x61C, 0x61C, b"SyrcThaa"),
    (0x660, 0x669, b"ThaaYezi"),
    (0x6D4, 0x6D4, b"Rohg"),
    (0x966, 0x96F, b"KthiMahjDogr"),
    (0x9E6, 0x9EF, b"SyloCakm"),
    (0xA66, 0xA6F, b"Mult"),
    (0xAE6, 0xAEF, b"Khoj"),
    (0xBE6, 0xBF3, b"Gran"),
    (0x11FD0, 0x11FD1, b"Gran"),
    (0x11FD3, 0x11FD3, b"Gran"),
    (0xCE6, 0xCEF, b"TutgNand"),
    (0x1040, 0x1049, b"TaleCakm"),
    (0xA8F1, 0xA8F1, b"BengTutg"),
    (0xA8F3, 0xA8F3, b"Taml"),
    (0xFDF2, 0xFDF2, b"Thaa"),
    (0xFDFD, 0xFDFD, b"Thaa"),
    (0x10AF2, 0x10AF2, b"Ougr"),
    (0x11301, 0x11301, b"Taml"),
    (0x11303, 0x11303, b"Taml"),
    (0x1133C, 0x1133C, b"Taml"),
];

const COMMON: [[u8; 4]; 2] = [*b"Zyyy", *b"Zinh"];

/// Runs of characters with their script, in order.
fn runs() -> Vec<(u32, u32, [u8; 4])> {
    let (count, rest) = SCRIPTS.split_first().unwrap();
    let (names, mut rest) = rest.split_at(*count as usize * 4);
    let mut byte = || {
        let (first, others) = rest.split_first()?;
        rest = others;
        Some(*first)
    };
    let mut all = Vec::new();
    let mut end = 0;
    loop {
        let mut number = || {
            let (mut value, mut shift) = (0, 0);
            loop {
                let byte = byte()?;
                value |= (byte as u32 & 127) << shift;
                shift += 7;
                if byte < 128 {
                    return Some(value);
                }
            }
        };
        let Some(gap) = number() else {
            return all;
        };
        let (first, last) = (end + gap, end + gap + number().unwrap());
        let name = byte().unwrap() as usize * 4;
        all.push((first, last, names[name..][..4].try_into().unwrap()));
        end = last;
    }
}

/// Scripts, and the characters text of them is written with.
pub struct Own {
    /// None for all there are.
    names: Option<BTreeSet<[u8; 4]>>,
    /// Runs of the scripts' own characters, common ones and those they borrow.
    characters: Vec<(u32, u32)>,
    /// Characters the font has and their glyphs, none for all there are.
    mapped: Option<BTreeMap<u32, u32>>,
}

/// Spaces, hyphens and a circle that others stand in for.
const REPLACED: &[(u32, u32)] = &[
    (0x20, 0x20),
    (0xA0, 0xA0),
    (0x2000, 0x200A),
    (0x2010, 0x2011),
    (0x202F, 0x202F),
    (0x205F, 0x205F),
    (0x25CC, 0x25CC),
    (0x3000, 0x3000),
];

/// Whether a character shows that a font is for its script. Digits and punctuation are often there
/// to go with letters of another.
fn is_telling(c: u32) -> bool {
    use GeneralCategory as Of;
    let of = c.general_category();
    of != Of::DECIMAL_NUMBER
        && ![
            Of::CONNECT_PUNCTUATION,
            Of::DASH_PUNCTUATION,
            Of::OPEN_PUNCTUATION,
            Of::CLOSE_PUNCTUATION,
            Of::INITIAL_PUNCTUATION,
            Of::FINAL_PUNCTUATION,
            Of::OTHER_PUNCTUATION,
        ]
        .contains(&of)
}

impl Own {
    pub fn all() -> Self {
        Self {
            names: None,
            characters: vec![(0, 0x10FFFF)],
            mapped: None,
        }
    }

    pub fn is_all(&self) -> bool {
        self.names.is_none()
    }

    pub fn none() -> Self {
        Self {
            names: Some(BTreeSet::new()),
            characters: Vec::new(),
            mapped: None,
        }
    }

    /// The scripts whose characters a font has, and those it lists under a tag.
    pub fn of(mapped: impl Iterator<Item = (u32, u32)>, listed: &BTreeSet<u32>) -> Self {
        let runs = runs();
        let mapped: BTreeMap<u32, u32> = mapped.collect();
        let script_of = |c: &u32| {
            let run = runs[..runs.partition_point(|run| run.0 <= *c)].last()?;
            (*c <= run.1).then_some(run.2)
        };
        let telling = mapped.keys().filter(|c| is_telling(**c));
        let mut names: BTreeSet<_> = telling.filter_map(script_of).collect();
        for script in scripts::all() {
            if script.tags().iter().any(|t| listed.contains(&tag(t))) {
                names.insert(script.name);
            }
        }
        names.extend(scripts::others(listed).iter().map(|s| s.name));
        // Fonts with an encoding of their own for Myanmar write it with the same characters.
        if names.contains(b"Mymr") {
            names.insert(*b"Qaag");
        }
        let mut own = Self::named(names);
        // Text of any script can have those of none, which nobody but the font knows.
        let others = mapped.keys().filter(|c| script_of(c).is_none());
        own.characters.extend(others.map(|c| (*c, *c)));
        own.characters.sort();
        own.mapped = Some(mapped);
        own
    }

    /// Whether the font has a character, or parts of it, or it needs no glyph of its own.
    pub(super) fn shows(&self, c: u32) -> bool {
        let mapped = self.mapped.as_ref();
        let is_replaced = |run: &(u32, u32)| (run.0..=run.1).contains(&c);
        mapped.is_none_or(|mapped| mapped.contains_key(&c))
            || pmndrs_glyph_unicode::unicode().is_ignorable(c)
            || REPLACED.iter().any(is_replaced)
            || decompose(c).is_some_and(|(first, second)| {
                self.shows(first) && (second == 0 || self.shows(second))
            })
    }

    /// Whether the font has a glyph for one character but not the same for another.
    pub(super) fn parts(&self, one: u32, other: u32) -> bool {
        let mapped = self.mapped.as_ref();
        mapped.is_none_or(|m| m.contains_key(&one) && m.get(&one) != m.get(&other))
    }

    /// Text of the scripts with these names alone.
    pub fn named(mut names: BTreeSet<[u8; 4]>) -> Self {
        names.extend(COMMON);
        let borrows = |by: &&(u32, u32, &[u8])| {
            let mut by = by.2.chunks_exact(4);
            by.any(|name| names.contains(name))
        };
        let own = runs().into_iter().filter(|run| names.contains(&run.2));
        let mut characters: Vec<_> = own.map(|run| (run.0, run.1)).collect();
        characters.extend(BORROWED.iter().filter(borrows).map(|run| (run.0, run.1)));
        characters.sort();
        // What is borrowed may lie inside a run of the scripts' own.
        characters.dedup_by(|next, run| {
            let is_inside = next.0 <= run.1;
            if is_inside {
                run.1 = run.1.max(next.1);
            }
            is_inside
        });
        Self {
            names: Some(names),
            characters,
            mapped: None,
        }
    }

    pub fn has(&self, name: &[u8; 4]) -> bool {
        let names = self.names.as_ref();
        names.is_none_or(|names| names.contains(name))
    }

    /// Whether text of its scripts, for this font, has a character.
    pub fn is_for(&self, c: u32) -> bool {
        self.writes(c) && self.shows(c)
    }

    pub fn writes(&self, c: u32) -> bool {
        let at = self.characters.partition_point(|run| run.0 <= c);
        at > 0 && c <= self.characters[at - 1].1
    }

    /// The same, or can come from what it writes when text is composed or taken apart.
    pub fn reaches(&self, c: u32) -> bool {
        self.writes(c)
            || decompose(c).is_some_and(|(first, second)| {
                self.reaches(first) && (second == 0 || self.writes(second))
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scripts_have_their_characters() {
        let deva = Own::of([(0x915, 1)].into_iter(), &BTreeSet::new());
        let is_written = |c| deva.writes(c);
        assert!([0x915, 0x964, 0x200D, 0x25CC, 0x301]
            .into_iter()
            .all(is_written));
        assert!(![0x41, 0x985, 0x5D0].into_iter().any(is_written));
        // Dogra is written with the digits of Devanagari.
        assert!(Own::named([*b"Dogr"].into()).writes(0x966));
        // Tamil borrows signs from the midst of those of Grantha.
        let both = Own::named([*b"Taml", *b"Gran"].into());
        assert!((0x11301..=0x11303).all(|c| both.writes(c)));
        let hebrew = Own::of([(0x5D0, 1), (0x41, 2)].into_iter(), &[tag(b"arab")].into());
        let names: Vec<_> = scripts::all()
            .filter(|s| hebrew.has(&s.name))
            .map(|s| s.name)
            .collect();
        for name in [b"Hebr", b"Latn", b"Arab", b"Zyyy"] {
            assert!(names.contains(name));
        }
        assert!(!names.contains(b"Thai"));
        assert!(Own::all().writes(0xE000));
    }
}
