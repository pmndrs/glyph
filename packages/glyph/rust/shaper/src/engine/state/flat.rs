//! A paragraph as flat integer-indexed lanes, edited in place.
//!
//! There is one current state. An edit splices the lanes at its window, rewrites what its result
//! can reach, and reports the output it wrote as spans; nothing keeps the state before it.
//! Positions, breaks and instance fields are the bits a cold layout of the same text produces.
//!
//! A record says where its glyph is from the start of its segment, a word, and which placement slot
//! holds that start. Neither depends on the text before it, and records keep slack between them, so
//! an edit rewrites the words it reached and moves the rest through the placement lane at most.
//! Slack is zeros: a record of zeros has no extent, and a renderer may draw it.
//!
//! Glyphs lie in text order whichever way they were shaped, and a segment of right-to-left ones
//! is drawn from its last to its first.
//!
//! Scope: one horizontal column, start aligned. Anything
//! else is refused as `FlatError::Unsupported`. A refusal can arrive after the lanes moved, so the
//! paragraph is then invalid until `set_text`: the text is the source and the rest is derived.

use alloc::vec::Vec;
use core::ops::Range;

use super::*;
use crate::{
    engine::{
        cluster_state::{
            CLUSTER_HARD_BREAK, CLUSTER_REQUIRED_BREAK, CLUSTER_SAFE_BEFORE, ISLAND_CAP,
        },
        codec::{
            InputScope, InputSource, PhysicalBufferMut, ProgramDescriptor, SemanticInputBatch,
        },
        codec_gather::SRGB8_TO_LINEAR_BITS,
        flow_composition::{inline_line_extents, styled_line_extents},
        font_binding::{FontResource, MISSING_RESOURCE_INDEX},
        frame::*,
        layout_units::layout_units_from_scaled,
        line_composition::{ClusterLineFacts, LineCursor, layout_next_line_integer_facts},
        positioning::apply_opacity,
        shaping_state::{GLYPH_FLAG_UNSAFE_TO_BREAK, forced_level},
        style_state::ResolvedStyle,
    },
    unicode::ScriptItem,
};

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
            styles: &$paragraph.styles,
            fonts: &$paragraph.fonts,
        }
    };
}

mod decorations;
mod draws;
mod fonts;
mod islands;
mod levels;
mod names;
mod publisher;
mod stand_in;
mod styles;
pub use decorations::DecorationRow;
use decorations::{Decorations, Part};
pub use draws::FlatDraw;
use fonts::{Fonts, Run, font_at, stretch_end, stretch_of, stretch_start};
use islands::{Edges, Islands, Lanes, Pricing};
use levels::{Levels, VisualRun};
use names::{Kept, Names};
pub use publisher::FlatPublisher;
#[cfg_attr(not(target_arch = "wasm32"), expect(unused_imports))]
pub(crate) use stand_in::StandIn;
pub use styles::FlatStyles;
use styles::{Restyle, Styles, join};

/// UAX #14 offers an optional break after this cluster. Kept so that a change to the next
/// cluster's shaping can re-derive this one's break without the break lane.
const OPPORTUNITY: u8 = 1 << 7;
const DERIVED: u8 = CLUSTER_ALLOWED_BREAK | CLUSTER_BREAK_CORRECTION;
/// Fitted lines held before they replace the lines they supersede.
const LINE_BATCH: usize = 128;
/// Records gathered per codec execution.
const RECORD_BATCH: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unsupported {
    ClusterOrder,
    /// A layout setting this engine does not have yet, by its public name.
    Setting(&'static str),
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
    pub font_stack: u32,
    pub font_size: f32,
    pub line_height: f32,
    pub letter_spacing: f32,
    pub word_spacing: f32,
    pub raster_pixel_ratio: f32,
    pub foreground_rgba: u32,
    pub width: f32,
    pub wrap: u8,
    /// Of the paragraph: 0 takes it from the text, 1 is left to right and 2 right to left.
    pub direction: u8,
}

/// What the paragraph borrows from the engine for one call.
pub struct FlatContext<'a> {
    pub(crate) shaper: &'a mut ShaperRegistry,
    pub(super) bindings: &'a [RegisteredFontBinding],
    pub(super) stacks: &'a [RegisteredFontStack],
    pub(crate) codec: &'a ValidatedCodec,
    pub(crate) capability_set: CapabilitySetId,
    next_id: &'a core::cell::Cell<u32>,
}

impl TextEngine {
    pub fn flat_context<'a>(
        &'a self,
        shaper: &'a mut ShaperRegistry,
        codec: u32,
        capability_set: u32,
    ) -> Option<FlatContext<'a>> {
        Some(FlatContext {
            shaper,
            bindings: &self.font_bindings,
            stacks: &self.font_stacks,
            codec: self.codecs.get(&codec)?,
            capability_set: CapabilitySetId(capability_set),
            next_id: &self.next_flat_id,
        })
    }

    /// The styles a paragraph of this engine holds.
    pub fn flat_styles(&self, paragraph: u32) -> Option<FlatStyles> {
        let mut planners = self.planners.values();
        let paragraph = planners.find_map(|planner| planner.paragraph(paragraph))?;
        let styles = paragraph.state.styles.committed();
        Some(FlatStyles::new(&styles.arena, styles.resolved.segments()))
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct FlatLine {
    pub cluster_start: u32,
    pub cluster_end: u32,
    pub hard_break: bool,
    pub advance: f64,
    pub hung_advance: f64,
    /// Where it starts along the block axis, its baseline from there, and its extent.
    pub top: f64,
    pub above: f64,
    pub height: f64,
    /// The line's placement segments.
    segment_start: u32,
    segment_count: u32,
    /// How many rectangles decorate it.
    decorations: u32,
}

impl FlatLine {
    fn segments(&self) -> Range<usize> {
        let start = self.segment_start as usize;
        start..start + self.segment_count as usize
    }
}

/// Set on a segment's first glyph when its glyphs are an island's.
const ISLAND_GLYPH: u32 = 1 << 31;
/// Set on a segment's first glyph when it is drawn from its last glyph to its first.
const REVERSED_GLYPH: u32 = 1 << 30;

/// Consecutive glyphs drawn from one origin.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Segment {
    glyph_start: u32,
    glyph_count: u32,
    /// Its row of the placement lane.
    slot: u32,
    /// Its records, one per drawn glyph.
    record_start: u32,
    record_count: u32,
    font: u16,
    /// Of its font, what every record reads, `NO_RESOURCE` without records or `SEVERAL`.
    resource: u32,
}

const NO_INK: [f32; 4] = [
    f32::INFINITY,
    f32::INFINITY,
    f32::NEG_INFINITY,
    f32::NEG_INFINITY,
];
const NO_RESOURCE: u32 = MISSING_RESOURCE_INDEX;
const SEVERAL: u32 = NO_RESOURCE - 1;

/// The instance buffers of one codec program. Every table has the rows of the paragraph's
/// records, and in the rows of the ones another program draws it is zero.
#[derive(Clone, Debug)]
pub struct FlatTable {
    pub technique: u32,
    pub program_variant: u16,
    /// Bytes of one row of each buffer.
    pub strides: Vec<usize>,
    /// The fewest rows a buffer has.
    least: usize,
    pub buffers: Vec<Vec<u8>>,
}

/// The slot of a segment that has none yet, or whose slot a new segment took over.
const NO_SLOT: u32 = u32::MAX;
/// The record start of a segment whose records are still to be written.
const UNWRITTEN: u32 = u32::MAX;
/// The level of a run whose style changed under it.
const STALE: u8 = u8::MAX;
/// Records are laid out in pages that start with an eighth of their room left.
const RECORD_PAGE: u32 = 128;
const RECORD_FILL: u32 = 112;
/// The most clusters one segment holds. Its glyphs stay near its origin, where `f32` is exact
/// enough, even in a text without spaces.
const SEGMENT_CAP: usize = 64;

impl Segment {
    fn record_end(&self) -> u32 {
        self.record_start + self.record_count
    }

    /// Its first glyph in text order.
    fn first_glyph(&self) -> u32 {
        self.glyph_start & !(ISLAND_GLYPH | REVERSED_GLYPH)
    }

    fn glyphs(&self) -> Range<usize> {
        let start = self.first_glyph() as usize;
        start..start + self.glyph_count as usize
    }

    fn is_island(&self) -> bool {
        self.glyph_start & ISLAND_GLYPH != 0
    }

    fn is_reversed(&self) -> bool {
        self.glyph_start & REVERSED_GLYPH != 0
    }

    /// Its glyphs in drawing order.
    fn drawn(&self) -> impl Iterator<Item = usize> + use<> {
        let (glyphs, reversed) = (self.glyphs(), self.is_reversed());
        (0..glyphs.len()).map(move |index| {
            if reversed {
                glyphs.end - 1 - index
            } else {
                glyphs.start + index
            }
        })
    }
}

/// Rows a call wrote, as bits over pages of 16.
#[derive(Clone, Debug, Default)]
pub struct Dirty(Vec<u64>);

impl Dirty {
    const PAGE: u32 = 16;

    fn mark(&mut self, rows: Range<u32>) {
        if rows.is_empty() {
            return;
        }
        let pages = rows.start / Self::PAGE..rows.end.div_ceil(Self::PAGE);
        let words = pages.end.div_ceil(64) as usize;
        if self.0.len() < words {
            self.0.resize(words, 0);
        }
        for page in pages {
            self.0[page as usize / 64] |= 1 << (page % 64);
        }
    }

    /// Maximal runs of written pages, clipped to `rows` rows.
    pub fn spans(&self, rows: u32) -> impl Iterator<Item = Range<u32>> + '_ {
        let set = |page: u32| {
            self.0
                .get(page as usize / 64)
                .is_some_and(|word| word >> (page % 64) & 1 != 0)
        };
        let mut page = 0;
        let pages = rows.div_ceil(Self::PAGE);
        core::iter::from_fn(move || {
            while page < pages && !set(page) {
                page += if self.0.get(page as usize / 64).is_none_or(|word| *word == 0) {
                    64 - page % 64
                } else {
                    1
                };
            }
            let start = page;
            while page < pages && set(page) {
                page += 1;
            }
            (start < page).then(|| start * Self::PAGE..(page * Self::PAGE).min(rows))
        })
    }
}

/// What was written since `clear_dirty`, and a renderer has to read again.
#[derive(Clone, Debug, Default)]
pub struct FlatDirty {
    /// Records of every instance buffer.
    pub records: Dirty,
    /// Rows of the placement lane.
    pub placements: Dirty,
    /// Rows of the decoration table.
    pub decorations: Dirty,
}

/// What the host says of a paragraph beyond its text and styles, the same for all of its glyphs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct FlatOwner {
    /// What a draw names if the program draws transforms apart.
    pub paragraph_id: u32,
    /// What a record names.
    pub transform_index: u32,
    pub region_id: u32,
    pub flow_thread_id: u32,
    pub clip_id: u32,
}

/// Sizes of the work the last call did, for the measurement.
#[derive(Clone, Copy, Debug, Default)]
pub struct FlatWork {
    pub shaped_units: u32,
    pub fitted_lines: u32,
    pub placed_clusters: u32,
    pub gathered_records: u32,
}

/// Clusters an edit rebuilt, and the glyphs they own.
struct ClusterChange {
    start: usize,
    end: usize,
    old_end: usize,
    glyph_start: u32,
    glyph_end: u32,
    /// `glyph_end` before the edit.
    old_glyph_end: u32,
}

#[derive(Default)]
pub struct FlatParagraph {
    styles: Styles,
    wrap: u8,
    width: f64,
    width_units: i64,
    fonts: Fonts,
    valid: bool,

    text: Vec<u16>,
    scripts: Vec<ScriptItem>,
    /// One per piece of the text that one font shapes; `shape.runs` are the same ones.
    runs: Vec<Run>,
    levels: Levels,
    /// Whether no run is right to left and no span sets a direction. Only then can a line break
    /// where shaping reaches across, as in the retained engine.
    ltr: bool,
    /// Glyph lanes in text order: shaping order for a left-to-right run, its reverse for another.
    shape: ShapeArena,

    /// Cluster starts and the text's end.
    bounds: Vec<u32>,
    flags: Vec<u8>,
    advances: Vec<f64>,
    advance_units: Vec<i64>,
    glyph_starts: Vec<u32>,
    glyph_counts: Vec<u32>,
    names: Names,

    lines: Vec<FlatLine>,
    /// In drawing order; each line owns a stretch.
    segments: Vec<Segment>,
    /// Where each slot's segment starts.
    placements: Vec<[f32; 2]>,
    free_slots: Vec<u32>,
    islands: Islands,
    /// The record after the last segment's last.
    record_end: u32,
    /// How many records are drawn, slack left out.
    live_records: u32,
    /// One per program the text's fonts have needed.
    tables: Vec<FlatTable>,
    draws: Vec<FlatDraw>,
    /// The ink of each slot's segment from its origin: where it starts and ends on each axis.
    boxes: Vec<[f32; 4]>,
    /// How many glyphs are laid out before each slot's segment, if a program publishes that.
    glyph_bases: Vec<u32>,
    owner: FlatOwner,
    decorations: Decorations,

    dirty: FlatDirty,
    work: FlatWork,

    // Scratch, bounded by the edit or by a batch size.
    unicode: UnicodeAnalysis,
    bidi: BidiAnalysis,
    probe: ShapeArena,
    windows: Vec<ShapeWindow>,
    next_runs: Vec<ShapingRun>,
    /// The characters the last text change kept.
    kept: Kept,
    /// The analysed window's clusters before the edit.
    old_bounds: Vec<u32>,
    old_flags: Vec<u8>,
    fitted: Vec<FlatLine>,
    /// The levels of the line being placed, when it is not plain left-to-right text.
    visual: Vec<VisualRun>,
    drawn_up: Vec<(Segment, [f32; 2])>,
    fresh_draws: Vec<FlatDraw>,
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

/// Turns glyphs from `from` on from drawing order to text order.
fn reverse_glyphs(shape: &mut ShapeArena, from: usize) {
    shape.glyph_ids[from..].reverse();
    shape.clusters[from..].reverse();
    shape.x_advances[from..].reverse();
    shape.y_advances[from..].reverse();
    shape.x_offsets[from..].reverse();
    shape.y_offsets[from..].reverse();
    shape.glyph_flags[from..].reverse();
    shape.beyond_pairs[from..].reverse();
}

fn is_hard_unit(unit: u16) -> bool {
    matches!(unit, 0x0a..=0x0d | 0x85 | 0x2028 | 0x2029)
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
        style.font_stack_handle = config.font_stack;
        style.direction = config.direction;
        let mut paragraph = Self {
            wrap: config.wrap,
            ..Self::default()
        };
        paragraph.width_units = Self::measure(config.width)?;
        paragraph.width = f64::from(config.width);
        paragraph.set_styled(context, &[], FlatStyles::one(style))?;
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
    /// Says that a renderer has read what was written so far.
    pub fn clear_dirty(&mut self) {
        self.dirty.records.0.clear();
        self.dirty.placements.0.clear();
        self.dirty.decorations.0.clear();
    }
    pub fn work(&self) -> FlatWork {
        self.work
    }
    pub fn lines(&self) -> &[FlatLine] {
        &self.lines
    }
    /// The records a renderer draws, slack included.
    pub fn record_count(&self) -> u32 {
        self.record_end
    }
    /// The records the instance buffers hold. The ones past `record_count` are zeros.
    pub fn record_capacity(&self) -> u32 {
        self.tables.first().map_or(0, |table| table.rows() as u32)
    }
    pub fn placements(&self) -> &[[f32; 2]] {
        &self.placements
    }
    /// One per placement if a program publishes the glyph's index, and none otherwise.
    pub fn glyph_bases(&self) -> &[u32] {
        &self.glyph_bases
    }
    pub fn tables(&self) -> &[FlatTable] {
        &self.tables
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

    /// Replaces the whole text, in the first style. This is also how a failed paragraph recovers.
    pub fn set_text(&mut self, context: &mut FlatContext<'_>, text: &[u16]) -> Flat<()> {
        self.set(context, text, None)
    }

    /// Replaces the whole text and its styles.
    pub fn set_styled(
        &mut self,
        context: &mut FlatContext<'_>,
        text: &[u16],
        styles: FlatStyles,
    ) -> Flat<()> {
        self.set(context, text, Some(styles))
    }

    fn set(
        &mut self,
        context: &mut FlatContext<'_>,
        text: &[u16],
        styles: Option<FlatStyles>,
    ) -> Flat<()> {
        self.work = FlatWork::default();
        self.names.set_aside(&self.bounds)?;
        self.kept.compare(0, &self.text, text)?;
        // The new draws take the ids of the ones like them.
        let draws = core::mem::take(&mut self.draws);
        self.clear();
        self.draws = draws;
        if let Some(styles) = &styles {
            self.levels.direction = styles.direction();
        }
        self.styles.reset();
        self.valid = true;
        let result = self.edit(context, 0, 0, text, styles);
        self.valid = result.is_ok();
        self.settle(result)
    }

    /// Drops the text and everything derived from it.
    fn clear(&mut self) {
        self.text.clear();
        self.scripts.clear();
        self.runs.clear();
        self.levels.clear();
        self.ltr = true;
        self.shape.clear();
        self.bounds.clear();
        self.bounds.push(0);
        self.flags.clear();
        self.advances.clear();
        self.advance_units.clear();
        self.glyph_starts.clear();
        self.glyph_counts.clear();
        self.lines.clear();
        self.segments.clear();
        self.free_slots.clear();
        self.islands.clear();
        self.placements.clear();
        self.boxes.clear();
        self.glyph_bases.clear();
        self.draws.clear();
        self.decorations.clear();
        self.erase(0..self.record_capacity());
        self.record_end = 0;
        self.live_records = 0;
        self.valid = false;
    }

    /// Replaces `removed` units at `start` by `inserted`, which takes the style around it.
    pub fn replace(
        &mut self,
        context: &mut FlatContext<'_>,
        start: usize,
        removed: usize,
        inserted: &[u16],
    ) -> Flat<()> {
        self.update(context, start, removed, inserted, None)
    }

    /// Replaces the styles.
    pub fn restyle(&mut self, context: &mut FlatContext<'_>, styles: FlatStyles) -> Flat<()> {
        self.update(context, 0, 0, &[], Some(styles))
    }

    /// Replaces `removed` units at `start` by `inserted`, and the styles by `styles`, which cover
    /// the text that comes out.
    pub fn update(
        &mut self,
        context: &mut FlatContext<'_>,
        start: usize,
        removed: usize,
        inserted: &[u16],
        styles: Option<FlatStyles>,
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
        if let Some(next) = &styles
            && next.direction() != self.levels.direction
        {
            // Every level can change.
            let mut text = self.text.clone();
            splice(&mut text, start..start + removed, inserted)?;
            return self.set(context, &text, styles);
        }
        self.work = FlatWork::default();
        if removed == 0 && inserted.is_empty() && styles.is_none() {
            return Ok(());
        }
        self.kept
            .compare(start, &self.text[start..start + removed], inserted)?;
        let result = self.edit(context, start, removed, inserted, styles);
        self.settle(result)
    }

    /// Says who draws the paragraph, which every record can hold.
    pub fn set_owner(&mut self, context: &FlatContext<'_>, owner: FlatOwner) -> Flat<()> {
        if !self.valid {
            self.owner = owner;
            return Err(EngineError::InvalidRequest.into());
        }
        if core::mem::replace(&mut self.owner, owner) == owner {
            return Ok(());
        }
        self.valid = false;
        let segments = 0..self.segments.len();
        let mut result = if segments.is_empty() {
            Ok(())
        } else {
            self.encode(context, segments)
        };
        if result.is_ok() {
            result = self.write_decorations(context);
        }
        self.valid = result.is_ok();
        self.settle(result)
    }

    /// A failed update leaves nothing drawn: the paragraph stays empty until its text is set.
    fn settle(&mut self, result: Flat<()>) -> Flat<()> {
        if result.is_err() && !self.valid {
            self.clear();
            self.decorations.forget();
            self.names = Names::default();
        }
        result
    }

    pub fn resize(&mut self, context: &mut FlatContext<'_>, width: f32) -> Flat<()> {
        let width_units = Self::measure(width)?;
        self.width = f64::from(width);
        if !self.valid {
            // The text to come is fitted at the width last asked for.
            self.width_units = width_units;
            return Err(EngineError::InvalidRequest.into());
        }
        self.work = FlatWork::default();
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
        self.stack_lines(0, lines)?;
        let placed = self.place(context, 0..lines, u32::MAX..u32::MAX)?;
        self.write_records(context, placed)?;
        self.write_decorations(context)?;
        self.valid = true;
        Ok(())
    }

    /// Where a cluster's glyphs start among `total`.
    fn glyph_at(&self, cluster: usize, total: usize) -> usize {
        self.glyph_starts
            .get(cluster)
            .map_or(total, |start| *start as usize)
    }

    fn edit(
        &mut self,
        context: &mut FlatContext<'_>,
        mut start: usize,
        removed: usize,
        inserted: &[u16],
        mut styles: Option<FlatStyles>,
    ) -> Flat<()> {
        self.valid = false;
        let mut restyle = Restyle::default();
        if removed == 0 && inserted.is_empty() && !self.text.is_empty() {
            if let Some(next) = styles.take() {
                restyle = self.adopt(context, next, 0, 0, 0)?;
            }
            if restyle.layout.is_empty() {
                self.repaint(context, restyle.paint)?;
                self.write_decorations(context)?;
                self.valid = true;
                return Ok(());
            }
            start = restyle.layout.start as usize;
        }
        let paint = core::mem::take(&mut restyle.paint);
        let (change, painted) =
            self.splice_clusters(context, start, removed, inserted, styles, restyle.layout)?;
        let paint = join(paint, painted);
        let delta = (change.end as u32).wrapping_sub(change.old_end as u32);
        self.islands
            .edit(change.start.saturating_sub(1), change.old_end + 1, delta);
        let compacted = self.islands.compact()?;
        self.move_segments(&change, compacted);

        // The break of the cluster before the window depends on the window's first cluster, and a
        // line edge draws clusters shaped with the ones around it.
        let reach = ISLAND_CAP + SHAPING_CONTEXT;
        let first = change.start.saturating_sub(reach);
        let line = self
            .lines
            .partition_point(|line| line.cluster_start as usize <= first)
            .saturating_sub(3);
        let (settled, fitted) = self.fit_lines(context, line, change.old_end, delta)?;
        let moved = self.stack_lines(line, fitted)?;
        let all = self.lines.len();
        // A refit that reached the end also wrote the empty line after a last break.
        let end = if compacted || settled == self.flags.len() {
            all
        } else {
            let last = settled.max(change.end + reach);
            self.lines
                .partition_point(|line| (line.cluster_start as usize) < last)
        };
        let placed = self.place(
            context,
            if compacted { 0 } else { line }..end,
            change.glyph_start..change.glyph_end,
        )?;
        self.move_lines(end..moved);
        self.write_records(context, placed)?;
        self.repaint(context, paint)?;
        self.write_decorations(context)?;
        self.valid = true;
        Ok(())
    }

    /// Follows the glyphs an edit moved, and forgets which glyphs the segments drew that it
    /// rebuilt, or that drew islands which moved.
    fn move_segments(&mut self, change: &ClusterChange, islands_moved: bool) {
        let by = change.glyph_end.wrapping_sub(change.old_glyph_end);
        for segment in &mut self.segments {
            if segment.is_island() {
                if islands_moved {
                    segment.glyph_count = 0;
                }
            } else if segment.first_glyph() >= change.old_glyph_end {
                segment.glyph_start = segment.glyph_start.wrapping_add(by);
            } else if segment.first_glyph() >= change.glyph_start {
                segment.glyph_count = 0;
            }
        }
    }

    /// Puts `lines` at their block positions, which is all that changed for them.
    fn move_lines(&mut self, lines: Range<usize>) {
        if lines.is_empty() {
            return;
        }
        for line in &self.lines[lines] {
            let block = (line.top + line.above) as f32;
            for segment in &self.segments[line.segments()] {
                let old = &mut self.placements[segment.slot as usize][1];
                if old.to_bits() != block.to_bits() {
                    *old = block;
                    self.dirty.placements.mark(segment.slot..segment.slot + 1);
                }
            }
        }
    }

    /// Measures lines `from..fitted` and stacks the ones from `from` on. A line's position is a
    /// repeated sum, so that it is the bits the flow gives it. Returns the first line past
    /// `fitted` that stays where it was.
    fn stack_lines(&mut self, from: usize, fitted: usize) -> Flat<usize> {
        let mut top = from.checked_sub(1).map_or(0.0, |before| {
            let before = &self.lines[before];
            before.top + before.height
        });
        let first = inline_line_extents(
            *self.styles.first(),
            |font| self.fonts.metrics(font),
            |stack| self.fonts.first(stack),
        )?;
        for at in from..self.lines.len() {
            if at < fitted {
                let (above, height) = if self.styles.is_uniform() {
                    (first.above, first.height())
                } else {
                    self.line_extents(&self.lines[at])?
                };
                (self.lines[at].above, self.lines[at].height) = (above, height);
            } else if self.lines[at].top.to_bits() == top.to_bits() {
                return Ok(at);
            }
            self.lines[at].top = top;
            top += self.lines[at].height;
        }
        Ok(self.lines.len())
    }

    /// The baseline and the extent of a line: the most any style on it asks for.
    fn line_extents(&self, line: &FlatLine) -> Flat<(f64, f64)> {
        let last = self.flags.len().saturating_sub(1);
        let first = self.bounds[(line.cluster_start as usize).min(last)];
        let end = self.bounds[line.cluster_end as usize];
        let run = self.runs.partition_point(|run| run.text_end <= first);
        let extents = styled_line_extents(
            self.styles.at(first).style,
            self.runs[run..]
                .iter()
                .take_while(|run| run.text_start < end)
                .map(|run| run.style),
            |font| self.fonts.metrics(font),
            |stack| self.fonts.first(stack),
        )?;
        Ok((extents.above, extents.height()))
    }

    /// Takes the styles of the text over, after an edit of it. Returns what differs.
    fn adopt(
        &mut self,
        context: &FlatContext<'_>,
        next: FlatStyles,
        start: usize,
        removed: usize,
        inserted: usize,
    ) -> Flat<Restyle> {
        for stack in next.font_stacks() {
            self.fonts.learn(context, stack)?;
        }
        let restyle = self.styles.adopt(next)?;
        // The runs hold their styles. One whose layout changed is no longer like any new run.
        let (start, end) = (start as u32, (start + removed) as u32);
        let by = (inserted as u32).wrapping_sub(removed as u32);
        for run in &mut self.runs {
            let from = if run.text_start >= end {
                run.text_start.wrapping_add(by)
            } else {
                run.text_start.min(start)
            };
            let to = if run.text_end >= end && run.text_end > start {
                run.text_end.wrapping_add(by)
            } else {
                run.text_end.min(start)
            };
            if from < restyle.layout.end && to > restyle.layout.start {
                run.bidi_level = STALE;
            }
            run.style = self.styles.at(from).style;
        }
        Ok(restyle)
    }

    /// Writes the records of `text` again where they are, after a change of colour or effects.
    fn repaint(&mut self, context: &mut FlatContext<'_>, text: Range<u32>) -> Flat<()> {
        if text.is_empty() {
            return Ok(());
        }
        let clusters = self.bounds.partition_point(|bound| *bound < text.start)
            ..self.bounds.partition_point(|bound| *bound < text.end);
        let total = self.shape.glyph_ids.len();
        let glyphs = self.glyph_at(clusters.start, total)..self.glyph_at(clusters.end, total);
        let first = self
            .lines
            .partition_point(|line| line.cluster_end as usize <= clusters.start);
        let last = self
            .lines
            .partition_point(|line| (line.cluster_start as usize) < clusters.end);
        if first >= last {
            return Ok(());
        }
        if self.has_decorations() {
            let placed = self.place(context, first..last, u32::MAX..u32::MAX)?;
            self.write_records(context, placed)?;
        }
        let segments = self.lines[first].segments().start..self.lines[last - 1].segments().end;
        let mut written = segments.start;
        for at in segments.clone() {
            let segment = self.segments[at];
            let drawn = segment.glyphs();
            if !segment.is_island() && (drawn.end <= glyphs.start || drawn.start >= glyphs.end) {
                if written < at {
                    self.encode(context, written..at)?;
                }
                written = at + 1;
            }
        }
        if written < segments.end {
            self.encode(context, written..segments.end)?;
        }
        self.redraw(context, segments)
    }

    /// Text, scripts, shaping and the cluster lanes for one edit.
    fn splice_clusters(
        &mut self,
        context: &mut FlatContext<'_>,
        start: usize,
        removed: usize,
        inserted: &[u16],
        styles: Option<FlatStyles>,
        restyled: Range<u32>,
    ) -> Flat<(ClusterChange, Range<u32>)> {
        let hard_lines = inserted.iter().any(|unit| is_hard_unit(*unit))
            || self.text[start..start + removed]
                .iter()
                .any(|unit| is_hard_unit(*unit));
        let directions = self
            .levels
            .before_edit(&self.text, start, removed, inserted);
        splice(&mut self.text, start..start + removed, inserted)?;
        let text_shift = (inserted.len() as u32).wrapping_sub(removed as u32);
        let levels = self.levels.edit(
            &self.text,
            (start, removed, inserted.len()),
            directions,
            &mut self.bidi,
        )?;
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
        self.old_bounds.clear();
        grow(&mut self.old_bounds, old_last - first)?;
        self.old_bounds
            .extend_from_slice(&self.bounds[first..old_last]);
        splice(&mut self.bounds, first..old_last, &analysed[inner])?;
        for bound in &mut self.bounds[first..last] {
            *bound += base;
        }
        shift(&mut self.bounds[last..], text_shift);

        self.styles
            .edit(start as u32, removed as u32, inserted.len() as u32);
        let mut restyled = join(restyled, self.styles.align(&self.bounds));
        let mut painted = 0..0;
        if let Some(next) = styles {
            let restyle = self.adopt(context, next, start, removed, inserted.len())?;
            restyled = join(restyled, restyle.layout);
            painted = restyle.paint;
        }

        // Shape. The window in new text and the glyphs it replaced.
        let edit = TextEdit {
            old_start: start,
            old_end: start + removed,
            new_start: start,
            new_end: start + inserted.len(),
        };
        let run = levels.same.and_then(|level| {
            self.runs.iter().position(|run| {
                run.text_start as usize <= start
                    && start + removed <= run.text_end as usize
                    && (inserted.is_empty() || run.bidi_level == forced_level(run.style, level))
            })
        });
        // A run keeps its extent when its ends are still its level's and divide no grapheme.
        let holds = |run: Run| {
            let end = run.text_end.wrapping_add(text_shift);
            let bound = |unit: u32| self.bounds.binary_search(&unit).is_ok();
            end > run.text_start
                && bound(run.text_start)
                && bound(end)
                && self.shaped_level(run.text_start) == run.bidi_level
                && self.shaped_level(end - 1) == run.bidi_level
                && self.runs_natively(run.text_start, end, run.direction)
        };
        let whole = match run {
            Some(run)
                if same_script && !hard_lines && restyled.is_empty() && holds(self.runs[run]) =>
            {
                self.shape_edit(context, run, edit, text_shift)?
            }
            _ => None,
        };
        let was_ltr = self.ltr;
        let (new_text, old_glyphs, probe_glyphs) = match whole {
            Some(spliced) => spliced,
            None => {
                let mut from = levels.resolved.start.min(window.analysed_from as usize);
                let mut to = levels.resolved.end.max(window.analysed_to as usize);
                if !restyled.is_empty() {
                    from = from.min(restyled.start as usize);
                    to = to.max(restyled.end as usize);
                }
                let spliced =
                    self.shape_runs(context, edit, from.min(start)..to.max(edit.new_end))?;
                self.ltr = self
                    .runs
                    .iter()
                    .all(|run| run.direction == 0 && !run.style.bidi_override);
                spliced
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
        let before = start.checked_sub(1);
        // The cluster before the window keeps its glyphs, so the window's start after them.
        let glyph_base = before.map_or(0, |before| {
            (self.glyph_starts[before] + self.glyph_counts[before]) as usize
        });
        self.old_flags.clear();
        grow(&mut self.old_flags, old_last - first)?;
        self.old_flags
            .extend_from_slice(&self.flags[first..old_last]);
        self.names.leave(start..old_end, |cluster| {
            if cluster < first {
                self.bounds[cluster]
            } else if cluster < old_last {
                self.old_bounds[cluster - first]
            } else {
                self.bounds[cluster - old_last + last].wrapping_sub(text_shift)
            }
        })?;
        regap(&mut self.flags, first, old_last - first, last - first)?;
        regap(&mut self.advances, start, old_end - start, end - start)?;
        regap(&mut self.advance_units, start, old_end - start, end - start)?;
        regap(&mut self.glyph_starts, start, old_end - start, end - start)?;
        regap(&mut self.glyph_counts, start, old_end - start, end - start)?;
        self.break_opportunities(window, first..last);
        let glyph_shift = (new_glyph_count as u32).wrapping_sub(old_glyph_count as u32);
        shift(&mut self.glyph_starts[end..], glyph_shift);
        self.fold_glyphs(start..end, glyph_base)?;
        self.names.arrive(
            (start, old_end - start),
            (&self.bounds[start..end], &self.glyph_counts[start..end]),
            &self.kept,
            context.next_id,
        )?;

        let derived = if self.ltr == was_ltr {
            before.unwrap_or(0)..end
        } else {
            0..clusters
        };
        for cluster in derived {
            self.derive_break(cluster);
        }

        // The analysis restarts only where nothing before can matter, which can be a whole line
        // away. The change is what differs: the text, the shaped window, and clusters or breaks.
        let reshaped =
            new_text.start.min(edit.new_start as u32)..new_text.end.max(edit.new_end as u32);
        let same = |new: usize, old: usize, by: u32| {
            self.bounds[first + new] == self.old_bounds[old].wrapping_add(by)
                && self.flags[first + new] == self.old_flags[old]
        };
        let (new_count, old_count) = (last - first, old_last - first);
        let mut head = 0;
        while head < new_count.min(old_count)
            && self.bounds[first + head + 1] <= reshaped.start
            && same(head, head, 0)
        {
            head += 1;
        }
        let mut tail = 0;
        while head + tail < new_count.min(old_count)
            && self.bounds[last - tail - 1] >= reshaped.end
            && same(new_count - tail - 1, old_count - tail - 1, text_shift)
        {
            tail += 1;
        }
        // The window grew past the analysis only for glyphs that were shaped again.
        let start = if start == first { first + head } else { start };
        let (end, old_end) = if end == last {
            (last - tail, old_last - tail)
        } else {
            (end, old_end)
        };
        // What places lines differently though their clusters are the same.
        let base = levels
            .base
            .map_or(0..0, |text| text.start as u32..text.end as u32);
        let anew = join(base, restyled);
        let replaced = if self.ltr != was_ltr {
            0..clusters
        } else if anew.is_empty() {
            start..end
        } else {
            let at = |unit: u32| self.bounds.partition_point(|bound| *bound < unit);
            at(anew.start).min(start)..at(anew.end).min(clusters).max(end)
        };
        let old_end = old_end + replaced.end - end;
        let Range { start, end } = replaced;
        let total = self.shape.glyph_ids.len();
        let glyphs = self.glyph_at(start, total)..self.glyph_at(end, total);
        let glyph_end = glyphs.end as u32;
        let change = ClusterChange {
            start,
            end,
            old_end,
            glyph_start: glyphs.start as u32,
            glyph_end,
            old_glyph_end: glyph_end.wrapping_sub(glyph_shift),
        };
        Ok((change, painted))
    }

    /// Whether a run has the direction its letters have by nature. HarfRust turns any other run
    /// around, and then reads the text before a window at its end and the text after it at its
    /// start, so letters join otherwise than in the whole run.
    fn runs_natively(&self, start: u32, end: u32, direction: u8) -> bool {
        let text = &self.text[..end as usize];
        let mut at = start as usize;
        while at < text.len() {
            let (reach, length) = crate::bidi::reach(text, at);
            if let crate::bidi::Reach::Strong(natural) = reach {
                return natural == direction;
            }
            at += length;
        }
        true
    }

    /// The level a unit is shaped at.
    fn shaped_level(&self, text: u32) -> u8 {
        self.styles.level(text, self.levels.at(text as usize))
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
        let new_run = Run {
            text_end: old_run.text_end.wrapping_add(by),
            ..old_run
        };
        // The window is found in text order, which is how both arenas hold their glyphs.
        let forward = |run: Run| ShapingRun {
            direction: 0,
            ..run.stretch()
        };
        let delta = i64::from(new_run.text_end) - i64::from(old_run.text_end);
        let shaped = self.shape.runs[run];
        let (first, last) = shaped_run_glyph_range(&self.shape, shaped)?;
        // HarfBuzz compares a broken syllable with the last one before it by a serial that repeats
        // every 15 syllables, and puts no circle before it when they are equal. So a window with
        // one, and an edit between two, depend on the whole run. The first always has its circle.
        let circle = self.dotted_circle(context, old_run.font)?;
        let broken = |glyphs: &[u16]| circle != 0 && glyphs.contains(&circle);
        if broken(&self.shape.glyph_ids[first..last]) {
            return Ok(None);
        }
        let mut widen = (0, 0);
        loop {
            if !build_edit_shape_window(
                edit,
                &self.shape,
                shaped,
                forward(old_run),
                forward(new_run),
                widen,
                &mut self.windows,
            )? {
                return Ok(None);
            }
            let window = self.windows[0];
            // The font tried first saw across the edge between two pieces, and can have merged
            // the clusters beside it: a joiner takes the emoji after it along.
            let before = window.new_start == new_run.text_start && old_run.continues;
            let after = window.new_end == new_run.text_end
                && self.runs.get(run + 1).is_some_and(|next| next.continues);
            if before || after {
                return Ok(None);
            }
            let probed = window.probe_start..window.probe_end;
            if !self.earlier_fonts_lack(context, new_run, probed.clone())? {
                return Ok(None);
            }
            let flagged = self.shape_range(context, run, new_run, probed, true)?;
            // A missing glyph belongs to a later font.
            if self.probe.glyph_ids.contains(&0)
                || broken(&self.probe.glyph_ids)
                || !kern_table_flags_hold(&self.shape, first..last, flagged)
            {
                return Ok(None);
            }
            let fresh = RunClusters {
                shape: &self.probe,
                first: 0,
                len: self.probe.glyph_ids.len(),
                rtl: false,
            };
            let retained = RunClusters::of(&self.shape, shaped, false)?;
            let ends = edit_window_ends_hold(retained, fresh, window, old_run.stretch(), delta);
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
        run: Run,
        item: Range<u32>,
        restart: bool,
    ) -> Flat<Option<bool>> {
        if restart {
            self.probe.clear();
        }
        self.work.shaped_units += item.end - item.start;
        let probe = &mut self.probe;
        let first = probe.glyph_ids.len();
        let mut flagged = None;
        let font = self.fonts.get(run.font).shaping;
        context
            .shaper
            .with_shaped_range(
                font,
                &self.text,
                ShapeRunRef {
                    text_start: run.text_start,
                    text_end: run.text_end,
                    script: run.script,
                    language: self.styles.arena.resolved_language(run.style),
                    features: self.styles.arena.resolved_features(run.style),
                    direction: run.direction,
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
                    flagged = shaped.kern_table;
                    probe.append(source, font, 0, item.start, item.end, shaped)
                },
            )
            .map_err(shaper_error)?;
        if run.direction != 0 {
            reverse_glyphs(probe, first);
        }
        Ok(flagged)
    }

    /// Recuts the shaping runs over `analysed`, the text whose scripts, levels or graphemes may
    /// have changed, and shapes whole the ones that did.
    fn shape_runs(
        &mut self,
        context: &mut FlatContext<'_>,
        edit: TextEdit,
        analysed: Range<usize>,
    ) -> Flat<Spliced> {
        let by = (edit.new_end as u32).wrapping_sub(edit.old_end as u32);
        self.next_runs.clear();
        let mut next = core::mem::take(&mut self.next_runs);
        self.cut_runs(&mut next, analysed, by)?;
        let arena = &self.styles.arena;
        let same = |old: &ShapingRun, new: &ShapingRun, by: u32| {
            old.text_start.wrapping_add(by) == new.text_start
                && old.text_end.wrapping_add(by) == new.text_end
                && old.script == new.script
                && old.bidi_level == new.bidi_level
                && arena.same_layout_style(old.style, new.style)
        };
        // Stretches are compared, and the runs of the ones that stay are kept.
        let (mut before, mut old_start) = (0, 0);
        while before < next.len() && old_start < self.runs.len() {
            let end = stretch_end(&self.runs, old_start);
            let stretch = stretch_of(&self.runs[old_start..end]);
            if stretch.text_end as usize > edit.old_start || !same(&stretch, &next[before], 0) {
                break;
            }
            old_start = end;
            before += 1;
        }
        let (mut after, mut old_end) = (next.len(), self.runs.len());
        while after > before && old_end > old_start {
            let start = stretch_start(&self.runs, old_end - 1);
            let stretch = stretch_of(&self.runs[start..old_end]);
            if (stretch.text_start as usize) < edit.old_end || !same(&stretch, &next[after - 1], by)
            {
                break;
            }
            old_end = start;
            after -= 1;
        }
        let (old, new) = (old_start..old_end, before..after);
        self.probe.clear();
        let mut pieces = Vec::new();
        for stretch in &next[new.clone()] {
            self.shape_stretch(context, *stretch, &mut pieces)?;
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
        for run in &mut self.runs[old.end..] {
            run.text_start = run.text_start.wrapping_add(by);
            run.text_end = run.text_end.wrapping_add(by);
        }
        self.runs.splice(old.clone(), pieces);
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
        self.next_runs = next;
        Ok((text, glyphs, fresh))
    }

    /// One stretch per script, level and layout style between hard breaks, each reaching its last
    /// grapheme's end. Stretches that end before `analysed` are kept, and so are the ones after
    /// the first one past it that is cut as it was, moved by `by`.
    fn cut_runs(
        &mut self,
        runs: &mut Vec<ShapingRun>,
        analysed: Range<usize>,
        by: u32,
    ) -> Flat<()> {
        let mut kept = self
            .runs
            .partition_point(|run| (run.text_end as usize) < analysed.start);
        if kept < self.runs.len() {
            kept = stretch_start(&self.runs, kept);
        }
        grow(runs, self.runs.len())?;
        runs.extend(
            self.runs[..kept]
                .chunk_by(|_, next| next.continues)
                .map(stretch_of),
        );
        let mut cursor = runs.last().map_or(0, |run| run.text_end as usize);
        let moved = |run: ShapingRun| ShapingRun {
            text_start: run.text_start.wrapping_add(by),
            text_end: run.text_end.wrapping_add(by),
            ..run
        };
        let styles = &self.styles;
        let push = |runs: &mut Vec<ShapingRun>,
                    (start, end): (usize, usize),
                    script: u32,
                    level: u8,
                    style: ResolvedStyle|
         -> Flat<()> {
            if start == end {
                return Ok(());
            }
            if let Some(last) = runs.last_mut()
                && last.text_end as usize == start
                && last.script == script
                && last.bidi_level == level
                && styles.arena.same_layout_style(last.style, style)
            {
                last.text_end = end as u32;
                return Ok(());
            }
            grow(runs, 1)?;
            runs.push(ShapingRun {
                text_start: start as u32,
                text_end: end as u32,
                script,
                direction: level & 1,
                bidi_level: level,
                style,
            });
            Ok(())
        };
        let first = self
            .scripts
            .partition_point(|item| item.text_end as usize <= cursor);
        for item in &self.scripts[first..] {
            while cursor < item.text_end as usize {
                if let Some(last) = runs.last()
                    && last.text_start as usize >= analysed.end
                {
                    let start = last.text_start.wrapping_sub(by);
                    let old = self.runs.partition_point(|run| run.text_start < start);
                    let mut later = self
                        .runs
                        .get(old..)
                        .unwrap_or(&[])
                        .chunk_by(|_, next| next.continues)
                        .map(stretch_of);
                    if later.next().is_some_and(|run| {
                        run.text_end.wrapping_add(by) == last.text_end
                            && run.text_start == start
                            && run.script == last.script
                            && run.bidi_level == last.bidi_level
                    }) {
                        grow(runs, self.runs.len() - old)?;
                        runs.extend(later.map(moved));
                        return Ok(());
                    }
                }
                let style = styles.at(cursor as u32);
                let level = self.shaped_level(cursor as u32);
                let style_end = if styles.is_uniform() {
                    self.text.len()
                } else {
                    style.text_end as usize
                };
                let item_end = self
                    .levels
                    .level_end(cursor, self.text.len())
                    .min(style_end)
                    .min(item.text_end as usize);
                let bound = self
                    .bounds
                    .partition_point(|bound| (*bound as usize) < item_end);
                let end = self.bounds[bound] as usize;
                let mut start = cursor;
                for offset in cursor..end {
                    if is_hard_unit(self.text[offset]) {
                        push(runs, (start, offset), item.script, level, style.style)?;
                        start = offset + 1;
                    }
                }
                push(runs, (start, end), item.script, level, style.style)?;
                cursor = end;
            }
        }
        Ok(())
    }

    /// Flags the graphemes of `clusters` from the window's line breaks and first units.
    fn break_opportunities(&mut self, window: crate::unicode::EditWindow, clusters: Range<usize>) {
        for cluster in clusters.clone() {
            let unit = self.text[self.bounds[cluster] as usize];
            self.flags[cluster] = (u8::from(is_hard_unit(unit)) * CLUSTER_HARD_BREAK)
                | (u8::from(unit == 0x20) * CLUSTER_SPACE);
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
        let mut run = self
            .runs
            .partition_point(|run| run.text_end <= self.bounds[clusters.start]);
        // Of the run at hand: its end, its scale, its spacings and whether it is right to left.
        let (mut run_end, mut scale, mut plain, mut spaced, mut rtl) = (0, 0.0, 0.0, 0.0, false);
        let mut glyph = glyph_base;
        let total = self.shape.glyph_ids.len();
        let mut floor = 0;
        for cluster in clusters {
            let end = self.bounds[cluster + 1];
            let first = glyph;
            if self.bounds[cluster] >= run_end {
                while let Some(at) = self.runs.get(run)
                    && at.text_end <= self.bounds[cluster]
                {
                    run += 1;
                }
                // A hard break before the next run has no glyphs and no advance.
                if let Some(at) = self.runs.get(run) {
                    let style = &at.style;
                    run_end = at.text_end;
                    scale = f64::from(style.font_size) / self.fonts.get(at.font).units_per_em;
                    plain = f64::from(style.letter_spacing + 0.0);
                    spaced = f64::from(style.letter_spacing + style.word_spacing);
                    rtl = at.direction != 0;
                }
            }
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
                unsafe_before |= self.shape.glyph_flags[glyph] & GLYPH_FLAG_UNSAFE_TO_BREAK;
                glyph += 1;
            }
            // Summed in the order they were shaped, which decides the last bit.
            let mut add = |x_advance: &i32| advance += f64::from(*x_advance).abs() * scale;
            let x_advances = &self.shape.x_advances[first..glyph];
            if !rtl {
                x_advances.iter().for_each(&mut add);
            } else {
                x_advances.iter().rev().for_each(&mut add);
            }
            self.glyph_starts[cluster] = first as u32;
            self.glyph_counts[cluster] = (glyph - first) as u32;
            self.advances[cluster] = advance;
            self.advance_units[cluster] = layout_units_from_scaled(advance);
            self.flags[cluster] =
                flags | (u8::from(glyph != first && unsafe_before == 0) * CLUSTER_SAFE_BEFORE);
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
        } else if self.ltr && lanes!(self).same_run(cluster, cluster + 1) {
            self.flags[cluster] = flags | DERIVED;
        }
    }

    /// Refits lines from line `line` until a line starts where an old line past the edit did.
    /// Returns the cluster the refit stopped at and the line after the last it fitted.
    fn fit_lines(
        &mut self,
        context: &mut FlatContext<'_>,
        mut line: usize,
        old_changed_end: usize,
        delta: u32,
    ) -> Flat<(usize, usize)> {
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
        Ok((settled, line + self.fitted.len()))
    }

    /// Whether a segment starts before `cluster` when one is open. Every rule reads the text
    /// around the cut alone, so an edit elsewhere leaves the cut where it is.
    fn cuts_before(&self, cluster: usize) -> bool {
        let (before, flags) = (self.flags[cluster - 1], self.flags[cluster]);
        if before & CLUSTER_SPACE != 0 {
            return flags & CLUSTER_SPACE == 0;
        }
        // Text without spaces offers a break almost everywhere; one in eight is a cut.
        before & OPPORTUNITY != 0
            && self.text[self.bounds[cluster - 1] as usize].wrapping_mul(0x9e37) >> 13 == 0
    }

    /// Draws up the segments of `lines` again. A segment of the glyphs an old one had keeps its
    /// slot and its records unless it touches `edited`, the glyphs an edit rebuilt. Returns the
    /// segments of the lines.
    fn place(
        &mut self,
        context: &mut FlatContext<'_>,
        lines: Range<usize>,
        edited: Range<u32>,
    ) -> Flat<Range<usize>> {
        let first = lines
            .start
            .checked_sub(1)
            .map_or(0, |line| self.lines[line].segments().end);
        let old = first
            ..self
                .lines
                .get(lines.end)
                .map_or(self.segments.len(), |line| line.segments().start);
        self.drawn_up.clear();
        let mut kept = old.start;
        self.decorations.begin();
        for line in lines.clone() {
            let baseline = (self.lines[line].top + self.lines[line].above) as f32;
            let line_first = self.drawn_up.len();
            let (start, end) = (
                self.lines[line].cluster_start as usize,
                self.lines[line].cluster_end as usize,
            );
            let order =
                self.levels
                    .order(lanes!(self), (start, end), self.ltr, &mut self.visual)?;
            let fitted = self.lines[line];
            let mut pen = if order.base & 1 != 0 {
                (self.width - fitted.advance).max(0.0)
            } else {
                0.0
            };
            if self.visual.is_empty() {
                let Edges { lead, tail } = self.islands.edges(
                    context,
                    lanes!(self),
                    (start, end),
                    &mut self.work.shaped_units,
                )?;
                let mut body = start..end;
                if let Some((island, end)) = lead {
                    let (glyphs, extent) = self.islands.placed(island);
                    let at = [pen as f32, baseline];
                    self.decorate(Part::Island(island), pen)?;
                    self.draw_up(glyphs, ISLAND_GLYPH, at, &mut kept, &old, &edited)?;
                    pen += extent;
                    body.start = end;
                }
                if let Some((_, start)) = tail {
                    body.end = start;
                }
                self.decorate(Part::Clusters(body.clone(), 0), pen)?;
                self.place_run::<true>(body, 0, (&mut pen, baseline), &mut kept, &old, &edited)?;
                if let Some((island, _)) = tail {
                    let (glyphs, _) = self.islands.placed(island);
                    let at = [pen as f32, baseline];
                    self.decorate(Part::Island(island), pen)?;
                    self.draw_up(glyphs, ISLAND_GLYPH, at, &mut kept, &old, &edited)?;
                }
            } else {
                if order.hung_leads {
                    pen -= fitted.hung_advance;
                }
                for index in 0..self.visual.len() {
                    let run = self.visual[index];
                    let clusters = run.start..run.end;
                    self.decorate(Part::Clusters(clusters.clone(), run.level), pen)?;
                    self.place_run::<false>(
                        clusters,
                        run.level,
                        (&mut pen, baseline),
                        &mut kept,
                        &old,
                        &edited,
                    )?;
                }
            }
            let decorations = self.decorations.end_line(&self.fonts)?;
            let written = &mut self.lines[line];
            written.segment_start = (first + line_first) as u32;
            written.segment_count = (self.drawn_up.len() - line_first) as u32;
            written.decorations = decorations;
        }
        self.decorations.keep(&self.lines, lines.clone())?;

        for at in old.clone() {
            let segment = self.segments[at];
            if segment.slot != NO_SLOT {
                self.free_slots.push(segment.slot);
                self.live_records -= segment.record_count;
                self.erase(segment.record_start..segment.record_end());
            }
        }
        let mut style = self.styles.at(0);
        let mut font = 0;
        let mut ink = Drawable::new(&style.style, context, self.fonts.get(font))?;
        let mut near = 0;
        let (styled, several) = (!self.styles.is_uniform(), self.fonts.are_several());
        for (segment, placement) in &mut self.drawn_up {
            if segment.slot == NO_SLOT {
                let shape = if segment.is_island() {
                    &self.islands.shape
                } else {
                    &self.shape
                };
                let glyphs = segment.glyphs();
                let moved = if segment.is_island() && (styled || several) {
                    self.islands
                        .text_moved(segment.first_glyph(), &self.bounds, &mut near)
                } else {
                    0
                };
                if several && !glyphs.is_empty() {
                    let text = shape.clusters[glyphs.start].wrapping_add(moved);
                    let next = font_at(&self.runs, text);
                    if core::mem::replace(&mut font, next) != next {
                        ink = Drawable::new(&style.style, context, self.fonts.get(font))?;
                    }
                }
                (segment.font, segment.resource) = (font, NO_RESOURCE);
                if styled {
                    segment.record_count = 0;
                    for glyph in glyphs {
                        let text = shape.clusters[glyph].wrapping_add(moved);
                        if !(style.text_start..style.text_end).contains(&text) {
                            style = self.styles.at(text);
                            ink = Drawable::new(&style.style, context, self.fonts.get(font))?;
                        }
                        segment.record_count +=
                            ink.count(&shape.glyph_ids[glyph..=glyph], &mut segment.resource);
                    }
                } else {
                    segment.record_count =
                        ink.count(&shape.glyph_ids[glyphs], &mut segment.resource);
                }
                self.live_records += segment.record_count;
                segment.slot = match self.free_slots.pop() {
                    Some(slot) => slot,
                    None => {
                        grow(&mut self.placements, 1)?;
                        grow(&mut self.boxes, 1)?;
                        self.placements.push([f32::NAN; 2]);
                        self.boxes.push(NO_INK);
                        self.placements.len() as u32 - 1
                    }
                };
            }
            let old = &mut self.placements[segment.slot as usize];
            if old.map(f32::to_bits) != placement.map(f32::to_bits) {
                *old = *placement;
                self.dirty.placements.mark(segment.slot..segment.slot + 1);
            }
        }
        let new = self.drawn_up.len();
        regap(&mut self.segments, old.start, old.len(), new)?;
        for (segment, (drawn, _)) in self.segments[old.start..].iter_mut().zip(&self.drawn_up) {
            *segment = *drawn;
        }
        let by = (new as u32).wrapping_sub(old.len() as u32);
        if by != 0 {
            for later in &mut self.lines[lines.end..] {
                later.segment_start = later.segment_start.wrapping_add(by);
            }
        }
        Ok(old.start..old.start + new)
    }

    /// Draws up clusters of one level from the pen on, and moves the pen past them. `PLAIN` when
    /// the line is drawn in text order.
    fn place_run<const PLAIN: bool>(
        &mut self,
        clusters: Range<usize>,
        level: u8,
        (pen, baseline): (&mut f64, f32),
        kept: &mut usize,
        old: &Range<usize>,
        edited: &Range<u32>,
    ) -> Flat<()> {
        self.work.placed_clusters += clusters.len() as u32;
        let backwards = !PLAIN && level & 1 != 0;
        // The open segment: its first cluster in drawing order, its glyphs, and its origin.
        let mut open: Option<(usize, Range<u32>, f32)> = None;
        let mut flag = 0;
        // The run at hand. A segment has one font and one layout style.
        let several = !self.styles.is_uniform() || self.fonts.are_several();
        let mut run: Option<Run> = None;
        for offset in 0..clusters.len() {
            let cluster = if backwards {
                clusters.end - 1 - offset
            } else {
                clusters.start + offset
            };
            let hard = self.flags[cluster] & CLUSTER_HARD_BREAK != 0;
            // Rule L1 can lay out a space against the way it was shaped, which is one by one.
            let text = self.bounds[cluster];
            let shaped_backwards = !PLAIN && self.shaped_level(text) & 1 != 0;
            let alone = shaped_backwards != backwards;
            let mut restyled = false;
            if several
                && !hard
                && !run.is_some_and(|run| (run.text_start..run.text_end).contains(&text))
            {
                let next = self.runs[self.runs.partition_point(|run| run.text_end <= text)];
                restyled = run.replace(next).is_some_and(|run| {
                    run.font != next.font
                        || !self.styles.arena.same_layout_style(run.style, next.style)
                });
            }
            if let Some((from, glyphs, at)) = &open
                && (hard
                    || alone
                    || restyled
                    || (flag != 0) != backwards
                    || from.abs_diff(cluster) >= SEGMENT_CAP
                    || self.cuts_before(cluster + usize::from(backwards)))
            {
                let (glyphs, at) = (glyphs.clone(), [*at, baseline]);
                self.draw_up(glyphs, flag, at, kept, old, edited)?;
                open = None;
            }
            if hard {
                continue;
            }
            let first = self.glyph_starts[cluster];
            let glyphs = first..first + self.glyph_counts[cluster];
            if let Some((_, drawn, _)) = &mut open {
                if backwards {
                    drawn.start = glyphs.start;
                } else {
                    drawn.end = glyphs.end;
                }
            } else if !glyphs.is_empty() {
                flag = u32::from(shaped_backwards) * REVERSED_GLYPH;
                open = Some((cluster, glyphs, *pen as f32));
            }
            *pen += self.advances[cluster];
        }
        if let Some((_, glyphs, at)) = open {
            self.draw_up(glyphs, flag, [at, baseline], kept, old, edited)?;
        }
        Ok(())
    }

    /// Whether the line being placed draws glyph `a` after glyph `b`, which it holds.
    fn draws_later(&self, a: u32, b: u32) -> bool {
        if self.visual.is_empty() {
            return a > b;
        }
        let place = |glyph: u32| {
            self.visual
                .iter()
                .position(|run| (self.glyph_starts[run.start]..run.glyph_end).contains(&glyph))
        };
        match (place(a), place(b)) {
            (Some(run), Some(other)) if run != other => run > other,
            (Some(run), _) if self.visual[run].level & 1 != 0 => a < b,
            _ => a > b,
        }
    }

    /// Adds a segment to the ones drawn up, as the old one of the same glyphs if there is one
    /// from `kept` on.
    fn draw_up(
        &mut self,
        glyphs: Range<u32>,
        flag: u32,
        placement: [f32; 2],
        kept: &mut usize,
        old: &Range<usize>,
        edited: &Range<u32>,
    ) -> Flat<()> {
        let island = flag == ISLAND_GLYPH;
        let mut segment = Segment {
            glyph_start: glyphs.start | flag,
            glyph_count: glyphs.end - glyphs.start,
            slot: NO_SLOT,
            record_start: UNWRITTEN,
            record_count: 0,
            font: 0,
            resource: NO_RESOURCE,
        };
        // An island's glyphs are its own: an edit that reaches them shapes another.
        if island || glyphs.end < edited.start || glyphs.start > edited.end {
            let mut at = *kept;
            while at < old.end {
                let candidate = self.segments[at];
                if (candidate.glyph_start, candidate.glyph_count)
                    == (segment.glyph_start, segment.glyph_count)
                {
                    segment = candidate;
                    self.segments[at].slot = NO_SLOT;
                    *kept = at + 1;
                    break;
                }
                // Body segments follow their glyphs; islands stand between them in no order.
                if !candidate.is_island()
                    && candidate.glyph_count != 0
                    && (island || self.draws_later(candidate.first_glyph(), glyphs.start))
                {
                    *kept = at;
                    break;
                }
                at += 1;
            }
        }
        grow(&mut self.drawn_up, 1)?;
        self.drawn_up.push((segment, placement));
        Ok(())
    }

    /// Counts the glyphs laid out before each segment, if a program publishes that.
    fn count_glyphs(&mut self, context: &FlatContext<'_>) -> Flat<()> {
        if !context.codec.reads_layout_index() {
            return Ok(());
        }
        let missing = self.placements.len().saturating_sub(self.glyph_bases.len());
        grow(&mut self.glyph_bases, missing)?;
        self.glyph_bases.resize(self.placements.len(), u32::MAX);
        let mut before = 0;
        for segment in &self.segments {
            let base = &mut self.glyph_bases[segment.slot as usize];
            if core::mem::replace(base, before) != before {
                self.dirty.placements.mark(segment.slot..segment.slot + 1);
            }
            before += segment.glyph_count;
        }
        Ok(())
    }

    /// Zeros records nothing draws any more.
    fn erase(&mut self, records: Range<u32>) {
        if records.is_empty() {
            return;
        }
        for table in &mut self.tables {
            for (buffer, stride) in table.buffers.iter_mut().zip(&table.strides) {
                buffer[records.start as usize * stride..records.end as usize * stride].fill(0);
            }
        }
        self.dirty.records.mark(records);
    }

    /// Finds room for the unwritten records of segments `placed` and writes them.
    fn write_records(&mut self, context: &FlatContext<'_>, placed: Range<usize>) -> Flat<()> {
        let all = self.segments.len();
        let mut range = placed;
        let end = |segments: &[Segment]| segments.last().map_or(0, Segment::record_end);
        if self
            .segments
            .last()
            .is_some_and(|last| last.record_start != UNWRITTEN)
            && end(&self.segments) > self.live_records * 2 + 1024
        {
            // Deletions left more slack than text.
            for at in 0..all {
                self.lift(at);
            }
            range = 0..all;
        }
        let first = range.start;
        let mut at = first;
        while at < range.end {
            if self.segments[at].record_start != UNWRITTEN {
                at += 1;
                continue;
            }
            let stop = self.make_room(at);
            self.encode(context, at..stop)?;
            at = stop;
        }
        self.record_end = end(&self.segments);
        self.redraw(context, first..at)?;
        self.count_glyphs(context)
    }

    /// Takes a segment's records away for them to be written elsewhere.
    fn lift(&mut self, at: usize) {
        let segment = self.segments[at];
        if segment.record_start != UNWRITTEN {
            self.erase(segment.record_start..segment.record_end());
            self.segments[at].record_start = UNWRITTEN;
        }
    }

    /// Gives the unwritten segments from `at` on their records: between the written ones around
    /// them if those leave room, else by moving the ones after them until a sixteenth of what
    /// moved is free. That slack ends up behind the new records, where the next edit needs it.
    /// Returns the segment after the last that has to be written.
    fn make_room(&mut self, at: usize) -> usize {
        let low = at
            .checked_sub(1)
            .map_or(0, |before| self.segments[before].record_end());
        let mut end = at;
        let mut total = 0;
        while let Some(segment) = self.segments.get(end)
            && segment.record_start == UNWRITTEN
        {
            total += segment.record_count;
            end += 1;
        }
        let fresh = end;
        let mut slack = 0;
        while let Some(next) = self.segments.get(end) {
            if next.record_start != UNWRITTEN && next.record_start >= low + total + slack {
                let mut record = low;
                for segment in &mut self.segments[at..fresh] {
                    segment.record_start = record;
                    record += segment.record_count;
                }
                let mut record = self.segments[end].record_start;
                for segment in self.segments[fresh..end].iter_mut().rev() {
                    record -= segment.record_count;
                    segment.record_start = record;
                }
                return end;
            }
            total += next.record_count;
            slack = 8 + total / 16;
            self.lift(end);
            end += 1;
        }
        // Nothing follows, so the pages start over with their slack.
        let mut record = low;
        for (index, segment) in self.segments[at..end].iter_mut().enumerate() {
            if index != 0 && at + index == fresh {
                record += RECORD_PAGE - RECORD_FILL;
            }
            let used = record % RECORD_PAGE;
            if used != 0 && used + segment.record_count > RECORD_FILL {
                record = record.next_multiple_of(RECORD_PAGE);
            }
            segment.record_start = record;
            record += segment.record_count;
        }
        end
    }

    /// Writes the records of `segments` where they were given room.
    fn encode(&mut self, context: &FlatContext<'_>, segments: Range<usize>) -> Flat<()> {
        let end = self.segments[segments.end - 1].record_end() as usize;
        for table in &mut self.tables {
            table.reach(end)?;
        }
        let styled = !self.styles.is_uniform();
        let mut styles = self.styles.at(0);
        let mut font = self.segments[segments.start].font;
        let mut near = 0;
        let mut encoder = Encoder::new(
            context,
            (&styles.style, self.owner),
            self.fonts.get(font),
            end,
            &mut self.tables,
            (&mut self.columns_f32, &mut self.columns_u32),
        )?;
        for segment in &self.segments[segments] {
            self.dirty
                .records
                .mark(segment.record_start..segment.record_end());
            self.work.gathered_records += segment.record_count;
            if core::mem::replace(&mut font, segment.font) != segment.font {
                encoder.switch(&styles.style, self.fonts.get(font), end)?;
            }
            let units_per_em = self.fonts.get(font).units_per_em;
            encoder.seek(segment.record_start as usize)?;
            let island = segment.is_island();
            let shape = if island {
                &self.islands.shape
            } else {
                &self.shape
            };
            let reversed = segment.is_reversed();
            let moved = if island {
                self.islands
                    .text_moved(segment.first_glyph(), &self.bounds, &mut near)
            } else {
                0
            };
            let (mut root, mut pen) = (0.0, 0.0);
            let mut ink = NO_INK;
            // The cluster that owns the segment's first glyph is the last to start there.
            let mut cluster = match segment.drawn().next() {
                Some(first) if !island => {
                    self.glyph_starts
                        .partition_point(|start| *start as usize <= first)
                        - 1
                }
                _ => 0,
            };
            for (index, glyph) in segment.drawn().enumerate() {
                if island {
                    pen = self.islands.pens[glyph];
                } else if reversed {
                    while (self.glyph_starts[cluster] as usize) > glyph {
                        root += self.advances[cluster];
                        pen = root;
                        cluster -= 1;
                    }
                } else {
                    while (self.glyph_starts[cluster] + self.glyph_counts[cluster]) as usize
                        <= glyph
                    {
                        root += self.advances[cluster];
                        pen = root;
                        cluster += 1;
                    }
                }
                if styled {
                    let text = shape.clusters[glyph].wrapping_add(moved);
                    if !(styles.text_start..styles.text_end).contains(&text) {
                        styles = self.styles.at(text);
                        encoder.restyle(&styles.style, self.fonts.get(font))?;
                    }
                }
                let scale = f64::from(styles.style.font_size) / units_per_em;
                let id = shape.glyph_ids[glyph];
                if let Some(resource) = encoder.ink.resource(id) {
                    encoder.read(resource as usize)?;
                    let row = encoder.ink.row(
                        id,
                        pen + f64::from(shape.x_offsets[glyph]) * scale,
                        0.0 - f64::from(shape.y_offsets[glyph]) * scale
                            - f64::from(styles.style.baseline_shift),
                        scale,
                    );
                    let (owner, place) = if island {
                        self.islands
                            .owner(segment.first_glyph(), glyph, moved, &self.bounds)
                    } else {
                        (cluster, glyph as u32 - self.glyph_starts[cluster])
                    };
                    let name = self.names.of(owner, place, context.next_id)?;
                    let names = [
                        name,
                        self.names.of_cluster(owner),
                        index as u32,
                        segment.slot,
                    ];
                    ink[0] = ink[0].min(row[0]);
                    ink[1] = ink[1].min(row[1]);
                    ink[2] = ink[2].max(row[0] + row[2]);
                    ink[3] = ink[3].max(row[1] + row[3]);
                    encoder.push(id, names, row)?;
                }
                pen += f64::from(shape.x_advances[glyph]).abs() * scale;
            }
            self.boxes[segment.slot as usize] = ink;
        }
        encoder.flush()
    }

    /// Every record drawn, in drawing order.
    #[cfg(feature = "oracle")]
    pub fn drawn_records(&self) -> impl Iterator<Item = u32> + '_ {
        self.segments
            .iter()
            .flat_map(|segment| segment.record_start..segment.record_end())
    }
}

/// What decides whether a glyph is a record: an outline and a raster of it.
struct Drawable<'a> {
    resources: &'a [u32],
    ink: crate::FontInkTable<'a>,
}

impl<'a> Drawable<'a> {
    fn new(style: &ResolvedStyle, context: &'a FlatContext<'_>, font: &fonts::Font) -> Flat<Self> {
        let binding = &find_font_binding(context.bindings, font.binding)?.binding;
        Ok(Self {
            resources: binding
                .strike_for(style.font_size, style.raster_pixel_ratio)
                .and_then(|strike| binding.strike_resource_indices(strike))
                .ok_or(EngineError::InvalidRequest)?,
            ink: context
                .shaper
                .font_ink_table(font.shaping)
                .ok_or(EngineError::InvalidRequest)?,
        })
    }

    fn resource(&self, id: u16) -> Option<u32> {
        let resource = *self.resources.get(usize::from(id))?;
        (resource != MISSING_RESOURCE_INDEX && self.ink.units(id).1).then_some(resource)
    }

    /// How many of `ids` are records. Notes in `all` what they and the ones before them read.
    fn count(&self, ids: &[u16], all: &mut u32) -> u32 {
        let resources = ids.iter().filter_map(|id| self.resource(*id));
        resources
            .inspect(|resource| match *all {
                NO_RESOURCE => *all = *resource,
                known if known != *resource => *all = SEVERAL,
                _ => {}
            })
            .count() as u32
    }

    /// A glyph's origin and ink from its segment's origin, as `SEMANTIC_F32_INLINE_START..=`
    /// `SEMANTIC_F32_BLOCK_ORIGIN` orders them.
    fn row(&self, id: u16, inline: f64, block: f64, scale: f64) -> [f32; 6] {
        let [inline_min, block_min, inline_max, block_max] = self.ink.units(id).0.map(f64::from);
        [
            (inline + inline_min * scale) as f32,
            (block - block_max * scale) as f32,
            ((inline_max - inline_min) * scale) as f32,
            ((block_max - block_min) * scale) as f32,
            inline as f32,
            block as f32,
        ]
    }
}

/// Consecutive records waiting for the codec.
struct Rows {
    start: usize,
    length: usize,
    ids: [u16; RECORD_BATCH],
    /// The glyph's id, its cluster's, its place among its segment's glyphs, and its slot.
    names: [[u32; RECORD_BATCH]; 4],
    lanes: [[f32; RECORD_BATCH]; 6],
}

impl Default for Rows {
    fn default() -> Self {
        Self {
            start: 0,
            length: 0,
            ids: [0; RECORD_BATCH],
            names: [[0; RECORD_BATCH]; 4],
            lanes: [[0.0; RECORD_BATCH]; 6],
        }
    }
}

/// The fewest rows of a buffer: a power of two that a renderer can write whole.
fn least_rows(context: &FlatContext<'_>) -> Flat<u32> {
    let capability = context.codec.capability_set(context.capability_set);
    let capability = capability.ok_or(EngineError::InvalidRequest)?;
    Ok(capability
        .update_alignment
        .next_power_of_two()
        .max(Dirty::PAGE))
}

impl FlatTable {
    fn new(context: &FlatContext<'_>, program: &ProgramDescriptor) -> Flat<Self> {
        let schemas = program.buffers.iter();
        Ok(Self {
            technique: program.technique.0,
            program_variant: program.variant,
            least: least_rows(context)? as usize,
            strides: schemas.map(|schema| schema.stride()).collect(),
            buffers: alloc::vec![Vec::new(); program.buffers.len()],
        })
    }

    /// The rows its buffers hold.
    fn rows(&self) -> usize {
        self.buffers[0].len() / self.strides[0]
    }

    /// Runs the program over `inputs`, whose first record is row `start`.
    fn execute(
        &mut self,
        context: &FlatContext<'_>,
        program: &ProgramDescriptor,
        inputs: SemanticInputBatch<'_>,
        start: usize,
    ) -> Flat<()> {
        let mut outputs: Vec<PhysicalBufferMut<'_>> = Vec::new();
        grow(&mut outputs, program.buffers.len())?;
        outputs.extend(
            self.buffers
                .iter_mut()
                .zip(&program.buffers)
                .map(|(bytes, schema)| PhysicalBufferMut {
                    schema: *schema,
                    bytes,
                }),
        );
        context
            .codec
            .execute(
                context.capability_set,
                program.technique,
                program.variant,
                inputs,
                start,
                &mut outputs,
            )
            .map_err(|_| EngineError::InvalidRequest.into())
    }

    fn program<'a>(&self, context: &'a FlatContext<'_>) -> Flat<&'a ProgramDescriptor> {
        let technique = crate::engine::codec::TechniqueId(self.technique);
        context
            .codec
            .program(context.capability_set, technique, self.program_variant)
            .ok_or(EngineError::InvalidRequest.into())
    }

    /// Makes room for records up to `end`, twice as many as before or more, so that a renderer
    /// seldom has to replace its buffers.
    fn reach(&mut self, end: usize) -> Flat<()> {
        for (bytes, stride) in self.buffers.iter_mut().zip(&self.strides) {
            if end * stride > bytes.len() {
                let rows = end.next_power_of_two().max(self.least);
                grow(bytes, rows * stride - bytes.len())?;
                bytes.resize(rows * stride, 0);
            }
        }
        Ok(())
    }
}

struct Encoder<'a> {
    context: &'a FlatContext<'a>,
    binding: &'a FontRenderBinding,
    program: &'a ProgramDescriptor,
    /// The program's own among `tables`.
    table: usize,
    style: &'a ResolvedStyle,
    owner: FlatOwner,
    ink: Drawable<'a>,
    strike_base: usize,
    resource: usize,
    rows: Rows,
    tables: &'a mut Vec<FlatTable>,
    columns_f32: &'a mut Vec<Vec<f32>>,
    columns_u32: &'a mut Vec<Vec<u32>>,
}

impl<'a> Encoder<'a> {
    fn new(
        context: &'a FlatContext<'a>,
        (style, owner): (&'a ResolvedStyle, FlatOwner),
        font: &fonts::Font,
        end: usize,
        tables: &'a mut Vec<FlatTable>,
        columns: (&'a mut Vec<Vec<f32>>, &'a mut Vec<Vec<u32>>),
    ) -> Flat<Self> {
        let (binding, program) = Self::program(context, font)?;
        let mut encoder = Self {
            context,
            binding,
            program,
            table: 0,
            style,
            owner,
            ink: Drawable::new(style, context, font)?,
            strike_base: 0,
            resource: 0,
            rows: Rows::default(),
            tables,
            columns_f32: columns.0,
            columns_u32: columns.1,
        };
        encoder.switch(style, font, end)?;
        Ok(encoder)
    }

    fn program(
        context: &'a FlatContext<'a>,
        font: &fonts::Font,
    ) -> Flat<(&'a FontRenderBinding, &'a ProgramDescriptor)> {
        let binding = &find_font_binding(context.bindings, font.binding)?.binding;
        let program = context
            .codec
            .program(
                context.capability_set,
                binding.technique(),
                binding.program_variant(),
            )
            .ok_or(EngineError::InvalidRequest)?;
        Ok((binding, program))
    }

    /// Ends the batch: the records to come are another font's, and reach to `end`.
    fn switch(&mut self, style: &'a ResolvedStyle, font: &fonts::Font, end: usize) -> Flat<()> {
        self.flush()?;
        let (binding, program) = Self::program(self.context, font)?;
        (self.binding, self.program) = (binding, program);
        let key = (binding.technique().0, binding.program_variant());
        let known = self
            .tables
            .iter()
            .position(|table| (table.technique, table.program_variant) == key);
        self.table = known.unwrap_or(self.tables.len());
        if known.is_none() {
            let mut table = FlatTable::new(self.context, program)?;
            // As long as the others, which can hold more than this call writes.
            let rows = self.tables.first().map_or(0, FlatTable::rows);
            table.reach(end.max(rows))?;
            grow(self.tables, 1)?;
            self.tables.push(table);
        }
        while self.columns_f32.len() < usize::from(program.f32_input_count) {
            self.columns_f32.push(alloc::vec![0.0; RECORD_BATCH]);
        }
        while self.columns_u32.len() < usize::from(program.u32_input_count) {
            self.columns_u32.push(alloc::vec![0; RECORD_BATCH]);
        }
        self.ink = Drawable::new(style, self.context, font)?;
        self.set_style(style)
    }

    /// Ends the batch: the records to come have another style.
    fn restyle(&mut self, style: &'a ResolvedStyle, font: &fonts::Font) -> Flat<()> {
        self.flush()?;
        self.ink = Drawable::new(style, self.context, font)?;
        self.set_style(style)
    }

    fn set_style(&mut self, style: &'a ResolvedStyle) -> Flat<()> {
        let strike = self
            .binding
            .strike_for(style.font_size, style.raster_pixel_ratio)
            .ok_or(EngineError::InvalidRequest)?;
        self.style = style;
        self.strike_base = strike as usize * self.binding.glyph_count() as usize;
        Ok(())
    }

    /// Ends the batch if the next record reads another resource.
    fn read(&mut self, resource: usize) -> Flat<()> {
        if self.resource != resource {
            self.flush()?;
            self.resource = resource;
        }
        Ok(())
    }

    /// Moves to `record`, which ends the batch unless it is the next one.
    fn seek(&mut self, record: usize) -> Flat<()> {
        if record != self.rows.start + self.rows.length {
            self.flush()?;
            self.rows.start = record;
        }
        Ok(())
    }

    fn push(&mut self, id: u16, names: [u32; 4], row: [f32; 6]) -> Flat<()> {
        if self.rows.length == RECORD_BATCH {
            self.flush()?;
        }
        let at = self.rows.length;
        self.rows.ids[at] = id;
        for (lane, name) in self.rows.names.iter_mut().zip(names) {
            lane[at] = name;
        }
        for (lane, value) in self.rows.lanes.iter_mut().zip(row) {
            lane[at] = value;
        }
        self.rows.length += 1;
        Ok(())
    }

    /// Runs the codec over the waiting records.
    fn flush(&mut self) -> Flat<()> {
        let length = self.rows.length;
        if length == 0 {
            return Ok(());
        }
        let binding = self.binding;
        let f32_count = usize::from(self.program.f32_input_count);
        let u32_count = usize::from(self.program.u32_input_count);
        let (f32_inputs, u32_inputs) = self.program.inputs.split_at(f32_count);
        for (source, column) in f32_inputs.iter().zip(self.columns_f32.iter_mut()) {
            self.rows.f32s(
                *source,
                binding,
                self.strike_base,
                self.resource,
                self.style,
                &mut column[..length],
            )?;
        }
        for (source, column) in u32_inputs.iter().zip(self.columns_u32.iter_mut()) {
            self.rows.u32s(
                *source,
                binding,
                self.strike_base,
                self.resource,
                (self.style, self.owner),
                &mut column[..length],
            )?;
        }
        let mut f32_fields: [&[f32]; 32] = [&[]; 32];
        let mut u32_fields: [&[u32]; 32] = [&[]; 32];
        for (field, column) in f32_fields.iter_mut().zip(&self.columns_f32[..f32_count]) {
            *field = &column[..length];
        }
        for (field, column) in u32_fields.iter_mut().zip(&self.columns_u32[..u32_count]) {
            *field = &column[..length];
        }
        self.tables[self.table].execute(
            self.context,
            self.program,
            SemanticInputBatch {
                f32_fields: &f32_fields[..f32_count],
                u32_fields: &u32_fields[..u32_count],
                record_count: length,
            },
            self.rows.start,
        )?;
        self.rows.start += length;
        self.rows.length = 0;
        Ok(())
    }
}

/// The new text of a shaped window, the glyphs it replaces and its glyphs in `probe`.
type Spliced = (Range<u32>, Range<usize>, Range<usize>);

impl Rows {
    fn table<T: Copy>(&self, table: Option<&[T]>, base: usize, out: &mut [T]) -> Flat<()> {
        let table = table
            .and_then(|table| table.get(base..))
            .ok_or(EngineError::InvalidRequest)?;
        for (out, id) in out.iter_mut().zip(&self.ids) {
            *out = *table
                .get(usize::from(*id))
                .ok_or(EngineError::InvalidRequest)?;
        }
        Ok(())
    }

    fn f32s(
        &self,
        source: InputSource,
        binding: &FontRenderBinding,
        strike_base: usize,
        resource: usize,
        style: &ResolvedStyle,
        out: &mut [f32],
    ) -> Flat<()> {
        let field = source.field;
        match source.scope {
            InputScope::Glyph => return self.table(binding.glyph_f32().field(field), 0, out),
            InputScope::Strike => {
                return self.table(binding.strike_f32().field(field), strike_base, out);
            }
            InputScope::Resource => {
                let value = binding
                    .resource_f32()
                    .field(field)
                    .and_then(|table| table.get(resource))
                    .ok_or(EngineError::InvalidRequest)?;
                out.fill(*value);
                return Ok(());
            }
            InputScope::Semantic => {}
        }
        let foreground = apply_opacity(style.foreground_rgba, style.opacity);
        let linear =
            |at: u32| f32::from_bits(SRGB8_TO_LINEAR_BITS[((foreground >> at) & 0xff) as usize]);
        match field {
            SEMANTIC_F32_INLINE_START => out.copy_from_slice(&self.lanes[0][..out.len()]),
            SEMANTIC_F32_BLOCK_START => out.copy_from_slice(&self.lanes[1][..out.len()]),
            SEMANTIC_F32_INLINE_EXTENT => out.copy_from_slice(&self.lanes[2][..out.len()]),
            SEMANTIC_F32_BLOCK_EXTENT => out.copy_from_slice(&self.lanes[3][..out.len()]),
            SEMANTIC_F32_INLINE_ORIGIN => out.copy_from_slice(&self.lanes[4][..out.len()]),
            SEMANTIC_F32_BLOCK_ORIGIN => out.copy_from_slice(&self.lanes[5][..out.len()]),
            SEMANTIC_F32_FONT_SIZE => out.fill(style.font_size),
            SEMANTIC_F32_RASTER_PIXEL_RATIO => out.fill(style.raster_pixel_ratio),
            SEMANTIC_F32_INVERSE_FONT_SIZE => out.fill(1.0 / style.font_size),
            SEMANTIC_F32_FOREGROUND_RED => out.fill(linear(0)),
            SEMANTIC_F32_FOREGROUND_GREEN => out.fill(linear(8)),
            SEMANTIC_F32_FOREGROUND_BLUE => out.fill(linear(16)),
            SEMANTIC_F32_FOREGROUND_ALPHA => {
                out.fill((f64::from(foreground >> 24) / 255.0) as f32);
            }
            SEMANTIC_F32_OUTLINE_WIDTH_EM => {
                out.fill(style.outline_width * (1.0 / style.font_size))
            }
            SEMANTIC_F32_SHADOW_OFFSET_X_EM => {
                out.fill(style.shadow_offset_x * (1.0 / style.font_size));
            }
            SEMANTIC_F32_SHADOW_OFFSET_Y_EM => {
                out.fill(style.shadow_offset_y * (1.0 / style.font_size));
            }
            _ => return Err(EngineError::InvalidRequest.into()),
        }
        Ok(())
    }

    fn u32s(
        &self,
        source: InputSource,
        binding: &FontRenderBinding,
        strike_base: usize,
        resource: usize,
        (style, owner): (&ResolvedStyle, FlatOwner),
        out: &mut [u32],
    ) -> Flat<()> {
        let field = source.field;
        match source.scope {
            InputScope::Glyph => return self.table(binding.glyph_u32().field(field), 0, out),
            InputScope::Strike => {
                return self.table(binding.strike_u32().field(field), strike_base, out);
            }
            InputScope::Resource => {
                let value = binding
                    .resource_u32()
                    .field(field)
                    .and_then(|table| table.get(resource))
                    .ok_or(EngineError::InvalidRequest)?;
                out.fill(*value);
                return Ok(());
            }
            InputScope::Semantic => {}
        }
        match field {
            SEMANTIC_U32_FOREGROUND_RGBA => {
                out.fill(apply_opacity(style.foreground_rgba, style.opacity));
            }
            SEMANTIC_U32_OUTLINE_RGBA => {
                out.fill(apply_opacity(style.outline_rgba, style.opacity));
            }
            SEMANTIC_U32_SHADOW_RGBA => {
                out.fill(apply_opacity(style.shadow_rgba, style.opacity));
            }
            SEMANTIC_U32_STABLE_GLYPH_ID => out.copy_from_slice(&self.names[0][..out.len()]),
            SEMANTIC_U32_CLUSTER_ID => out.copy_from_slice(&self.names[1][..out.len()]),
            // From its segment's first; the placement row holds how many come before that.
            SEMANTIC_U32_GLYPH_INDEX => out.copy_from_slice(&self.names[2][..out.len()]),
            SEMANTIC_U32_PLACEMENT_SLOT => out.copy_from_slice(&self.names[3][..out.len()]),
            SEMANTIC_U32_TRANSFORM_INDEX => out.fill(owner.transform_index),
            SEMANTIC_U32_REGION_ID => out.fill(owner.region_id),
            SEMANTIC_U32_FLOW_THREAD_ID => out.fill(owner.flow_thread_id),
            _ => return Err(EngineError::InvalidRequest.into()),
        }
        Ok(())
    }
}
