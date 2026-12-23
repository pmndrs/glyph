//! Bidi levels of the text, and the order they give a line.
//!
//! Text without a right-to-left character or a control has no levels, which stands for zeros. An
//! edit among strong characters of one direction takes their level; any other resolves its bidi
//! paragraph again.

use super::*;
use crate::bidi::{self, Reach};

/// How far the check looks for the strong characters around an edit.
const LOOK: usize = 64;

#[derive(Default)]
pub(super) struct Levels {
    pub direction: u8,
    /// Per unit, or empty while every level is 0.
    units: Vec<u8>,
    /// Where each bidi paragraph starts and its level, empty with `units`.
    bases: Vec<(u32, u8)>,
    /// Characters that can give a level other than 0.
    complex: usize,
    /// Per unit of the line being placed, after rule L1.
    line: Vec<u8>,
}

/// What an edit did to the levels.
pub(super) struct LevelChange {
    /// The level of the inserted text if no other unit changed its own and it has one.
    pub same: Option<u8>,
    /// Text whose paragraph level changed, which places its lines anew.
    pub base: Option<Range<usize>>,
    /// Text whose levels were resolved again.
    pub resolved: Range<usize>,
}

/// Clusters of one level, in the order a line draws its levels.
#[derive(Clone, Copy, Debug)]
pub(super) struct VisualRun {
    pub start: usize,
    pub end: usize,
    pub level: u8,
    /// The glyph after its last.
    pub glyph_end: u32,
}

/// Where a line starts.
#[derive(Default)]
pub(super) struct LineOrder {
    pub base: u8,
    /// Whether the spaces that end the line are drawn before its text.
    pub hung_leads: bool,
}

/// The directions a stretch of text holds, as bits, or `None` if it reaches further.
fn directions(text: &[u16]) -> Option<u8> {
    let mut found = 0;
    let mut index = 0;
    while index < text.len() {
        let (reach, length) = bidi::reach(text, index);
        match reach {
            Reach::Strong(direction) => found |= 1 << direction,
            Reach::Neutral => {}
            Reach::Far => return None,
        }
        index += length;
    }
    Some(found)
}

impl Levels {
    pub fn clear(&mut self) {
        self.units.clear();
        self.bases.clear();
        self.complex = 0;
    }

    pub fn at(&self, unit: usize) -> u8 {
        self.units.get(unit).copied().unwrap_or(0)
    }

    /// One past the units from `unit` on that share its level.
    pub fn level_end(&self, unit: usize, length: usize) -> usize {
        if self.units.is_empty() {
            return length;
        }
        crate::engine::line_kernels::next_transition(&self.units, unit)
    }

    /// The level of the paragraph that holds `unit`, or of the last one.
    fn base(&self, unit: usize) -> u8 {
        let after = self
            .bases
            .partition_point(|(start, _)| *start as usize <= unit);
        after.checked_sub(1).map_or(0, |index| self.bases[index].1)
    }

    /// Before `text[start..start + removed]` becomes `inserted`: the directions both hold.
    pub fn before_edit(
        &mut self,
        text: &[u16],
        start: usize,
        removed: usize,
        inserted: &[u16],
    ) -> Option<u8> {
        let removed = &text[start..start + removed];
        self.complex -= bidi::count_complex(removed);
        self.complex += bidi::count_complex(inserted);
        if self.units.is_empty() {
            return None;
        }
        Some(directions(removed)? | directions(inserted)?)
    }

    /// Follows an edit of `text`, which already holds it.
    pub fn edit(
        &mut self,
        text: &[u16],
        (start, removed, inserted): (usize, usize, usize),
        directions: Option<u8>,
        analysis: &mut BidiAnalysis,
    ) -> Flat<LevelChange> {
        if self.complex == 0 && self.direction != bidi::DIRECTION_RTL {
            let odd = self.bases.iter().any(|(_, level)| level & 1 != 0);
            let same = self.units.is_empty();
            self.units.clear();
            self.bases.clear();
            return Ok(LevelChange {
                same: same.then_some(0),
                base: odd.then_some(0..text.len()),
                resolved: if same {
                    start..start + inserted
                } else {
                    0..text.len()
                },
            });
        }
        let whole = self.units.is_empty();
        if whole {
            grow(&mut self.units, text.len())?;
            self.units.resize(text.len(), 0);
            self.bases.clear();
        } else {
            regap(&mut self.units, start, removed, inserted)?;
            let by = (inserted as u32).wrapping_sub(removed as u32);
            let after = self.bases.partition_point(|(at, _)| *at as usize <= start);
            for (at, _) in &mut self.bases[after..] {
                *at = if *at as usize >= start + removed {
                    at.wrapping_add(by)
                } else {
                    start as u32
                };
            }
            if let Some(level) =
                directions.and_then(|directions| self.local(text, start, inserted, directions))
            {
                self.units[start..start + inserted].fill(level);
                return Ok(LevelChange {
                    same: Some(level),
                    base: None,
                    resolved: start..start + inserted,
                });
            }
        }

        let end = start + inserted;
        let mut range = 0..text.len();
        if !whole {
            range.start = (1..=start.min(text.len().saturating_sub(1)))
                .rev()
                .find(|at| bidi::separates(text, *at))
                .unwrap_or(0);
            // A separator the edit ends with starts a paragraph with the text after it.
            range.end = (end + 1..text.len())
                .find(|at| bidi::separates(text, *at))
                .unwrap_or(text.len());
        }
        bidi::analyze_into(&text[range.clone()], self.direction, analysis)
            .map_err(|_| EngineError::InvalidRequest)?;
        let old = &self.units[range.clone()];
        let new = &analysis.levels;
        let (edit_start, edit_end) = (start - range.start, end - range.start);
        let mut same = None;
        if !whole && new[..edit_start] == old[..edit_start] && new[edit_end..] == old[edit_end..] {
            let level = new.get(edit_start).copied().unwrap_or(0);
            same = new[edit_start..edit_end]
                .iter()
                .all(|other| *other == level)
                .then_some(level);
        }
        self.units[range.clone()].copy_from_slice(new);

        let first = self
            .bases
            .partition_point(|(at, _)| (*at as usize) < range.start);
        let last = if range.end == text.len() {
            self.bases.len()
        } else {
            self.bases
                .partition_point(|(at, _)| (*at as usize) < range.end)
        };
        // Text that had no levels was at level 0.
        let old = self.bases.get(first).map_or(0, |(_, level)| *level);
        let changed = self.bases[first..last]
            .iter()
            .map(|(_, level)| level)
            .chain(&analysis.paragraph_levels)
            .any(|level| *level != old);
        self.bases.splice(
            first..last,
            analysis
                .paragraph_starts
                .iter()
                .zip(&analysis.paragraph_levels)
                .map(|(at, level)| (at + range.start as u32, *level)),
        );
        Ok(LevelChange {
            same,
            base: changed.then_some(range.clone()),
            resolved: range,
        })
    }

    /// The level of text inserted at `start..start + inserted` when only strong characters of one
    /// direction, and neutrals, stand there and around it, before the edit and after it.
    fn local(&self, text: &[u16], start: usize, inserted: usize, directions: u8) -> Option<u8> {
        let mut before = start;
        let direction = loop {
            before = before.checked_sub(1)?;
            if start - before > LOOK {
                return None;
            }
            if (0xdc00..0xe000).contains(&text[before]) {
                before = before.checked_sub(1)?;
            }
            match bidi::reach(text, before).0 {
                Reach::Strong(direction) => break direction,
                Reach::Neutral => {}
                Reach::Far => return None,
            }
        };
        if directions & !(1 << direction) != 0 {
            return None;
        }
        let level = self.units[before];
        let end = start + inserted;
        let mut after = end;
        while after - end <= LOOK {
            if after == text.len() || bidi::separates(text, after + 1) {
                // The neutrals that end a paragraph take its level.
                return (level == self.base(before)).then_some(level);
            }
            let (reach, length) = bidi::reach(text, after);
            match reach {
                Reach::Strong(other) => return (other == direction).then_some(level),
                Reach::Neutral => after += length,
                Reach::Far => return None,
            }
        }
        None
    }

    /// Fills `runs` with the levels of a line of clusters in the order they are drawn, or leaves
    /// it empty when they are drawn in text order. `ltr` says that no run is right to left.
    pub fn order(
        &mut self,
        lanes: Lanes<'_>,
        (start, end): (usize, usize),
        ltr: bool,
        runs: &mut Vec<VisualRun>,
    ) -> Flat<LineOrder> {
        runs.clear();
        let forced = lanes.styles.forced;
        if self.units.is_empty() && !forced || start == end {
            return Ok(LineOrder::default());
        }
        let from = lanes.bounds[start] as usize;
        let units = from..lanes.bounds[end] as usize;
        let base = self.base(from);
        let levels = self.units.get(units.clone()).unwrap_or(&[]);
        // Decided from this line alone, so that a span elsewhere does not cut it differently.
        let even = || {
            if !forced && levels.iter().all(|level| level & 1 == 0) {
                return true;
            }
            // The newline is not drawn, so its level says nothing.
            (start..end).all(|cluster| {
                let text = lanes.bounds[cluster];
                let level = levels.get(text as usize - from).copied().unwrap_or(0);
                lanes.flags[cluster] & CLUSTER_HARD_BREAK != 0
                    || lanes.styles.level(text, level) & 1 == 0
            })
        };
        if ltr || base & 1 == 0 && even() {
            return Ok(LineOrder {
                base,
                hung_leads: false,
            });
        }
        self.line.clear();
        grow(&mut self.line, units.len())?;
        self.line.extend_from_slice(levels);
        // Text without levels is at level 0.
        self.line.resize(units.len(), 0);
        bidi::reset_line_levels(&lanes.text[units], &mut self.line, base);
        for cluster in start..end {
            if lanes.flags[cluster] & CLUSTER_HARD_BREAK != 0 {
                continue;
            }
            let text = lanes.bounds[cluster];
            let level = lanes.styles.level(text, self.line[text as usize - from]);
            let glyph_end = lanes.glyph_starts[cluster] + lanes.glyph_counts[cluster];
            if let Some(run) = runs.last_mut()
                && run.end == cluster
                && run.level == level
            {
                run.end = cluster + 1;
                run.glyph_end = glyph_end;
                continue;
            }
            grow(runs, 1)?;
            runs.push(VisualRun {
                start: cluster,
                end: cluster + 1,
                level,
                glyph_end,
            });
        }
        let hung_leads = runs.last().is_some_and(|run| run.level & 1 != 0);
        // Rule L2.
        let highest = runs.iter().map(|run| run.level).max().unwrap_or(0);
        for level in (1..=highest).rev() {
            // An even level below every odd one is not reversed.
            if !runs
                .iter()
                .any(|run| run.level & 1 != 0 && run.level <= level)
            {
                break;
            }
            for stretch in runs.chunk_by_mut(|a, b| (a.level >= level) == (b.level >= level)) {
                if stretch[0].level >= level {
                    stretch.reverse();
                }
            }
        }
        Ok(LineOrder { base, hung_leads })
    }
}
