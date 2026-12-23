//! Joined letters for Arabic fonts that have no rules for them.
//!
//! Such fonts list joined letters as characters of their own, those Unicode took over from older
//! encodings, or keep them where Windows-1256 fonts did. What joins them is made into rules like
//! those other fonts bring. The choice of forms and ligatures is that of HarfBuzz 15.2.0.

use super::ir::{alike, Action, Lookup, Rule, Set, Work};
use crate::program::wire::Kind;
use std::collections::BTreeMap;

/// A run of letters, and the characters that are their forms: one letter's after another's, each
/// letter alone, at the end, at the start and in the middle, or as many of these as it has.
#[rustfmt::skip]
const LETTERS: [(u32, u32, u32, u32); 52] = [
    (0x0621, 1, 0xFE80, 1), (0x0622, 4, 0xFE81, 2), (0x0626, 1, 0xFE89, 4), (0x0627, 1, 0xFE8D, 2),
    (0x0628, 1, 0xFE8F, 4), (0x0629, 1, 0xFE93, 2), (0x062A, 5, 0xFE95, 4), (0x062F, 4, 0xFEA9, 2),
    (0x0633, 8, 0xFEB1, 4), (0x0641, 7, 0xFED1, 4), (0x0648, 1, 0xFEED, 2), (0x0649, 1, 0xFEEF, 2),
    (0x064A, 1, 0xFEF1, 4), (0x0671, 1, 0xFB50, 2), (0x0677, 1, 0xFBDD, 1), (0x0679, 1, 0xFB66, 4),
    (0x067A, 1, 0xFB5E, 4), (0x067B, 1, 0xFB52, 4), (0x067E, 1, 0xFB56, 4), (0x067F, 1, 0xFB62, 4),
    (0x0680, 1, 0xFB5A, 4), (0x0683, 1, 0xFB76, 4), (0x0684, 1, 0xFB72, 4), (0x0686, 2, 0xFB7A, 4),
    (0x0688, 1, 0xFB88, 2), (0x068C, 1, 0xFB84, 2), (0x068D, 1, 0xFB82, 2), (0x068E, 1, 0xFB86, 2),
    (0x0691, 1, 0xFB8C, 2), (0x0698, 1, 0xFB8A, 2), (0x06A4, 1, 0xFB6A, 4), (0x06A6, 1, 0xFB6E, 4),
    (0x06A9, 1, 0xFB8E, 4), (0x06AD, 1, 0xFBD3, 4), (0x06AF, 1, 0xFB92, 4), (0x06B1, 1, 0xFB9A, 4),
    (0x06B3, 1, 0xFB96, 4), (0x06BA, 1, 0xFB9E, 2), (0x06BB, 1, 0xFBA0, 4), (0x06BE, 1, 0xFBAA, 4),
    (0x06C0, 1, 0xFBA4, 2), (0x06C1, 1, 0xFBA6, 4), (0x06C5, 1, 0xFBE0, 2), (0x06C6, 1, 0xFBD9, 2),
    (0x06C7, 1, 0xFBD7, 2), (0x06C8, 1, 0xFBDB, 2), (0x06C9, 1, 0xFBE2, 2), (0x06CB, 1, 0xFBDE, 2),
    (0x06CC, 1, 0xFBFC, 4), (0x06D0, 1, 0xFBE4, 4), (0x06D2, 1, 0xFBAE, 2), (0x06D3, 1, 0xFBB0, 2),
];
/// The one letter whose forms are apart: these are at the start and in the middle.
const ALEF_MAKSURA: (u32, [u32; 2]) = (0x0649, [0xFBE8, 0xFBE9]);

#[rustfmt::skip]
const THREES: [([u32; 3], u32); 3] = [
    ([0xFEDF, 0xFEE4, 0xFEA4], 0xFD88), ([0xFEDF, 0xFEE0, 0xFEEA], 0xF201),
    ([0xFEDF, 0xFEE4, 0xFEA0], 0xF211),
];
#[rustfmt::skip]
const PAIRS: [([u32; 2], u32); 58] = [
    ([0xFE91, 0xFEE2], 0xFC08), ([0xFE91, 0xFEE4], 0xFC9F), ([0xFE91, 0xFEA0], 0xFC9C), ([0xFE91, 0xFEA4], 0xFC9D), ([0xFE91, 0xFEA8], 0xFC9E),
    ([0xFE92, 0xFEAE], 0xFC6A), ([0xFE92, 0xFEE6], 0xFC6D), ([0xFE92, 0xFEF2], 0xFC6F), ([0xFE97, 0xFEE2], 0xFC0E), ([0xFE97, 0xFEE4], 0xFCA4),
    ([0xFE97, 0xFEA0], 0xFCA1), ([0xFE97, 0xFEA4], 0xFCA2), ([0xFE97, 0xFEA8], 0xFCA3), ([0xFE98, 0xFEAE], 0xFC70), ([0xFE98, 0xFEE6], 0xFC73),
    ([0xFE98, 0xFEF2], 0xFC75), ([0xFE9B, 0xFEE2], 0xFC12), ([0xFE9F, 0xFEE4], 0xFCA8), ([0xFEA3, 0xFEE4], 0xFCAA), ([0xFEA7, 0xFEE4], 0xFCAC),
    ([0xFEB3, 0xFEE4], 0xFCB0), ([0xFEB7, 0xFEE4], 0xFD30), ([0xFED3, 0xFEF2], 0xFC32), ([0xFEDF, 0xFE9E], 0xFC3F), ([0xFEDF, 0xFEA0], 0xFCC9),
    ([0xFEDF, 0xFEA2], 0xFC40), ([0xFEDF, 0xFEA4], 0xFCCA), ([0xFEDF, 0xFEA6], 0xFC41), ([0xFEDF, 0xFEA8], 0xFCCB), ([0xFEDF, 0xFEE2], 0xFC42),
    ([0xFEDF, 0xFEE4], 0xFCCC), ([0xFEDF, 0xFEF0], 0xFC43), ([0xFEDF, 0xFEF2], 0xFC44), ([0xFEDF, 0xFEEC], 0xFCCD), ([0xFEDF, 0xFE82], 0xFEF5),
    ([0xFEDF, 0xFE84], 0xFEF7), ([0xFEDF, 0xFE88], 0xFEF9), ([0xFEDF, 0xFE8E], 0xFEFB), ([0xFEE0, 0xFEF0], 0xFC86), ([0xFEE0, 0xFE82], 0xFEF6),
    ([0xFEE0, 0xFE84], 0xFEF8), ([0xFEE0, 0xFE88], 0xFEFA), ([0xFEE0, 0xFE8E], 0xFEFC), ([0xFEE3, 0xFEA0], 0xFCCE), ([0xFEE3, 0xFEA4], 0xFCCF),
    ([0xFEE3, 0xFEA8], 0xFCD0), ([0xFEE3, 0xFEE4], 0xFCD1), ([0xFEE7, 0xFEE2], 0xFC4E), ([0xFEE7, 0xFEE4], 0xFCD5), ([0xFEE7, 0xFEA0], 0xFCD2),
    ([0xFEE7, 0xFEA4], 0xFCD3), ([0xFEE8, 0xFEF2], 0xFC8F), ([0xFEF3, 0xFEA0], 0xFCDA), ([0xFEF3, 0xFEA4], 0xFCDB), ([0xFEF3, 0xFEA8], 0xFCDC),
    ([0xFEF3, 0xFEE4], 0xFCDD), ([0xFEF4, 0xFEAE], 0xFC91), ([0xFEF4, 0xFEE6], 0xFC94),
];
#[rustfmt::skip]
const MARKS: [([u32; 2], u32); 5] = [
    ([0x0651, 0x064C], 0xFC5E), ([0x0651, 0x064E], 0xFC60), ([0x0651, 0x064F], 0xFC61),
    ([0x0651, 0x0650], 0xFC62), ([0x0651, 0x064B], 0xF2EE),
];

/// Characters whose glyphs tell a font laid out like Windows-1256.
const OLD: [(u32, u16); 5] = [
    (0x0627, 199),
    (0x0644, 225),
    (0x0649, 236),
    (0x064A, 237),
    (0x0652, 250),
];
/// Glyphs of such a font that change at the start and in the middle alike, and what they become.
#[rustfmt::skip]
const OLD_JOINED: [(u16, u16); 18] = [
    (198, 162), (200, 4), (201, 5), (202, 5), (203, 6), (204, 7), (205, 9), (206, 11), (211, 13),
    (212, 14), (213, 15), (214, 26), (223, 140), (225, 141), (227, 142), (228, 143), (236, 154),
    (237, 154),
];
const OLD_START: [(u16, u16); 5] = [(218, 27), (219, 30), (221, 128), (222, 131), (229, 144)];
const OLD_MIDDLE: [(u16, u16); 5] = [(218, 28), (219, 31), (221, 129), (222, 138), (229, 149)];
#[rustfmt::skip]
const OLD_END: [(u16, u16); 14] = [
    (194, 2), (195, 1), (197, 3), (198, 181), (199, 0), (201, 159), (204, 8), (205, 10), (206, 12),
    (218, 29), (219, 127), (229, 152), (236, 160), (237, 156),
];
/// Ligatures of lam and alef that are themselves joined.
const OLD_LIGATURES: [(u16, u16); 4] = [(165, 170), (178, 179), (180, 185), (252, 255)];
const OLD_PAIRS: [([u16; 2], u16); 4] = [
    ([225, 199], 165),
    ([225, 195], 178),
    ([225, 194], 180),
    ([225, 197], 252),
];
const OLD_MARKS: [([u16; 2], u16); 3] = [([248, 243], 172), ([248, 245], 173), ([248, 246], 175)];

/// Marks do not keep letters apart.
const PAST_MARKS: u32 = 8;

fn lookup(props: u32, work: Work) -> Lookup {
    Lookup {
        props,
        overlaps: false,
        work,
    }
}

fn forms(pairs: impl IntoIterator<Item = (u16, u16)>) -> Option<Lookup> {
    let mut map = BTreeMap::new();
    for (from, to) in pairs {
        map.entry(from).or_insert(to);
    }
    (!map.is_empty()).then(|| lookup(PAST_MARKS, Work::Single(map)))
}

/// Rules for ligatures, each its parts and what they become, those of one first glyph in order.
fn ligatures<const N: usize>(props: u32, all: &[([u16; N], u16)], glyphs: u16) -> Option<Lookup> {
    let mut sets: BTreeMap<u16, Vec<&([u16; N], u16)>> = BTreeMap::new();
    for ligature in all {
        sets.entry(ligature.0[0]).or_default().push(ligature);
    }
    let seconds = alike(all.iter().map(|l| l.0[1]), glyphs);
    let mut rules = Vec::new();
    for (set, (first, all)) in sets.into_iter().enumerate() {
        rules.extend(all.iter().map(|(parts, to)| Rule {
            kind: if all.len() > 1 {
                Kind::LigatureFiltered
            } else {
                Kind::Ligature
            },
            set: set as _,
            start: Set::of([first]),
            input: parts[1..].iter().map(|g| Set::of([*g])).collect(),
            ahead: Vec::new(),
            back: Vec::new(),
            seconds: seconds.clone(),
            action: Action::Ligate(*to),
        }));
    }
    (!rules.is_empty()).then(|| lookup(props, Work::Match(rules)))
}

/// Lookups in the order they are done, each with the feature it goes by. None for a font that has
/// none of the glyphs.
pub fn lookups(glyphs: u16, glyph: impl Fn(u32) -> Option<u16>) -> Vec<(&'static [u8; 4], Lookup)> {
    let of = |form: usize| {
        let glyph = &glyph;
        let all = LETTERS
            .iter()
            .flat_map(move |(letter, count, first, each)| {
                (0..*count).filter_map(move |i| {
                    let letter = letter + i;
                    let to = match form.checked_sub(2) {
                        Some(late) if letter == ALEF_MAKSURA.0 => ALEF_MAKSURA.1[late],
                        _ if form < *each as usize => first + i * each + form as u32,
                        _ => return None,
                    };
                    Some((glyph(letter)?, glyph(to)?))
                })
            });
        forms(all.filter(|(from, to)| from != to))
    };
    fn known<const N: usize>(
        glyph: impl Fn(u32) -> Option<u16>,
        all: &[([u32; N], u32)],
    ) -> Vec<([u16; N], u16)> {
        let each = all.iter().filter_map(|(parts, to)| {
            let mut glyphs = [0; N];
            for (part, to) in parts.iter().zip(&mut glyphs) {
                *to = glyph(*part)?;
            }
            Some((glyphs, glyph(*to)?))
        });
        each.collect()
    }
    let all = [
        (b"init", of(2)),
        (b"medi", of(3)),
        (b"fina", of(1)),
        (b"isol", of(0)),
        (
            b"rlig",
            ligatures(PAST_MARKS, &known(&glyph, &THREES), glyphs),
        ),
        (
            b"rlig",
            ligatures(PAST_MARKS, &known(&glyph, &PAIRS), glyphs),
        ),
        (b"rlig", ligatures(0, &known(&glyph, &MARKS), glyphs)),
    ];
    let all: Vec<_> = all.into_iter().filter_map(|(f, l)| Some((f, l?))).collect();
    if !all.is_empty() || !OLD.iter().all(|(c, g)| glyph(*c) == Some(*g)) {
        return all;
    }
    let either = |some: &[(u16, u16)], ligated: &[(u16, u16)]| forms([some, ligated].concat());
    let all = [
        (b"rlig", ligatures(PAST_MARKS, &OLD_PAIRS, glyphs)),
        (b"init", either(&OLD_JOINED, &OLD_START)),
        (
            b"medi",
            either(&OLD_JOINED, &[&OLD_MIDDLE[..], &OLD_LIGATURES].concat()),
        ),
        (b"fina", either(&OLD_END, &OLD_LIGATURES)),
        (b"rlig", ligatures(0, &OLD_MARKS, glyphs)),
    ];
    all.into_iter().filter_map(|(f, l)| Some((f, l?))).collect()
}
