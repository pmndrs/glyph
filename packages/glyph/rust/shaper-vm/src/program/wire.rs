//! Numbers shared by the compiler and the loader. A program is a stream of LEB128 numbers, one
//! column after another.

pub const VERSION: u32 = 4;

// Kinds of operation.
pub const SINGLE: u8 = 0;
pub const ALTERNATE: u8 = 1;
pub const MATCH: u8 = 2;
pub const POSITION: u8 = 3;
pub const PAIR: u8 = 4;
pub const MARK_BASE: u8 = 5;
pub const MARK_MARK: u8 = 6;
pub const MARK_LIGATURE: u8 = 7;
pub const CURSIVE: u8 = 8;
pub const MULTIPLE: u8 = 9;
/// Single substitutions in context, tried from the end of the run.
pub const REVERSE: u8 = 10;
/// Pairs of which the second glyph can be adjusted too.
pub const PAIR_BOTH: u8 = 11;
/// Subtables of the legacy kern table: pairs, and a machine over states.
pub const KERN: u8 = 12;
pub const KERN_STATES: u8 = 13;

/// Set in a rule's action when it forms a ligature rather than running other operations.
pub const LIGATE: u32 = 1 << 31;

/// The set of mark glyphs comes first, that of ligature glyphs second, and base glyphs third.
pub const MARKS: usize = 0;
pub const LIGATURES: usize = 1;
pub const BASES: usize = 2;

/// What a glyph of a font without glyph classes is, going by its character: classes repeat for
/// each.
pub const AS_BASE: u32 = 0;
pub const AS_MARK: u32 = 1;
pub const AS_LIGATURE: u32 = 2;

// Which way text of a style runs.
pub const FORWARD: u32 = 0;
pub const BACKWARD: u32 = 1;
/// Whichever way it is asked to.
pub const EITHER: u32 = 2;

// When a feature is on without being asked for, in the low bits of what a style says of it.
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
pub const WHEN: u8 = 7;
/// Its operations stop at a zero-width joiner.
pub const MANUAL: u8 = 8;
/// And their contexts at a zero-width non-joiner.
pub const APART: u8 = 32;
/// Picks among alternates by chance, unless told which.
pub const RANDOM: u8 = 64;
/// Takes part in plans even when the font has no operations for it.
pub const KNOWN: u8 = 16;

// Entries of a kern machine.
/// The entry does nothing and ends the text.
pub const ENTRY_INVALID: u32 = 1;
/// A line can break before the glyph without changing the outcome.
pub const ENTRY_SAFE: u32 = 2;
pub const ENTRY_PUSH: u32 = 4;
/// Looks at the same glyph again.
pub const ENTRY_STAY: u32 = 8;
pub const ENTRY_VALUES: u32 = 16;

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

/// Kinds of letter in a joining table: alone, joining the next one, the last one or both, alaph,
/// and dalath with rish. One more kind is looked past.
pub const KINDS_OF_LETTER: usize = 6;
pub const JOINS_THROUGH: u32 = 6;

// What a font's kern table is, whatever of it became operations.
pub const HAS_KERN: u32 = 1;
/// Some subtable is a machine, and then marks keep their advances.
pub const HAS_KERN_STATES: u32 = 2;
