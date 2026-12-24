//! Whether a font's table of colors holds together. HarfBuzz uses none of one that is broken
//! anywhere, even where no glyph asks for it, and then takes glyphs by their outlines.

use std::collections::BTreeMap;

/// Paint nested deeper breaks the table.
const MOST_DEPTH: usize = 64;

pub fn is_sound(table: &[u8]) -> bool {
    Table(table).check().is_some()
}

/// By where paint is, how deep it is nested.
type Heights = BTreeMap<usize, usize>;

struct Table<'a>(&'a [u8]);

impl Table<'_> {
    fn number(&self, at: usize, bytes: usize) -> Option<usize> {
        let bytes = self.0.get(at..at.checked_add(bytes)?)?;
        Some(bytes.iter().fold(0, |all, byte| all << 8 | *byte as usize))
    }

    fn spans(&self, at: usize, count: usize, size: usize) -> Option<()> {
        let end = at.checked_add(count.checked_mul(size)?)?;
        (end <= self.0.len()).then_some(())
    }

    /// Where an offset leads from a place, and `None` within if it leads nowhere on purpose.
    fn follow(&self, from: usize, at: usize, bytes: usize) -> Option<Option<usize>> {
        let by = self.number(at, bytes)?;
        Some((by != 0).then_some(from + by))
    }

    fn check(&self) -> Option<()> {
        let version = self.number(0, 2)?;
        let [glyphs, layers] = [self.number(4, 4)?, self.number(8, 4)?];
        self.spans(glyphs, self.number(2, 2)?, 6)?;
        self.spans(layers, self.number(12, 2)?, 4)?;
        if version == 0 {
            return Some(());
        }
        let mut heights = BTreeMap::new();
        self.each(14, |list| self.paints(list, 6, &mut heights))?;
        self.each(18, |list| self.paints(list, 4, &mut heights))?;
        self.each(22, |clips| self.clips(clips))?;
        self.each(26, |map| self.map(map))?;
        self.each(30, |store| self.store(store))
    }

    /// Checks what a field of the head leads to, if it leads anywhere.
    fn each(&self, field: usize, check: impl FnOnce(usize) -> Option<()>) -> Option<()> {
        self.follow(0, field, 4)?.map_or(Some(()), check)
    }

    /// Entries that end with where their paint is.
    fn paints(&self, list: usize, size: usize, heights: &mut Heights) -> Option<()> {
        let count = self.number(list, 4)?;
        self.spans(list + 4, count, size)?;
        for end in (1..=count).map(|entry| list + 4 + entry * size) {
            if let Some(paint) = self.follow(list, end - 4, 4)? {
                self.paint(paint, 0, heights)?;
            }
        }
        Some(())
    }

    fn clips(&self, clips: usize) -> Option<()> {
        let count = self.number(clips + 1, 4)?;
        self.spans(clips + 5, count, 7)?;
        for clip in (0..count).map(|clip| clips + 5 + clip * 7) {
            let Some(shape) = self.follow(clips, clip + 4, 3)? else {
                continue;
            };
            let size = match self.number(shape, 1)? {
                1 => 9,
                2 => 13,
                _ => 1,
            };
            self.spans(shape, 1, size)?;
        }
        Some(())
    }

    fn map(&self, map: usize) -> Option<()> {
        let entry = ((self.number(map + 1, 1)? >> 4) & 3) + 1;
        match self.number(map, 1)? {
            0 => self.spans(map + 4, self.number(map + 2, 2)?, entry),
            1 => self.spans(map + 6, self.number(map + 2, 4)?, entry),
            _ => Some(()),
        }
    }

    fn store(&self, store: usize) -> Option<()> {
        if self.number(store, 2)? != 1 {
            return None;
        }
        if let Some(regions) = self.follow(store, store + 2, 4)? {
            let axes = self.number(regions, 2)?;
            self.spans(regions + 4, self.number(regions + 2, 2)? * axes, 6)?;
        }
        for set in 0..self.number(store + 6, 2)? {
            let Some(set) = self.follow(store, store + 8 + set * 4, 4)? else {
                continue;
            };
            let [rows, words, columns] = [0, 2, 4].map(|field| self.number(set + field, 2));
            let (rows, words, columns) = (rows?, words?, columns?);
            // Some of the numbers of a row take twice the bytes of the others.
            let (wide, scale) = (words & 0x7FFF, 1 + (words >> 15));
            if wide > columns {
                return None;
            }
            self.spans(set + 6 + columns * 2, rows, (wide + columns) * scale)?;
        }
        Some(())
    }

    /// How deep paint is nested, itself included.
    fn paint(&self, at: usize, above: usize, heights: &mut Heights) -> Option<usize> {
        let height = match heights.get(&at) {
            Some(height) => *height,
            None if above >= MOST_DEPTH => return None,
            None => {
                let kind = self.own(at)?;
                let within: &[usize] = match kind {
                    10 | 12..=31 => &[1],
                    32 => &[1, 5],
                    _ => &[],
                };
                let mut deepest = 0;
                for field in within {
                    if let Some(paint) = self.follow(at, at + field, 3)? {
                        deepest = deepest.max(self.paint(paint, above + 1, heights)?);
                    }
                }
                heights.insert(at, deepest + 1);
                deepest + 1
            }
        };
        (above + height <= MOST_DEPTH).then_some(height)
    }

    /// Checks paint but for the paint within it, and tells its kind.
    fn own(&self, at: usize) -> Option<usize> {
        /// Bytes by the number of each kind of paint, from one.
        const SIZES: [usize; 32] = [
            6, 5, 9, 16, 20, 16, 20, 12, 16, 6, 3, 7, 7, 8, 12, 8, 12, 12, 16, 6, 10, 10, 14, 6,
            10, 10, 14, 8, 12, 12, 16, 8,
        ];
        let kind = self.number(at, 1)?;
        let size = kind.checked_sub(1).and_then(|kind| SIZES.get(kind));
        self.spans(at, 1, size.copied().unwrap_or(1))?;
        // Those that vary are the odd ones, and take four bytes more.
        let more = kind % 2 * 4;
        if let 4..=9 = kind {
            if let Some(line) = self.follow(at, at + 1, 3)? {
                self.spans(line + 3, self.number(line + 1, 2)?, 6 + more)?;
            }
        }
        if let 12 | 13 = kind {
            if let Some(matrix) = self.follow(at, at + 4, 3)? {
                self.spans(matrix, 1, 24 + more)?;
            }
        }
        Some(kind)
    }
}
