//! Shapes text with a font compiled to a flat table of words.
//!
//! The compiler (feature `compiler`) reads a font once and writes its character map, metrics,
//! glyph classes and layout rules as `u16` words. The VM executes those words over the same
//! buffer algorithms as HarfRust, from which the text-side code in `vm` is derived (see LICENSE),
//! and produces the same glyphs, clusters, positions and flags. It links no font parser.

#![cfg_attr(not(any(test, feature = "compiler")), no_std)]

extern crate alloc;

#[cfg(feature = "compiler")]
pub mod compiler;
pub mod format;
pub mod program;
// The port that leaves this crate is not linted until then.
#[allow(warnings, clippy::all)]
mod shape;
mod types;
#[allow(warnings, clippy::all)]
mod vm;

pub use shape::{shape, Buffer, Glyphs, Lanes};
pub use types::{GlyphId, Tag};
pub use vm::common::{script, Direction, Feature, Language, Script};
pub use vm::face::{hb_font_t as Font, HostExtents};
#[cfg(feature = "variations")]
pub use vm::instance::Instance;
pub use vm::ot_shape_plan::hb_ot_shape_plan_t as Plan;
pub use vm::unicode::{decompose, CharExt};

bitflags::bitflags! {
    /// Flags for buffers.
    #[derive(Default, Debug, Clone, Copy)]
    pub struct BufferFlags: u32 {
        /// Indicates that special handling of the beginning of text paragraph can be applied to this buffer. Should usually be set, unless you are passing to the buffer only part of the text without the full context.
        const BEGINNING_OF_TEXT             = 0x0000_0001;
        /// Indicates that special handling of the end of text paragraph can be applied to this buffer, similar to [`BufferFlags::BEGINNING_OF_TEXT`].
        const END_OF_TEXT                   = 0x0000_0002;
        /// Indicates that characters with `Default_Ignorable` Unicode property should use the corresponding glyph from the font, instead of hiding them (done by replacing them with the space glyph and zeroing the advance width.) This flag takes precedence over [`BufferFlags::REMOVE_DEFAULT_IGNORABLES`].
        const PRESERVE_DEFAULT_IGNORABLES   = 0x0000_0004;
        /// Indicates that characters with `Default_Ignorable` Unicode property should be removed from glyph string instead of hiding them (done by replacing them with the space glyph and zeroing the advance width.) [`BufferFlags::PRESERVE_DEFAULT_IGNORABLES`] takes precedence over this flag.
        const REMOVE_DEFAULT_IGNORABLES     = 0x0000_0008;
        /// Indicates that a dotted circle should not be inserted in the rendering of incorrect character sequences (such as `<0905 093E>`).
        const DO_NOT_INSERT_DOTTED_CIRCLE   = 0x0000_0010;
        /// Indicates that the shape() call and its variants should perform various verification processes on the results of the shaping operation on the buffer. If the verification fails, then either a buffer message is sent, if a message handler is installed on the buffer, or a message is written to standard error. In either case, the shaping result might be modified to show the failed output.
        const VERIFY                        = 0x0000_0020;
        /// Indicates that the `UNSAFE_TO_CONCAT` glyph-flag should be produced by the shaper. By default it will not be produced since it incurs a cost.
        const PRODUCE_UNSAFE_TO_CONCAT      = 0x0000_0040;
        /// Indicates that the `SAFE_TO_INSERT_TATWEEL` glyph-flag should be produced by the shaper. By default it will not be produced.
        const PRODUCE_SAFE_TO_INSERT_TATWEEL      = 0x0000_0080;
        /// pmndrs/glyph fork addition (see GLYPH-FORK.md). Indicates that the
        /// `UNSAFE_TO_CONCAT_BEYOND_PAIRS` glyph-flag should be produced with `UNSAFE_TO_CONCAT`.
        /// It shares a bit with `SAFE_TO_INSERT_TATWEEL` and is not produced with it.
        const PRODUCE_UNSAFE_TO_CONCAT_BEYOND_PAIRS = 0x0000_0100;
        /// All currently defined flags
        const DEFINED = 0x0000_01FF;
    }
}

/// A cluster level.
#[allow(missing_docs)]
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum BufferClusterLevel {
    MonotoneGraphemes,
    MonotoneCharacters,
    Characters,
    Graphemes,
}

impl BufferClusterLevel {
    #[inline]
    fn new(level: u32) -> Self {
        match level {
            0 => Self::MonotoneGraphemes,
            1 => Self::MonotoneCharacters,
            2 => Self::Characters,
            3 => Self::Graphemes,
            _ => Self::MonotoneGraphemes,
        }
    }
    #[inline]
    fn is_monotone(self) -> bool {
        matches!(self, Self::MonotoneGraphemes | Self::MonotoneCharacters)
    }
    #[inline]
    fn is_graphemes(self) -> bool {
        matches!(self, Self::MonotoneGraphemes | Self::Graphemes)
    }
    #[inline]
    #[allow(dead_code)]
    fn _is_characters(self) -> bool {
        matches!(self, Self::MonotoneCharacters | Self::Characters)
    }
}

impl Default for BufferClusterLevel {
    #[inline]
    fn default() -> Self {
        BufferClusterLevel::MonotoneGraphemes
    }
}
