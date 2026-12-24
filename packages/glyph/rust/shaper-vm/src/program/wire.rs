//! Numbers shared by the compiler and the loader. A program is a stream of LEB128 numbers, one
//! column after another.

/// Rises with every change of what the compiler writes for any font: see `tests/version.rs`.
pub const VERSION: u32 = 38;
/// How many classes of glyphs there can be that characters are mapped to. They are the first.
pub const MAPPED_CLASSES: usize = 1 << 15;

/// Glyphs a rule can match, the first included.
pub const LONGEST: usize = 64;

// Kinds of operation.
pub const SINGLE: u8 = 0;
pub const ALTERNATE: u8 = 1;
pub const MATCH: u8 = 2;
pub const POSITION: u8 = 3;
pub const PAIR: u8 = 4;
/// Moves a glyph so that a point of it meets one of a glyph before it: see `TO_BASE`.
pub const ATTACH: u8 = 5;
pub const MULTIPLE: u8 = 9;
/// Single substitutions in context, tried from the end of the run.
pub const REVERSE: u8 = 10;
/// Pairs of which the second glyph can be adjusted too.
pub const PAIR_BOTH: u8 = 11;
/// Pairs of glyphs as they are seen, marks left out, that move apart or across the line.
pub const KERN: u8 = 12;
/// An automaton that reads the glyphs of a run and acts on them: see `NEEDS_MARK` and what
/// follows it.
pub const MACHINE: u8 = 13;

// Lanes of numbers that can move with the axes of a font: see `Numbers`.
pub const ADVANCES: usize = 0;
pub const HEIGHTS: usize = 1;
pub const ORIGINS: usize = 2;
pub const FACTS: usize = 3;
pub const CARETS: usize = 4;
pub const VALUES: usize = 5;
pub const POINTS: usize = 6;
pub const BOXES: usize = 7;
pub const LANES: usize = 8;
// What a glyph is attached to, the first word of `ATTACH`.
/// The nearest glyph that is no mark.
pub const TO_BASE: u32 = 0;
/// The part of it that the glyph belongs to.
pub const TO_PART: u32 = 1;
/// The nearest mark. The second word is the set of glyphs looked past.
pub const TO_MARK: u32 = 2;
/// The last glyph, which it follows closely. The second word is whether the later of the two
/// stays on the line.
pub const TO_LAST: u32 = 3;

/// How the tables of an operation are written, by its kind; empty for those the loader puts
/// together itself. Every letter reads something and appends it:
///
/// - `N` a count, which columns after it are as long as, and `M` one that makes them longer;
/// - `w` a number;
/// - `=`, `+` and `~` a column of plain numbers, ascending ones and differences;
/// - `E` the ends of lists, after which columns are as long as all lists together;
/// - `p` and `P` points, and points that may be absent;
/// - `Q` one more than the parts of each base, as a number with where its points end above it.
///
/// Other small letters check that what was read last is below a limit: `g` glyphs, `s` sets, `v`
/// values, `t` what a glyph can be attached to, and those of `SECTIONS`. `*` reads a count and then the rest as often. `{` starts a table
/// with its size, and `a` and `b` go back to the first and third count in it. What is in brackets is
/// a table for each row, elsewhere, and the column says where.
pub const LAYOUTS: [&[u8]; 14] = [
    b"N+=~g",
    b"N+E~g",
    b"",
    b"N+=v",
    b"",
    b"wtws*{NwNa+=pb+QP",
    b"",
    b"",
    b"",
    b"N+E~g",
    b"*{NM=sN+~g",
    b"",
    b"",
    b"",
];

/// Sections in the order they are written, as tables of the same kind: a count and columns as long.
/// With each comes the letter of a limit it sets, to how many rows it has and a number more.
pub const SECTIONS: [(&[u8], u8, u32); 16] = [
    (b"N+", b'n', 0),
    (b"N(N+=)", b'l', 1),
    (b"N==z=z=z=z=l=l(N+=)", b'y', 0),
    (b"N(N+)(N=o(N+f))(N=(N=s))", b'c', 0),
    (b"N(N+)(N=i(N+f))", b'd', 0),
    (b"N=y===c(N==c)=d(N==d)", b'u', 1),
    (b"N======u=u=u", b'n', 0),
    (b"N=", b'n', 0),
    (b"N(Nt=s=j=)", b'n', 0),
    (b"N(N=c)", b'n', 0),
    (b"N(N=d)", b'n', 0),
    (b"N(N=)(N=)(N=)", b'x', LANGUAGE + 1),
    (b"N=(N===)", b'h', 0),
    (b"N==s==h=", b'n', 0),
    (b"N==s=", b'n', 0),
    (b"N=x====", b'n', 0),
];
/// Names of features.
pub const FEATURE_NAMES: usize = 0;
/// Keys and what they stand for.
pub const TABLES: usize = 1;
/// What is asked for, the steps before normalization, once marks are in order,
/// once glyphs have their masks and once they have their places, then tables: what characters start
/// with that Unicode does not split so, or zero for those left whole, and what pairs compose to.
/// Steps and tables are one more than their place. Last, names of features and what is said of each.
pub const STYLES: usize = 2;
/// For a language the places of its features, then operations with what switches them on, and tests:
/// a feature by its place, and sets of glyphs it would replace whatever is around them. Numbers
/// after the last operation are steps, which nothing has to switch on.
pub const SUBSTITUTING: usize = 3;
/// The same without tests, with operations counted from the first that moves glyphs.
pub const PLACING: usize = 4;
/// A style, which of its tags the font lists the script under (see `PARAMETERS`), where positions
/// come from, and for either of the above the default system and those of languages by name.
pub const SETUPS: usize = 5;
/// Its name, what steps are told of it, and setups to the right, to the left and down, one more than
/// their places or zero where the font was compiled without.
pub const SCRIPTS: usize = 6;
/// Whether each of the last operations, those of the legacy kern table, is for lines across.
pub const KERNS: usize = 7;
/// For each operation where it can start: a set of glyphs, one more than the set of those that may
/// follow or zero for any, and whether a deleted glyph starts it too. Those that begin with the
/// glyphs they are for say nothing here.
pub const TRIGGERS: usize = 8;
/// For each of `SUBSTITUTING`, and then of `PLACING`, what stands in for it in each case of the
/// design. Those after the last row have none.
pub const STANDING_IN: usize = 9;
/// Rules for languages, of which the last that fits counts: what one starts with, what it has further
/// on, and the names of its systems, best first. Those that choices go by come first and name none.
pub const LANGUAGES: usize = 11;
/// Flags of a group of passes, and what choices do to them in order: the choice, the flags it
/// keeps and those it adds.
pub const GROUPS: usize = 12;
/// Passes that change glyphs: the operation, the set of glyphs without one of which it does nothing,
/// bits as from `STARTS_GONE` on, and the group whose flags must have one of the bits that follow.
pub const REWRITING: usize = 13;
/// Passes that place glyphs: the same without a group.
pub const MOVING: usize = 14;
/// What a value of a feature asks for, the last one of its tag that starts at the value or below:
/// the tag, that value, its name, how much that grows with the value, and bits of the name that
/// choices share of which only the first counts.
pub const CHOICES: usize = 15;
/// Maps of a machine to glyphs, and to other numbers.
pub const MAPS: [&[u8]; 2] = [b"N(N+~g)", b"N(N+~)"];
/// Its lists of actions.
pub const LISTS: &[u8] = b"N(*wwwN=)";
/// Set in how many glyphs a rule reads after the first when it forms a ligature rather than running
/// other operations.
pub const LIGATE: u16 = 1 << 15;

/// The set of mark glyphs comes first, that of ligature glyphs second, and base glyphs third.
pub const MARKS: usize = 0;
pub const LIGATURES: usize = 1;
pub const BASES: usize = 2;

/// What a glyph of a font without glyph classes is, going by its character: classes repeat for
/// each.
pub const AS_BASE: u32 = 0;
pub const AS_MARK: u32 = 1;
pub const AS_LIGATURE: u32 = 2;

// Which way text of a script runs.
pub const FORWARD: u32 = 0;
pub const BACKWARD: u32 = 1;
/// Whichever way it is asked to.
pub const EITHER: u32 = 2;

// When a feature is on without being asked for, in the low bits of what a style says of it.
pub const ON_REQUEST: u32 = 0;
pub const ALWAYS: u32 = 1;
pub const HORIZONTAL: u32 = 2;
pub const VERTICAL: u32 = 3;
/// Only over ranges the shaper finds.
pub const FOUND: u32 = 4;
pub const LEFT_TO_RIGHT: u32 = 5;
pub const RIGHT_TO_LEFT: u32 = 6;
/// Where a right-to-left character has no mirrored one.
pub const UNMIRRORED: u32 = 7;
/// Whatever a request says: never, and always.
pub const NEVER: u32 = 8;
pub const FORCED: u32 = 9;
/// Only by request, and in lines that run down even when the font has no operations for it.
pub const DOWN_ON_REQUEST: u32 = 10;
/// With the tag of a language, which has no such bit, the name of what the language itself asks for.
/// Zero stands for no language.
pub const LANGUAGE: u32 = 1 << 31;
pub const WHEN: u32 = 15;
/// Its operations stop at a zero-width joiner.
pub const MANUAL: u32 = 16;
/// And their contexts at a zero-width non-joiner.
pub const APART: u32 = 64;
/// Picks among alternates by chance, unless told which.
pub const RANDOM: u32 = 128;
/// Takes part in plans even when the font has no operations for it.
pub const KNOWN: u32 = 32;
/// Its operations look no further than the syllable they start in.
pub const PER_SYLLABLE: u32 = 256;
/// A step keeps it from some of the glyphs.
pub const KEPT_FROM_SOME: u32 = 512;

/// Set with the count of a block's rows where they are summed in double precision.
pub const FINE: u32 = 1;

/// How a column of a block is added: with those right before it first, and not with those after.
pub const JOINS: u32 = 1;
pub const STANDS_ALONE: u32 = 2;

/// What a step makes of cells before it. `CELL_UNDER` is the third of them where the first is less than
/// the second, and else the fourth.
pub const CELL_ADD: u32 = 0;
pub const CELL_MULTIPLY: u32 = 1;
pub const CELL_LEAST: u32 = 2;
pub const CELL_BELOW: u32 = 3;
pub const CELL_NEAREST: u32 = 4;
pub const CELL_SINE: u32 = 5;
pub const CELL_COSINE: u32 = 6;
pub const CELL_TANGENT: u32 = 7;
pub const CELL_UNDER: u32 = 8;

/// What becomes of a number that a cell moves: only the cell is rounded, both are rounded together,
/// or they are added as fractions; or the cell is all of it, rounded, or down or up, or the least or
/// the most of all that say so.
pub const ADDED: u32 = 0;
pub const ROUNDED_TOGETHER: u32 = 1;
pub const FRACTION: u32 = 2;
pub const ANEW: u32 = 3;
pub const ANEW_BELOW: u32 = 4;
pub const ANEW_ABOVE: u32 = 5;
pub const ANEW_LEAST: u32 = 6;
pub const ANEW_MOST: u32 = 7;

/// Operations the font did not come with are done only while this is on.
pub const NEEDED: u32 = 1024;

/// What an operation goes by: a feature by its place; one place for each more to say while it takes
/// part, and again while it does not; then always; and last, this one, which marks an operation the
/// font did not come with.
pub const fn made_up(features: usize) -> usize {
    features * 3 + 1
}

/// Mask bits of glyphs that carry no other feature.
pub const WHOLE: u32 = 1 << 31;

/// The number of a deleted glyph, which keeps its record until the run is done with it.
pub const GONE: u32 = 0xFFFF;

/// The first word of a machine: it moves glyphs, not changes them. `IDLES` can be with it.
pub const MOVES: u32 = 1;

// What an edge of a `MACHINE` does, by its operand: where a list of these starts, or zero. Each
// has four words, itself, a number `a`, a map of glyphs, and a count, and then so many more. A
// place is one among the glyphs written so far. The place an edge starts at is `here`.
/// Leaves the rest out unless a place was marked before, for one, or was not, for zero.
pub const NEEDS: u32 = 1;
/// Marks the place the edge started at.
pub const MARK: u32 = 2;
/// Ends the marked range after this glyph.
pub const CLOSE: u32 = 3;
/// Remembers the place, by `a`: `ONCE`, `AMONG_FEW` or neither. Of many the last are known.
pub const PUSH: u32 = 4;
// Those from here on change glyphs.
/// Turns parts of the marked range around, if it has `a` glyphs. Pairs of words say which: where a
/// part starts and ends, doubled, and one more for a place counted back from the end.
pub const FLIP: u32 = 5;
/// What the map has for a glyph, the marked one or this one by `a`, replaces it.
pub const REPLACE: u32 = 6;
/// Writes glyphs beside another; `a` has the bits below.
pub const PUT_IN: u32 = 7;
/// Takes places back and adds up what maps say of the glyphs there: maps doubled, and one more
/// where a sum ends. There the glyph becomes what the map has for the sum, and those remembered
/// after it are deleted. With `a` the list falls short, and takes one more place back.
pub const FOLD: u32 = 8;
/// Places a transducer remembers, and the most that `FOLD` takes back.
pub const PLACES: usize = 64;
// Those from here on move glyphs.
/// Goes back from the last place and moves the glyphs there. With more than `a` places they are all
/// forgotten instead. Distances are doubled, and one more for one that ends the list where there is
/// a glyph. Places are forgotten, but with `KEEPS` it goes around the last eight, which start out
/// full of the first of all.
pub const SHIFT: u32 = 9;
/// Attaches the glyph to the marked one: how far from it, both ways, and maps of points of the
/// marked one and of this one that are to meet. A glyph without a point has it at the origin.
pub const HANG: u32 = 10;

/// However often it stays.
pub const ONCE: u32 = 1;
/// Or forgets all where there are eight.
pub const AMONG_FEW: u32 = 2;
pub const KEEPS: u32 = u32::MAX;
/// A distance across the line that puts a glyph back on it.
pub const BACK: i32 = -0x8000;

// The first word of `KERN` and `MACHINE`.
/// Glyphs move across the line.
pub const CROSSES: u32 = 1;
/// Pairs are marked as other rules are, whether or not they are neighbours.
pub const MARKS_ALL: u32 = 2;
/// A machine that runs whether or not the feature for it is on.
pub const UNASKED: u32 = 4;
/// The reference leaves a machine out where there is no glyph of the set from here on, nor, with
/// the next bit, a deleted one.
pub const IDLES: u32 = 8;
pub const DOES_GONE: u32 = 16;
pub const DOES_SHIFT: u32 = 8;

// What a pass says of itself.
/// It is worth running for a deleted glyph.
pub const STARTS_GONE: u32 = 1;
pub const ACROSS: u32 = 2;
pub const DOWN: u32 = 4;
/// It reads text that runs forward from its end, and text that runs backward.
pub const TURNED_FORWARD: u32 = 8;
pub const TURNED_BACKWARD: u32 = 16;
/// It runs for the glyphs there are, and not for those there were before other passes.
pub const LOOKS_AGAIN: u32 = 32;

pub const AT_MARK: u32 = 1;
/// Before the glyph rather than after it.
pub const BEFORE: u32 = 2;

// What a program says of vertical text.
pub const HAS_VERTICAL: u32 = 1;
/// How far the pen moves for each glyph, which otherwise is as far as the line is high.
pub const LISTS_HEIGHTS: u32 = 2;
/// Where each glyph starts above the baseline. Glyphs are otherwise centered by their boxes.
pub const LISTS_ORIGINS: u32 = 4;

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

/// How a character that is looked past joins; see `record::JOINING`.
pub const JOINS_THROUGH: u32 = 6;

// What a font's kern table is, whatever of it became operations.
pub const HAS_KERN: u32 = 1;
/// Some subtable is a machine, and then marks keep their advances.
pub const HAS_KERN_STATES: u32 = 2;
/// Some subtable moves glyphs across the line, and then marks are left where they are.
pub const HAS_KERN_CROSS: u32 = 4;
/// The font has passes that place glyphs, and they stand in for the table.
pub const HAS_PLACING: u32 = 8;

// Where positions come from.
pub const FROM_NOWHERE: u32 = 0;
pub const FROM_LOOKUPS: u32 = 1;
pub const FROM_PASSES: u32 = 2;
/// Added where passes substitute glyphs.
pub const REWRITES: u32 = 4;

// Instructions of steps. A word that names a value is a register doubled, or a number in zigzag
// form doubled and one more. Places to go count words from the start of the step.
pub const END: u32 = 0;
pub const JUMP: u32 = 1;
/// A register and a number too long for a word that names a value.
pub const LOAD: u32 = 2;
pub const MOVE: u32 = 3;
/// A register, a field and a place.
pub const GET: u32 = 4;
/// A field, a place and a value.
pub const PUT: u32 = 5;
// A register and two values.
pub const ADD: u32 = 6;
pub const SUBTRACT: u32 = 7;
pub const MULTIPLY: u32 = 8;
/// Rounded towards zero, and zero for a divisor of zero.
pub const DIVIDE: u32 = 9;
pub const AND: u32 = 10;
pub const OR: u32 = 11;
pub const SHIFT_LEFT: u32 = 12;
pub const SHIFT_RIGHT: u32 = 13;
pub const MIN: u32 = 14;
pub const MAX: u32 = 15;
/// The first value without the bits of the second.
pub const WITHOUT: u32 = 16;
// Two values and where to go.
pub const IF_EQUAL: u32 = 17;
pub const IF_OTHER: u32 = 18;
pub const IF_LESS: u32 = 19;
pub const IF_AT_MOST: u32 = 20;
// A value, the two halves of a set, and where to go.
pub const IF_IN: u32 = 21;
pub const IF_OUT: u32 = 22;
/// A register, a range, a field, a test and its two operands. Finds the first place that passes,
/// or the end of the range.
pub const FIRST: u32 = 23;
/// The same for the last, or the place before the range.
pub const LAST: u32 = 24;
// Ranges of places, and for the fourth how far to rotate to the left.
pub const MERGE: u32 = 25;
pub const MERGE_GRAPHEME: u32 = 26;
pub const UNSAFE_TO_BREAK: u32 = 27;
pub const ROTATE: u32 = 28;
pub const TURN: u32 = 29;
/// Where to, the place to copy, and the character.
pub const INSERT: u32 = 30;
pub const REMOVE: u32 = 31;
/// Gives every record what a table says of its character: a category and above it a position.
/// Where there is no table of that number, the category is how the character joins.
pub const CLASSIFY: u32 = 32;
/// Runs an automaton over the categories: its number, and the categories before and after the
/// run or less than zero.
pub const SCAN: u32 = 33;
/// A number of features by name: a record at position `n` gets the `n`th, counted from one.
pub const SELECT: u32 = 34;
/// Drops categories, positions and syllables.
pub const FORGET: u32 = 35;
/// A register and a feature by name: its lowest mask bit.
pub const MASK: u32 = 36;
/// The same, then three glyphs or less than zero: whether the feature would replace them.
pub const WOULD: u32 = 37;
/// A register, a table and a key: what the table says, or less than zero.
pub const LOOKUP: u32 = 38;
// A register and a character: its glyph or less than zero, and that glyph's advance.
pub const GLYPH_OF: u32 = 39;
pub const ADVANCE_OF: u32 = 40;
/// A register, the side of the run and how far from it: the character there, or less than zero.
pub const AROUND: u32 = 41;
/// A register and a character: its properties.
pub const PROPERTIES: u32 = 42;
/// A range of places whose outcome could be another one with other text around it.
pub const UNSAFE_TO_CONCAT: u32 = 43;
/// A register, a place, a table and a value: the first place from there on for whose character and
/// the next that is not ignored the table has the value, or the glyph count. A key is the low half
/// of one character above that of the other, with the top bit set where both are of plane 1.
pub const PAIRED: u32 = 44;
/// A range, a field, an instruction with two values, and a value: does the instruction to the field
/// of every record there and the value.
pub const EACH: u32 = 45;
/// A record, and how many more of it there are to be after it, 255 at most.
pub const REPEAT: u32 = 46;

/// What the words of each instruction are: `r`egister, `v`alue, `f`ield, feature `n`ame, `t`est,
/// number of a `c`lass table, `a`utomaton or `l`ookup table, place to `g`o, number as `i`t is,
/// `s`everal names after their count, and `o`ne of the instructions with two values.
pub const SHAPES: [&[u8]; 47] = [
    b"", b"g", b"ri", b"rv", b"rfv", b"fvv", b"rvv", b"rvv", b"rvv", b"rvv", b"rvv", b"rvv",
    b"rvv", b"rvv", b"rvv", b"rvv", b"rvv", b"vvg", b"vvg", b"vvg", b"vvg", b"vvvg", b"vvvg",
    b"rvvftvv", b"rvvftvv", b"vv", b"vv", b"vv", b"vvv", b"vv", b"vvv", b"vv", b"c", b"avv", b"s",
    b"", b"rn", b"rnvvv", b"rlv", b"rv", b"rv", b"rvv", b"rv", b"vv", b"rvlv", b"vvfov", b"vv",
];

pub const FIND_IN: u32 = 0;
pub const FIND_OUT: u32 = 1;
pub const FIND_EQUAL: u32 = 2;
pub const FIND_OTHER: u32 = 3;
pub const FIND_BITS: u32 = 4;
pub const TESTS: u32 = 5;

// Fields of a record, the first ones the bytes of its side in order.
pub const SYLLABLE: u32 = 0;
pub const CATEGORY: u32 = 1;
pub const POSITION_IN: u32 = 2;
/// A number steps use as they like.
pub const ORIGIN: u32 = 3;
/// The category of what is not a ligature, else less than zero.
pub const STILL: u32 = 4;
/// What the automaton called its syllable.
pub const SYLLABLE_TYPE: u32 = 5;
pub const CHARACTER: u32 = 6;
pub const FEATURES: u32 = 7;
pub const PROPS: u32 = 8;
pub const GLYPH: u32 = 9;
/// The part of a ligature it belongs to.
pub const PART: u32 = 10;
/// The class marks are ordered by.
pub const ORDER: u32 = 11;
/// How far the pen moves for the glyph of a record, how far for the record itself, and how far it is
/// drawn from the pen. The last two are for steps that run once glyphs have places.
pub const WIDTH: u32 = 12;
pub const ADVANCE: u32 = 13;
pub const OFFSET: u32 = 14;
pub const FIELDS: u32 = 15;

/// A flag steps see beside those of the buffer: clusters are never merged, and what would have been
/// is only unsafe to break.
pub const KEEPS_CLUSTERS: u32 = 1 << 31;
/// Another: the run is turned around once it is done.
pub const TURNS_AROUND: u32 = 1 << 30;
/// Another: features that are on for the whole text have bits other than the one they share.
pub const SETS_MORE: u32 = 1 << 29;
/// Another: the text runs against its script, and its graphemes are in the order they are read.
pub const TURNED: u32 = 1 << 28;

pub const REGISTERS: usize = 64;
/// Registers after those for the glyph count and the buffer's flags: which of its tags the font
/// lists the script under, then what the library says of the script.
pub const PARAMETERS: usize = 4;
pub const FIRST_FREE: u32 = 3 + PARAMETERS as u32;

// Automata: see `automaton`. State zero is where nothing goes on.
pub const START: u32 = 1;
/// The class of symbols that are looked past.
pub const PAST: u32 = 255;

// Flags of edges. An edge `SCAN` takes has two labels for its operand: in the low byte that of
// this record, and above it that of the last one, zero for none. Labels go to the records'
// positions.
/// Reads the same symbol again.
pub const STAY: u32 = 1;
/// The line cannot be broken before this record without changing the outcome.
pub const CUTS: u32 = 2;
/// A syllable may end with this record, and its type is the operand. The longest is taken when the
/// text cannot go on, and the automaton starts over after it.
pub const ACCEPTS: u32 = 4;
/// This record changed the last one, so the two belong together.
pub const LINKS: u32 = 8;
/// The last record could still have been changed, or a syllable that ends here gone on.
pub const WAITS: u32 = 16;
/// This record could have been changed by one before, or belonged to a syllable before.
pub const REACHES: u32 = 32;

// Bits of what a style asks for.
/// Characters with glyphs are split all the same: those without marks, and those with.
pub const SPLITS_ALONE: u32 = 1;
pub const SPLITS_MARKED: u32 = 2;
pub const COMPOSES: u32 = 4;
/// A mark takes no other mark in.
pub const KEEPS_MARKS_APART: u32 = 8;
/// Own compositions count only without a `mark` feature.
pub const UNLESS_ANCHORED: u32 = 16;
/// Marks lose their advances before glyphs are positioned, or after.
pub const FLATTENS_EARLY: u32 = 32;
pub const FLATTENS_LATE: u32 = 64;
/// Marks and pairs are positioned without the font's help.
pub const FALLS_BACK: u32 = 128;
/// Text without special characters needs nothing but its glyphs.
pub const IS_PLAIN: u32 = 256;
