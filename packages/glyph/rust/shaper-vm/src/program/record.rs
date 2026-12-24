//! Glyphs in progress: compact records in one array with a gap, so that a pass can shrink or grow
//! the run in place.

use alloc::vec::Vec;
use core::ops::Range;

use super::load::Program;
use super::passes::{Seen, Switched};
use super::wire::{GONE, MARKS};
use super::{Lanes, Text};

// Properties of a glyph, mostly those of its character.
/// Three bits: how its character joins others.
pub(crate) const JOINING: u32 = 7;
pub(crate) const SUBSTITUTED: u32 = 8;
pub(crate) const LIGATED: u32 = 16;
pub(crate) use pmndrs_glyph_unicode::IGNORABLE;
/// Ignorable, but visible to substitution rules.
pub(crate) const HIDDEN: u32 = 1 << 6;
pub(crate) const NON_JOINER: u32 = 1 << 7;
pub(crate) const JOINER: u32 = 1 << 8;
pub(crate) const CHARACTER_MARK: u32 = 1 << 9;
/// Belongs to the grapheme before it.
pub(crate) const CONTINUES: u32 = 1 << 10;
pub(crate) const DIGIT: u32 = 1 << 11;
pub(crate) const SPACE: u32 = 1 << 12;
/// One of several glyphs made from one.
pub(crate) const MULTIPLIED: u32 = 1 << 13;
/// A mark that takes no room.
pub(crate) const NONSPACING: u32 = 1 << 14;
/// Has a mirrored form.
pub(crate) const MIRRORED: u32 = 1 << 15;
/// The same bit once text is prepared: the glyph is deleted, and its record is to go.
pub(crate) const VANISHED: u32 = 1 << 15;
/// Eight bits: a mark's reordering class, or the width of a space the font lacks.
pub(crate) const CLASS_SHIFT: u32 = 16;
/// Eight bits: ligature number in three, whether this is the ligature itself, and its component
/// count or the component a mark belongs to.
pub(crate) const LIGATURE_SHIFT: u32 = 24;

// Flags of a record's mask; the other bits select features.
pub(crate) const BREAK: u32 = 1;
pub(crate) const CONCAT: u32 = 2;
/// The part of one shape before a boundary and the part of another after it are the shape of their
/// text, if both have the same settings and surroundings, the two clusters that meet there have the
/// same text in both, and this is clear in those two and in the cluster after them, in both. Those
/// three are enough because an attempt marks all it read but the first: what tells the shapes apart
/// beyond the pair has marked one. Not each fails alone where it is not clear: what marks one of
/// them can always mark its neighbor too, and has to go on doing so.
pub(crate) const BEYOND: u32 = 4;
pub(crate) const FLAGS: u32 = 7;

// `BufferFlags` bits that shaping reads.
pub(crate) const STARTS_TEXT: u32 = 1;
pub(crate) const KEEP_IGNORABLES: u32 = 4;
pub(crate) const DROP_IGNORABLES: u32 = 8;
pub(crate) const NO_DOTTED_CIRCLE: u32 = 0x10;
pub(crate) const WANT_CONCAT: u32 = 0x40;
pub(crate) const WANT_TATWEEL: u32 = 0x80;
pub(crate) const WANT_BEYOND: u32 = 0x100;

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct Glyph {
    /// The glyph number, and above it the glyph's class.
    pub(super) id: u32,
    pub cluster: u32,
    /// Flags in the low bits; the rest select features while shaping.
    pub(super) mask: u32,
    pub(super) props: u32,
}

impl Glyph {
    pub fn glyph(&self) -> u16 {
        self.id as u16
    }
    /// Unsafe to break 1, unsafe to concatenate 2, and 4 for what `BEYOND` says.
    pub fn flags(&self) -> u8 {
        (self.mask & FLAGS) as u8
    }
    #[inline(always)]
    pub(super) fn class(&self) -> u32 {
        self.id >> 16
    }
    pub(super) fn is_ignorable(&self) -> bool {
        self.props & (IGNORABLE | SUBSTITUTED) == IGNORABLE
    }
    /// Is deleted, but keeps its record and its class.
    pub(super) fn vanish(&mut self) {
        self.id |= GONE;
        self.props &= !(CHARACTER_MARK | NONSPACING | SPACE | JOINER | NON_JOINER);
        self.props |= VANISHED | HIDDEN;
    }
    /// Moves to another cluster, whose boundary the old flags say nothing about.
    fn join(&mut self, cluster: u32) {
        if self.cluster != cluster {
            self.cluster = cluster;
            self.mask &= !FLAGS;
        }
    }
}

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct Position {
    /// Right and up.
    pub advance: [i32; 2],
    pub offset: [i32; 2],
    /// How many glyphs ahead the one this is attached to is, doubled, and one more when they are
    /// joined in a cursive line; zero for none.
    pub(super) link: i32,
}

impl Position {
    /// Adds to the offset. Sums stay at the ends of what a number holds.
    pub(super) fn shift(&mut self, by: [i32; 2]) {
        self.offset = [0, 1].map(|axis| self.offset[axis].saturating_add(by[axis]));
    }
    /// Adds to the advance and the offset along an axis.
    pub(super) fn space(&mut self, down: bool, advance: i32, offset: i32) {
        let axis = down as usize;
        self.advance[axis] = self.advance[axis].saturating_add(advance);
        self.offset[axis] = self.offset[axis].saturating_add(offset);
    }
    /// Takes no room any more. `back` keeps the glyph where it was, over the one before.
    pub(super) fn flatten(&mut self, back: bool) {
        let advance = core::mem::take(&mut self.advance);
        if back {
            self.offset = [0, 1].map(|axis| self.offset[axis].saturating_sub(advance[axis]));
        }
    }
}

/// Text being shaped, then its glyphs. Reusable: once grown to a length it does not allocate.
///
/// While substituting, records `write..read` are a gap: those before are done, those after are
/// not. Places on both sides are counted in the array, except where a comment says otherwise.
#[derive(Default)]
pub struct Run {
    pub(super) glyphs: Vec<Glyph>,
    /// The character of each record while text is prepared, then its trigger bits.
    pub(super) lane: Vec<u32>,
    pub(super) positions: Vec<Position>,
    /// What scripts shaped by syllable know of each record, and nothing in other runs: see
    /// `script`.
    pub(super) side: Vec<u32>,
    pub(super) spare: (Vec<Glyph>, Vec<u32>, Vec<u32>),
    /// Characters before and after the run, from the nearest out.
    pub(super) around: [Vec<u32>; 2],
    pub(super) write: usize,
    pub(super) read: usize,
    /// Whether glyphs are only being placed, so that a range is marked as one half.
    pub(super) placing: bool,
    pub(super) flags: u32,
    pub(super) level: u8,
    /// Whether what several rules look at can be marked at once, which takes clusters that never
    /// decrease along the run.
    pub(super) at_once: bool,
    /// Whether glyphs differ in their features, so that a rule may stop at the next glyph
    /// whatever its class.
    pub(super) mixed: bool,
    pub(super) serial: u32,
    /// State of the generator that picks alternates.
    pub(super) chance: u32,
    /// Whether the glyphs are in the order of right-to-left text until they are done.
    pub(super) backward: bool,
    /// Whether some glyph moves with another.
    pub(super) attached: bool,
    /// Whether the kern table has hung every glyph on its neighbour.
    pub(super) crossed: bool,
    pub(super) kern_table: Option<bool>,
    /// Whether some glyph is deleted that still has its record.
    pub(super) has_gone: bool,
    /// What passes know of the run: see `passes`.
    pub(super) seen: Seen,
    pub(super) switched: Switched,
    /// How much more may be done, in records looked at or made: see `spend`.
    pub(super) work: usize,
    /// Whether a machine that would never go on did so for the first time: see `automaton::act`.
    pub(super) goes_on: bool,
    /// How many glyphs the text may become. None once it has become more.
    pub(super) most: usize,
    /// Whether some glyph may be a mark, ignorable or a space the font lacks.
    pub(super) has_marks: bool,
    pub(super) has_ignorables: bool,
    pub(super) has_spaces: bool,
}

impl Run {
    pub(super) fn start(&mut self, text: &Text) {
        self.glyphs.clear();
        self.lane.clear();
        self.positions.clear();
        self.side.clear();
        (self.write, self.read, self.serial) = (0, 0, 0);
        self.chance = 1;
        (self.flags, self.level, self.placing) = (text.flags, text.level, false);
        self.at_once = text.level < 2;
        (self.mixed, self.backward) = (false, false);
        (self.attached, self.crossed) = (false, false);
        self.kern_table = None;
        self.has_gone = false;
        self.goes_on = false;
        let length = text.units[0].len() + text.units[1].len();
        self.work = length.saturating_mul(4096).max(65536);
        self.most = length.saturating_mul(256).clamp(3 << 15, 1 << 20);
        (self.has_marks, self.has_ignorables, self.has_spaces) = (false, false, false);
    }

    /// Takes note of work that is not bounded by the text and the program's size. A run that has
    /// none left fails with `Error::Endless`, once what it is in the middle of is over.
    #[inline]
    pub(super) fn spend(&mut self, work: usize) {
        self.work = self.work.saturating_sub(work);
    }

    /// How much more could have been done: see `spend`.
    pub fn work_left(&self) -> usize {
        self.work
    }

    pub fn glyphs(&self) -> &[Glyph] {
        &self.glyphs
    }
    pub fn positions(&self) -> &[Position] {
        &self.positions
    }

    /// Whether the glyphs were in the order of right-to-left text until they were done.
    pub fn is_backward(&self) -> bool {
        self.backward
    }
    /// `None` when no legacy kern table was consulted, else whether one of its subtables could
    /// match a glyph here, in which case every glyph is unsafe to concatenate.
    pub fn kern_table(&self) -> Option<bool> {
        self.kern_table
    }

    /// Copies the glyphs out. `None` when a lane is shorter than they are.
    pub fn write(&self, lanes: &mut Lanes) -> Option<usize> {
        let n = self.glyphs.len();
        let (glyphs, clusters) = (lanes.glyphs.get_mut(..n)?, lanes.clusters.get_mut(..n)?);
        let flags = lanes.flags.get_mut(..n)?;
        for (i, glyph) in self.glyphs.iter().enumerate() {
            glyphs[i] = glyph.glyph();
            clusters[i] = glyph.cluster;
            flags[i] = glyph.flags();
        }
        let advances = lanes.x_advances.get_mut(..n)?;
        let (xs, ys) = (lanes.x_offsets.get_mut(..n)?, lanes.y_offsets.get_mut(..n)?);
        for (i, position) in self.positions.iter().enumerate() {
            advances[i] = position.advance[0];
            [xs[i], ys[i]] = position.offset;
        }
        Some(n)
    }

    /// Records in text order, the gap left out, by their number.
    pub(super) fn len(&self) -> usize {
        self.glyphs.len() - (self.read - self.write)
    }
    /// Where the record of a number is.
    #[inline(always)]
    pub(super) fn place(&self, number: usize) -> usize {
        if number < self.write {
            number
        } else {
            number + self.read - self.write
        }
    }

    /// Moves the gap so that `number` records are before it.
    #[inline]
    pub(super) fn seek(&mut self, number: usize) {
        let gap = self.read - self.write;
        if gap != 0 {
            let count = self.glyphs.len();
            if number > self.write {
                self.slide(count, self.read..number + gap, self.write);
            } else {
                self.slide(count, number..self.write, number + gap);
            }
        }
        self.write = number;
        self.read = number + gap;
    }

    /// Makes room to write `count` records in place of the current one.
    pub(super) fn open(&mut self, count: usize) {
        let room = self.read + 1 - self.write;
        if room >= count {
            return;
        }
        let end = self.glyphs.len();
        if self.len() + count > self.most {
            (self.most, self.work) = (0, 0);
        }
        // Room for later ones too, or each would move the rest of a long run.
        let more = count - room + (end - self.read) / 16;
        self.slide(end + more, self.read..end, self.read + more);
        self.read += more;
    }

    /// Moves records to a place in arrays of a length, with all there is for each.
    fn slide(&mut self, length: usize, from: Range<usize>, to: usize) {
        fn one<T: Copy + Default>(
            items: &mut Vec<T>,
            length: usize,
            from: Range<usize>,
            to: usize,
        ) {
            if !items.is_empty() {
                items.resize(length, T::default());
                items.copy_within(from, to);
            }
        }
        one(&mut self.glyphs, length, from.clone(), to);
        one(&mut self.lane, length, from.clone(), to);
        one(&mut self.side, length, from.clone(), to);
        one(&mut self.positions, length, from, to);
    }

    /// Writes the record before the gap again, so many times.
    pub(super) fn repeat(&mut self, times: usize) {
        fn one<T: Copy>(items: &mut [T], from: usize, times: usize) {
            if let Some(item) = items.get(from).copied() {
                items[from + 1..][..times].fill(item);
            }
        }
        let Some(from) = self.write.checked_sub(1) else {
            return;
        };
        self.open(times + 1);
        one(&mut self.glyphs, from, times);
        one(&mut self.lane, from, times);
        one(&mut self.side, from, times);
        one(&mut self.positions, from, times);
        self.write += times;
    }

    /// Deletes the current record, giving its cluster to a neighbour. Says as `merge` what is around.
    pub(super) fn delete(&mut self) -> [usize; 2] {
        let mut around = [self.write, self.len() - self.write - 1];
        let cluster = |at: usize| self.glyphs.get(at).map(|glyph| glyph.cluster);
        let here = cluster(self.read);
        if here != cluster(self.read + 1) {
            if self.write == 0 {
                around = self.merge(0, self.len().min(2));
            } else if here < cluster(self.write - 1) {
                around = self.merge_grapheme(self.write - 1, self.write + 1);
            }
        }
        self.leave_out();
        around
    }

    /// Drops the current record.
    #[inline(never)]
    pub(super) fn leave_out(&mut self) {
        self.leave(self.read, [self.write.saturating_sub(1), self.read + 1]);
        self.read += 1;
    }

    /// What a record that leaves its cluster knows of it stays with those beside that are left.
    fn leave(&mut self, place: usize, beside: [usize; 2]) {
        let glyph = self.glyphs[place];
        for other in beside {
            let stays = self.glyphs.get_mut(other);
            if let Some(other) = stays.filter(|other| other.cluster == glyph.cluster) {
                other.mask |= glyph.mask & FLAGS;
            }
        }
    }

    /// Closes the gap at the end of the run.
    pub(super) fn finish_pass(&mut self) {
        self.seek(self.len());
        self.glyphs.truncate(self.write);
        self.lane.truncate(self.write);
        self.side.truncate(self.write);
        self.positions.truncate(self.write);
        (self.write, self.read) = (0, 0);
    }

    /// Gives records `start..end`, by number, one cluster, along with whatever shares a cluster
    /// with either end. Says how many records are before those, and how many after.
    #[inline(never)]
    pub(super) fn merge(&mut self, start: usize, end: usize) -> [usize; 2] {
        self.merge_from(start, end, 0)
    }

    /// The same, but for records before the start, which stay as they are.
    pub(super) fn merge_after(&mut self, start: usize, end: usize) {
        self.merge_from(start, end, start);
    }

    fn merge_from(&mut self, mut start: usize, mut end: usize, first: usize) -> [usize; 2] {
        if end - start < 2 {
            return [start, self.len() - end];
        }
        if self.level > 1 {
            // Clusters may repeat and are never merged.
            self.unsafe_to_break(self.place(start), self.place(end - 1) + 1);
            return [start, self.len() - end];
        }
        let of = |i: usize| self.glyphs[self.place(i)].cluster;
        let cluster = (start..end).map(of).min().unwrap_or(0);
        if of(end - 1) != cluster {
            while end < self.len() && of(end) == of(end - 1) {
                end += 1;
            }
        }
        if of(start) != cluster {
            while start > first && of(start) == of(start - 1) {
                start -= 1;
            }
        }
        let beside = [start.saturating_sub(1), end].map(|i| self.place(i));
        // What waits at an end of the text for what comes there still does.
        let ends = [(start == 0, start), (end == self.len(), end - 1)];
        let ends = ends.map(|(is_end, i)| self.glyphs[self.place(i)].mask * is_end as u32);
        for i in start..end {
            let place = self.place(i);
            self.leave(place, beside);
            self.glyphs[place].join(cluster);
            self.glyphs[place].mask |= (ends[0] | ends[1]) & CONCAT;
        }
        [start, self.len() - end]
    }

    /// Merges a grapheme's clusters, which the one level that merges nothing else does too.
    pub(super) fn merge_grapheme(&mut self, start: usize, end: usize) -> [usize; 2] {
        let level = core::mem::replace(&mut self.level, 0);
        let around = self.merge(start, end);
        self.level = level;
        around
    }

    /// Moves records on one side of the gap about, and all that goes with them.
    pub(super) fn each_lane(
        &mut self,
        range: Range<usize>,
        lanes: impl Fn(&mut [u32]),
        glyphs: impl FnOnce(&mut [Glyph]),
    ) {
        glyphs(&mut self.glyphs[range.clone()]);
        lanes(&mut self.lane[range.clone()]);
        if !self.side.is_empty() {
            lanes(&mut self.side[range]);
        }
    }

    /// Whether a range that is unsafe to concatenate also marks what it reaches beyond pairs.
    pub(super) fn beyond(&self) -> u32 {
        let wants = self.flags & (WANT_CONCAT | WANT_TATWEEL | WANT_BEYOND);
        if wants == WANT_CONCAT | WANT_BEYOND {
            BEYOND
        } else {
            0
        }
    }

    /// A range that starts at or before the gap as what lies on either side of it.
    fn halves(&self, start: usize, end: usize) -> [Range<usize>; 2] {
        if end <= self.write || self.placing {
            [start..end, end..end]
        } else if start <= self.write {
            [start..self.write, self.read..end]
        } else {
            [start..end, end..end]
        }
    }

    /// The offset of a glyph across the line, with those of the glyphs it is joined to in one.
    fn across_all(&self, mut at: usize, is_turned: bool, down: bool) -> i32 {
        let mut sum = 0i32;
        for _ in 0..self.positions.len() {
            let Some(position) = self.positions.get(at) else {
                break;
            };
            sum = sum.saturating_add(position.offset[!down as usize]);
            let ahead = (position.link >> 1) as isize;
            if position.link & 1 == 0 || ahead == 0 {
                break;
            }
            at = at.wrapping_add_signed(if is_turned { -ahead } else { ahead });
        }
        sum
    }

    /// Attaches a glyph to another, so many records ahead of it in the order of the text, at an
    /// offset from it. Across the line it moves there at once.
    pub(super) fn hang(
        &mut self,
        [at, on]: [usize; 2],
        ahead: i32,
        offset: [i32; 2],
        is_turned: bool,
        down: bool,
    ) {
        let position = &mut self.positions[at];
        if i16::try_from(ahead).is_err() {
            // The reference has no room for the distance.
            position.link = 0;
            return;
        }
        position.offset = offset;
        // A glyph can hang on itself, and then moves by its own offset too.
        let across = self.across_all(on, is_turned, down);
        let position = &mut self.positions[at];
        position.space(!down, 0, across);
        position.link = ahead * 2;
        self.attached = true;
    }

    /// Marks every cluster boundary inside `start..end`.
    pub(super) fn mark_inside(&mut self, start: usize, end: usize, bits: u32) {
        let halves = self.halves(start, end);
        let mut cluster = u32::MAX;
        for half in &halves {
            let half = &self.glyphs[half.clone()];
            if let [first, .., last] | [first @ last] = half {
                cluster = cluster.min(first.cluster).min(last.cluster);
            }
            if self.level != 0 {
                cluster = half.iter().fold(cluster, |c, g| c.min(g.cluster));
            }
        }
        for half in halves {
            let half = &mut self.glyphs[half];
            let (Some(first), Some(last)) = (half.first(), half.last()) else {
                continue;
            };
            let (first, last) = (first.cluster, last.cluster);
            // The run of records that share the end the least cluster is at, when it is at one.
            let marked = if self.level >= 2 || cluster != first && cluster != last {
                0..half.len()
            } else if cluster == first {
                half.iter().rposition(|g| g.cluster == first).unwrap_or(0)..half.len()
            } else {
                0..half.iter().position(|g| g.cluster == last).unwrap_or(0)
            };
            for glyph in &mut half[marked] {
                if glyph.cluster != cluster {
                    glyph.mask |= bits;
                }
            }
        }
    }

    #[inline(never)]
    pub(super) fn unsafe_to_break(&mut self, start: usize, end: usize) {
        self.mark_inside(start, end, BREAK | CONCAT | self.beyond());
    }

    /// Marks a range that more than a pair of neighbours had a say in: see `BEYOND`.
    pub(super) fn beyond_pairs(&mut self, start: usize, end: usize) {
        let bits = self.beyond();
        if bits != 0 {
            self.mark_inside(start, end, bits);
        }
    }

    /// Marks every record of `start..end` unsafe to concatenate, when that is asked for: some
    /// attempt looked at them and changed nothing. Two are no more than `BEYOND` lets meet.
    pub(super) fn unsafe_to_concat(&mut self, start: usize, end: usize) {
        if self.flags & WANT_CONCAT == 0 {
            return;
        }
        let halves = self.halves(start, end);
        if halves.iter().map(|half| half.len()).sum::<usize>() > 2 {
            self.beyond_pairs(start, end);
        }
        for half in halves {
            self.glyphs[half].iter_mut().for_each(|g| g.mask |= CONCAT);
        }
    }

    /// The same in a run whose clusters ascend: all but the first
    /// cluster are inside.
    pub(super) fn concat_ascending(&mut self, start: usize, end: usize) {
        if self.flags & WANT_CONCAT == 0 {
            return;
        }
        let halves = self.halves(start, end);
        let inside = match halves.iter().map(|half| half.len()).sum::<usize>() {
            ..=2 => CONCAT,
            _ => CONCAT | self.beyond(),
        };
        let first = halves
            .iter()
            .find(|half| !half.is_empty())
            .map_or(0, |half| half.start);
        let first = self.glyphs[first].cluster;
        for half in halves {
            for glyph in &mut self.glyphs[half] {
                glyph.mask |= if glyph.cluster == first {
                    CONCAT
                } else {
                    inside
                };
            }
        }
    }

    /// Marks where a line of joined letters can be stretched, or that it cannot be broken there.
    pub(super) fn joined(&mut self, start: usize, end: usize) {
        if self.flags & WANT_TATWEEL != 0 {
            self.mark_inside(start, end, BEYOND);
        } else {
            self.unsafe_to_break(start, end);
        }
    }

    /// The record of a glyph once it is another, or deleted.
    #[inline(never)]
    pub(super) fn changed(&mut self, program: &Program, mut glyph: Glyph, new: u32) -> Glyph {
        if new == GONE {
            glyph.vanish();
            self.has_gone = true;
            self.seen.gone = true;
        } else {
            glyph.id = program.over(new, glyph.class(), None);
            self.has_marks |= program.has(MARKS as u32, glyph.class());
            self.seen.add(glyph.class());
        }
        glyph
    }

    /// Makes the glyph at a place another, or deletes it.
    pub(super) fn put(&mut self, program: &Program, at: usize, new: u32) {
        let mut glyph = self.changed(program, self.glyphs[at], new);
        if new == GONE && program.kinds == 1 {
            // The font has no class for it.
            glyph.id = GONE | (program.classes as u32) << 16;
        }
        self.glyphs[at] = glyph;
    }

    /// Turns the order of glyphs around, and of what else there is for each.
    pub(super) fn reverse(&mut self) {
        self.glyphs.reverse();
        self.positions.reverse();
        self.side.reverse();
    }

    /// Deletes ignorable glyphs, giving their clusters to a neighbour.
    pub(super) fn drop_ignorables(&mut self) {
        self.drop(Glyph::is_ignorable);
    }

    /// The same for records of deleted glyphs.
    pub(super) fn drop_gone(&mut self) {
        if core::mem::take(&mut self.has_gone) {
            self.drop(|glyph| glyph.props & VANISHED != 0);
        }
    }

    fn drop(&mut self, is_out: impl Fn(&Glyph) -> bool) {
        let has_positions = !self.positions.is_empty();
        (self.write, self.read) = (0, 0);
        while self.read < self.glyphs.len() {
            if is_out(&self.glyphs[self.read]) {
                self.delete();
            } else {
                self.glyphs[self.write] = self.glyphs[self.read];
                if has_positions {
                    self.positions[self.write] = self.positions[self.read];
                }
                if let Some(side) = self.side.get(self.read).copied() {
                    self.side[self.write] = side;
                }
                self.write += 1;
                self.read += 1;
            }
        }
        self.glyphs.truncate(self.write);
        self.side.truncate(self.write);
        self.lane.truncate(self.write);
        self.positions.truncate(self.write);
        (self.write, self.read) = (0, 0);
    }

    /// Gives all glyphs of a cluster the flags of each.
    pub(super) fn spread_flags(&mut self) {
        let concat = if self.flags & WANT_CONCAT != 0 {
            CONCAT
        } else {
            0
        };
        let tatweel = self.flags & WANT_TATWEEL != 0;
        for cluster in self.glyphs.chunk_by_mut(|a, b| a.cluster == b.cluster) {
            let mut flags = cluster.iter().fold(0, |flags, g| flags | g.mask);
            if tatweel {
                // A stretch goes only where nothing else holds the line together, and does so.
                flags &= !((flags & BREAK) * BEYOND);
                flags |= (flags & BEYOND) / BEYOND * (BREAK | CONCAT);
            }
            flags &= BREAK | BEYOND | concat;
            cluster.iter_mut().for_each(|g| g.mask = flags);
        }
    }

    /// Fills advances, and origins of vertical text.
    pub(super) fn place_glyphs(&mut self, program: &Program, down: bool) {
        self.positions.clear();
        self.positions.extend(self.glyphs.iter().map(|glyph| {
            let glyph = program.metric_row(glyph.glyph());
            let advance = program.advances[glyph];
            if !down {
                return Position {
                    advance: [advance, 0],
                    ..Position::default()
                };
            }
            Position {
                advance: [0, program.numbers.heights[glyph].wrapping_neg()],
                offset: [
                    -(advance / 2),
                    program.numbers.origins[glyph].wrapping_neg(),
                ],
                ..Position::default()
            }
        }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The smallest number has no negative, so taking it away is not adding its opposite.
    #[test]
    fn flattens_the_smallest_advance() {
        let mut position = Position {
            advance: [i32::MIN; 2],
            offset: [-5, 5],
            ..Position::default()
        };
        position.flatten(true);
        assert_eq!(position.advance, [0; 2]);
        assert_eq!(position.offset, [i32::MAX - 4, i32::MAX]);
    }
}
