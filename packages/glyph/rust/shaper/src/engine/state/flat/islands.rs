//! Line edges at breaks the paragraph's shaping reaches across.
//!
//! Such an edge draws the clusters around it shaped alone. The fitter prices those shapings and
//! the lines it chose draw them, so each is kept, keyed by its boundary and which of its ends are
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

/// The boundary of a line's start or end, which of them it is, and for a whole line its other end.
type Key = (u32, u8, u32);

#[derive(Clone, Copy, Debug)]
struct Island {
    key: Key,
    /// The clusters that were shaped.
    from: u32,
    to: u32,
    /// The ones a line draws from here. The glyphs past them are the paragraph's own.
    start: u32,
    end: u32,
    /// The place of cluster `start` in the lanes.
    lane: usize,
    /// Whether the clusters end where their run does or at a boundary that is safe in the
    /// paragraph, and here whatever text follows.
    settled: bool,
    /// What it changes of the width its clusters have in the paragraph.
    change: Correction,
}

/// What a line draws shaped again at one of its ends, if anything.
type Edge = Option<Island>;

#[derive(Default)]
pub(super) struct Islands {
    /// Ascending by key.
    islands: Vec<Island>,
    /// Glyphs in text order, as the paragraph's own.
    pub shape: ShapeArena,
    /// Of each island's clusters what the paragraph's lanes hold of its own.
    pub advances: Vec<f64>,
    pub glyph_starts: Vec<u32>,
    pub glyph_counts: Vec<u32>,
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

    /// The clusters of the run that holds `cluster`.
    fn run_around(&self, cluster: usize) -> Range<usize> {
        let at = |text: u32| self.bounds.partition_point(|bound| *bound < text);
        self.run_of(cluster).map_or(0..0, |run| {
            at(self.runs[run].text_start)..at(self.runs[run].text_end)
        })
    }

    /// How far the clusters beside `boundary` reach in its run, before it or after it, to be shaped
    /// past the safe boundary number `pieces`, but `limit` at most, and whether that is the run's
    /// end. What lies past it shows whether it still is safe: the clusters up to the next, or as
    /// many as shaping reads.
    fn beside(
        &self,
        (boundary, edge): (usize, u8),
        mut pieces: usize,
        limit: usize,
    ) -> (usize, bool) {
        let lead = edge == LEAD;
        let run = self.run_around(boundary - usize::from(!lead));
        let last = if lead { run.end } else { run.start };
        let (mut at, mut past) = (boundary, SHAPING_CONTEXT);
        for _ in 0..limit {
            if past == 0 || at == last {
                break;
            }
            at = if lead { at + 1 } else { at - 1 };
            let is_safe = at < self.count() && self.flags[at] & CLUSTER_SAFE_BEFORE != 0;
            if pieces > 0 {
                pieces -= usize::from(is_safe);
            } else {
                past = if is_safe { 0 } else { past - 1 };
            }
        }
        (at, at == last)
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
        let mut keep = 0;
        for at in 0..self.islands.len() {
            let mut island = self.islands[at];
            if island.to + margin > start && island.from < end + margin {
                continue;
            }
            if island.from >= end {
                if units != 0 {
                    let last = island.lane + (island.end - island.start) as usize - 1;
                    let glyphs = self.glyph_starts[island.lane] as usize
                        ..(self.glyph_starts[last] + self.glyph_counts[last]) as usize;
                    shift(&mut self.shape.clusters[glyphs], units);
                }
                let Island {
                    key,
                    from,
                    to,
                    start,
                    end,
                    ..
                } = &mut island;
                for at in [&mut key.0, from, to, start, end] {
                    *at = at.wrapping_add(delta);
                }
                if key.2 != 0 {
                    key.2 = key.2.wrapping_add(delta);
                }
            }
            self.islands[keep] = island;
            keep += 1;
        }
        self.islands.truncate(keep);
    }

    /// Forgets every island once the lanes hold more than the edges of a text of `count` clusters
    /// need at any width. The caller then places every line again.
    pub fn compact(&mut self, count: usize) -> bool {
        let is_full = self.advances.len() > 2048.max(count * 4);
        if is_full {
            self.clear();
        }
        is_full
    }

    /// Shapes clusters `start..end` as the start of a line, its end or both. What of them a line
    /// draws ends at the first boundary that settles, unless both ends are the line's.
    /// `is_closed` if their other end is the line's or the run's.
    fn shape(
        &mut self,
        context: &mut FlatContext<'_>,
        lanes: Lanes<'_>,
        (start, end): (usize, usize),
        (key, is_closed): (Key, bool),
        shaped_units: &mut u32,
    ) -> Result<Island, EngineError> {
        let edges = key.1;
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
        let first_lane = self.advances.len();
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
        let mut clear = None;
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
            if cluster > start
                && (clear.is_none() || !lead)
                && lanes.flags[cluster] & CLUSTER_SAFE_BEFORE != 0
                && (first..glyph).all(|glyph| {
                    shape.glyph_flags[glyph] & GLYPH_FLAG_UNSAFE_TO_BREAK == 0
                        && !shape.beyond_pairs[glyph]
                })
            {
                clear = Some(cluster);
            }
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
        }
        let drawn = match clear {
            Some(clear) if !trail => start..clear,
            Some(clear) if !lead => clear..end,
            _ => start..end,
        };
        let lane = first_lane + drawn.start - start;
        let (mut advance, mut space, mut trailing) = (0_i64, 0_i64, 0_i64);
        for (cluster, sum) in drawn.clone().zip(&self.advances[lane..]) {
            let change = layout_units_from_scaled(*sum) - lanes.advance_units[cluster];
            let is_space = i64::from(lanes.flags[cluster] & CLUSTER_SPACE != 0);
            advance += change;
            space += change * is_space;
            trailing = (trailing + change) * is_space;
        }
        let unit = |value: i64| i32::try_from(value).map_err(|_| EngineError::ResultTooLarge);
        Ok(Island {
            key,
            from: start as u32,
            to: end as u32,
            start: drawn.start as u32,
            end: drawn.end as u32,
            lane,
            settled: is_closed || clear.is_some(),
            change: Correction {
                advance: unit(advance)?,
                space: unit(space)?,
                trailing: unit(trailing)?,
            },
        })
    }

    fn find(&self, key: Key) -> Result<usize, usize> {
        self.islands.binary_search_by_key(&key, |island| island.key)
    }

    /// The clusters beside `boundary` shaped as a line's start or end, as far as that changes them.
    /// `None` if shaping has to look at `limit` of them, even if more are known from another line:
    /// what was laid out before must not decide what is drawn.
    fn edge(
        &mut self,
        context: &mut FlatContext<'_>,
        lanes: Lanes<'_>,
        (boundary, edge): (usize, u8),
        limit: usize,
        shaped_units: &mut u32,
    ) -> Result<Option<Edge>, EngineError> {
        if !lanes.corrected(boundary) {
            return Ok(Some(None));
        }
        let key = (boundary as u32, edge, 0);
        let mut pieces = 1;
        loop {
            let place = self.find(key);
            let known = place.ok().map(|at| self.islands[at]);
            let looked_at = known.map_or(0, |known| (known.to - known.from) as usize);
            if known.is_some_and(|known| known.settled) {
                return Ok((looked_at < limit).then_some(known));
            }
            let (far, is_closed) = lanes.beside((boundary, edge), pieces, limit);
            let length = boundary.abs_diff(far);
            if length == limit {
                return Ok(None);
            }
            if length > looked_at {
                let clusters = (boundary.min(far), boundary.max(far));
                let island =
                    self.shape(context, lanes, clusters, (key, is_closed), shaped_units)?;
                match place {
                    Ok(at) => self.islands[at] = island,
                    Err(at) => self.islands.insert(at, island),
                }
            }
            pieces *= 2;
        }
    }

    /// Clusters `start..end` shaped as a line of their own.
    fn whole(
        &mut self,
        context: &mut FlatContext<'_>,
        lanes: Lanes<'_>,
        (start, end): (usize, usize),
        shaped_units: &mut u32,
    ) -> Result<Island, EngineError> {
        let key = (start as u32, LEAD | TRAIL, end as u32);
        let at = match self.find(key) {
            Ok(at) => return Ok(self.islands[at]),
            Err(at) => at,
        };
        let island = self.shape(context, lanes, (start, end), (key, true), shaped_units)?;
        self.islands.insert(at, island);
        Ok(island)
    }

    /// What line `start..end` draws shaped again: its start and its end, or all of it when they
    /// meet or one does not settle inside it.
    fn edges(
        &mut self,
        context: &mut FlatContext<'_>,
        lanes: Lanes<'_>,
        (start, end): (usize, usize),
        shaped_units: &mut u32,
    ) -> Result<[Edge; 2], EngineError> {
        let mut edge = |at| self.edge(context, lanes, at, end - start, shaped_units);
        if let Some(lead) = edge((start, LEAD))?
            && let Some(tail) = edge((end, TRAIL))?
        {
            let first = lead.map_or(start as u32, |lead| lead.end);
            let last = tail.map_or(end as u32, |tail| tail.start);
            // Edges that touch settled beside a glyph of the paragraph that the other shaped again.
            let touch = first == last && lead.is_some() && tail.is_some();
            if !(first > last || touch && lanes.run_around(end - 1).start <= start) {
                return Ok([lead, tail]);
            }
        }
        let whole = self.whole(context, lanes, (start, end), shaped_units)?;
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
        let part = |edge: Edge, none: usize| {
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

impl BreakCorrections for Pricing<'_, '_, '_> {
    fn left(&mut self, _: usize) -> Result<Correction, EngineError> {
        Ok(Correction::ZERO)
    }

    /// An estimate, for a line whose end is not known yet.
    fn right(&mut self, boundary: usize) -> Result<Correction, EngineError> {
        let (context, units) = (&mut *self.context, &mut *self.shaped_units);
        let start = (boundary, LEAD);
        let edge = match self
            .islands
            .edge(context, self.lanes, start, ISLAND_CAP, units)?
        {
            Some(edge) => edge,
            None => {
                let line = (boundary, boundary + ISLAND_CAP);
                Some(self.islands.whole(context, self.lanes, line, units)?)
            }
        };
        Ok(edge.map_or(Correction::ZERO, |island| island.change))
    }

    fn whole_line(&mut self, start: usize, end: usize) -> Result<Option<Correction>, EngineError> {
        let line = (start, end);
        let edges = self
            .islands
            .edges(self.context, self.lanes, line, self.shaped_units)?;
        Ok(match edges.map(|edge| edge.map(|edge| edge.change)) {
            [Some(lead), Some(tail)] => Some(Correction {
                advance: lead.advance + tail.advance,
                space: lead.space + tail.space,
                trailing: tail.trailing,
            }),
            [lead, tail] => lead.or(tail),
        })
    }
}
