//! What a host is told of the size of a text: a record of it and one of each line, as the retained
//! engine gives them. Read from the layout, which is there whenever a preparation ends.

use super::*;
use crate::engine::{
    cluster_state::intrinsic_widths_from_facts,
    flow_composition::FlowLine,
    layout_query::{
        InkBounds, MeasurementSummary, MeasurementTotals, paragraph_measurement_record,
        semantic_line_record,
    },
    semantic_view::SemanticRecord,
};

impl FlatParagraph {
    /// Appends the records of its size. `glyph_info` adds what takes a look at each glyph: how many
    /// there are, how many the fonts lack, and the ink.
    pub fn measure(&mut self, target: &mut Vec<SemanticRecord>, glyph_info: bool) -> Flat<()> {
        if !self.valid {
            return Err(EngineError::InvalidRequest);
        }
        let summary = target.len();
        grow(target, self.lines.len() + 1)?;
        target.push(SemanticRecord::default());
        let line_start = u32::try_from(target.len()).map_err(|_| EngineError::ResultTooLarge)?;
        let line_count = self.lines.len();
        // Where records of glyphs would begin.
        let mut glyph_start = line_start + line_count as u32;
        let mut totals = MeasurementTotals::default();
        let mut glyphs = 0;
        let uniform = self.lines.first().filter(|_| self.styles.is_uniform());
        let uniform = uniform.map(|line| self.line_extents(line)).transpose()?;
        for (index, line) in self.lines.iter().enumerate() {
            let extents = uniform.map_or_else(|| self.line_extents(line), Ok)?;
            let (count, missing, ink) = if glyph_info {
                self.glyph_info(line)
            } else {
                Default::default()
            };
            // Its text goes up to the break that ends it.
            let end = line.cluster_end as usize - usize::from(line.hard_break);
            target.push(semantic_line_record(
                self.owner.paragraph_id,
                index,
                self.bounds[line.cluster_start as usize],
                self.bounds[end],
                glyph_start,
                count,
                FlowLine {
                    block_start: line.top,
                    baseline: line.above,
                    height: line.height,
                    typography: extents.typography,
                    ..FlowLine::default()
                },
                None,
                line.advance,
                ink,
            )?);
            if index == 0 {
                totals.first_ascent = line.top + line.above;
            }
            (glyph_start, glyphs) = (glyph_start + count, glyphs + count as usize);
            totals.missing_glyph_count += missing;
            totals.content_width = totals.content_width.max(line.advance);
            totals.content_height = totals.content_height.max(line.top + line.height);
            totals.consumed_clusters = line.cluster_end as usize;
            totals.paragraph_ink.join(ink);
        }
        let axes = [(AXIS_EXACT, self.settings.width), (AXIS_UNCONSTRAINED, 0.0)];
        let wrap = self.settings.wrap;
        let kept = self.intrinsics.filter(|(own, _)| *own == wrap);
        let (_, intrinsics) = kept.unwrap_or_else(|| {
            let fact = |at: usize| (self.advance_units[at], self.flags[at]);
            (
                wrap,
                intrinsic_widths_from_facts(self.flags.len(), wrap, fact),
            )
        });
        self.intrinsics = Some((wrap, intrinsics));
        let own = MeasurementSummary {
            paragraph_id: self.owner.paragraph_id,
            text_length: self.text.len(),
            cluster_count: self.flags.len(),
            line_start,
            line_count,
            visible_glyph_count: glyphs,
            ink_measured: glyph_info,
            glyphs_deferred: !glyph_info,
            intrinsic_extents: None,
            intrinsics,
        };
        let record = &mut target[summary];
        *record = paragraph_measurement_record(axes, &totals, own)?;
        totals.paragraph_ink.write(record)
    }

    /// How many glyphs a line has, how many its fonts lack, and its ink. A blank has none, where
    /// the retained engine takes in the point that it stands at.
    fn glyph_info(&self, line: &FlatLine) -> (u32, usize, InkBounds) {
        let (mut count, mut missing, mut ink) = (0, 0, InkBounds::default());
        for segment in &self.segments[line.segments()] {
            let shape = if segment.is_island() {
                &self.islands.shape
            } else {
                &self.shape
            };
            let ids = &shape.glyph_ids[segment.glyphs()];
            count += segment.glyph_count;
            missing += ids.iter().filter(|id| **id == 0).count();
            let own = self.boxes[segment.slot as usize];
            if own != NO_INK {
                let [inline, block] = self.placements[segment.slot as usize].map(f64::from);
                let [start, top, end, bottom] = own.map(f64::from);
                let own = [start + inline, top + block, end + inline, bottom + block];
                ink.join(InkBounds::from_box(own));
            }
        }
        (count, missing, ink)
    }
}
