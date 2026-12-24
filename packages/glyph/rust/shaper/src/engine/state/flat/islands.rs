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
    pub shape: &'a ShapeArena,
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
}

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
    /// How many clusters the first layout stored.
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

    /// The clusters of the run that holds `cluster`.
    fn run_around(&self, cluster: usize) -> Range<usize> {
        let at = |text: u32| self.bounds.partition_point(|bound| *bound < text);
        self.run_of(cluster).map_or(0..0, |run| {
            at(self.runs[run].text_start)..at(self.runs[run].text_end)
        })
    }

    /// How far the clusters beside `boundary` reach in its run, before it or after it, to be shaped
    /// past the safe boundary number `pieces`, and whether that is the run's end. The two clusters
    /// past it show whether it still is safe.
    fn beside(&self, boundary: usize, edge: u8, pieces: usize) -> (usize, bool) {
        let lead = edge == LEAD;
        let run = self.run_around(boundary - usize::from(!lead));
        let last = if lead { run.end } else { run.start };
        let (mut at, mut left) = (boundary, pieces + 2);
        for _ in 0..ISLAND_CAP {
            if left == 0 || at == last {
                break;
            }
            at = if lead { at + 1 } else { at - 1 };
            let is_safe = |at: usize| self.flags[at] & CLUSTER_SAFE_BEFORE != 0;
            left -= usize::from(left <= 2 || at < self.count() && is_safe(at));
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

    /// Whether the lanes hold far more than the first layout after they were empty put there, so
    /// that the same layout never fills them again.
    pub fn is_full(&mut self) -> bool {
        if self.first == 0 {
            self.first = self.advances.len();
        }
        self.advances.len() > 2048.max(self.first * 3)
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

        order_by_text(shape, glyph_start, run.direction);
        let first_lane = self.advances.len();
        (self.advances.try_reserve_cold(end - start))
            .and_then(|()| self.glyph_starts.try_reserve_cold(end - start))
            .and_then(|()| self.glyph_counts.try_reserve_cold(end - start))
            .and_then(|()| self.islands.try_reserve_cold(1))
            .map_err(|_| EngineError::ResultTooLarge)?;
        let shape = &self.shape;
        let clusters = |shape, first, end| RunClusters {
            shape,
            first,
            len: end - first,
            rtl: false,
        };
        let own = clusters(shape, glyph_start, shape.glyph_ids.len());
        let paragraph = clusters(lanes.shape, 0, lanes.shape.glyph_ids.len());
        let text_end = lanes.text.len() as u32;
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
            let is_unkerned = |flags: &u16| flags & GLYPH_FLAG_UNSAFE_TO_BREAK == 0;
            let at = first - glyph_start;
            let place = lanes.glyph_starts[cluster] as usize;
            // The text before a boundary and the text after it can come from two shapes if the
            // clusters beside it have the same text and stand alone in both. An end that is neither
            // the line's nor the run's hides what lies past it, so the last cluster before that
            // end does not count.
            if cluster > start
                && lanes.flags[cluster] & CLUSTER_SAFE_BEFORE != 0
                && first < glyph
                && shape.glyph_flags[first..glyph].iter().all(is_unkerned)
                && own.stands_alone(at)
                && paragraph.stands_alone(place)
                && own.text_beside(at, item_end) == paragraph.text_beside(place, text_end)
                && (is_closed
                    || if lead {
                        own.after(at) < own.len
                    } else {
                        own.before(at) > 0
                    })
            {
                clear = Some(cluster);
                if lead && !trail {
                    glyph = first;
                    break;
                }
            }
            let mut sum = run.style.spacing(lanes.flags[cluster]);
            for x_advance in &shape.x_advances[first..glyph] {
                sum += f64::from(x_advance.unsigned_abs()) * scale;
            }
            self.advances.push(sum);
            self.glyph_starts.push(first as u32);
            self.glyph_counts.push((glyph - first) as u32);
        }
        // What lies past the start of a line is the paragraph's.
        self.shape.truncate(0, glyph);
        let drawn = match clear {
            Some(clear) if !trail => start..clear,
            Some(clear) if !lead => clear..end,
            _ => start..end,
        };
        Ok(Island {
            key,
            from: start as u32,
            to: end as u32,
            start: drawn.start as u32,
            end: drawn.end as u32,
            lane: first_lane + drawn.start - start,
            settled: is_closed || clear.is_some(),
        })
    }

    /// What islands change of the width that their clusters before `end` have in the paragraph.
    fn change(
        &self,
        lanes: Lanes<'_>,
        islands: [Option<Island>; 2],
        end: usize,
    ) -> Result<Correction, EngineError> {
        let (mut advance, mut space) = (0_i64, 0_i64);
        for island in islands.into_iter().flatten() {
            let clusters = island.start as usize..end.min(island.end as usize);
            for (cluster, sum) in clusters.zip(&self.advances[island.lane..]) {
                let change = layout_units_from_scaled(*sum) - lanes.advance_units[cluster];
                advance += change;
                space += change * i64::from(lanes.flags[cluster] & CLUSTER_SPACE != 0);
            }
        }
        let unit = |value: i64| i32::try_from(value).map_err(|_| EngineError::ResultTooLarge);
        Ok(Correction {
            advance: unit(advance)?,
            space: unit(space)?,
        })
    }

    fn find(&self, key: Key) -> Result<usize, usize> {
        self.islands.binary_search_by_key(&key, |island| island.key)
    }

    /// The clusters beside `boundary` shaped as a line's start or end, as far as that changes them, or
    /// the first `ISLAND_CAP`. No line has a say in it, so what was laid out before has none either.
    fn edge(
        &mut self,
        context: &mut FlatContext<'_>,
        lanes: Lanes<'_>,
        (boundary, edge): (usize, u8),
        shaped_units: &mut u32,
    ) -> Result<Option<Island>, EngineError> {
        if !lanes.corrected(boundary) {
            return Ok(None);
        }
        let key = (boundary as u32, edge, 0);
        let at = match self.find(key) {
            Ok(at) => return Ok(Some(self.islands[at])),
            Err(at) => at,
        };
        let (lane, glyphs) = (self.advances.len(), self.shape.glyph_ids.len());
        let mut pieces = 1;
        loop {
            let (far, is_closed) = lanes.beside(boundary, edge, pieces);
            let clusters = (boundary.min(far), boundary.max(far));
            let island = self.shape(context, lanes, clusters, (key, is_closed), shaped_units)?;
            if island.settled || boundary.abs_diff(far) == ISLAND_CAP {
                self.islands.insert(at, island);
                return Ok(Some(island));
            }
            self.advances.truncate(lane);
            self.glyph_starts.truncate(lane);
            self.glyph_counts.truncate(lane);
            self.shape.truncate(0, glyphs);
            pieces *= 2;
        }
    }

    /// What line `start..end` draws shaped again: its start and its end, or all of it when they
    /// meet or one did not settle.
    fn edges(
        &mut self,
        context: &mut FlatContext<'_>,
        lanes: Lanes<'_>,
        (start, end): (usize, usize),
        shaped_units: &mut u32,
    ) -> Result<[Option<Island>; 2], EngineError> {
        let lead = self.edge(context, lanes, (start, LEAD), shaped_units)?;
        let tail = self.edge(context, lanes, (end, TRAIL), shaped_units)?;
        let is_open = |edge: Option<Island>| edge.is_some_and(|edge| !edge.settled);
        let first = lead.map_or(start as u32, |lead| lead.end);
        let last = tail.map_or(end as u32, |tail| tail.start);
        // Edges that touch settled beside a glyph of the paragraph that the other shaped again.
        let touch = first == last && lead.is_some() && tail.is_some();
        let touch = touch && lanes.run_around(end - 1).start <= start;
        if !(is_open(lead) || is_open(tail) || first > last || touch) {
            return Ok([lead, tail]);
        }
        let key = (start as u32, LEAD | TRAIL, end as u32);
        let at = match self.find(key) {
            Ok(at) => return Ok([Some(self.islands[at]), None]),
            Err(at) => at,
        };
        let whole = self.shape(context, lanes, (start, end), (key, true), shaped_units)?;
        self.islands.insert(at, whole);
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

impl BreakCorrections for Pricing<'_, '_, '_> {
    fn left(&mut self, _: usize) -> Result<Correction, EngineError> {
        Ok(Correction::ZERO)
    }

    fn right(&mut self, boundary: usize) -> Result<Correction, EngineError> {
        let start = (boundary, LEAD);
        let edge = self
            .islands
            .edge(self.context, self.lanes, start, self.shaped_units)?;
        self.islands.change(self.lanes, [edge, None], usize::MAX)
    }

    fn whole_line(&mut self, start: usize, end: usize) -> Result<Option<Correction>, EngineError> {
        let line = (start, end);
        let edges = self
            .islands
            .edges(self.context, self.lanes, line, self.shaped_units)?;
        // What hangs at the line's end takes no room.
        let (hung, _) = hanging_run(|cluster| (self.lanes.flags[cluster], 0), start, end);
        self.islands.change(self.lanes, edges, hung).map(Some)
    }
}
