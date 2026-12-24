//! Where each text of a root has its rows in a buffer that all of them share.

use super::*;

/// The places of the texts to look at: the ones at `changed`, or all.
pub(super) fn places(changed: Option<&[usize]>, texts: usize) -> impl Iterator<Item = usize> + '_ {
    let count = changed.map_or(texts, <[usize]>::len);
    (0..count).map(move |at| changed.map_or(at, |changed| changed[at]))
}

/// The rows of one text, which count from 0 for the text itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Block {
    pub text: u32,
    /// Where the text is among those of the last `fit`.
    pub at: usize,
    pub start: u32,
    pub rows: u32,
    /// Whether the buffer has nothing of the text yet.
    pub is_new: bool,
}

impl Block {
    fn end(&self) -> u32 {
        self.start + self.rows
    }
}

const NONE: u32 = u32::MAX;

/// Blocks one after another. A text keeps its block while it fits, so that no edit touches the
/// rows of another text.
#[derive(Default)]
pub(super) struct Blocks {
    own: Vec<Block>,
    /// The block of the text at each place, `NONE` for one without rows.
    of: Vec<u32>,
    /// Where the last block ends or ended. The buffer is zeros from here.
    end: u32,
    capacity: u32,
    /// Rows a text left since the last publication.
    left: Vec<Range<u32>>,
    is_anew: bool,
    is_fitted: bool,
}

impl Blocks {
    pub fn iter(&self) -> core::slice::Iter<'_, Block> {
        self.own.iter()
    }

    /// The block of the text at a place and how many are before it.
    pub fn of(&self, at: u32) -> Option<(usize, &Block)> {
        let block = self.of[at as usize] as usize;
        Some((block, self.own.get(block)?))
    }

    pub fn end(&self) -> u32 {
        self.end
    }

    pub fn capacity(&self) -> u32 {
        self.capacity
    }

    /// Whether all blocks were laid out again, in a buffer to be made for them.
    pub fn is_anew(&self) -> bool {
        self.is_anew
    }

    /// Whether the last `place` looked at all texts, whose blocks may be others then.
    pub fn is_fitted(&self) -> bool {
        self.is_fitted
    }

    /// Settles where the rows of each text are, of which `rows` says the id and how many. Looks only
    /// at the texts at `changed` while those fit where they are. Texts come by ascending id; `order`
    /// has their places in the order to keep, if one matters.
    pub fn place(
        &mut self,
        changed: Option<&[usize]>,
        texts: usize,
        order: Option<&[u32]>,
        rows: impl Fn(usize) -> Flat<(u32, u32)>,
        least: u32,
    ) -> Flat<()> {
        self.left.clear();
        self.is_anew = false;
        self.is_fitted = false;
        for at in places(changed, texts) {
            let (_, rows) = rows(at)?;
            let held = self.of.get(at).map(|block| self.own.get(*block as usize));
            self.is_fitted |= changed.is_none()
                || held.is_none_or(|held| rows > held.map_or(0, |block| block.rows));
        }
        if self.is_fitted || self.of.len() != texts {
            self.is_fitted = true;
            let mut all = Vec::new();
            grow(&mut all, texts)?;
            for at in 0..texts {
                all.push(rows(at)?);
            }
            self.fit(&all, order, least)?;
        }
        Ok(())
    }

    /// Gives `text` a block behind the others and says where it starts. The next `fit` looks for
    /// it `at` first.
    pub fn push(&mut self, text: u32, at: usize, rows: u32) -> Flat<u32> {
        let start = self.end;
        self.end = start.checked_add(rows).ok_or(EngineError::ResultTooLarge)?;
        grow(&mut self.own, 1)?;
        self.own.push(Block {
            text,
            at,
            start,
            rows,
            is_new: true,
        });
        Ok(start)
    }

    /// Gives each of `texts` the rows it asks for in multiples of `least`, and takes the blocks of
    /// all others. A text that outgrew its block moves behind the others.
    fn fit(&mut self, texts: &[(u32, u32)], order: Option<&[u32]>, least: u32) -> Flat<()> {
        self.of.clear();
        grow(&mut self.of, texts.len())?;
        self.of.resize(texts.len(), NONE);
        grow(&mut self.left, self.own.len())?;
        let (end, left, of) = (&mut self.end, &mut self.left, &mut self.of);
        let mut kept = 0;
        self.own.retain_mut(|block| {
            // Mostly where it was.
            let is_there = texts.get(block.at).is_some_and(|(id, _)| *id == block.text);
            if !is_there {
                let at = texts.binary_search_by_key(&block.text, |(id, _)| *id);
                block.at = at.unwrap_or(usize::MAX);
            }
            let rows = texts.get(block.at).map_or(0, |(_, rows)| *rows);
            // Behind the last block is room.
            if rows > block.rows && block.end() == *end {
                *end += rows - block.rows;
                block.rows = rows;
            }
            let stays = 0 < rows && rows <= block.rows;
            if stays {
                of[block.at] = kept;
                kept += 1;
            } else {
                left.push(block.start..block.end());
            }
            stays
        });
        let place = |at: usize| order.map_or(at, |order| order[at] as usize);
        // Where the blocks leave the order asked for a draw has to end. Few texts are soon laid out
        // again, and many can bear a few draws more.
        let (mut breaks, mut before) = (0, None);
        for at in (0..texts.len()).map(place) {
            let (text, rows) = texts[at];
            if self.of[at] == NONE && rows != 0 {
                self.of[at] = self.own.len() as u32;
                self.push(text, at, rows)?;
            }
            if self.of[at] != NONE {
                breaks += usize::from(before.is_some_and(|before| before + 1 != self.of[at]));
                before = Some(self.of[at]);
            }
        }
        let live: u32 = self.own.iter().map(|block| block.rows).sum();
        if live == 0
            || self.end <= self.capacity
                && self.end <= live * 2 + 1024
                && (order.is_none() || breaks <= 2 + texts.len() / 64)
        {
            return Ok(());
        }
        // Room for a quarter more, for others than the longest text: that one doubles.
        let longest = self.own.iter().map(|block| block.rows).max().unwrap_or(0);
        self.capacity = live + ((live - longest) / 4).next_multiple_of(least);
        self.end = 0;
        self.left.clear();
        self.is_anew = true;
        let held = core::mem::take(&mut self.own);
        for at in (0..texts.len()).map(place) {
            if let Some(block) = held.get(self.of[at] as usize) {
                self.of[at] = self.own.len() as u32;
                self.push(block.text, at, block.rows)?;
            }
        }
        Ok(())
    }

    /// Adds what the buffer has to be sent, sorted: the first of `rows` for a new block, else what
    /// is dirty of it, and the rows that a text left.
    pub fn changed<'a>(
        &self,
        changed: Option<&[usize]>,
        of: impl Fn(usize) -> Option<(&'a Dirty, u32)>,
        out: &mut Vec<Range<u32>>,
    ) -> Flat<()> {
        out.clear();
        let changed = changed.filter(|_| !self.is_fitted);
        grow(
            out,
            self.left.len() + changed.map_or(self.own.len(), <[usize]>::len),
        )?;
        out.extend(self.left.iter().cloned());
        for at in places(changed, self.of.len()) {
            let Some((_, block)) = self.of(at as u32) else {
                continue;
            };
            let Some((dirty, used)) = of(block.at) else {
                continue;
            };
            if block.is_new {
                out.push(block.start..block.start + used);
                continue;
            }
            for rows in dirty.spans(block.rows) {
                grow(out, 1)?;
                out.push(block.start + rows.start..block.start + rows.end);
            }
        }
        out.sort_unstable_by_key(|rows| rows.start);
        Ok(())
    }

    /// Appends the bytes of `rows`. `fill` writes those of the text at a place from a row of its own
    /// on, as many as it has; what no text writes is zeros.
    pub fn read(
        &self,
        rows: Range<u32>,
        stride: usize,
        payload: &mut Vec<u8>,
        fill: impl Fn(usize, usize, &mut [u8]),
    ) {
        let from = payload.len();
        payload.resize(from + (rows.end - rows.start) as usize * stride, 0);
        let first = self.own.partition_point(|block| block.end() <= rows.start);
        for block in &self.own[first..] {
            if block.start >= rows.end {
                break;
            }
            let start = block.start.max(rows.start);
            let end = block.end().min(rows.end);
            let bytes = |row: u32| from + (row - rows.start) as usize * stride;
            fill(
                block.at,
                (start - block.start) as usize,
                &mut payload[bytes(start)..bytes(end)],
            );
        }
    }

    /// Says that the buffer was sent all of it.
    pub fn sent(&mut self) {
        if self.is_fitted {
            for block in &mut self.own {
                block.is_new = false;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn starts(blocks: &Blocks) -> Vec<(u32, u32, u32)> {
        let own = blocks.iter();
        own.map(|block| (block.text, block.start, block.rows))
            .collect()
    }

    fn fit(blocks: &mut Blocks, texts: &[(u32, u32)]) {
        let rows = |at: usize| Ok(texts[at]);
        blocks.place(None, texts.len(), None, rows, 16).unwrap();
    }

    #[test]
    fn a_block_stays_while_its_text_fits() {
        let mut blocks = Blocks::default();
        let mut fit = |texts: &[(u32, u32)]| {
            super::tests::fit(&mut blocks, texts);
            let made = (
                starts(&blocks),
                blocks.left.clone(),
                blocks.is_anew,
                blocks.capacity,
            );
            blocks.sent();
            made
        };
        // A text alone gets what it asks for, and grows where it is.
        assert_eq!(fit(&[(5, 16)]), (vec![(5, 0, 16)], vec![], true, 16));
        assert_eq!(fit(&[(5, 64)]), (vec![(5, 0, 64)], vec![], true, 64));
        let three = [(2, 64), (5, 64), (9, 64)];
        let placed = vec![(2, 0, 64), (5, 64, 64), (9, 128, 64)];
        assert_eq!(fit(&three), (placed.clone(), vec![], true, 224));
        assert_eq!(fit(&three), (placed, vec![], false, 224));
        // One goes, and one that asks for less stays.
        let two = vec![(5, 64, 64), (9, 128, 64)];
        assert_eq!(fit(&[(5, 16), (9, 64)]), (two, vec![0..64], false, 224));
        // Small ones go behind the last, not into the gap, whose rows are zeros only from now on.
        let made = fit(&[(1, 16), (5, 64), (9, 64)]);
        assert_eq!(
            made,
            (
                vec![(5, 64, 64), (9, 128, 64), (1, 192, 16)],
                vec![],
                false,
                224
            )
        );
        // One outgrows its block, and all of them the buffer.
        let made = fit(&[(1, 16), (5, 128), (9, 64)]);
        assert_eq!(
            made,
            (
                vec![(1, 0, 16), (5, 16, 128), (9, 144, 64)],
                vec![],
                true,
                240
            )
        );
        assert_eq!(
            fit(&[]),
            (vec![], vec![0..16, 16..144, 144..208], false, 240)
        );
    }

    #[test]
    fn a_buffer_of_little_but_gaps_is_laid_out_again() {
        let mut blocks = Blocks::default();
        let texts: Vec<(u32, u32)> = (1..=200).map(|id| (id, 16)).collect();
        fit(&mut blocks, &texts);
        blocks.sent();
        for left in (1..200).rev() {
            fit(&mut blocks, &texts[200 - left..]);
            blocks.sent();
            assert!(blocks.end() <= left as u32 * 16 * 2 + 1024);
        }
    }

    #[test]
    fn what_a_buffer_is_sent_is_sorted_and_holds_zeros_where_no_text_is() {
        let mut blocks = Blocks::default();
        fit(&mut blocks, &[(1, 16), (2, 16), (3, 16)]);
        blocks.sent();
        fit(&mut blocks, &[(1, 16), (3, 16), (4, 16)]);
        let mut dirty = Dirty::default();
        dirty.mark(3..4);
        let clean = Dirty::default();
        let mut out = Vec::new();
        let of = |at| Some((if at == 1 { &dirty } else { &clean }, 5));
        blocks.changed(None, of, &mut out).unwrap();
        assert_eq!(out, [16..32, 32..40, 48..53]);
        let mut payload = vec![9];
        // Text 1 has two rows only.
        blocks.read(14..34, 1, &mut payload, |text, row, out| {
            for (at, byte) in out.iter_mut().enumerate() {
                if text == 1 {
                    *byte = (row + at) as u8 + 100;
                }
            }
        });
        let mut expected = vec![9];
        expected.extend([0; 18]);
        expected.extend([100, 101]);
        assert_eq!(payload, expected);
    }
}
