//! Compiles a font: `compile-font <font> <output>`. Prints the words each section takes.
use pmndrs_glyph_shaper_vm::compiler::{compile_with_sizes, Options};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let data = std::fs::read(&args[1]).expect("font");
    let font = read_fonts::FontRef::new(&data).expect("SFNT");
    // The engine owns glyph extents, so a runtime font leaves them out.
    let (words, sizes) = compile_with_sizes(&font, Options::default()).expect("supported font");
    let bytes: Vec<u8> = words.iter().flat_map(|w| w.to_le_bytes()).collect();
    std::fs::write(&args[2], bytes).expect("output");
    println!("{sizes:?}");
}
