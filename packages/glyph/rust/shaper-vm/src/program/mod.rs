//! Shaping programs: fonts lowered to operations over glyph classes, and the machine that runs
//! them.
//!
//! `compiler::program` reads a font's tables once and writes each lookup as one of a few
//! operations, already in the order they run, with the classes that can start each. Building a
//! plan only fills masks in, and an operation visits only the positions it can start at.
//!
//! What a script needs beyond that is not in the machine. The compiler links it into the font: the
//! order its features apply in, categories of its characters, automata that find syllables and
//! joined letters, and steps that reorder or rewrite the run. The compiler refuses what no
//! operation expresses.

use core::ops::Range;

mod automaton;
mod design;
mod language;
mod load;
mod machine;
mod marks;
mod passes;
mod plan;
pub(crate) mod record;
pub(crate) mod script;
mod text;
pub mod unicode;
pub(crate) mod wire;

pub use design::Axis;
#[cfg(feature = "compiler")]
pub(crate) use design::{combine, round, sin_cos};
pub use load::{Facts, Program};
pub use plan::{Direction, Feature, Plan};
pub use record::{Glyph, Position, Run};
pub use wire::VERSION;

/// Why a program is refused, or does not finish.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Error {
    /// The font was compiled for another version of this machine.
    Version,
    /// The bytes are not a program.
    Malformed,
    /// The text takes more work than any that ends would.
    Endless,
    /// The text becomes more glyphs than a run may have: 64 for each unit, but at least 98,304 and
    /// at most 1,048,576.
    TooLong,
    /// The plan was made for a position where other features apply.
    Moved,
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter) -> core::fmt::Result {
        f.write_str(match self {
            Self::Version => "the font program is of another version",
            Self::Malformed => "the font program is malformed",
            Self::Endless => "the font program does not finish with this text",
            Self::TooLong => "the font program makes too many glyphs of this text",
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
    /// Where clusters start, ascending: a character has the number of the last start at or before
    /// its unit, and `first_cluster` where there is none from there on. Without any, every
    /// character is a cluster of its own. Starts of graphemes will do: what a cluster is made of
    /// then has the same flags, and is nowhere cut. None may be inside a surrogate pair. Ranges of
    /// features go by these numbers: one that starts inside a cluster acts from the next.
    pub starts: &'a [u32],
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
    if plan.rewrites {
        run.switched.switch(program, plan, text.ranges);
    }
    let done = machine::execute(program, plan, run);
    if run.most == 0 {
        return Err(Error::TooLong);
    }
    done
}
