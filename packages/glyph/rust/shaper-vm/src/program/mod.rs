//! Shaping programs: fonts lowered to operations over glyph classes, and the machine that runs
//! them.
//!
//! `compiler::program` reads a font's tables once and writes each lookup as one of a few
//! operations, already in the order they run, with the classes that can start each. Building a
//! plan only fills masks in, and an operation visits only the positions it can start at.
//!
//! What a script needs beyond that is not in the machine. It is in the library that fonts share:
//! the order its features apply in, categories of its characters, automata that find syllables and
//! joined letters, and steps that reorder or rewrite the run. The compiler refuses what no
//! operation expresses.

use core::ops::Range;

mod design;
mod load;
mod machine;
mod marks;
mod plan;
pub(crate) mod record;
mod script;
mod text;
pub(crate) mod unicode;
pub(crate) mod wire;

#[cfg(feature = "compiler")]
pub(crate) use design::spanned;
pub use design::Axis;
pub use load::{fingerprint, Facts, Program};
pub use plan::{Direction, Feature, Plan};
pub use record::{Glyph, Position, Run};

/// The library fonts are compiled for. Hosts ship it beside them; `compiler::program::library`
/// writes it.
pub const LIBRARY: &[u8] = include_bytes!("library.bin");

/// Why a program is refused, or does not finish.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Error {
    /// The font was compiled for another version of this machine.
    Version,
    /// The font was compiled for another library.
    Library,
    /// The bytes are not a program.
    Malformed,
    /// A step went on for longer than any that ends.
    Endless,
    /// The plan was made for a position where other features apply.
    Moved,
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter) -> core::fmt::Result {
        f.write_str(match self {
            Self::Version => "the font program is of another version",
            Self::Library => "the font program was compiled for another library",
            Self::Malformed => "the font program is malformed",
            Self::Endless => "a step of the font program does not end",
            Self::Moved => "the plan was made for another position of the font",
        })
    }
}

/// What to shape and how clusters and flags come out.
#[derive(Clone, Copy)]
pub struct Text<'a> {
    /// UTF-16 in two pieces, the sides of a gap or of a storage boundary. An unpaired surrogate
    /// is read as U+FFFD.
    pub units: [&'a [u16]; 2],
    /// The cluster of the first unit.
    pub first_cluster: u32,
    /// The text before and after the run, or at least five characters of it: letters can join
    /// what is there.
    pub around: [&'a [u16]; 2],
    /// Clusters of the plan's features that are not over the whole text, in the order the plan was
    /// given them.
    pub ranges: &'a [Range<u32>],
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
///
/// Panics when the text does not have a range for each feature the plan wants one for.
pub fn shape(program: &Program, plan: &Plan, text: &Text, run: &mut Run) -> Result<(), Error> {
    assert!(text.ranges.len() == plan.ranged.len());
    if !plan.serves(program) {
        return Err(Error::Moved);
    }
    run.start(text);
    if !(plan.is_plain && text::load_plain(program, plan, text, run)) {
        text::load(program, plan, text, run)?;
    }
    machine::execute(program, plan, run)
}
