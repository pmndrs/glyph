//! What scripts ask of a program: which way they run, the order their features apply in, and the
//! machine that joins their letters. All of it is written into the fonts that need it.

use super::{tag, Out};
use crate::program::unicode::Unicode;
use crate::program::wire::*;
use crate::vm::unicode::CharExt;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Style {
    Plain,
    /// Plain, but native to right-to-left text.
    Backward,
    /// Plain, and shaped whichever way it is asked for.
    Either,
    Arabic,
    Syriac,
}

/// Scripts covered, by their style. A program has all of them whatever characters its font has:
/// text the font has no glyphs for comes out as missing glyphs, which hosts look for to try
/// another font.
pub const SCRIPTS: &[(Style, &[&[u8; 4]])] = &[
    (
        Style::Plain,
        &[
            b"Latn", b"Grek", b"Cyrl", b"Zyyy", b"Zinh", b"Zzzz", b"Aghb", b"Armn", b"Bamu",
            b"Bass", b"Bopo", b"Brai", b"Cans", b"Cari", b"Cher", b"Copt", b"Dsrt", b"Elba",
            b"Ethi", b"Geor", b"Glag", b"Goth", b"Hani", b"Hira", b"Hluw", b"Kana", b"Lina",
            b"Linb", b"Lisu", b"Lyci", b"Mroo", b"Nshu", b"Ogam", b"Olck", b"Osge", b"Osma",
            b"Pauc", b"Perm", b"Sgnw", b"Shaw", b"Sora", b"Talu", b"Tang", b"Ugar", b"Vaii",
            b"Wara", b"Xpeo", b"Xsux", b"Yiii", b"Zmth",
        ],
    ),
    (
        Style::Backward,
        &[
            b"Thaa", b"Samr", b"Cprt", b"Armi", b"Palm", b"Nbat", b"Hatr", b"Phnx", b"Lydi",
            b"Mero", b"Merc", b"Sarb", b"Narb", b"Avst", b"Prti", b"Phli", b"Orkh", b"Mend",
        ],
    ),
    (Style::Either, &[b"Hung", b"Ital", b"Runr"]),
    (Style::Arabic, &[b"Arab"]),
    (Style::Syriac, &[b"Syrc"]),
];

const DEFAULTS: &[(&[u8; 4], u8)] = &[
    (b"Harf", ALWAYS),
    (b"HARF", ALWAYS),
    (b"Buzz", ALWAYS),
    (b"BUZZ", ALWAYS),
    (b"rvrn", ALWAYS),
    (b"abvm", ALWAYS),
    (b"blwm", ALWAYS),
    (b"ccmp", ALWAYS),
    (b"locl", ALWAYS),
    (b"mark", ALWAYS | MANUAL | APART),
    (b"mkmk", ALWAYS | MANUAL | APART),
    (b"rlig", ALWAYS),
    // By chance only for hosts that ask for it, else on request.
    #[cfg(feature = "rand")]
    (b"rand", ALWAYS | RANDOM),
    // Fonts can kern and track without lookups, so the features take part in every plan.
    (b"trak", ALWAYS | KNOWN),
    (b"kern", HORIZONTAL | KNOWN),
    (b"calt", HORIZONTAL),
    (b"clig", HORIZONTAL),
    (b"curs", HORIZONTAL),
    (b"dist", HORIZONTAL),
    (b"liga", HORIZONTAL),
    (b"rclt", HORIZONTAL),
    (b"vert", VERTICAL),
    (b"frac", FOUND),
    (b"numr", FOUND),
    (b"dnom", FOUND),
    (b"ltra", LEFT_TO_RIGHT),
    (b"ltrm", LEFT_TO_RIGHT),
    (b"rtla", RIGHT_TO_LEFT),
    (b"rtlm", UNMIRRORED),
];

/// Forms a letter takes, by the number the joining table gives them, which is also the order
/// their features apply in once zero, no form, is left out.
const FORMS: [&[u8; 4]; 7] = [
    b"isol", b"fina", b"fin2", b"fin3", b"medi", b"med2", b"init",
];
const ISOL: u8 = 1;
const FINA: u8 = 2;
const FIN2: u8 = 3;
const FIN3: u8 = 4;
const MEDI: u8 = 5;
const MED2: u8 = 6;
const INIT: u8 = 7;

/// By state and kind of letter (alone, joining the next, the previous, both, alaph, dalath and
/// rish): the form the last letter turns out to have, this letter's so far, and the next state.
const JOINS: [[(u8, u8, u8); 6]; 7] = {
    // A letter after one that does not join on.
    const fn fresh(alaph: (u8, u8, u8)) -> [(u8, u8, u8); 6] {
        [
            (0, 0, 0),
            (0, ISOL, 2),
            (0, ISOL, 1),
            (0, ISOL, 2),
            alaph,
            (0, ISOL, 6),
        ]
    }
    // A letter after one that does, whose own form was `last`.
    const fn joined(last: u8) -> [(u8, u8, u8); 6] {
        [
            (0, 0, 0),
            (0, ISOL, 2),
            (last, FINA, 1),
            (last, FINA, 3),
            (last, FINA, 4),
            (last, FINA, 6),
        ]
    }
    // A letter after alaph, which only takes its middle form now.
    const fn alaph(last: u8) -> [(u8, u8, u8); 6] {
        [
            (0, 0, 0),
            (0, ISOL, 2),
            (last, ISOL, 1),
            (last, ISOL, 2),
            (last, FIN2, 5),
            (last, ISOL, 6),
        ]
    }
    [
        fresh((0, ISOL, 1)),
        fresh((0, FIN2, 5)),
        joined(INIT),
        joined(MEDI),
        alaph(MED2),
        alaph(ISOL),
        fresh((0, FIN3, 5)),
    ]
};

/// Marks that stand before others of their class on an Arabic letter.
const EARLY: &[u32] = &[
    0x0654, 0x0655, 0x0658, 0x06DC, 0x06E3, 0x06E7, 0x06E8, 0x08CA, 0x08CB, 0x08CD, 0x08CE, 0x08CF,
    0x08D3, 0x08F3,
];

impl Style {
    pub fn joins(self) -> bool {
        matches!(self, Self::Arabic | Self::Syriac)
    }

    fn feature(self, name: u32) -> u8 {
        let is = |t: &&[u8; 4]| tag(t) == name;
        if self.joins() {
            if let Some(form) = FORMS.iter().find(|t| is(t)) {
                // Arabic fonts were once shaped without these features.
                let is_known = self == Self::Arabic && !matches!(form[3], b'2' | b'3');
                return FOUND | MANUAL | if is_known { KNOWN } else { 0 };
            }
            for t in [b"ccmp", b"locl", b"mset"] {
                if is(&t) {
                    return ALWAYS | MANUAL;
                }
            }
            for t in [b"calt", b"liga", b"clig"] {
                if is(&t) {
                    return ALWAYS | MANUAL;
                }
            }
            if is(&b"rlig") {
                return ALWAYS | MANUAL | KNOWN;
            }
        }
        let default = DEFAULTS.iter().find(|d| is(&d.0));
        default.map_or(ON_REQUEST, |d| d.1)
    }

    pub fn is_random(self, name: u32) -> bool {
        self.feature(name) & RANDOM != 0
    }

    /// Features that take part in plans even when a font does not have them.
    pub fn known(self) -> impl Iterator<Item = u32> {
        let names = DEFAULTS.iter().map(|d| d.0).chain(FORMS);
        let names = names.map(tag);
        names.filter(move |name| self.feature(*name) & KNOWN != 0)
    }

    /// Substitutions of an earlier stage all run before those of a later one.
    pub fn stage(self, name: u32) -> usize {
        if name == tag(b"rvrn") {
            return 0;
        }
        if !self.joins() {
            return 1;
        }
        let stages: [&[&[u8; 4]]; 13] = [
            &[],
            &[
                b"rtla", b"ltra", b"rtlm", b"ltrm", b"frac", b"numr", b"dnom", b"trak", b"Harf",
                b"HARF",
            ],
            &[b"ccmp", b"locl"],
            &FORMS[0..1],
            &FORMS[1..2],
            &FORMS[2..3],
            &FORMS[3..4],
            &FORMS[4..5],
            &FORMS[5..6],
            &FORMS[6..7],
            &[b"rlig"],
            &[b"calt"],
            &[],
        ];
        let stage = stages
            .iter()
            .position(|names| names.iter().any(|t| tag(t) == name));
        match stage {
            Some(11) if self == Self::Syriac => 10,
            stage => stage.unwrap_or(12),
        }
    }

    pub fn write(self, out: &mut Out, names: &[u32]) {
        out.num(match self {
            Self::Plain => FORWARD,
            Self::Either => EITHER,
            _ => BACKWARD,
        });
        out.all(names.iter().map(|name| self.feature(*name) as u32));
        let early = if self.joins() { EARLY } else { &[] };
        out.num(early.len() as u32);
        out.ascending(early.iter().copied());
        if !self.joins() {
            return out.num(0);
        }
        // The feature of each form, one more than its place.
        out.num(FORMS.len() as u32);
        for form in FORMS {
            let slot = names.binary_search(&tag(form));
            out.num(slot.map_or(0, |slot| slot as u32 + 1));
        }
        out.num(JOINS.len() as u32);
        for state in JOINS {
            for (last, this, next) in state {
                out.all([last, this, next].map(u32::from));
            }
        }
    }
}

/// Runs of characters that share a value, in the shape the loader reads: gaps, lengths, values.
fn runs(out: &mut Out, value: impl Fn(u32) -> Option<u32>) {
    let mut runs: Vec<[u32; 3]> = Vec::new();
    for c in 0..=0x10FFFF {
        let Some(value) = value(c) else { continue };
        match runs.last_mut() {
            Some([_, last, v]) if *last + 1 == c && *v == value => *last = c,
            _ => runs.push([c, c, value]),
        }
    }
    out.num(runs.len() as u32);
    let mut end = 0;
    for [first, last, _] in &runs {
        out.num(first - end);
        end = *last;
    }
    out.all(runs.iter().map(|r| r[1] - r[0]));
    out.all(runs.iter().map(|r| r[2]));
}

/// How characters join, where it does not follow from their other properties, and which are
/// letters, by which a line of digits is told from one of words.
pub fn characters(out: &mut Out, styles: &[Style]) {
    let unicode = Unicode::new();
    if styles.iter().any(|s| s.joins()) {
        runs(out, |c| {
            let joining = crate::vm::joining(c);
            (joining != unicode.joining(unicode.props(c))).then_some(joining)
        });
    } else {
        out.num(0);
    }
    if styles.iter().any(|s| *s != Style::Plain) {
        runs(out, |c| c.general_category().is_letter().then_some(0));
    } else {
        out.num(0);
    }
}
