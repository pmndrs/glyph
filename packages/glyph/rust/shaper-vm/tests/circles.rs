//! Every mark without a letter gets a dotted circle, however far the last one is. HarfBuzz numbers
//! syllables from 1 to 15 over and over and leaves some out: harfbuzz/harfrust issues 743 and 746.

use pmndrs_glyph_shaper_vm::compiler::{program::compile, FontRef, Options};
use pmndrs_glyph_shaper_vm::program::{self, Direction, Lanes, Plan, Program, Run, Text};

fn glyphs(p: &Program, plan: &Plan, t: &str) -> Vec<u16> {
    let units: Vec<u16> = t.encode_utf16().collect();
    let mut run = Run::default();
    let text = Text {
        units: [&units, &[]],
        first_cluster: 0,
        around: [&[], &[]],
        ranges: &[],
        flags: 3,
        level: 1,
    };
    program::shape(p, plan, &text, &mut run).unwrap();
    let n = run.glyphs().len();
    let (mut g, mut c, mut f, mut a, mut x, mut y) = (
        vec![0; n],
        vec![0; n],
        vec![0; n],
        vec![0; n],
        vec![0; n],
        vec![0; n],
    );
    run.write(&mut Lanes {
        glyphs: &mut g,
        clusters: &mut c,
        flags: &mut f,
        x_advances: &mut a,
        x_offsets: &mut x,
        y_offsets: &mut y,
    });
    g
}

#[test]
fn a_mark_without_a_letter_always_gets_a_circle() {
    let bytes = std::fs::read(
        "../../../../benches/fixtures/fonts/noto-sans-devanagari/NotoSansDevanagari.ttf",
    )
    .unwrap();
    let p = Program::new(&compile(&FontRef::new(&bytes).unwrap(), Options::default()).unwrap())
        .unwrap();
    let plan = Plan::new(
        &p,
        Direction::LeftToRight,
        u32::from_be_bytes(*b"Deva"),
        &[],
        &[],
    )
    .unwrap();
    let circle = glyphs(&p, &plan, "\u{25CC}")[0];
    let count = |t: &str| {
        glyphs(&p, &plan, t)
            .iter()
            .filter(|g| **g == circle)
            .count()
    };
    for gap in 0..64 {
        for mark in ["\u{93F}", "\u{94D}", "\u{940}"] {
            let one = format!("{mark}{} {mark}", "\u{915}".repeat(gap));
            assert_eq!(count(&one), 2, "{mark:?} gap {gap}");
            assert_eq!(
                count(&format!("{mark} ").repeat(gap + 1)),
                gap + 1,
                "{mark:?} row {gap}"
            );
        }
    }
}
