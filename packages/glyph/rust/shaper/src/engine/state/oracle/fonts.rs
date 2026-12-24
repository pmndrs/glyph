//! Fonts the oracle shapes with, registered the way a host registers a baked font: shaping
//! SFNT bytes, an ink box per glyph, and an availability bit per glyph.
//!
//! The host hands over raw font files; nothing here reads a filesystem, so the same code runs
//! natively and in wasm32. Ink boxes come from the `glyf` header when the font has one. A CFF
//! font has no cheap box, so it gets a deterministic synthetic one derived from the glyph's own
//! advance and side bearing: the ink stages then compute over per-glyph-varying data, which is
//! what the oracle needs, without claiming those are the baked boxes.

//!
//! Reading a font file takes the compiler, which only native builds have. The native tool writes
//! what it made of each font for the wasm probe.

use alloc::{
    collections::BTreeMap,
    rc::Rc,
    string::{String, ToString},
    vec::Vec,
};

#[cfg(feature = "compiler")]
mod prepare;

/// Where a font file comes from. Paths are relative to the root the host resolves.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FontRoot {
    /// `benches/fixtures/fonts/` in the repository.
    Repository,
    /// The crate's own `src/engine/adversarial-fonts/`.
    Synthetic,
    /// The fetched adversarial set, outside the repository (`GLYPH_ADVERSARIAL_FONTS`).
    Adversarial,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FontSpec {
    pub key: &'static str,
    pub root: FontRoot,
    pub path: &'static str,
}

const fn repository(key: &'static str, path: &'static str) -> FontSpec {
    FontSpec {
        key,
        root: FontRoot::Repository,
        path,
    }
}

const fn synthetic(key: &'static str, path: &'static str) -> FontSpec {
    FontSpec {
        key,
        root: FontRoot::Synthetic,
        path,
    }
}

const fn adversarial(key: &'static str, path: &'static str) -> FontSpec {
    FontSpec {
        key,
        root: FontRoot::Adversarial,
        path,
    }
}

pub const FONTS: &[FontSpec] = &[
    repository("inter", "inter-v4.1/Inter-Regular.ttf"),
    repository("fredoka", "fredoka-issue-216/Fredoka-Regular.ttf"),
    repository(
        "source-serif",
        "source-serif-4.005/SourceSerif4-Regular.ttf",
    ),
    repository(
        "dancing-script",
        "dancing-script-3.000/DancingScript-Regular.otf",
    ),
    repository("amiri", "amiri-1.002/Amiri-Regular.ttf"),
    repository("devanagari", "noto-sans-devanagari/NotoSansDevanagari.ttf"),
    repository("cjk-jp", "noto-sans-cjk-2.004/NotoSansCJKjp-Regular.otf"),
    repository("dot-gothic", "dot-gothic-16/DotGothic16-Regular.ttf"),
    synthetic("synthetic-supported", "supported.sfnt"),
    synthetic("synthetic-long-ligature", "long-ligature-reject.sfnt"),
    synthetic("synthetic-value2-pair1", "value2-pair1-reject.sfnt"),
    synthetic("synthetic-value2-pair2", "value2-pair2-reject.sfnt"),
    // Letters whose rules look at each other; a dash is another glyph of the letter.
    // `a` is `a-` after `b`, and `c` is `c-` after `a` and before `dde`.
    // `f` is `f-` after `e`, and else one glyph with a `g` after it.
    // `j` is `j-` before `k`, and `i` is wider before `j`.
    // `o` is `o-` before `p`, and else another glyph after `mn`.
    // `t` is `t-` before `u`, then `s` is `s-` after `r` and before `t`, then `t-` is `t`.
    synthetic("made-rules", "made-rules.sfnt"),
    adversarial(
        "hebrew",
        "noto-sans-hebrew/NotoSansHebrew-static-default-SYNTH.ttf",
    ),
    adversarial(
        "thai",
        "noto-sans-thai/NotoSansThai-static-default-SYNTH.ttf",
    ),
    adversarial(
        "bengali",
        "noto-sans-bengali/NotoSansBengali-static-default-SYNTH.ttf",
    ),
    adversarial("hangul", "noto-sans-kr/NotoSansKR-static-default-SYNTH.ttf"),
    adversarial("emoji", "noto-color-emoji/Noto-COLRv1.ttf"),
    adversarial(
        "nastaliq",
        "noto-nastaliq-urdu/NotoNastaliqUrdu-static-default-SYNTH.ttf",
    ),
    adversarial("fira-code", "fira-code/FiraCode-Regular.ttf"),
    adversarial(
        "fira-code-rand",
        "rand-synth-fira-code/FiraCode-Regular-rand-SYNTH.ttf",
    ),
    adversarial(
        "eb-garamond",
        "eb-garamond/EBGaramond-static-default-SYNTH.ttf",
    ),
    adversarial(
        "eb-garamond-italic",
        "eb-garamond/EBGaramond-Italic-static-default-SYNTH.ttf",
    ),
    adversarial(
        "recursive",
        "recursive/Recursive-static-wght650-CASL0.75-MONO0.5-slnt-9-CRSV1-SYNTH.ttf",
    ),
    adversarial("nabla", "nabla/Nabla-static-default-SYNTH.ttf"),
    adversarial(
        "kern-only",
        "kern-only-cherry-cream-soda/CherryCreamSoda-Regular.ttf",
    ),
    adversarial(
        "kern-only-synth",
        "kern-only-synth-syncopate/Syncopate-Regular-kernonly-SYNTH.ttf",
    ),
    adversarial("cjk-sc", "noto-sans-cjk-sc/NotoSansCJKsc-Regular.otf"),
];

pub fn font_spec(key: &str) -> Option<FontSpec> {
    FONTS.iter().copied().find(|font| font.key == key)
}

/// One font ready to register: the registration payload is derived once and shared by every
/// warm and cold engine the oracle builds.
pub struct PreparedFont {
    /// The font file, or the program made of it.
    pub bytes: Vec<u8>,
    pub extents: Vec<u8>,
    pub availability: Vec<u8>,
    pub glyph_count: u32,
}

#[cfg(not(feature = "compiler"))]
impl PreparedFont {
    /// Reads what the native tool packed.
    pub fn new(bytes: Vec<u8>) -> Result<Self, String> {
        let part = |rest: &mut &[u8], count: usize| {
            let (part, others) = rest
                .split_at_checked(count)
                .ok_or("a packed font is cut short")?;
            *rest = others;
            Ok::<_, String>(part.to_vec())
        };
        let mut rest = &bytes[..];
        let count = part(&mut rest, 4)?;
        let glyph_count = u32::from_le_bytes([count[0], count[1], count[2], count[3]]);
        Ok(Self {
            glyph_count,
            extents: part(&mut rest, glyph_count as usize * 8)?,
            availability: part(&mut rest, (glyph_count as usize).div_ceil(8))?,
            bytes: rest.to_vec(),
        })
    }
}

/// Fonts the host managed to load, by key. A case whose fonts are not all present is skipped
/// and reported, never silently passed.
#[derive(Default)]
pub struct FontLibrary {
    fonts: BTreeMap<String, Rc<PreparedFont>>,
}

impl FontLibrary {
    pub fn insert(&mut self, key: &str, bytes: Vec<u8>) -> Result<(), String> {
        let font =
            PreparedFont::new(bytes).map_err(|error| alloc::format!("font {key}: {error}"))?;
        self.fonts.insert(key.to_string(), Rc::new(font));
        Ok(())
    }

    pub fn get(&self, key: &str) -> Option<Rc<PreparedFont>> {
        self.fonts.get(key).cloned()
    }

    pub fn missing<'a>(&self, keys: impl IntoIterator<Item = &'a str>) -> Vec<&'a str> {
        keys.into_iter()
            .filter(|key| !self.fonts.contains_key(*key))
            .collect()
    }
}
