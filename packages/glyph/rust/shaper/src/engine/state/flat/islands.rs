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
    pub runs: &'a [ShapingRun],
    pub bounds: &'a [u32],
    pub flags: &'a [u8],
    pub advances: &'a [f64],
    pub advance_units: &'a [i64],
    pub glyph_starts: &'a [u32],
    pub glyph_counts: &'a [u32],
    pub glyph_ids: &'a [u16],
    pub style: &'a ResolvedStyle,
    pub scale: f64,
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
    piece_start: u32,
    piece_end: u32,
}

impl Island {
    fn key(&self) -> (u32, u32, u8) {
        (self.start, self.end, self.edges)
    }
}

/// The glyphs of one island cluster and where their block puts them.
#[derive(Clone, Copy, Debug, Default)]
struct Piece {
    glyph_start: u32,
    glyph_end: u32,
    /// The cluster from the island's first.
    cluster: u32,
    block: u32,
    offset: f64,
    anchor_block: f64,
    prefix: f64,
    anchor_inline: f64,
}

#[derive(Default)]
pub(super) struct Islands {
    /// Ascending by key.
    islands: Vec<Island>,
    pub shape: ShapeArena,
    pub drawn: Vec<bool>,
    pub rows: RowLanes,
    ink: Vec<[i16; 4]>,
    pieces: Vec<Piece>,
    dropped: usize,
    index: BlockIndex,
    kernel: KernelScratch,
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
        self.pieces.clear();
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
        let run = lanes.runs[lanes.run_of(start).ok_or(EngineError::InvalidRequest)?];
        let (item_start, item_end) = (lanes.bounds[start], lanes.bounds[end]);
        let before = lanes.bounds[start.saturating_sub(SHAPING_CONTEXT)].max(run.text_start);
        let after = lanes.bounds[(end + SHAPING_CONTEXT).min(count)].min(run.text_end);
        let (lead, trail) = (edges & LEAD != 0, edges & TRAIL != 0);
        *shaped_units += item_end - item_start;
        let shape = &mut self.shape;
        let glyph_start = shape.glyph_ids.len();
        context
            .shaper
            .with_shaped_range(
                context.font,
                lanes.text,
                ShapeRunRef {
                    text_start: run.text_start,
                    text_end: run.text_end,
                    script: run.script,
                    language: None,
                    features: &[],
                    direction: 0,
                    cluster_level: 0,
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
                |shaped| shape.append(0, context.font, 0, item_start, item_end, shaped),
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
                lanes.style.word_spacing
            } else {
                0.0
            };
            let mut sum = f64::from(lanes.style.letter_spacing + spacing);
            for x_advance in &shape.x_advances[first..glyph_end] {
                sum += f64::from(x_advance.unsigned_abs()) * lanes.scale;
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
                piece_start: 0,
                piece_end: 0,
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
            self.place(context, lanes, island)?;
            edges.lead = Some((island, stop));
        }
        if let Some(first) = tail_start.filter(|first| !whole && *first < end) {
            let count = self.islands.len();
            let island = self.shaped(context, lanes, (first, end), TRAIL, shaped_units)?;
            self.place(context, lanes, island)?;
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

    /// Lays an island's glyphs out as a run of its own.
    fn place(&mut self, context: &FlatContext<'_>, lanes: Lanes<'_>, island: usize) -> Flat<()> {
        let island = &mut self.islands[island];
        if core::mem::replace(&mut island.placed, true) {
            return Ok(());
        }
        let total = self.shape.glyph_ids.len();
        let table = context
            .shaper
            .font_ink_table(context.font)
            .ok_or(EngineError::FontMetricsMissing(FrameFault::default()))?;
        let resources = resources_of(lanes.style, context)?;
        self.ink.resize(total, [0; 4]);
        self.drawn.resize(total, false);
        self.rows
            .grow(total)
            .map_err(|_| EngineError::ResultTooLarge)?;
        for lane in self.rows.lanes_mut() {
            lane.truncate(total);
        }
        let glyphs = island.glyph_start as usize..island.glyph_end as usize;
        let (mut whole, mut drawable) = (true, 0);
        let mut starts: Vec<u32> = Vec::new();
        let mut counts: Vec<u32> = Vec::new();
        let mut clusters: Vec<u32> = Vec::new();
        let mut letter: Vec<f64> = Vec::new();
        let mut word: Vec<f64> = Vec::new();
        for glyph in glyphs {
            let id = self.shape.glyph_ids[glyph];
            if id == 0 {
                return Err(FlatError::Unsupported(Unsupported::Fallback));
            }
            let (ink, outlined) = table.units(id);
            self.ink[glyph] = ink;
            self.drawn[glyph] = outlined && resources[usize::from(id)] != MISSING_RESOURCE_INDEX;
            let text = self.shape.clusters[glyph];
            if glyph > island.glyph_start as usize && self.shape.clusters[glyph - 1] == text {
                if let Some(count) = counts.last_mut() {
                    *count += 1;
                }
                continue;
            }
            let at = text - island.text_start + lanes.bounds[island.start as usize];
            let cluster = match lanes.bounds.binary_search(&at) {
                Ok(cluster) => cluster,
                Err(after) => {
                    // The retained engine draws an island up to the first glyph whose shaped
                    // cluster starts inside a grapheme, and no further. Kept so the two compare.
                    whole = false;
                    after - 1
                }
            };
            drawable += usize::from(whole);
            starts.push(glyph as u32);
            counts.push(1);
            clusters.push(cluster as u32 - island.start);
            letter.push(f64::from(lanes.style.letter_spacing));
            word.push(if lanes.flags[cluster] & CLUSTER_SPACE != 0 {
                f64::from(lanes.style.word_spacing)
            } else {
                0.0
            });
        }
        let detached = alloc::vec![0; starts.len()];
        self.index.clear();
        layout_run(
            &mut self.index,
            &mut self.rows,
            &mut self.kernel,
            &RunInput {
                units: GlyphUnits {
                    inline_advance: &self.shape.x_advances,
                    inline_offset: &self.shape.x_offsets,
                    block_offset: &self.shape.y_offsets,
                    ink: &self.ink,
                },
                spans: &[ScaleSpan {
                    glyph_end: total as u32,
                    scale: lanes.scale,
                    baseline_shift: f64::from(lanes.style.baseline_shift),
                }],
                clusters: ClusterLanes {
                    glyph_starts: &starts,
                    glyph_counts: &counts,
                    flags: &detached,
                    detached_mask: 1,
                    end: ClusterEnd::Continue {
                        letter: &letter,
                        word: &word,
                    },
                },
                cluster_start: 0,
                cluster_end: starts.len(),
                reverse: false,
                cut: LAYOUT_CUT,
            },
        )
        .map_err(|_| EngineError::InvalidRequest)?;
        island.piece_start = self.pieces.len() as u32;
        for (at, block) in self.index.cluster_blocks.iter().take(drawable).enumerate() {
            let anchor = &self.index.blocks[*block as usize];
            self.pieces.push(Piece {
                glyph_start: starts[at],
                glyph_end: starts[at] + counts[at],
                cluster: clusters[at],
                block: *block,
                offset: letter[at],
                prefix: self.index.cluster_prefixes[at],
                anchor_inline: anchor.anchor_inline,
                anchor_block: anchor.anchor_block,
            });
        }
        island.piece_end = self.pieces.len() as u32;
        Ok(())
    }

    /// Emits the segments of a placed island from `cursor` and returns the pen after it.
    pub fn draw(
        &self,
        lanes: Lanes<'_>,
        island: usize,
        mut cursor: f64,
        baseline: f64,
        writer: &mut SegmentWriter<'_>,
    ) -> Flat<f64> {
        let island = self.islands[island];
        let pieces = &self.pieces[island.piece_start as usize..island.piece_end as usize];
        let mut next = pieces.iter().peekable();
        let mut open: Option<(u32, Segment, [f32; 2])> = None;
        for cluster in island.start..island.end {
            let mut any = false;
            while let Some(piece) = next.next_if(|piece| piece.cluster == cluster - island.start) {
                any = true;
                let placement = [
                    (cursor - piece.prefix + piece.anchor_inline) as f32,
                    (baseline + piece.anchor_block) as f32,
                ];
                let count = piece.glyph_end - piece.glyph_start;
                match &mut open {
                    Some((block, segment, at))
                        if *block == piece.block
                            && at.map(f32::to_bits) == placement.map(f32::to_bits) =>
                    {
                        segment.glyph_count += count;
                    }
                    _ => {
                        if let Some((_, segment, at)) = open.take() {
                            writer.push(segment, at)?;
                        }
                        open = Some((
                            piece.block,
                            Segment {
                                glyph_start: piece.glyph_start | ISLAND_GLYPH,
                                glyph_count: count,
                            },
                            placement,
                        ));
                    }
                }
                for x_advance in
                    &self.shape.x_advances[piece.glyph_start as usize..piece.glyph_end as usize]
                {
                    cursor += f64::from(*x_advance).abs() * lanes.scale;
                }
                cursor += piece.offset;
                if lanes.flags[cluster as usize] & CLUSTER_SPACE != 0 {
                    cursor += f64::from(lanes.style.word_spacing);
                }
            }
            if !any {
                // A ligature's later component still advances by its spacing.
                cursor += lanes.advances[cluster as usize];
            }
        }
        if let Some((_, segment, at)) = open {
            writer.push(segment, at)?;
        }
        Ok(cursor)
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
