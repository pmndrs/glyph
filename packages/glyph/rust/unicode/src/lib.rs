//! What layout, segmentation and shaping know of characters, from one packed file.
//!
//! `scripts/generate-unicode-data.mjs` writes the file and says what is in it. It is unpacked once, when
//! something first asks. Layout and segmentation follow Unicode 17, shaping the Unicode of HarfBuzz.

#![no_std]

extern crate alloc;

pub mod kernel;
pub mod line_break;

use alloc::{boxed::Box, vec::Vec};
use core::ptr::null_mut;
use core::sync::atomic::{AtomicPtr, Ordering};

static PACKED: &[u8] = include_bytes!("unicode.bin");

pub const COMMON: u32 = u32::from_be_bytes(*b"Zyyy");
pub const INHERITED: u32 = u32::from_be_bytes(*b"Zinh");
pub const UNKNOWN: u32 = u32::from_be_bytes(*b"Zzzz");

const HANGUL: u32 = 0xAC00;
const LEAD: u32 = 0x1100;
const VOWEL: u32 = 0x1161;
const TAIL: u32 = 0x11A7;

const LIMIT: u32 = 0x11_0000;
const BLOCK: usize = 128;
const SLOTS: usize = 4096;

/// What characters have in common.
pub struct Row {
    /// The line break class in the low byte, and bits of `line_break`.
    pub line: u32,
    /// Bits of the shaper's records, among them the reordering class and how it joins.
    pub shaping: u32,
    /// What `kernel` makes of it, for characters of one UTF-16 unit.
    pub kernel: u16,
    pub script: u8,
    /// Which set of scripts it can be in, from 1; 0 for its own alone.
    set: u8,
    /// How it runs, in the order of the shaper's `class_code`.
    pub bidi: u8,
    /// Which categories of `unicode-segmentation` it has.
    pub category: u8,
}

/// What the loops over plain text ask of each unit below U+0080.
pub struct Ascii {
    /// The low and the high byte of `Row::kernel`.
    pub classes: [u8; 128],
    pub scripts: [u8; 128],
    pub bidi: [u8; 128],
}

pub struct Unicode {
    pub ascii: Ascii,
    /// For every 128 characters where their rows are.
    blocks: Box<[u16; LIMIT as usize / BLOCK]>,
    leaves: Vec<[u16; BLOCK]>,
    rows: Vec<Row>,
    pub scripts: Vec<u32>,
    sets: Vec<Vec<u32>>,
    mirrors: Vec<(u32, u32)>,
    /// Paired brackets, the opening one of each, and whether it is that.
    brackets: Vec<(u32, u32, bool)>,
    /// Characters with their halves, the second zero when they stand for one other.
    pairs: Vec<[u32; 3]>,
    /// From two halves to a pair's index plus one.
    composed: Vec<u16>,
}

/// The bit of `Row::shaping` of a character that is hidden.
pub const IGNORABLE: u32 = 1 << 5;

/// The one table, unpacked by whoever asks first.
#[inline]
pub fn unicode() -> &'static Unicode {
    static UNPACKED: AtomicPtr<Unicode> = AtomicPtr::new(null_mut());
    // SAFETY: what the pointer leads to is whole before it is stored, and never changes or goes.
    if let Some(unicode) = unsafe { UNPACKED.load(Ordering::Acquire).as_ref() } {
        return unicode;
    }
    // Threads that ask at once each make one, and all are the same.
    let unicode = Box::leak(Box::new(Unicode::unpack()));
    UNPACKED.store(unicode, Ordering::Release);
    unicode
}

/// The index plus one that `slots` have for two numbers, or the free slot for it.
fn find(slots: &[u16], numbers: [u32; 2], is: impl Fn(usize) -> bool) -> Result<usize, usize> {
    let [first, second] = numbers;
    let hash = first.wrapping_mul(0x9E37_79B1) ^ second.wrapping_mul(0x85EB_CA77);
    let mut at = hash as usize >> 7 & (SLOTS - 1);
    loop {
        match slots[at] as usize {
            0 => return Err(at),
            one if is(one - 1) => return Ok(one),
            _ => at = (at + 1) & (SLOTS - 1),
        }
    }
}

struct Reader(&'static [u8]);

impl Reader {
    fn number(&mut self) -> u32 {
        let (mut value, mut shift) = (0, 0);
        loop {
            let byte = self.0[0];
            self.0 = &self.0[1..];
            value |= u32::from(byte & 127) << shift;
            shift += 7;
            if byte < 128 {
                return value;
            }
        }
    }
    fn signed(&mut self) -> u32 {
        let value = self.number();
        value >> 1 ^ (value & 1).wrapping_neg()
    }
    fn all(&mut self, count: usize) -> Vec<u32> {
        (0..count).map(|_| self.number()).collect()
    }
    fn counted(&mut self) -> Vec<u32> {
        let count = self.number() as usize;
        self.all(count)
    }
    /// Numbers of which each is so far from the last.
    fn sums(&mut self, count: usize, distance: fn(&mut Self) -> u32) -> Vec<u32> {
        let mut last = 0u32;
        let next = |_| {
            last = last.wrapping_add(distance(self));
            last
        };
        (0..count).map(next).collect()
    }
    fn ascending(&mut self) -> Vec<u32> {
        let count = self.number() as usize;
        self.sums(count, Self::number)
    }
    /// The lengths of runs with their rows, and the rows' columns.
    fn plane<const COLUMNS: usize>(&mut self) -> (Vec<(u32, u32)>, [Vec<u32>; COLUMNS]) {
        let rows = self.number();
        let mut latest: Vec<u32> = (0..rows).collect();
        let lengths = self.counted();
        let run = |length| {
            let place = self.number() as usize;
            latest[..=place].rotate_right(1);
            (length, latest[0])
        };
        let runs = lengths.into_iter().map(run).collect();
        (runs, [0; COLUMNS].map(|_| self.all(rows as usize)))
    }
}

impl Unicode {
    fn unpack() -> Self {
        let r = &mut Reader(PACKED);
        let count = r.number() as usize;
        let (tags, rest) = r.0.split_at(4 * count);
        r.0 = rest;
        let tag = |tag: &[u8]| tag.iter().fold(0, |all, byte| all << 8 | u32::from(*byte));
        let scripts: Vec<u32> = tags.chunks(4).map(tag).collect();
        let sets = (0..r.number())
            .map(|_| r.counted().iter().map(|i| scripts[*i as usize]).collect())
            .collect();
        let (runs, [script, set]) = r.plane();
        let (others, [line, bidi, category, shaping]) = r.plane();
        let mut this = Self {
            ascii: Ascii {
                classes: [0; 128],
                scripts: [0; 128],
                bidi: [0; 128],
            },
            blocks: Box::new([0; LIMIT as usize / BLOCK]),
            leaves: Vec::new(),
            rows: Vec::new(),
            scripts,
            sets,
            mirrors: Vec::new(),
            brackets: Vec::new(),
            pairs: Vec::new(),
            composed: alloc::vec![0; SLOTS],
        };
        // Both planes at once. The rows are the pairs of theirs that occur.
        let mut known = alloc::vec![0; SLOTS];
        let mut met: Vec<[u32; 2]> = Vec::new();
        // For each row the block that has nothing else.
        let mut whole: Vec<u16> = Vec::new();
        let mut leaf = [0; BLOCK];
        let mut runs = runs.into_iter();
        let mut others = others.into_iter();
        let (mut one, mut other) = ((0, 0), (0, 0));
        let mut at = 0;
        while at < LIMIT {
            if one.0 == at {
                one = runs.next().map_or((LIMIT, 0), |run| (at + run.0, run.1));
            }
            if other.0 == at {
                other = others.next().map_or((LIMIT, 0), |run| (at + run.0, run.1));
            }
            let pair = [one.1, other.1];
            let row = find(&known, pair, |i| met[i] == pair).unwrap_or_else(|free| {
                let [a, b] = pair.map(|i| i as usize);
                let (script, set, line) = (script[a] as u8, set[a] as u8, line[b]);
                let own = this.scripts[script as usize];
                let is_neutral = matches!(own, COMMON | INHERITED | UNKNOWN);
                this.rows.push(Row {
                    line,
                    shaping: shaping[b],
                    kernel: kernel::unit(line, script, set, is_neutral),
                    script,
                    set,
                    bidi: bidi[b] as u8,
                    category: category[b] as u8,
                });
                met.push(pair);
                whole.push(0);
                known[free] = met.len() as u16;
                met.len()
            }) - 1;
            let end = one.0.min(other.0);
            while at < end {
                let from = at as usize % BLOCK;
                let to = BLOCK.min(from + (end - at) as usize);
                leaf[from..to].fill(row as u16);
                at += (to - from) as u32;
                let is_whole = to - from == BLOCK;
                if is_whole && whole[row] != 0 {
                    this.blocks[(at - 1) as usize / BLOCK] = whole[row] - 1;
                } else if to == BLOCK {
                    let block = this.leaves.len() as u16;
                    this.blocks[(at - 1) as usize / BLOCK] = block;
                    this.leaves.push(leaf);
                    if is_whole {
                        whole[row] = block + 1;
                    }
                }
            }
        }
        for c in 0..128 {
            let row = this.row(c as u32);
            let (kernel, bidi) = (row.kernel, row.bidi);
            [this.ascii.classes[c], this.ascii.scripts[c]] = kernel.to_le_bytes();
            this.ascii.bidi[c] = bidi;
        }
        let mirrored = r.ascending().into_iter();
        this.mirrors = mirrored.map(|c| (c, c.wrapping_add(r.signed()))).collect();
        let brackets = r.ascending().into_iter();
        let bracket = |c: u32| {
            let said = r.number();
            let distance = said >> 2 ^ (said >> 1 & 1).wrapping_neg();
            (c, c.wrapping_add(distance), said & 1 != 0)
        };
        this.brackets = brackets.map(bracket).collect();
        let wholes = r.ascending();
        let (firsts, seconds) = (r.sums(wholes.len(), Reader::signed), r.all(wholes.len()));
        for ((whole, first), second) in wholes.into_iter().zip(firsts).zip(seconds) {
            let halves = [first, second >> 1];
            this.pairs.push([whole, first, second >> 1]);
            if second & 1 != 0 {
                let (Ok(at) | Err(at)) = find(&this.composed, halves, |_| false);
                this.composed[at] = this.pairs.len() as u16;
            }
        }
        this
    }

    /// The row of a character, U+FFFF's for what is none.
    #[inline]
    pub fn row(&self, c: u32) -> &Row {
        let c = if c < LIMIT { c as usize } else { 0xFFFF };
        let block = self.blocks[c / BLOCK] as usize;
        &self.rows[self.leaves[block][c % BLOCK] as usize]
    }

    /// Whether shaping hides a character that no glyph is drawn for (`Default_Ignorable_Code_Point`,
    /// without the fillers of Hangul, as HarfBuzz has it).
    #[inline]
    pub fn is_ignorable(&self, c: u32) -> bool {
        self.row(c).shaping & IGNORABLE != 0
    }

    /// The scripts a character can be in.
    pub fn extensions(&self, row: &Row) -> &[u32] {
        match row.set.checked_sub(1) {
            Some(set) => &self.sets[set as usize],
            None => core::slice::from_ref(&self.scripts[row.script as usize]),
        }
    }

    /// The scripts that `kernel` names with a script byte from `KERNEL_SCRIPT_SET_BASE` on.
    pub fn candidates(&self, script: u8) -> &[u32] {
        &self.sets[usize::from(script - kernel::KERNEL_SCRIPT_SET_BASE)]
    }

    pub fn mirror(&self, c: u32) -> Option<u32> {
        let i = self.mirrors.binary_search_by_key(&c, |m| m.0).ok()?;
        Some(self.mirrors[i].1)
    }

    /// The opening one of a pair of brackets, and whether `c` is that.
    pub fn bracket(&self, c: u32) -> Option<(u32, bool)> {
        let i = self.brackets.binary_search_by_key(&c, |b| b.0).ok()?;
        Some((self.brackets[i].1, self.brackets[i].2))
    }

    /// The halves of a character, the second zero where it stands for one other.
    pub fn split(&self, c: u32) -> Option<(u32, u32)> {
        let index = c.wrapping_sub(HANGUL);
        if index < 11172 {
            return Some(match index % 28 {
                0 => (LEAD + index / 588, VOWEL + index % 588 / 28),
                tail => (c - tail, TAIL + tail),
            });
        }
        let i = self.pairs.binary_search_by_key(&c, |p| p[0]).ok()?;
        Some((self.pairs[i][1], self.pairs[i][2]))
    }

    pub fn join(&self, first: u32, second: u32) -> Option<u32> {
        let (lead, vowel) = (first.wrapping_sub(LEAD), second.wrapping_sub(VOWEL));
        if lead < 19 && vowel < 21 {
            return Some(HANGUL + (lead * 21 + vowel) * 28);
        }
        let (syllable, tail) = (first.wrapping_sub(HANGUL), second.wrapping_sub(TAIL));
        if syllable < 11172 && syllable % 28 == 0 && tail < 28 {
            return Some(first + tail);
        }
        let is = |i: usize| self.pairs[i][1..] == [first, second];
        let one = find(&self.composed, [first, second], is).ok()?;
        Some(self.pairs[one - 1][0])
    }
}
