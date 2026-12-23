//! Shaping programs: fonts lowered to operations over glyph classes, and the machine that runs
//! them.
//!
//! `compiler::program` reads a font's tables once and writes each lookup as one of a few
//! operations, already in the order they run, with the classes that can start each. Building a
//! plan only fills masks in, and an operation visits only the positions it can start at.
//!
//! This covers fonts and scripts that need no script-specific shaping and run left to right by
//! nature. The compiler refuses what an operation cannot express, and a plan for any other
//! script is `None`.

mod load;
mod machine;
mod plan;
mod record;
mod text;
mod unicode;
pub(crate) mod wire;

pub use load::Program;
pub use plan::{Direction, Feature, Plan};
pub use record::{Glyph, Position, Run};

/// What to shape and how clusters and flags come out.
#[derive(Clone, Copy)]
pub struct Text<'a> {
    /// UTF-16 in two pieces, the sides of a gap or of a storage boundary. An unpaired surrogate
    /// is read as U+FFFD.
    pub units: [&'a [u16]; 2],
    /// The cluster of the first unit.
    pub first_cluster: u32,
    /// Whether text precedes the run.
    pub continues: bool,
    /// `BufferFlags` bits.
    pub flags: u32,
    /// `BufferClusterLevel` as a number.
    pub level: u8,
}

/// Caller-owned output lanes, one entry per glyph.
pub struct Lanes<'a> {
    pub glyphs: &'a mut [u16],
    pub clusters: &'a mut [u32],
    pub flags: &'a mut [u8],
    pub x_advances: &'a mut [i32],
    pub x_offsets: &'a mut [i32],
    pub y_offsets: &'a mut [i32],
}

/// Shapes a text into the run. A warm run does not allocate.
pub fn shape(program: &Program, plan: &Plan, text: &Text, run: &mut Run) {
    run.start(text);
    if !(plan.is_plain && text::load_plain(program, plan, text, run)) {
        text::load(program, plan, text, run);
    }
    machine::execute(program, plan, run);
}
