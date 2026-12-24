//! The compiled font format. Every value is a little-endian `u16` word; `d` offsets and other
//! 32-bit values are two words, low word first, and offsets count words from the start.
//!
//! The VM reads through `Font::w`, which returns zero past the end, so a damaged file can shape
//! wrongly but cannot read out of bounds. Offset zero always means "absent".

pub const MAGIC: u16 = 0x4756;
pub const VERSION: u16 = 1;

/// Header words.
pub const H_FLAGS: usize = 2;
pub const H_UPEM: usize = 3;
pub const H_NUM_GLYPHS: usize = 4;
pub const H_ASCENT: usize = 5;
pub const H_DESCENT: usize = 6;
pub const H_LEN: usize = 8;
pub const H_SECTIONS: usize = 10;

/// Section indices, one `d` offset each from `H_SECTIONS`.
pub const S_ADVANCES: usize = 0;
pub const S_CMAP: usize = 1;
pub const S_UVS: usize = 2;
pub const S_GDEF: usize = 3;
pub const S_ANCHORS: usize = 4;
pub const S_GSUB: usize = 5;
pub const S_GPOS: usize = 6;
pub const S_KERN: usize = 7;
pub const S_EXTENTS: usize = 8;
pub const S_VERTICAL: usize = 9;
pub const S_VAR: usize = 10;
pub const S_HVAR: usize = 11;
pub const S_AAT: usize = 12;
pub const SECTION_COUNT: usize = 16;
pub const HEADER_WORDS: usize = H_SECTIONS + SECTION_COUNT * 2;

pub const F_GLYPH_CLASSES: u16 = 1;
pub const F_GSUB: u16 = 2;
pub const F_GPOS: u16 = 4;
pub const F_KERN: u16 = 8;
pub const F_KERN_MACHINE: u16 = 16;
pub const F_KERN_CROSS: u16 = 32;

/// `map` result for a glyph the map does not hold.
pub const MISS: u16 = 0xFFFF;

/// Glyph map kinds (first word of a map).
/// `EMPTY`
pub const M_EMPTY: u16 = 0;
/// `DENSE8 first len bytes…`, 0xFF is a miss.
pub const M_DENSE8: u16 = 1;
/// `DENSE16 first len words…`
pub const M_DENSE16: u16 = 2;
/// `CONST n starts[n] lasts[n] values[n]`
pub const M_CONST: u16 = 3;
/// `STEP n starts[n] lasts[n] values[n]`, value plus the distance from the start.
pub const M_STEP: u16 = 4;
/// `LIST n glyphs[n]`, value is the position.
pub const M_LIST: u16 = 5;
/// `BITS first len words…`, value is zero.
pub const M_BITS: u16 = 6;

/// Lookup record: props d, reverse, digest 12 words, dispatch map d, lists d. The map gives
/// the number of a list; the lists start with where each is, a d counted from there.
pub const L_REVERSE: usize = 2;
pub const L_DIGEST: usize = 3;
pub const L_DISPATCH: usize = 15;
pub const L_LISTS: usize = 17;
pub const LOOKUP_WORDS: usize = 19;

/// Subtable opcodes (first word of a subtable).
/// `op delta`
pub const OP_SINGLE_DELTA: u16 = 1;
/// `op map d`
pub const OP_SINGLE_MAP: u16 = 2;
/// `op map d, sequence offsets d…`; sequence is `n glyphs[n]`.
pub const OP_MULTIPLE: u16 = 3;
pub const OP_ALTERNATE: u16 = 4;
/// `op map d, seconds digest 12 words, set offsets d…`; set is `n (glyph count comps[count])…`.
pub const OP_LIGATURE: u16 = 5;
/// `op mode, set map d, input d, backtrack d, lookahead d, set offsets d…`; set is `n rules…`.
pub const OP_CONTEXT: u16 = 6;
pub const OP_CHAIN: u16 = 7;
/// `op substitution map d, backtrack n, lookahead n, coverage maps d…`
pub const OP_REVERSE: u16 = 8;
/// `op format, map d, records…`
pub const OP_SINGLE_POS: u16 = 9;
/// `op format1 format2 has2, map d, set offsets d…`; set is `n seconds[n] records…`.
pub const OP_PAIR_GLYPH: u16 = 10;
/// `op format1 format2 has2, row map d, column map d, columns, records…`
pub const OP_PAIR_CLASS: u16 = 11;
/// `op map d, (entry exit)…`
pub const OP_CURSIVE: u16 = 12;
/// `op mark map d, base map d, classes, marks d, bases d`; mark is `class anchor`.
pub const OP_MARK_BASE: u16 = 13;
pub const OP_MARK_MARK: u16 = 14;
/// As above; bases d points at ligature offsets d…, each `components anchors…`.
pub const OP_MARK_LIG: u16 = 15;

/// Condition count of a feature variation that never applies.
pub const NEVER: u16 = 0xFFFF;

/// Context matching modes.
pub const MODE_GLYPH: u16 = 0;
pub const MODE_CLASS: u16 = 1;
pub const MODE_COVERAGE: u16 = 2;

/// Value columns: x placement, y placement, x advance, y advance, then a delta index for each.
pub const V_XP: u16 = 1;
pub const V_YP: u16 = 2;
pub const V_XA: u16 = 4;
pub const V_YA: u16 = 8;
pub const V_VAR: u16 = 0xF0;

/// Marks a delta row whose deltas take two words.
pub const ROW_WIDE: u16 = 0x8000;

/// Legacy kern subtable flags and kinds.
pub const KERN_HORIZONTAL: u16 = 1;
pub const KERN_CROSS_STREAM: u16 = 2;
pub const KERN_PAIRS: u16 = 0;
pub const KERN_MATRIX: u16 = 1;
pub const KERN_MACHINE: u16 = 2;
/// Entry flags of a compiled kern state machine.
pub const KERN_ENTRY_INVALID: u16 = 1;
/// Breaking before the glyph this entry consumes does not change the result.
pub const KERN_ENTRY_SAFE: u16 = 2;
pub const KERN_ENTRY_PUSH: u16 = 4;
pub const KERN_ENTRY_STAY: u16 = 8;
pub const KERN_ENTRY_VALUES: u16 = 16;
