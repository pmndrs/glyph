#![no_main]

use libfuzzer_sys::fuzz_target;
use pmndrs_glyph_font_baker::{BakeDescriptorV0, bake_font};

fuzz_target!(|input: &[u8]| {
    if input.starts_with(b"\0\x01\0\0") || input.starts_with(b"OTTO") || input.starts_with(b"ttcf")
    {
        let descriptor = BakeDescriptorV0 {
            format_version: 0,
            font_face_index: 0,
            outlines: true,
            dropped_layout_features: dropped_layout_features(input),
        };
        let _ = bake_font(input, descriptor);
        return;
    }
    if input.len() < 6 {
        return;
    }
    let descriptor = BakeDescriptorV0 {
        format_version: input[0],
        font_face_index: u32::from_le_bytes([input[1], input[2], input[3], input[4]]),
        outlines: input[5] & 1 == 1,
        dropped_layout_features: dropped_layout_features(input),
    };
    let _ = bake_font(&input[6..], descriptor);
});

/// Tags read from the end of the input, so a raw font stays a font. The last byte says how many there are and how often
/// they repeat.
fn dropped_layout_features(input: &[u8]) -> Vec<String> {
    let Some((&selector, bytes)) = input.split_last() else {
        return Vec::new();
    };
    // 0x20..=0x7f: most tags are valid, and a misplaced space or DEL makes one invalid.
    let tags: Vec<String> = bytes
        .rchunks(4)
        .take(usize::from(selector % 8))
        .map(|tag| {
            tag.iter()
                .map(|byte| char::from(0x20 + byte % 0x60))
                .collect()
        })
        .collect();
    let count = match selector / 8 {
        // One more than the baker accepts.
        31 => 4_097,
        // Every tag twice.
        16.. => tags.len() * 2,
        _ => tags.len(),
    };
    tags.iter().cycle().take(count).cloned().collect()
}
