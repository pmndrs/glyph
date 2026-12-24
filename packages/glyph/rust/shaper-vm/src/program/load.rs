//! Unpacks a program into the tables the machine indexes.

use super::automaton::{Automaton, Transducer};
use super::design::{self, Design, Numbers, NO_BOX};
use super::record::Glyph;
use super::unicode::steers;
use super::wire::*;
use super::Error;
use alloc::sync::Arc;
use alloc::vec;
use alloc::vec::Vec;
use core::mem::take;
use pmndrs_glyph_unicode::{unicode, Unicode};

/// Reads LEB128 numbers in the shapes the compiler writes. `short` is set by reading past the end,
/// and by numbers that say something impossible.
pub(super) struct Reader<'a> {
    pub bytes: &'a [u8],
    pub short: bool,
    /// Words that tables larger than what they are read from may still take.
    room: usize,
}

impl<'a> Reader<'a> {
    pub fn new(bytes: &'a [u8]) -> Self {
        Self {
            bytes,
            short: false,
            room: bytes.len().saturating_mul(64).saturating_add(1 << 20),
        }
    }

    // Loading is rare and its code is shipped, so nothing here is inlined.
    #[inline(never)]
    pub fn num(&mut self) -> u32 {
        let (mut value, mut shift) = (0, 0);
        while let Some((byte, rest)) = self.bytes.split_first() {
            self.bytes = rest;
            value |= (*byte as u32 & 127) << (shift & 31);
            shift += 7;
            if *byte < 128 {
                return value;
            }
        }
        self.short = true;
        0
    }
    /// A length, bounded by what is left: every entry takes a byte at least.
    #[inline(never)]
    pub fn count(&mut self) -> usize {
        let n = self.num() as usize;
        self.short |= n > self.bytes.len();
        if self.short {
            0
        } else {
            n
        }
    }
    /// Room for a table of so many rows and columns.
    #[inline(never)]
    pub fn table(&mut self, rows: usize, columns: usize) -> Option<usize> {
        let words = rows.checked_mul(columns)?;
        self.room = self.room.checked_sub(words)?;
        Some(words)
    }
    /// Notes whether what was read is possible.
    fn check(&mut self, is_sound: bool) {
        self.short |= !is_sound;
    }
    /// A number that has to be less than a limit.
    #[inline(never)]
    fn below(&mut self, limit: usize) -> u32 {
        let n = self.num();
        self.check((n as usize) < limit);
        n
    }
    /// A column of them.
    #[inline(never)]
    fn all_below(&mut self, n: usize, limit: usize) -> Vec<u32> {
        let all = self.all(n);
        self.check(all.iter().all(|n| (*n as usize) < limit));
        all
    }
    pub fn signed(&mut self) -> i32 {
        let v = self.num();
        (v >> 1) as i32 ^ -((v & 1) as i32)
    }
    /// Appends a column of numbers.
    #[inline(never)]
    pub fn column(&mut self, n: usize, shape: Shape, to: &mut Vec<u32>) {
        let mut last = 0u32;
        if n > self.bytes.len() {
            self.short = true;
            return;
        }
        to.reserve(n);
        for _ in 0..n {
            let value = self.small();
            last = match shape {
                Shape::Plain => value,
                Shape::Ascending => {
                    self.short |= last.checked_add(value).is_none();
                    last.wrapping_add(value)
                }
                Shape::Deltas => last.wrapping_add(value >> 1 ^ (value & 1).wrapping_neg()),
            };
            to.push(last);
        }
    }
    #[inline(never)]
    pub fn read(&mut self, n: usize, shape: Shape) -> Vec<u32> {
        let mut column = Vec::new();
        self.column(n, shape, &mut column);
        column
    }
    /// Appends a table written as `LAYOUTS` or `SECTIONS` say to `own`, and those inside of it to
    /// `code`, and checks them against limits by letter.
    pub fn tables(
        &mut self,
        mut layout: &[u8],
        limits: &Limits,
        may_delete: bool,
        own: &mut Vec<u32>,
        code: &mut Vec<u32>,
        all: &mut Vec<[i32; 2]>,
    ) -> Option<()> {
        // The column's length, where the last one starts, and where the table does.
        let (mut n, mut last, mut head) = (0, own.len(), None);
        // Points before those of the table.
        let mut before = 0;
        while let Some((what, rest)) = layout.split_first() {
            layout = rest;
            let from = own.len();
            let mut limit = None;
            match what {
                b'N' | b'M' => {
                    let count = self.count();
                    n = if *what == b'N' { count } else { n + count };
                    own.push(count as u32);
                }
                b'w' => own.push(self.num()),
                b'=' => self.column(n, Shape::Plain, own),
                b'+' => self.column(n, Shape::Ascending, own),
                b'~' => self.column(n, Shape::Deltas, own),
                b'E' => {
                    let ends = self.ascending(n);
                    n = ends.last().map_or(0, |end| *end as usize);
                    own.extend(ends.into_iter().flat_map(halves));
                }
                b'p' => own.extend(pairs(self, n, all).map(|point| point - before)),
                b'P' => points(self, n, all, before, own),
                b'Q' => {
                    self.column(n, Shape::Plain, own);
                    let classes = own[head? + 5] as usize;
                    n = 0;
                    for base in from..own.len() {
                        let parts = own[base] as usize;
                        n += parts.saturating_sub(1).checked_mul(classes)?;
                        own.push(n as u32);
                    }
                }
                b'{' => {
                    head = Some(from);
                    before = all.len() as u32 - 1;
                    own.extend([0; 2].into_iter().chain(halves(before)));
                }
                b'a' => n = own[head? + 4] as usize,
                b'b' => n = own[head? + 6] as usize,
                b'*' => {
                    let count = self.count();
                    own.push(count as u32);
                    for _ in 0..count {
                        self.tables(layout, limits, may_delete, own, code, all)?;
                    }
                    break;
                }
                b'(' => {
                    let mut table = Vec::new();
                    for _ in 0..n {
                        self.tables(layout, limits, may_delete, &mut table, code, all)?;
                        own.push(code.len() as u32);
                        code.append(&mut table);
                    }
                    let mut open = 1;
                    while open > 0 {
                        let (what, rest) = layout.split_first()?;
                        open = open + (*what == b'(') as u32 - (*what == b')') as u32;
                        layout = rest;
                    }
                }
                b')' => break,
                letter => limit = limits.get((letter - b'a') as usize),
            }
            if self.short {
                return None;
            }
            if let Some(limit) = limit {
                let is_known = |v: &u32| v < limit || may_delete && *v == GONE;
                self.check(own[last..].iter().all(is_known));
            }
            last = from;
        }
        if let Some(head) = head {
            let size = halves((own.len() - head) as u32);
            own[head..head + 2].copy_from_slice(&size);
        }
        Some(())
    }
    pub fn all(&mut self, n: usize) -> Vec<u32> {
        self.read(n, Shape::Plain)
    }
    pub fn ascending(&mut self, n: usize) -> Vec<u32> {
        self.read(n, Shape::Ascending)
    }
    pub fn deltas(&mut self, n: usize) -> Vec<u32> {
        self.read(n, Shape::Deltas)
    }
    /// The same for numbers with a sign.
    pub fn lane(&mut self, n: usize) -> Vec<i32> {
        self.deltas(n).into_iter().map(|v| v as i32).collect()
    }
    /// A number, most of which take one byte.
    #[inline(always)]
    pub fn small(&mut self) -> u32 {
        match self.bytes.split_first() {
            Some((byte, rest)) if *byte < 128 => {
                self.bytes = rest;
                *byte as u32
            }
            _ => self.num(),
        }
    }
    /// Fractions: the length of whole numbers, or zero and the bits of those that are not all
    /// whole. The first is whether they are whole.
    pub fn fractions(&mut self, n: usize) -> Option<(bool, Self)> {
        let length = self.num() as usize;
        let size = if length == 0 {
            n.checked_mul(4)?
        } else {
            length
        };
        let (column, rest) = self.bytes.split_at_checked(size)?;
        self.bytes = rest;
        Some((length != 0, Self::new(column)))
    }
    /// Runs of characters: starts as gaps from the end before, lengths, and values.
    #[inline(never)]
    pub fn runs(&mut self) -> Runs {
        let n = self.count();
        let [gaps, lengths, values] = [0; 3].map(|_| self.all(n));
        let mut end = 0u32;
        let run = |((gap, length), value)| {
            let first = end.wrapping_add(gap);
            end = first.wrapping_add(length);
            Range {
                first,
                last: end,
                value,
            }
        };
        Runs(gaps.into_iter().zip(lengths).zip(values).map(run).collect())
    }
}

/// How the numbers of a column relate to the ones written.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Shape {
    Plain,
    Ascending,
    /// Signed differences.
    Deltas,
}

/// Characters `first..=last` and what they share.
struct Range {
    first: u32,
    last: u32,
    value: u32,
}

#[derive(Default)]
pub(super) struct Runs(Vec<Range>);

impl Runs {
    #[inline(never)]
    pub fn find(&self, c: u32) -> Option<u32> {
        let after = self.0.partition_point(|run| run.first <= c);
        let run = &self.0[after.checked_sub(1)?];
        (c <= run.last).then_some(run.value)
    }
}

/// An operation and where its tables start.
#[derive(Clone, Copy, Default)]
pub(super) struct Op {
    pub kind: u8,
    /// Set of glyphs passed over.
    pub skip: u32,
    /// Where its tables are in `words`. `Kern`: what it does.
    pub at: usize,
    /// `Match`: the list of rules each class starts, one more than its number. `Pair`: the entry of
    /// each first glyph. `Machine`: which transducer it is.
    pub starts: usize,
}

/// The number that takes two words, the low ones first, at the place a number of such have.
#[inline(always)]
pub(super) fn split_words(words: &[u16], i: usize) -> usize {
    words[2 * i] as usize | (words[2 * i + 1] as usize) << 16
}

/// The two words of a number.
fn halves(number: u32) -> [u32; 2] {
    [number & 0xFFFF, number >> 16]
}

/// How large numbers may be, by the letters of `SECTIONS`.
pub(super) type Limits = [u32; 26];

/// A table of `SECTIONS`: a count, then columns that long.
#[derive(Clone, Copy)]
pub(super) struct Table<'a>(&'a [u32]);

impl<'a> Table<'a> {
    pub const EMPTY: Table<'static> = Table(&[0]);

    pub fn len(self) -> usize {
        self.0[0] as usize
    }
    #[inline]
    pub fn column(self, column: usize) -> &'a [u32] {
        &self.0[1 + column * self.len()..][..self.len()]
    }
    pub fn at(self, row: usize, column: usize) -> u32 {
        self.column(column)[row]
    }
    /// What it says of one of its ascending keys.
    pub fn find(self, key: u32) -> Option<u32> {
        let row = self.column(0).binary_search(&key).ok()?;
        Some(self.at(row, 1))
    }
}

/// Values for pairs of one first glyph.
#[derive(Clone, Copy, Default)]
pub(super) struct Entry {
    pub exceptions: u32,
    pub count: u32,
    /// Bits of the seconds with exceptions.
    pub filter: u32,
    /// Where the columns of its row start in `cells`, less one; zero without a row.
    pub row: u32,
    pub columns: u32,
}

/// How many characters there are.
const CHARACTERS: u32 = 0x110000;
/// How many classes a packed glyph has room for.
const CLASSES: usize = 1 << 16;
/// Characters a page holds.
const PAGE: usize = 256;
/// A character the plain path does not handle.
pub(super) const SPECIAL: u32 = 1 << 31;
/// A character without a glyph.
pub(super) const MISSING: u32 = u32::MAX;

/// Metrics of a font in its units, as its `hhea` and `OS/2` tables give them.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct Facts {
    pub units_per_em: u16,
    pub ascender: i16,
    pub descender: i16,
    pub line_gap: i16,
    pub cap_height: u16,
    pub x_height: u16,
    /// Heights the font does not give, which are then taken from the em: cap 1, x 2.
    pub height_fallbacks: u8,
}

/// A loaded font at one place of its design. A clone shares all that does not depend on the place.
#[derive(Clone)]
pub struct Program {
    pub(super) shared: Arc<Shared>,
    pub(super) unicode: &'static Unicode,
    /// Normalized, 2.14 for each axis; empty at the default position.
    pub(super) position: Vec<i16>,
    /// For substitution and positioning, the case of the design that holds, one more than its
    /// place, or zero.
    pub(super) cases: [u32; 2],
    pub(super) advances: Vec<i32>,
    pub(super) numbers: Numbers,
}

impl core::ops::Deref for Program {
    type Target = Shared;
    #[inline(always)]
    fn deref(&self) -> &Shared {
        &self.shared
    }
}

/// What a font is wherever it is in its design.
#[derive(Default)]
pub struct Shared {
    height_fallbacks: u8,
    /// Ligatures with carets, and where those of each end.
    caret_glyphs: Vec<(u32, u32)>,
    /// Those of the default position, for fonts that can leave it.
    pub(super) advances: Vec<i32>,
    pub(super) base: Numbers,
    pub(super) design: Design,
    /// Whether how high glyphs are follows from the line, and whether where they hang does.
    pub(super) gives_heights: bool,
    pub(super) gives_origins: bool,
    pub(super) upem: i32,
    /// Classes of glyphs that are what their character makes them, or all there are.
    pub(super) classes: usize,
    /// The class of a glyph put in while rules run, which none passes over.
    pub(super) put_in: u32,
    /// How often the classes repeat, once or three times: see `AS_BASE`.
    pub(super) kinds: usize,
    /// The class of each glyph.
    glyphs: Vec<u16>,
    pages: Vec<u16>,
    chars: Vec<u32>,
    /// Record properties of the same characters.
    props: Vec<u32>,
    /// Categories and positions of characters, as words with the category in the low byte, and the
    /// word of the characters left out.
    pub(super) categories: Vec<(Runs, u32)>,
    pub(super) automata: Vec<Automaton>,
    /// The words of each step, and the numbers in them.
    pub(super) steps: Vec<(Vec<u64>, Vec<i32>)>,
    /// Selector, character, glyph.
    sequences: Vec<[u32; 3]>,
    /// A row of bits over classes for each set.
    sets: Vec<u32>,
    stride: usize,
    pub(super) kern_class: Vec<u16>,
    pub(super) columns: Vec<u16>,
    pub(super) cells: Vec<u16>,
    pub(super) entries: Vec<Entry>,
    pub(super) seconds: Vec<(u16, u16)>,
    /// What `PAIR_BOTH` says instead of a value: one for each glyph, the second doubled and one
    /// more when it moves past that glyph.
    pub(super) both: Vec<(u32, u32)>,
    pub(super) ops: Vec<Op>,
    /// The tables of operations.
    pub(super) words: Vec<u16>,
    /// Those of `SECTIONS` and of machines.
    pub(super) code: Vec<u32>,
    starts: Vec<u16>,
    /// Where the tables of `SECTIONS` are in the code.
    sections: [u32; SECTIONS.len()],
    /// How many operations change glyphs. The others, after them, move them.
    pub(super) substitutions: u32,
    /// How many operations rules and features run. The others are those of passes and of `kerns`.
    rules: u32,
    pub(super) kern_table: u32,
    pub(super) transducers: Vec<Transducer>,
    /// What every grapheme's advance grows by, across and down.
    pub(super) tracking: [i32; 2],
}

impl Program {
    /// Unpacks a compiled font.
    pub fn new(bytes: &[u8]) -> Result<Self, Error> {
        Self::showing(bytes, 0, 0)
    }

    /// Unpacks one that shapes a character of ASCII as another.
    pub fn showing(bytes: &[u8], character: u8, other: u8) -> Result<Self, Error> {
        let r = &mut Reader::new(bytes);
        if r.num() != VERSION {
            return Err(Error::Version);
        }
        // Filled in place, so that what is dropped when it cannot be used is dropped in one place.
        let mut shared = Shared::default();
        shared.font(r).ok_or(Error::Malformed)?;
        if let Some(page) = shared.pages.first().map(|page| *page as usize * PAGE) {
            for lane in [&mut shared.chars, &mut shared.props] {
                lane[page + usize::from(character)] = lane[page + usize::from(other)];
            }
        }
        let is_fixed = shared.design.axes.is_empty();
        let (advances, numbers) = if is_fixed {
            (take(&mut shared.advances), take(&mut shared.base))
        } else {
            (shared.advances.clone(), shared.base.clone())
        };
        let mut program = Self {
            shared: Arc::new(shared),
            unicode: unicode(),
            position: Vec::new(),
            cases: [0; 2],
            advances,
            numbers,
        };
        // Some fonts have their default where numbers vary already.
        let position = program.design.places(&[]);
        let walked = position.and_then(|position| program.walk(&position, true));
        walked.map(|()| program).ok_or(Error::Malformed)
    }

    /// Record properties of a character.
    #[inline(always)]
    pub(super) fn props(&self, c: u32) -> u32 {
        match self.pages.get(c as usize / PAGE).copied().unwrap_or(0) {
            0 => self.unicode.row(c).shaping,
            page => self.props[page as usize * PAGE + c as usize % PAGE],
        }
    }

    pub fn facts(&self) -> Facts {
        let at = |i: usize| self.numbers.facts[i];
        Facts {
            units_per_em: self.upem as u16,
            // Some fonts have the wrong sign.
            ascender: at(0).saturating_abs() as i16,
            descender: -at(1).saturating_abs() as i16,
            line_gap: at(2) as i16,
            cap_height: at(3) as u16,
            x_height: at(4) as u16,
            height_fallbacks: self.height_fallbacks,
        }
    }

    /// One more than the last glyph shaping can give: most often how many the font has, but some
    /// fonts have rules that write glyphs beyond those.
    pub fn glyph_count(&self) -> usize {
        self.glyphs.len()
    }

    /// The row of a glyph in tables that have one for each. A deleted one has the last.
    pub(super) fn metric_row(&self, glyph: &Glyph) -> usize {
        (glyph.glyph() as usize).min(self.advances.len() - 1)
    }

    /// How far along the line a glyph moves the pen.
    pub fn advance(&self, glyph: u16) -> Option<i32> {
        self.advances.get(glyph as usize).copied()
    }

    /// How far down a glyph moves the pen, and how far above the baseline it hangs from.
    pub fn vertical_metrics(&self, glyph: u16) -> Option<[i32; 2]> {
        let glyph = glyph as usize;
        let numbers = &self.numbers;
        Some([*numbers.heights.get(glyph)?, *numbers.origins.get(glyph)?])
    }

    /// Whether vertical runs can be positioned.
    pub fn has_vertical_metrics(&self) -> bool {
        !self.numbers.heights.is_empty()
    }

    /// Left, top, width and height of a glyph, the height being negative, where it is known: see
    /// `Numbers::boxes`.
    pub fn extents(&self, glyph: u16) -> Option<[i32; 4]> {
        design::extents(self.numbers.boxes.get(glyph as usize)?)
    }

    /// Where the font puts carets inside a ligature, ascending from its origin and signed. Empty
    /// for other glyphs, and where the font does not say.
    pub fn ligature_carets(&self, glyph: u16) -> impl ExactSizeIterator<Item = i32> + '_ {
        let at = self
            .caret_glyphs
            .binary_search_by_key(&(glyph as u32), |c| c.0);
        let range = at.map_or(0..0, |at| {
            let start = at
                .checked_sub(1)
                .map_or(0, |before| self.caret_glyphs[before].1);
            start as usize..self.caret_glyphs[at].1 as usize
        });
        let carets = self.numbers.carets.get(range).unwrap_or_default();
        carets.iter().copied()
    }
}

impl Shared {
    #[inline(never)]
    fn font(&mut self, r: &mut Reader) -> Option<()> {
        let count = r.count();
        self.classes = r.count();
        self.kinds = r.num() as usize;
        r.check(matches!(self.kinds, 1 | 3));
        // A deleted glyph can have the class after the last.
        let all = self.classes.checked_mul(self.kinds);
        let all = all.filter(|all| *all < CLASSES)? + 1;
        self.stride = all.div_ceil(32);
        if !(1..=1 << 16).contains(&count) {
            return None;
        }
        let classes = r.all_below(count, self.classes);
        self.glyphs = classes.into_iter().map(|c| c as u16).collect();
        self.put_in = r.below(self.classes) << 16;
        self.upem = r.below(1 << 16) as i32;
        self.height_fallbacks = r.below(4) as u8;
        let n = r.count();
        self.caret_glyphs = r.ascending(n).into_iter().zip(r.ascending(n)).collect();
        self.base.facts = r.lane(5);
        let carets = self.caret_glyphs.last().map_or(0, |last| last.1 as usize);
        self.base.carets = r.lane(carets);
        // Deleted glyphs have metrics too, the last.
        self.advances = r.lane(count + 1);
        self.upright(r, count + 1);
        self.base.boxes = boxes(r);
        if r.short || self.base.boxes.len() > count {
            return None;
        }
        // The first stands for none.
        self.base.points = vec![[0; 2]];
        self.chars = vec![MISSING; PAGE];
        let mut runs = Vec::new();
        let n = r.count();
        let mut end = 0u32;
        for gap in r.all(n) {
            runs.push((gap, 0));
        }
        for run in &mut runs {
            run.1 = r.num().checked_add(1)?;
        }
        let mut glyph = 0i32;
        for (gap, n) in runs {
            end = end.checked_add(gap)?;
            glyph = glyph.wrapping_add(r.signed());
            if end.checked_add(n)? > CHARACTERS {
                return None;
            }
            for _ in 0..n {
                let class = self.class_of(glyph as u32)?;
                r.check((class as usize) < MAPPED_CLASSES);
                self.map(end, glyph as u32 | class << 16);
                end += 1;
                glyph += 1;
            }
        }
        for _ in 0..r.count() {
            let [selector, c, glyph] = [0; 3].map(|_| r.num());
            let class = self.class_of(glyph)?;
            self.sequences.push([selector, c, glyph | class << 16]);
        }
        let sets = r.count();
        r.check(sets > BASES);
        let words = r.table(sets, self.stride)?;
        self.sets = vec![0; words];
        for set in 0..sets {
            let n = r.count();
            for class in r.ascending(n) {
                if class as usize >= all {
                    return None;
                }
                self.sets[set * self.stride + class as usize / 32] |= 1 << (class % 32);
            }
        }
        let most = self.kerning(r)?;
        self.operations(r, sets as u32, &most)?;
        self.kern_table = r.num();
        self.tracking = [0; 2].map(|_| r.signed());
        let limits = &mut [0; 26];
        let mut limit = |letter: u8, to: usize| limits[(letter - b'a') as usize] = to as u32;
        limit(b's', sets);
        limit(b'j', sets + 1);
        limit(b'k', all);
        // A round has a bit for each, and one for the glyphs an operation is for.
        limit(b't', 31);
        limit(b'i', (self.rules - self.substitutions) as usize);
        self.section(r, limits, 0..STYLES)?;
        self.behaviour(r)?;
        let mut limit = |letter: u8, to: usize| limits[(letter - b'a') as usize] = to as u32;
        limit(b'z', self.steps.len() + 1);
        limit(b'o', self.substitutions as usize + self.steps.len());
        limit(b'f', made_up(self.table(FEATURE_NAMES).len()) + 1);
        self.section(r, limits, STYLES..SECTIONS.len())?;
        let kerns = self.first_kern();
        let are_passes = |section, places| {
            let mut ops = self.table(section).column(0).iter();
            ops.all(|op| self.is_pass(*op, places))
        };
        // A choice that goes by a rule for languages names one there is.
        let last_rule = LANGUAGE + self.table(LANGUAGES).len() as u32;
        let mut choices = self.table(CHOICES).column(0).iter();
        let is_whole = self.table(TRIGGERS).len() == self.ops.len()
            && choices.all(|key| *key <= last_rule)
            && kerns >= self.rules as usize
            && (kerns..self.ops.len()).all(|op| self.is_pass(op as u32, true))
            && are_passes(REWRITING, false)
            && are_passes(MOVING, true);
        self.design = Design::read(r);
        if r.short || !r.bytes.is_empty() || !is_whole || !self.splits_end() {
            return None;
        }
        self.settle_characters();
        // What grew while it was read takes no more than it holds.
        self.pages.shrink_to_fit();
        self.chars.shrink_to_fit();
        self.sequences.shrink_to_fit();
        self.cells.shrink_to_fit();
        self.entries.shrink_to_fit();
        self.seconds.shrink_to_fit();
        self.ops.shrink_to_fit();
        self.words.shrink_to_fit();
        self.code.shrink_to_fit();
        self.starts.shrink_to_fit();
        self.base.points.shrink_to_fit();
        Some(())
    }

    fn section(
        &mut self,
        r: &mut Reader,
        limits: &mut Limits,
        numbers: core::ops::Range<usize>,
    ) -> Option<()> {
        for number in numbers {
            let (layout, letter, more) = SECTIONS[number];
            let mut table = Vec::new();
            r.tables(
                layout,
                limits,
                false,
                &mut table,
                &mut self.code,
                &mut self.base.points,
            )?;
            if r.short {
                return None;
            }
            limits[(letter - b'a') as usize] = table[0] + more;
            self.sections[number] = self.code.len() as u32;
            self.code.append(&mut table);
        }
        Some(())
    }

    /// One of `SECTIONS`.
    pub(super) fn table(&self, section: usize) -> Table<'_> {
        self.table_at(self.sections[section])
    }

    /// A table some column says the place of.
    #[inline]
    pub(super) fn table_at(&self, place: u32) -> Table<'_> {
        Table(&self.code[place as usize..])
    }

    /// A table of keys by its number.
    pub(super) fn keys(&self, number: usize) -> Option<Table<'_>> {
        let places = self.table(TABLES).column(0);
        Some(self.table_at(*places.get(number)?))
    }

    /// The first operation of the legacy kern table. They come last.
    pub(super) fn first_kern(&self) -> usize {
        self.ops.len().saturating_sub(self.table(KERNS).len())
    }

    fn map(&mut self, c: u32, glyph: u32) {
        let page = c as usize / PAGE;
        self.pages.resize(self.pages.len().max(page + 1), 0);
        if self.pages[page] == 0 {
            self.pages[page] = (self.chars.len() / PAGE) as u16;
            self.chars.resize(self.chars.len() + PAGE, MISSING);
        }
        self.chars[self.pages[page] as usize * PAGE + c as usize % PAGE] = glyph;
    }

    /// Finds the properties of mapped characters, and marks those that need more than their glyph.
    fn settle_characters(&mut self) {
        let mut chars = take(&mut self.chars);
        let mut props = vec![0; chars.len()];
        for (page, block) in self.pages.iter().enumerate().filter(|p| *p.1 != 0) {
            for i in 0..PAGE {
                let c = (page * PAGE + i) as u32;
                let at = *block as usize * PAGE + i;
                props[at] = unicode().row(c).shaping;
                let glyph = &mut chars[at];
                if steers(c, props[at]) || *glyph != MISSING && self.has(MARKS as u32, *glyph >> 16)
                {
                    *glyph |= SPECIAL;
                }
            }
        }
        (self.chars, self.props) = (chars, props);
    }

    /// Values of pairs. Returns the greatest number of a value each entry gives.
    fn kerning(&mut self, r: &mut Reader) -> Option<Vec<u32>> {
        let classes = r.count();
        let count = self.glyphs.len();
        let of = r.all_below(count, classes.clamp(1, 1 << 16));
        self.kern_class = of.into_iter().map(|c| c as u16).collect();
        let maps = r.count();
        let cells = r.table(maps, classes)?;
        let columns = r.all_below(cells, 1 << 16);
        self.columns = columns.into_iter().map(|c| c as u16).collect();
        if r.short {
            return None;
        }
        // Where the columns of each row start, and the greatest value in it.
        let mut rows = Vec::new();
        for _ in 0..r.count() {
            let map = r.num() as usize;
            let n = r.count();
            let values = r.all_below(n, 1 << 16);
            let columns = self.columns.chunks_exact(classes.max(1)).nth(map)?;
            r.check(classes != 0 && columns.iter().all(|c| (*c as usize) < n));
            let most = values.iter().copied().max().unwrap_or(0);
            rows.push((self.cells.len() as u32 + 1, (map * classes) as u32, most));
            self.cells.extend(values.into_iter().map(|v| v as u16));
        }
        let count = r.count();
        let mut most = Vec::new();
        for row in r.all(count) {
            let (row, columns, value) = match row.checked_sub(1) {
                Some(row) => *rows.get(row as usize)?,
                None => (0, 0, 0),
            };
            most.push(value);
            self.entries.push(Entry {
                row,
                columns,
                ..Entry::default()
            });
        }
        for entry in &mut self.entries {
            entry.count = r.count() as u32;
        }
        for entry in &mut self.entries {
            entry.exceptions = self.seconds.len() as u32;
            for second in r.ascending(entry.count as usize) {
                entry.filter |= 1 << (second % 32);
                self.seconds.push((second as u16, 0));
            }
        }
        for (entry, most) in self.entries.iter().zip(&mut most) {
            let seconds = self.seconds.get_mut(entry.exceptions as usize..)?;
            for second in seconds.get_mut(..entry.count as usize)? {
                let value = r.below(1 << 16);
                second.1 = value as u16;
                *most = value.max(*most);
            }
        }
        let mut values = vec![[0; 6]; r.count()];
        for side in 0..4 {
            for value in &mut values {
                value[side] = r.signed() as i16 as i32;
            }
        }
        for value in &mut values {
            let [x, y, along, down, says @ ..] = value;
            *says = [*along, *down].map(|advance| (*x | *y | advance != 0) as i32);
        }
        self.base.values = values;
        let n = r.count();
        self.both = r.all(n).into_iter().zip(r.all(n)).collect();
        let values = self.base.values.len() as u32;
        r.check(self.both.iter().all(|b| b.0.max(b.1 >> 1) < values));
        Some(most)
    }

    /// Reads the operations, and checks every number in them: the machine trusts them.
    fn operations(&mut self, r: &mut Reader, sets: u32, most: &[u32]) -> Option<()> {
        let glyphs = self.glyphs.len();
        let are_glyphs = |list: &[u32]| list.iter().all(|glyph| (*glyph as usize) < glyphs);
        let are_sets = |list: &[u32]| list.iter().all(|set| *set < sets);
        let values = self.base.values.len() as u32;
        self.substitutions = r.num();
        self.rules = r.num();
        r.check(self.substitutions <= self.rules);
        let mut limits = [0; 26];
        limits[(b'g' - b'a') as usize] = glyphs as u32;
        limits[(b's' - b'a') as usize] = sets;
        limits[(b't' - b'a') as usize] = TO_LAST + 1;
        limits[(b'v' - b'a') as usize] = values;
        // Operations that rules run, and those rules.
        let mut runs = Vec::new();
        // The sets of rules of each `MATCH`, and where each of them starts.
        let mut matching = Vec::new();
        for number in 0..r.count() as u32 {
            let kind = r.below(LAYOUTS.len()) as u8;
            let skip = r.below(sets as usize);
            let changes = matches!(kind, SINGLE | ALTERNATE | MULTIPLE | REVERSE);
            r.check(if number < self.rules {
                kind < KERN && (kind == MATCH || changes == (number < self.substitutions))
            } else {
                matches!(kind, KERN | MACHINE)
            });
            if r.short {
                return None;
            }
            let (mut at, mut starts) = (0, 0);
            if matches!(kind, KERN | MACHINE) {
                at = r.below((sets as usize) << DOES_SHIFT) as usize;
            }
            let code = &mut Vec::new();
            let layout = *LAYOUTS.get(kind as usize)?;
            match kind {
                _ if !layout.is_empty() => {
                    r.tables(
                        layout,
                        &limits,
                        false,
                        code,
                        &mut Vec::new(),
                        &mut self.base.points,
                    )?;
                    let table = Table(code);
                    let mut end = 0;
                    let ends = (0..table.len() * (kind == SINGLE) as usize).map(|run| {
                        let [first, count, to] = [0, 1, 2].map(|column| table.at(run, column));
                        let is_apart = first >= end;
                        end = first.saturating_add(count);
                        // A deleted glyph is not followed by another.
                        is_apart
                            && (count == 1 || end.max(to.saturating_add(count)) <= glyphs as u32)
                    });
                    r.check(ends.into_iter().all(|is_sound| is_sound));
                    at = self.store(code)?;
                }
                MACHINE => {}
                PAIR | PAIR_BOTH | KERN => {
                    starts = self.starts.len();
                    self.starts.resize(starts + r.table(1, glyphs)?, 0);
                    let limit = if kind == PAIR_BOTH {
                        self.both.len() as u32
                    } else {
                        values
                    };
                    let n = r.count();
                    let firsts = r.ascending(n);
                    for (first, entry) in firsts.into_iter().zip(r.deltas(n)) {
                        r.check(*most.get(entry as usize)? < limit && (first as usize) < glyphs);
                        *self.starts.get_mut(starts + first as usize)? =
                            u16::try_from(entry + 1).ok()?;
                    }
                }
                MATCH => {
                    let mut places = Vec::new();
                    for _ in 0..r.count() {
                        places.push(code.len() as u32);
                        let kind = r.below(Kind::LigatureFiltered as usize + 1);
                        code.push(kind);
                        let filtered = kind == Kind::LigatureFiltered as u32;
                        let filter = if filtered { r.below(sets as usize) } else { 0 };
                        code.push(filter);
                        let rules = r.count();
                        code.push(rules as u32);
                        for _ in 0..rules {
                            let counts = [0; 3].map(|_| r.count());
                            r.check(counts[0] < LONGEST);
                            let inputs = code.len();
                            code.extend(counts.map(|n| n as u32));
                            let action = code.len();
                            code.push(0);
                            r.column(counts.iter().sum(), Shape::Plain, code);
                            r.check(are_sets(&code[action + 1..]));
                            let what = r.num();
                            if what & 1 != 0 {
                                r.check(are_glyphs(&[what >> 1]) && number < self.substitutions);
                                code[inputs] |= LIGATE as u32;
                            }
                            code[action] = what >> 1;
                            if what & 1 == 0 {
                                let from = code.len();
                                r.column(what as usize, Shape::Plain, code);
                                let records = code[from..].chunks_exact(2);
                                runs.extend(records.map(|record| (number, record[1])));
                            }
                        }
                    }
                    matching.push((places, take(code)));
                }
                _ => return None,
            }
            self.ops.push(Op {
                kind,
                skip,
                at,
                starts,
            });
        }
        let rules = self.rules;
        let is_near = |(rule, op): &(u32, u32)| {
            *op < rules && (*rule < self.substitutions) == (*op < self.substitutions)
        };
        r.check(runs.iter().all(is_near));
        // The lists of rules that classes start. Many operations can share one.
        let mut maps = Vec::new();
        for _ in 0..r.count() {
            let starts = self.starts.len();
            self.starts
                .resize(starts + r.table(self.kinds, self.classes)?, 0);
            let n = r.count();
            let classes = r.ascending(n);
            r.check(classes.iter().all(|c| (*c as usize) < self.classes));
            let mut lists_named = 0;
            for (class, list) in classes.into_iter().zip(r.all(n)) {
                let list = u16::try_from(list).ok()?.checked_add(1)?;
                lists_named = lists_named.max(list as usize);
                for kind in 0..self.kinds {
                    let start = kind * self.classes + class as usize;
                    *self.starts.get_mut(starts + start)? = list;
                }
            }
            maps.push((starts, lists_named));
        }
        let mut matching = matching.into_iter();
        for number in 0..self.ops.len() {
            if self.ops[number].kind == MACHINE {
                self.ops[number].starts = self.transducers.len();
                let transducer = Transducer::read(r, self.classes, &limits, &mut self.code)?;
                self.transducers.push(transducer);
            }
            if self.ops[number].kind != MATCH {
                continue;
            }
            let (places, sets) = matching.next()?;
            let (starts, lists_named) = *maps.get(r.num() as usize)?;
            self.ops[number].starts = starts;
            // The places of lists come first, then these, each a count and the places of its sets,
            // and then the sets.
            let lists = r.count();
            r.check(lists_named <= lists);
            let lists: Vec<_> = (0..lists)
                .map(|_| {
                    let n = r.count();
                    r.ascending(n)
                })
                .collect();
            let mut code = Vec::new();
            let mut end = lists.len() as u32 * 2;
            for list in &lists {
                code.extend(halves(end));
                end += list.len() as u32 * 2 + 1;
            }
            for list in lists {
                code.push(list.len() as u32);
                for set in list {
                    code.extend(halves(end + places.get(set as usize)?));
                }
            }
            code.extend(sets);
            self.ops[number].at = self.store(&code)?;
        }
        (!r.short).then_some(())
    }

    /// Whether an operation that is not a rule's only moves glyphs, or only changes them.
    fn is_pass(&self, op: u32, places: bool) -> bool {
        self.ops.get(op as usize).is_some_and(|op| match op.kind {
            KERN => places,
            MACHINE => places == self.transducers[op.starts].moves,
            _ => false,
        })
    }

    /// Whether no style splits characters without end.
    fn splits_end(&self) -> bool {
        self.table(STYLES).column(5).iter().all(|splits| {
            let table = self.keys((*splits as usize).wrapping_sub(1));
            table.is_none_or(|table| {
                let next = |c: &u32| match table.find(*c) {
                    Some(0) => None,
                    Some(first) => Some(first),
                    None => unicode().split(*c).map(|halves| halves.0),
                };
                let ends = |c: &u32| core::iter::successors(Some(*c), next).nth(16).is_none();
                table.column(0).iter().all(ends)
            })
        })
    }

    /// Reads what its scripts need: categories of characters, automata and steps.
    fn behaviour(&mut self, r: &mut Reader) -> Option<()> {
        for _ in 0..r.count() {
            let other = r.num();
            self.categories.push((r.runs(), other));
        }
        for _ in 0..r.count() {
            self.automata.push(Automaton::read(r)?);
        }
        for _ in 0..r.count() {
            self.link(r)?;
        }
        Some(())
    }

    /// Reads the instructions of a step, checks them and puts each in a word: the instruction in the
    /// lowest byte, then a byte for each operand. Features and places to go have the upper 16 bits.
    /// A value is a place among the registers and, after them, the step's numbers.
    ///
    /// A register is told by how many others were named since it was, and a place to go by how many
    /// instructions on it is. Features are then named by their places in the font.
    fn link(&mut self, r: &mut Reader) -> Option<()> {
        let mut recent: [u32; REGISTERS] = core::array::from_fn(|i| i as u32);
        let mut register = |since: u32| {
            let since = since as usize;
            let register = *recent.get(since)?;
            recent.copy_within(..since, 1);
            recent[0] = register;
            Some(register)
        };
        let names = self.table(FEATURE_NAMES).column(0);
        let tables = self.table(TABLES).len();
        let slot = |name| {
            let slot = names.binary_search(&name);
            slot.map_or(0, |slot| slot as u32 + 1)
        };
        let mut numbers: Vec<i32> = Vec::new();
        let mut number = |n: i32| {
            let at = numbers.iter().position(|old| *old == n);
            let at = at.unwrap_or_else(|| {
                numbers.push(n);
                numbers.len() - 1
            });
            (REGISTERS + at) as u32
        };
        let (mut code, mut starts, mut jumps) = (Vec::new(), Vec::new(), Vec::new());
        let mut last = LOAD;
        for _ in 0..r.count() {
            starts.push(code.len());
            last = r.num();
            let (at, mut word, mut shift) = (code.len(), last as u64, 8);
            code.push(0);
            for kind in *SHAPES.get(last as usize)? {
                let given = r.num();
                let signed = (given >> 1) as i32 ^ -((given & 1) as i32);
                let operand = match kind {
                    b'r' => register(given)?,
                    b'v' if given & 1 == 0 => register(given >> 1)?,
                    b'v' => number((given >> 2) as i32 ^ -((given >> 1 & 1) as i32)),
                    b'i' => number(given as i32),
                    b'n' => slot(given),
                    b'g' => {
                        jumps.push(at);
                        (starts.len() as i32).wrapping_add(signed) as u32
                    }
                    b'f' if given >= FIELDS => return None,
                    b't' if given >= TESTS => return None,
                    b'a' if given as usize >= self.automata.len() => return None,
                    b'l' if given as usize >= tables => return None,
                    b'o' if !(ADD..=WITHOUT).contains(&given) => return None,
                    _ => given,
                };
                if matches!(kind, b'n' | b'g') {
                    word |= (u16::try_from(operand).ok()? as u64) << 48;
                } else {
                    word |= (u8::try_from(operand).ok()? as u64) << shift;
                    shift += 8;
                }
                if *kind == b's' {
                    for _ in 0..given {
                        code.push(slot(r.num()) as u64);
                    }
                }
            }
            code[at] = word;
        }
        // Nothing goes on after these.
        if r.short || !matches!(last, END | JUMP) {
            return None;
        }
        for at in jumps {
            let to = *starts.get((code[at] >> 48) as usize)?;
            code[at] = code[at] << 16 >> 16 | (u16::try_from(to).ok()? as u64) << 48;
        }
        self.steps.push((code, numbers));
        Some(())
    }

    /// The packed form of a glyph written over another, or over one that counts as `kind`.
    #[inline]
    pub(super) fn over(&self, glyph: u32, old: u32, kind: Option<u32>) -> u32 {
        let new = self.packed(glyph);
        if self.kinds == 1 {
            return new;
        }
        new + ((kind.unwrap_or(old / self.classes as u32) * self.classes as u32) << 16)
    }

    #[inline(always)]
    pub(super) fn char(&self, c: u32) -> u32 {
        let page = self.pages.get(c as usize / PAGE).copied().unwrap_or(0);
        self.chars[page as usize * PAGE + c as usize % PAGE]
    }

    /// The packed glyph of a character.
    pub(super) fn glyph_of(&self, c: u32) -> Option<u32> {
        let glyph = self.char(c);
        (glyph != MISSING).then_some(glyph & !SPECIAL)
    }

    pub(super) fn variant(&self, c: u32, selector: u32) -> Option<u32> {
        let find = |s: &[u32; 3]| (s[0], s[1]).cmp(&(selector, c));
        let i = self.sequences.binary_search_by(find).ok()?;
        Some(self.sequences[i][2])
    }

    /// The classes of a set, as bits.
    pub(super) fn row(&self, set: u32) -> &[u32] {
        &self.sets[set as usize * self.stride..][..self.stride]
    }

    #[inline(always)]
    pub(super) fn has(&self, set: u32, class: u32) -> bool {
        let word = self.sets[set as usize * self.stride + (class >> 5) as usize];
        word >> (class & 31) & 1 != 0
    }

    pub(super) fn class_of(&self, glyph: u32) -> Option<u32> {
        self.glyphs.get(glyph as usize).map(|class| *class as u32)
    }

    /// A glyph with its class: see `Glyph::id`.
    #[inline(always)]
    pub(super) fn packed(&self, glyph: u32) -> u32 {
        glyph | (self.glyphs[glyph as usize] as u32) << 16
    }

    /// Keeps the tables of an operation, all of whose numbers take 16 bits, and returns their place.
    #[inline(never)]
    fn store(&mut self, code: &[u32]) -> Option<usize> {
        let at = self.words.len();
        for word in code {
            self.words.push(u16::try_from(*word).ok()?);
        }
        Some(at)
    }

    /// What an operation says of a first glyph, or of its class.
    #[inline(always)]
    pub(super) fn start(&self, op: &Op, first: u32) -> u16 {
        self.starts[op.starts + first as usize]
    }

    /// What the font says of vertical text. The rest follows from the line and from boxes.
    #[inline(never)]
    fn upright(&mut self, r: &mut Reader, count: usize) {
        let says = r.num();
        if says == 0 {
            return;
        }
        let sides = [r.signed(), r.signed()];
        self.base.facts.extend(sides);
        self.gives_heights = says & LISTS_HEIGHTS == 0;
        self.gives_origins = says & LISTS_ORIGINS == 0;
        let mut list = |is_given: bool| {
            if is_given {
                vec![0; count]
            } else {
                mostly_one(r, count)
            }
        };
        self.base.heights = list(self.gives_heights);
        self.base.origins = list(self.gives_origins);
    }
}

/// A column of which most values may be the same.
#[inline(never)]
fn mostly_one(r: &mut Reader, count: usize) -> Vec<i32> {
    let Some(others) = r.count().checked_sub(1) else {
        return r.lane(count);
    };
    let mut column = vec![r.signed(); count];
    for (glyph, value) in r.ascending(others).into_iter().zip(r.lane(others)) {
        match column.get_mut(glyph as usize) {
            Some(place) => *place = value,
            None => r.short = true,
        }
    }
    column
}

/// Which glyphs have boxes and which of these can be marks, then the boxes, side by side.
#[inline(never)]
fn boxes(r: &mut Reader) -> Vec<[i32; 4]> {
    let n = r.count();
    let present = r.all(n);
    let exists = |p: &u32| if *p == 0 { NO_BOX } else { [0; 4] };
    let mut boxes: Vec<_> = present.iter().map(exists).collect();
    // Top and bottom, then the sides of those that may be marks.
    for (side, least) in [(3, 1), (2, 1), (0, 2), (1, 2)] {
        for (shape, _) in boxes.iter_mut().zip(&present).filter(|b| *b.1 >= least) {
            shape[side] = r.signed();
        }
    }
    boxes
}

/// An absent attachment point. Others are named by their places among all.
pub(super) const ABSENT: u32 = 0;

/// The coordinates packed in a point.
pub(super) fn split(point: u32) -> (i32, i32) {
    (point as i16 as i32, point as i32 >> 16)
}

/// Points as two columns of differences, and the places they are kept at.
#[inline(never)]
fn pairs(r: &mut Reader, n: usize, all: &mut Vec<[i32; 2]>) -> core::ops::Range<u32> {
    let first = all.len() as u32;
    let across = r.deltas(n);
    let points = across.into_iter().zip(r.deltas(n));
    all.extend(points.map(|(x, y)| [x, y].map(|v| (v as i16 as f32).to_bits() as i32)));
    first..all.len() as u32
}

/// Which of a number of points there are, then those.
#[inline(never)]
fn points(r: &mut Reader, n: usize, all: &mut Vec<[i32; 2]>, before: u32, code: &mut Vec<u32>) {
    let present = r.all(n);
    let count = present.iter().filter(|p| **p != 0).count();
    let mut points = pairs(r, count, all);
    code.extend(present.into_iter().map(|p| {
        if p != 0 {
            points.next().map_or(ABSENT, |point| point - before)
        } else {
            ABSENT
        }
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A pass over pairs that would look for a set the program does not have.
    #[test]
    fn a_kern_pass_names_a_set_there_is() {
        let read = |set: u32| {
            let says = [CROSSES | IDLES, set << 1];
            // No operations of rules, and then one of pairs: no set to skip, what it says, no pairs
            // and no lists of rules.
            let bytes = [0, 0, 1, KERN, 0, says[0] as u8 | 128, says[1] as u8, 0, 0];
            let mut shared = Shared {
                classes: 1,
                kinds: 1,
                ..Shared::default()
            };
            shared.operations(&mut Reader::new(&bytes), 3, &[])
        };
        assert!(read(2).is_some());
        assert!(read(3).is_none());
    }

    /// Bits of a round are numbers of 32 bits, and one of them is for glyphs an operation is for.
    #[cfg(feature = "compiler")]
    #[test]
    fn an_operation_starts_in_fewer_ways_than_a_round_has_bits() {
        let path = "/../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf";
        let data = std::fs::read([env!("CARGO_MANIFEST_DIR"), path].concat()).unwrap();
        let font = read_fonts::FontRef::new(&data).unwrap();
        let bytes = crate::compiler::program::compile(&font, Default::default()).unwrap();
        // Tables without rows are given some, wherever one may be.
        let most = |rows: u8| {
            let places = (0..bytes.len()).filter(|at| bytes[*at] == 0);
            let made = places.filter_map(|at| {
                let row = [&[rows][..], &[0; 3].repeat(rows as usize)].concat();
                Program::new(&[&bytes[..at], &row, &bytes[at + 1..]].concat()).ok()
            });
            let ways = |p: Program| {
                let tables = p.table(TRIGGERS).column(0).to_vec();
                tables.iter().map(|at| p.table_at(*at).len()).max()
            };
            made.filter_map(ways).max().unwrap()
        };
        assert_eq!(most(30), 30);
        assert!(most(31) < 31);
    }

    /// A range that may be empty can also end before it starts.
    #[test]
    fn a_machine_turns_no_empty_range() {
        let read = |least: u8| {
            let bytes = [
                // It changes glyphs, and deleted ones are in the first of one class.
                0, 0, 1, 0, 1, 2, 0, 0, 1, 0, 0, 0, // No maps.
                0, 0, // One list, of one action without words.
                1, 1, FLIP as u8, least, 0, 0,
            ];
            Transducer::read(&mut Reader::new(&bytes), 1, &[0; 26], &mut Vec::new())
        };
        assert!(read(1).is_some());
        assert!(read(0).is_none());
    }
}
