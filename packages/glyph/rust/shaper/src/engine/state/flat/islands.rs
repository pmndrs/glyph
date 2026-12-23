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
    pub advances: &'a [f64],
    pub advance_units: &'a [i64],
    pub glyph_starts: &'a [u32],
    pub glyph_counts: &'a [u32],
    pub glyph_ids: &'a [u16],
    pub styles: &'a Styles,
    pub fonts: &'a Fonts,
}

#[derive(Clone, Copy, Debug, Default)]
struct Island {
    /// Clusters `start..end`, shaped as a line's start, its end, or both.
    start: u32,
    end: u32,
    edges: u8,
    /// Where its text began when it was shaped, which its glyphs' clusters count from.
    text_start: u32,
    /// Whether it draws the paragraph's glyphs.
    same: bool,
    placed: bool,
    advance: i32,
    space: i32,
    glyph_start: u32,
    glyph_end: u32,
    /// The pen after it, from its start.
    extent: f64,
}

impl Island {
    fn key(&self) -> (u32, u32, u8) {
        (self.start, self.end, self.edges)
    }
}

#[derive(Default)]
pub(super) struct Islands {
    /// Ascending by key.
    islands: Vec<Island>,
    pub shape: ShapeArena,
    /// The pen before each glyph of a placed island, from the island's start.
    pub pens: Vec<f64>,
    dropped: usize,
}

/// What a line draws in place of its clusters' own glyphs.
#[derive(Clone, Copy, Default)]
pub(super) struct Edges {
    /// Island and the cluster after it.
    pub lead: Option<(usize, usize)>,
    /// Island and its first cluster.
    pub tail: Option<(usize, usize)>,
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

    pub fn same_run(&self, a: usize, b: usize) -> bool {
        self.run_of(a) == self.run_of(b)
    }

    /// The clusters around `boundary` between shaping-safe boundaries, unless they are too many
    /// to reshape.
    fn island(&self, boundary: usize) -> Option<(usize, usize)> {
        let (mut start, mut end) = (boundary, boundary + 1);
        let lowest = boundary.saturating_sub(ISLAND_CAP + 1);
        let highest = (boundary + ISLAND_CAP + 1).min(self.count());
        let inside = |cluster: usize| self.flags[cluster] & CLUSTER_SAFE_BEFORE == 0;
        while start > lowest && self.same_run(start - 1, boundary) && inside(start) {
            start -= 1;
        }
        while end < highest && self.same_run(end, boundary) && inside(end) {
            end += 1;
        }
        (end - start <= ISLAND_CAP).then_some((start, end))
    }

    fn corrected(&self, boundary: usize) -> bool {
        boundary > 0 && self.flags[boundary - 1] & CORRECTED == CORRECTED
    }
}

impl Islands {
    pub fn clear(&mut self) {
        *self = Self::default();
    }

    /// Forgets the islands clusters `start..end` can reach and moves the ones after them.
    pub fn edit(&mut self, start: usize, end: usize, delta: u32) {
        let margin = SHAPING_CONTEXT as u32;
        let (start, end) = (start as u32, end as u32);
        let first = self
            .islands
            .partition_point(|island| island.start + (ISLAND_CAP as u32 * 64) < start);
        let mut keep = first;
        for at in first..self.islands.len() {
            let mut island = self.islands[at];
            if island.end + margin > start && island.start < end + margin {
                self.dropped += (island.glyph_end - island.glyph_start) as usize;
                continue;
            }
            if island.start >= end {
                island.start = island.start.wrapping_add(delta);
                island.end = island.end.wrapping_add(delta);
            }
            self.islands[keep] = island;
            keep += 1;
        }
        self.islands.truncate(keep);
    }

    /// Drops the glyphs no island names once they are most of the arena. Glyphs move, so the
    /// caller then places every line again.
    pub fn compact(&mut self) -> Flat<bool> {
        if self.dropped < 2048 || self.dropped * 2 < self.shape.glyph_ids.len() {
            return Ok(false);
        }
        let mut kept = ShapeArena::default();
        for (index, island) in self.islands.iter_mut().enumerate() {
            let run = self
                .shape
                .runs
                .partition_point(|run| run.glyph_start < island.glyph_start);
            let (start, count) = kept.append_from(&self.shape, run)?;
            kept.runs[index].source_run = index as u32;
            island.glyph_start = start;
            island.glyph_end = start + count;
            island.placed = false;
        }
        self.shape = kept;
        self.dropped = 0;
        Ok(true)
    }

    fn find(&self, start: usize, end: usize, edges: u8) -> Result<usize, usize> {
        self.islands
            .binary_search_by_key(&(start as u32, end as u32, edges), Island::key)
    }

    fn shaped(
        &mut self,
        context: &mut FlatContext<'_>,
        lanes: Lanes<'_>,
        (start, end): (usize, usize),
        edges: u8,
        shaped_units: &mut u32,
    ) -> Result<usize, EngineError> {
        let at = match self.find(start, end, edges) {
            Ok(at) => return Ok(at),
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
                    direction: 0,
                    graphemes: lanes.bounds,
                    flags: 0x40,
                },
                ShapeRangeRef {
                    item_start,
                    item_end,
                    context_start: if lead { item_start } else { before },
                    context_end: if trail { item_end } else { after },
                    flags: 0x40
                        | u32::from(lead || start == 0)
                        | (u32::from(trail || end == count) << 1),
                },
                |shaped| shape.append(0, font, 0, item_start, item_end, shaped),
            )
            .map_err(shaper_error)?;

        let paragraph = lanes.glyph_starts[start] as usize
            ..(lanes.glyph_starts[end - 1] + lanes.glyph_counts[end - 1]) as usize;
        let same = shape.glyph_ids[glyph_start..] == lanes.glyph_ids[paragraph];
        // Glyphs lie in cluster order, so one walk back sums each cluster in shaping order.
        let mut glyph_end = shape.glyph_ids.len();
        let (mut advance, mut space, mut hung) = (0_i64, 0_i64, trail);
        for cluster in (start..end).rev() {
            let from = lanes.bounds[cluster];
            let mut first = glyph_end;
            while first > glyph_start && shape.clusters[first - 1] >= from {
                first -= 1;
            }
            let is_space = lanes.flags[cluster] & CLUSTER_SPACE != 0;
            let spacing = if is_space {
                run.style.word_spacing
            } else {
                0.0
            };
            let mut sum = f64::from(run.style.letter_spacing + spacing);
            for x_advance in &shape.x_advances[first..glyph_end] {
                sum += f64::from(x_advance.unsigned_abs()) * scale;
            }
            glyph_end = first;
            hung &= is_space;
            let change = layout_units_from_scaled(sum) - lanes.advance_units[cluster];
            advance += change * i64::from(!hung);
            space += change * i64::from(!hung && is_space);
        }
        let unit = |value: i64| i32::try_from(value).map_err(|_| EngineError::ResultTooLarge);
        self.islands
            .try_reserve_cold(1)
            .map_err(|_| EngineError::ResultTooLarge)?;
        self.islands.insert(
            at,
            Island {
                start: start as u32,
                end: end as u32,
                edges,
                text_start: item_start,
                same,
                placed: false,
                advance: unit(advance)?,
                space: unit(space)?,
                glyph_start: glyph_start as u32,
                glyph_end: self.shape.glyph_ids.len() as u32,
                extent: 0.0,
            },
        );
        Ok(at)
    }

    /// The islands line `start..end` draws.
    pub fn edges(
        &mut self,
        context: &mut FlatContext<'_>,
        lanes: Lanes<'_>,
        (start, end): (usize, usize),
        shaped_units: &mut u32,
    ) -> Flat<Edges> {
        if start >= lanes.count() || !(lanes.corrected(start) || lanes.corrected(end)) {
            return Ok(Edges::default());
        }
        let island = |boundary: usize| {
            lanes
                .corrected(boundary)
                .then(|| lanes.island(boundary))
                .flatten()
        };
        let lead_end = island(start).map(|(_, end)| end);
        // A space ends its line as the paragraph shaped it.
        let tail_start = island(end)
            .filter(|_| lanes.flags[end - 1] & CLUSTER_SPACE == 0)
            .map(|(first, _)| first.max(start));
        let whole = lead_end
            .zip(tail_start)
            .is_some_and(|(lead, tail)| lead > tail);
        let mut edges = Edges::default();
        if let Some(lead_end) = lead_end {
            let stop = if whole { end } else { lead_end.min(end) };
            let trail = if whole || stop < lead_end { TRAIL } else { 0 };
            let island = self.shaped(context, lanes, (start, stop), LEAD | trail, shaped_units)?;
            self.place(lanes, island)?;
            edges.lead = Some((island, stop));
        }
        if let Some(first) = tail_start.filter(|first| !whole && *first < end) {
            let count = self.islands.len();
            let island = self.shaped(context, lanes, (first, end), TRAIL, shaped_units)?;
            self.place(lanes, island)?;
            // Shaping it can have moved the island before it.
            if let Some((lead, _)) = &mut edges.lead
                && self.islands.len() != count
                && island <= *lead
            {
                *lead += 1;
            }
            edges.tail = Some((island, first));
        }
        Ok(edges)
    }

    fn place(&mut self, lanes: Lanes<'_>, island: usize) -> Flat<()> {
        if core::mem::replace(&mut self.islands[island].placed, true) {
            return Ok(());
        }
        let total = self.shape.glyph_ids.len();
        let missing = total.saturating_sub(self.pens.len());
        grow(&mut self.pens, missing)?;
        self.pens.resize(total, 0.0);
        self.walk(lanes, island, |_, _, _| Ok(()))
    }

    /// Runs the pen through an island's glyphs. Tells `each` cluster, how many glyphs are its own
    /// and the pen before and after it, from the island's start. HarfRust can start a cluster
    /// inside a grapheme; its glyphs are the grapheme's.
    pub fn walk(
        &mut self,
        lanes: Lanes<'_>,
        island: usize,
        mut each: impl FnMut(usize, u32, (f64, f64)) -> Flat<()>,
    ) -> Flat<()> {
        let island = &mut self.islands[island];
        let moved = lanes.bounds[island.start as usize].wrapping_sub(island.text_start);
        let run = lanes
            .run_of(island.start as usize)
            .ok_or(EngineError::InvalidRequest)?;
        let (scale, style) = (lanes.scale(run), &lanes.runs[run].style);
        let mut glyph = island.glyph_start as usize;
        let mut pen = 0.0;
        for cluster in island.start as usize..island.end as usize {
            let (first, start) = (glyph, pen);
            while glyph < island.glyph_end as usize
                && self.shape.clusters[glyph].wrapping_add(moved) < lanes.bounds[cluster + 1]
            {
                self.pens[glyph] = pen;
                pen += f64::from(self.shape.x_advances[glyph]).abs() * scale;
                glyph += 1;
            }
            if glyph == first {
                // A ligature's later component still advances by its spacing.
                pen += lanes.advances[cluster];
            } else {
                pen += f64::from(style.letter_spacing);
                if lanes.flags[cluster] & CLUSTER_SPACE != 0 {
                    pen += f64::from(style.word_spacing);
                }
            }
            each(cluster, (glyph - first) as u32, (start, pen))?;
        }
        island.extent = pen;
        Ok(())
    }

    /// How far the text of the island whose glyphs start at `glyph` moved since it was shaped.
    /// `near` is where to look first, and then where it was.
    pub fn text_moved(&self, glyph: u32, bounds: &[u32], near: &mut usize) -> u32 {
        let count = self.islands.len();
        let found = (*near..count)
            .chain(0..(*near).min(count))
            .find(|at| self.islands[*at].glyph_start == glyph && self.islands[*at].placed);
        found.map_or(0, |at| {
            *near = at;
            let island = self.islands[at];
            bounds[island.start as usize].wrapping_sub(island.text_start)
        })
    }

    /// The cluster that a glyph of the island whose glyphs start at `first` belongs to, and its
    /// place among the glyphs the island has for it.
    pub fn owner(&self, first: u32, glyph: usize, moved: u32, bounds: &[u32]) -> (usize, u32) {
        let text = |glyph: usize| self.shape.clusters[glyph].wrapping_add(moved);
        let cluster = bounds.partition_point(|bound| *bound <= text(glyph)) - 1;
        let own = bounds[cluster]..bounds[cluster + 1];
        let before = (first as usize..glyph).rev();
        let before = before.take_while(|glyph| own.contains(&text(*glyph)));
        (cluster, before.count() as u32)
    }

    /// The glyphs of a placed island and the pen after them.
    pub fn placed(&self, island: usize) -> (Range<u32>, f64) {
        let island = self.islands[island];
        (island.glyph_start..island.glyph_end, island.extent)
    }
}

impl Pricing<'_, '_, '_> {
    fn price(&mut self, range: (usize, usize), edges: u8) -> Result<Correction, EngineError> {
        let at = self
            .islands
            .shaped(self.context, self.lanes, range, edges, self.shaped_units)?;
        let island = &self.islands.islands[at];
        Ok(Correction {
            advance: island.advance,
            space: island.space,
            trailing: 0,
        })
    }
}

impl BreakCorrections for Pricing<'_, '_, '_> {
    fn left(&mut self, boundary: usize) -> Result<Correction, EngineError> {
        match self
            .lanes
            .corrected(boundary)
            .then(|| self.lanes.island(boundary))
            .flatten()
        {
            Some((start, _)) => self.price((start, boundary), TRAIL),
            None => Ok(Correction::ZERO),
        }
    }

    fn right(&mut self, boundary: usize) -> Result<Correction, EngineError> {
        match self
            .lanes
            .corrected(boundary)
            .then(|| self.lanes.island(boundary))
            .flatten()
        {
            Some((_, end)) => self.price((boundary, end), LEAD),
            None => Ok(Correction::ZERO),
        }
    }

    fn whole_line(&mut self, start: usize, end: usize) -> Result<Option<Correction>, EngineError> {
        let tail = if end < self.lanes.count() {
            self.lanes.island(end)
        } else {
            Some((end, end))
        };
        match (self.lanes.island(start), tail) {
            (Some(head), Some(tail)) if head.1 > tail.0 => {
                self.price((start, end), LEAD | TRAIL).map(Some)
            }
            _ => Ok(None),
        }
    }

    fn refused(&self, boundary: usize) -> bool {
        if self.lanes.flags[boundary - 1] & CLUSTER_SPACE != 0 || !self.lanes.corrected(boundary) {
            return false;
        }
        match self.lanes.island(boundary) {
            None => true,
            Some((start, _)) => self
                .islands
                .find(start, boundary, TRAIL)
                .is_ok_and(|at| !self.islands.islands[at].same),
        }
    }
}
