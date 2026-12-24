//! The Unicode properties shaping reads, beside what the table of all of Unicode has.

use super::record::*;

/// From here on characters that stand for one other are ideographs.
pub(crate) const DOUBLES: u32 = 0xF900;

/// Whether a character with a glyph still needs the whole text path: it may join a cluster,
/// be ignored, reorder, or change its neighbours' features.
pub(super) fn steers(c: u32, props: u32) -> bool {
    props & (CHARACTER_MARK | IGNORABLE) != 0
        || matches!(c, 0x2044 | 0xFF9E | 0xFF9F | 0x1F1E6..=0x1F1FF | 0x1F3FB..=0x1F3FF)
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
    use crate::program::wire::JOINS_THROUGH;
    use crate::vm::unicode::{self as reference, CharExt};
    use pmndrs_glyph_unicode::{line_break, unicode};

    /// Marks that HarfBuzz 15.2.0, with Unicode 18, knows or orders otherwise than the reference:
    /// first, last, class, and whether they take no space.
    const MARKS: &[(u32, u32, u32, bool)] = &[
        (0x5C8, 0x5C8, 22, true),
        (0x5C9, 0x5C9, 12, true),
        (0xB53, 0xB54, 0, true),
        (0xC55, 0xC55, 4, true),
        (0xC56, 0xC56, 5, true),
        (0x1ADE, 0x1ADF, 230, true),
        (0x1AEC, 0x1AED, 230, true),
        (0x1AEE, 0x1AEF, 220, true),
        (0x1AF0, 0x1AF0, 230, true),
        (0x10ECB, 0x10ECB, 230, true),
        (0x10ECC, 0x10ECD, 220, true),
        (0x10ECE, 0x10ECF, 230, true),
        (0x10EF0, 0x10EF2, 220, true),
        (0x10EF3, 0x10EF3, 230, true),
        (0x10EF4, 0x10EF4, 220, true),
        (0x10EF5, 0x10EF5, 230, true),
        (0x10EF6, 0x10EF6, 220, true),
        (0x10EF7, 0x10EF9, 230, true),
        (0x11DF0, 0x11DF0, 0, true),
        (0x1D127, 0x1D128, 220, true),
        (0x1D250, 0x1D252, 216, false),
        (0x1D25B, 0x1D25C, 1, true),
        (0x1D25F, 0x1D25F, 216, false),
        (0x1D280, 0x1D281, 216, false),
    ];
    /// Letters it knows beside the reference's.
    const LETTERS: &[(u32, u32)] = &[
        (0x558, 0x558),
        (0x58B, 0x58C),
        (0x208F, 0x208F),
        (0x209D, 0x209F),
        (0xA7DD, 0xA7DD),
        (0xA7E2, 0xA7E2),
        (0xAB6C, 0xAB6D),
        (0x107BB, 0x107BF),
        (0x10ED9, 0x10EEE),
        (0x11B0A, 0x11B0A),
        (0x11DF1, 0x11DF1),
        (0x18CD6, 0x18CDA),
        (0x18D1F, 0x18D20),
        (0x18E00, 0x19191),
        (0x191A0, 0x191D2),
        (0x1B123, 0x1B128),
        (0x1B168, 0x1B168),
        (0x1D6A6, 0x1D6A6),
        (0x1DF1F, 0x1DF24),
        (0x1DF2B, 0x1DF81),
        (0x1DF90, 0x1DF96),
        (0x1DFCD, 0x1DFFF),
        (0x2B81E, 0x2B81E),
        (0x3D000, 0x3FC3F),
    ];
    const MIRRORS: &[(u32, u32)] = &[
        (0x221D, 0x1DB10),
        (0x2E62, 0x2E63),
        (0x2E63, 0x2E62),
        (0x1DB03, 0x1DB04),
        (0x1DB04, 0x1DB03),
        (0x1DB05, 0x1DB06),
        (0x1DB06, 0x1DB05),
        (0x1DB08, 0x1DB09),
        (0x1DB09, 0x1DB08),
        (0x1DB10, 0x221D),
    ];

    /// The class of a mark and whether it takes no space.
    fn mark(c: u32) -> Option<(u32, bool)> {
        if let Some(mark) = MARKS.iter().find(|m| (m.0..=m.1).contains(&c)) {
            return Some((mark.2, mark.3));
        }
        let category = c.general_category();
        let nonspacing = category == reference::GeneralCategory::NON_SPACING_MARK;
        let class = c.modified_combining_class() as u32;
        category.is_mark().then_some((class, nonspacing))
    }

    fn is_letter(c: u32) -> bool {
        c.general_category().is_letter() || LETTERS.iter().any(|l| (l.0..=l.1).contains(&c))
    }

    fn mirror(c: u32) -> Option<u32> {
        let newer = MIRRORS.iter().find(|m| m.0 == c);
        newer.map(|m| m.1).or_else(|| c.mirrored())
    }

    /// How a character joins; marks since the reference's Unicode do as others.
    fn joins(c: u32) -> u32 {
        let is_new = |m: &(u32, u32, u32, bool)| (m.0..=m.1).contains(&c) && m.3;
        if MARKS.iter().any(is_new) {
            JOINS_THROUGH
        } else if (0x10ED9..=0x10EEE).contains(&c) {
            // Arabic letters of Unicode 18.
            1
        } else {
            crate::vm::joining(c)
        }
    }

    #[test]
    fn every_character_agrees_with_the_full_tables() {
        use reference::GeneralCategory as Category;
        let unicode = unicode();
        for c in 0..=0x10FFFFu32 {
            let category = c.general_category();
            let row = unicode.row(c);
            let props = row.shaping;
            let has = |bit: u32| props & bit != 0;
            let (class, nonspacing) = mark(c).unwrap_or_default();
            assert_eq!(has(CHARACTER_MARK), mark(c).is_some(), "{c:x}");
            assert_eq!(props >> CLASS_SHIFT & 255, class, "{c:x}");
            assert_eq!(has(NONSPACING), nonspacing, "{c:x}");
            // The reference took its list before Unicode 14 added this one.
            let is_ignorable = c == 0x180F || c.is_default_ignorable();
            assert_eq!(has(IGNORABLE), is_ignorable, "{c:x}");
            assert_eq!(has(DIGIT), category == Category::DECIMAL_NUMBER);
            assert_eq!(has(SPACE), category == Category::SPACE_SEPARATOR);
            assert_eq!(space_width(c), c.space_fallback() as u32);
            let is_pictograph = row.line & line_break::PICTOGRAPH != 0;
            // Unicode 18 has other symbols there.
            let other = matches!(c, 0x1F1AE | 0x1F7DA | 0x1F7DB | 0x1F7F1..=0x1F7FF);
            assert_eq!(
                is_pictograph || other,
                c.is_emoji_extended_pictographic(),
                "{c:x}"
            );
            assert_eq!(unicode.mirror(c), mirror(c), "{c:x}");
            assert_eq!(props & 7, joins(c), "{c:x}");
            assert_eq!(row.line & line_break::LETTER != 0, is_letter(c), "{c:x}");
            assert_eq!(upright(c), c.vertical());
            assert_eq!(is_selector(c), c.is_variation_selector());
            let halves = reference::decompose(c).filter(|(_, b)| c < DOUBLES || *b != 0);
            assert_eq!(unicode.split(c), halves, "{c:x}");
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
