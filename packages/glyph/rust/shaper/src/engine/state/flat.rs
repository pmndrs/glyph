//! A paragraph as flat integer-indexed lanes, edited in place.
//!
//! There is one current state. An edit splices the lanes at its window, rewrites what its result
//! can reach, and reports the output it wrote as spans; nothing keeps the state before it.
//! Positions, breaks and instance fields are the bits a cold layout of the same text produces.
//!
//! Scope: one font, one style, one resource, one left-to-right column, start aligned. Anything
//! else is refused as `FlatError::Unsupported`. A refusal can arrive after the lanes moved, so the
//! paragraph is then invalid until `set_text`: the text is the source and the rest is derived.

use alloc::vec::Vec;
use core::ops::Range;

use super::*;
use crate::{
    bidi::DIRECTION_LTR,
    engine::{
        cluster_state::{
            CLUSTER_HARD_BREAK, CLUSTER_REQUIRED_BREAK, CLUSTER_SAFE_BEFORE, ISLAND_CAP,
            LAYOUT_CHUNK,
        },
        codec::{InputScope, InputSource, PhysicalBufferMut, SemanticInputBatch},
        codec_gather::SRGB8_TO_LINEAR_BITS,
        flow_composition::inline_line_extents,
        font_binding::MISSING_RESOURCE_INDEX,
        frame::*,
        layout_units::layout_units_from_scaled,
        line_composition::{ClusterLineFacts, LineCursor, layout_next_line_integer_facts},
        run_local::{LAYOUT_CUT, RowLanes},
        run_local_kernel::{
            BlockIndex, ClusterEnd, ClusterLanes, GlyphUnits, KernelScratch, RunInput, ScaleSpan,
            layout_run,
        },
        shaping_state::GLYPH_FLAG_UNSAFE_TO_BREAK,
        style_state::ResolvedStyle,
    },
    unicode::ScriptItem,
};

mod islands;
use islands::{Edges, Islands, Lanes, Pricing};

/// UAX #14 offers an optional break after this cluster. Kept so that a change to the next
/// cluster's shaping can re-derive this one's break without the break lane.
const OPPORTUNITY: u8 = 1 << 7;
const DERIVED: u8 = CLUSTER_ALLOWED_BREAK | CLUSTER_BREAK_CORRECTION;
const ANY_BREAK: u8 = CLUSTER_ALLOWED_BREAK | CLUSTER_REQUIRED_BREAK | CLUSTER_HARD_BREAK;
/// Fitted lines held before they replace the lines they supersede.
const LINE_BATCH: usize = 128;
/// Records gathered per codec execution.
const RECORD_BATCH: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unsupported {
    Bidi,
    Fallback,
    ClusterOrder,
    Resources,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FlatError {
    Unsupported(Unsupported),
    Engine(EngineError),
}

impl From<EngineError> for FlatError {
    fn from(error: EngineError) -> Self {
        Self::Engine(error)
    }
}

type Flat<T> = Result<T, FlatError>;

#[derive(Clone, Copy, Debug)]
pub struct FlatConfig {
    pub font_size: f32,
    pub line_height: f32,
    pub letter_spacing: f32,
    pub word_spacing: f32,
    pub raster_pixel_ratio: f32,
    pub foreground_rgba: u32,
    pub width: f32,
    pub wrap: u8,
}

/// What the paragraph borrows from the engine for one call.
pub struct FlatContext<'a> {
    pub(crate) shaper: &'a mut ShaperRegistry,
    pub(crate) binding: &'a FontRenderBinding,
    pub(crate) font: u32,
    pub(crate) codec: &'a ValidatedCodec,
    pub(crate) capability_set: CapabilitySetId,
}

impl TextEngine {
    pub fn flat_context<'a>(
        &'a self,
        shaper: &'a mut ShaperRegistry,
        binding: u32,
        codec: u32,
        capability_set: u32,
    ) -> Option<FlatContext<'a>> {
        let binding = self
            .font_bindings
            .iter()
            .find(|registered| registered.handle == binding)?;
        Some(FlatContext {
            shaper,
            binding: &binding.binding,
            font: binding.shaping_handle,
            codec: self.codecs.get(&codec)?,
            capability_set: CapabilitySetId(capability_set),
        })
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct FlatLine {
    pub cluster_start: u32,
    pub cluster_end: u32,
    pub hard_break: bool,
    pub advance: f64,
    pub hung_advance: f64,
    /// The line's placement segments.
    segment_start: u32,
    segment_count: u32,
}

/// Set on a segment's first glyph when its glyphs are an island's.
const ISLAND_GLYPH: u32 = 1 << 31;

/// Consecutive glyphs drawn at one translation; its index is their placement slot.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Segment {
    glyph_start: u32,
    glyph_count: u32,
}

/// A run of at most 64 clusters of one hard line whose rows share an anchor.
#[derive(Clone, Copy, Debug, Default)]
struct Block {
    cluster_start: u32,
    anchor_inline: f64,
    anchor_block: f64,
}

/// What the last call wrote and a renderer has to read again.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FlatDirty {
    /// Records of every instance buffer.
    pub records: Range<u32>,
    /// Rows of the placement lane.
    pub placements: Range<u32>,
}

/// Sizes of the work the last call did, for the measurement.
#[derive(Clone, Copy, Debug, Default)]
pub struct FlatWork {
    pub shaped_units: u32,
    pub fitted_lines: u32,
    pub laid_out_clusters: u32,
    pub gathered_records: u32,
}

#[derive(Clone, Copy)]
struct ClusterChange {
    /// Clusters `start..end` were rebuilt; `old_end` is `end` before the edit.
    start: usize,
    end: usize,
    old_end: usize,
    /// A hard break entered or left the window.
    hard_lines: bool,
    glyphs_changed: bool,
}

#[derive(Default)]
pub struct FlatParagraph {
    style: ResolvedStyle,
    wrap: u8,
    width_units: i64,
    units_per_em: f64,
    line_above: f64,
    line_height: f64,
    valid: bool,

    text: Vec<u16>,
    scripts: Vec<ScriptItem>,
    runs: Vec<ShapingRun>,
    /// Glyph lanes in text order, which for left-to-right runs is shaping order.
    shape: ShapeArena,
    ink: Vec<[i16; 4]>,
    /// Whether each glyph has an outline and a raster: whether it is a record.
    drawn: Vec<bool>,
    /// The one resource drawn glyphs read.
    resource: Option<u32>,

    /// Cluster starts and the text's end.
    bounds: Vec<u32>,
    flags: Vec<u8>,
    advances: Vec<f64>,
    advance_units: Vec<i64>,
    glyph_starts: Vec<u32>,
    glyph_counts: Vec<u32>,
    /// The pen at each cluster within its block's hard line stretch.
    prefixes: Vec<f64>,
    opportunities: usize,
    dense: bool,

    blocks: Vec<Block>,
    rows: RowLanes,
    lines: Vec<FlatLine>,
    segments: Vec<Segment>,
    /// Where each segment's glyphs draw.
    placements: Vec<[f32; 2]>,
    /// The record after each segment's last.
    record_ends: Vec<u32>,
    islands: Islands,
    record_count: u32,
    /// Whether the last placement gave later segments other indices.
    slots_moved: bool,
    buffers: Vec<Vec<u8>>,

    dirty: FlatDirty,
    work: FlatWork,

    // Scratch, bounded by the edit or by a batch size.
    unicode: UnicodeAnalysis,
    bidi: BidiAnalysis,
    probe: ShapeArena,
    windows: Vec<ShapeWindow>,
    next_runs: Vec<ShapingRun>,
    index: BlockIndex,
    kernel: KernelScratch,
    fitted: Vec<FlatLine>,
    columns_f32: Vec<Vec<f32>>,
    columns_u32: Vec<Vec<u32>>,
}

fn grow<T>(lane: &mut Vec<T>, additional: usize) -> Flat<()> {
    lane.try_reserve_cold(additional)
        .map_err(|_| FlatError::Engine(EngineError::ResultTooLarge))
}

/// Replaces `old` values at `at` by `new` values left for the caller to write.
fn regap<T: Copy + Default>(lane: &mut Vec<T>, at: usize, old: usize, new: usize) -> Flat<()> {
    let length = lane.len();
    if new > old {
        grow(lane, new - old)?;
        lane.resize(length + new - old, T::default());
        lane.copy_within(at + old..length, at + new);
    } else if new < old {
        lane.copy_within(at + old..length, at + new);
        lane.truncate(length + new - old);
    }
    Ok(())
}

fn splice<T: Copy + Default>(lane: &mut Vec<T>, old: Range<usize>, new: &[T]) -> Flat<()> {
    regap(lane, old.start, old.len(), new.len())?;
    lane[old.start..old.start + new.len()].copy_from_slice(new);
    Ok(())
}

fn shift(lane: &mut [u32], by: u32) {
    if by != 0 {
        for value in lane {
            *value = value.wrapping_add(by);
        }
    }
}

fn is_hard_unit(unit: u16) -> bool {
    matches!(unit, 0x0a..=0x0d | 0x85 | 0x2028 | 0x2029)
}

/// Units whose effect on direction reaches past themselves.
fn is_direction_control(unit: u16) -> bool {
    matches!(unit, 0x061c | 0x200e | 0x200f | 0x202a..=0x202e | 0x2066..=0x2069)
}

/// The paragraph lanes an island reads, borrowed beside the ones it does not.
macro_rules! lanes {
    ($paragraph:expr) => {
        Lanes {
            text: &$paragraph.text,
            runs: &$paragraph.runs,
            bounds: &$paragraph.bounds,
            flags: &$paragraph.flags,
            advances: &$paragraph.advances,
            advance_units: &$paragraph.advance_units,
            glyph_starts: &$paragraph.glyph_starts,
            glyph_counts: &$paragraph.glyph_counts,
            glyph_ids: &$paragraph.shape.glyph_ids,
            style: &$paragraph.style,
            scale: f64::from($paragraph.style.font_size) / $paragraph.units_per_em,
        }
    };
}

/// Rewrites a range of the segment lanes in place.
struct SegmentWriter<'a> {
    segments: &'a mut Vec<Segment>,
    placements: &'a mut Vec<[f32; 2]>,
    record_ends: &'a mut Vec<u32>,
    write: usize,
    /// The end of the range being replaced.
    limit: usize,
    dirty: Range<usize>,
    /// Whether a segment since the flag was last cleared names other glyphs than before.
    moved: bool,
}

impl SegmentWriter<'_> {
    fn push(&mut self, segment: Segment, placement: [f32; 2]) -> Flat<()> {
        if segment.glyph_count == 0 {
            return Ok(());
        }
        if self.write == self.limit {
            let room = if self.limit == self.segments.len() {
                1
            } else {
                64
            };
            regap(self.segments, self.limit, 0, room)?;
            regap(self.placements, self.limit, 0, room)?;
            regap(self.record_ends, self.limit, 0, room)?;
            self.limit += room;
        }
        if core::mem::replace(&mut self.segments[self.write], segment) != segment {
            self.moved = true;
        }
        let old = &mut self.placements[self.write];
        if old.map(f32::to_bits) != placement.map(f32::to_bits) {
            *old = placement;
            self.dirty = self.dirty.start.min(self.write)..self.write + 1;
        }
        self.write += 1;
        Ok(())
    }
}

impl FlatParagraph {
    pub fn new(context: &mut FlatContext<'_>, config: FlatConfig) -> Flat<Self> {
        let mut style = ResolvedStyle::default();
        style.font_size = config.font_size;
        style.line_height = config.line_height;
        style.has_line_height = true;
        style.letter_spacing = config.letter_spacing;
        style.word_spacing = config.word_spacing;
        style.raster_pixel_ratio = config.raster_pixel_ratio;
        style.foreground_rgba = config.foreground_rgba;
        let font = context.font;
        let metrics = context
            .shaper
            .font_metrics(font)
            .ok_or(EngineError::FontMetricsMissing(FrameFault::default()))?;
        let extents = inline_line_extents(
            style,
            |handle| context.shaper.font_metrics(handle),
            |_| Some(font),
        )?;
        let mut paragraph = Self {
            style,
            wrap: config.wrap,
            units_per_em: f64::from(metrics.units_per_em),
            line_above: extents.above,
            line_height: extents.height(),
            ..Self::default()
        };
        paragraph.width_units = Self::measure(config.width)?;
        paragraph.set_text(context, &[])?;
        Ok(paragraph)
    }

    fn measure(width: f32) -> Flat<i64> {
        if !width.is_finite() || width < 0.0 {
            return Err(EngineError::InvalidRequest.into());
        }
        Ok(layout_units_from_scaled(f64::from(width)))
    }

    pub fn text(&self) -> &[u16] {
        &self.text
    }
    pub fn dirty(&self) -> &FlatDirty {
        &self.dirty
    }
    pub fn work(&self) -> FlatWork {
        self.work
    }
    pub fn lines(&self) -> &[FlatLine] {
        &self.lines
    }
    pub fn record_count(&self) -> u32 {
        self.record_count
    }
    pub fn placements(&self) -> &[[f32; 2]] {
        &self.placements
    }
    pub fn buffers(&self) -> &[Vec<u8>] {
        &self.buffers
    }
    pub fn cluster_starts(&self) -> &[u32] {
        &self.bounds[..self.flags.len()]
    }
    pub fn cluster_advances(&self) -> &[f64] {
        &self.advances
    }
    /// Cluster flags without the bit only this layout keeps.
    pub fn cluster_flags(&self) -> impl Iterator<Item = u8> + '_ {
        self.flags.iter().map(|flags| flags & !OPPORTUNITY)
    }

    /// Replaces the whole text. This is also how a failed paragraph recovers.
    pub fn set_text(&mut self, context: &mut FlatContext<'_>, text: &[u16]) -> Flat<()> {
        self.clear();
        self.valid = true;
        let result = self.edit(context, 0, 0, text);
        self.valid = result.is_ok();
        self.settle(result)
    }

    /// Drops the text and everything derived from it.
    fn clear(&mut self) {
        self.text.clear();
        self.scripts.clear();
        self.runs.clear();
        self.shape.clear();
        self.ink.clear();
        self.drawn.clear();
        self.resource = None;
        self.bounds.clear();
        self.bounds.push(0);
        self.flags.clear();
        self.advances.clear();
        self.advance_units.clear();
        self.glyph_starts.clear();
        self.glyph_counts.clear();
        self.prefixes.clear();
        self.opportunities = 0;
        self.blocks.clear();
        self.lines.clear();
        self.segments.clear();
        self.record_ends.clear();
        self.islands.clear();
        self.placements.clear();
        self.record_count = 0;
        self.valid = false;
    }

    /// Replaces `removed` units at `start` by `inserted`.
    pub fn replace(
        &mut self,
        context: &mut FlatContext<'_>,
        start: usize,
        removed: usize,
        inserted: &[u16],
    ) -> Flat<()> {
        let end = start.checked_add(removed);
        let splits = |offset: usize| {
            offset > 0
                && offset < self.text.len()
                && (0xd800..0xdc00).contains(&self.text[offset - 1])
                && (0xdc00..0xe000).contains(&self.text[offset])
        };
        if !self.valid
            || end.is_none_or(|end| end > self.text.len() || splits(end))
            || splits(start)
            || char::decode_utf16(inserted.iter().copied()).any(|unit| unit.is_err())
        {
            return Err(EngineError::InvalidRequest.into());
        }
        if removed == 0 && inserted.is_empty() {
            self.work = FlatWork::default();
            self.dirty = FlatDirty::default();
            return Ok(());
        }
        let result = self.edit(context, start, removed, inserted);
        self.settle(result)
    }

    /// A failed update leaves nothing drawn: the paragraph stays empty until its text is set.
    fn settle(&mut self, result: Flat<()>) -> Flat<()> {
        if result.is_err() && !self.valid {
            self.clear();
        }
        result
    }

    pub fn resize(&mut self, context: &mut FlatContext<'_>, width: f32) -> Flat<()> {
        let width_units = Self::measure(width)?;
        if !self.valid {
            // The text to come is fitted at the width last asked for.
            self.width_units = width_units;
            return Err(EngineError::InvalidRequest.into());
        }
        self.work = FlatWork::default();
        self.dirty = FlatDirty::default();
        if core::mem::replace(&mut self.width_units, width_units) == width_units {
            return Ok(());
        }
        self.valid = false;
        let result = self.refit(context);
        self.settle(result)
    }

    fn refit(&mut self, context: &mut FlatContext<'_>) -> Flat<()> {
        self.lines.clear();
        self.fit_lines(context, 0, usize::MAX, 0)?;
        let lines = self.lines.len();
        if let Some(line) = self.place(context, 0, lines)? {
            self.gather(context, line, lines)?;
        }
        self.valid = true;
        Ok(())
    }

    fn glyph_at(&self, cluster: usize) -> usize {
        self.glyph_starts
            .get(cluster)
            .map_or(self.shape.glyph_ids.len(), |start| *start as usize)
    }

    fn edit(
        &mut self,
        context: &mut FlatContext<'_>,
        start: usize,
        removed: usize,
        inserted: &[u16],
    ) -> Flat<()> {
        self.work = FlatWork::default();
        self.dirty = FlatDirty::default();
        crate::bidi::analyze_into(inserted, DIRECTION_LTR, &mut self.bidi)
            .map_err(|_| EngineError::InvalidRequest)?;
        if self.bidi.levels.iter().any(|level| *level != 0)
            || inserted.iter().any(|unit| is_direction_control(*unit))
        {
            return Err(FlatError::Unsupported(Unsupported::Bidi));
        }
        self.valid = false;
        let change = self.splice_clusters(context, start, removed, inserted)?;
        let count = self.flags.len();
        let cut = self.lay_out_blocks(&change)?;
        let delta = (change.end as u32).wrapping_sub(change.old_end as u32);
        self.islands
            .edit(change.start.saturating_sub(1), change.old_end + 1, delta);
        let compacted = self.islands.compact()?;

        // The break of the cluster before the window depends on the window's first cluster.
        let first = change.start.saturating_sub(1);
        let dense = count >= LAYOUT_CHUNK && self.opportunities * 2 >= count;
        let all = core::mem::replace(&mut self.dense, dense) != dense || compacted;
        let line = self
            .lines
            .partition_point(|line| line.cluster_start as usize <= first)
            .saturating_sub(3);
        let old_lines = self.lines.len();
        let settled = self.fit_lines(context, line, change.old_end, delta)?;
        let line_at = |lines: &[FlatLine], cluster: usize| {
            lines.partition_point(|line| (line.cluster_start as usize) < cluster)
        };
        let lines = self.lines.len();
        let steady = delta == 0 && !change.hard_lines && !change.glyphs_changed && !all;
        let end = if steady && lines == old_lines && settled < count {
            line_at(&self.lines, settled.max(cut.end))
        } else {
            lines
        };
        let cut_line = self
            .lines
            .partition_point(|line| line.cluster_start as usize <= cut.start)
            .saturating_sub(1);
        let start = if all { 0 } else { line.min(cut_line) };
        let moved = self.place(context, start, end)?;
        self.gather(
            context,
            if all {
                0
            } else {
                moved.map_or(cut_line, |line| line.min(cut_line))
            },
            end,
        )?;
        self.valid = true;
        Ok(())
    }

    /// Text, scripts, shaping and the cluster lanes for one edit.
    fn splice_clusters(
        &mut self,
        context: &mut FlatContext<'_>,
        start: usize,
        removed: usize,
        inserted: &[u16],
    ) -> Flat<ClusterChange> {
        let mut hard_lines = inserted.iter().any(|unit| is_hard_unit(*unit))
            || self.text[start..start + removed]
                .iter()
                .any(|unit| is_hard_unit(*unit));
        splice(&mut self.text, start..start + removed, inserted)?;
        let text_shift = (inserted.len() as u32).wrapping_sub(removed as u32);
        let window = self
            .unicode
            .analyze_window(&self.bounds, &self.text, start, removed, inserted.len())
            .map_err(unicode_error)?;
        let same_script = self.splice_scripts(window, text_shift)?;

        // Graphemes: the window's boundaries replace the ones between the same two restarts.
        let first = self.bounds.partition_point(|bound| *bound < window.from);
        let old_last = self.bounds.partition_point(|bound| *bound < window.old_to);
        let analysed = self.unicode.grapheme_boundaries();
        let base = window.analysed_from;
        let inner = analysed.partition_point(|bound| bound + base < window.from)
            ..analysed.partition_point(|bound| bound + base < window.to);
        let last = first + inner.len();
        splice(&mut self.bounds, first..old_last, &analysed[inner])?;
        for bound in &mut self.bounds[first..last] {
            *bound += base;
        }
        shift(&mut self.bounds[last..], text_shift);

        // Shape. The window in new text and the glyphs it replaced.
        let edit = TextEdit {
            old_start: start,
            old_end: start + removed,
            new_start: start,
            new_end: start + inserted.len(),
        };
        let run = self.runs.iter().position(|run| {
            run.text_start as usize <= start && start + removed <= run.text_end as usize
        });
        let whole = match run {
            Some(run)
                if same_script
                    && !hard_lines
                    && self.runs[run].text_end.wrapping_add(text_shift)
                        > self.runs[run].text_start =>
            {
                self.shape_edit(context, run, edit, text_shift)?
            }
            _ => None,
        };
        let (new_text, old_glyphs, probe_glyphs) = match whole {
            Some(spliced) => spliced,
            None => {
                hard_lines = true;
                self.shape_runs(context, edit, text_shift)?
            }
        };
        let glyph_start = old_glyphs.start;
        let old_glyph_count = old_glyphs.len();
        let new_glyph_count = probe_glyphs.len();
        let shape = &mut self.shape;
        let probe = &self.probe;
        macro_rules! splice_lanes {
            ($($lane:ident),*) => {$(
                splice(&mut shape.$lane, old_glyphs.clone(), &probe.$lane[probe_glyphs.clone()])?;
            )*};
        }
        splice_lanes!(
            glyph_ids,
            clusters,
            x_advances,
            y_advances,
            x_offsets,
            y_offsets,
            glyph_flags,
            beyond_pairs
        );
        let glyph_end = glyph_start + new_glyph_count;
        shift(&mut shape.clusters[glyph_end..], text_shift);
        if shape.glyph_ids[glyph_start..glyph_end].contains(&0) {
            return Err(FlatError::Unsupported(Unsupported::Fallback));
        }
        regap(&mut self.ink, glyph_start, old_glyph_count, new_glyph_count)?;
        let table = context
            .shaper
            .font_ink_table(context.font)
            .ok_or(EngineError::FontMetricsMissing(FrameFault::default()))?;
        regap(
            &mut self.drawn,
            glyph_start,
            old_glyph_count,
            new_glyph_count,
        )?;
        let resources = resources_of(&self.style, context)?;
        for glyph in glyph_start..glyph_end {
            let id = shape.glyph_ids[glyph];
            let (ink, outlined) = table.units(id);
            let resource = resources[usize::from(id)];
            let drawn = outlined && resource != MISSING_RESOURCE_INDEX;
            if drawn && *self.resource.get_or_insert(resource) != resource {
                return Err(FlatError::Unsupported(Unsupported::Resources));
            }
            self.ink[glyph] = ink;
            self.drawn[glyph] = drawn;
        }

        // Rebuild every cluster the text window or the shaped window covers.
        // A shaped window can start inside a grapheme, whose earlier glyphs it leaves alone.
        let start = first.min(
            self.bounds
                .partition_point(|bound| *bound <= new_text.start)
                .saturating_sub(1),
        );
        let clusters = self.bounds.len() - 1;
        let end = last
            .max(self.bounds.partition_point(|bound| *bound < new_text.end))
            .min(clusters);
        let old_end = end + old_last - last;
        let lost = self.flags[start..old_end]
            .iter()
            .filter(|flags| **flags & ANY_BREAK != 0)
            .count();
        let before = start.checked_sub(1);
        let lost =
            lost + before.map_or(0, |before| usize::from(self.flags[before] & ANY_BREAK != 0));
        // The cluster before the window keeps its glyphs, so the window's start after them.
        let glyph_base = before.map_or(0, |before| {
            (self.glyph_starts[before] + self.glyph_counts[before]) as usize
        });
        regap(&mut self.flags, first, old_last - first, last - first)?;
        regap(&mut self.advances, start, old_end - start, end - start)?;
        regap(&mut self.advance_units, start, old_end - start, end - start)?;
        regap(&mut self.glyph_starts, start, old_end - start, end - start)?;
        regap(&mut self.glyph_counts, start, old_end - start, end - start)?;
        regap(&mut self.prefixes, start, old_end - start, end - start)?;
        self.break_opportunities(window, first..last);
        let glyph_shift = (new_glyph_count as u32).wrapping_sub(old_glyph_count as u32);
        shift(&mut self.glyph_starts[end..], glyph_shift);
        self.fold_glyphs(start..end, glyph_base)?;

        for cluster in before.unwrap_or(0)..end {
            self.derive_break(cluster);
        }
        let gained = self.flags[before.unwrap_or(0)..end]
            .iter()
            .filter(|flags| **flags & ANY_BREAK != 0)
            .count();
        self.opportunities = self.opportunities + gained - lost;
        Ok(ClusterChange {
            start,
            end,
            old_end,
            hard_lines,
            glyphs_changed: old_glyph_count != new_glyph_count,
        })
    }

    /// Splices the window's script items in place. Returns whether one script covers the window
    /// before and after, so that no shaping run changed its script or its extent.
    fn splice_scripts(&mut self, window: crate::unicode::EditWindow, by: u32) -> Flat<bool> {
        let (from, to) = (window.analysed_from, window.analysed_to);
        let old_to = to.wrapping_sub(by);
        let first = self.scripts.partition_point(|item| item.text_end <= from);
        let last = self
            .scripts
            .partition_point(|item| item.text_start < old_to);
        let items = self.unicode.script_items();
        if last == first + 1 && items.len() == 1 && self.scripts[first].script == items[0].script {
            self.scripts[first].text_end = self.scripts[first].text_end.wrapping_add(by);
            for item in &mut self.scripts[last..] {
                item.text_start = item.text_start.wrapping_add(by);
                item.text_end = item.text_end.wrapping_add(by);
            }
            return Ok(true);
        }
        // Clip the items at the window's edges, then merge equal neighbours at the two seams.
        let mut next: Vec<ScriptItem> = Vec::new();
        grow(&mut next, items.len() + 2)?;
        let push = |next: &mut Vec<ScriptItem>, item: ScriptItem| match next.last_mut() {
            Some(previous) if previous.script == item.script => previous.text_end = item.text_end,
            _ => next.push(item),
        };
        if let Some(item) = self
            .scripts
            .get(first)
            .filter(|item| item.text_start < from)
        {
            next.push(ScriptItem {
                text_end: from,
                ..*item
            });
        }
        for item in items {
            push(
                &mut next,
                ScriptItem {
                    text_start: item.text_start + from,
                    text_end: item.text_end + from,
                    script: item.script,
                },
            );
        }
        if let Some(item) = last
            .checked_sub(1)
            .and_then(|last| self.scripts.get(last))
            .filter(|item| item.text_end > old_to)
        {
            push(
                &mut next,
                ScriptItem {
                    text_start: to,
                    text_end: item.text_end.wrapping_add(by),
                    script: item.script,
                },
            );
        }
        for item in &mut self.scripts[last..] {
            item.text_start = item.text_start.wrapping_add(by);
            item.text_end = item.text_end.wrapping_add(by);
        }
        // A window can meet a neighbour of its own script exactly at an edge.
        let mut range = first..last;
        if let (Some(before), Some(item)) = (first.checked_sub(1), next.first_mut())
            && self.scripts[before].script == item.script
        {
            item.text_start = self.scripts[before].text_start;
            range.start = before;
        }
        if let (Some(after), Some(item)) = (self.scripts.get(last), next.last_mut())
            && after.script == item.script
        {
            item.text_end = after.text_end;
            range.end = last + 1;
        }
        self.scripts.splice(range, next);
        Ok(false)
    }

    /// Reshapes the window of one edit inside run `run` into `probe`. `None` when the run has to
    /// be shaped whole.
    fn shape_edit(
        &mut self,
        context: &mut FlatContext<'_>,
        run: usize,
        edit: TextEdit,
        by: u32,
    ) -> Flat<Option<Spliced>> {
        let old_run = self.runs[run];
        let new_run = ShapingRun {
            text_end: old_run.text_end.wrapping_add(by),
            ..old_run
        };
        let delta = i64::from(new_run.text_end) - i64::from(old_run.text_end);
        let shaped = self.shape.runs[run];
        let (first, last) = shaped_run_glyph_range(&self.shape, shaped)?;
        let mut widen = (0, 0);
        loop {
            if !build_edit_shape_window(
                edit,
                &self.shape,
                shaped,
                old_run,
                new_run,
                widen,
                &mut self.windows,
            )? {
                return Ok(None);
            }
            let window = self.windows[0];
            let flagged = self.shape_range(
                context,
                run,
                new_run,
                window.probe_start..window.probe_end,
                true,
            )?;
            if !kern_table_flags_hold(&self.shape, first..last, flagged) {
                return Ok(None);
            }
            let fresh = RunClusters {
                shape: &self.probe,
                first: 0,
                len: self.probe.glyph_ids.len(),
                rtl: false,
            };
            let retained = RunClusters::of(&self.shape, shaped, false)?;
            let ends = edit_window_ends_hold(retained, fresh, window, old_run, delta);
            if ends == (true, true) {
                self.runs[run] = new_run;
                for later in &mut self.runs[run + 1..] {
                    later.text_start = later.text_start.wrapping_add(by);
                    later.text_end = later.text_end.wrapping_add(by);
                }
                let clusters = &self.probe.clusters;
                let glyphs = clusters.partition_point(|text| *text < window.new_start)
                    ..clusters.partition_point(|text| *text < window.new_end);
                let old = window.old_glyph_start..window.old_glyph_end;
                self.index_shaped_runs(run, old.len(), glyphs.len(), by);
                return Ok(Some((window.new_start..window.new_end, old, glyphs)));
            }
            if widen.0 + widen.1 >= WINDOW_WIDENINGS {
                return Ok(None);
            }
            widen = (widen.0 + u8::from(!ends.0), widen.1 + u8::from(!ends.1));
        }
    }

    /// Moves the shaped runs for a splice inside run `run`.
    fn index_shaped_runs(&mut self, run: usize, old: usize, new: usize, by: u32) {
        let glyphs = (new as u32).wrapping_sub(old as u32);
        let shaped = &mut self.shape.runs[run];
        shaped.text_end = shaped.text_end.wrapping_add(by);
        shaped.glyph_count = shaped.glyph_count.wrapping_add(glyphs);
        for later in &mut self.shape.runs[run + 1..] {
            later.text_start = later.text_start.wrapping_add(by);
            later.text_end = later.text_end.wrapping_add(by);
            later.glyph_start = later.glyph_start.wrapping_add(glyphs);
        }
    }

    fn shape_range(
        &mut self,
        context: &mut FlatContext<'_>,
        source: usize,
        run: ShapingRun,
        item: Range<u32>,
        restart: bool,
    ) -> Flat<Option<bool>> {
        if restart {
            self.probe.clear();
        }
        self.work.shaped_units += item.end - item.start;
        let probe = &mut self.probe;
        let mut flagged = None;
        context
            .shaper
            .with_shaped_range(
                context.font,
                &self.text,
                ShapeRunRef {
                    text_start: run.text_start,
                    text_end: run.text_end,
                    script: run.script,
                    language: None,
                    features: &[],
                    direction: 0,
                    cluster_level: 0,
                    flags: SHAPE_FLAGS,
                },
                ShapeRangeRef {
                    item_start: item.start,
                    item_end: item.end,
                    context_start: run.text_start,
                    context_end: run.text_end,
                    flags: SHAPE_FLAGS,
                },
                |shaped| {
                    flagged = shaped.kern_table_flagged();
                    probe.append(source, context.font, 0, item.start, item.end, shaped)
                },
            )
            .map_err(shaper_error)?;
        Ok(flagged)
    }

    /// Recuts the shaping runs and shapes whole the ones an edit reached.
    fn shape_runs(
        &mut self,
        context: &mut FlatContext<'_>,
        edit: TextEdit,
        by: u32,
    ) -> Flat<Spliced> {
        // Runs wholly before the script window and the edit cannot have changed.
        self.next_runs.clear();
        let mut next = core::mem::take(&mut self.next_runs);
        self.cut_runs(&mut next)?;
        let same = |old: &ShapingRun, new: &ShapingRun, by: u32| {
            old.text_start.wrapping_add(by) == new.text_start
                && old.text_end.wrapping_add(by) == new.text_end
                && old.script == new.script
        };
        let before = self
            .runs
            .iter()
            .zip(&next)
            .take_while(|(old, new)| old.text_end as usize <= edit.old_start && same(old, new, 0))
            .count();
        let after = self.runs[before..]
            .iter()
            .rev()
            .zip(next[before..].iter().rev())
            .take_while(|(old, new)| old.text_start as usize >= edit.old_end && same(old, new, by))
            .count();
        let old = before..self.runs.len() - after;
        let new = before..next.len() - after;
        self.probe.clear();
        for index in new.clone() {
            let run = next[index];
            self.shape_range(context, index, run, run.text_start..run.text_end, false)?;
        }
        let total = self.shape.glyph_ids.len();
        let glyph_at = |index: usize| {
            self.shape
                .runs
                .get(index)
                .map_or(total, |run| run.glyph_start as usize)
        };
        let glyphs = glyph_at(old.start)..glyph_at(old.end);
        let fresh = 0..self.probe.glyph_ids.len();
        let moved = (fresh.len() as u32).wrapping_sub(glyphs.len() as u32);
        for run in &mut self.shape.runs[old.end..] {
            run.text_start = run.text_start.wrapping_add(by);
            run.text_end = run.text_end.wrapping_add(by);
            run.glyph_start = run.glyph_start.wrapping_add(moved);
        }
        let base = glyphs.start as u32;
        self.shape.runs.splice(
            old,
            self.probe.runs.iter().map(|run| ShapedRun {
                glyph_start: run.glyph_start + base,
                ..*run
            }),
        );
        for (index, run) in self.shape.runs.iter_mut().enumerate() {
            run.source_run = index as u32;
        }
        let text = match (next.get(new.start), new.end.checked_sub(1)) {
            (Some(first), Some(last)) if last >= new.start => first.text_start..next[last].text_end,
            _ => edit.new_start as u32..edit.new_start as u32,
        };
        self.next_runs = core::mem::replace(&mut self.runs, next);
        Ok((text, glyphs, fresh))
    }

    /// One shaping run per script item between hard breaks, each item reaching its last
    /// grapheme's end.
    fn cut_runs(&mut self, runs: &mut Vec<ShapingRun>) -> Flat<()> {
        let mut push = |start: usize, end: usize, script: u32| -> Flat<()> {
            if start == end {
                return Ok(());
            }
            if let Some(last) = runs.last_mut()
                && last.text_end as usize == start
                && last.script == script
            {
                last.text_end = end as u32;
                return Ok(());
            }
            grow(runs, 1)?;
            runs.push(ShapingRun {
                text_start: start as u32,
                text_end: end as u32,
                script,
                direction: 0,
                bidi_level: 0,
                style: self.style,
            });
            Ok(())
        };
        let mut cursor = 0;
        for item in &self.scripts {
            let mut start = cursor;
            let bound = self.bounds.partition_point(|bound| *bound < item.text_end);
            let end = self.bounds[bound] as usize;
            cursor = end;
            for offset in start..end {
                if is_hard_unit(self.text[offset]) {
                    push(start, offset, item.script)?;
                    start = offset + 1;
                }
            }
            push(start, end, item.script)?;
        }
        Ok(())
    }

    /// Flags the graphemes of `clusters` from the window's line breaks and first units.
    fn break_opportunities(&mut self, window: crate::unicode::EditWindow, clusters: Range<usize>) {
        for cluster in clusters.clone() {
            let unit = self.text[self.bounds[cluster] as usize];
            self.flags[cluster] = u8::from(is_hard_unit(unit)) * CLUSTER_HARD_BREAK
                | u8::from(unit == 0x20) * CLUSTER_SPACE;
        }
        let mut cluster = clusters.start;
        for line_break in self.unicode.line_breaks() {
            let position = line_break.position + window.analysed_from;
            if position <= window.from {
                continue;
            }
            let (position, required) = if position >= window.to {
                (window.to, window.end_required)
            } else {
                (position, line_break.required)
            };
            while cluster < clusters.end && self.bounds[cluster + 1] < position {
                cluster += 1;
            }
            if cluster == clusters.end {
                break;
            }
            if required {
                self.flags[cluster] |= CLUSTER_REQUIRED_BREAK;
            } else if self.bounds[cluster + 1] == position {
                self.flags[cluster] |= OPPORTUNITY;
            }
            if position == window.to {
                break;
            }
        }
    }

    /// Glyph ranges, advances and break safety of rebuilt clusters from the glyph lanes.
    fn fold_glyphs(&mut self, clusters: Range<usize>, glyph_base: usize) -> Flat<()> {
        let scale = f64::from(self.style.font_size) / self.units_per_em;
        let plain = f64::from(self.style.letter_spacing + 0.0);
        let spaced = f64::from(self.style.letter_spacing + self.style.word_spacing);
        let mut glyph = glyph_base;
        let total = self.shape.glyph_ids.len();
        let mut floor = 0;
        for cluster in clusters {
            let end = self.bounds[cluster + 1];
            let first = glyph;
            let flags = self.flags[cluster] & !CLUSTER_SAFE_BEFORE;
            let mut advance = if flags & CLUSTER_HARD_BREAK != 0 {
                0.0
            } else if flags & CLUSTER_SPACE != 0 {
                spaced
            } else {
                plain
            };
            let mut unsafe_before = 0;
            while glyph < total && self.shape.clusters[glyph] < end {
                if self.shape.clusters[glyph] < floor {
                    return Err(FlatError::Unsupported(Unsupported::ClusterOrder));
                }
                floor = self.shape.clusters[glyph];
                advance += f64::from(self.shape.x_advances[glyph]).abs() * scale;
                unsafe_before |= self.shape.glyph_flags[glyph] & GLYPH_FLAG_UNSAFE_TO_BREAK;
                glyph += 1;
            }
            self.glyph_starts[cluster] = first as u32;
            self.glyph_counts[cluster] = (glyph - first) as u32;
            self.advances[cluster] = advance;
            self.advance_units[cluster] = layout_units_from_scaled(advance);
            self.flags[cluster] =
                flags | u8::from(glyph != first && unsafe_before == 0) * CLUSTER_SAFE_BEFORE;
        }
        Ok(())
    }

    fn derive_break(&mut self, cluster: usize) {
        let flags = self.flags[cluster] & !DERIVED;
        self.flags[cluster] = flags;
        if flags & OPPORTUNITY == 0 {
            return;
        }
        let safe = self
            .flags
            .get(cluster + 1)
            .is_none_or(|next| next & CLUSTER_SAFE_BEFORE != 0);
        if safe {
            self.flags[cluster] = flags | CLUSTER_ALLOWED_BREAK;
        } else {
            if lanes!(self).same_run(cluster, cluster + 1) {
                self.flags[cluster] = flags | DERIVED;
            }
        }
    }

    /// Lays out the 64-cluster blocks an edit reached. Blocks are counted from the hard line's
    /// first cluster, so an edit that changes the count moves every later cut of its line.
    fn lay_out_blocks(&mut self, change: &ClusterChange) -> Flat<Range<usize>> {
        let count = self.flags.len();
        let line_start = last_hard_break(&self.flags[..change.start]).map_or(0, |at| at + 1);
        let cut = line_start + (change.start - line_start) / LAYOUT_CHUNK * LAYOUT_CHUNK;
        let same_phase = change.end == change.old_end && !change.hard_lines;
        let line_end =
            |from: usize| first_hard_break(&self.flags[from..]).map_or(count, |at| from + at);
        let mut end = line_end(change.end.max(cut));
        if same_phase {
            // The window can reach into a later hard line, whose blocks count from its own start.
            let from = last_hard_break(&self.flags[..change.end]).map_or(0, |at| at + 1);
            end = end.min(from + (change.end - from).div_ceil(LAYOUT_CHUNK) * LAYOUT_CHUNK);
        }
        let cluster_shift = (change.end as u32).wrapping_sub(change.old_end as u32);
        let old_end = (end as u32).wrapping_sub(cluster_shift);
        let first = self
            .blocks
            .partition_point(|block| (block.cluster_start as usize) < cut);
        let last = self
            .blocks
            .partition_point(|block| block.cluster_start < old_end)
            .max(first);
        self.index.clear();
        self.work.laid_out_clusters = (end - cut) as u32;

        // Rows of later hard lines keep their values; rows of this one are rewritten.
        let glyphs = self.shape.glyph_ids.len();
        let old_glyphs = self.rows.len();
        let kept = glyphs - self.glyph_at(end);
        let head = self.glyph_at(end);
        for lane in self.rows.lanes_mut() {
            if kept == 0 {
                grow(lane, glyphs.saturating_sub(old_glyphs))?;
                lane.resize(glyphs, 0.0);
            } else {
                let start = self.glyph_starts.get(cut).map_or(head, |at| *at as usize);
                regap(lane, start, old_glyphs - kept - start, head - start)?;
            }
        }
        let spans = [ScaleSpan {
            glyph_end: glyphs as u32,
            scale: f64::from(self.style.font_size) / self.units_per_em,
            baseline_shift: f64::from(self.style.baseline_shift),
        }];
        let mut cluster_start = cut;
        while cluster_start < end {
            if self.flags[cluster_start] & CLUSTER_HARD_BREAK != 0 {
                self.index.cluster_blocks.push(u32::MAX);
                self.index.cluster_prefixes.push(0.0);
                cluster_start += 1;
                continue;
            }
            let cluster_end = first_hard_break(&self.flags[cluster_start..end])
                .map_or(end, |at| cluster_start + at);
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
                    spans: &spans,
                    clusters: ClusterLanes {
                        glyph_starts: &self.glyph_starts,
                        glyph_counts: &self.glyph_counts,
                        flags: &self.flags,
                        detached_mask: CLUSTER_HARD_BREAK,
                        end: ClusterEnd::Resync(&self.advances),
                    },
                    cluster_start,
                    cluster_end,
                    reverse: false,
                    cut: LAYOUT_CUT,
                },
            )
            .map_err(|_| EngineError::InvalidRequest)?;
            cluster_start = cluster_end;
        }
        self.prefixes[cut..end].copy_from_slice(&self.index.cluster_prefixes);
        for block in &mut self.blocks[last..] {
            block.cluster_start = block.cluster_start.wrapping_add(cluster_shift);
        }
        regap(
            &mut self.blocks,
            first,
            last - first,
            self.index.blocks.len(),
        )?;
        let mut open = u32::MAX;
        for (offset, block) in self.index.cluster_blocks.iter().enumerate() {
            if *block != open && *block != u32::MAX {
                let source = &self.index.blocks[*block as usize];
                self.blocks[first + *block as usize] = Block {
                    cluster_start: (cut + offset) as u32,
                    anchor_inline: source.anchor_inline,
                    anchor_block: source.anchor_block,
                };
            }
            open = *block;
        }
        Ok(cut..end)
    }

    /// Refits lines from line `line` until a line starts where an old line past the edit did.
    /// Returns the cluster the refit stopped at.
    fn fit_lines(
        &mut self,
        context: &mut FlatContext<'_>,
        mut line: usize,
        old_changed_end: usize,
        delta: u32,
    ) -> Flat<usize> {
        let count = self.flags.len();
        let mut old = line;
        let mut cursor = if count == 0 {
            LineCursor::empty_paragraph()
        } else {
            LineCursor::at_cluster(
                self.lines
                    .get(line)
                    .map_or(0, |line| line.cluster_start as usize),
            )
        };
        let mut corrections = Pricing {
            lanes: lanes!(self),
            islands: &mut self.islands,
            context,
            shaped_units: &mut self.work.shaped_units,
        };
        if self.wrap == WRAP_WORD {
            cursor.start_correction = corrections.right(cursor.cluster())?;
        }
        self.fitted.clear();
        grow(&mut self.fitted, LINE_BATCH)?;
        let mut settled = count;
        while !cursor.is_complete(count) {
            let fitted = layout_next_line_integer_facts(
                &ClusterLineFacts {
                    starts: &self.bounds[..count],
                    ends: &self.bounds[1..],
                    advance_units: &self.advance_units,
                    flags: &self.flags,
                    chunk_advance_sums: &[],
                    chunk_auxiliary_sums: &[],
                    chunk_flags_or: &[],
                    word_breaks: &[],
                },
                &mut cursor,
                Some(self.width_units),
                self.wrap,
                0.0,
                &mut corrections,
            )?;
            let Some(fitted) = fitted else { break };
            self.work.fitted_lines += 1;
            self.fitted.push(FlatLine {
                cluster_start: fitted.cluster_start,
                cluster_end: fitted.cluster_end,
                hard_break: fitted.hard_break,
                advance: fitted.advance,
                hung_advance: fitted.hung_advance,
                ..FlatLine::default()
            });
            let at = cursor.cluster();
            while self
                .lines
                .get(old)
                .is_some_and(|line| (line.cluster_start.wrapping_add(delta) as i32) < at as i32)
            {
                old += 1;
            }
            if at < count
                && self.lines.get(old).is_some_and(|line| {
                    line.cluster_start as usize >= old_changed_end
                        && line.cluster_start.wrapping_add(delta) as usize == at
                })
            {
                settled = at;
                break;
            }
            if self.fitted.len() == LINE_BATCH {
                splice(&mut self.lines, line..old, &self.fitted)?;
                line += LINE_BATCH;
                old = line;
                self.fitted.clear();
            }
        }
        if settled == count {
            old = self.lines.len();
        }
        splice(&mut self.lines, line..old, &self.fitted)?;
        if delta != 0 {
            for later in &mut self.lines[line + self.fitted.len()..] {
                later.cluster_start = later.cluster_start.wrapping_add(delta);
                later.cluster_end = later.cluster_end.wrapping_add(delta);
            }
        }
        Ok(settled)
    }

    /// Rewrites the placement segments of lines `from..end`. Returns the first line that names
    /// other glyphs, or the same ones at other segment indices, than before.
    fn place(
        &mut self,
        context: &mut FlatContext<'_>,
        from: usize,
        end: usize,
    ) -> Flat<Option<usize>> {
        let start_of = |lines: &[FlatLine], line: usize, all: usize| {
            lines
                .get(line)
                .map_or(all, |line| line.segment_start as usize)
        };
        // Lines after the first are replaced by a refit, so only the ones around are asked.
        let write = match from.checked_sub(1) {
            Some(previous) => {
                let previous = self.lines[previous];
                previous.segment_start as usize + previous.segment_count as usize
            }
            None => 0,
        };
        let old_limit = start_of(
            if end == self.lines.len() {
                &[]
            } else {
                &self.lines
            },
            end,
            self.segments.len(),
        );
        let mut writer = SegmentWriter {
            segments: &mut self.segments,
            placements: &mut self.placements,
            record_ends: &mut self.record_ends,
            write,
            limit: old_limit,
            dirty: usize::MAX..0,
            moved: false,
        };
        let mut moved = None;
        // `block_start` is a repeated sum, so a line's position is the bits the flow gives it.
        let mut top = 0.0_f64;
        for _ in 0..from {
            top += self.line_height;
        }
        let first = self
            .lines
            .get(from)
            .map_or(0, |line| line.cluster_start as usize);
        let mut block = self
            .blocks
            .partition_point(|block| (block.cluster_start as usize) < first);
        for line in from..end {
            let current = self.lines[line];
            let baseline = top + self.line_above;
            let (start, stop) = (current.cluster_start as usize, current.cluster_end as usize);
            let segment_start = writer.write;
            let lanes = lanes!(self);
            let Edges { lead, tail } =
                self.islands
                    .edges(context, lanes, (start, stop), &mut self.work.shaped_units)?;
            let mut cursor = 0.0_f64;
            let mut body = start..stop;
            if let Some((island, end)) = lead {
                cursor = self
                    .islands
                    .draw(lanes, island, cursor, baseline, &mut writer)?;
                body.start = end;
            }
            if let Some((_, start)) = tail {
                body.end = start;
            }
            while self
                .blocks
                .get(block)
                .is_some_and(|next| (next.cluster_start as usize) < body.start)
            {
                block += 1;
            }
            let visible = stop - usize::from(current.hard_break && stop > start);
            let spaces = self.flags[start..visible]
                .iter()
                .rev()
                .take_while(|flags| **flags & CLUSTER_SPACE != 0)
                .count();
            let hanging = visible - spaces;
            let mut open: Option<(usize, [f32; 2])> = None;
            let mut close = |open: &mut Option<(usize, [f32; 2])>, glyph: usize| -> Flat<()> {
                match open.take() {
                    Some((start, placement)) => writer.push(
                        Segment {
                            glyph_start: start as u32,
                            glyph_count: (glyph - start) as u32,
                        },
                        placement,
                    ),
                    None => Ok(()),
                }
            };
            for cluster in body.clone() {
                let flags = self.flags[cluster];
                if self
                    .blocks
                    .get(block)
                    .is_some_and(|next| next.cluster_start as usize == cluster)
                {
                    block += 1;
                    close(&mut open, self.glyph_starts[cluster] as usize)?;
                }
                if flags & CLUSTER_HARD_BREAK != 0 {
                    close(&mut open, self.glyph_starts[cluster] as usize)?;
                    continue;
                }
                if cluster == hanging {
                    // The spaces that hang are placed on their own, at a pen that can round apart.
                    let inline = (cursor - self.prefixes[cluster]
                        + self.blocks[block - 1].anchor_inline)
                        as f32;
                    if open.is_some_and(|(_, [at, _])| at.to_bits() != inline.to_bits()) {
                        close(&mut open, self.glyph_starts[cluster] as usize)?;
                    }
                }
                if open.is_none() {
                    let at = &self.blocks[block - 1];
                    open = Some((
                        self.glyph_starts[cluster] as usize,
                        [
                            (cursor - self.prefixes[cluster] + at.anchor_inline) as f32,
                            (baseline + at.anchor_block) as f32,
                        ],
                    ));
                }
                cursor += self.advances[cluster];
                if !self.dense && flags & ANY_BREAK != 0 {
                    close(
                        &mut open,
                        (self.glyph_starts[cluster] + self.glyph_counts[cluster]) as usize,
                    )?;
                }
            }
            if let Some(last) = body.clone().last() {
                close(
                    &mut open,
                    (self.glyph_starts[last] + self.glyph_counts[last]) as usize,
                )?;
            }
            if let Some((island, _)) = tail {
                self.islands
                    .draw(lanes, island, cursor, baseline, &mut writer)?;
            }
            if writer.moved && moved.is_none() {
                moved = Some(line);
            }
            let written = &mut self.lines[line];
            written.segment_start = segment_start as u32;
            written.segment_count = (writer.write - segment_start) as u32;
            top += self.line_height;
        }
        let SegmentWriter {
            write,
            limit,
            mut dirty,
            ..
        } = writer;
        regap(&mut self.segments, write, limit - write, 0)?;
        regap(&mut self.placements, write, limit - write, 0)?;
        regap(&mut self.record_ends, write, limit - write, 0)?;
        if write != old_limit {
            // Every later segment has another index, and its records another slot.
            moved = moved.or(Some(end));
            dirty = dirty.start.min(write.min(old_limit))..self.placements.len();
            let by = (write as u32).wrapping_sub(old_limit as u32);
            for later in &mut self.lines[end..] {
                later.segment_start = later.segment_start.wrapping_add(by);
            }
        }
        self.dirty.placements = if dirty.start < dirty.end {
            dirty.start as u32..dirty.end as u32
        } else {
            0..0
        };
        self.slots_moved = write != old_limit;
        Ok(moved)
    }

    /// Fills the codec's columns for the drawn glyphs of lines `from..end` and executes it over
    /// them, and over the lines after them while their records are not where they were.
    fn gather(&mut self, context: &FlatContext<'_>, from: usize, end: usize) -> Flat<()> {
        let binding = context.binding;
        let strike = binding
            .strike_for(self.style.font_size, self.style.raster_pixel_ratio)
            .ok_or(EngineError::InvalidRequest)?;
        let program = context
            .codec
            .program(
                context.capability_set,
                binding.technique(),
                binding.program_variant(),
            )
            .ok_or(EngineError::InvalidRequest)?;
        let f32_count = usize::from(program.f32_input_count);
        let u32_count = usize::from(program.u32_input_count);
        while self.columns_f32.len() < f32_count {
            self.columns_f32.push(alloc::vec![0.0; RECORD_BATCH]);
        }
        while self.columns_u32.len() < u32_count {
            self.columns_u32.push(alloc::vec![0; RECORD_BATCH]);
        }
        while self.buffers.len() < program.buffers.len() {
            self.buffers.push(Vec::new());
        }
        let first_segment = self
            .lines
            .get(from)
            .map_or(self.segments.len(), |line| line.segment_start as usize);
        let mut record = first_segment
            .checked_sub(1)
            .map_or(0, |segment| self.record_ends[segment] as usize);
        let first_record = record;
        let end = if self.slots_moved {
            self.lines.len()
        } else {
            end
        };
        let sources_of = |island: bool| {
            if island {
                (
                    &self.islands.rows,
                    &self.islands.shape.glyph_ids,
                    &self.islands.drawn,
                )
            } else {
                (&self.rows, &self.shape.glyph_ids, &self.drawn)
            }
        };
        let mut batch = Batch::default();
        let mut execute = |batch: &mut Batch, record: usize| -> Flat<()> {
            let length = batch.length;
            if length == 0 {
                return Ok(());
            }
            batch.close();
            for piece in 0..batch.piece_count {
                let (range, island) = batch.piece(piece);
                let (rows, glyph_ids, _) = sources_of(island);
                let lanes = GatherLanes {
                    rows,
                    glyph_ids,
                    sources: &batch.sources[range.clone()],
                    slots: &batch.slots[range.clone()],
                    binding,
                    strike_base: strike as usize * binding.glyph_count() as usize,
                    resource: self.resource.unwrap_or(0) as usize,
                    style: &self.style,
                };
                let (f32_inputs, u32_inputs) = program.inputs.split_at(f32_count);
                for (source, column) in f32_inputs.iter().zip(&mut self.columns_f32) {
                    lanes.f32s(*source, &mut column[range.clone()])?;
                }
                for (source, column) in u32_inputs.iter().zip(&mut self.columns_u32) {
                    lanes.u32s(*source, &mut column[range.clone()])?;
                }
            }
            let mut f32_fields: [&[f32]; 32] = [&[]; 32];
            let mut u32_fields: [&[u32]; 32] = [&[]; 32];
            for (field, column) in f32_fields.iter_mut().zip(&self.columns_f32[..f32_count]) {
                *field = &column[..length];
            }
            for (field, column) in u32_fields.iter_mut().zip(&self.columns_u32[..u32_count]) {
                *field = &column[..length];
            }
            let mut outputs: Vec<PhysicalBufferMut<'_>> = Vec::new();
            grow(&mut outputs, program.buffers.len())?;
            for (bytes, schema) in self.buffers.iter_mut().zip(&program.buffers) {
                let needed = (record + length) * schema.stride();
                if bytes.len() < needed {
                    grow(bytes, needed - bytes.len())?;
                    bytes.resize(needed, 0);
                }
                outputs.push(PhysicalBufferMut {
                    schema: *schema,
                    bytes,
                });
            }
            context
                .codec
                .execute(
                    context.capability_set,
                    binding.technique(),
                    binding.program_variant(),
                    SemanticInputBatch {
                        f32_fields: &f32_fields[..f32_count],
                        u32_fields: &u32_fields[..u32_count],
                        record_count: length,
                    },
                    record,
                    &mut outputs,
                )
                .map_err(|_| EngineError::InvalidRequest)?;
            *batch = Batch::default();
            Ok(())
        };
        let mut finished = true;
        let mut shifted = false;
        for (at, line) in self.lines.iter().enumerate().skip(from) {
            if at >= end && !shifted {
                finished = false;
                break;
            }
            let segments = line.segment_start as usize
                ..line.segment_start as usize + line.segment_count as usize;
            for slot in segments {
                let segment = self.segments[slot];
                let island = segment.glyph_start & ISLAND_GLYPH != 0;
                let mut glyph = (segment.glyph_start & !ISLAND_GLYPH) as usize;
                let stop = glyph + segment.glyph_count as usize;
                let drawn = sources_of(island).2;
                while glyph < stop {
                    if batch.length == RECORD_BATCH {
                        execute(&mut batch, record)?;
                        record += RECORD_BATCH;
                    }
                    batch.open(island);
                    let take = (stop - glyph).min(RECORD_BATCH - batch.length);
                    for drawn in &drawn[glyph..glyph + take] {
                        batch.sources[batch.length] = glyph as u32;
                        batch.slots[batch.length] = slot as u32;
                        batch.length += usize::from(*drawn);
                        glyph += 1;
                        // `take` leaves room for every glyph, so the index stays inside.
                        if batch.length == RECORD_BATCH {
                            break;
                        }
                    }
                }
                let record_end = (record + batch.length) as u32;
                shifted = core::mem::replace(&mut self.record_ends[slot], record_end) != record_end;
            }
        }
        let length = batch.length;
        execute(&mut batch, record)?;
        record += length;
        self.work.gathered_records = (record - first_record) as u32;
        self.dirty.records = first_record as u32..record as u32;
        if finished {
            self.record_count = record as u32;
        }
        Ok(())
    }

    /// The codec inputs of every record, for the comparison with a cold gather.
    #[cfg(feature = "oracle")]
    pub fn semantic_f32(&self, context: &FlatContext<'_>, field: u8) -> Flat<Vec<f32>> {
        let mut out = Vec::new();
        for segment in &self.segments {
            let island = segment.glyph_start & ISLAND_GLYPH != 0;
            let start = segment.glyph_start & !ISLAND_GLYPH;
            let (rows, glyph_ids, drawn) = if island {
                (
                    &self.islands.rows,
                    &self.islands.shape.glyph_ids,
                    &self.islands.drawn,
                )
            } else {
                (&self.rows, &self.shape.glyph_ids, &self.drawn)
            };
            let sources: Vec<u32> = (start..start + segment.glyph_count)
                .filter(|glyph| drawn[*glyph as usize])
                .collect();
            let at = out.len();
            out.resize(at + sources.len(), 0.0);
            GatherLanes {
                rows,
                glyph_ids,
                sources: &sources,
                slots: &[],
                binding: context.binding,
                strike_base: 0,
                resource: 0,
                style: &self.style,
            }
            .f32s(InputSource::semantic(field), &mut out[at..])?;
        }
        Ok(out)
    }

    /// Where each record's placement puts it.
    #[cfg(feature = "oracle")]
    pub fn drawn_placements(&self) -> Vec<[f32; 2]> {
        let mut out = Vec::new();
        for (segment, placement) in self.segments.iter().zip(&self.placements) {
            let start = (segment.glyph_start & !ISLAND_GLYPH) as usize;
            let drawn = if segment.glyph_start & ISLAND_GLYPH != 0 {
                &self.islands.drawn
            } else {
                &self.drawn
            };
            let count = drawn[start..start + segment.glyph_count as usize]
                .iter()
                .filter(|drawn| **drawn)
                .count();
            out.resize(out.len() + count, *placement);
        }
        out
    }
}

/// Records waiting for the codec, in stretches that read the same glyph lanes.
struct Batch {
    sources: [u32; RECORD_BATCH],
    slots: [u32; RECORD_BATCH],
    length: usize,
    /// Where each stretch ends and whether it reads the islands' lanes.
    pieces: [(u32, bool); RECORD_BATCH + 1],
    piece_count: usize,
    island: bool,
}

impl Default for Batch {
    fn default() -> Self {
        Self {
            sources: [0; RECORD_BATCH],
            slots: [0; RECORD_BATCH],
            length: 0,
            pieces: [(0, false); RECORD_BATCH + 1],
            piece_count: 0,
            island: false,
        }
    }
}

impl Batch {
    fn open(&mut self, island: bool) {
        if island != self.island {
            self.close();
            self.island = island;
        }
    }

    fn close(&mut self) {
        let start = self
            .piece_count
            .checked_sub(1)
            .map_or(0, |last| self.pieces[last].0 as usize);
        if start < self.length {
            self.pieces[self.piece_count] = (self.length as u32, self.island);
            self.piece_count += 1;
        }
    }

    fn piece(&self, index: usize) -> (Range<usize>, bool) {
        let start = index
            .checked_sub(1)
            .map_or(0, |last| self.pieces[last].0 as usize);
        let (end, island) = self.pieces[index];
        (start..end as usize, island)
    }
}

/// The new text of a shaped window, the glyphs it replaces and its glyphs in `probe`.
type Spliced = (Range<u32>, Range<usize>, Range<usize>);

fn resources_of<'a>(style: &ResolvedStyle, context: &FlatContext<'a>) -> Flat<&'a [u32]> {
    context
        .binding
        .strike_for(style.font_size, style.raster_pixel_ratio)
        .and_then(|strike| context.binding.strike_resource_indices(strike))
        .ok_or(FlatError::Engine(EngineError::InvalidRequest))
}

fn first_hard_break(flags: &[u8]) -> Option<usize> {
    let mut base = 0;
    for chunk in flags.chunks(LAYOUT_CHUNK) {
        if chunk.iter().fold(0, |any, flags| any | flags) & CLUSTER_HARD_BREAK != 0 {
            return chunk
                .iter()
                .position(|flags| flags & CLUSTER_HARD_BREAK != 0)
                .map(|at| base + at);
        }
        base += chunk.len();
    }
    None
}

fn last_hard_break(flags: &[u8]) -> Option<usize> {
    let mut end = flags.len();
    for chunk in flags.rchunks(LAYOUT_CHUNK) {
        if chunk.iter().fold(0, |any, flags| any | flags) & CLUSTER_HARD_BREAK != 0 {
            return chunk
                .iter()
                .rposition(|flags| flags & CLUSTER_HARD_BREAK != 0)
                .map(|at| end - chunk.len() + at);
        }
        end -= chunk.len();
    }
    None
}

struct GatherLanes<'a> {
    rows: &'a RowLanes,
    glyph_ids: &'a [u16],
    sources: &'a [u32],
    slots: &'a [u32],
    binding: &'a FontRenderBinding,
    strike_base: usize,
    resource: usize,
    style: &'a ResolvedStyle,
}

impl GatherLanes<'_> {
    fn lane<T: Copy>(&self, lane: &[T], out: &mut [T]) {
        // Drawn glyphs are mostly consecutive, so whole batches are often one copy.
        let first = self.sources.first().map_or(0, |first| *first as usize);
        let last = self.sources.last().map_or(0, |last| *last as usize);
        if last - first + 1 == self.sources.len() {
            out.copy_from_slice(&lane[first..=last]);
            return;
        }
        for (out, source) in out.iter_mut().zip(self.sources) {
            *out = lane[*source as usize];
        }
    }

    fn table<T: Copy>(&self, table: Option<&[T]>, base: usize, out: &mut [T]) -> Flat<()> {
        let table = table
            .and_then(|table| table.get(base..))
            .ok_or(EngineError::InvalidRequest)?;
        for (out, source) in out.iter_mut().zip(self.sources) {
            *out = *table
                .get(usize::from(self.glyph_ids[*source as usize]))
                .ok_or(EngineError::InvalidRequest)?;
        }
        Ok(())
    }

    fn f32s(&self, source: InputSource, out: &mut [f32]) -> Flat<()> {
        let field = source.field;
        match source.scope {
            InputScope::Glyph => return self.table(self.binding.glyph_f32().field(field), 0, out),
            InputScope::Strike => {
                return self.table(
                    self.binding.strike_f32().field(field),
                    self.strike_base,
                    out,
                );
            }
            InputScope::Resource => {
                let value = self
                    .binding
                    .resource_f32()
                    .field(field)
                    .and_then(|table| table.get(self.resource))
                    .ok_or(EngineError::InvalidRequest)?;
                out.fill(*value);
                return Ok(());
            }
            InputScope::Semantic => {}
        }
        let foreground = self.style.foreground_rgba;
        let linear =
            |at: u32| f32::from_bits(SRGB8_TO_LINEAR_BITS[((foreground >> at) & 0xff) as usize]);
        match field {
            SEMANTIC_F32_INLINE_START => self.lane(&self.rows.ink_inline_start, out),
            SEMANTIC_F32_BLOCK_START => self.lane(&self.rows.ink_block_start, out),
            SEMANTIC_F32_INLINE_EXTENT => self.lane(&self.rows.ink_inline_extent, out),
            SEMANTIC_F32_BLOCK_EXTENT => self.lane(&self.rows.ink_block_extent, out),
            SEMANTIC_F32_INLINE_ORIGIN => self.lane(&self.rows.inline_origin, out),
            SEMANTIC_F32_BLOCK_ORIGIN => self.lane(&self.rows.block_origin, out),
            SEMANTIC_F32_FONT_SIZE => out.fill(self.style.font_size),
            SEMANTIC_F32_RASTER_PIXEL_RATIO => out.fill(self.style.raster_pixel_ratio),
            SEMANTIC_F32_INVERSE_FONT_SIZE => out.fill(1.0 / self.style.font_size),
            SEMANTIC_F32_FOREGROUND_RED => out.fill(linear(0)),
            SEMANTIC_F32_FOREGROUND_GREEN => out.fill(linear(8)),
            SEMANTIC_F32_FOREGROUND_BLUE => out.fill(linear(16)),
            SEMANTIC_F32_FOREGROUND_ALPHA => {
                out.fill((f64::from(foreground >> 24) / 255.0) as f32);
            }
            // The slice carries no text effects.
            _ => out.fill(0.0),
        }
        Ok(())
    }

    fn u32s(&self, source: InputSource, out: &mut [u32]) -> Flat<()> {
        let field = source.field;
        match source.scope {
            InputScope::Glyph => return self.table(self.binding.glyph_u32().field(field), 0, out),
            InputScope::Strike => {
                return self.table(
                    self.binding.strike_u32().field(field),
                    self.strike_base,
                    out,
                );
            }
            InputScope::Resource => {
                let value = self
                    .binding
                    .resource_u32()
                    .field(field)
                    .and_then(|table| table.get(self.resource))
                    .ok_or(EngineError::InvalidRequest)?;
                out.fill(*value);
                return Ok(());
            }
            InputScope::Semantic => {}
        }
        match field {
            SEMANTIC_U32_FOREGROUND_RGBA => out.fill(self.style.foreground_rgba),
            SEMANTIC_U32_PLACEMENT_SLOT => out.copy_from_slice(self.slots),
            // Identities are positions here: nothing outlives the text they index.
            SEMANTIC_U32_CLUSTER_ID | SEMANTIC_U32_STABLE_GLYPH_ID | SEMANTIC_U32_GLYPH_INDEX => {
                out.copy_from_slice(self.sources);
            }
            _ => out.fill(0),
        }
        Ok(())
    }
}
