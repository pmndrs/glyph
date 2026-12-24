//! Where each text of a root has its rows in a buffer that all of them share.

use super::*;

/// The rows of one text, which count from 0 for the text itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Block {
    pub text: u32,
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

/// Blocks one after another. A text keeps its block while it fits, so that no edit touches the
/// rows of another text.
#[derive(Default)]
pub(super) struct Blocks {
    own: Vec<Block>,
    /// Where the last block ends or ended. The buffer is zeros from here.
    end: u32,
    capacity: u32,
    /// Rows a text left since the last publication.
    left: Vec<Range<u32>>,
    is_anew: bool,
}

impl Blocks {
    pub fn iter(&self) -> core::slice::Iter<'_, Block> {
        self.own.iter()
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

    /// Gives `text` a block behind the others and says where it starts.
    pub fn push(&mut self, text: u32, rows: u32) -> Flat<u32> {
        let start = self.end;
        self.end = start.checked_add(rows).ok_or(EngineError::ResultTooLarge)?;
        grow(&mut self.own, 1)?;
        self.own.push(Block {
            text,
            start,
            rows,
            is_new: true,
        });
        Ok(start)
    }

    /// Gives each of `texts`, sorted by id, the rows it asks for in multiples of `least`, and takes
    /// the blocks of all others. A text that outgrew its block moves behind the others.
    pub fn fit(&mut self, texts: &[(u32, u32)], least: u32) -> Flat<()> {
        self.left.clear();
        self.is_anew = false;
        let mut is_placed = Vec::new();
        grow(&mut is_placed, texts.len())?;
        is_placed.resize(texts.len(), false);
        grow(&mut self.left, self.own.len())?;
        let (end, left) = (&mut self.end, &mut self.left);
        self.own.retain_mut(|block| {
            let at = texts.binary_search_by_key(&block.text, |(id, _)| *id);
            let rows = at.map_or(0, |at| texts[at].1);
            // Behind the last block is room.
            if rows > block.rows && block.end() == *end {
                *end += rows - block.rows;
                block.rows = rows;
            }
            let stays = 0 < rows && rows <= block.rows;
            if let (true, Ok(at)) = (stays, at) {
                is_placed[at] = true;
            } else {
                left.push(block.start..block.end());
            }
            stays
        });
        for ((text, rows), is_placed) in texts.iter().zip(is_placed) {
            if !is_placed && *rows != 0 {
                self.push(*text, *rows)?;
            }
        }
        let live: u32 = self.own.iter().map(|block| block.rows).sum();
        if live != 0 && (self.end > self.capacity || self.end > live * 2 + 1024) {
            // Room for a quarter more, for others than the longest text: that one doubles.
            let longest = self.own.iter().map(|block| block.rows).max().unwrap_or(0);
            self.capacity = live + ((live - longest) / 4).next_multiple_of(least);
            self.end = 0;
            for block in &mut self.own {
                block.start = self.end;
                block.is_new = true;
                self.end = block.end();
            }
            self.left.clear();
            self.is_anew = true;
        }
        Ok(())
    }

    /// Adds what the buffer has to be sent, sorted: the first of `rows` for a new block, else what
    /// is dirty of it, and the rows that a text left.
    pub fn changed<'a>(
        &self,
        of: impl Fn(u32) -> Option<(&'a Dirty, u32)>,
        out: &mut Vec<Range<u32>>,
    ) -> Flat<()> {
        out.clear();
        grow(out, self.left.len() + self.own.len())?;
        out.extend(self.left.iter().cloned());
        for block in &self.own {
            let Some((dirty, used)) = of(block.text) else {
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
        if !self.left.is_empty() {
            out.sort_unstable_by_key(|rows| rows.start);
        }
        Ok(())
    }

    /// Appends the bytes of `rows`. `fill` writes those of a text from a row of its own on, as many
    /// as it has; what no text writes is zeros.
    pub fn read(
        &self,
        rows: Range<u32>,
        stride: usize,
        payload: &mut Vec<u8>,
        fill: impl Fn(u32, usize, &mut [u8]),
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
                block.text,
                (start - block.start) as usize,
                &mut payload[bytes(start)..bytes(end)],
            );
        }
    }

    /// Says that the buffer was sent all of it.
    pub fn sent(&mut self) {
        for block in &mut self.own {
            block.is_new = false;
        }
        self.left.clear();
        self.is_anew = false;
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

    #[test]
    fn a_block_stays_while_its_text_fits() {
        let mut blocks = Blocks::default();
        let mut fit = |texts: &[(u32, u32)]| {
            blocks.fit(texts, 16).unwrap();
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
        let placed = vec![(5, 0, 64), (2, 64, 64), (9, 128, 64)];
        assert_eq!(fit(&three), (placed.clone(), vec![], true, 224));
        assert_eq!(fit(&three), (placed, vec![], false, 224));
        // One goes, and one that asks for less stays.
        let two = vec![(5, 0, 64), (9, 128, 64)];
        assert_eq!(fit(&[(5, 16), (9, 64)]), (two, vec![64..128], false, 224));
        // Small ones go behind the last, not into the gap, whose rows are zeros only from now on.
        let made = fit(&[(1, 16), (5, 64), (9, 64)]);
        assert_eq!(
            made,
            (
                vec![(5, 0, 64), (9, 128, 64), (1, 192, 16)],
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
                vec![(9, 0, 64), (1, 64, 16), (5, 80, 128)],
                vec![],
                true,
                240
            )
        );
        assert_eq!(fit(&[]), (vec![], vec![0..64, 64..80, 80..208], false, 240));
    }

    #[test]
    fn a_buffer_of_little_but_gaps_is_laid_out_again() {
        let mut blocks = Blocks::default();
        let texts: Vec<(u32, u32)> = (1..=200).map(|id| (id, 16)).collect();
        blocks.fit(&texts, 16).unwrap();
        blocks.sent();
        for left in (1..200).rev() {
            blocks.fit(&texts[200 - left..], 16).unwrap();
            blocks.sent();
            assert!(blocks.end() <= left as u32 * 16 * 2 + 1024);
        }
    }

    #[test]
    fn what_a_buffer_is_sent_is_sorted_and_holds_zeros_where_no_text_is() {
        let mut blocks = Blocks::default();
        blocks.fit(&[(1, 16), (2, 16), (3, 16)], 16).unwrap();
        blocks.sent();
        blocks.fit(&[(1, 16), (3, 16), (4, 16)], 16).unwrap();
        let mut dirty = Dirty::default();
        dirty.mark(3..4);
        let clean = Dirty::default();
        let mut out = Vec::new();
        let of = |text| Some((if text == 3 { &dirty } else { &clean }, 5));
        blocks.changed(of, &mut out).unwrap();
        assert_eq!(out, [16..32, 32..48, 48..53]);
        let mut payload = vec![9];
        // Text 1 has two rows only.
        blocks.read(14..34, 1, &mut payload, |text, row, out| {
            for (at, byte) in out.iter_mut().enumerate() {
                if text == 3 {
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
