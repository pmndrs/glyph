//! Glyph ids that outlive edits.
//!
//! Every cluster owns consecutive ids, one for each glyph it had when it was made, and at least
//! one. A glyph's id follows from its place in its cluster, so a line edge that draws a cluster
//! with other glyphs, and a record written elsewhere, need nothing looked up. A cluster keeps its
//! ids for as long as the character it starts with stays.

use core::cell::Cell;

use super::*;

#[derive(Default)]
pub(super) struct Names {
    /// The first id each cluster owns, and how many follow from it.
    first: Vec<u32>,
    owned: Vec<u8>,
    /// Ids of glyphs a cluster drew later than its own: its first id, the place, the id. Sorted.
    gained: Vec<(u32, u32, u32)>,
    /// What clusters that are being replaced had: where they started, and their ids.
    left: Vec<(u32, u32, u8)>,
    /// Whether `left` holds a whole text that is being set again.
    all_left: bool,
}

pub(super) fn mint(next: &Cell<u32>, count: u32) -> Flat<u32> {
    let first = next.get().max(1);
    next.set(
        first
            .checked_add(count)
            .ok_or(EngineError::ResultTooLarge)?,
    );
    Ok(first)
}

impl Names {
    /// Empties the lanes, and remembers their ids for the text that is set next.
    pub fn set_aside(&mut self, bounds: &[u32]) -> Flat<()> {
        if !self.all_left {
            self.leave(0..self.first.len(), |cluster| bounds[cluster])?;
            self.all_left = true;
        }
        self.first.clear();
        self.owned.clear();
        Ok(())
    }

    /// Takes the ids of `clusters`, which an edit is about to replace.
    pub fn leave(&mut self, clusters: Range<usize>, start: impl Fn(usize) -> u32) -> Flat<()> {
        if self.all_left {
            return Ok(());
        }
        self.left.clear();
        grow(&mut self.left, clusters.len())?;
        for cluster in clusters {
            self.left
                .push((start(cluster), self.first[cluster], self.owned[cluster]));
        }
        Ok(())
    }

    /// Gives ids to the clusters that replace `old` ones from `at` on: their own again where the
    /// text `kept` them.
    pub fn arrive(
        &mut self,
        (at, old): (usize, usize),
        (bounds, glyph_counts): (&[u32], &[u32]),
        kept: &Kept,
        next: &Cell<u32>,
    ) -> Flat<()> {
        let count = glyph_counts.len();
        regap(&mut self.first, at, old, count)?;
        regap(&mut self.owned, at, old, count)?;
        let mut left = core::mem::take(&mut self.left);
        let mut before = left.iter().copied().peekable();
        for (index, (unit, glyphs)) in bounds.iter().zip(glyph_counts).enumerate() {
            let was = kept.before(*unit);
            while let Some((start, first, _)) = before.peek().copied()
                && was.is_some_and(|was| start < was)
            {
                self.forget(first);
                before.next();
            }
            let (first, owned) = match before.peek() {
                Some((start, first, owned)) if Some(*start) == was => {
                    let same = (*first, *owned);
                    before.next();
                    same
                }
                _ => {
                    let owned = (*glyphs).clamp(1, u32::from(u8::MAX));
                    (mint(next, owned)?, owned as u8)
                }
            };
            (self.first[at + index], self.owned[at + index]) = (first, owned);
        }
        for (_, first, _) in before {
            self.forget(first);
        }
        left.clear();
        self.left = left;
        self.all_left = false;
        Ok(())
    }

    fn forget(&mut self, first: u32) {
        if !self.gained.is_empty() {
            self.gained.retain(|(of, _, _)| *of != first);
        }
    }

    /// The id of a cluster: the first it owns.
    pub fn of_cluster(&self, cluster: usize) -> u32 {
        self.first[cluster]
    }

    /// The id of the glyph at `place` in `cluster`.
    pub fn of(&mut self, cluster: usize, place: u32, next: &Cell<u32>) -> Flat<u32> {
        let first = self.first[cluster];
        if place < u32::from(self.owned[cluster]) {
            return Ok(first + place);
        }
        match self
            .gained
            .binary_search_by_key(&(first, place), |(of, place, _)| (*of, *place))
        {
            Ok(at) => Ok(self.gained[at].2),
            Err(at) => {
                let id = mint(next, 1)?;
                grow(&mut self.gained, 1)?;
                self.gained.insert(at, (first, place, id));
                Ok(id)
            }
        }
    }
}

/// Which characters of a text were in the one it replaces, and where.
#[derive(Default)]
pub(super) struct Kept {
    /// What differs, in the new text and in the old. The text around it was kept.
    new: Range<u32>,
    old: Range<u32>,
    /// The characters of it that are the same in a text of the same length.
    same: Vec<u32>,
}

impl Kept {
    /// Compares `new` with the `old` text it replaces at `at`. Both start and end at characters.
    pub fn compare(&mut self, at: usize, old: &[u16], new: &[u16]) -> Flat<()> {
        self.same.clear();
        let low = |unit: &u16| (0xdc00..0xe000).contains(unit);
        let shared = old.len().min(new.len());
        let mut head = 0;
        while head < shared && old[head] == new[head] {
            head += 1;
        }
        while head > 0 && (old.get(head).is_some_and(low) || new.get(head).is_some_and(low)) {
            head -= 1;
        }
        let mut tail = 0;
        while tail < shared - head && old[old.len() - 1 - tail] == new[new.len() - 1 - tail] {
            tail += 1;
        }
        while tail > 0 && (low(&old[old.len() - tail]) || low(&new[new.len() - tail])) {
            tail -= 1;
        }
        let (from, to) = (head, new.len() - tail);
        if old.len() == new.len() {
            for unit in from..to {
                let wide = |text: &[u16]| text.get(unit + 1).is_some_and(low);
                if old[unit] == new[unit]
                    && !low(&new[unit])
                    && (!(wide(old) || wide(new)) || old[unit + 1] == new[unit + 1])
                {
                    grow(&mut self.same, 1)?;
                    self.same.push((at + unit) as u32);
                }
            }
        }
        self.new = (at + from) as u32..(at + to) as u32;
        self.old = self.new.start..(at + old.len() - tail) as u32;
        Ok(())
    }

    /// Where the character at `unit` was, if it was there.
    fn before(&self, unit: u32) -> Option<u32> {
        if unit < self.new.start {
            Some(unit)
        } else if unit >= self.new.end {
            Some(unit - self.new.end + self.old.end)
        } else {
            self.same.binary_search(&unit).is_ok().then_some(unit)
        }
    }
}
