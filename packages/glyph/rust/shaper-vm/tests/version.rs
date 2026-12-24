//! Font files name the version of their program, and those of another version are baked again. So the
//! version has to rise whenever the compiler writes something else.

use pmndrs_glyph_shaper_vm::compiler::{program::compile, FontRef, Options};
use pmndrs_glyph_shaper_vm::program::{Error, Program, VERSION};

const FONTS: [&str; 9] = [
    "benches/fixtures/fonts/amiri-1.002/Amiri-Regular.ttf",
    "benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf",
    "benches/fixtures/fonts/noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf",
    "benches/fixtures/fonts/noto-sans-devanagari/NotoSansDevanagari.ttf",
    "benches/fixtures/fonts/source-serif-4.005/SourceSerif4-Regular.ttf",
    "packages/glyph/rust/shaper/src/engine/adversarial-fonts/supported.sfnt",
    "packages/glyph/rust/shaper/src/engine/adversarial-fonts/value2-pair2-reject.sfnt",
    "packages/glyph/rust/shaper-vm/oracle/fonts/machines-a.ttf",
    "packages/glyph/rust/shaper-vm/oracle/fonts/machines-b.ttf",
];

/// Each version with the hash of the programs of `FONTS`, which had not the last two before
/// version 33. Only add to it: changing a line lets font
/// files with other programs pass for current ones.
const WRITTEN: [(u32, u64); 10] = [
    (29, 9001509413925109248),
    (30, 8861191359172848106),
    (31, 17982865057540321129),
    (32, 15770516588645337774),
    (33, 15905360660257848320),
    (34, 13520097394695647010),
    (35, 8969530108398671736),
    (36, 12235403454264040851),
    (37, 16971611820612856166),
    (38, 12362182882918867181),
];

/// FNV-1a.
fn hash(bytes: &[u8], from: u64) -> u64 {
    let step = |hash: u64, byte: &u8| (hash ^ u64::from(*byte)).wrapping_mul(0x100_0000_01b3);
    bytes.iter().fold(from, step)
}

#[test]
fn the_version_rises_when_the_compiler_writes_something_else() {
    let written = FONTS.iter().fold(0xcbf2_9ce4_8422_2325, |from, path| {
        let mut bytes = std::fs::read(format!("../../../../{path}")).unwrap();
        // None of the fonts asks for its typographic line metrics where they differ from the others.
        if let Some(record) = bytes.windows(4).position(|tag| tag == b"OS/2") {
            let start = u32::from_be_bytes(bytes[record + 8..record + 12].try_into().unwrap());
            bytes[start as usize + 62 + 1] |= 0x80;
        }
        let font = FontRef::new(&bytes).unwrap();
        // As the baker compiles.
        hash(&compile(&font, Options::default()).unwrap(), from)
    });
    assert!(WRITTEN.is_sorted_by(|a, b| a.0 < b.0 && a.1 != b.1));
    assert_eq!(
        WRITTEN[WRITTEN.len() - 1],
        (VERSION, written),
        "raise VERSION and add a line for it"
    );
}

#[test]
fn programs_of_another_version_are_refused() {
    let bytes = std::fs::read(format!("../../../../{}", FONTS[1])).unwrap();
    let mut program = compile(&FontRef::new(&bytes).unwrap(), Options::default()).unwrap();
    assert!(Program::new(&program).is_ok());
    // It comes first, and is one byte while it is below 128.
    assert_eq!(u32::from(program[0]), VERSION);
    program[0] -= 1;
    assert_eq!(Program::new(&program).err(), Some(Error::Version));
}
