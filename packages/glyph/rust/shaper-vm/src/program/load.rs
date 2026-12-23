//! Unpacks a program into the tables the machine indexes.

use super::unicode::Unicode;
use super::wire::*;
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
}

/// How the numbers of a column relate to the ones written.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Shape {
    Plain,
    Ascending,
    /// Signed differences.
    Deltas,
}

/// An operation and where its tables start.
#[derive(Clone, Copy, Default)]
pub(super) struct Op {
    pub kind: u8,
    /// Set of glyphs passed over.
    pub skip: u32,
    pub at: usize,
    /// `Match`: the rules each class starts, one more than their place in `code`. `Pair`: the
    /// entry of each first glyph.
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

pub(super) struct Script {
    pub tag: u32,
    /// For substitution and positioning, the default system and those of languages.
    pub systems: [(u32, Vec<(u32, u32)>); 2],
}

pub(super) struct System {
    pub features: Vec<u32>,
    /// Operations with the features that switch them on.
    pub ops: Vec<(u32, Vec<u32>)>,
}

/// Characters a page holds.
const PAGE: usize = 256;
/// A character the plain path does not handle.
pub(super) const SPECIAL: u32 = 1 << 31;
/// A character without a glyph.
pub(super) const MISSING: u32 = u32::MAX;

/// A loaded font.
pub struct Program {
    pub(super) unicode: Unicode,
    pub(super) upem: i32,
    pub(super) classes: usize,
    /// The packed glyph (see `Glyph::id`) of each glyph number.
    pub(super) glyphs: Vec<u32>,
    pub(super) advances: Vec<u32>,
    /// Vertical advance and origin.
    pub(super) vertical: Vec<(u32, u32)>,
    pages: Vec<u16>,
    chars: Vec<u32>,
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
    pub(super) ops: Vec<Op>,
    pub(super) code: Vec<u32>,
    pub(super) starts: Vec<u16>,
    pub(super) triggers: Vec<Vec<Trigger>>,
    /// Name and when it is on.
    pub(super) features: Vec<(u32, u8)>,
    pub(super) systems: Vec<System>,
    pub(super) scripts: Vec<Script>,
}

impl Program {
    /// Unpacks a compiled program. `None` when it is of another version or cut short.
    pub fn new(bytes: &[u8]) -> Option<Self> {
        let r = &mut Reader {
            bytes,
            short: false,
        };
        if r.num() != VERSION {
            return None;
        }
        let upem = r.num() as i32;
        let count = r.count();
        let classes = r.count();
        let glyphs = (0..count).map(|g| g as u32 | r.num() << 16).collect();
        let advances = r.deltas(count);
        let mut vertical = Vec::new();
        if r.num() != 0 {
            let heights = r.deltas(count);
            vertical = heights.into_iter().zip(r.deltas(count)).collect();
        }
        let mut program = Self {
            unicode: Unicode::new(),
            upem,
            classes,
            glyphs,
            advances,
            vertical,
            pages: vec![0; 0x110000 / PAGE],
            chars: vec![MISSING; PAGE],
            sequences: Vec::new(),
            sets: Vec::new(),
            stride: classes.div_ceil(32),
            kern_class: Vec::new(),
            columns: Vec::new(),
            cells: Vec::new(),
            entries: Vec::new(),
            seconds: Vec::new(),
            values: Vec::new(),
            ops: Vec::new(),
            code: Vec::new(),
            starts: Vec::new(),
            triggers: Vec::new(),
            features: Vec::new(),
            systems: Vec::new(),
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
        program.settle_characters();
        program.kerning(r);
        program.operations(r);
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
        program.languages(r);
        (!r.short && r.bytes.is_empty()).then_some(program)
    }

    fn map(&mut self, c: u32, glyph: u32) {
        let page = c as usize / PAGE;
        if self.pages[page] == 0 {
            self.pages[page] = (self.chars.len() / PAGE) as u16;
            self.chars.resize(self.chars.len() + PAGE, MISSING);
        }
        self.chars[self.pages[page] as usize * PAGE + c as usize % PAGE] = glyph;
    }

    /// Marks the characters that need more than their glyph.
    fn settle_characters(&mut self) {
        for (page, block) in self.pages.iter().enumerate().filter(|p| *p.1 != 0) {
            let block = &mut self.chars[*block as usize * PAGE..][..PAGE];
            for (i, glyph) in block.iter_mut().enumerate() {
                let c = (page * PAGE + i) as u32;
                let marks = MARKS * self.stride + (*glyph >> 21) as usize;
                if self.unicode.steers(c)
                    || *glyph != MISSING && self.sets[marks] >> (*glyph >> 16 & 31) & 1 != 0
                {
                    *glyph |= SPECIAL;
                }
            }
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
    }

    fn operations(&mut self, r: &mut Reader) {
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
                ALTERNATE => {
                    let n = r.count();
                    code.push(n as u32);
                    r.column(n, Shape::Ascending, code);
                    // Where each glyph's alternates end, counted from the first of all.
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
                PAIR => {
                    self.starts.resize(op.starts + self.glyphs.len(), 0);
                    let n = r.count();
                    let firsts = r.ascending(n);
                    for (first, entry) in firsts.into_iter().zip(r.deltas(n)) {
                        self.starts[op.starts + first as usize] = entry as u16 + 1;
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
                        let present = r.all(bases * classes);
                        let mut anchors = pairs(r, present.iter().sum::<u32>() as usize);
                        // An absent point is one no font holds: its half word is all ones above.
                        let some = |p: u32| {
                            if p != 0 {
                                anchors.next().unwrap_or(0)
                            } else {
                                ABSENT
                            }
                        };
                        code.extend(present.into_iter().map(some));
                        code[head] = (code.len() - head) as u32;
                        code[head + 1] = marks as u32;
                        code[head + 2] = classes as u32;
                        code[head + 3] = bases as u32;
                    }
                }
            }
            if kind != PAIR {
                op.starts = 0;
            }
            self.ops.push(op);
        }
        for op in self.ops.iter_mut().filter(|op| op.kind == MATCH) {
            op.starts = self.starts.len();
            self.starts.resize(op.starts + self.classes, 0);
            let n = r.count();
            let classes = r.ascending(n);
            for (class, list) in classes.into_iter().zip(r.all(n)) {
                self.starts[op.starts + class as usize] = list as u16 + 1;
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
    }

    fn languages(&mut self, r: &mut Reader) {
        let n = r.count();
        let names = r.all(n);
        self.features = names
            .into_iter()
            .map(|name| (name, r.num() as u8))
            .collect();
        for _ in 0..r.count() {
            let n = r.count();
            let features = r.ascending(n);
            let ops = (0..r.count()).map(|_| {
                let op = r.num();
                let n = r.count();
                (op, r.ascending(n))
            });
            let ops = ops.collect();
            self.systems.push(System { features, ops });
        }
        for _ in 0..r.count() {
            let tag = r.num();
            let systems = [0; 2].map(|_| {
                let default = r.num();
                (
                    default,
                    (0..r.count()).map(|_| (r.num(), r.num())).collect(),
                )
            });
            self.scripts.push(Script { tag, systems });
        }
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

    #[inline(always)]
    pub(super) fn has(&self, set: u32, class: u32) -> bool {
        let word = self.sets[set as usize * self.stride + (class >> 5) as usize];
        word >> (class & 31) & 1 != 0
    }

    /// Whether vertical runs can be positioned.
    pub fn has_vertical_metrics(&self) -> bool {
        !self.vertical.is_empty()
    }
}

/// An absent attachment point. Coordinates are packed in half words and no font reaches the
/// corner this one packs.
pub(super) const ABSENT: u32 = 0x8000_8000;

/// Points as two columns of differences, packed in words.
#[inline(never)]
fn pairs(r: &mut Reader, n: usize) -> alloc::vec::IntoIter<u32> {
    let mut points = r.deltas(n);
    for (x, y) in points.iter_mut().zip(r.deltas(n)) {
        *x = *x & 0xFFFF | y << 16;
    }
    points.into_iter()
}
