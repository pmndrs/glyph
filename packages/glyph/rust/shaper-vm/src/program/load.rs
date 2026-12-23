//! Unpacks a program into the tables the machine indexes.

use super::automaton::{Automaton, Transducer};
use super::design::{Design, Line, Numbers, Value, NO_BOX};
use super::passes::{Choice, Group, Pass};
use super::script;
use super::unicode::Unicode;
use super::wire::*;
use super::Error;
use alloc::sync::Arc;
use alloc::vec;
use alloc::vec::Vec;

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
            let value = self.num();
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
    /// Fractions: a mark, and then whole numbers, or the bits of those that are not all whole.
    pub fn fractions(&mut self, n: usize) -> Option<Vec<f32>> {
        if n > self.bytes.len() {
            return None;
        }
        if self.num() != 0 {
            return Some((0..n).map(|_| self.signed() as f32).collect());
        }
        let (bits, rest) = self.bytes.split_at_checked(n.checked_mul(4)?)?;
        self.bytes = rest;
        let whole = bits.chunks_exact(4);
        let bits = whole.map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
        // Nothing but numbers comes in.
        bits.map(|b| Some(f32::from_bits(b)).filter(|v| v.is_finite()))
            .collect()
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
    pub at: usize,
    /// `Match`: the rules each class starts, one more than their place in `code`. `Pair`: the
    /// entry of each first glyph. `Machine`: which transducer it is.
    pub starts: usize,
}

pub(super) struct Trigger {
    pub start: Vec<u32>,
    /// Empty when any glyph may follow.
    pub next: Vec<u32>,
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

/// What kind of shaping a script asks for.
pub(super) struct Style {
    /// `FORWARD`, `BACKWARD` or `EITHER`.
    pub way: u32,
    /// `COMPOSES`, `FALLS_BACK` and the like.
    pub asks: u32,
    /// Steps, by their place and one more: before normalization, once marks are in order, once
    /// glyphs have their masks, and once they have their places.
    pub steps: [u32; 4],
    /// Tables, one more than their place: what characters start with that Unicode does not split
    /// so, or zero for those left whole, and what pairs compose to.
    pub splits: u32,
    pub joins_pairs: u32,
    /// What it says of each feature of the font: `WHEN`, `MANUAL` and the like.
    pub features: Vec<u32>,
}

/// How a script is shaped across or down.
pub(super) struct Setup {
    pub style: usize,
    /// For substitution and positioning, the default system and those of languages.
    pub systems: [(u32, Vec<(u32, u32)>); 2],
    /// Where positions come from: `FROM_LOOKUPS` and the like.
    pub from: u32,
    /// Whether the font's passes substitute glyphs.
    pub rewrites: bool,
    /// Which of its tags the font lists the script under: see `PARAMETERS`.
    pub version: u32,
}

pub(super) struct System {
    pub features: Vec<u32>,
    /// Operations with the features that switch them on. One without any is a step of the script.
    pub ops: Vec<(u32, Vec<u32>)>,
    /// The systems that stand in for it in each case of the font's design, if any do.
    pub others: Vec<u32>,
    /// Glyphs, as sets, that features would replace whatever is around them.
    pub tests: Vec<(u32, Vec<u32>)>,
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
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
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
    /// Normalized, 2.14 for each axis; empty at the default position.
    pub(super) position: Vec<i16>,
    /// For substitution and positioning, the case of the design that holds, one more than its
    /// place, or zero.
    pub(super) cases: [u32; 2],
    pub(super) advances: Vec<i32>,
    pub(super) heights: Vec<i32>,
    /// How far above the line the vertical origin of each glyph is.
    pub(super) origins: Vec<i32>,
    /// Metrics of lines, as `Facts` lists them.
    pub(super) facts: Vec<i32>,
    pub(super) carets: Vec<i32>,
    pub(super) values: Vec<Value>,
    /// Attachment points, the first standing for none.
    pub(super) points: Vec<[f32; 2]>,
    /// See `Numbers::boxes`.
    pub(super) boxes: Vec<[i32; 4]>,
}

impl core::ops::Deref for Program {
    type Target = Shared;
    #[inline(always)]
    fn deref(&self) -> &Shared {
        &self.shared
    }
}

/// What a font is wherever it is in its design.
pub struct Shared {
    pub(super) unicode: Unicode,
    units_per_em: u16,
    height_fallbacks: u8,
    /// Ligatures with carets, and where those of each end.
    caret_glyphs: Vec<(u32, u32)>,
    /// Those of the default position, for fonts that can leave it.
    pub(super) numbers: Numbers,
    pub(super) design: Design,
    pub(super) upem: i32,
    /// Classes of glyphs that are what their character makes them, or all there are.
    pub(super) classes: usize,
    /// The class of a glyph put in while rules run, which none passes over.
    pub(super) put_in: u32,
    /// How often the classes repeat: see `AS_BASE`.
    pub(super) kinds: usize,
    /// The packed glyph (see `Glyph::id`) of each glyph number.
    pub(super) glyphs: Vec<u32>,
    pages: Vec<u16>,
    chars: Vec<u32>,
    /// Record properties of the same characters.
    props: Vec<u32>,
    /// Categories and positions of characters, as words with the category in the low byte, and the
    /// word of the characters left out.
    pub(super) categories: Vec<(Runs, u32)>,
    pub(super) automata: Vec<Automaton>,
    /// What steps look up.
    pub(super) tables: Vec<Vec<(u32, u32)>>,
    /// Where steps start in the code.
    pub(super) steps: Vec<usize>,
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
    pub(super) code: Vec<u32>,
    pub(super) starts: Vec<u16>,
    pub(super) triggers: Vec<Vec<Trigger>>,
    /// Operations of the legacy kern table, and whether each is for lines across.
    pub(super) kerns: Vec<(u32, bool)>,
    /// How many operations change glyphs. The others, after them, move them.
    substitutions: u32,
    /// How many operations rules and features run. The others are those of passes and of `kerns`.
    rules: u32,
    pub(super) kern_table: u32,
    pub(super) transducers: Vec<Transducer>,
    pub(super) rewriting: Vec<Pass>,
    pub(super) placing: Vec<Pass>,
    pub(super) choices: Vec<Choice>,
    pub(super) groups: Vec<Group>,
    /// What every grapheme's advance grows by, across and down.
    pub(super) tracking: [i32; 2],
    pub(super) features: Vec<u32>,
    pub(super) styles: Vec<Style>,
    pub(super) systems: Vec<System>,
    pub(super) setups: Vec<Setup>,
    /// Name, what steps are told of it, and setups to the right, to the left and down, one more than their places or
    /// zero for a script the font was compiled without.
    pub(super) scripts: Vec<(u32, [i32; PARAMETERS], [usize; 3])>,
}

impl Program {
    /// Unpacks a compiled font.
    pub fn new(bytes: &[u8]) -> Result<Self, Error> {
        let r = &mut Reader::new(bytes);
        if r.num() != VERSION {
            return Err(Error::Version);
        }
        let mut shared = Shared::font(r).ok_or(Error::Malformed)?;
        let numbers = if shared.design.is_fixed() {
            core::mem::take(&mut shared.numbers)
        } else {
            shared.numbers.clone()
        };
        let Numbers {
            lanes: [advances, heights, origins, facts, carets],
            values,
            points,
            boxes,
        } = numbers;
        let mut program = Self {
            position: Vec::new(),
            cases: shared.design.cases_at(&[]),
            shared: Arc::new(shared),
            advances,
            heights,
            origins,
            facts,
            carets,
            values,
            points,
            boxes,
        };
        // The default of some fonts is not where nothing varies, and a few have regions that hold
        // everywhere.
        if !program.shared.design.is_fixed() {
            program.set_position(&program.normalize(&[]));
        }
        Ok(program)
    }

    pub fn facts(&self) -> Facts {
        let at = |i: usize| self.facts[i];
        Facts {
            units_per_em: self.units_per_em,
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

    /// How far along the line a glyph moves the pen.
    pub fn advance(&self, glyph: u16) -> Option<i32> {
        self.advances.get(glyph as usize).copied()
    }

    /// How far down a glyph moves the pen, and how far above the baseline it hangs from.
    pub fn vertical_metrics(&self, glyph: u16) -> Option<[i32; 2]> {
        let glyph = glyph as usize;
        Some([*self.heights.get(glyph)?, *self.origins.get(glyph)?])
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
        let carets = self.carets.get(range).unwrap_or_default();
        carets.iter().copied()
    }

    /// Whether vertical runs can be positioned.
    pub fn has_vertical_metrics(&self) -> bool {
        !self.heights.is_empty()
    }

    /// Left, top, width and height of a glyph, the height being negative, where it is known: see
    /// `Numbers::boxes`.
    pub fn extents(&self, glyph: u16) -> Option<[i32; 4]> {
        self.boxes
            .get(glyph as usize)
            .copied()
            .filter(|b| *b != NO_BOX)
    }
}

impl Shared {
    fn font(r: &mut Reader) -> Option<Self> {
        let count = r.count();
        let classes = r.count();
        let kinds = r.num() as usize;
        // A deleted glyph can have the class after the last.
        let all = classes.checked_mul(kinds).filter(|all| *all < CLASSES)? + 1;
        if !(1..=1 << 16).contains(&count) {
            return None;
        }
        let of = r.all(count);
        r.check(of.iter().all(|class| (*class as usize) < classes));
        let put_in = r.num();
        r.check((put_in as usize) < classes);
        let numbered = (0u32..).zip(of);
        let glyphs = numbered.map(|(g, class)| g | class << 16).collect();
        let [units_per_em, height_fallbacks] = [0; 2].map(|_| r.num());
        let n = r.count();
        let caret_glyphs: Vec<_> = r.ascending(n).into_iter().zip(r.ascending(n)).collect();
        let facts = r.lane(5);
        let carets = r.lane(caret_glyphs.last().map_or(0, |last| last.1 as usize));
        // Deleted glyphs have metrics too, the last.
        let advances = r.lane(count + 1);
        let upright = Upright::read(r, count + 1);
        let boxes = extents(r);
        if r.short || boxes.len() > count {
            return None;
        }
        let mut line = Line::default();
        let [heights, origins] = upright.map_or_else(Default::default, |upright| {
            line = upright.line();
            upright.place(count + 1, &boxes)
        });
        let numbers = Numbers {
            lanes: [advances, heights, origins, facts, carets],
            values: Vec::new(),
            // The first stands for none.
            points: vec![[0.0; 2]],
            boxes,
        };
        let mut program = Self {
            unicode: Unicode::new(),
            units_per_em: units_per_em as u16,
            height_fallbacks: height_fallbacks as u8,
            caret_glyphs,
            numbers,
            design: Design::default(),
            upem: units_per_em as i32,
            classes,
            kinds,
            glyphs,
            put_in: put_in << 16,
            pages: vec![0; CHARACTERS as usize / PAGE],
            chars: vec![MISSING; PAGE],
            props: Vec::new(),
            categories: Vec::new(),
            automata: Vec::new(),
            tables: Vec::new(),
            steps: Vec::new(),
            sequences: Vec::new(),
            sets: Vec::new(),
            stride: all.div_ceil(32),
            kern_class: Vec::new(),
            columns: Vec::new(),
            cells: Vec::new(),
            entries: Vec::new(),
            seconds: Vec::new(),
            both: Vec::new(),
            ops: Vec::new(),
            code: Vec::new(),
            starts: Vec::new(),
            triggers: Vec::new(),
            kerns: Vec::new(),
            substitutions: 0,
            rules: 0,
            kern_table: 0,
            transducers: Vec::new(),
            rewriting: Vec::new(),
            placing: Vec::new(),
            choices: Vec::new(),
            groups: Vec::new(),
            tracking: [0; 2],
            features: Vec::new(),
            styles: Vec::new(),
            systems: Vec::new(),
            setups: Vec::new(),
            scripts: Vec::new(),
        };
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
                let glyph_of = *program.glyphs.get(glyph as usize)?;
                r.check(((glyph_of >> 16) as usize) < MAPPED_CLASSES);
                program.map(end, glyph_of);
                end += 1;
                glyph += 1;
            }
        }
        for _ in 0..r.count() {
            program
                .sequences
                .push([r.num(), r.num(), *program.glyphs.get(r.num() as usize)?]);
        }
        let sets = r.count();
        program.sets = vec![0; r.table(sets, program.stride)?];
        r.check(sets > BASES);
        for set in 0..sets {
            let n = r.count();
            for class in r.ascending(n) {
                if class as usize >= all {
                    return None;
                }
                program.sets[set * program.stride + class as usize / 32] |= 1 << (class % 32);
            }
        }
        let most = program.kerning(r)?;
        program.operations(r, sets as u32, &most)?;
        for _ in 0..program.ops.len() {
            let triggers = (0..r.count()).map(|_| {
                let n = r.count();
                let start = r.ascending(n);
                let n = r.num().saturating_sub(1) as usize;
                Trigger {
                    start,
                    next: r.ascending(n),
                }
            });
            let triggers: Vec<Trigger> = triggers.collect();
            let is_known = |t: &Trigger| {
                let last = [&t.start, &t.next].map(|list| list.last().map_or(0, |c| *c as usize));
                last.iter().all(|class| *class < all)
            };
            // A round has a bit for each.
            r.check(triggers.len() <= 32 && triggers.iter().all(is_known));
            program.triggers.push(triggers);
        }
        // They come last.
        let kerns = r.count();
        let first = program.ops.len().checked_sub(kerns)? as u32;
        r.check(first >= program.rules && (first..).take(kerns).all(|op| program.places(op)));
        program.kerns = (first..)
            .zip(r.all(kerns))
            .map(|(op, across)| (op, across != 0))
            .collect();
        program.kern_table = r.num();
        program.passes(r)?;
        program.languages(r);
        program.behaviour(r)?;
        program.design = Design::read(r, line, &program.numbers)?;
        if r.short || !r.bytes.is_empty() || !program.is_linked() {
            return None;
        }
        program.settle_characters();
        Some(program)
    }

    fn map(&mut self, c: u32, glyph: u32) {
        let page = c as usize / PAGE;
        if self.pages[page] == 0 {
            self.pages[page] = (self.chars.len() / PAGE) as u16;
            self.chars.resize(self.chars.len() + PAGE, MISSING);
        }
        self.chars[self.pages[page] as usize * PAGE + c as usize % PAGE] = glyph;
    }

    /// Finds the properties of mapped characters, and marks those that need more than their glyph.
    fn settle_characters(&mut self) {
        let mut props = vec![0; self.chars.len()];
        for (page, block) in self.pages.iter().enumerate().filter(|p| *p.1 != 0) {
            for i in 0..PAGE {
                let c = (page * PAGE + i) as u32;
                let at = *block as usize * PAGE + i;
                props[at] = self.unicode.props(c);
                let glyph = &mut self.chars[at];
                let marks = MARKS * self.stride + (*glyph >> 21) as usize;
                if Unicode::steers(c, props[at])
                    || *glyph != MISSING && self.sets[marks] >> (*glyph >> 16 & 31) & 1 != 0
                {
                    *glyph |= SPECIAL;
                }
            }
        }
        self.props = props;
    }

    /// Record properties of a character.
    #[inline(always)]
    pub(super) fn props(&self, c: u32) -> u32 {
        match self.pages.get(c as usize / PAGE).copied().unwrap_or(0) {
            0 => self.unicode.props(c),
            page => self.props[page as usize * PAGE + c as usize % PAGE],
        }
    }

    /// Values of pairs. Returns the greatest number of a value each entry gives.
    fn kerning(&mut self, r: &mut Reader) -> Option<Vec<u32>> {
        let classes = r.count();
        let count = self.glyphs.len();
        self.kern_class = r.all(count).into_iter().map(|c| c as u16).collect();
        r.check(
            self.kern_class
                .iter()
                .all(|c| (*c as usize) < classes || classes == 0),
        );
        let maps = r.count();
        let cells = r.table(maps, classes)?;
        self.columns = r.all(cells).into_iter().map(|c| c as u16).collect();
        if r.short {
            return None;
        }
        // Where the columns of each row start, and the greatest value in it.
        let mut rows = Vec::new();
        for _ in 0..r.count() {
            let map = r.num() as usize;
            let n = r.count();
            let values = r.all(n);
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
                let value = r.num();
                second.1 = value as u16;
                *most = value.max(*most);
            }
        }
        let mut values = vec![[0; 4]; r.count()];
        for side in 0..4 {
            values
                .iter_mut()
                .for_each(|value| value[side] = r.signed() as i16 as i32);
        }
        self.numbers.values = values.into_iter().map(Value::new).collect();
        let n = r.count();
        self.both = r.all(n).into_iter().zip(r.all(n)).collect();
        let values = self.numbers.values.len() as u32;
        r.check(self.both.iter().all(|b| b.0.max(b.1 >> 1) < values));
        Some(most)
    }

    /// Reads the operations, and checks every number in them: the machine trusts them.
    fn operations(&mut self, r: &mut Reader, sets: u32, most: &[u32]) -> Option<()> {
        let glyphs = self.glyphs.len();
        let are_glyphs = |list: &[u32]| list.iter().all(|glyph| (*glyph as usize) < glyphs);
        let are_sets = |list: &[u32]| list.iter().all(|set| *set < sets);
        let values = self.numbers.values.len() as u32;
        self.substitutions = r.num();
        self.rules = r.num();
        // Operations that rules run, and those rules.
        let mut runs = Vec::new();
        for number in 0..r.count() as u32 {
            let kind = r.num() as u8;
            let skip = r.num();
            r.check(skip < sets);
            let changes = matches!(kind, SINGLE | ALTERNATE | MULTIPLE | REVERSE);
            r.check(if number < self.rules {
                kind < KERN && (kind == MATCH || changes == (number < self.substitutions))
            } else {
                matches!(kind, SINGLE | KERN | MACHINE)
            });
            if r.short {
                return None;
            }
            let mut op = Op {
                kind,
                skip,
                at: self.code.len(),
                starts: self.starts.len(),
            };
            let code = &mut self.code;
            match kind {
                SINGLE => {
                    let n = r.count();
                    code.push(n as u32);
                    r.column(n, Shape::Ascending, code);
                    let to = code.len();
                    r.column(n, Shape::Deltas, code);
                    // Passes delete glyphs too.
                    let is_pass = number >= self.rules;
                    let is = |glyph: &u32| are_glyphs(&[*glyph]) || is_pass && *glyph == GONE;
                    r.check(code[to..].iter().all(is));
                }
                ALTERNATE | MULTIPLE => {
                    let n = r.count();
                    code.push(n as u32);
                    r.column(n, Shape::Ascending, code);
                    // Where the glyphs of each end, counted from the first of all.
                    r.column(n, Shape::Ascending, code);
                    let all = if n == 0 {
                        0
                    } else {
                        code[code.len() - 1] as usize
                    };
                    let to = code.len();
                    r.column(all, Shape::Deltas, code);
                    r.check(are_glyphs(&code[to..]));
                }
                POSITION => {
                    let n = r.count();
                    code.push(n as u32);
                    r.column(n, Shape::Ascending, code);
                    let from = code.len();
                    r.column(n, Shape::Plain, code);
                    r.check(code[from..].iter().all(|value| *value < values));
                }
                PAIR | PAIR_BOTH | KERN => {
                    if kind == KERN {
                        code.push(r.num());
                    }
                    self.starts.resize(op.starts + r.table(1, glyphs)?, 0);
                    let limit = if kind == PAIR_BOTH {
                        self.both.len() as u32
                    } else {
                        values
                    };
                    let n = r.count();
                    let firsts = r.ascending(n);
                    let starts = &mut self.starts[op.starts..];
                    for (first, entry) in firsts.into_iter().zip(r.deltas(n)) {
                        r.check(*most.get(entry as usize)? < limit);
                        *starts.get_mut(first as usize)? = u16::try_from(entry + 1).ok()?;
                    }
                }
                MATCH => {
                    let count = r.count();
                    let table = code.len();
                    code.resize(table + count, 0);
                    for set in 0..count {
                        code[table + set] = code.len() as u32;
                        let kind = r.num();
                        code.push(kind);
                        let filtered = kind == Kind::LigatureFiltered as u32;
                        let filter = if filtered { r.num() } else { 0 };
                        r.check(filter < sets);
                        code.push(filter);
                        let rules = r.count();
                        code.push(rules as u32);
                        for _ in 0..rules {
                            let counts = [0; 3].map(|_| r.count());
                            r.check(counts[0] < LONGEST);
                            code.extend(counts.map(|n| n as u32));
                            let action = code.len();
                            code.push(0);
                            r.column(counts.iter().sum(), Shape::Plain, code);
                            r.check(are_sets(&code[action + 1..]));
                            let what = r.num();
                            if what & 1 != 0 {
                                r.check(are_glyphs(&[what >> 1]) && number < self.substitutions);
                                code[action] = LIGATE | what >> 1;
                            } else {
                                code[action] = what >> 1;
                                let from = code.len();
                                r.column(what as usize, Shape::Plain, code);
                                let records = code[from..].chunks_exact(2);
                                runs.extend(records.map(|record| (number, record[1])));
                            }
                        }
                    }
                }
                REVERSE => {
                    let rules = r.count();
                    code.push(rules as u32);
                    for _ in 0..rules {
                        // `size backs aheads`, sets, then glyphs and what they become.
                        let head = code.len();
                        code.push(0);
                        let around = [0; 2].map(|_| r.count());
                        code.extend(around.map(|n| n as u32));
                        r.column(around.iter().sum(), Shape::Plain, code);
                        r.check(are_sets(&code[head + 3..]));
                        let n = r.count();
                        code.push(n as u32);
                        r.column(n, Shape::Ascending, code);
                        let to = code.len();
                        r.column(n, Shape::Deltas, code);
                        r.check(are_glyphs(&code[to..]));
                        code[head] = (code.len() - head) as u32;
                    }
                }
                CURSIVE => {
                    // Which end stays on the line, then tables of `glyphs`, entries and exits.
                    code.push(r.num());
                    let tables = r.count();
                    code.push(tables as u32);
                    for _ in 0..tables {
                        let n = r.count();
                        code.push(n as u32);
                        r.column(n, Shape::Ascending, code);
                        points(r, n, &mut self.numbers.points, code);
                        points(r, n, &mut self.numbers.points, code);
                    }
                }
                MACHINE => code.push(r.num()),
                _ => {
                    // The set a mark is looked for past.
                    let past = if kind == MARK_MARK { r.num() } else { 0 };
                    r.check(past < sets);
                    code.push(past);
                    let tables = r.count();
                    code.push(tables as u32);
                    for _ in 0..tables {
                        // `size marks classes bases`, then columns.
                        let head = code.len();
                        code.resize(head + 4, 0);
                        let marks = r.count();
                        r.column(marks, Shape::Ascending, code);
                        let classes = r.num() as usize;
                        r.column(marks, Shape::Plain, code);
                        code.extend(pairs(r, marks, &mut self.numbers.points));
                        let bases = r.count();
                        r.column(bases, Shape::Ascending, code);
                        // One more than the parts of each base, and above it where the points of
                        // its last part end.
                        let first = code.len();
                        if kind == MARK_LIGATURE {
                            r.column(bases, Shape::Plain, code);
                        } else {
                            code.resize(first + bases, 2);
                        }
                        let mut end = 0;
                        for parts in &mut code[first..] {
                            let points = (parts.saturating_sub(1) as usize).checked_mul(classes)?;
                            end += points;
                            if *parts > 255 || end >= 1 << 24 {
                                return None;
                            }
                            *parts |= (end as u32) << 8;
                        }
                        points(r, end, &mut self.numbers.points, code);
                        code[head] = (code.len() - head) as u32;
                        code[head + 1] = marks as u32;
                        code[head + 2] = classes as u32;
                        code[head + 3] = bases as u32;
                    }
                }
            }
            if !matches!(kind, PAIR | PAIR_BOTH | KERN) {
                op.starts = 0;
            }
            self.ops.push(op);
        }
        let rules = self.rules;
        let is_near = |(rule, op): &(u32, u32)| {
            *op < rules && (*rule < self.substitutions) == (*op < self.substitutions)
        };
        r.check(runs.iter().all(is_near));
        for op in &mut self.ops {
            if op.kind == MACHINE {
                op.starts = self.transducers.len();
                let transducer =
                    Transducer::read(r, [self.classes, self.kinds, glyphs], &mut self.code)?;
                self.transducers.push(transducer);
            }
            if op.kind != MATCH {
                continue;
            }
            op.starts = self.starts.len();
            self.starts
                .resize(op.starts + r.table(self.kinds, self.classes)?, 0);
            let n = r.count();
            let classes = r.ascending(n);
            let mut lists_named = 0;
            for (class, list) in classes.into_iter().zip(r.all(n)) {
                let list = u16::try_from(list).ok()?.checked_add(1)?;
                lists_named = lists_named.max(list as usize);
                for kind in 0..self.kinds {
                    let start = op.starts + kind * self.classes + class as usize;
                    *self.starts.get_mut(start)? = list;
                }
            }
            // Lists follow a table of their places, each a count and the places of its sets.
            let sets = op.at;
            op.at = self.code.len();
            let lists = r.count();
            r.check(lists_named <= lists);
            self.code.resize(op.at + lists, 0);
            for list in 0..lists {
                self.code[op.at + list] = self.code.len() as u32;
                let n = r.count();
                self.code.push(n as u32);
                for set in r.ascending(n) {
                    let set = self.code[sets..op.at].get(set as usize)?;
                    self.code.push(*set);
                }
            }
        }
        (!r.short).then_some(())
    }

    /// Whether an operation that is not a rule's changes glyphs, or only moves them.
    fn changes(&self, op: u32) -> bool {
        let is_own = op >= self.rules;
        self.ops.get(op as usize).is_some_and(|op| match op.kind {
            SINGLE => is_own,
            MACHINE => !self.transducers[op.starts].places,
            _ => false,
        })
    }

    fn places(&self, op: u32) -> bool {
        self.ops.get(op as usize).is_some_and(|op| match op.kind {
            KERN => true,
            MACHINE => !self.transducers[op.starts].changes,
            _ => false,
        })
    }

    fn passes(&mut self, r: &mut Reader) -> Option<()> {
        let sets = self.sets.len() / self.stride;
        let groups = r.count();
        for is_placing in [false, true] {
            let mut list = Vec::new();
            for _ in 0..r.count() {
                let [op, starts, says, group, bits] = [0; 5].map(|_| r.num());
                let is = |bit: u32| says & bit != 0;
                list.push(Pass {
                    op: op as usize,
                    starts,
                    starts_gone: is(STARTS_GONE),
                    along: [is(ACROSS), is(DOWN)],
                    turned: [is(TURNED_FORWARD), is(TURNED_BACKWARD)],
                    group: group as usize,
                    bits,
                });
                let is_right = if is_placing {
                    self.places(op)
                } else {
                    self.changes(op)
                };
                if !is_right || starts as usize >= sets {
                    return None;
                }
            }
            if is_placing {
                self.placing = list;
            } else {
                self.rewriting = list;
            }
        }
        if self.rewriting.iter().any(|pass| pass.group >= groups) {
            return None;
        }
        for _ in 0..r.count() {
            let [tag, least, key, step, family] = [0; 5].map(|_| r.num());
            self.choices.push(Choice {
                tag,
                least,
                key,
                step,
                family,
            });
        }
        for _ in 0..groups {
            let flags = r.num();
            let switches = (0..r.count()).map(|_| [0; 3].map(|_| r.num()));
            self.groups.push(Group {
                flags,
                switches: switches.collect(),
            });
        }
        self.tracking = [0; 2].map(|_| r.signed());
        Some(())
    }

    /// Whether everything a request can name is there.
    fn is_linked(&self) -> bool {
        let is_slot = |slot: &u32| *slot as usize <= made_up(self.features.len());
        let sets = self.sets.len() / self.stride;
        let (steps, tables) = (self.steps.len() as u32, self.tables.len() as u32);
        let split_ends = |(c, _): &(u32, u32), table: &[(u32, u32)]| {
            let next = |c: &u32| match script::find(table, *c) {
                Some(0) => None,
                Some(first) => Some(first),
                None => self.unicode.split(*c).map(|halves| halves.0),
            };
            core::iter::successors(Some(*c), next).nth(16).is_none()
        };
        let is_style = |style: &Style| {
            let table = (style.splits as usize).wrapping_sub(1);
            let splits = self.tables.get(table).map_or(&[][..], |table| table);
            style.steps.iter().all(|step| *step <= steps)
                && style.splits.max(style.joins_pairs) <= tables
                && splits.iter().all(|entry| split_ends(entry, splits))
        };
        let is_system = |system: &System| {
            let is_op = |(op, slots): &(u32, Vec<u32>)| {
                // One that no feature switches is a step, by its place and one more.
                if slots.is_empty() {
                    return (1..=steps).contains(op);
                }
                *op < self.rules && slots.iter().all(is_slot)
            };
            let is_test = |test: &(u32, Vec<u32>)| test.1.iter().all(|set| (*set as usize) < sets);
            system.ops.iter().all(is_op) && system.tests.iter().all(is_test)
        };
        // Substitutions and what moves glyphs are kept apart.
        let is_of = |system: u32, table: usize| {
            self.systems.get(system as usize).is_some_and(|system| {
                let others = system.others.iter().map(|other| *other as usize);
                let mut all = others.map(|other| self.systems.get(other));
                let is_all_of = |system: &System| {
                    let ops = system.ops.iter().filter(|op| !op.1.is_empty());
                    let mut changes = ops.map(|op| op.0 < self.substitutions);
                    changes.all(|changes| changes == (table == 0))
                };
                is_all_of(system) && all.all(|other| other.is_some_and(is_all_of))
            })
        };
        let is_setup = |setup: &Setup| {
            let mut both = setup.systems.iter().enumerate();
            setup.style < self.styles.len()
                && both.all(|(table, (default, others))| {
                    is_of(*default, table) && others.iter().all(|other| is_of(other.1, table))
                })
        };
        let mut setups = self.scripts.iter().flat_map(|script| script.2);
        self.styles.iter().all(is_style)
            && self.systems.iter().all(is_system)
            && self.setups.iter().all(is_setup)
            && setups.all(|setup| setup <= self.setups.len())
    }

    fn languages(&mut self, r: &mut Reader) {
        let names = r.count();
        self.features = r.all(names);
        for _ in 0..r.count() {
            let n = r.count();
            let features = r.ascending(n);
            let ops = (0..r.count()).map(|_| {
                let op = r.num();
                let n = r.count();
                (op, r.ascending(n))
            });
            let ops = ops.collect();
            let tests = (0..r.count()).map(|_| {
                let slot = r.num();
                let n = r.count();
                (slot, r.all(n))
            });
            let tests = tests.collect();
            let n = r.count();
            let others = r.all(n);
            self.systems.push(System {
                features,
                ops,
                tests,
                others,
            });
        }
        for _ in 0..r.count() {
            let [style, version] = [0; 2].map(|_| r.num());
            let systems = [0; 2].map(|_| {
                let default = r.num();
                let languages = (0..r.count()).map(|_| (r.num(), r.num()));
                (default, languages.collect())
            });
            let how = r.num();
            self.setups.push(Setup {
                style: style as usize,
                version,
                systems,
                from: how & !REWRITES,
                rewrites: how & REWRITES != 0,
            });
        }
        for _ in 0..r.count() {
            let name = r.num();
            let parameters = [0; PARAMETERS].map(|_| r.num() as i32);
            let setups = [0; 3].map(|_| r.num() as usize);
            self.scripts.push((name, parameters, setups));
        }
    }

    /// Reads what its scripts need: categories of characters, automata, tables and steps, and what
    /// each style of shaping asks for.
    fn behaviour(&mut self, r: &mut Reader) -> Option<()> {
        for _ in 0..r.count() {
            let other = r.num();
            self.categories.push((r.runs(), other));
        }
        for _ in 0..r.count() {
            self.automata.push(Automaton::read(r)?);
        }
        for _ in 0..r.count() {
            let n = r.count();
            let keys = r.ascending(n);
            self.tables.push(keys.into_iter().zip(r.all(n)).collect());
        }
        for _ in 0..r.count() {
            let n = r.count();
            let code = r.all(n);
            self.link(code)?;
        }
        for _ in 0..r.count() {
            let [way, asks] = [0; 2].map(|_| r.num());
            let steps = [0; 4].map(|_| r.num());
            let [splits, joins_pairs] = [0; 2].map(|_| r.num());
            let n = r.count();
            let says: Vec<_> = r.ascending(n).into_iter().zip(r.all(n)).collect();
            let of = |name: &u32| {
                let says = script::find(&says, *name).unwrap_or(ON_REQUEST);
                // Left to chance only for hosts that ask for it, else on request.
                let is_left_out = says & RANDOM != 0 && !cfg!(feature = "rand");
                if is_left_out {
                    ON_REQUEST
                } else {
                    says
                }
            };
            if steps.iter().any(|step| *step as usize > self.steps.len()) {
                return None;
            }
            self.styles.push(Style {
                way,
                asks,
                steps,
                splits,
                joins_pairs,
                features: self.features.iter().map(of).collect(),
            });
        }
        Some(())
    }

    /// Checks the instructions of a step, and has them name features by their places in the font.
    fn link(&mut self, mut code: Vec<u32>) -> Option<()> {
        let mut starts = vec![false; code.len()];
        let mut jumps = Vec::new();
        let mut at = 0;
        let mut last = JUMP;
        while at < code.len() {
            starts[at] = true;
            last = code[at];
            let shape = SHAPES.get(last as usize)?;
            at += 1;
            for kind in *shape {
                let word = *code.get(at)?;
                let mut names = 0..0;
                let is_right = match kind {
                    b'r' => (word as usize) < REGISTERS,
                    b'v' => word & 1 != 0 || (word as usize >> 1) < REGISTERS,
                    b'f' => word < FIELDS,
                    b't' => word < TESTS,
                    b'o' => (ADD..=WITHOUT).contains(&word),
                    b'a' => (word as usize) < self.automata.len(),
                    b'l' => (word as usize) < self.tables.len(),
                    b'n' => {
                        names = at..at + 1;
                        true
                    }
                    b's' => {
                        names = at + 1..(at + 1).checked_add(word as usize)?;
                        true
                    }
                    b'g' => {
                        jumps.push(word as usize);
                        true
                    }
                    _ => true,
                };
                if !is_right {
                    return None;
                }
                at = names.end.max(at + 1);
                for name in code.get_mut(names)? {
                    let slot = self.features.binary_search(name);
                    *name = slot.map_or(0, |slot| slot as u32 + 1);
                }
            }
        }
        if last != END || !jumps.iter().all(|to| starts.get(*to) == Some(&true)) {
            return None;
        }
        self.steps.push(self.code.len());
        self.code.append(&mut code);
        Some(())
    }

    /// The packed form of a glyph written over another, or over one that counts as `kind`.
    #[inline]
    pub(super) fn over(&self, glyph: u32, old: u32, kind: Option<u32>) -> u32 {
        let new = self.glyphs[glyph as usize];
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
}

/// What a program says of vertical text.
struct Upright {
    /// How far above the baseline the line starts and ends.
    line: [i32; 2],
    heights: Option<Vec<i32>>,
    origins: Option<Vec<i32>>,
}

impl Upright {
    #[inline(never)]
    fn read(r: &mut Reader, count: usize) -> Option<Self> {
        let says = r.num();
        if says == 0 {
            return None;
        }
        Some(Self {
            line: [r.signed(), r.signed()],
            heights: (says & LISTS_HEIGHTS != 0).then(|| mostly_one(r, count)),
            origins: (says & LISTS_ORIGINS != 0).then(|| mostly_one(r, count)),
        })
    }

    /// What is to be worked out again wherever the font moves to.
    fn line(&self) -> Line {
        Line {
            sides: self.line.map(|side| (side, 0)),
            gives_heights: self.heights.is_none(),
            gives_origins: self.origins.is_none(),
        }
    }

    /// The height and origin of each glyph.
    fn place(self, count: usize, extents: &[[i32; 4]]) -> [Vec<i32>; 2] {
        let line = self.line.map(i32::wrapping_abs);
        let high = line[0].wrapping_add(line[1]);
        let center = |g: usize| centered(line, extents.get(g).copied().unwrap_or(NO_BOX));
        [
            self.heights.unwrap_or_else(|| vec![high; count]),
            self.origins
                .unwrap_or_else(|| (0..count).map(center).collect()),
        ]
    }
}

/// How far above the baseline a glyph hangs from that is in the middle of the line.
pub(super) fn centered([above, below]: [i32; 2], shape: [i32; 4]) -> i32 {
    match shape {
        NO_BOX => above,
        [_, top, _, height] => {
            let room = above.saturating_add(below) as i64 + height as i64;
            let most = i32::MIN as i64..=i32::MAX as i64;
            (top as i64 + (room >> 1)).clamp(*most.start(), *most.end()) as i32
        }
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
fn extents(r: &mut Reader) -> Vec<[i32; 4]> {
    let n = r.count();
    let present = r.all(n);
    let exists = |p: &u32| if *p == 0 { NO_BOX } else { [0; 4] };
    let mut boxes: Vec<_> = present.iter().map(exists).collect();
    // Top and bottom, then the sides of those that may be marks.
    for (side, least) in [(1, 1), (3, 1), (0, 2), (2, 2)] {
        let glyphs = boxes.iter_mut().zip(&present);
        for (extents, _) in glyphs.filter(|b| *b.1 >= least) {
            extents[side] = r.signed();
        }
    }
    let there = boxes.iter_mut().zip(&present).filter(|b| *b.1 != 0);
    there.for_each(|(extents, _)| extents[3] = extents[3].wrapping_sub(extents[1]));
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
fn pairs(r: &mut Reader, n: usize, all: &mut Vec<[f32; 2]>) -> core::ops::Range<u32> {
    let first = all.len() as u32;
    let across = r.deltas(n);
    let points = across.into_iter().zip(r.deltas(n));
    all.extend(points.map(|(x, y)| [x, y].map(|v| v as i16 as f32)));
    first..all.len() as u32
}

/// Which of a number of points there are, then those.
#[inline(never)]
fn points(r: &mut Reader, n: usize, all: &mut Vec<[f32; 2]>, code: &mut Vec<u32>) {
    let present = r.all(n);
    let count = present.iter().filter(|p| **p != 0).count();
    let mut points = pairs(r, count, all);
    code.extend(present.into_iter().map(|p| {
        if p != 0 {
            points.next().unwrap_or(ABSENT)
        } else {
            ABSENT
        }
    }));
}
