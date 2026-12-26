//! Word and optional break flags on clusters.

use super::*;

impl ClusterArena {
    /// Derives the word-root sidecar used by wrapping and stable placement segments.
    /// Width-only reflow reuses the selected representation without another scan.
    pub(crate) fn ensure_word_breaks(&mut self) -> Result<(), EngineError> {
        if self.word_sidecar_mode != WordSidecarMode::Unbuilt {
            return Ok(());
        }
        self.word_breaks.clear();
        // Below one chunk, scalar composition is cheaper than allocating a sidecar.
        if self.flags.len() < LAYOUT_CHUNK {
            self.word_sidecar_mode = WordSidecarMode::Short;
            return Ok(());
        }
        // Dense break streams stay on chunk/scalar composition; sparse records would rival the
        // source lanes, while negative-prefix summaries preserve first-overflow semantics.
        let Some(break_count) = sparse_break_count(self.flags.iter().copied()) else {
            self.word_sidecar_mode = WordSidecarMode::Dense;
            return Ok(());
        };
        reserve(&mut self.word_breaks, break_count + 1)?;
        let mut advance_units = 0_i64;
        let mut space_units = 0_i64;
        for (index, (&advance, &flags)) in self.advance_units.iter().zip(&self.flags).enumerate() {
            advance_units = advance_units.saturating_add(advance);
            if flags & CLUSTER_SPACE != 0 {
                space_units = space_units.saturating_add(advance);
            }
            if flags & (CLUSTER_ALLOWED_BREAK | CLUSTER_HARD_BREAK) != 0 {
                let Ok(segment_advance) = i32::try_from(advance_units) else {
                    self.word_breaks.clear();
                    self.word_sidecar_mode = WordSidecarMode::Overflow;
                    return Ok(());
                };
                let Ok(segment_space) = i32::try_from(space_units) else {
                    self.word_breaks.clear();
                    self.word_sidecar_mode = WordSidecarMode::Overflow;
                    return Ok(());
                };
                self.word_breaks.push(WordBreakRecord {
                    cluster_end: u32::try_from(index + 1)
                        .map_err(|_| EngineError::ResultTooLarge)?,
                    advance_units: segment_advance,
                    space_units: segment_space,
                });
                advance_units = 0;
                space_units = 0;
            }
        }
        let count = self.advance_units.len();
        if count > 0
            && self
                .word_breaks
                .last()
                .is_none_or(|record| record.cluster_end as usize != count)
        {
            let Ok(segment_advance) = i32::try_from(advance_units) else {
                self.word_breaks.clear();
                self.word_sidecar_mode = WordSidecarMode::Overflow;
                return Ok(());
            };
            let Ok(segment_space) = i32::try_from(space_units) else {
                self.word_breaks.clear();
                self.word_sidecar_mode = WordSidecarMode::Overflow;
                return Ok(());
            };
            self.word_breaks.push(WordBreakRecord {
                cluster_end: u32::try_from(count).map_err(|_| EngineError::ResultTooLarge)?,
                advance_units: segment_advance,
                space_units: segment_space,
            });
        }
        self.word_sidecar_mode = WordSidecarMode::Sparse;
        Ok(())
    }

    pub(super) fn apply_break_flags(
        &mut self,
        text: &[u16],
        unicode: &UnicodeAnalysis,
    ) -> Result<(), EngineError> {
        self.mark_corrected_boundaries(text, 0..self.starts.len());
        for line_break in unicode.line_breaks() {
            let Some(preceding) = self.break_target(line_break.position) else {
                continue;
            };
            if !line_break.required {
                self.mark_optional_break(preceding);
            }
        }
        Ok(())
    }

    /// Flags the boundaries of `range` that one font shapes across and a line may stand at. What hangs stays with the
    /// line before it. A line parts no joined letters, and a ligature only behind a space or an invisible character.
    pub(super) fn mark_corrected_boundaries(
        &mut self,
        text: &[u16],
        range: core::ops::Range<usize>,
    ) {
        for index in range.start..range.end.min(self.flags.len().saturating_sub(1)) {
            if self.flags[index + 1] & (CLUSTER_SAFE_BEFORE | CLUSTER_HANGS) == 0
                && self.flags[index] & CLUSTER_HARD_BREAK == 0
                && self.same_owner(index, index + 1)
                && (self.glyph_counts[index + 1] != 0
                    || self.flags[index] & (CLUSTER_HANGS | CLUSTER_NO_LETTER_SPACING) != 0)
                && !self.joins_next(text, index)
            {
                self.flags[index] |= CLUSTER_BREAK_CORRECTION;
            }
        }
    }

    /// Whether the letters on the two sides of the end of cluster `index` are drawn as one.
    fn joins_next(&self, text: &[u16], index: usize) -> bool {
        let of = |cluster: usize| {
            let units = self.starts[cluster] as usize..self.ends[cluster] as usize;
            char::decode_utf16(text[units].iter().copied()).filter_map(Result::ok)
        };
        // No letter below U+0300 joins the next one.
        text[self.ends[index] as usize - 1] >= 0x300 && harfrust::joins(of(index), of(index + 1))
    }

    /// Records a UAX #14 optional opportunity that ends cluster `preceding`. A shaping-safe
    /// boundary is an allowed break outright. An unsafe boundary is still a legal break —
    /// dropping it produces the short lines of #216 — so it is allowed with a correction the
    /// fitter charges, provided one font owns both sides so the island can be reshaped; across
    /// owners it is dropped.
    pub(super) fn mark_optional_break(&mut self, preceding: usize) {
        if self.boundary_is_shaping_safe(preceding)
            || self.flags[preceding] & CLUSTER_BREAK_CORRECTION != 0
        {
            self.flags[preceding] |= CLUSTER_ALLOWED_BREAK;
        }
    }

    /// Resolve a UAX #14 opportunity to the cluster it can act on, or discard it.
    ///
    /// The two standards disagree by design: UAX #14 LB9 does not attach a combining mark to a
    /// preceding SPACE while UAX #29 GB9 does, so an opportunity can fall strictly inside a
    /// grapheme cluster. A cluster is indivisible for layout, so an opportunity there is
    /// unusable and is discarded rather than promoted to the enclosing boundary -- promoting it
    /// would manufacture a break UAX #14 never offered. A REQUIRED break is never inside a
    /// cluster: UAX #29 GB4 and GB5 make every hard-break control its own, and that cluster's
    /// `CLUSTER_HARD_BREAK` is the break. The one at the end of the text needs no flag.
    ///
    /// What hangs stays together at the end of its line, so the opportunity between a space and a
    /// tab or an ideographic space behind it is discarded too.
    ///
    /// `index_at` names the cluster ending at the offset when the offset is a boundary and the
    /// cluster containing it otherwise. Both consumers of `line_breaks()` route through here.
    pub(super) fn break_target(&self, position: u32) -> Option<usize> {
        // The cluster holding the unit before the offset is the first whose end reaches it.
        let index = match position.checked_sub(1) {
            Some(before) => *self.index_at.get(before as usize)? as usize,
            None => 0,
        };
        let target = self.ends.get(index)?;
        let next_hangs = |flags: &u8| flags & CLUSTER_HANGS != 0;
        (*target == position && !self.flags.get(index + 1).is_some_and(next_hangs)).then_some(index)
    }
}
