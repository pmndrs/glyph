//! What the machine needs to know of scripts and of their characters. A font gets the parts its own
//! scripts use, so that it is a whole program.

use super::evaluate::{evaluate, Bits};
use super::grammar;
use super::own::Own;
use super::scripts::{Style, FORMS, TRAITS};
use super::steps;
use super::{Out, Pool};
use crate::program::unicode::DOUBLES;
use crate::program::wire::*;
use crate::vm::ot_shaper_indic_table::get_categories;
use crate::vm::ot_shaper_use_table::hb_use_get_category;
use crate::vm::ot_shaper_vowel_constraints::CONSTRAINTS;
use crate::vm::unicode::{decompose, CharExt, GeneralCategory};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

type Names = &'static [(&'static str, u8)];

/// Categories of the Indic, Khmer and Myanmar specifications.
#[rustfmt::skip]
const CATEGORIES: Names = &[
    ("X", 0), ("C", 1), ("V", 2), ("N", 3), ("H", 4), ("ZWNJ", 5), ("ZWJ", 6), ("M", 7), ("SM", 8),
    ("A", 9), ("PLACEHOLDER", 10), ("DOTTEDCIRCLE", 11), ("RS", 12), ("MPst", 13), ("Repha", 14),
    ("Ra", 15), ("CM", 16), ("Symbol", 17), ("CS", 18), ("LM", 19), ("VAbv", 20), ("VBlw", 21), ("VPre", 22),
    ("VPst", 23), ("Robatic", 25), ("Xgroup", 26), ("Ygroup", 27), ("As", 32), ("MH", 35),
    ("MR", 36), ("MW", 37), ("MY", 38), ("PT", 39), ("VS", 40), ("ML", 41), ("SMPst", 57),
];

/// Those of the Universal Shaping Engine, which steps know with `U_` before them.
#[rustfmt::skip]
const UNIVERSAL_CATEGORIES: Names = &[
    ("O", 0), ("B", 1), ("N", 4), ("GB", 5), ("CGJ", 6), ("SUB", 11), ("H", 12), ("HN", 13),
    ("ZWNJ", 14), ("WJ", 16), ("R", 18), ("S", 19), ("VPre", 22), ("VMPre", 23), ("FAbv", 24),
    ("FBlw", 25), ("FPst", 26), ("MAbv", 27), ("MBlw", 28), ("MPst", 29), ("MPre", 30),
    ("CMAbv", 31), ("CMBlw", 32), ("VAbv", 33), ("VBlw", 34), ("VPst", 35), ("VMAbv", 37),
    ("VMBlw", 38), ("VMPst", 39), ("SMAbv", 41), ("SMBlw", 42), ("CS", 43), ("IS", 44),
    ("FMAbv", 45), ("FMBlw", 46), ("FMPst", 47), ("Sk", 48), ("G", 49), ("J", 50), ("SB", 51),
    ("SE", 52), ("HVM", 53), ("HM", 54), ("HR", 55), ("RK", 56),
    ("SP", 57),
];

/// A place past the end of a syllable, for characters without one.
const NO_POSITION: u32 = 14;

// Grammars. The longest match wins, and of equals the first. `=> n` is a syllable of type `n`.

/// Types: consonant 0, vowel 1, standalone 2, symbol 3, broken 4, other 5, and plain 8 for a letter
/// with no more than a nukta, a matra or halant and a sign, 9 for a letter alone, 10 for one with a
/// sign that stays, and 12 for letters joined by halants with one such sign at most. Without the 8
/// each is a type that is arranged in full.
const INDIC: &str = "
    modified = ((ZWNJ? RS)? (N N?)?)
    joiner = (ZWJ | ZWNJ)
    reph = (Ra H | Repha)
    sign = (SM | SMPst)
    consonant = ((C | Ra) ZWJ? modified)
    matra = (joiner* (M | LM | sign? MPst) N? H?)
    signs = ((joiner? sign sign? ZWNJ?)? A*)
    halant = (joiner? H (ZWJ N?)?)
    tail = ((halant consonant)* CM? (halant | H ZWNJ | matra*) signs)
    => 9 (C | Ra | V)
    => 10 (C | Ra | V) (N | M | H | SM)
    => 12 (C | Ra) (H (C | Ra)) (H (C | Ra))* (M | SM)?
    => 8 (C | Ra | V) N? (M | LM | H)? SM?
    => 0 (Repha | CS)? consonant tail
    => 1 reph? V modified (ZWJ | tail)
    => 2 ((Repha | CS)? PLACEHOLDER | reph? DOTTEDCIRCLE) modified tail
    => 3 Symbol N? signs
    => 5 SMPst
    => 4 reph? modified tail
    => 5 any
";

/// Types: consonant 0, broken 1, other 2.
const KHMER: &str = "
    letter = (C | Ra | V)
    joiner = (ZWJ | ZWNJ)
    consonant = (letter (joiner? Robatic)?)
    signs = (joiner* Xgroup)*
    vowels = (VPre? signs VBlw? signs (joiner? VAbv)? signs VPst?)
    tail = (Robatic? (H consonant)* (H | signs vowels signs (H letter)? Ygroup*))
    => 0 (consonant | PLACEHOLDER | DOTTEDCIRCLE) tail
    => 1 tail
    => 2 any
";

/// Types: consonant 0, punctuation 1, broken 2, other 3. `V` is an independent vowel, `N` the
/// dot below.
const MYANMAR: &str = "
    joiner = (ZWJ | ZWNJ)
    kinzi = (Ra As H)
    letter = (C | Ra | V)
    toned = (A* (N As?)?)
    medials = (MY? As? MR? ((MW MH? ML? | MH ML? | ML) As?)?)
    vowels = ((VPre VS?)* VAbv* VBlw* toned)
    after = (VPst MH? ML? As* VAbv* toned)
    tones = (SM | SMPst | PT A* N? As?)
    tail = ((H letter VS?)* (H | As* medials vowels after* tones* joiner?))
    => 0 (kinzi | CS)? (letter | PLACEHOLDER | DOTTEDCIRCLE) VS? tail
    => 1 joiner | SMPst
    => 2 kinzi? VS? tail
    => 3 any
";

/// Types: virama 1, sakot 2, standard 3, number joiner 4, numeral 5, symbol 6, hieroglyph 7,
/// broken 8, other 9.
const UNIVERSAL: &str = "
    virama = (H | HVM | IS | Sk)
    modifiers = (CMAbv* CMBlw* ((virama B | SUB) CMAbv* CMBlw*)*)
    medials = (MPre? MAbv? MBlw? MPst?)
    vowels = (VPre* VAbv* VBlw* VPst* | H)
    vowel_signs = (HVM? VMPre* VMAbv* VMBlw* VMPst*)
    finals = (FAbv* FBlw* FPst* (FMAbv* FMBlw* | FMPst?))
    start = ((R | CS)? (B | GB))
    middle = (modifiers medials vowels vowel_signs (Sk B)*)
    standard = (middle finals)
    killed = (modifiers (IS | RK))
    symbols = (SMAbv+ SMBlw* | SMBlw+)
    joined = ((HN N)* HN)
    numbers = (HN N)+
    tail = (standard | middle Sk | symbols | killed)
    sign = (G HR? HM? SE*)
    => 1 start killed ZWNJ?
    => 2 start middle Sk ZWNJ?
    => 3 start standard ZWNJ?
    => 4 N joined ZWNJ?
    => 5 N numbers? ZWNJ?
    => 6 (O | GB | SB) tail? ZWNJ?
    => 7 SB* sign (J SB* sign?)* ZWNJ?
    => 9 FMPst
    => 8 R? (tail | joined | numbers) ZWNJ?
    => 9 any
";

/// Marks that Arabic puts next to their letter, before others of their class.
const EARLY: [u32; 14] = [
    0x654, 0x655, 0x658, 0x6DC, 0x6E3, 0x6E7, 0x6E8, 0x8CA, 0x8CB, 0x8CD, 0x8CE, 0x8CF, 0x8D3,
    0x8F3,
];

/// What a dagesh makes of the letters from alef on, above U+FB00.
const DAGESH: [u32; 27] = [
    0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0, 0x38, 0x39, 0x3A, 0x3B, 0x3C, 0, 0x3E, 0, 0x40,
    0x41, 0, 0x43, 0x44, 0, 0x46, 0x47, 0x48, 0x49, 0x4A,
];

/// Other letters and points with a character of their own.
#[rustfmt::skip]
const HEBREW: [[u32; 3]; 14] = [
    [0x5D9, 0x5B4, 0xFB1D], [0x5F2, 0x5B7, 0xFB1F], [0x5D0, 0x5B7, 0xFB2E],
    [0x5D0, 0x5B8, 0xFB2F], [0x5D5, 0x5B9, 0xFB4B], [0xFB2A, 0x5BC, 0xFB2C],
    [0xFB2B, 0x5BC, 0xFB2D], [0x5D1, 0x5BF, 0xFB4C], [0x5DB, 0x5BF, 0xFB4D],
    [0x5E4, 0x5BF, 0xFB4E], [0x5E9, 0x5C1, 0xFB2A], [0xFB49, 0x5C1, 0xFB2C],
    [0x5E9, 0x5C2, 0xFB2B], [0xFB49, 0x5C2, 0xFB2D],
];

/// A Thai character, how it is moved (down 1, left 2, both 3, clipped 4), and where fonts of
/// Windows and of the Mac keep it so.
#[rustfmt::skip]
const THAI: [[u32; 4]; 27] = [
    [0xE48, 1, 0xF70A, 0xF88B], [0xE49, 1, 0xF70B, 0xF88E], [0xE4A, 1, 0xF70C, 0xF891],
    [0xE4B, 1, 0xF70D, 0xF894], [0xE4C, 1, 0xF70E, 0xF897], [0xE38, 1, 0xF718, 0xF89B],
    [0xE39, 1, 0xF719, 0xF89C], [0xE3A, 1, 0xF71A, 0xF89D],
    [0xE48, 3, 0xF705, 0xF88C], [0xE49, 3, 0xF706, 0xF88F], [0xE4A, 3, 0xF707, 0xF892],
    [0xE4B, 3, 0xF708, 0xF895], [0xE4C, 3, 0xF709, 0xF898],
    [0xE48, 2, 0xF713, 0xF88A], [0xE49, 2, 0xF714, 0xF88D], [0xE4A, 2, 0xF715, 0xF890],
    [0xE4B, 2, 0xF716, 0xF893], [0xE4C, 2, 0xF717, 0xF896], [0xE31, 2, 0xF710, 0xF884],
    [0xE34, 2, 0xF701, 0xF885], [0xE35, 2, 0xF702, 0xF886], [0xE36, 2, 0xF703, 0xF887],
    [0xE37, 2, 0xF704, 0xF888], [0xE47, 2, 0xF712, 0xF889], [0xE4D, 2, 0xF711, 0xF899],
    [0xE0D, 4, 0xF70F, 0xF89A], [0xE10, 4, 0xF700, 0xF89E],
];

// What steps call tables, automata and categories, in the order they are written.
const CLASSES: [&str; 4] = [
    "SYLLABIC_LETTERS",
    "UNIVERSAL_LETTERS",
    "IN_WORDS",
    "STRETCHED_OVER",
];
const AUTOMATA: [&str; 5] = [
    "LETTER_FORMS",
    "INDIC_SYLLABLES",
    "KHMER_SYLLABLES",
    "MYANMAR_SYLLABLES",
    "UNIVERSAL_SYLLABLES",
];
const TABLES: [&str; 8] = [
    "LOOKALIKES",
    "EARLY_MARKS",
    "THAI_MOVED",
    "HEBREW_PAIRS",
    "INDIC_SPLITS",
    "INDIC_PAIRS",
    "KHMER_SPLITS",
    "ALL_SPLITS",
];

/// Stands for how characters join, which the machine knows itself.
const JOINING_TYPES: u32 = 255;

fn sources() -> &'static steps::Library {
    static SOURCES: OnceLock<steps::Library> = OnceLock::new();
    SOURCES.get_or_init(|| {
        let mut numbers: Vec<(String, i64)> = vec![("JOINING_TYPES".into(), JOINING_TYPES as i64)];
        for names in [&CLASSES[..], &AUTOMATA, &TABLES] {
            numbers.extend(
                names
                    .iter()
                    .enumerate()
                    .map(|(i, name)| (name.to_string(), i as i64)),
            );
        }
        numbers.extend(TRAITS.map(|(name, value)| (name.to_string(), value as i64)));
        numbers.extend(
            CATEGORIES
                .iter()
                .map(|(name, value)| (name.to_string(), *value as i64)),
        );
        let universal = UNIVERSAL_CATEGORIES.iter();
        numbers.extend(universal.map(|(name, value)| (format!("U_{name}"), *value as i64)));
        steps::Library::new(numbers)
    })
}

/// The universal shaper's category of a character. Spaces stand alone, and a few letters and signs
/// are newer than the table.
fn universal_category(c: u32) -> u32 {
    match c {
        0x20 | 0x1680 | 0x2000..=0x200A | 0x202F | 0x205F | 0x3000 => 57,
        0xB53 | 0xB54 => 33,
        0x11B0A | 0x11DF1 => 1,
        0x11DF0 => 37,
        _ => hb_use_get_category(c as usize) as u32,
    }
}

/// Category and position of a character in the Indic, Khmer and Myanmar scripts, in two bytes.
fn syllabic_category(c: u32) -> u32 {
    match c {
        0xB53 | 0xB54 => 0x507,
        0x1CF5 | 0x1CF6 => 0x412,
        0x11B0A | 0x11DF1 => 0x401,
        0x11DF0 => 0xD08,
        _ => {
            // A left matra has a category of its own, since it is what moves.
            let (category, position) = match get_categories(c) {
                (7, 2) => (19, 2),
                other => other,
            };
            category as u32 | (position as u32) << 8
        }
    }
}

/// Characters by runs with what they are, and what all others are.
struct Runs {
    other: u32,
    runs: Vec<[u32; 3]>,
}

impl Runs {
    /// Of the characters a font's scripts are written with, whether the font has them or not: one
    /// it lacks still decides where a syllable ends and what moves in it. Those of other scripts
    /// that it does not have go with the ones around them, unless they are never seen.
    fn new(own: &Own, other: u32, of: impl Fn(u32) -> u32) -> Self {
        let mut runs: Vec<[u32; 3]> = Vec::new();
        let mut is_open = false;
        for c in 0..0x110000 {
            let value = if own.writes(c) || pmndrs_glyph_unicode::unicode().is_ignorable(c) {
                of(c)
            } else if own.shows(c) {
                other
            } else {
                continue;
            };
            let last = runs.last_mut().filter(|run| is_open && run[2] == value);
            is_open = value != other;
            match last {
                Some(run) => run[1] = c,
                None if is_open => runs.push([c, c, value]),
                None => {}
            }
        }
        Self { other, runs }
    }

    fn has(&self, category: u8) -> bool {
        let is = |value: u32| value & 255 == category as u32;
        is(self.other) || self.runs.iter().any(|run| is(run[2]))
    }

    fn write(&self, out: &mut Out) {
        let runs = &self.runs;
        out.num(self.other);
        out.num(runs.len() as u32);
        let mut end = 0;
        for [first, last, _] in runs {
            out.num(first - end);
            end = *last;
        }
        out.all(runs.iter().map(|r| r[1] - r[0]));
        out.all(runs.iter().map(|r| r[2]));
    }
}

/// Characters that count as part of a word when they come before a syllable.
fn is_in_word(c: u32) -> bool {
    use GeneralCategory as Of;
    let Some(c) = char::from_u32(c) else {
        return true;
    };
    let of = (c as u32).general_category();
    of.is_letter() || of.is_mark() || matches!(of, Of::FORMAT | Of::UNASSIGNED | Of::PRIVATE_USE)
}

/// Characters that a letter over a whole word stretches over.
fn is_stretched_over(c: u32) -> bool {
    use GeneralCategory as Of;
    let of = c.general_category();
    let is_number = matches!(
        of,
        Of::DECIMAL_NUMBER | Of::LETTER_NUMBER | Of::OTHER_NUMBER
    );
    let is_symbol = matches!(
        of,
        Of::CURRENCY_SYMBOL | Of::MODIFIER_SYMBOL | Of::MATH_SYMBOL | Of::OTHER_SYMBOL
    );
    let is_letter = matches!(of, Of::MODIFIER_LETTER | Of::OTHER_LETTER);
    let is_other = matches!(of, Of::UNASSIGNED | Of::PRIVATE_USE);
    is_number || is_symbol || is_letter || is_other || of.is_mark()
}

/// Edges as next state, flags and operand, by state and then class.
struct Automaton {
    classes: Vec<u32>,
    width: usize,
    cells: Vec<[u32; 3]>,
}

impl Automaton {
    fn write(&self, out: &mut Out) {
        out.num(self.classes.len() as u32);
        out.all(self.classes.iter().copied());
        out.num(self.width as u32);
        let mut edges = Pool::new();
        out.num(self.cells.len() as u32);
        for edge in &self.cells {
            out.num(edges.add(*edge) as u32);
        }
        out.num(edges.items.len() as u32);
        for word in 0..3 {
            out.all(edges.items.iter().map(|edge| edge[word]));
        }
    }
}

/// A grammar as an automaton. A record of a category that is looked past has no class. `loose` are
/// the types of what is no proper syllable.
///
/// Text can be cut between two syllables only where the first would not take in the start of the
/// second. Most would take in a sign, and no sign starts a proper syllable. So what starts with one
/// `REACHES` back, and a syllable `WAITS` for more only where it would take in something else.
fn syllables(
    names: Names,
    rules: &str,
    past: Option<u8>,
    loose: &[u8],
    present: &dyn Fn(u8) -> bool,
) -> Automaton {
    let table = grammar::compile(names, rules, present);
    let row = |state: usize| &table.next[state * table.columns..][..table.columns];
    let starts = |class: usize| {
        let alone = table.accept[row(START as usize)[class] as usize];
        !loose.contains(&alone)
    };
    let goes_on = |state: usize, class: usize| state > START as usize && row(state)[class] != 0;
    let states = table.next.len() / table.columns;
    let edge = |(at, next): (usize, &u8)| {
        let (state, class, to) = (at / table.columns, at % table.columns, *next as usize);
        let waits = (0..table.columns).any(|c| starts(c) && goes_on(to, c));
        let reaches = state == START as usize
            && !starts(class)
            && (0..states).any(|state| goes_on(state, class));
        let mut flags = if waits { WAITS } else { 0 };
        flags |= if reaches { REACHES } else { 0 };
        match table.accept[to] {
            255 => [to as u32, 0, 0],
            kind => [to as u32, ACCEPTS | flags, kind as u32],
        }
    };
    let mut classes: Vec<u32> = table.classes.iter().map(|c| *c as u32).collect();
    if let Some(past) = past {
        classes[past as usize] = PAST;
    }
    Automaton {
        classes,
        width: table.columns,
        cells: table.next.iter().enumerate().map(edge).collect(),
    }
}

/// How letters join. By state and kind of letter (alone, joining the next, the previous, both,
/// alaph, dalath and rish): the form the last letter turns out to have, this letter's so far, and
/// the next state.
fn joining() -> Automaton {
    let form = |name: &[u8; 4]| FORMS.iter().position(|f| *f == name).unwrap() as u32 + 1;
    let [isol, fina, fin2, fin3] = [b"isol", b"fina", b"fin2", b"fin3"].map(form);
    let [medi, med2, init] = [b"medi", b"med2", b"init"].map(form);
    let alone = (0, 0, 0);
    // A letter after one that does not join on.
    let fresh = |alaph| {
        [
            alone,
            (0, isol, 2),
            (0, isol, 1),
            (0, isol, 2),
            alaph,
            (0, isol, 6),
        ]
    };
    // A letter after one that does, whose own form was `last`.
    let joined = |last| {
        let joins = [1, 3, 4, 6].map(|next| (last, fina, next));
        [alone, (0, isol, 2), joins[0], joins[1], joins[2], joins[3]]
    };
    // A letter after alaph, which only takes its middle form now.
    let alaph = |last| {
        let [a, b, c] = [1, 2, 6].map(|next| (last, isol, next));
        [alone, (0, isol, 2), a, b, (last, fin2, 5), c]
    };
    let states = [
        fresh((0, isol, 1)),
        fresh((0, fin2, 5)),
        joined(init),
        joined(medi),
        alaph(med2),
        alaph(isol),
        fresh((0, fin3, 5)),
    ];
    let mut cells = vec![[0; 3]; 6];
    for state in states {
        let waits = state.iter().any(|(last, ..)| *last != 0);
        for (kind, (last, this, next)) in state.into_iter().enumerate() {
            let mut flags = 0;
            for (flag, is_set) in [(LINKS, last != 0), (WAITS, waits), (REACHES, kind >= 2)] {
                flags |= if is_set { flag } else { 0 };
            }
            cells.push([next + 1, flags, this | last << 8]);
        }
    }
    Automaton {
        // The seventh kind is looked past.
        classes: (0..6).collect(),
        width: 6,
        cells,
    }
}

fn table(name: &str) -> Vec<(u32, u32)> {
    let mut all: Vec<(u32, u32)> = match name {
        "LOOKALIKES" => {
            let of = |(script, high, pairs): &(crate::Script, u16, &[(u16, u16)])| {
                assert!(*high < 2 && pairs.iter().all(|p| p.0 < 0x8000));
                let (high, script) = (
                    (*high as u32) << 31,
                    u32::from_be_bytes(script.tag().to_be_bytes()),
                );
                let pair = move |p: &(u16, u16)| (high | (p.0 as u32) << 16 | p.1 as u32, script);
                pairs.iter().map(pair).collect::<Vec<_>>()
            };
            let deva = u32::from_be_bytes(*b"Deva");
            // Only before a third: the step looks at that.
            let ra = [(0x930 << 16 | 0x94D, deva)];
            CONSTRAINTS.iter().flat_map(of).chain(ra).collect()
        }
        "EARLY_MARKS" => EARLY.map(|c| (c, 0)).into(),
        "THAI_MOVED" => {
            let of =
                |[c, by, win, mac]: [u32; 4]| (by << 16 | c, win - 0xF700 | (mac - 0xF800) << 8);
            THAI.map(of).into()
        }
        "HEBREW_PAIRS" => {
            let dotted = (0x5D0..).zip(DAGESH).filter(|(_, form)| *form != 0);
            let dotted = dotted.map(|(letter, form)| (letter << 16 | 0x5BC, 0xFB00 | form));
            dotted
                .chain(HEBREW.map(|[a, b, c]| (a << 16 | b, c)))
                .collect()
        }
        // Unicode splits these, and fonts want them whole.
        "INDIC_SPLITS" => [0x931, 0x9DC, 0x9DD, 0xB94].map(|c| (c, 0)).into(),
        // Unicode does not compose this one.
        "INDIC_PAIRS" => vec![(0x9AF << 16 | 0x9BC, 0x9DF)],
        "KHMER_SPLITS" => [0x17BE, 0x17BF, 0x17C0, 0x17C4, 0x17C5]
            .map(|c| (c, 0x17C1))
            .into(),
        "ALL_SPLITS" => Vec::new(),
        _ => unreachable!(),
    };
    if name.ends_with("SPLITS") {
        let single = |c| decompose(c).filter(|halves| halves.1 == 0);
        all.extend((DOUBLES..0x30000).filter_map(|c| Some((c, single(c)?.0))));
    }
    all.sort();
    assert!(all.windows(2).all(|w| w[0].0 < w[1].0), "{name}");
    all
}

/// What is known of the registers a step starts with.
pub type Told = [Bits; FIRST_FREE as usize];
pub const NOTHING: Told = [Bits::NONE; FIRST_FREE as usize];

pub fn join(a: Told, b: Told) -> Told {
    std::array::from_fn(|i| a[i].join(b[i]))
}

/// The parts some styles use, numbered for one font.
pub(super) struct Linked {
    steps: Vec<(&'static str, Vec<u32>)>,
    /// Numbers of categories, automata and tables in the library, by the letter `SHAPES` has for
    /// them.
    used: [(u8, Vec<u32>); 3],
}

impl Linked {
    /// `told` is what the steps of each style are told, and `has` whether the font has a feature.
    pub fn new(styles: &[Style], told: &[Told], has: &dyn Fn(usize, u32) -> bool) -> Self {
        let mut names: BTreeMap<&'static str, (Told, Vec<usize>)> = BTreeMap::new();
        let mut used = [
            (b'c', BTreeSet::new()),
            (b'a', BTreeSet::new()),
            (b'l', BTreeSet::new()),
        ];
        for (at, (style, told)) in styles.iter().zip(told).enumerate() {
            let steps = style.steps().into_iter().flatten();
            for name in steps.chain(style.stages(false, 0).steps.iter().map(|s| s.1)) {
                let (all, users) = names.entry(name).or_insert((*told, Vec::new()));
                *all = join(*all, *told);
                users.push(at);
            }
            let tables = style.tables().into_iter().flatten();
            used[2].1.extend(tables.map(table_number));
        }
        let mut steps: Vec<_> = names
            .iter()
            .map(|(name, (told, users))| {
                let has = |feature| users.iter().any(|style| has(*style, feature));
                (*name, evaluate(&sources().compile(name), told, &has))
            })
            .collect();
        for (_, code) in &mut steps {
            for (kind, used) in &mut used {
                references(code, *kind, |number| {
                    used.insert(*number);
                });
            }
        }
        let used = used.map(|(kind, used)| (kind, used.into_iter().collect::<Vec<_>>()));
        for (_, code) in &mut steps {
            for (kind, used) in &used {
                references(code, *kind, |number| {
                    *number = used.binary_search(number).unwrap() as u32;
                });
            }
        }
        Self { steps, used }
    }

    /// The number of a step, one more than its place.
    pub fn step(&self, name: &str) -> u32 {
        self.steps.iter().position(|s| s.0 == name).unwrap() as u32 + 1
    }

    pub fn write(&self, out: &mut Out, styles: &[Style], own: &Own, named: &[u32]) {
        let [classes, automata, tables] = &self.used;
        let all = Own::all();
        let of = |name: &str| match name {
            "SYLLABIC_LETTERS" => {
                let known = if named.binary_search(&super::tag(b"init")).is_ok() {
                    &all
                } else {
                    own
                };
                Runs::new(known, NO_POSITION << 8, |c| {
                    let is = if own.writes(c) {
                        syllabic_category(c)
                    } else {
                        NO_POSITION << 8
                    };
                    is | (is_in_word(c) as u32) << 23
                })
            }
            "UNIVERSAL_LETTERS" => Runs::new(own, 0, universal_category),
            // Without a feature for what starts a word this only says where lines can be cut.
            "IN_WORDS" if named.binary_search(&super::tag(b"init")).is_err() => {
                Runs::new(own, 0, |c| is_in_word(c) as u32)
            }
            // Any character at all can be beside these letters.
            "IN_WORDS" => Runs::new(&Own::all(), 0, |c| is_in_word(c) as u32),
            _ => Runs::new(&Own::all(), 1, |c| is_stretched_over(c) as u32),
        };
        let is_used = |i: usize| classes.1.contains(&(i as u32));
        let kinds: [_; CLASSES.len()] = std::array::from_fn(|i| is_used(i).then(|| of(CLASSES[i])));
        let has = |of: usize| {
            let runs = kinds[of].as_ref();
            move |category: u8| runs.is_none_or(|runs| runs.has(category))
        };
        let (syllabic, universal) = (has(0), has(1));
        // A step makes grapheme joiners of non-joiners.
        let universal = |category| universal(category) || category == 6;
        let keys = tables.1.iter().map(|number| {
            let name = TABLES[*number as usize];
            let mut table = table(name);
            let shows = |c: u32| own.writes(c) || own.shows(c);
            table.retain(|(key, value)| match name {
                "LOOKALIKES" => {
                    own.has(&value.to_be_bytes())
                        && shows(key >> 16 & 0x7FFF | key >> 31 << 16)
                        && shows(key & 0xFFFF | key >> 31 << 16)
                }
                "HEBREW_PAIRS" => shows(key >> 16) && shows(key & 0xFFFF),
                "INDIC_PAIRS" => shows(*value),
                _ if *key >= DOUBLES && *value > 1 => own.parts(*value, *key),
                "THAI_MOVED" => shows(key & 0xFFFF),
                _ => shows(*key),
            });
            vec![
                table.iter().map(|e| e.0).into(),
                table.iter().map(|e| e.1).into(),
            ]
        });
        out.section(
            crate::program::wire::TABLES,
            vec![super::Column::Tables(keys.collect())],
        );
        out.num(classes.1.len() as u32);
        for number in &classes.1 {
            kinds[*number as usize].as_ref().unwrap().write(out);
        }
        out.num(automata.1.len() as u32);
        for number in &automata.1 {
            let automaton = match AUTOMATA[*number as usize] {
                "LETTER_FORMS" => joining(),
                "INDIC_SYLLABLES" => syllables(CATEGORIES, INDIC, None, &[4, 5], &syllabic),
                "KHMER_SYLLABLES" => syllables(CATEGORIES, KHMER, None, &[1, 2], &syllabic),
                "MYANMAR_SYLLABLES" => syllables(CATEGORIES, MYANMAR, None, &[1, 2, 3], &syllabic),
                // The grapheme joiner is looked past.
                _ => syllables(
                    UNIVERSAL_CATEGORIES,
                    UNIVERSAL,
                    Some(6),
                    &[8, 9],
                    &universal,
                ),
            };
            automaton.write(out);
        }
        out.num(self.steps.len() as u32);
        for (_, code) in &self.steps {
            super::evaluate::pack(code, out);
        }
        // One more than their place.
        let place = |name: Option<&str>| {
            let at = name.map(|name| tables.1.binary_search(&table_number(name)).unwrap());
            at.map_or(0, |at| at as u32 + 1)
        };
        let rows = styles.iter().map(|style| {
            let steps = style.steps();
            let steps = steps.map(|name| name.map_or(0, |name| self.step(name)));
            let asks = [style.asks()].into_iter().chain(steps);
            asks.chain(style.tables().map(place)).collect::<Vec<_>>()
        });
        let mut columns = super::turned(&rows.collect::<Vec<_>>(), 7);
        let says = styles.iter().map(|style| {
            let mut says = style.features();
            says.retain(|says| named.binary_search(&says.0).is_ok());
            vec![
                says.iter().map(|s| s.0).into(),
                says.iter().map(|s| s.1).into(),
            ]
        });
        columns.push(super::Column::Tables(says.collect()));
        out.section(STYLES, columns);
    }
}

fn table_number(name: &str) -> u32 {
    TABLES.iter().position(|t| *t == name).unwrap() as u32
}

/// Goes through the words of a step that name something of the library.
fn references(code: &mut [u32], kind: u8, mut visit: impl FnMut(&mut u32)) {
    let mut at = 0;
    while at < code.len() {
        let shape = SHAPES[code[at] as usize];
        at += 1;
        for operand in shape {
            let word = &mut code[at];
            at += 1;
            if *operand == b's' {
                at += *word as usize;
            } else if *operand == kind && *word != JOINING_TYPES {
                visit(word);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compiler::program::scripts;

    /// What is never seen is what it is in all of Unicode, whatever scripts a font has.
    #[test]
    fn signs_that_are_never_seen_keep_their_category() {
        let deva = Own::of([(0x915, 1)].into_iter(), &Default::default());
        for (of, other) in [
            (syllabic_category as fn(u32) -> u32, NO_POSITION << 8),
            (universal_category, 0),
        ] {
            let runs = Runs::new(&deva, other, of).runs;
            for c in (0..0x110000).filter(|c| pmndrs_glyph_unicode::unicode().is_ignorable(*c)) {
                let run = runs.iter().find(|r| (r[0]..=r[1]).contains(&c));
                assert_eq!(run.map_or(other, |r| r[2]), of(c), "{c:x}");
            }
        }
    }

    /// A character the font lacks still counts in the syllables of its scripts.
    #[test]
    fn lacking_characters_keep_their_category() {
        let deva = Own::of([(0x915, 1)].into_iter(), &Default::default());
        let runs = Runs::new(&deva, 0, syllabic_category).runs;
        let of = |c: u32| {
            runs.iter()
                .find(|r| (r[0]..=r[1]).contains(&c))
                .map(|r| r[2])
        };
        assert_eq!(of(0x94D), Some(syllabic_category(0x94D)));
        assert_ne!(of(0x9CD), Some(syllabic_category(0x9CD)));
    }

    /// Joined letters are passed over only where a font has nothing the step asks for.
    #[test]
    fn joined_letters_are_arranged_for_every_feature_asked_for() {
        const VISITED: u32 = 0b1_0101_0001_0111;
        let code = sources().compile("indic_arrange");
        let mut asked = BTreeSet::new();
        let mut at = 0;
        while at < code.len() {
            let shape = SHAPES[code[at] as usize];
            for (kind, word) in shape.iter().zip(at + 1..) {
                match kind {
                    b'n' => asked.extend([code[word]]),
                    b's' => asked.extend(&code[word + 1..][..code[word] as usize]),
                    _ => {}
                }
            }
            let several = shape == b"s";
            at += 1 + shape.len() + if several { code[at + 1] as usize } else { 0 };
        }
        assert!(asked.len() > 5);
        let mut told = NOTHING;
        told[2] = Bits::all(2);
        let visits = |feature: Option<u32>| {
            let left = evaluate(&code, &told, &|asked| Some(asked) == feature);
            left.contains(&VISITED)
                || left.contains(&super::super::steps::immediate(VISITED as i64))
        };
        assert!(!visits(None));
        for feature in asked {
            assert!(visits(Some(feature)), "feature {feature}");
        }
    }

    /// Steps no font at hand uses are compiled here all the same.
    #[test]
    fn all_styles_link() {
        for script in scripts::all() {
            for vertical in [false, true] {
                let style = script.style(None, vertical);
                Linked::new(&[style], &[NOTHING], &|_, _| true).write(
                    &mut Out::default(),
                    &[style],
                    &Own::all(),
                    &[],
                );
            }
        }
    }
}
