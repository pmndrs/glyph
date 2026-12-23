//! Unpacks a program into the tables the machine indexes.

use super::automaton::{Automaton, Transducer};
use super::passes::{Choice, Group, Pass};
use super::script;
use super::unicode::Unicode;
use super::wire::*;
use super::Error;
use alloc::vec;
use alloc::vec::Vec;

/// Reads LEB128 numbers in the shapes the compiler writes. Reading past the end sets `short`.
pub(super) struct Reader<'a> {
    pub bytes: &'a [u8],
    pub short: bool,
}

impl Reader<'_> {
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
    pub fn signed(&mut self) -> i32 {
        let v = self.num();
        (v >> 1) as i32 ^ -((v & 1) as i32)
    }
    /// Appends a column of numbers.
    #[inline(never)]
    pub fn column(&mut self, n: usize, shape: Shape, to: &mut Vec<u32>) {
        let mut last = 0u32;
        to.reserve(n);
        for _ in 0..n {
            let value = self.num();
            last = match shape {
                Shape::Plain => value,
                Shape::Ascending => last.wrapping_add(value),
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
    /// Steps, by their place and one more: before normalization, once marks are in order, and once
    /// glyphs have their masks.
    pub steps: [u32; 3],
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
    /// Glyphs, as sets, that features would replace whatever is around them.
    pub tests: Vec<(u32, Vec<u32>)>,
}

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

/// A loaded font.
pub struct Program {
    pub(super) unicode: Unicode,
    facts: Facts,
    /// Ligatures with carets, and where those of each end.
    caret_glyphs: Vec<(u32, u32)>,
    carets: Vec<u32>,
    pub(super) upem: i32,
    /// Classes of glyphs that are what their character makes them, or all there are.
    pub(super) classes: usize,
    /// How often the classes repeat: see `AS_BASE`.
    pub(super) kinds: usize,
    /// The packed glyph (see `Glyph::id`) of each glyph number.
    pub(super) glyphs: Vec<u32>,
    pub(super) advances: Vec<u32>,
    /// Vertical advance and origin.
    pub(super) vertical: Vec<(u32, u32)>,
    /// Boxes of glyphs as `[left, top, width, height]`, for fonts whose marks are placed by
    /// them. Heights are negative.
    pub(super) extents: Vec<[i32; 4]>,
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
    pub(super) values: Vec<[i32; 4]>,
    /// What `PAIR_BOTH` says instead of a value: one for each glyph, the second doubled and one
    /// more when it moves past that glyph.
    pub(super) both: Vec<(u32, u32)>,
    pub(super) ops: Vec<Op>,
    pub(super) code: Vec<u32>,
    pub(super) starts: Vec<u16>,
    pub(super) triggers: Vec<Vec<Trigger>>,
    /// Operations of the legacy kern table, and whether each is for lines across.
    pub(super) kerns: Vec<(u32, bool)>,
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
    /// Name, what steps are told of it, and setups across and down, one more than their places or
    /// zero for a script the font was compiled without.
    pub(super) scripts: Vec<(u32, [i32; PARAMETERS], [usize; 2])>,
}

impl Program {
    /// Unpacks a compiled font.
    pub fn new(bytes: &[u8]) -> Result<Self, Error> {
        let r = &mut Reader {
            bytes,
            short: false,
        };
        if r.num() != VERSION {
            return Err(Error::Version);
        }
        Self::font(r).ok_or(Error::Malformed)
    }

    fn font(r: &mut Reader) -> Option<Self> {
        let count = r.count();
        let classes = r.count();
        let kinds = r.num() as usize;
        let glyphs = (0..count).map(|g| g as u32 | r.num() << 16).collect();
        let facts = Facts {
            units_per_em: r.num() as u16,
            ascender: r.signed() as i16,
            descender: r.signed() as i16,
            line_gap: r.signed() as i16,
            cap_height: r.num() as u16,
            x_height: r.num() as u16,
            height_fallbacks: r.num() as u8,
        };
        let n = r.count();
        let caret_glyphs: Vec<_> = r.ascending(n).into_iter().zip(r.ascending(n)).collect();
        let carets = r.deltas(caret_glyphs.last().map_or(0, |last| last.1 as usize));
        // Deleted glyphs have metrics too, the last.
        let advances = r.deltas(count + 1);
        let upright = Upright::read(r, count + 1);
        let extents = extents(r);
        let vertical = upright.map_or(Vec::new(), |upright| upright.place(count + 1, &extents));
        let mut program = Self {
            unicode: Unicode::new(),
            facts,
            caret_glyphs,
            carets,
            upem: facts.units_per_em as i32,
            classes,
            kinds,
            glyphs,
            advances,
            vertical,
            extents,
            pages: vec![0; 0x110000 / PAGE],
            chars: vec![MISSING; PAGE],
            props: Vec::new(),
            categories: Vec::new(),
            automata: Vec::new(),
            tables: Vec::new(),
            steps: Vec::new(),
            sequences: Vec::new(),
            sets: Vec::new(),
            // A deleted glyph can have the class after the last.
            stride: (classes * kinds + 1).div_ceil(32),
            kern_class: Vec::new(),
            columns: Vec::new(),
            cells: Vec::new(),
            entries: Vec::new(),
            seconds: Vec::new(),
            values: Vec::new(),
            both: Vec::new(),
            ops: Vec::new(),
            code: Vec::new(),
            starts: Vec::new(),
            triggers: Vec::new(),
            kerns: Vec::new(),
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
            run.1 = r.num() + 1;
        }
        let mut glyph = 0i32;
        for (gap, n) in runs {
            end += gap;
            glyph += r.signed();
            for _ in 0..n {
                program.map(end, *program.glyphs.get(glyph as usize)?);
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
        program.sets = vec![0; sets * program.stride];
        for set in 0..sets {
            let n = r.count();
            for class in r.ascending(n) {
                program.sets[set * program.stride + class as usize / 32] |= 1 << (class % 32);
            }
        }
        program.kerning(r);
        program.operations(r)?;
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
            let triggers = triggers.collect();
            program.triggers.push(triggers);
        }
        // They come last.
        let kerns = r.count();
        let first = program.ops.len().saturating_sub(kerns) as u32;
        program.kerns = (first..)
            .zip(r.all(kerns))
            .map(|(op, across)| (op, across != 0))
            .collect();
        program.kern_table = r.num();
        program.passes(r)?;
        program.languages(r);
        program.behaviour(r)?;
        program.settle_characters();
        (!r.short && r.bytes.is_empty()).then_some(program)
    }

    pub fn facts(&self) -> Facts {
        self.facts
    }

    /// One more than the last glyph shaping can give: most often how many the font has, but some
    /// fonts have rules that write glyphs beyond those.
    pub fn glyph_count(&self) -> usize {
        self.glyphs.len()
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
        carets.iter().map(|caret| *caret as i32)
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
        match self.pages[c as usize / PAGE] {
            0 => self.unicode.props(c),
            page => self.props[page as usize * PAGE + c as usize % PAGE],
        }
    }

    fn kerning(&mut self, r: &mut Reader) {
        let classes = r.count();
        self.kern_class = (0..self.glyphs.len()).map(|_| r.num() as u16).collect();
        let maps = r.count();
        self.columns = (0..maps * classes).map(|_| r.num() as u16).collect();
        let rows: Vec<_> = (0..r.count())
            .map(|_| {
                let columns = r.num() * classes as u32;
                let row = self.cells.len() as u32 + 1;
                for _ in 0..r.count() {
                    self.cells.push(r.num() as u16);
                }
                (row, columns)
            })
            .collect();
        let count = r.count();
        for row in r.all(count) {
            let (row, columns) = match row.checked_sub(1) {
                Some(row) => rows.get(row as usize).copied().unwrap_or_default(),
                None => (0, 0),
            };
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
        self.seconds
            .iter_mut()
            .for_each(|second| second.1 = r.num() as u16);
        self.values = vec![[0; 4]; r.count()];
        for side in 0..4 {
            self.values
                .iter_mut()
                .for_each(|value| value[side] = r.signed() as i16 as i32);
        }
        let n = r.count();
        self.both = r.all(n).into_iter().zip(r.all(n)).collect();
    }

    fn operations(&mut self, r: &mut Reader) -> Option<()> {
        for _ in 0..r.count() {
            let kind = r.num() as u8;
            let skip = r.num();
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
                    r.column(n, Shape::Deltas, code);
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
                    r.column(all, Shape::Deltas, code);
                }
                POSITION => {
                    let n = r.count();
                    code.push(n as u32);
                    r.column(n, Shape::Ascending, code);
                    r.column(n, Shape::Plain, code);
                }
                PAIR | PAIR_BOTH | KERN => {
                    if kind == KERN {
                        code.push(r.num());
                    }
                    self.starts.resize(op.starts + self.glyphs.len(), 0);
                    let n = r.count();
                    let firsts = r.ascending(n);
                    let starts = &mut self.starts[op.starts..];
                    for (first, entry) in firsts.into_iter().zip(r.deltas(n)) {
                        let Some(start) = starts.get_mut(first as usize) else {
                            r.short = true;
                            break;
                        };
                        *start = entry as u16 + 1;
                    }
                }
                MATCH => {
                    let sets = r.count();
                    let table = code.len();
                    code.resize(table + sets, 0);
                    for set in 0..sets {
                        code[table + set] = code.len() as u32;
                        let kind = r.num();
                        code.push(kind);
                        let filtered = kind == Kind::LigatureFiltered as u32;
                        code.push(if filtered { r.num() } else { 0 });
                        let rules = r.num();
                        code.push(rules);
                        for _ in 0..rules {
                            r.column(3, Shape::Plain, code);
                            let action = code.len();
                            let operands = code[action - 3..].iter().sum::<u32>() as usize;
                            code.push(0);
                            r.column(operands, Shape::Plain, code);
                            let what = r.num();
                            if what & 1 != 0 {
                                code[action] = LIGATE | what >> 1;
                            } else {
                                code[action] = what >> 1;
                                r.column(what as usize, Shape::Plain, code);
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
                        r.column(2, Shape::Plain, code);
                        let sets = code[head + 1] as usize + code[head + 2] as usize;
                        r.column(sets, Shape::Plain, code);
                        let n = r.count();
                        code.push(n as u32);
                        r.column(n, Shape::Ascending, code);
                        r.column(n, Shape::Deltas, code);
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
                        points(r, n, code);
                        points(r, n, code);
                    }
                }
                MACHINE => code.push(r.num()),
                _ => {
                    // The set a mark is looked for past.
                    code.push(if kind == MARK_MARK { r.num() } else { 0 });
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
                        code.extend(pairs(r, marks));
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
                            end += parts.saturating_sub(1) * classes as u32;
                            *parts |= end << 8;
                        }
                        points(r, end as usize, code);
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
        for op in &mut self.ops {
            if op.kind == MACHINE {
                op.starts = self.transducers.len();
                let transducer = Transducer::read(r, self.classes, self.kinds, &mut self.code)?;
                self.transducers.push(transducer);
            }
            if op.kind != MATCH {
                continue;
            }
            op.starts = self.starts.len();
            self.starts.resize(op.starts + self.classes * self.kinds, 0);
            let n = r.count();
            let classes = r.ascending(n);
            for (class, list) in classes.into_iter().zip(r.all(n)) {
                for kind in 0..self.kinds {
                    self.starts[op.starts + kind * self.classes + class as usize] = list as u16 + 1;
                }
            }
            // Lists follow a table of their places, each a count and the places of its sets.
            let sets = op.at;
            op.at = self.code.len();
            let lists = r.count();
            self.code.resize(op.at + lists, 0);
            for list in 0..lists {
                self.code[op.at + list] = self.code.len() as u32;
                let n = r.count();
                self.code.push(n as u32);
                for set in r.ascending(n) {
                    self.code.push(self.code[sets + set as usize]);
                }
            }
        }
        Some(())
    }

    fn passes(&mut self, r: &mut Reader) -> Option<()> {
        let sets = self.sets.len() / self.stride;
        let groups = r.count();
        for list in [&mut self.rewriting, &mut self.placing] {
            for _ in 0..r.count() {
                let [op, starts, needs, says, group, bits] = [0; 6].map(|_| r.num());
                let is = |bit: u32| says & bit != 0;
                list.push(Pass {
                    op: op as usize,
                    starts,
                    starts_gone: is(STARTS_GONE),
                    needs: needs.checked_sub(1),
                    needs_gone: is(NEEDS_GONE),
                    along: [is(ACROSS), is(DOWN)],
                    turned: [is(TURNED_FORWARD), is(TURNED_BACKWARD)],
                    group: group as usize,
                    bits,
                });
                let kind = self.ops.get(op as usize)?.kind;
                if !matches!(kind, SINGLE | KERN | MACHINE)
                    || starts.max(needs.saturating_sub(1)) as usize >= sets
                {
                    return None;
                }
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
            self.systems.push(System {
                features,
                ops,
                tests,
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
            let setups = [0; 2].map(|_| r.num() as usize);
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
            let steps = [0; 3].map(|_| r.num());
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
        self.chars[self.pages[c as usize / PAGE] as usize * PAGE + c as usize % PAGE]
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

    pub(super) fn extents(&self, glyph: u16) -> Option<[i32; 4]> {
        let found = self.extents.get(glyph as usize).copied();
        found.filter(|found| *found != NO_BOX)
    }

    /// How far down a glyph moves the pen, and how far above the baseline it hangs from.
    pub fn vertical_metrics(&self, glyph: u16) -> Option<[i32; 2]> {
        let (height, origin) = self.vertical.get(glyph as usize)?;
        Some([*height as i32, *origin as i32])
    }

    /// Whether vertical runs can be positioned.
    pub fn has_vertical_metrics(&self) -> bool {
        !self.vertical.is_empty()
    }
}

/// What a program says of vertical text.
struct Upright {
    /// How far the line reaches above and below.
    line: [i32; 2],
    heights: Option<Vec<u32>>,
    origins: Option<Vec<u32>>,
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

    /// The height and origin of each glyph.
    fn place(self, count: usize, extents: &[[i32; 4]]) -> Vec<(u32, u32)> {
        let [above, below] = self.line;
        let high = above.wrapping_add(below);
        let height = |g: usize| self.heights.as_ref().map_or(high as u32, |all| all[g]);
        let center = |g: usize| match extents.get(g) {
            Some([_, top, _, height]) if *height != i32::MIN => {
                top.wrapping_add(high.wrapping_add(*height) >> 1)
            }
            _ => above,
        };
        let origin = |g| {
            self.origins
                .as_ref()
                .map_or_else(|| center(g) as u32, |all| all[g])
        };
        (0..count).map(|g| (height(g), origin(g))).collect()
    }
}

/// A column of which most values may be the same.
#[inline(never)]
fn mostly_one(r: &mut Reader, count: usize) -> Vec<u32> {
    let Some(others) = r.count().checked_sub(1) else {
        return r.deltas(count);
    };
    let mut column = vec![r.signed() as u32; count];
    for (glyph, value) in r.ascending(others).into_iter().zip(r.deltas(others)) {
        match column.get_mut(glyph as usize) {
            Some(place) => *place = value,
            None => r.short = true,
        }
    }
    column
}

const NO_BOX: [i32; 4] = [i32::MIN; 4];

/// Which glyphs have boxes, then those, side by side.
#[inline(never)]
fn extents(r: &mut Reader) -> Vec<[i32; 4]> {
    let n = r.count();
    let mut boxes = vec![NO_BOX; n];
    let present = r.all(n);
    let count = present.iter().sum::<u32>() as usize;
    for side in 0..4 {
        let glyphs = boxes.iter_mut().zip(&present).filter(|b| *b.1 != 0);
        for ((extents, _), value) in glyphs.zip(r.deltas(count)) {
            extents[side] = value as i32;
        }
    }
    boxes
}

/// An absent attachment point. Coordinates are packed in half words and no font reaches the
/// corner this one packs.
pub(super) const ABSENT: u32 = 0x8000_8000;

/// The coordinates packed in a point.
pub(super) fn split(point: u32) -> (i32, i32) {
    (point as i16 as i32, point as i32 >> 16)
}

/// Points as two columns of differences, packed in words.
#[inline(never)]
fn pairs(r: &mut Reader, n: usize) -> alloc::vec::IntoIter<u32> {
    let mut points = r.deltas(n);
    for (x, y) in points.iter_mut().zip(r.deltas(n)) {
        *x = *x & 0xFFFF | y << 16;
    }
    points.into_iter()
}

/// Which of a number of points there are, then those.
#[inline(never)]
fn points(r: &mut Reader, n: usize, code: &mut Vec<u32>) {
    let present = r.all(n);
    let mut points = pairs(r, present.iter().sum::<u32>() as usize);
    code.extend(present.into_iter().map(|p| {
        if p != 0 {
            points.next().unwrap_or(0)
        } else {
            ABSENT
        }
    }));
}
