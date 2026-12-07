//! A hand-assembled font for tests, shared with the admission harness by path.

extern crate alloc;

use alloc::vec::Vec;

/// A static TrueType font of two 400 by 700 squares stored at x 100 to 500. Glyph 0 has the
/// side bearing its header implies; glyph 1 has a side bearing of zero.
pub fn squares_font() -> Vec<u8> {
    fn square() -> Vec<u8> {
        let mut glyph = Vec::new();
        for value in [1_i16, 100, 0, 500, 700] {
            glyph.extend(value.to_be_bytes());
        }
        // One contour ending at point 3, no instructions, four on-curve points.
        glyph.extend([0, 3, 0, 0, 1, 1, 1, 1]);
        for delta in [100_i16, 0, 400, 0, 0, 700, 0, -700] {
            glyph.extend(delta.to_be_bytes());
        }
        glyph
    }
    fn words(values: &[u16]) -> Vec<u8> {
        values
            .iter()
            .flat_map(|value| value.to_be_bytes())
            .collect()
    }

    let glyf = [square(), square()].concat();
    let glyph_length = (glyf.len() / 2) as u16;
    let mut head = words(&[1, 0, 1, 0, 0, 0, 0x5F0F, 0x3CF5, 0, 1_000]);
    head.extend([0; 16]);
    head.extend(words(&[100, 0, 500, 700, 0, 8, 2, 0, 0]));
    let mut hhea = words(&[1, 0, 800, 0xFF38, 0, 600, 0, 0, 500, 1, 0, 0]);
    hhea.extend(words(&[0, 0, 0, 0, 0, 2]));
    let mut maxp = words(&[1, 0, 2, 4, 1]);
    maxp.extend([0; 22]);
    let tables: [(&[u8; 4], Vec<u8>); 6] = [
        (b"glyf", glyf),
        (b"head", head),
        (b"hhea", hhea),
        (b"hmtx", words(&[600, 100, 600, 0])),
        // Short offsets count pairs of bytes.
        (b"loca", words(&[0, glyph_length / 2, glyph_length])),
        (b"maxp", maxp),
    ];

    let directory_length = 12 + 16 * tables.len();
    let mut font = words(&[1, 0, tables.len() as u16, 64, 2, 32]);
    let mut data = Vec::new();
    for (tag, table) in &tables {
        font.extend(*tag);
        // Nothing here reads the checksum.
        font.extend(0_u32.to_be_bytes());
        font.extend(((directory_length + data.len()) as u32).to_be_bytes());
        font.extend((table.len() as u32).to_be_bytes());
        data.extend(table);
        data.resize(data.len().next_multiple_of(4), 0);
    }
    font.extend(data);
    font
}
