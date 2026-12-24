use crate::cold_growth::ColdGrowth as _;
use alloc::vec::Vec;
use core::{
    cell::{Cell, RefCell},
    num::NonZeroU32,
};

use crate::{FontGlyphExtents, FontInkTable, FontMetrics, unicode::UnicodeAnalysis};

mod breaks;
mod build;
mod diff;
mod equality;
mod layout_runs;
mod placement;
mod rebuild;
mod splice;
mod stable_ids;
mod styles;
pub(crate) use equality::runs_canonically_equal;
use equality::*;
pub(crate) use layout_runs::intrinsic_widths_from_facts;
use layout_runs::*;
pub(crate) use stable_ids::{
    assign_stable_glyph_ids_from_view, canonical_revision_for_run, prepare_run_revision_index,
};

pub(crate) use diff::ClusterChanges;
pub(crate) use splice::{RunWindow, SourceRunSplice};

use super::{
    EngineError, FrameFault,
    frame::{WRAP_CHARACTER, WRAP_NONE, WRAP_WORD},
    identity_index::{IdentityIndex, identity_index_error},
    line_composition::Correction,
    reserve_vec as reserve,
    run_local::{Inherited, NumericBlockSpan, RunLocalArena},
    shaping_state::{ShapeArena, ShapingRun},
    style_state::{ResolvedStyle, StyleArena, StyleSegment},
};

pub(crate) const CLUSTER_SAFE_BEFORE: u8 = 1 << 0;
pub(crate) const CLUSTER_HARD_BREAK: u8 = 1 << 2;
pub(crate) const CLUSTER_ALLOWED_BREAK: u8 = 1 << 3;
/// A space between words: word spacing, justification and shrinking change its width.
pub(crate) const CLUSTER_SPACE: u8 = 1 << 4;
/// The cluster hangs behind the end of its line: it takes no room there, and no line starts with it.
pub(crate) const CLUSTER_HANGS: u8 = 1 << 1;
/// Chunk-summary marker for a negative advance, packed above the cluster flag domain.
pub(crate) const CHUNK_NEGATIVE_ADVANCE: u8 = 1 << 5;
/// The text offers a break behind the cluster, whether or not the wrap mode takes it. Summaries leave it out, so
/// theirs can hold [`CHUNK_NEGATIVE_ADVANCE`] in its place.
pub(crate) const CLUSTER_BREAK_OFFERED: u8 = 1 << 5;
/// A UAX #14 optional break opportunity that ends this cluster but is not shaping-safe:
/// the glyphs on either side kern or ligate across it (#216). A line that breaks here needs
/// the boundary reshaped, so the fitter charges a break correction to lines ending or
/// starting at this cluster boundary instead of dropping the opportunity. The chunk
/// summaries exclude this bit; corrections are paid only where a break is evaluated.
pub(crate) const CLUSTER_BREAK_CORRECTION: u8 = 1 << 6;
/// The cluster takes no letter spacing: every character of it is invisible.
pub(crate) const CLUSTER_NO_LETTER_SPACING: u8 = 1 << 7;
/// No two cluster flags share a bit.
const _: () = assert!(
    CLUSTER_SAFE_BEFORE
        ^ CLUSTER_HANGS
        ^ CLUSTER_HARD_BREAK
        ^ CLUSTER_ALLOWED_BREAK
        ^ CLUSTER_SPACE
        ^ CLUSTER_BREAK_OFFERED
        ^ CLUSTER_BREAK_CORRECTION
        ^ CLUSTER_NO_LETTER_SPACING
        == u8::MAX
);
/// What the text of a cluster alone decides. Its first character says whether it is a space, with or without marks.
pub(crate) fn text_flags(cluster: &[u16]) -> u8 {
    match cluster[0] {
        unit if is_hard_break_unit(unit) => CLUSTER_HARD_BREAK,
        0x09 | 0x20 => CLUSTER_SPACE | CLUSTER_HANGS,
        0xa0 => CLUSTER_SPACE,
        0x3000 => CLUSTER_HANGS,
        _ if is_invisible(cluster) => CLUSTER_NO_LETTER_SPACING,
        _ => 0,
    }
}

/// Whether a line may start at a cluster with these flags where no break is allowed.
pub(crate) fn starts_line(flags: u8) -> bool {
    flags & (CLUSTER_SAFE_BEFORE | CLUSTER_HANGS) == CLUSTER_SAFE_BEFORE
}

/// The cluster flag bits a chunk summary folds; summary-only markers and the correction
/// marker live outside it.
const CHUNK_SUMMARY_FLAGS: u8 = !(CLUSTER_BREAK_OFFERED | CLUSTER_BREAK_CORRECTION);
const _: () = assert!(CHUNK_SUMMARY_FLAGS & CHUNK_NEGATIVE_ADVANCE == 0);

use super::{
    editing::{is_hard_break_unit, is_invisible},
    shaping_state::GLYPH_FLAG_UNSAFE_TO_BREAK as GLYPH_UNSAFE_TO_BREAK,
};

/// Intrinsic inline extents derived from one cluster-arena scan, mirroring the
/// line breaker's own wrap-codec decisions rather than approximating them.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct IntrinsicWidths {
    pub min_content_width: f64,
    pub max_content_width: f64,
}

/// A no-op left from the retired stage bench's clocks. Removing it and its five calls changes the
/// shipped shaper module's bytes (its inlining shifts), so it stays until a change accepts that.
struct StageClock;
impl StageClock {
    #[inline(always)]
    const fn start() -> Self {
        Self
    }
}

pub(crate) const NO_SOURCE_RUN: u32 = u32::MAX;
pub(super) const SHAPING_CONTEXT: usize = 5;
/// The most clusters an island may span and still be reshaped: real ones (a ligature, a contextual arrow) cover a
/// few, so a longer chain is a font that flags every boundary unsafe, and its breaks stay uncorrected, as on main.
pub(super) const ISLAND_CAP: usize = 32;
/// Cluster count per chunk summary (D-245).
pub(crate) const LAYOUT_CHUNK: usize = 64;

/// One cumulative word-wrap opportunity in the sparse-prose sidecar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct WordBreakRecord {
    pub cluster_end: u32,
    pub advance_units: i32,
    pub space_units: i32,
}

/// How many clusters end where a line may break, or `None` when at least half of them do.
pub(crate) fn sparse_break_count(flags: impl ExactSizeIterator<Item = u8>) -> Option<usize> {
    let clusters = flags.len();
    let breaks = flags
        .filter(|flags| flags & (CLUSTER_ALLOWED_BREAK | CLUSTER_HARD_BREAK) != 0)
        .count();
    (breaks * 2 < clusters).then_some(breaks)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum WordSidecarMode {
    #[default]
    Unbuilt,
    Short,
    Sparse,
    Dense,
    Overflow,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct PlacementCluster {
    pub segment_anchor: u32,
    pub numeric_block_ordinal: u32,
    pub block_local_prefix: f64,
    pub block_anchor_inline: f64,
    pub block_anchor_block: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct RunCanonicalRevision(NonZeroU32);

impl RunCanonicalRevision {
    pub(crate) const fn get(self) -> u32 {
        self.0.get()
    }

    pub(crate) fn allocate(next: &mut u32) -> Result<Self, EngineError> {
        let value = (*next).max(1);
        let revision = NonZeroU32::new(value).ok_or(EngineError::RevisionExhausted)?;
        *next = value.checked_add(1).ok_or(EngineError::RevisionExhausted)?;
        Ok(Self(revision))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum BoundaryRunRole {
    BoundarySource,
    Ellipsis,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum LayoutRunSourceKind {
    Paragraph,
    Boundary {
        flow_thread_id: u32,
        role: BoundaryRunRole,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct LayoutRun {
    pub source_kind: LayoutRunSourceKind,
    pub cluster_start: u32,
    pub cluster_end: u32,
    pub glyph_start: u32,
    pub glyph_count: u32,
    /// First shaping run in this geometry run. Adjacent script runs may merge when direction,
    /// bidi level, selected font, and layout geometry agree.
    pub source_run: u32,
    pub font_handle: u32,
    pub numeric_blocks: NumericBlockSpan,
    /// Exact retained local-content token. `None` exists only while a pending cluster arena is
    /// being built; every committed run has a revision assigned by the shared finalizer.
    pub canonical_revision: Option<RunCanonicalRevision>,
}

/// Exact normalized facts consumed by stable-ID and run-revision comparison. The view is sealed
/// to this engine: General borrows its SoA lanes, Inline borrows its compact cluster/raw rows.
/// Neither transition rebuilds the other owner's glyph arena merely to compare identities.
#[derive(Clone, Copy)]
pub(crate) struct CanonicalCluster {
    pub text_start: u32,
    pub text_end: u32,
    pub stable_text_id: u32,
    pub glyph_start: u32,
    pub glyph_count: u32,
    pub advance: f64,
    pub advance_units: i64,
    pub units_per_em: f64,
    pub flags: u8,
    pub style_index: u32,
    pub source_run: u32,
    pub font_handle: u32,
    pub shaped: u8,
    pub unsafe_before: u8,
}

#[derive(Clone, Copy)]
pub(crate) struct CanonicalGlyph {
    pub stable_id: u32,
    pub glyph_id: u16,
    pub x_advance: i32,
    pub x_offset: i32,
    pub y_offset: i32,
    pub flags: u16,
}

#[cfg_attr(not(test), allow(dead_code))]
pub(crate) trait CanonicalClusterView {
    fn cluster_count(&self) -> usize;
    fn cluster(&self, index: usize) -> Option<CanonicalCluster>;
    fn glyph(&self, index: usize) -> Option<CanonicalGlyph>;
    fn layout_run_count(&self) -> usize;
    fn layout_run(&self, index: usize) -> Option<LayoutRun>;

    // Identity assignment and run lookup only need these lanes. A General arena can
    // carry them before its full canonical cluster and glyph info is populated.
    fn identity_cluster_count(&self) -> usize {
        self.cluster_count()
    }

    fn stable_text_id(&self, index: usize) -> Option<u32> {
        self.cluster(index).map(|cluster| cluster.stable_text_id)
    }

    fn glyph_span(&self, index: usize) -> Option<(u32, u32)> {
        self.cluster(index)
            .map(|cluster| (cluster.glyph_start, cluster.glyph_count))
    }

    fn stable_glyph_id(&self, index: usize) -> Option<u32> {
        self.glyph(index).map(|glyph| glyph.stable_id)
    }

    /// The cluster arena behind this view, whose lanes can be compared directly.
    fn cluster_arena(&self) -> Option<&ClusterArena> {
        None
    }
}

/// The run and its source facts must come from the same prepared owner.
pub(crate) struct RunCanonicalSubject<'a> {
    pub view: &'a dyn CanonicalClusterView,
    pub run: LayoutRun,
    pub input: RunCanonicalInput<'a>,
}

/// Candidate-only source-coordinate proof, reused across preparations without dropping capacity.
#[derive(Default)]
pub(crate) struct LayoutDirtyRanges {
    pub ranges: Vec<core::ops::Range<u32>>,
    pub valid: bool,
}

impl LayoutDirtyRanges {
    pub fn clear(&mut self) {
        self.ranges.clear();
        self.valid = false;
    }

    fn record(&mut self, range: core::ops::Range<u32>) -> Result<(), EngineError> {
        if let Some(last) = self.ranges.last_mut()
            && last.end == range.start
        {
            last.end = range.end;
        } else {
            self.ranges
                .try_reserve_cold(1)
                .map_err(|_| EngineError::ResultTooLarge)?;
            self.ranges.push(range);
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
pub(crate) struct RunCanonicalInput<'a> {
    pub text: &'a [u16],
    pub text_unit_ids: &'a [u32],
    pub style_arena: &'a StyleArena,
    pub styles: &'a [StyleSegment],
    pub shaping_runs: &'a [ShapingRun],
}

#[derive(Default)]
pub(super) struct LayoutRunArena {
    runs: Vec<LayoutRun>,
}

impl LayoutRunArena {
    fn reserve(&mut self, capacity: usize) -> Result<(), EngineError> {
        reserve(&mut self.runs, capacity)
    }

    fn clear(&mut self) {
        self.runs.clear();
    }

    fn push(&mut self, run: LayoutRun) -> Result<(), EngineError> {
        self.runs
            .try_reserve_cold(1)
            .map_err(|_| EngineError::ResultTooLarge)?;
        self.runs.push(run);
        Ok(())
    }
}

#[cfg(not(all(target_arch = "wasm32", feature = "simd128")))]
fn sum_advance_units(advances: &[i64]) -> i64 {
    // LAYOUT_CHUNK bounds this sum to 64 layout-unit values, each bounded to ±2^53.
    advances.iter().sum()
}

/// One run of `shape` per boundary side that was shaped: `slots[boundary - 1]` holds the `[L, R]` run index + 1, or 0.
#[derive(Default)]
pub(super) struct IslandShapes {
    pub(super) shape: ShapeArena,
    /// The island of a range that is no boundary's own, shaped for one use.
    pub(super) once: ShapeArena,
    pub(super) slots: Vec<[u32; 2]>,
}

#[derive(Default)]
pub(crate) struct ClusterArena {
    pub starts: Vec<u32>,
    pub ends: Vec<u32>,
    pub advances: Vec<f64>,
    /// F16.16 quantization of `advances` under the layout-unit rounding contract,
    /// refreshed at the end of every build. Slice 2a keeps the f64 stream
    /// authoritative; the integer fit consumes this stream and must match.
    pub advance_units: Vec<i64>,
    /// Chunk-64 summaries over `advance_units`/`flags`, refreshed with them: total
    /// advance, OR-folded flags, and a tagged space-sum or negative-prefix auxiliary per chunk.
    pub chunk_advance_sums: Vec<i64>,
    pub chunk_auxiliary_sums: Vec<i64>,
    pub chunk_flags_or: Vec<u8>,
    pub word_breaks: Vec<WordBreakRecord>,
    pub(crate) word_sidecar_mode: WordSidecarMode,
    // Stable word/run root per cluster. Positioning reads this directly instead of
    // rediscovering roots while every changed line is traversed.
    pub(super) placement_segment_anchors: Vec<u32>,
    /// Per-cluster `units_per_em` of the owning shaped font (0 while unshaped),
    /// resolved once at cluster build. Positioning derives its scale from the
    /// CURRENT style's font size and this column, so font-size-only style changes
    /// stay correct while the per-cluster registry lookup disappears.
    pub units_per_em: Vec<f64>,
    pub flags: Vec<u8>,
    pub style_indexes: Vec<u32>,
    pub source_runs: Vec<u32>,
    pub binding_handles: Vec<u32>,
    pub font_handles: Vec<u32>,
    pub stable_ids: Vec<u32>,
    pub glyph_starts: Vec<u32>,
    pub glyph_counts: Vec<u32>,
    /// Adjacency-order glyph stream: the shape-arena payload scattered into
    /// cluster order at build, so positioning walks these columns sequentially
    /// instead of gathering the shape arrays through a permutation. Refreshed
    /// only when a build re-shapes; geometry changes reuse the stream as-is.
    pub glyph_ids: Vec<u16>,
    pub glyph_clusters: Vec<u32>,
    pub glyph_x_advances: Vec<i32>,
    pub glyph_x_offsets: Vec<i32>,
    pub glyph_y_offsets: Vec<i32>,
    pub glyph_shape_flags: Vec<u16>,
    pub glyph_stable_ids: Vec<u32>,
    pub index_at: Vec<u32>,
    pub(super) shaped: Vec<u8>,
    pub(super) unsafe_before: Vec<u8>,
    /// `[L, R, S]` for the boundary after each cluster, filled lazily by the fitter: the corrections (#216), and `S`
    /// set when L's shaping drew other glyphs than the paragraph, so the font shapes the break as one unit.
    pub(super) break_corrections: Vec<[Cell<Option<Correction>>; 3]>,
    /// The glyphs the islands behind `break_corrections` shape alone, kept for the line edges that draw them. Like
    /// the corrections it is a cache, but only a build or a derived copy empties it, so a relayout shapes nothing.
    pub(super) islands: RefCell<IslandShapes>,
    /// No run is right-to-left or overridden: only then do line edges shape alone, so only then are breaks corrected.
    pub(super) ltr: bool,
    pub(super) layout_runs: LayoutRunArena,
    pub(super) run_local: RunLocalArena,
    /// Build scratch: what each shaped run scales its clusters by.
    pub(super) run_scales: Vec<build::RunScale>,
    /// How these clusters pair with the previous arena's by stable text id, kept from glyph
    /// identity assignment for the lane comparison that follows it while `aligned`.
    pub(super) alignment: Vec<diff::Segment>,
    pub(super) aligned: bool,
    /// Which clusters differ from the arena this one replaces; see `ClusterChanges`.
    pub(super) changes: ClusterChanges,
    /// The clusters the last build spliced, until run-local geometry reads it.
    pub(super) run_local_splice: Option<super::run_local_paragraph::RunLocalSplice>,
    /// What the last build spliced, until the revision pass reads it.
    pub(super) spliced: Option<diff::Spliced>,
}

impl CanonicalClusterView for ClusterArena {
    fn cluster_count(&self) -> usize {
        self.starts.len()
    }

    fn identity_cluster_count(&self) -> usize {
        self.stable_ids.len()
    }

    fn stable_text_id(&self, index: usize) -> Option<u32> {
        self.stable_ids.get(index).copied()
    }

    fn glyph_span(&self, index: usize) -> Option<(u32, u32)> {
        Some((
            *self.glyph_starts.get(index)?,
            *self.glyph_counts.get(index)?,
        ))
    }

    fn stable_glyph_id(&self, index: usize) -> Option<u32> {
        self.glyph_stable_ids.get(index).copied()
    }

    fn cluster(&self, index: usize) -> Option<CanonicalCluster> {
        Some(CanonicalCluster {
            text_start: *self.starts.get(index)?,
            text_end: *self.ends.get(index)?,
            stable_text_id: *self.stable_ids.get(index)?,
            glyph_start: *self.glyph_starts.get(index)?,
            glyph_count: *self.glyph_counts.get(index)?,
            advance: *self.advances.get(index)?,
            advance_units: *self.advance_units.get(index)?,
            units_per_em: *self.units_per_em.get(index)?,
            flags: *self.flags.get(index)?,
            style_index: *self.style_indexes.get(index)?,
            source_run: *self.source_runs.get(index)?,
            font_handle: *self.font_handles.get(index)?,
            shaped: *self.shaped.get(index)?,
            unsafe_before: *self.unsafe_before.get(index)?,
        })
    }

    fn glyph(&self, index: usize) -> Option<CanonicalGlyph> {
        Some(CanonicalGlyph {
            stable_id: *self.glyph_stable_ids.get(index)?,
            glyph_id: *self.glyph_ids.get(index)?,
            x_advance: *self.glyph_x_advances.get(index)?,
            x_offset: *self.glyph_x_offsets.get(index)?,
            y_offset: *self.glyph_y_offsets.get(index)?,
            flags: *self.glyph_shape_flags.get(index)?,
        })
    }

    fn layout_run_count(&self) -> usize {
        self.layout_runs.runs.len()
    }

    fn layout_run(&self, index: usize) -> Option<LayoutRun> {
        self.layout_runs.runs.get(index).copied()
    }

    fn cluster_arena(&self) -> Option<&ClusterArena> {
        Some(self)
    }
}

pub(crate) struct ClusterBuildInput<'a> {
    pub text: &'a [u16],
    pub text_unit_ids: &'a [u32],
    pub unicode: &'a UnicodeAnalysis,
    pub styles: &'a [StyleSegment],
    pub runs: &'a [ShapingRun],
    pub shape: &'a ShapeArena,
}

/// Whether the order of the text is the order on every line. A right-to-left paragraph without
/// such letters has only even levels too, but its spaces and tabs run against the words. Only the
/// direction of its style can make it one.
fn all_ltr(runs: &[ShapingRun]) -> bool {
    runs.iter().all(|run| {
        run.bidi_level & 1 == 0
            && run.style.direction != crate::bidi::DIRECTION_RTL
            && !run.style.bidi_override
    })
}

impl ClusterArena {
    pub(crate) fn reserve(&mut self, capacity: usize) -> Result<(), EngineError> {
        reserve(&mut self.starts, capacity)?;
        reserve(&mut self.ends, capacity)?;
        reserve(&mut self.advances, capacity)?;
        reserve(&mut self.advance_units, capacity)?;
        reserve(&mut self.placement_segment_anchors, capacity)?;
        reserve(&mut self.units_per_em, capacity)?;
        reserve(&mut self.flags, capacity)?;
        reserve(&mut self.style_indexes, capacity)?;
        reserve(&mut self.source_runs, capacity)?;
        reserve(&mut self.binding_handles, capacity)?;
        reserve(&mut self.font_handles, capacity)?;
        reserve(&mut self.stable_ids, capacity)?;
        reserve(&mut self.glyph_starts, capacity)?;
        reserve(&mut self.glyph_counts, capacity)?;
        reserve(&mut self.glyph_ids, capacity.saturating_mul(2))?;
        reserve(&mut self.glyph_clusters, capacity.saturating_mul(2))?;
        reserve(&mut self.glyph_x_advances, capacity.saturating_mul(2))?;
        reserve(&mut self.glyph_x_offsets, capacity.saturating_mul(2))?;
        reserve(&mut self.glyph_y_offsets, capacity.saturating_mul(2))?;
        reserve(&mut self.glyph_shape_flags, capacity.saturating_mul(2))?;
        reserve(&mut self.glyph_stable_ids, capacity.saturating_mul(2))?;
        reserve(&mut self.index_at, capacity.saturating_add(1))?;
        reserve(&mut self.shaped, capacity)?;
        reserve(&mut self.unsafe_before, capacity)?;
        reserve(&mut self.break_corrections, capacity)?;
        Ok(())
    }

    fn same_owner(&self, a: usize, b: usize) -> bool {
        [&self.source_runs, &self.binding_handles, &self.font_handles]
            .iter()
            .all(|lane| lane[a] == lane[b])
    }

    /// The clusters `[start, end)` around `boundary` between shaping-safe boundaries and font owners.
    pub(super) fn island(&self, boundary: usize) -> (usize, usize) {
        let (mut start, mut end) = (boundary, boundary + 1);
        // Each walk stops one cluster past the cap, which is all it takes to see an island is too long.
        let (lowest, highest) = (
            boundary.saturating_sub(ISLAND_CAP + 1),
            (boundary + ISLAND_CAP + 1).min(self.starts.len()),
        );
        let unsafe_before = |i: usize| self.flags[i] & CLUSTER_SAFE_BEFORE == 0;
        while start > lowest && self.same_owner(start - 1, boundary) && unsafe_before(start) {
            start -= 1;
        }
        while end < highest && self.same_owner(end, boundary) && unsafe_before(end) {
            end += 1;
        }
        (start, end)
    }

    /// The island around `boundary`, unless it is too long to reshape.
    pub(super) fn reshapable_island(&self, boundary: usize) -> Option<(usize, usize)> {
        let (start, end) = self.island(boundary);
        (end - start <= ISLAND_CAP).then_some((start, end))
    }

    /// Whether a cluster is a tab, which ends every piece of text that is shaped anew.
    pub(super) fn is_tab(&self, text: &[u16], cluster: usize) -> bool {
        text[self.starts[cluster] as usize] == u16::from(b'\t')
    }

    fn reset_break_corrections(&self, start: usize, end: usize) {
        let end = end.min(self.break_corrections.len());
        let slots = self.break_corrections[start.min(end)..end].iter();
        slots.flatten().for_each(|slot| slot.set(None));
    }

    /// Builds every lane from the shaped paragraph. Run-local ink is left to the next
    /// geometry rebuild; `build_with_ink`, which the engine calls, fills it here.
    #[cfg(test)]
    pub(crate) fn build(
        &mut self,
        input: ClusterBuildInput<'_>,
        metrics_for: impl Fn(u32) -> Option<FontMetrics>,
    ) -> Result<(), EngineError> {
        self.build_with_ink(input, metrics_for, |_| None)
    }

    /// `build`, and the font-unit ink of every glyph beside the glyph stream, so the geometry
    /// rebuild that follows asks no font. `ink_for` is asked once per stretch of clusters one
    /// font owns.
    pub(crate) fn build_with_ink<'ink>(
        &mut self,
        input: ClusterBuildInput<'_>,
        metrics_for: impl Fn(u32) -> Option<FontMetrics>,
        ink_for: impl Fn(u32) -> Option<FontInkTable<'ink>>,
    ) -> Result<(), EngineError> {
        let _clock = StageClock::start();
        let ClusterBuildInput {
            text,
            text_unit_ids,
            unicode,
            styles,
            runs,
            shape,
        } = input;
        self.clear();
        self.ltr = all_ltr(runs);
        if text.len() != text_unit_ids.len() || text_unit_ids.contains(&0) {
            return Err(EngineError::InvalidRequest);
        }
        let boundaries = unicode.grapheme_boundaries();
        let count = boundaries.len().saturating_sub(1);
        self.reserve(text.len().max(count))?;
        self.build_headers(text, text_unit_ids, boundaries, styles)?;
        self.build_index(text.len())?;
        self.run_local
            .ink
            .reset(shape.glyph_ids.len())
            .map_err(|_| EngineError::ResultTooLarge)?;
        let scope = build::ShapeScope {
            clusters: 0..count,
            source_runs: None,
            glyph_base: 0,
        };
        if self.aggregate_shape(runs, shape, scope, metrics_for, ink_for)? {
            self.run_local.keep_ink();
        }
        self.rebuild_layout_runs_for_shaping(runs)?;
        self.apply_break_flags(unicode)?;
        self.refresh_layout_units()?;
        #[cfg(test)]
        super::work_attribution::record(|work| work.cluster_full_builds += 1);
        Ok(())
    }

    #[inline(never)]
    pub(crate) fn clear(&mut self) {
        self.starts.clear();
        self.ends.clear();
        self.advances.clear();
        self.advance_units.clear();
        self.chunk_advance_sums.clear();
        self.chunk_auxiliary_sums.clear();
        self.chunk_flags_or.clear();
        self.word_breaks.clear();
        self.word_sidecar_mode = WordSidecarMode::Unbuilt;
        self.placement_segment_anchors.clear();
        self.units_per_em.clear();
        self.flags.clear();
        self.style_indexes.clear();
        self.source_runs.clear();
        self.binding_handles.clear();
        self.font_handles.clear();
        self.stable_ids.clear();
        self.glyph_starts.clear();
        self.glyph_counts.clear();
        self.glyph_ids.clear();
        self.glyph_clusters.clear();
        self.glyph_x_advances.clear();
        self.glyph_x_offsets.clear();
        self.glyph_y_offsets.clear();
        self.glyph_shape_flags.clear();
        self.glyph_stable_ids.clear();
        self.index_at.clear();
        self.shaped.clear();
        self.unsafe_before.clear();
        self.break_corrections.clear();
        let islands = self.islands.get_mut();
        islands.shape.clear();
        islands.once.clear();
        islands.slots.clear();
        self.layout_runs.clear();
        self.run_local.clear();
        self.aligned = false;
        self.changes.reset();
        self.run_local_splice = None;
        self.spliced = None;
        // An arena with no clusters answers like a fresh one, whatever it held before.
        self.ltr = false;
    }

    /// Which clusters differ from the arena this one replaced, as of the last
    /// `finalize_layout_run_revisions`. Nothing in the engine reads it yet: cache retention
    /// across an edit is bounded by these ranges.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn changes(&self) -> &ClusterChanges {
        &self.changes
    }

    pub(crate) fn layout_runs(&self) -> &[LayoutRun] {
        &self.layout_runs.runs
    }

    pub(crate) fn run_local(&self) -> &RunLocalArena {
        &self.run_local
    }

    pub(crate) fn placement_cluster(
        &self,
        run: LayoutRun,
        direction: u8,
        cluster: usize,
    ) -> Result<PlacementCluster, EngineError> {
        self.placement_cluster_at(run, direction, cluster)
    }

    #[cfg(test)]
    pub(crate) fn rebuild_run_local_geometry(
        &mut self,
        runs: &[ShapingRun],
        styles: &[StyleSegment],
        extents_for: impl Fn(u32, u32) -> Option<FontGlyphExtents> + Copy,
    ) -> Result<(), EngineError> {
        self.rebuild_run_local_geometry_from(runs, styles, extents_for, None)
    }

    #[cfg(test)]
    pub(super) fn rebuild_layout_runs(&mut self) -> Result<(), EngineError> {
        self.rebuild_layout_runs_with(|left, right| left == right)
    }

    /// Whether a line may break after cluster `preceding` without reshaping: it is the last
    /// cluster, or its successor shaped with no glyph flagged unsafe-to-break against it.
    fn boundary_is_shaping_safe(&self, preceding: usize) -> bool {
        self.flags
            .get(preceding + 1)
            .is_none_or(|flags| flags & CLUSTER_SAFE_BEFORE != 0)
    }
}

#[derive(Clone, Copy)]
struct ClusterComparison {
    text_equal: bool,
    styles_unchanged: bool,
}

fn cluster_style(
    cluster: CanonicalCluster,
    styles: &[StyleSegment],
) -> Result<super::style_state::ResolvedStyle, EngineError> {
    let index = usize::try_from(cluster.style_index).map_err(|_| EngineError::InvalidRequest)?;
    styles
        .get(index)
        .map(|segment| segment.style)
        .ok_or(EngineError::InvalidRequest)
}

fn run_layout_compatible(left: ResolvedStyle, right: ResolvedStyle) -> bool {
    left.same_layout_sources(right)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{
        shaping_state::{ShapedRun, ShapingRun},
        style_state::{ResolvedStyle, StyleSegment},
    };
    use alloc::vec;

    struct CanonicalFixture {
        arena: ClusterArena,
        text: Vec<u16>,
        text_unit_ids: Vec<u32>,
        style_arena: StyleArena,
        styles: Vec<StyleSegment>,
        shaping_runs: Vec<ShapingRun>,
    }

    fn canonical_fixture(
        text: &[u16],
        text_unit_ids: &[u32],
        source_runs: &[u32],
        style: ResolvedStyle,
    ) -> CanonicalFixture {
        assert_eq!(text.len(), text_unit_ids.len());
        assert_eq!(text.len(), source_runs.len());
        let mut arena = ClusterArena::default();
        for (index, ((&unit, &stable_id), &source_run)) in
            text.iter().zip(text_unit_ids).zip(source_runs).enumerate()
        {
            let start = u32::try_from(index).unwrap();
            arena.starts.push(start);
            arena.ends.push(start + 1);
            arena.advances.push(1.0);
            arena.advance_units.push(65_536);
            arena.units_per_em.push(1_000.0);
            arena.flags.push(CLUSTER_SAFE_BEFORE);
            arena.style_indexes.push(0);
            arena.source_runs.push(source_run);
            arena.binding_handles.push(source_run + 100);
            arena.font_handles.push(7);
            arena.stable_ids.push(stable_id);
            arena.glyph_starts.push(start);
            arena.glyph_counts.push(1);
            arena.glyph_ids.push(unit);
            arena.glyph_clusters.push(start);
            arena.glyph_x_advances.push(1_000);
            arena.glyph_x_offsets.push(0);
            arena.glyph_y_offsets.push(0);
            arena.glyph_shape_flags.push(0);
            arena.glyph_stable_ids.push(stable_id);
            arena.shaped.push(1);
            arena.unsafe_before.push(0);
        }
        arena.rebuild_layout_runs().unwrap();
        let shaping_run_count = source_runs
            .iter()
            .copied()
            .max()
            .map_or(0, |maximum| usize::try_from(maximum).unwrap() + 1);
        let text_end = u32::try_from(text.len()).unwrap();
        let shaping_runs = (0..shaping_run_count)
            .map(|_| ShapingRun {
                text_start: 0,
                text_end,
                script: 0x4c61_746e,
                direction: 0,
                bidi_level: 0,
                style,
            })
            .collect();
        CanonicalFixture {
            arena,
            text: text.to_vec(),
            text_unit_ids: text_unit_ids.to_vec(),
            style_arena: StyleArena::default(),
            styles: vec![StyleSegment {
                text_start: 0,
                text_end,
                style,
            }],
            shaping_runs,
        }
    }

    fn stamp_revisions(fixture: &mut CanonicalFixture, revisions: &[u32]) {
        assert_eq!(fixture.arena.layout_runs.runs.len(), revisions.len());
        for (run, &revision) in fixture.arena.layout_runs.runs.iter_mut().zip(revisions) {
            run.canonical_revision = Some(RunCanonicalRevision(
                NonZeroU32::new(revision).expect("test revision is nonzero"),
            ));
        }
    }

    fn finalize_fixture(
        current: &mut CanonicalFixture,
        previous: &CanonicalFixture,
        index: &mut IdentityIndex,
        next_revision: &mut u32,
    ) {
        finalize_fixture_with_dirty(current, previous, index, next_revision, None);
    }

    fn finalize_fixture_with_dirty(
        current: &mut CanonicalFixture,
        previous: &CanonicalFixture,
        index: &mut IdentityIndex,
        next_revision: &mut u32,
        dirty: Option<(&mut LayoutDirtyRanges, bool)>,
    ) {
        let current_input = RunCanonicalInput {
            text: &current.text,
            text_unit_ids: &current.text_unit_ids,
            style_arena: &current.style_arena,
            styles: &current.styles,
            shaping_runs: &current.shaping_runs,
        };
        let previous_input = RunCanonicalInput {
            text: &previous.text,
            text_unit_ids: &previous.text_unit_ids,
            style_arena: &previous.style_arena,
            styles: &previous.styles,
            shaping_runs: &previous.shaping_runs,
        };
        current
            .arena
            .finalize_layout_run_revisions(
                &previous.arena,
                current_input,
                previous_input,
                index,
                next_revision,
                dirty,
            )
            .unwrap();
    }

    #[test]
    fn layout_dirty_ranges_require_exact_coordinates_and_safe_boundaries() {
        let style = ResolvedStyle::test_typography(10.0, 0.0, 0.0);
        let previous = canonical_fixture(
            &[97, 98, 99, 100, 101],
            &[10, 11, 12, 13, 14],
            &[0; 5],
            style,
        );
        let mut dirty = LayoutDirtyRanges::default();
        let mut index = IdentityIndex::default();
        let mut next_revision = 20;
        for negative in 0..3 {
            let mut current = canonical_fixture(
                &[97, 120, 99, 121, 101],
                &[10, 21, 12, 23, 14],
                &[0; 5],
                style,
            );
            if negative == 1 {
                current.arena.starts[2] = 1;
            } else if negative == 2 {
                current.arena.flags[4] |= CLUSTER_BREAK_CORRECTION;
            }
            finalize_fixture_with_dirty(
                &mut current,
                &previous,
                &mut index,
                &mut next_revision,
                Some((&mut dirty, false)),
            );
            if negative == 0 {
                assert!(dirty.valid);
                assert_eq!(dirty.ranges, [1..2, 3..4]);
            } else {
                assert!(!dirty.valid);
            }
        }
        let capacity = dirty.ranges.capacity();
        dirty.clear();
        assert!(!dirty.valid);
        assert!(dirty.ranges.is_empty());
        assert_eq!(dirty.ranges.capacity(), capacity);
    }

    /// A paragraph of `ids.len()` one-unit clusters in one run, each drawn as its id's glyph.
    fn changes_fixture(ids: &[u32], style: ResolvedStyle) -> CanonicalFixture {
        let text: Vec<u16> = ids.iter().map(|id| *id as u16).collect();
        let mut fixture = canonical_fixture(&text, ids, &vec![0; ids.len()], style);
        stamp_revisions(&mut fixture, &[1]);
        fixture
    }

    fn changes_between(
        current: &mut CanonicalFixture,
        previous: &CanonicalFixture,
    ) -> Vec<[u32; 4]> {
        finalize_fixture(current, previous, &mut IdentityIndex::default(), &mut 2);
        assert!(!current.arena.changes().everything);
        current
            .arena
            .changes()
            .ranges
            .iter()
            .map(|range| {
                [
                    range.new.start,
                    range.new.end,
                    range.old.start,
                    range.old.end,
                ]
            })
            .collect()
    }

    #[test]
    fn cluster_changes_cover_owner_break_and_advance_lanes() {
        let style = ResolvedStyle::test_typography(16.0, 0.0, 0.0);
        let ids: Vec<u32> = (1..=130).collect();
        let previous = changes_fixture(&ids, style);
        type Change = fn(&mut ClusterArena);
        let changes: [(u32, Change); 6] = [
            // The binding is paint, which a run revision ignores and a cache does not.
            (3, |arena| arena.binding_handles[3] = 55),
            (64, |arena| arena.flags[64] |= CLUSTER_ALLOWED_BREAK),
            (65, |arena| arena.unsafe_before[65] = 1),
            (70, |arena| arena.glyph_x_offsets[70] = 12),
            (71, |arena| arena.glyph_shape_flags[71] = 1),
            (129, |arena| arena.advances[129] = 2.0),
        ];
        for (cluster, change) in changes {
            let mut current = changes_fixture(&ids, style);
            change(&mut current.arena);
            assert_eq!(
                changes_between(&mut current, &previous),
                [[cluster, cluster + 1, cluster, cluster + 1]]
            );
        }
        // A metric the lanes do not carry changes every cluster, and the pairing stands.
        let mut resized = changes_fixture(&ids, ResolvedStyle::test_typography(18.0, 0.0, 0.0));
        assert_eq!(changes_between(&mut resized, &previous), [[0, 130, 0, 130]]);
    }

    #[test]
    fn aggregates_scaled_advances_spacing_and_legal_breaks() {
        let text: Vec<u16> = "a b\n".encode_utf16().collect();
        let mut unicode = UnicodeAnalysis::default();
        unicode.analyze(&text).unwrap();
        let style = ResolvedStyle::test_typography(16.0, 1.0, 2.0);
        let styles = [StyleSegment {
            text_start: 0,
            text_end: 4,
            style,
        }];
        let runs = [ShapingRun {
            text_start: 0,
            text_end: 3,
            script: u32::from_be_bytes(*b"Latn"),
            direction: 4,
            bidi_level: 0,
            style,
        }];
        let mut shape = ShapeArena {
            runs: vec![ShapedRun {
                source_run: 0,
                binding_handle: 19,
                font_handle: 9,
                text_start: 0,
                text_end: 3,
                glyph_start: 0,
                glyph_count: 3,
            }],
            glyph_ids: vec![3, 2, 1],
            clusters: vec![2, 1, 0],
            x_advances: vec![500, 250, 500],
            y_advances: vec![0; 3],
            x_offsets: vec![0; 3],
            y_offsets: vec![0; 3],
            glyph_flags: vec![0; 3],
            beyond_pairs: Vec::new(),
        };
        let metrics = |_| {
            Some(FontMetrics {
                units_per_em: 1_000,
                ascender: 800,
                cap_height: 700,
                x_height: 500,
                height_fallbacks: 0,
                descender: -200,
                line_gap: 0,
                underline_position: -100,
                underline_thickness: 50,
                strikeout_position: 300,
                strikeout_size: 50,
            })
        };
        let mut clusters = ClusterArena::default();
        clusters
            .build(
                ClusterBuildInput {
                    text: &text,
                    text_unit_ids: &[1, 2, 3, 4],
                    unicode: &unicode,
                    styles: &styles,
                    runs: &runs,
                    shape: &shape,
                },
                metrics,
            )
            .unwrap();
        assert_eq!(clusters.starts, [0, 1, 2, 3]);
        assert_eq!(clusters.ends, [1, 2, 3, 4]);
        assert_eq!(clusters.advances, [9.0, 7.0, 9.0, 0.0]);
        // The F16.16 stream must quantize the COMPLETE advances — including the
        // shape aggregation that runs after the initial spacing fill — or the
        // integer fit sees spacing-only widths and stops wrapping.
        assert_eq!(
            clusters.advance_units,
            [9 * 65_536, 7 * 65_536, 9 * 65_536, 0]
        );
        assert_eq!(clusters.style_indexes, [0; 4]);
        assert_eq!(clusters.source_runs, [0, 0, 0, NO_SOURCE_RUN]);
        assert_eq!(clusters.font_handles, [9, 9, 9, 0]);
        assert_eq!(clusters.stable_ids, [1, 2, 3, 4]);
        assert_eq!(clusters.glyph_starts, [0, 1, 2, 3]);
        assert_eq!(clusters.glyph_counts, [1, 1, 1, 0]);
        // The reversed shape order lands in the adjacency stream as cluster-order
        // payload: cluster 0 owns shape glyph 2, cluster 2 owns shape glyph 0.
        assert_eq!(clusters.glyph_ids, [1, 2, 3]);
        assert_eq!(clusters.glyph_clusters, [0, 1, 2]);
        assert_eq!(clusters.glyph_x_advances, [500, 250, 500]);
        assert_eq!(clusters.index_at, [0, 1, 2, 3, 4]);
        assert_eq!(clusters.flags[0], CLUSTER_SAFE_BEFORE);
        assert_eq!(
            clusters.flags[1],
            CLUSTER_SAFE_BEFORE | CLUSTER_ALLOWED_BREAK | CLUSTER_SPACE | CLUSTER_HANGS
        );
        assert_eq!(clusters.flags[2], CLUSTER_SAFE_BEFORE);
        assert_eq!(clusters.flags[3], CLUSTER_HARD_BREAK);

        let capacities = (
            clusters.starts.capacity(),
            clusters.advances.capacity(),
            clusters.flags.capacity(),
            clusters.glyph_starts.capacity(),
            clusters.glyph_counts.capacity(),
            clusters.glyph_ids.capacity(),
            clusters.index_at.capacity(),
        );
        shape.glyph_flags[0] = GLYPH_UNSAFE_TO_BREAK;
        clusters
            .build(
                ClusterBuildInput {
                    text: &text,
                    text_unit_ids: &[1, 2, 3, 4],
                    unicode: &unicode,
                    styles: &styles,
                    runs: &runs,
                    shape: &shape,
                },
                metrics,
            )
            .unwrap();
        assert_eq!(
            capacities,
            (
                clusters.starts.capacity(),
                clusters.advances.capacity(),
                clusters.flags.capacity(),
                clusters.glyph_starts.capacity(),
                clusters.glyph_counts.capacity(),
                clusters.glyph_ids.capacity(),
                clusters.index_at.capacity(),
            )
        );
        // The legal opportunity after the space is an allowed break that carries a correction
        // (#216) when both sides share a font owner.
        assert_eq!(
            clusters.flags[1],
            CLUSTER_SAFE_BEFORE
                | CLUSTER_SPACE
                | CLUSTER_HANGS
                | CLUSTER_ALLOWED_BREAK
                | CLUSTER_BREAK_CORRECTION
        );
        assert_eq!(clusters.flags[2], 0);
        assert_eq!(
            clusters.chunk_flags_or,
            [CLUSTER_SAFE_BEFORE
                | CLUSTER_SPACE
                | CLUSTER_HANGS
                | CLUSTER_HARD_BREAK
                | CLUSTER_ALLOWED_BREAK],
            "chunk summaries never fold the correction marker"
        );
    }

    /// A style boundary interior to an extended grapheme cluster still rejects the frame -- one
    /// style per cluster is not negotiable -- but it now reports its own status instead of the
    /// undifferentiated `InvalidRequest` that also stood for every arena invariant (D-267). No
    /// single style id owns a resolved segment boundary, so this cause names only the paragraph,
    /// which the per-paragraph loop attaches.
    #[test]
    fn a_style_boundary_inside_a_cluster_reports_its_own_cause() {
        let text: Vec<u16> = "a\u{301}b".encode_utf16().collect();
        let mut unicode = UnicodeAnalysis::default();
        unicode.analyze(&text).unwrap();
        let style = ResolvedStyle::test_typography(16.0, 0.0, 0.0);
        // The first grapheme cluster spans [0, 2); these segments split it at 1.
        let styles = [
            StyleSegment {
                text_start: 0,
                text_end: 1,
                style,
            },
            StyleSegment {
                text_start: 1,
                text_end: 3,
                style: ResolvedStyle::test_typography(24.0, 0.0, 0.0),
            },
        ];
        let runs = [ShapingRun {
            text_start: 0,
            text_end: 3,
            script: u32::from_be_bytes(*b"Latn"),
            direction: 4,
            bidi_level: 0,
            style,
        }];
        let shape = ShapeArena {
            runs: vec![ShapedRun {
                source_run: 0,
                binding_handle: 19,
                font_handle: 9,
                text_start: 0,
                text_end: 3,
                glyph_start: 0,
                glyph_count: 3,
            }],
            glyph_ids: vec![1, 2, 3],
            clusters: vec![0, 1, 2],
            x_advances: vec![500; 3],
            y_advances: vec![0; 3],
            x_offsets: vec![0; 3],
            y_offsets: vec![0; 3],
            glyph_flags: vec![0; 3],
            beyond_pairs: Vec::new(),
        };
        let metrics = |_| {
            Some(FontMetrics {
                units_per_em: 1_000,
                ascender: 800,
                cap_height: 700,
                x_height: 500,
                height_fallbacks: 0,
                descender: -200,
                line_gap: 0,
                underline_position: -100,
                underline_thickness: 50,
                strikeout_position: 300,
                strikeout_size: 50,
            })
        };
        let mut clusters = ClusterArena::default();
        assert_eq!(
            clusters.build(
                ClusterBuildInput {
                    text: &text,
                    text_unit_ids: &[1, 2, 3],
                    unicode: &unicode,
                    styles: &styles,
                    runs: &runs,
                    shape: &shape,
                },
                metrics,
            ),
            Err(EngineError::StyleSplitsCluster(FrameFault::default()))
        );
    }

    #[test]
    fn identity_scatter_admits_only_ordered_tiling_runs() {
        let shape = |glyph_start, clusters: Vec<u32>| ShapeArena {
            runs: vec![ShapedRun {
                source_run: 0,
                binding_handle: 19,
                font_handle: 9,
                text_start: 0,
                text_end: 3,
                glyph_start,
                glyph_count: u32::try_from(clusters.len()).unwrap(),
            }],
            glyph_ids: vec![1; clusters.len()],
            clusters,
            x_advances: vec![500; 3],
            y_advances: vec![0; 3],
            x_offsets: vec![0; 3],
            y_offsets: vec![0; 3],
            glyph_flags: vec![0; 3],
            beyond_pairs: Vec::new(),
        };
        assert!(scatter_is_identity(&shape(0, vec![0, 1, 2])));
        assert!(scatter_is_identity(&shape(0, vec![0, 0, 2])));
        // Reordered clusters or a run that does not tile from zero fall back.
        assert!(!scatter_is_identity(&shape(0, vec![2, 1, 0])));
        assert!(!scatter_is_identity(&shape(1, vec![0, 1, 2])));
        // The empty shape is trivially identity.
        assert!(scatter_is_identity(&ShapeArena::default()));
    }

    #[test]
    fn metrics_refresh_from_the_stream_matches_the_cold_build_oracle() {
        let text: Vec<u16> = "a b\n".encode_utf16().collect();
        let mut unicode = UnicodeAnalysis::default();
        unicode.analyze(&text).unwrap();
        let segment = |style| {
            [StyleSegment {
                text_start: 0,
                text_end: 4,
                style,
            }]
        };
        let run = |style| {
            [ShapingRun {
                text_start: 0,
                text_end: 3,
                script: u32::from_be_bytes(*b"Latn"),
                direction: 4,
                bidi_level: 0,
                style,
            }]
        };
        let shape = ShapeArena {
            runs: vec![ShapedRun {
                source_run: 0,
                binding_handle: 19,
                font_handle: 9,
                text_start: 0,
                text_end: 3,
                glyph_start: 0,
                glyph_count: 3,
            }],
            glyph_ids: vec![3, 2, 1],
            clusters: vec![2, 1, 0],
            x_advances: vec![500, 250, 500],
            y_advances: vec![0; 3],
            x_offsets: vec![0; 3],
            y_offsets: vec![0; 3],
            glyph_flags: vec![0; 3],
            beyond_pairs: Vec::new(),
        };
        let metrics = |_| {
            Some(FontMetrics {
                units_per_em: 1_000,
                ascender: 800,
                cap_height: 700,
                x_height: 500,
                height_fallbacks: 0,
                descender: -200,
                line_gap: 0,
                underline_position: -100,
                underline_thickness: 50,
                strikeout_position: 300,
                strikeout_size: 50,
            })
        };
        let old_style = ResolvedStyle::test_typography(16.0, 1.0, 2.0);
        let new_style = ResolvedStyle::test_typography(18.0, 2.5, 3.0);
        let build = |style| {
            let mut arena = ClusterArena::default();
            arena
                .build(
                    ClusterBuildInput {
                        text: &text,
                        text_unit_ids: &[1, 2, 3, 4],
                        unicode: &unicode,
                        styles: &segment(style),
                        runs: &run(style),
                        shape: &shape,
                    },
                    metrics,
                )
                .unwrap();
            let mut next_id = 1;
            arena
                .assign_stable_glyph_ids(
                    &ClusterArena::default(),
                    &mut IdentityIndex::default(),
                    &mut next_id,
                )
                .unwrap();
            arena
        };
        let previous = build(old_style);
        let mut cold = build(new_style);
        let mut refreshed = ClusterArena::default();
        refreshed
            .refresh_styles_from_stream(&previous, &segment(new_style), &run(new_style), true)
            .unwrap()
            .unwrap();
        macro_rules! assert_lane {
            ($field:ident) => {
                assert_eq!(refreshed.$field, cold.$field, stringify!($field));
            };
        }
        assert_lane!(starts);
        assert_lane!(ends);
        assert_lane!(advances);
        assert_lane!(advance_units);
        assert_lane!(chunk_advance_sums);
        assert_lane!(chunk_auxiliary_sums);
        assert_lane!(chunk_flags_or);
        assert_lane!(word_breaks);
        assert_lane!(units_per_em);
        assert_lane!(flags);
        assert_lane!(style_indexes);
        assert_lane!(source_runs);
        assert_lane!(binding_handles);
        assert_lane!(font_handles);
        assert_lane!(stable_ids);
        assert_lane!(glyph_starts);
        assert_lane!(glyph_counts);
        assert_lane!(glyph_ids);
        assert_lane!(glyph_clusters);
        assert_lane!(glyph_x_advances);
        assert_lane!(glyph_x_offsets);
        assert_lane!(glyph_y_offsets);
        assert_lane!(glyph_shape_flags);
        assert_lane!(glyph_stable_ids);
        assert_lane!(index_at);
        assert_lane!(shaped);
        assert_lane!(unsafe_before);
        assert!(refreshed.ltr && cold.ltr);
        // The direction flag follows the runs handed in, not the arena copied from.
        let mut overridden = new_style;
        overridden.bidi_override = true;
        let mut redirected = ClusterArena::default();
        redirected
            .refresh_styles_from_stream(&previous, &segment(overridden), &run(overridden), true)
            .unwrap()
            .unwrap();
        assert!(!redirected.ltr);
        // An emptied arena answers like a fresh one.
        let mut emptied = build(old_style);
        emptied.clear();
        assert_eq!(emptied.ltr, ClusterArena::default().ltr);
        for arena in [&mut cold, &mut refreshed] {
            arena.ensure_word_breaks().unwrap();
            arena.ensure_placement_segment_anchors().unwrap();
            arena
                .rebuild_run_local_geometry(&run(new_style), &segment(new_style), |_, _| None)
                .unwrap();
        }
        for (cold_run, refreshed_run) in cold.layout_runs().iter().zip(refreshed.layout_runs()) {
            for cluster in cold_run.cluster_start as usize..cold_run.cluster_end as usize {
                for stop_after_space in [false, true] {
                    assert_eq!(
                        refreshed.placement_segment_monotone(
                            *refreshed_run,
                            0,
                            cluster,
                            stop_after_space,
                            text.len(),
                        ),
                        cold.placement_segment_monotone(
                            *cold_run,
                            0,
                            cluster,
                            stop_after_space,
                            text.len(),
                        ),
                    );
                }
            }
        }
        // The refresh must refuse styles that no longer cover the clusters.
        let mut misaligned = ClusterArena::default();
        assert!(
            misaligned
                .refresh_styles_from_stream(
                    &previous,
                    &[StyleSegment {
                        text_start: 0,
                        text_end: 2,
                        style: new_style,
                    }],
                    &run(new_style),
                    true,
                )
                .unwrap()
                .is_none()
        );
    }

    /// A hand-built arena over "ax by c" plus a hard break, so the intrinsic scan's
    /// wrap-codec mirroring is pinned cluster by cluster without shaping.
    fn intrinsic_fixture() -> ClusterArena {
        //                 a     x     sp    b     y     sp    c
        let advances = vec![10.0, 5.0, 3.0, 7.0, 2.0, 3.0, 6.0];
        let flags = vec![
            0,
            CLUSTER_ALLOWED_BREAK,
            CLUSTER_SPACE | CLUSTER_HANGS | CLUSTER_ALLOWED_BREAK,
            0,
            CLUSTER_ALLOWED_BREAK,
            CLUSTER_SPACE | CLUSTER_HANGS | CLUSTER_ALLOWED_BREAK,
            0,
        ];
        let starts = vec![0, 1, 2, 3, 4, 5, 6];
        let ends = vec![1, 2, 3, 4, 5, 6, 7];
        ClusterArena {
            advances,
            flags,
            starts,
            ends,
            ..Default::default()
        }
    }

    /// Layout reads forced breaks from `CLUSTER_HARD_BREAK` alone. That holds because every break UAX #14 requires
    /// inside a text follows a control that is a cluster of its own, and sets that flag.
    #[test]
    fn every_required_break_inside_a_text_ends_a_hard_break_cluster() {
        let mut unicode = UnicodeAnalysis::default();
        for unit in (0..=u16::MAX).filter(|unit| !(0xd800..0xe000).contains(unit)) {
            for next in [0x61, 0x301, 0x200d] {
                unicode.analyze(&[0x61, unit, next]).unwrap();
                let required = unicode
                    .line_breaks()
                    .iter()
                    .filter(|line_break| line_break.required && line_break.position < 3)
                    .map(|line_break| line_break.position);
                let hard = is_hard_break_unit(unit);
                assert!(required.eq(hard.then_some(2)), "U+{unit:04X} {next:04X}");
                assert!(
                    !hard || unicode.grapheme_boundaries() == [0, 1, 2, 3],
                    "U+{unit:04X} {next:04X}"
                );
            }
        }
        unicode.analyze(&[0x61, 0x0d, 0x0a, 0x61]).unwrap();
        assert_eq!(unicode.grapheme_boundaries(), [0, 1, 3, 4]);
    }

    #[test]
    fn character_wrap_takes_every_safe_boundary_and_none_wraps_never() {
        let mut clusters = intrinsic_fixture();
        for flag in clusters.flags.iter_mut() {
            *flag |= CLUSTER_SAFE_BEFORE;
        }
        let character = clusters.intrinsic_widths(WRAP_CHARACTER);
        assert_eq!(character.min_content_width, 10.0);
        let none = clusters.intrinsic_widths(WRAP_NONE);
        assert_eq!(none.min_content_width, 36.0);
        assert_eq!(none.max_content_width, 36.0);
    }
}
