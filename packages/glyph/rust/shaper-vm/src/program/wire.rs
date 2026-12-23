//! Numbers shared by the compiler and the loader. A program is a stream of LEB128 numbers, one
//! column after another.

pub const VERSION: u32 = 1;

// Kinds of operation.
pub const SINGLE: u8 = 0;
pub const ALTERNATE: u8 = 1;
pub const MATCH: u8 = 2;
pub const POSITION: u8 = 3;
pub const PAIR: u8 = 4;
pub const MARK_BASE: u8 = 5;
pub const MARK_MARK: u8 = 6;

/// Set in a rule's action when it forms a ligature rather than running other operations.
pub const LIGATE: u32 = 1 << 31;

/// The set of mark glyphs comes first, that of ligature glyphs second, and base glyphs third.
pub const MARKS: usize = 0;
pub const LIGATURES: usize = 1;
pub const BASES: usize = 2;

// When a feature is on without being asked for.
pub const ON_REQUEST: u8 = 0;
pub const ALWAYS: u8 = 1;
pub const HORIZONTAL: u8 = 2;
pub const VERTICAL: u8 = 3;
/// Only over ranges the shaper finds.
pub const FOUND: u8 = 4;
pub const LEFT_TO_RIGHT: u8 = 5;
pub const RIGHT_TO_LEFT: u8 = 6;
/// Where a right-to-left character has no mirrored one.
pub const UNMIRRORED: u8 = 7;

/// How a rule's failed attempts mark the glyphs they examined.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    /// Tried on its own: only a failed lookahead or backtrack marks.
    Chain = 0,
    /// In a set of more than four: the next two glyphs are compared first and mark on failure.
    ChainFiltered = 1,
    /// An unchained rule of coverages: every failure marks.
    Coverage = 2,
    /// An unchained rule of glyphs or classes, always filtered.
    Context = 3,
    /// A ligature tried on its own.
    Ligature = 4,
    /// One of several: the next glyph marks only when some ligature could continue with it.
    LigatureFiltered = 5,
}
