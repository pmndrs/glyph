//! Line edges at breaks the paragraph's shaping reaches across.
//!
//! Such an edge draws the clusters around it shaped alone. The fitter prices those shapings and
//! the lines it chose draw them, so each is kept, keyed by its clusters and which of its ends are
//! line ends, until an edit comes near enough to change it.

use super::*;

const LEAD: u8 = 1;
const TRAIL: u8 = 2;
const CORRECTED: u8 = CLUSTER_ALLOWED_BREAK | CLUSTER_BREAK_CORRECTION;

/// The paragraph lanes an island reads.
#[derive(Clone, Copy)]
pub(super) struct Lanes<'a> {
    pub text: &'a [u16],
    pub runs: &'a [Run],
    pub bounds: &'a [u32],
    pub flags: &'a [u8],
    pub advance_units: &'a [i64],
    pub glyph_starts: &'a [u32],
    pub glyph_counts: &'a [u32],
    pub styles: &'a Styles,
    pub fonts: &'a Fonts,
}

/// Clusters a line draws, and what to add to one of them for its place in the lanes of the
/// islands, if its glyphs are there.
pub(super) type Part = (Range<usize>, Option<usize>);

#[derive(Clone, Copy, Debug)]
struct Island {
    /// Clusters `start..end`, shaped as a line's start, its end, or both.
    start: u32,
    end: u32,
    edges: u8,
    /// Its first cluster's place in the lanes.
    lane: usize,
    /// Whether a boundary inside is safe in the paragraph, and here whatever text follows, so that
    /// the glyphs past it are the paragraph's own.
    settled: bool,
    /// What it changes of the width its clusters have in the paragraph.
    change: Correction,
}

#[derive(Default)]
pub(super) struct Islands {
    /// Ascending by clusters and edges.
    islands: Vec<Island>,
    /// Glyphs in text order, as the paragraph's own.
    pub shape: ShapeArena,
    /// Of each island's clusters what the paragraph's lanes hold of its own.
    pub advances: Vec<f64>,
    pub glyph_starts: Vec<u32>,
    pub glyph_counts: Vec<u32>,
    /// How many clusters the lanes held after the first layout they are of.
    first: usize,
}

pub(super) struct Pricing<'a, 'b, 'c> {
    pub lanes: Lanes<'a>,
    pub islands: &'a mut Islands,
    pub context: &'a mut FlatContext<'c>,
    pub shaped_units: &'b mut u32,
}

impl Lanes<'_> {
    fn count(&self) -> usize {
        self.flags.len()
    }

    fn run_of(&self, cluster: usize) -> Option<usize> {
        let start = self.bounds[cluster];
        let run = self.runs.partition_point(|run| run.text_end <= start);
        self.runs
            .get(run)
            .filter(|run| run.text_start <= start)
            .map(|_| run)
    }

    /// From font units to the size of run `run`.
    fn scale(&self, run: usize) -> f64 {
        let run = &self.runs[run];
        f64::from(run.style.font_size) / self.fonts.get(run.font).units_per_em
    }

    /// As much of `text`, which run `run` holds a part of, as belongs to the run's stretch. An
    /// island is shaped with the text around it, whichever font draws that.
    fn in_stretch(&self, run: usize, text: Range<u32>) -> Range<u32> {
        let (mut first, mut last) = (run, run);
        while self.runs[first].continues && self.runs[first].text_start > text.start {
            first -= 1;
        }
        while let Some(next) = self.runs.get(last + 1)
            && next.continues
            && next.text_start < text.end
        {
            last += 1;
        }
        text.start.max(self.runs[first].text_start)..text.end.min(self.runs[last].text_end)
    }

    /// The clusters next to `boundary` in its run, before it or after it, up to the safe boundary
    /// number `pieces` and within `ISLAND_CAP`.
    fn beside(&self, boundary: usize, edge: u8, mut pieces: usize) -> (usize, usize) {
        let safe = |cluster: usize| self.flags[cluster] & CLUSTER_SAFE_BEFORE != 0;
        let within = self.run_of(boundary - usize::from(edge == TRAIL));
        let run = within.map_or(0..0, |run| {
            self.runs[run].text_start..self.runs[run].text_end
        });
        let (mut start, mut end) = (boundary, boundary);
        if edge == LEAD {
            let limit = (boundary + ISLAND_CAP).min(self.count());
            while pieces > 0 && end < limit && self.bounds[end] < run.end {
                end += 1;
                pieces -= usize::from(end < limit && safe(end));
            }
        } else {
            let limit = boundary.saturating_sub(ISLAND_CAP);
            while pieces > 0 && start > limit && self.bounds[start] > run.start {
                start -= 1;
                pieces -= usize::from(safe(start));
            }
        }
        (start, end)
    }

    fn corrected(&self, boundary: usize) -> bool {
        boundary > 0 && self.flags[boundary - 1] & CORRECTED == CORRECTED
    }
}

impl Islands {
    pub fn clear(&mut self) {
        *self = Self::default();
    }

    /// Forgets the islands clusters `start..end` can reach and moves the ones after them by
    /// `delta` clusters and `units` of text.
    pub fn edit(&mut self, start: usize, end: usize, delta: u32, units: u32) {
        let margin = SHAPING_CONTEXT as u32;
        let (start, end) = (start as u32, end as u32);
        let first = self
            .islands
            .partition_point(|island| island.start + (ISLAND_CAP as u32 * 64) < start);
        let mut keep = first;
        for at in first..self.islands.len() {
            let mut island = self.islands[at];
            if island.end + margin > start && island.start < end + margin {
                continue;
            }
            if island.start >= end {
                if units != 0 {
                    let last = island.lane + (island.end - island.start) as usize - 1;
                    let glyphs = self.glyph_starts[island.lane] as usize
                        ..(self.glyph_starts[last] + self.glyph_counts[last]) as usize;
                    shift(&mut self.shape.clusters[glyphs], units);
                }
                island.start = island.start.wrapping_add(delta);
                island.end = island.end.wrapping_add(delta);
            }
            self.islands[keep] = island;
            keep += 1;
        }
        self.islands.truncate(keep);
    }

    /// Forgets every island once the lanes hold twice what one layout needed: the rest is of
    /// widths and texts that are gone. The caller then places every line again.
    pub fn compact(&mut self) -> bool {
        let held = self.advances.len();
        if self.first == 0 {
            self.first = held;
        }
        let is_full = held >= 2048.max(self.first * 2);
        if is_full {
            self.clear();
        }
        is_full
    }

    fn shaped(
        &mut self,
        context: &mut FlatContext<'_>,
        lanes: Lanes<'_>,
        (start, end): (usize, usize),
        edges: u8,
        shaped_units: &mut u32,
    ) -> Result<Island, EngineError> {
        let key = (start as u32, end as u32, edges);
        let same = |island: &Island| (island.start, island.end, island.edges);
        let at = match self.islands.binary_search_by_key(&key, same) {
            Ok(at) => return Ok(self.islands[at]),
            Err(at) => at,
        };
        let count = lanes.count();
        let run = lanes.run_of(start).ok_or(EngineError::InvalidRequest)?;
        let scale = lanes.scale(run);
        let (item_start, item_end) = (lanes.bounds[start], lanes.bounds[end]);
        let Range {
            start: before,
            end: after,
        } = lanes.in_stretch(
            run,
            lanes.bounds[start.saturating_sub(SHAPING_CONTEXT)]
                ..lanes.bounds[(end + SHAPING_CONTEXT).min(count)],
        );
        let run = lanes.runs[run];
        let font = lanes.fonts.get(run.font).shaping;
        let (lead, trail) = (edges & LEAD != 0, edges & TRAIL != 0);
        *shaped_units += item_end - item_start;
        let shape = &mut self.shape;
        let glyph_start = shape.glyph_ids.len();
        context
            .shaper
            .with_shaped_range(
                font,
                lanes.text,
                ShapeRunRef {
                    text_start: run.text_start,
                    text_end: run.text_end,
                    script: run.script,
                    language: lanes.styles.arena.resolved_language(run.style),
                    features: lanes.styles.arena.resolved_features(run.style),
                    direction: run.direction,
                    graphemes: lanes.bounds,
                    flags: SHAPE_FLAGS,
                },
                ShapeRangeRef {
                    item_start,
                    item_end,
                    context_start: if lead { item_start } else { before },
                    context_end: if trail { item_end } else { after },
                    flags: SHAPE_FLAGS
                        | u32::from(lead || start == 0)
                        | (u32::from(trail || end == count) << 1),
                },
                |shaped| shape.append(0, font, 0, item_start, item_end, shaped),
            )
            .map_err(shaper_error)?;

        if run.direction != 0 {
            reverse_glyphs(shape, glyph_start);
        }
        let failed = |_| EngineError::ResultTooLarge;
        let lane = self.advances.len();
        self.advances
            .try_reserve_cold(end - start)
            .map_err(failed)?;
        self.glyph_starts
            .try_reserve_cold(end - start)
            .map_err(failed)?;
        self.glyph_counts
            .try_reserve_cold(end - start)
            .map_err(failed)?;
        self.islands.try_reserve_cold(1).map_err(failed)?;
        let mut glyph = glyph_start;
        let (mut advance, mut space, mut trailing) = (0_i64, 0_i64, 0_i64);
        let mut settled = false;
        for cluster in start..end {
            let first = glyph;
            while shape
                .clusters
                .get(glyph)
                .is_some_and(|text| *text < lanes.bounds[cluster + 1])
            {
                glyph += 1;
            }
            // A pair that kerns across the boundary makes it unsafe to break. More than a pair can
            // still find what it looks for in the text that follows.
            settled |= cluster > start
                && lanes.flags[cluster] & CLUSTER_SAFE_BEFORE != 0
                && (first..glyph).all(|glyph| {
                    shape.glyph_flags[glyph] & GLYPH_FLAG_UNSAFE_TO_BREAK == 0
                        && !shape.beyond_pairs[glyph]
                });
            let is_space = lanes.flags[cluster] & CLUSTER_SPACE != 0;
            let spacing = if is_space {
                run.style.word_spacing
            } else {
                0.0
            };
            let mut sum = f64::from(run.style.letter_spacing + spacing);
            for x_advance in &shape.x_advances[first..glyph] {
                sum += f64::from(x_advance.unsigned_abs()) * scale;
            }
            self.advances.push(sum);
            self.glyph_starts.push(first as u32);
            self.glyph_counts.push((glyph - first) as u32);
            let change = layout_units_from_scaled(sum) - lanes.advance_units[cluster];
            advance += change;
            space += change * i64::from(is_space);
            trailing = (trailing + change) * i64::from(is_space);
        }
        let unit = |value: i64| i32::try_from(value).map_err(|_| EngineError::ResultTooLarge);
        let island = Island {
            start: start as u32,
            end: end as u32,
            edges,
            lane,
            settled,
            change: Correction {
                advance: unit(advance)?,
                space: unit(space)?,
                trailing: unit(trailing)?,
            },
        };
        self.islands.insert(at, island);
        Ok(island)
    }

    /// The clusters beside `boundary` shaped as a line's start or end, as far as that changes them.
    fn edge(
        &mut self,
        context: &mut FlatContext<'_>,
        lanes: Lanes<'_>,
        boundary: usize,
        edge: u8,
        shaped_units: &mut u32,
    ) -> Result<Option<Island>, EngineError> {
        if !lanes.corrected(boundary) {
            return Ok(None);
        }
        let mut pieces = 2;
        let mut clusters = lanes.beside(boundary, edge, pieces);
        loop {
            let island = self.shaped(context, lanes, clusters, edge, shaped_units)?;
            if island.settled {
                return Ok(Some(island));
            }
            pieces += 1;
            let more = lanes.beside(boundary, edge, pieces);
            if more == clusters {
                return Ok(Some(island));
            }
            clusters = more;
        }
    }

    /// What line `start..end` draws shaped again: its start and its end, or all of it when they
    /// meet.
    fn edges(
        &mut self,
        context: &mut FlatContext<'_>,
        lanes: Lanes<'_>,
        (start, end): (usize, usize),
        shaped_units: &mut u32,
    ) -> Result<[Option<Island>; 2], EngineError> {
        let lead = self.edge(context, lanes, start, LEAD, shaped_units)?;
        let tail = self.edge(context, lanes, end, TRAIL, shaped_units)?;
        let apart =
            lead.map_or(start as u32, |lead| lead.end) < tail.map_or(end as u32, |tail| tail.start);
        if apart || lead.is_none() && tail.is_none() {
            return Ok([lead, tail]);
        }
        let whole = self.shaped(context, lanes, (start, end), LEAD | TRAIL, shaped_units)?;
        Ok([Some(whole), None])
    }

    /// What line `start..end` draws: its start, its body and its end.
    pub fn parts(
        &mut self,
        context: &mut FlatContext<'_>,
        lanes: Lanes<'_>,
        (start, end): (usize, usize),
        shaped_units: &mut u32,
    ) -> Flat<[Part; 3]> {
        let edges = self.edges(context, lanes, (start, end), shaped_units)?;
        let part = |edge: Option<Island>, none: usize| {
            edge.map_or((none..none, None), |island| {
                let start = island.start as usize;
                let lane = island.lane.wrapping_sub(start);
                (start..island.end as usize, Some(lane))
            })
        };
        let (lead, tail) = (part(edges[0], start), part(edges[1], end));
        let body = (lead.0.end..tail.0.start, None);
        Ok([lead, body, tail])
    }
}

impl Pricing<'_, '_, '_> {
    fn price(&mut self, boundary: usize, edge: u8) -> Result<Correction, EngineError> {
        let island =
            self.islands
                .edge(self.context, self.lanes, boundary, edge, self.shaped_units)?;
        Ok(island.map_or(Correction::ZERO, |island| island.change))
    }
}

impl BreakCorrections for Pricing<'_, '_, '_> {
    fn left(&mut self, boundary: usize) -> Result<Correction, EngineError> {
        self.price(boundary, TRAIL)
    }

    fn right(&mut self, boundary: usize) -> Result<Correction, EngineError> {
        self.price(boundary, LEAD)
    }

    fn whole_line(&mut self, start: usize, end: usize) -> Result<Option<Correction>, EngineError> {
        let line = (start, end);
        let edges = self
            .islands
            .edges(self.context, self.lanes, line, self.shaped_units)?;
        let whole = edges[0].filter(|island| island.edges == LEAD | TRAIL);
        Ok(whole.map(|island| island.change))
    }
}
