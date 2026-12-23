//! Dotted circles inside vowel sequences that look like another vowel, after HarfRust's generated
//! `ot_shaper_vowel_constraints.rs` (from the script development specifications), as one table.

use super::buffer::hb_buffer_t;
use super::script;
use crate::{BufferFlags, Script};

/// Per script: the code points' high half and the constrained pairs' low halves.
pub(crate) type Constraints = (Script, u16, &'static [(u16, u16)]);

pub(crate) static CONSTRAINTS: &[Constraints] = &[
    (
        script::DEVANAGARI,
        0,
        &[
            (0x0905, 0x093A),
            (0x0905, 0x093B),
            (0x0905, 0x093E),
            (0x0905, 0x0945),
            (0x0905, 0x0946),
            (0x0905, 0x0949),
            (0x0905, 0x094A),
            (0x0905, 0x094B),
            (0x0905, 0x094C),
            (0x0905, 0x094F),
            (0x0905, 0x0956),
            (0x0905, 0x0957),
            (0x0906, 0x093A),
            (0x0906, 0x0945),
            (0x0906, 0x0946),
            (0x0906, 0x0947),
            (0x0906, 0x0948),
            (0x0909, 0x0941),
            (0x090F, 0x0945),
            (0x090F, 0x0946),
            (0x090F, 0x0947),
        ],
    ),
    (
        script::BENGALI,
        0,
        &[(0x0985, 0x09BE), (0x098B, 0x09C3), (0x098C, 0x09E2)],
    ),
    (
        script::GURMUKHI,
        0,
        &[
            (0x0A05, 0x0A3E),
            (0x0A05, 0x0A48),
            (0x0A05, 0x0A4C),
            (0x0A72, 0x0A3F),
            (0x0A72, 0x0A40),
            (0x0A72, 0x0A47),
            (0x0A73, 0x0A41),
            (0x0A73, 0x0A42),
            (0x0A73, 0x0A4B),
        ],
    ),
    (
        script::GUJARATI,
        0,
        &[
            (0x0A85, 0x0ABE),
            (0x0A85, 0x0AC5),
            (0x0A85, 0x0AC7),
            (0x0A85, 0x0AC8),
            (0x0A85, 0x0AC9),
            (0x0A85, 0x0ACB),
            (0x0A85, 0x0ACC),
            (0x0AC5, 0x0ABE),
        ],
    ),
    (
        script::ORIYA,
        0,
        &[(0x0B05, 0x0B3E), (0x0B0F, 0x0B57), (0x0B13, 0x0B57)],
    ),
    (script::TAMIL, 0, &[(0x0B85, 0x0BC2)]),
    (
        script::TELUGU,
        0,
        &[
            (0x0C12, 0x0C4C),
            (0x0C12, 0x0C55),
            (0x0C3F, 0x0C55),
            (0x0C46, 0x0C55),
            (0x0C4A, 0x0C55),
        ],
    ),
    (
        script::KANNADA,
        0,
        &[(0x0C89, 0x0CBE), (0x0C8B, 0x0CBE), (0x0C92, 0x0CCC)],
    ),
    (
        script::MALAYALAM,
        0,
        &[
            (0x0D07, 0x0D57),
            (0x0D09, 0x0D57),
            (0x0D0E, 0x0D46),
            (0x0D12, 0x0D3E),
            (0x0D12, 0x0D57),
        ],
    ),
    (
        script::SINHALA,
        0,
        &[
            (0x0D85, 0x0DCF),
            (0x0D85, 0x0DD0),
            (0x0D85, 0x0DD1),
            (0x0D8B, 0x0DDF),
            (0x0D8D, 0x0DD8),
            (0x0D8F, 0x0DDF),
            (0x0D91, 0x0DCA),
            (0x0D91, 0x0DD9),
            (0x0D91, 0x0DDA),
            (0x0D91, 0x0DDC),
            (0x0D91, 0x0DDD),
            (0x0D91, 0x0DDE),
            (0x0D94, 0x0DDF),
        ],
    ),
    (
        script::BRAHMI,
        1,
        &[(0x1005, 0x1038), (0x100B, 0x103E), (0x100F, 0x1042)],
    ),
    (
        script::KHOJKI,
        1,
        &[
            (0x1200, 0x122C),
            (0x1200, 0x1231),
            (0x1200, 0x1233),
            (0x1206, 0x122C),
            (0x122C, 0x1230),
            (0x122C, 0x1231),
            (0x1240, 0x122E),
        ],
    ),
    (
        script::KHUDAWADI,
        1,
        &[
            (0x12B0, 0x12E0),
            (0x12B0, 0x12E5),
            (0x12B0, 0x12E6),
            (0x12B0, 0x12E7),
            (0x12B0, 0x12E8),
        ],
    ),
    (
        script::TIRHUTA,
        1,
        &[
            (0x1481, 0x14B0),
            (0x148B, 0x14BA),
            (0x148D, 0x14BA),
            (0x14AA, 0x14B5),
            (0x14AA, 0x14B6),
        ],
    ),
    (
        script::MODI,
        1,
        &[
            (0x1600, 0x1639),
            (0x1600, 0x163A),
            (0x1601, 0x1639),
            (0x1601, 0x163A),
        ],
    ),
    (
        script::TAKRI,
        1,
        &[
            (0x1680, 0x16AD),
            (0x1680, 0x16B4),
            (0x1680, 0x16B5),
            (0x1686, 0x16B2),
        ],
    ),
];

fn output_dotted_circle(buffer: &mut hb_buffer_t) {
    buffer.output_glyph(0x25CC);
    let out_idx = buffer.out_len - 1;
    buffer.out_info_mut()[out_idx].clear_continuation();
}

pub fn preprocess_text_vowel_constraints(buffer: &mut hb_buffer_t) {
    if buffer
        .flags
        .contains(BufferFlags::DO_NOT_INSERT_DOTTED_CIRCLE)
    {
        return;
    }
    let Some((script, high, pairs)) = CONSTRAINTS
        .iter()
        .find(|(script, ..)| buffer.script == Some(*script))
    else {
        return;
    };
    let high = u32::from(*high) << 16;
    buffer.clear_output();
    buffer.idx = 0;
    while buffer.idx + 1 < buffer.len {
        let (first, second) = (buffer.cur(0).glyph_id, buffer.cur(1).glyph_id);
        let matched = pairs
            .iter()
            .any(|(a, b)| first == high | u32::from(*a) && second == high | u32::from(*b));
        if *script == script::DEVANAGARI
            && (first, second) == (0x0930, 0x094D)
            && buffer.idx + 2 < buffer.len
            && buffer.cur(2).glyph_id == 0x0907
        {
            buffer.next_glyph();
            buffer.next_glyph();
            output_dotted_circle(buffer);
        }
        buffer.next_glyph();
        if matched {
            output_dotted_circle(buffer);
            buffer.next_glyph();
        }
    }
    buffer.sync();
}
