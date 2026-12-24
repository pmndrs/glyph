//! Proof that the dense kernel plus scalar windows equals the scalar analysis on every lane.

use alloc::{string::String, vec::Vec};

use super::{UnicodeAnalysis, kernel};
use pmndrs_glyph_unicode::line_break::{ALPHANUMERIC, LETTER, PICTOGRAPH};
use pmndrs_glyph_unicode::unicode;

struct Pair {
    dense: UnicodeAnalysis,
    scalar: UnicodeAnalysis,
    text: Vec<u16>,
    checked: usize,
}

impl Pair {
    fn new() -> Self {
        Self {
            dense: UnicodeAnalysis::default(),
            scalar: UnicodeAnalysis::default(),
            text: Vec::new(),
            checked: 0,
        }
    }

    fn check_scalars(&mut self, scalars: &[u32]) {
        self.text.clear();
        for scalar in scalars {
            let character = char::from_u32(*scalar).expect("scalar value");
            let mut units = [0u16; 2];
            self.text
                .extend_from_slice(character.encode_utf16(&mut units));
        }
        self.check();
    }

    fn check_str(&mut self, text: &str) {
        self.text.clear();
        self.text.extend(text.encode_utf16());
        self.check();
    }

    fn check(&mut self) {
        let dense = self.dense.analyze(&self.text);
        let scalar = self.scalar.analyze_scalar(&self.text);
        let shown = || {
            String::from_utf16_lossy(&self.text)
                .escape_unicode()
                .collect::<String>()
        };
        assert_eq!(dense, scalar, "result for {}", shown());
        if scalar.is_err() {
            return;
        }
        assert_eq!(
            self.dense.line_breaks(),
            self.scalar.line_breaks(),
            "line breaks for {}",
            shown()
        );
        assert_eq!(
            self.dense.grapheme_boundaries(),
            self.scalar.grapheme_boundaries(),
            "graphemes for {}",
            shown()
        );
        assert_eq!(
            self.dense.script_items(),
            self.scalar.script_items(),
            "scripts for {}",
            shown()
        );
        self.checked += 1;
    }
}

/// Every string over `alphabet` of exactly `length` scalars, after `prefix`.
fn exhaustive(pair: &mut Pair, prefix: &[u32], alphabet: &[u32], length: usize) {
    let mut indices = alloc::vec![0usize; length];
    let mut scalars: Vec<u32> = prefix.to_vec();
    scalars.resize(prefix.len() + length, 0);
    loop {
        for (slot, index) in scalars[prefix.len()..].iter_mut().zip(&indices) {
            *slot = alphabet[*index];
        }
        pair.check_scalars(&scalars);
        let mut position = length;
        loop {
            if position == 0 {
                return;
            }
            position -= 1;
            indices[position] += 1;
            if indices[position] < alphabet.len() {
                break;
            }
            indices[position] = 0;
        }
    }
}

/// The first character of each kind that line breaking, segmentation or the kernel tells apart.
fn representatives() -> Vec<u32> {
    let mut seen = alloc::collections::BTreeSet::new();
    let mut is_new = |scalar: &u32| {
        let row = unicode().row(*scalar);
        let line = row.line & !(ALPHANUMERIC | LETTER | PICTOGRAPH);
        let class = u16::try_from(*scalar).map_or(0, kernel::unit_class);
        seen.insert((class, line, row.category, *scalar < 0x1_0000))
    };
    let scalars = (0..0xd800).chain(0xe000..0x11_0000);
    scalars.filter(|scalar| is_new(scalar)).collect()
}

/// One representative per kernel class byte, plus one per residue line-break behaviour.
fn reduced_alphabet() -> Vec<u32> {
    let mut seen = alloc::collections::BTreeSet::new();
    let mut alphabet = Vec::new();
    for scalar in &representatives() {
        let class = u16::try_from(*scalar).map_or(0, kernel::unit_class);
        if class != 0 && seen.insert(class) {
            alphabet.push(*scalar);
        }
    }
    // Residue: mark, joiner, ZW, WJ, CR, regional indicator, emoji base and modifier, Brahmic
    // aksara and virama, conjoining jamo, Thai, a keycap mark, and a supplementary letter.
    alphabet.extend_from_slice(&[
        0x301, 0x200d, 0x200b, 0x2060, 0x0d, 0x1f1fa, 0x261d, 0x1f3fb, 0x1b05, 0x1b44, 0x915,
        0x94d, 0x1100, 0x1161, 0x11a8, 0xe01, 0x20e3, 0x1d400, 0x25cc, 0xfffc,
    ]);
    alphabet
}

#[test]
fn kernel_equals_scalar_on_every_representative_string_up_to_two() {
    let mut pair = Pair::new();
    pair.check_scalars(&[]);
    for length in 1..=2 {
        exhaustive(&mut pair, &[], &representatives(), length);
    }
    assert!(pair.checked > 16_000);
}

#[test]
fn kernel_equals_scalar_on_every_class_string_up_to_three() {
    let mut pair = Pair::new();
    let alphabet = reduced_alphabet();
    exhaustive(&mut pair, &[], &alphabet, 3);
}

const FUZZ_TOKENS: &[&str] = &[
    "a",
    "b",
    "Z",
    "s",
    "я",
    "α",
    "\u{b5}",
    "\u{1d400}",
    "א",
    "ب",
    "1",
    "2",
    ",",
    ".",
    "/",
    "-",
    "(",
    ")",
    "\"",
    "\u{201c}",
    "\u{201d}",
    "\u{ab}",
    "\u{bb}",
    "\u{2019}",
    " ",
    " ",
    " ",
    " ",
    "\u{301}",
    "\u{200d}",
    "\u{a0}",
    "%",
    "$",
    "\n",
    "\u{2028}",
    "\u{b}",
    "字",
    "。",
    "「",
    "ア",
    "ก",
    "क",
    "\u{94d}",
    "\u{1f1fa}",
    "\u{1f469}",
    "\u{fe0f}",
    "\u{2014}",
    "!",
    "?",
    ":",
    "\u{2026}",
    "[",
    "]",
    "\r",
    "\u{200b}",
    "\u{2060}",
    "、",
    "ー",
    "한",
    "\u{1100}",
    "\u{20e3}",
    "\u{e0100}",
    "\u{ff9e}",
    "ｶ",
    "\u{2010}",
    "\u{2013}",
    "'",
    "word",
    "the ",
    "日本語",
    "ö",
    "o\u{308}",
    "\u{3000}",
    "\u{ff01}",
    "©",
    "\t",
    "\u{1f3fb}",
    "\u{202e}",
    "\u{2069}",
];

fn xorshift(state: &mut u64) -> u64 {
    *state ^= *state << 13;
    *state ^= *state >> 7;
    *state ^= *state << 17;
    *state
}

#[test]
fn kernel_equals_scalar_on_seeded_fuzz() {
    let mut pair = Pair::new();
    let mut state = 0x9e37_79b9_7f4a_7c15u64;
    let mut text = String::new();
    let rounds = if cfg!(debug_assertions) {
        20_000
    } else {
        400_000
    };
    for round in 0..rounds {
        text.clear();
        let length = if round % 16 == 0 {
            40 + (xorshift(&mut state) % 200) as usize
        } else {
            1 + (xorshift(&mut state) % 14) as usize
        };
        // Plain rounds lean on letters and spaces so safe cuts and windows both occur.
        let plain = round % 3 == 0;
        for _ in 0..length {
            let pick = xorshift(&mut state);
            if plain && !pick.is_multiple_of(4) {
                text.push_str(["a", "b", " ", "я", "字", "the ", "word"][(pick >> 8) as usize % 7]);
            } else {
                text.push_str(FUZZ_TOKENS[(pick >> 8) as usize % FUZZ_TOKENS.len()]);
            }
        }
        pair.check_str(&text);
    }
}

#[test]
fn plain_prose_stays_in_the_kernel() {
    let mut analysis = UnicodeAnalysis::default();
    let text: Vec<u16> = "The quick (brown) fox, aged 3.5, said: \"hello\" - twice! Then left."
        .repeat(8)
        .encode_utf16()
        .collect();
    analysis.analyze(&text).unwrap();
    assert_eq!(analysis.kernel_coverage().residue_units, 0);
    let text: Vec<u16> = "naïve café\u{301} done".encode_utf16().collect();
    analysis.analyze(&text).unwrap();
    let coverage = analysis.kernel_coverage();
    assert_eq!(coverage.windows, 1);
    assert!(coverage.residue_units < text.len() as u32);
}
