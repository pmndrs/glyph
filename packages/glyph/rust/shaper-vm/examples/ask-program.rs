//! Answers questions about a font from its program, for comparison with other shapers:
//! `ask-program <font> <face>`, then on standard input lines of words:
//!
//! - `move <2.14 for each axis>…` moves the program;
//! - `numbers` writes for each glyph its advance, height, origin and box, as little-endian words of
//!   32 bits, the box being four times the least number where there is none;
//! - `shape <ltr|rtl|ttb|btt> <script> <units in hexadecimal>…` writes a count and for each glyph
//!   its number, cluster, advance and offset.
use pmndrs_glyph_shaper_vm::compiler::{program::lower, Options};
use pmndrs_glyph_shaper_vm::program::{self, Direction, Plan, Program, Run, Text};
use read_fonts::FontRef;
use std::io::Write;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let data = std::fs::read(&args[1]).expect("font");
    let font = FontRef::from_index(&data, args[2].parse().expect("face")).expect("SFNT");
    let options = Options {
        variations: true,
        vertical: true,
        ..Options::default()
    };
    let bytes = lower(&font, options).unwrap_or_else(|error| {
        eprintln!("{error}");
        std::process::exit(3)
    });
    let mut program = Program::new(&bytes).expect("a program");
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    let mut write = |numbers: &[i32]| {
        for number in numbers {
            out.write_all(&number.to_le_bytes()).expect("output");
        }
    };
    let mut run = Run::default();
    for line in std::io::stdin().lines() {
        let line = line.expect("input");
        let mut words = line.split_whitespace();
        match words.next() {
            Some("move") => {
                let place: Vec<i16> = words.map(|w| w.parse().expect("2.14")).collect();
                program.set_position(&place);
            }
            Some("numbers") => {
                for glyph in 0..program.glyph_count() as u16 {
                    write(&metrics(&program, glyph));
                    write(&program.extents(glyph).unwrap_or([i32::MIN; 4]));
                }
            }
            Some("shape") => {
                let direction = match words.next() {
                    Some("rtl") => Direction::RightToLeft,
                    Some("ttb") => Direction::TopToBottom,
                    Some("btt") => Direction::BottomToTop,
                    _ => Direction::LeftToRight,
                };
                let script = words.next().expect("a script").as_bytes();
                let script = u32::from_be_bytes(script.try_into().expect("four letters"));
                let units: Vec<u16> = words
                    .map(|w| u16::from_str_radix(w, 16).expect("a unit"))
                    .collect();
                let text = Text {
                    units: [&units, &[]],
                    first_cluster: 0,
                    starts: &[],
                    around: [&[], &[]],
                    ranges: &[],
                    flags: 0,
                    level: 1,
                };
                let Some(plan) = Plan::new(&program, direction, script, &[], &[]) else {
                    write(&[-1]);
                    continue;
                };
                program::shape(&program, &plan, &text, &mut run).expect("shapes");
                write(&[run.glyphs().len() as i32]);
                for (glyph, position) in run.glyphs().iter().zip(run.positions()) {
                    write(&[
                        glyph.glyph() as i32,
                        glyph.cluster as i32,
                        position.advance[0],
                        position.advance[1],
                        position.offset[0],
                        position.offset[1],
                    ]);
                }
            }
            _ => {}
        }
    }
}

/// Advance, height, and how far the vertical origin is above the baseline.
fn metrics(program: &Program, glyph: u16) -> [i32; 3] {
    let [height, origin] = program.vertical_metrics(glyph).expect("vertical metrics");
    [program.advance(glyph).expect("a glyph"), height, origin]
}
