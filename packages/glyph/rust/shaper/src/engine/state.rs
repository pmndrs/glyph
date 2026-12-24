use crate::cold_growth::ColdGrowth as _;
use alloc::{boxed::Box, vec::Vec};

use super::id_map::IdMap;
use core::{cell::RefCell, num::NonZeroU32};

use crate::{
    STATUS_RESULT_TOO_LARGE, ShapeRangeRef, ShapeRunRef, ShaperRegistry,
    bidi::{BidiAnalysis, BidiError, DIRECTION_AUTO, analyze_into as analyze_bidi_into},
    unicode::{UnicodeAnalysis, UnicodeError},
    valid_utf16_boundary,
};

use super::{
    cluster_state::{
        CLUSTER_ALLOWED_BREAK, CLUSTER_BREAK_CORRECTION, CLUSTER_SPACE, CanonicalClusterView,
        ClusterArena, ClusterBuildInput, LayoutDirtyRanges, LayoutRunSourceKind, NO_SOURCE_RUN,
        RunCanonicalInput, RunWindow, SHAPING_CONTEXT, SourceRunSplice,
    },
    codec::{CapabilitySetId, ValidatedCodec},
    codec_gather::{
        CodecGatherWorkspace, DEFAULT_GATHER_RECORD_CAPACITY, GatherError, InlinePlanInput,
        ProjectedPlanInput, RetainedGather, RetainedGatherOwner,
    },
    flow_composition::{EllipsisReplacement, FlowFragment, FlowLayoutArena, NO_BOUNDARY},
    flow_geometry::{FlowGeometryArena, LocalizedGeometryChange},
    font_binding::FontRenderBinding,
    frame::{
        CommittedUpdate, MeasuredParagraph, OVERFLOW_ELLIPSIS, OVERFLOW_VISIBLE, PreparedUpdate,
        RootRevision, UpdateRequest, WRAP_WORD,
    },
    identity_index::IdentityIndex,
    inline_leaf::{InlineLeaf, PreparedLayout},
    line_composition::{BreakCorrections, Correction},
    placement_slot_arena::{PlacementSlotArena, PlacementSlotError},
    placement_state::{GlyphSource, LayoutRunOwner, PlacementIdentity, PlacementSegment},
    positioning::{PositionedGlyphArena, PositionedSourceContext},
    render_plan::RenderPlanView,
    render_plan_compiler::{RenderPlanCompiler, RenderPlanCompilerError},
    retained_rope::RopeEditError,
    semantic_wire::RecordSpan,
    session_placement::{SessionPlacementInput, SessionPlacementRow},
    shaping_state::{
        BoundaryShape, BoundaryShapeArena, GLYPH_FLAG_UNSAFE_TO_CONCAT, ShapeArena, ShapedRun,
        ShapingRun, ShapingRunArena,
    },
    sort,
    staged::{Staged, StyleStage, TextStage},
    style_state::{
        DEFAULT_STYLE_CAPACITY, MutationKey, MutationTopologyScratch, ResolutionScope, StyleArena,
        StyleInvalidation, StyleTopologyRecord,
    },
};

/// What a rejected frame can name about its own cause.
///
/// Both identifiers are the ones the REQUEST used, so a host can map them straight back to the
/// paragraph and style it authored. Zero means "not attributed": a rejection raised inside the
/// per-paragraph pipeline learns its paragraph only when the paragraph loop attaches it, and not
/// every cause names a style. Neither identifier is ever legitimately zero -- paragraph ids are
/// allocated from one and the style compiler numbers the root style one -- so zero is free to mean
/// absent without colliding with a real record.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct FrameFault {
    pub paragraph_id: u32,
    pub style_id: u32,
}

impl FrameFault {
    pub(crate) const fn style(style_id: u32) -> Self {
        Self {
            paragraph_id: 0,
            style_id,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EngineError {
    InvalidHandle,
    HandleConflict,
    CodecMissing,
    FontStackMissing,
    RootConflict,
    RootMissing,
    RevisionConflict,
    RevisionExhausted,
    /// The request was rejected for a cause the engine does not classify further: a malformed
    /// request encoding, or an arena invariant the caller cannot select through the public API.
    /// Every cause a caller can act on has its own variant below; this one never names one.
    InvalidRequest,
    ResultTooLarge,
    /// A renderer tried to dispose a codec or font stack still named by committed root state.
    RegistrationInUse,
    /// A style's `[start, end)` is inverted, reaches past the end of the paragraph's text, or lands
    /// inside a UTF-16 surrogate pair.
    StyleRangeInvalid(FrameFault),
    /// A style boundary falls inside an extended grapheme cluster. The engine resolves exactly one
    /// style per cluster, so it cannot honour the split.
    StyleSplitsCluster(FrameFault),
    /// Two styles partially overlap. Styles must be disjoint or fully nested.
    StyleNestingInvalid(FrameFault),
    /// The paragraph does not carry exactly one root style spanning its whole text with every
    /// root-required field stated.
    StyleRootInvalid(FrameFault),
    /// A style names a font stack handle that is not registered.
    StyleFontStackMissing(FrameFault),
    /// A font referenced by the laid-out text has no registered metrics.
    FontMetricsMissing(FrameFault),
    /// The flat engine does not have this yet: one of `crate::UNSUPPORTED`.
    Unsupported(&'static str),
}

impl EngineError {
    /// Attaches the paragraph a rejection belongs to, when the rejection names one and the pipeline
    /// stage that raised it could not know which paragraph it was working on.
    pub(crate) fn in_paragraph(self, paragraph_id: u32) -> Self {
        self.map_fault(|fault| FrameFault {
            paragraph_id: if fault.paragraph_id == 0 {
                paragraph_id
            } else {
                fault.paragraph_id
            },
            style_id: fault.style_id,
        })
    }

    /// The identifiers this rejection names, all zero when it names none.
    pub fn fault(self) -> FrameFault {
        match self {
            Self::StyleRangeInvalid(fault)
            | Self::StyleSplitsCluster(fault)
            | Self::StyleNestingInvalid(fault)
            | Self::StyleRootInvalid(fault)
            | Self::StyleFontStackMissing(fault)
            | Self::FontMetricsMissing(fault) => fault,
            _ => FrameFault::default(),
        }
    }

    fn map_fault(self, attach: impl FnOnce(FrameFault) -> FrameFault) -> Self {
        match self {
            Self::StyleRangeInvalid(fault) => Self::StyleRangeInvalid(attach(fault)),
            Self::StyleSplitsCluster(fault) => Self::StyleSplitsCluster(attach(fault)),
            Self::StyleNestingInvalid(fault) => Self::StyleNestingInvalid(attach(fault)),
            Self::StyleRootInvalid(fault) => Self::StyleRootInvalid(attach(fault)),
            Self::StyleFontStackMissing(fault) => Self::StyleFontStackMissing(attach(fault)),
            Self::FontMetricsMissing(fault) => Self::FontMetricsMissing(attach(fault)),
            other => other,
        }
    }
}

#[derive(Default)]
pub struct TextEngine {
    codecs: IdMap<ValidatedCodec>,
    font_bindings: Vec<RegisteredFontBinding>,
    font_stacks: Vec<RegisteredFontStack>,
    planners: IdMap<PlannerState>,
    invalidated_roots: IdMap<RootHighWater>,
    gather: CodecGatherWorkspace,
    gather_cache: Option<GatherCacheKey>,
    prepared_gather_cache: Option<GatherCacheKey>,
    /// The next glyph id of the flat paragraphs, which share them.
    #[cfg(feature = "flat")]
    next_flat_id: core::cell::Cell<u32>,
    /// Updates of new roots only take text, styles and constraints: the flat engine lays them out.
    pub(crate) inputs_only: bool,
}

#[derive(Clone, Copy, Default)]
struct RootHighWater {
    next_glyph_id: u32,
    next_content_revision: u32,
    acknowledged_publication_generation: u32,
}

struct RegisteredFontBinding {
    handle: u32,
    shaping_handle: u32,
    binding: FontRenderBinding,
}

struct RegisteredFontStack {
    handle: u32,
    fonts: Vec<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct FallbackSpan {
    source_run: u32,
    text_start: u32,
    text_end: u32,
    font_index: u16,
    binding_handle: u32,
    font_handle: u32,
}

enum InlineAttempt {
    Skipped,
    Prepared,
    Unchanged,
    /// The same captured HarfRust result has been staged as General's shape input.
    GeneralShape,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ClusterRecord {
    source_run: u32,
    cluster: u32,
    missing: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct TextEdit {
    old_start: usize,
    old_end: usize,
    new_start: usize,
    new_end: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ShapeWindow {
    old_start: u32,
    old_end: u32,
    /// Where the window's shaping starts: one cluster ahead of `new_start`, so the flags on the
    /// window's first cluster record what the unchanged text before it does to it.
    probe_start: u32,
    new_start: u32,
    new_end: u32,
    probe_end: u32,
    old_glyph_start: usize,
    old_glyph_end: usize,
    /// Whether an end is a boundary between two clusters that stand alone rather than one no
    /// glyph flags unsafe to concatenate: only an edit's window has such ends.
    start_alone: bool,
    end_alone: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ShapeAttempt {
    Prepared,
    RetryWholeRun,
    /// The fresh shape refused these ends of an edit's window.
    Widen {
        start: bool,
        end: bool,
    },
    NeedsFallback,
}

/// How a fresh shape's agreement to the windows' ends is checked.
#[derive(Clone, Copy, PartialEq, Eq)]
enum VerifyWindows {
    /// The window is the run.
    No,
    /// Same-length edits between boundaries no glyph flags.
    Sparse,
    /// One edit's window.
    Edit,
}

/// HarfRust buffer flags of every shaping whose glyphs the paragraph's shape retains:
/// `PRODUCE_UNSAFE_TO_CONCAT` and the fork's `PRODUCE_UNSAFE_TO_CONCAT_BEYOND_PAIRS`.
const SHAPE_FLAGS: u32 = 0x140;

impl TextEdit {
    fn is_same_length(self) -> bool {
        self.old_end.saturating_sub(self.old_start) == self.new_end.saturating_sub(self.new_start)
    }
}

#[derive(Clone, Copy)]
struct BoundaryCandidate {
    source_run: usize,
    cluster_start: usize,
    source_binding_handle: u32,
    source_font_handle: u32,
    ellipsis_binding_handle: u32,
    ellipsis_font_handle: u32,
    source_advance: f64,
    ellipsis_advance: f64,
}

#[derive(Default)]
struct PlannerState {
    /// `TextEngine::inputs_only` when the root was made.
    inputs_only: bool,
    revision: RootRevision,
    preparation_revision: u32,
    published_preparation_revision: u32,
    acknowledged_publication_generation: u32,
    placement_acknowledgement_rebased: bool,
    measure_generation: u32,
    codec_binding: Option<CodecBinding>,
    /// Stable keys of semantic nodes owned by the current preparation transaction.
    pending_preparation_ids: Vec<u32>,
    /// Successfully prepared owners awaiting publication; membership is the paragraph's dirty flag.
    unpublished_preparation_ids: Vec<u32>,
    plan: RenderPlanCompiler,
    semantic_records: Vec<super::semantic_view::SemanticRecord>,
    next_glyph_id: u32,
    pending_next_glyph_id: u32,
    next_content_revision: u32,
    pending_next_content_revision: u32,
    next_paragraph_incarnation: u32,
    pending_next_paragraph_incarnation: u32,
    placement_slots: PlacementSlotArena<PlacementLogicalKey>,
    desired_placements: Vec<PlacementLogicalKey>,
    session_placement_rows: Vec<SessionPlacementRow>,
    placement_slot_count: u32,
    pending_placement_slot_count: u32,
    spare_paragraph: Option<ParagraphState>,
    /// Sorted by id. Boxed so that creating or removing one paragraph moves pointers, not every
    /// retained paragraph's stages: mount cost must not depend on how many paragraphs a root holds.
    paragraphs: Vec<Box<RetainedParagraph>>,
    ordered_paragraphs: Vec<ParagraphOrder>,
    pending_ordered_paragraphs: Vec<ParagraphOrder>,
    /// Source count from the last undecorated gather; authorized only by its exact cache key.
    gathered_source_count: Option<usize>,
    /// Occurrence ranges are tied to the arena's Rust-canonical committed order.
    placement_ranges_current: bool,
    pending_placement_ranges_refresh: bool,
    semantic_input_spans: Vec<ParagraphInputSpans>,
    order_sort_scratch: Vec<(u64, u32)>,
    rank_sort_scratch: Vec<(u64, u32)>,
    lifecycle_id_scratch: Vec<(u64, u32)>,
    lifecycle_membership_scratch: Vec<u32>,
    /// Reused when validating styles for a paragraph not yet retained by this planner.
    style_validation_mutation_scratch: Vec<MutationKey>,
    style_validation_sort_pair_scratch: Vec<(u64, u32)>,
    style_validation_topology_scratch: Vec<StyleTopologyRecord>,
    /// Sorted request-local metadata; owned buffers exist only when an accepted pending value
    /// must remain intact during full caller preflight.
    preflight_text_candidates: Vec<PreflightTextCandidate>,
    preflight_edit_scratch: Vec<TextEdit>,
    style_validation_order_scratch: Vec<usize>,
    style_validation_nesting_scratch: Vec<u32>,
    style_validation_sort_pairs_pass: Vec<(u64, u32)>,
    ranked_paragraphs: Vec<RankedParagraph>,
    reorder_stable_ids: Vec<u32>,
    lifecycle_prepared: bool,
    lifecycle_changed: bool,
    compositing_independent: bool,
    pending_compositing_independent: bool,
}

/// Request-scoped routing for text and its Unicode prefix. Most candidates live directly in the
/// paragraph's inactive buffers; this owns buffers only when those buffers already hold a valid
/// pending candidate that must survive until full caller preflight succeeds.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum CandidateBuffers {
    #[default]
    Owned,
    ExistingPending {
        unit_ids_mirror_committed: bool,
    },
    SparePending,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum CandidateUnicode {
    #[default]
    ReuseCommitted,
    Prepared,
}

#[derive(Default)]
struct PreflightTextCandidate {
    paragraph_id: u32,
    buffers: CandidateBuffers,
    unicode_state: CandidateUnicode,
    edit_start: usize,
    edit_end: usize,
    text: Vec<u16>,
    unicode: UnicodeAnalysis,
}

impl PreflightTextCandidate {
    fn uses_pending_buffers(&self) -> bool {
        matches!(
            self.buffers,
            CandidateBuffers::ExistingPending { .. } | CandidateBuffers::SparePending
        )
    }

    fn pending_unit_ids_are_mirrored(&self) -> bool {
        matches!(
            self.buffers,
            CandidateBuffers::ExistingPending {
                unit_ids_mirror_committed: true
            }
        )
    }
}

fn preflight_text_candidate_mut(
    candidates: &mut [PreflightTextCandidate],
    paragraph_id: u32,
) -> Option<&mut PreflightTextCandidate> {
    let index = candidates
        .binary_search_by_key(&paragraph_id, |candidate| candidate.paragraph_id)
        .ok()?;
    candidates.get_mut(index)
}

fn clear_preflight_text_candidates(candidates: &mut Vec<PreflightTextCandidate>) {
    // Candidates are request-owned; dropping their rows releases any old pending capacity
    // swapped out during preparation while retaining the outer vector's metadata capacity.
    candidates.clear();
}

struct RetainedParagraph {
    id: u32,
    incarnation: ParagraphIncarnation,
    placement: ParagraphPlacement,
    pending_placement: Option<ParagraphPlacement>,
    pending_remove: bool,
    created: bool,
    positioned_changed: bool,
    preparation_changed_since_publication: bool,
    gather_range: Option<super::codec_gather::GatherRange>,
    /// Owner kind at the last renderer publication, including after measure-only adoption.
    published_owner_inline: Option<bool>,
    /// Renderer-order index adopted with lifecycle order, never authored preparation order.
    renderer_order_index: usize,
    placement_range: RecordSpan,
    state: ParagraphState,
}

impl RetainedParagraph {
    /// A paragraph created by this request. Out of line so the state is moved into the box as
    /// one copy rather than field by field inside the caller.
    #[inline(never)]
    fn created(
        id: u32,
        incarnation: ParagraphIncarnation,
        order: u32,
        state: ParagraphState,
    ) -> Box<Self> {
        let placement = ParagraphPlacement {
            order,
            scope: 0,
            rank: 0.0,
        };
        Box::new(Self {
            id,
            incarnation,
            placement,
            pending_placement: Some(placement),
            pending_remove: false,
            created: true,
            positioned_changed: false,
            preparation_changed_since_publication: false,
            gather_range: None,
            published_owner_inline: None,
            renderer_order_index: usize::MAX,
            placement_range: RecordSpan::default(),
            state,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct ParagraphIncarnation(NonZeroU32);

impl ParagraphIncarnation {
    fn allocate(next: &mut u32) -> Result<Self, EngineError> {
        let value = (*next).max(1);
        let incarnation = NonZeroU32::new(value).ok_or(EngineError::RevisionExhausted)?;
        *next = value.checked_add(1).ok_or(EngineError::RevisionExhausted)?;
        Ok(Self(incarnation))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct PlacementLogicalKey {
    paragraph: ParagraphIncarnation,
    run_owner: LayoutRunOwner,
    run_source: LayoutRunSourceKind,
    identity: PlacementIdentity,
    segment_anchor: u32,
    source_anchor: u32,
    numeric_block_ordinal: u32,
    glyph_source: GlyphSource,
}

/// Field order, as a derive would compare. Out of line: a derived comparison of eight fields was
/// inlined about thirty times into the placement arena's sort and merge loops.
impl Ord for PlacementLogicalKey {
    #[inline(never)]
    fn cmp(&self, other: &Self) -> core::cmp::Ordering {
        let fields = |key: &Self| {
            (
                key.paragraph,
                key.run_owner,
                key.run_source,
                key.identity,
                key.segment_anchor,
                key.source_anchor,
                key.numeric_block_ordinal,
                key.glyph_source,
            )
        };
        fields(self).cmp(&fields(other))
    }
}

impl PartialOrd for PlacementLogicalKey {
    fn partial_cmp(&self, other: &Self) -> Option<core::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ParagraphOrder {
    order: u32,
    id: u32,
}

#[derive(Clone, Copy)]
enum RetainedOrderPurpose {
    Gather,
    ReplacementGather,
    Placement,
}

struct LifecyclePlan {
    creates: usize,
    removals: usize,
    placement_changes: usize,
    ordered: Vec<ParagraphOrder>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct ParagraphPlacement {
    order: u32,
    scope: u32,
    rank: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct RankedParagraph {
    scope: u32,
    id: u32,
    rank: f64,
    slot: u32,
    /// The member's authored root order: it travels with the id to the slot the rank assigns,
    /// so the next lifecycle request sorts every paragraph back to its own place first.
    order: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct ParagraphInputSpans {
    id: u32,
    text: RecordSpan,
    styles: RecordSpan,
    constraints: RecordSpan,
    inline_objects: RecordSpan,
}

#[derive(Clone, Copy)]
enum ParagraphInputKind {
    Text,
    Style,
    Constraint,
    InlineObject,
}

#[derive(Clone, Copy)]
enum ParagraphInputScope {
    Single(u32),
    Indexed,
}

impl ParagraphInputSpans {
    fn is_empty(self) -> bool {
        self.text.is_empty()
            && self.styles.is_empty()
            && self.constraints.is_empty()
            && self.inline_objects.is_empty()
    }

    fn span_mut(&mut self, kind: ParagraphInputKind) -> &mut RecordSpan {
        match kind {
            ParagraphInputKind::Text => &mut self.text,
            ParagraphInputKind::Style => &mut self.styles,
            ParagraphInputKind::Constraint => &mut self.constraints,
            ParagraphInputKind::InlineObject => &mut self.inline_objects,
        }
    }
}

/// Whether `intrinsic_flow_layout_scratch` holds the unbounded layout of the measured
/// revision, which a measurement of an overflowed paragraph reads its full content extent
/// from. Derived during preparation and adopted with that same revision.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum IntrinsicInspection {
    #[default]
    None,
    Flow,
}

/// Edits a paragraph's word and sentence lanes are carried through without a query reading
/// them. Past this the lanes are dropped, and the next query computes them whole.
const BOUNDARY_LANE_IDLE_EDITS: u8 = 32;

#[derive(Default)]
struct ParagraphState {
    /// Accumulated by every preparation and cleared when a publication consumes this paragraph.
    change_since_publication: ParagraphChange,
    #[cfg(test)]
    disable_inline: bool,
    /// Reshape an edited run whole, as a cold shape would, instead of in windows.
    #[cfg(test)]
    force_whole_run_shape: bool,
    #[cfg(test)]
    fail_after_shape_once: bool,
    #[cfg(test)]
    preparation_count: usize,
    #[cfg(test)]
    text_mutation_apply_count: usize,
    text: Staged<TextStage>,
    /// Whether the pending buffers are a byte-identical copy of the committed ones, so a
    /// mutation batch can skip re-seeding them.
    pending_text_mirrors_committed: bool,
    text_edits: Vec<TextEdit>,
    /// The request's mutations as separate edits, ascending, when `text_edits` bounds them in
    /// one: what lets the shape stage reshape several runs alone.
    text_edit_parts: Vec<TextEdit>,
    styles: Staged<StyleStage>,
    unicode: Staged<UnicodeAnalysis>,
    unicode_reused_for_text_edit: bool,
    /// Text edits since a word or sentence query last read the boundary lanes.
    boundary_lane_idle_edits: u8,
    bidi: Staged<BidiAnalysis>,
    shaping_runs: Staged<ShapingRunArena>,
    prepared_layout: Staged<PreparedLayout>,
    shape: Staged<ShapeArena>,
    shape_window_scratch: Vec<ShapeWindow>,
    layout_dirty: LayoutDirtyRanges,
    incremental_shape_source_run: Option<u32>,
    /// The source runs a multi-run incremental shape reshaped whole, ascending; empty unless
    /// that path prepared the shape.
    incremental_shape_source_runs: Vec<u32>,
    /// When the edits split or merged shaping runs: the new runs that replaced the previous
    /// runs, which the shape stage reshaped whole. `incremental_shape_source_runs` lists the
    /// new ones.
    incremental_shape_replaced: Option<(core::ops::Range<u32>, core::ops::Range<u32>)>,
    clusters: Staged<ClusterArena>,
    glyph_identity_index: IdentityIndex,
    layout_run_identity_index: IdentityIndex,
    next_run_canonical_revision: u32,
    pending_source_run_canonical_revision: u32,
    pending_next_run_canonical_revision: u32,
    geometry: Staged<FlowGeometryArena>,
    flow_layout: Staged<FlowLayoutArena>,
    intrinsic_geometry_scratch: FlowGeometryArena,
    intrinsic_flow_layout_scratch: FlowLayoutArena,
    intrinsic_widths_cache: Option<(u8, super::cluster_state::IntrinsicWidths)>,
    intrinsic_flow_slot_scratch: super::flow_geometry::InlineSlotArena,
    intrinsic_inspection: Staged<IntrinsicInspection>,
    intrinsic_boundary_shape: BoundaryShapeArena,
    boundary_shape: BoundaryShapeArena,
    /// The committed boundary glyphs' stable ids, indexed for the flow being prepared.
    previous_edge_ids: Vec<EdgeId>,
    pending_boundary_shape: BoundaryShapeArena,
    boundary_shape_scratch: ShapeArena,
    ellipsis_shape_scratch: ShapeArena,
    ellipsis_text_scratch: Vec<u16>,
    positioned: Staged<PositionedGlyphArena>,
    flow_slot_scratch: super::flow_geometry::InlineSlotArena,
    fallback_spans: Vec<FallbackSpan>,
    pending_fallback_spans: Vec<FallbackSpan>,
    fallback_span_scratch: Vec<FallbackSpan>,
    fallback_cluster_scratch: Vec<ClusterRecord>,
    sort_pair_scratch: Vec<(u64, u32)>,
    style_sort_pair_scratch: Vec<(u64, u32)>,
    style_mutation_scratch: Vec<MutationKey>,
    style_order_scratch: Vec<usize>,
    style_nesting_scratch: Vec<u32>,
    style_resolution_scratch: Vec<ResolutionScope>,
    style_invalidation: StyleInvalidation,
    /// Whether positions describe the current flow, and what owed positioning compares against.
    positioning: deferred_positioning::PositioningState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct CodecBinding {
    handle: u32,
    fingerprint: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct GatherCacheKey {
    root_id: u32,
    revision: RootRevision,
    codec_handle: u32,
    codec_fingerprint: u64,
    capability_set: u32,
}

impl PlannerState {
    fn references_font_stack(&self, handle: u32) -> bool {
        self.paragraphs.iter().any(|paragraph| {
            paragraph
                .state
                .styles
                .active()
                .arena
                .references_font_stack(handle)
        })
    }

    #[cfg(test)]
    fn first_paragraph_state(&self) -> Option<&ParagraphState> {
        self.ordered_paragraphs
            .first()
            .and_then(|ordered| self.paragraph(ordered.id))
            .map(|paragraph| &paragraph.state)
            .or_else(|| self.paragraphs.first().map(|paragraph| &paragraph.state))
            .or(self.spare_paragraph.as_ref())
    }

    /// One out-of-line search behind the dozens of `paragraph`/`paragraph_mut` call sites.
    #[inline(never)]
    fn paragraph_index(&self, id: u32) -> Option<usize> {
        self.paragraphs
            .binary_search_by_key(&id, |paragraph| paragraph.id)
            .ok()
    }

    fn paragraph(&self, id: u32) -> Option<&RetainedParagraph> {
        self.paragraph_index(id)
            .map(|index| &*self.paragraphs[index])
    }

    fn paragraph_mut(&mut self, id: u32) -> Option<&mut RetainedParagraph> {
        self.paragraph_index(id)
            .map(|index| &mut *self.paragraphs[index])
    }
}

impl ParagraphState {
    /// An empty paragraph, built in one place. The state has well over a hundred fields; an
    /// inlined `default()` is about 10 kB of constant stores at each call site.
    #[inline(never)]
    fn empty() -> Self {
        Self::default()
    }

    fn active_inline(&self) -> Option<&InlineLeaf> {
        match self.prepared_layout.active() {
            PreparedLayout::Inline(leaf) => Some(leaf),
            PreparedLayout::General => None,
        }
    }

    fn active_outlined_count(&self) -> usize {
        self.active_inline().map_or_else(
            || self.positioned.active().outlined_count(),
            InlineLeaf::outlined_count,
        )
    }

    fn active_placement_segments(&self) -> &[PlacementSegment] {
        if let Some(leaf) = self.active_inline() {
            leaf.placement.segment_rows()
        } else {
            self.positioned.active().placement_segments()
        }
    }

    fn active_placement_translations(&self) -> &[super::placement_state::SegmentTranslation] {
        if let Some(leaf) = self.active_inline() {
            leaf.placement_translations()
        } else {
            self.positioned.active().placement_translations()
        }
    }

    fn active_placement_handle(
        &self,
        index: usize,
    ) -> Option<super::placement_slot_arena::PlacementHandle> {
        if let Some(leaf) = self.active_inline() {
            leaf.placement_handle(index)
        } else {
            self.positioned.active().placement_handle(index)
        }
    }

    fn active_placement_instance_count(&self) -> Result<usize, EngineError> {
        if let Some(leaf) = self.active_inline() {
            leaf.placement.instance_count()
        } else {
            self.positioned.active().placement_instance_count()
        }
    }
}

fn unicode_error(error: UnicodeError) -> EngineError {
    match error {
        UnicodeError::InvalidUtf16 => EngineError::InvalidRequest,
        UnicodeError::ResultTooLarge => EngineError::ResultTooLarge,
    }
}

fn bidi_error(error: BidiError) -> EngineError {
    match error {
        BidiError::InvalidDirection => EngineError::InvalidRequest,
        BidiError::ResultTooLarge => EngineError::ResultTooLarge,
    }
}

fn shaper_error(status: u32) -> EngineError {
    if status == STATUS_RESULT_TOO_LARGE {
        EngineError::ResultTooLarge
    } else {
        EngineError::InvalidRequest
    }
}

fn reserve_vec<T>(values: &mut Vec<T>, capacity: usize) -> Result<(), EngineError> {
    if values.capacity() < capacity {
        values
            .try_reserve_exact_cold(capacity.saturating_sub(values.len()))
            .map_err(|_| EngineError::ResultTooLarge)?;
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TextMutationError {
    Invalid,
    Allocation,
}

fn plan_error(error: RenderPlanCompilerError) -> EngineError {
    if error.is_result_too_large() {
        EngineError::ResultTooLarge
    } else {
        EngineError::InvalidRequest
    }
}

fn placement_slot_error(error: PlacementSlotError) -> EngineError {
    match error {
        PlacementSlotError::GenerationExhausted | PlacementSlotError::SlotExhausted => {
            EngineError::RevisionExhausted
        }
        PlacementSlotError::AllocationFailed | PlacementSlotError::ArithmeticOverflow => {
            EngineError::ResultTooLarge
        }
        PlacementSlotError::InvalidPublicationGeneration
        | PlacementSlotError::AcknowledgementRegressed => EngineError::RevisionConflict,
        PlacementSlotError::AlreadyPrepared
        | PlacementSlotError::NotPrepared
        | PlacementSlotError::DuplicateLogicalKey => EngineError::InvalidRequest,
    }
}

/// The typography for one flow thread; absent threads carry defaults so
/// retained lines from removed constraints position unchanged.
fn thread_typography(
    geometry: &FlowGeometryArena,
    flow_thread_id: u32,
) -> super::positioning::ThreadTypography {
    geometry
        .constraints
        .iter()
        .find(|constraint| constraint.flow_thread_id == flow_thread_id)
        .map_or_else(Default::default, super::positioning::constraint_typography)
}

fn gather_error(error: GatherError) -> EngineError {
    match error {
        GatherError::AllocationFailed => EngineError::ResultTooLarge,
        GatherError::InvalidSemanticShape
        | GatherError::FontBindingMissing
        | GatherError::GlyphBindingMissing
        | GatherError::ResourceBindingMissing
        | GatherError::ProgramMissing
        | GatherError::SourceFieldMissing => EngineError::InvalidRequest,
    }
}

#[cfg(feature = "oracle")]
pub mod oracle;

mod boundary;
mod break_corrections;
mod change_class;
mod clusters;
mod deferred_positioning;
mod editing_source;
#[cfg(feature = "flat")]
pub mod flat;
mod flow;
mod gather;
mod glyph_copy;
mod inline;
mod lifecycle;
mod measurement;
mod pipeline;
mod placement;
mod planner_inputs;
mod planner_order;
mod preflight_text;
mod prepare_paragraphs;
mod publication;
mod registry;
mod roots;
mod shape;
mod shape_realign;
mod shape_scope;
mod text_identity;
mod text_mutation;
mod text_stage;
mod unicode_stage;
mod update;
use boundary::*;
use break_corrections::*;
#[cfg(test)]
use change_class::ChangeClass;
pub(crate) use change_class::{DirtyInterval, ParagraphChange};
use clusters::*;
pub use editing_source::ParagraphSource;
use gather::*;
use lifecycle::*;
use measurement::*;
use pipeline::*;
use planner_inputs::*;
use planner_order::*;
use preflight_text::*;
#[cfg(any(target_arch = "wasm32", feature = "oracle", test))]
pub(crate) use prepare_paragraphs::{MeasuredParagraphs, PreparationTarget};
use registry::*;
use shape::*;
use shape_scope::*;
use text_identity::*;
use text_mutation::*;
use text_stage::*;
use update::*;

#[cfg(test)]
mod unsafe_break_tests;

#[cfg(test)]
mod tests {
    use super::super::frame::OVERFLOW_CLIP;
    use super::super::positioning::{SEMANTIC_F32_FIELD_COUNT, SEMANTIC_U32_FIELD_COUNT};
    use super::super::semantic_wire::ParagraphOrderMutationBatch;
    use crate::engine::style_state::ResolvedStyle;
    use read_fonts::TableProvider;

    use super::*;

    #[test]
    fn full_replacement_discovers_scalar_aligned_insertions_and_removals_in_rust() {
        let committed = TextStage {
            units: vec![b'a' as u16, b'b' as u16, b'c' as u16, b'd' as u16],
            unit_ids: vec![1, 2, 3, 4],
            next_unit_id: 5,
        };
        let mut inserted = TextStage {
            units: vec![
                b'a' as u16,
                b'b' as u16,
                b'X' as u16,
                b'Y' as u16,
                b'c' as u16,
                b'd' as u16,
            ],
            unit_ids: committed.unit_ids.clone(),
            next_unit_id: committed.next_unit_id,
        };
        let mut edits = Vec::new();
        collect_text_edits(
            &committed.units,
            &inserted.units,
            TextReconciliation::FullReplacement,
            &mut edits,
            0,
        )
        .unwrap();
        reconcile_text_identities(
            &committed,
            &mut inserted,
            &edits,
            Some(TextReconciliation::FullReplacement),
        )
        .unwrap();
        assert_eq!(inserted.unit_ids, [1, 2, 5, 6, 3, 4]);
        assert_eq!(edits.len(), 1);
        assert_eq!(
            (
                edits[0].old_start,
                edits[0].old_end,
                edits[0].new_start,
                edits[0].new_end
            ),
            (2, 2, 2, 4)
        );

        let mut removed = TextStage {
            units: committed.units.clone(),
            unit_ids: inserted.unit_ids,
            next_unit_id: inserted.next_unit_id,
        };
        let removed_from = TextStage {
            units: vec![
                b'a' as u16,
                b'b' as u16,
                b'X' as u16,
                b'Y' as u16,
                b'c' as u16,
                b'd' as u16,
            ],
            unit_ids: vec![1, 2, 5, 6, 3, 4],
            next_unit_id: 7,
        };
        edits.clear();
        collect_text_edits(
            &removed_from.units,
            &removed.units,
            TextReconciliation::FullReplacement,
            &mut edits,
            0,
        )
        .unwrap();
        reconcile_text_identities(
            &removed_from,
            &mut removed,
            &edits,
            Some(TextReconciliation::FullReplacement),
        )
        .unwrap();
        assert_eq!(removed.unit_ids, [1, 2, 3, 4]);
        assert_eq!(
            (
                edits[0].old_start,
                edits[0].old_end,
                edits[0].new_start,
                edits[0].new_end
            ),
            (2, 4, 2, 2)
        );

        let emoji = TextStage {
            units: vec![0xd83d, 0xde00],
            unit_ids: vec![11, 12],
            next_unit_id: 13,
        };
        let mut same_length_emoji = TextStage {
            units: vec![0xd83d, 0xde01],
            unit_ids: emoji.unit_ids.clone(),
            next_unit_id: emoji.next_unit_id,
        };
        let same_length = TextReconciliation::SameLength { start: 0, end: 2 };
        edits.clear();
        collect_text_edits(
            &emoji.units,
            &same_length_emoji.units,
            same_length,
            &mut edits,
            0,
        )
        .unwrap();
        reconcile_text_identities(&emoji, &mut same_length_emoji, &edits, Some(same_length))
            .unwrap();
        assert_eq!(same_length_emoji.unit_ids, [13, 14]);
        assert_eq!(
            (
                edits[0].old_start,
                edits[0].old_end,
                edits[0].new_start,
                edits[0].new_end
            ),
            (0, 2, 0, 2),
            "a packed low-surrogate difference invalidates the complete scalar"
        );

        let mut changed_emoji = TextStage {
            units: vec![0xd83d, 0xde01, b'!' as u16],
            unit_ids: emoji.unit_ids.clone(),
            next_unit_id: emoji.next_unit_id,
        };
        edits.clear();
        collect_text_edits(
            &emoji.units,
            &changed_emoji.units,
            TextReconciliation::FullReplacement,
            &mut edits,
            0,
        )
        .unwrap();
        reconcile_text_identities(
            &emoji,
            &mut changed_emoji,
            &edits,
            Some(TextReconciliation::FullReplacement),
        )
        .unwrap();
        assert_eq!((edits[0].old_start, edits[0].new_start), (0, 0));
        assert_eq!(changed_emoji.unit_ids, [13, 14, 15]);
    }

    use crate::{
        abi_contract::{
            self as abi, ENGINE_TEXT_MUTATION_DELETE_COUNT, ENGINE_TEXT_MUTATION_ENCODING,
            ENGINE_TEXT_MUTATION_INSERT_COUNT, ENGINE_TEXT_MUTATION_INSERT_OFFSET,
            ENGINE_TEXT_MUTATION_OPCODE, ENGINE_TEXT_MUTATION_PARAGRAPH_ID,
            ENGINE_TEXT_MUTATION_RECORD_SIZE, ENGINE_TEXT_MUTATION_TEXT_START,
            ENGINE_UPDATE_REQUEST_HEADER_SIZE,
        },
        bidi::DIRECTION_RTL,
        engine::{
            codec::{
                BATCH_ORDER, BATCH_PROGRAM, BATCH_RESOURCE, BATCH_TECHNIQUE, BUFFER_USAGE_COPY_DST,
                BUFFER_USAGE_STORAGE, BufferId, BufferSchema, CAP_ORDERED_DIRECT, CapabilitySet,
                CodecDescriptor, Operation, ProgramCapabilities, ProgramDescriptor, ProgramId,
                ScalarType, TechniqueId,
            },
            font_binding::{
                FieldTable, FontRenderBinding, FontResource, FontStrike, MISSING_RESOURCE_INDEX,
            },
            frame::{
                ALIGN_START, AXIS_EXACT, BLOCK_ALIGN_START, DECORATION_SOLID, DECORATION_UNDERLINE,
                DROP_CAP_ALIGN_BASELINE, DROP_CAP_SIDE_INLINE_START, EXCLUSION_WRAP_BOTH,
                LAST_LINE_AUTO, ORIENTATION_MIXED, PARAGRAPH_MUTATION_REMOVE,
                PARAGRAPH_MUTATION_UPSERT, SHAPE_RECTANGLE, STYLE_FIELD_DECORATION,
                STYLE_FIELD_DIRECTION, STYLE_FIELD_FONT_SIZE, STYLE_FIELD_FONT_STACK,
                STYLE_FIELD_FOREGROUND, STYLE_FIELD_LINE_HEIGHT, STYLE_FIELD_MATERIAL,
                STYLE_FIELD_OUTLINE, STYLE_FIELD_RASTER_PIXEL_RATIO, STYLE_FLAG_ROOT,
                STYLE_MUTATION_REMOVE, STYLE_MUTATION_UPSERT, TEXT_ENCODING_UTF16_LE,
                TEXT_MUTATION_REPLACE_UTF16, WRITING_HORIZONTAL_TB,
            },
            semantic_wire::{
                parse_geometry, parse_paragraph_mutations, parse_paragraph_order_mutations,
                parse_style_mutations, parse_text_mutations,
            },
        },
        wire::write_u32,
    };
    use alloc::vec;

    #[test]
    fn registration_is_idempotent_but_rejects_handle_conflicts() {
        let first = validated_codec(TechniqueId(1));
        let mut engine = TextEngine::default();
        assert_eq!(engine.register_codec(1, first.clone()), Ok(()));
        assert_eq!(engine.register_codec(1, first), Ok(()));
        assert_eq!(engine.codec_count(), 1);
        assert_eq!(
            engine.register_codec(1, validated_codec(TechniqueId(2))),
            Err(EngineError::HandleConflict)
        );
        assert_eq!(
            engine.codec(1).unwrap().programs()[0].technique,
            TechniqueId(1)
        );
    }

    #[test]
    fn font_stacks_retain_exact_order_and_reject_ambiguous_identity() {
        let mut engine = TextEngine::default();
        assert_eq!(
            engine.register_font_stack(0, &[1]),
            Err(EngineError::InvalidRequest)
        );
        assert_eq!(
            engine.register_font_stack(1, &[]),
            Err(EngineError::InvalidRequest)
        );
        assert_eq!(
            engine.register_font_stack(1, &[1, 1]),
            Err(EngineError::InvalidRequest)
        );
        assert_eq!(engine.register_font_stack(7, &[9, 4, 12]), Ok(()));
        assert_eq!(engine.register_font_stack(7, &[9, 4, 12]), Ok(()));
        assert_eq!(engine.font_stack(7), Ok(&[9, 4, 12][..]));
        assert!(engine.references_binding(4));
        assert_eq!(engine.font_stack_count(), 1);
        assert_eq!(
            engine.register_font_stack(7, &[9, 12]),
            Err(EngineError::HandleConflict)
        );
        assert_eq!(engine.dispose_font_stack(7), Ok(()));
        assert!(!engine.references_binding(4));
        assert_eq!(
            engine.dispose_font_stack(7),
            Err(EngineError::FontStackMissing)
        );
    }

    #[test]
    fn fallback_clusters_restore_logical_order_and_merge_missing_glyphs() {
        let shape = ShapeArena {
            runs: vec![crate::engine::shaping_state::ShapedRun {
                source_run: 7,
                binding_handle: 11,
                font_handle: 11,
                text_start: 0,
                text_end: 6,
                glyph_start: 0,
                glyph_count: 4,
            }],
            glyph_ids: vec![3, 0, 2, 0],
            clusters: vec![4, 4, 2, 0],
            x_advances: vec![],
            y_advances: vec![],
            x_offsets: vec![],
            y_offsets: vec![],
            glyph_flags: vec![],
            beyond_pairs: Vec::new(),
        };
        let mut records = Vec::new();
        collect_cluster_records(&shape, &mut records, &mut Vec::new()).unwrap();
        assert_eq!(
            records,
            vec![
                ClusterRecord {
                    source_run: 7,
                    cluster: 0,
                    missing: true,
                },
                ClusterRecord {
                    source_run: 7,
                    cluster: 2,
                    missing: false,
                },
                ClusterRecord {
                    source_run: 7,
                    cluster: 4,
                    missing: true,
                },
            ]
        );
    }

    #[test]
    fn binding_identity_is_distinct_from_shared_shaping_font_identity() {
        let mut engine = TextEngine::default();
        let binding = render_binding(3, 7);
        assert_eq!(
            engine.register_font_binding(11, 101, 4, binding.clone()),
            Err(EngineError::InvalidRequest)
        );
        assert_eq!(
            engine.register_font_binding(11, 101, 3, binding.clone()),
            Ok(())
        );
        assert_eq!(engine.register_font_binding(11, 101, 3, binding), Ok(()));
        assert_eq!(engine.font_binding_count(), 1);
        assert_eq!(engine.font_binding(11).unwrap().technique(), TechniqueId(7));
        assert_eq!(
            engine.register_font_binding(12, 101, 3, render_binding(3, 8)),
            Ok(())
        );
        assert_eq!(engine.font_binding_count(), 2);
        assert_eq!(
            engine
                .registered_font_binding(12)
                .map(|binding| binding.shaping_handle),
            Some(101)
        );
        assert_eq!(
            engine.register_font_binding(11, 101, 3, render_binding(3, 8)),
            Err(EngineError::HandleConflict)
        );
        assert_eq!(
            engine.register_font_binding(11, 102, 3, render_binding(3, 7)),
            Err(EngineError::HandleConflict)
        );
        engine.dispose_font_binding(11);
        assert_eq!(engine.font_binding_count(), 1);
    }

    #[test]
    fn disposal_is_exact_and_missing_handles_are_observable() {
        let mut engine = TextEngine::default();
        assert_eq!(
            engine.register_codec(0, validated_codec(TechniqueId(1))),
            Err(EngineError::InvalidHandle)
        );
        assert_eq!(engine.dispose_codec(1), Err(EngineError::CodecMissing));
        engine
            .register_codec(1, validated_codec(TechniqueId(1)))
            .unwrap();
        assert_eq!(engine.dispose_codec(1), Ok(()));
        assert_eq!(engine.dispose_codec(1), Err(EngineError::CodecMissing));
    }

    #[test]
    fn update_preparation_is_revisioned_and_commit_is_explicit() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();

        let first = engine.prepare_update(update(0, 0, 0), 1).unwrap();
        let first_plan = engine.prepared_plan(first).unwrap();
        assert_eq!(first_plan.codec_handle, 9);
        assert_eq!(first_plan.capability_set, 1);
        assert_eq!(engine.root_revision(4).unwrap(), RootRevision::default());
        let first = engine.commit_update(first).unwrap();
        assert!(first.checkpoint);
        assert_eq!(first.required_base_revision, 0);
        assert_eq!(first.revision, RootRevision { engine: 1, root: 1 });
        assert_eq!(
            engine.gather_cache.map(|cache| cache.revision),
            Some(first.revision)
        );

        let second = engine.prepare_update(update(1, 1, 1), 2).unwrap();
        assert_eq!(
            engine.gather_cache.map(|cache| cache.revision),
            Some(first.revision)
        );
        assert_eq!(
            engine.prepared_gather_cache.map(|cache| cache.revision),
            Some(RootRevision { engine: 2, root: 2 })
        );
        let second = engine.commit_update(second).unwrap();
        assert!(!second.checkpoint);
        assert_eq!(second.required_base_revision, 1);
        assert_eq!(
            engine.gather_cache.map(|cache| cache.revision),
            Some(second.revision)
        );

        assert_eq!(
            engine.prepare_update(update(1, 2, 1), 3),
            Err(EngineError::RevisionConflict)
        );
        assert_eq!(engine.root_count(), 1);
        assert_eq!(engine.dispose_root(4), Ok(()));
        assert_eq!(engine.dispose_root(4), Err(EngineError::RootMissing));
    }

    #[test]
    fn unchanged_paragraphs_skip_real_shaper_preparation_across_lifecycle_transitions() {
        const INTER: &[u8] =
            include_bytes!("../../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
        const GLYPH_COUNT: u32 = 2937;

        let mut shaper = ShaperRegistry::default();
        let extents = vec![0; GLYPH_COUNT as usize * 8];
        let availability = vec![0; (GLYPH_COUNT as usize).div_ceil(8)];
        assert_eq!(
            shaper.register_font(101, INTER, &extents, &availability, 0, 0),
            crate::STATUS_OK
        );

        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine
            .register_font_binding(20, 101, GLYPH_COUNT, render_binding(GLYPH_COUNT, 1))
            .unwrap();
        engine.register_font_stack(7, &[20]).unwrap();
        engine.create_root(4).unwrap();

        let lifecycle = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 1, 1),
            (PARAGRAPH_MUTATION_UPSERT, 2, 2),
            (PARAGRAPH_MUTATION_UPSERT, 3, 3),
        ]);
        let text = paragraph_text_mutation_bytes(&[
            (1, 0, 0, &[0x61]),
            (2, 0, 0, &[0x62]),
            (3, 0, 0, &[0x63]),
        ]);
        let styles = paragraph_root_style_bytes(&[(1, 1), (2, 1), (3, 1)]);
        let mut initial = update(0, 0, 0);
        initial.limits.max_paragraphs = 3;
        initial.limits.max_clusters = 8;
        initial.limits.max_lines = 8;
        initial.paragraph_mutations =
            parse_paragraph_mutations(&lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 3).unwrap();
        initial.text_mutations =
            parse_text_mutations(&text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 3).unwrap();
        initial.style_mutations =
            parse_style_mutations(&styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 3).unwrap();
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, initial, 1)
            .unwrap();
        engine.commit_update(prepared).unwrap();
        for paragraph_id in 1..=3 {
            assert_eq!(
                engine.planner_paragraph_preparation_count(4, paragraph_id),
                Ok(1)
            );
            assert_eq!(
                engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .paragraph(paragraph_id)
                    .unwrap()
                    .state
                    .shape
                    .active()
                    .glyph_ids
                    .len(),
                1
            );
        }

        let sibling_text = paragraph_text_mutation_bytes(&[(2, 0, 1, &[0x79])]);
        let mut sibling = update(1, 1, 1);
        sibling.limits.max_paragraphs = 3;
        sibling.limits.max_clusters = 8;
        sibling.limits.max_lines = 8;
        sibling.text_mutations =
            parse_text_mutations(&sibling_text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, sibling, 2)
            .unwrap();
        engine.commit_update(prepared).unwrap();
        assert_eq!(engine.planner_paragraph_preparation_count(4, 1), Ok(1));
        assert_eq!(engine.planner_paragraph_preparation_count(4, 2), Ok(2));
        assert_eq!(engine.planner_paragraph_preparation_count(4, 3), Ok(1));
        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(2)
                .unwrap()
                .state
                .text
                .committed()
                .units,
            [0x79]
        );

        let candidate_text = paragraph_text_mutation_bytes(&[(1, 0, 1, &[0x71])]);
        let mut query = update(2, 2, 2);
        query.limits.max_paragraphs = 3;
        query.limits.max_clusters = 8;
        query.limits.max_lines = 8;
        query.text_mutations =
            parse_text_mutations(&candidate_text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        engine
            .measure_paragraph_with_shaper(&mut shaper, query, 1)
            .unwrap();
        assert_eq!(engine.planner_paragraph_preparation_count(4, 1), Ok(2));
        assert!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(1)
                .unwrap()
                .state
                .has_pending_preparation()
        );
        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(1)
                .unwrap()
                .state
                .text
                .committed()
                .units,
            [0x61]
        );
        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(1)
                .unwrap()
                .state
                .text
                .pending()
                .units,
            [0x71]
        );

        let next_sibling_text = paragraph_text_mutation_bytes(&[(2, 0, 1, &[0x7a])]);
        let mut next_sibling = update(2, 2, 2);
        next_sibling.limits.max_paragraphs = 3;
        next_sibling.limits.max_clusters = 8;
        next_sibling.limits.max_lines = 8;
        next_sibling.text_mutations =
            parse_text_mutations(&next_sibling_text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, next_sibling, 3)
            .unwrap();
        engine.commit_update(prepared).unwrap();
        assert_eq!(engine.planner_paragraph_preparation_count(4, 1), Ok(3));
        assert_eq!(engine.planner_paragraph_preparation_count(4, 2), Ok(3));
        assert_eq!(engine.planner_paragraph_preparation_count(4, 3), Ok(1));
        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(1)
                .unwrap()
                .state
                .text
                .committed()
                .units,
            [0x61]
        );

        let retry_text = paragraph_text_mutation_bytes(&[(3, 0, 1, &[0x64])]);
        let mut retry_request = update(3, 3, 3);
        retry_request.limits.max_paragraphs = 3;
        retry_request.limits.max_clusters = 8;
        retry_request.limits.max_lines = 8;
        retry_request.text_mutations =
            parse_text_mutations(&retry_text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, retry_request, 4)
            .unwrap();
        engine.commit_update(prepared).unwrap();
        assert_eq!(engine.planner_paragraph_preparation_count(4, 1), Ok(3));
        assert_eq!(engine.planner_paragraph_preparation_count(4, 2), Ok(3));
        assert_eq!(engine.planner_paragraph_preparation_count(4, 3), Ok(2));
        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(3)
                .unwrap()
                .state
                .text
                .committed()
                .units,
            [0x64]
        );

        engine.dispose_root(4).unwrap();
        engine.create_root(4).unwrap();
        let recreated_lifecycle = paragraph_mutation_bytes(&[(PARAGRAPH_MUTATION_UPSERT, 4, 1)]);
        let recreated_text = paragraph_text_mutation_bytes(&[(4, 0, 0, &[0x65])]);
        let recreated_style = paragraph_root_style_bytes(&[(4, 1)]);
        let mut recreated = update(0, 0, 0);
        recreated.paragraph_mutations =
            parse_paragraph_mutations(&recreated_lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                .unwrap();
        recreated.text_mutations =
            parse_text_mutations(&recreated_text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        recreated.style_mutations =
            parse_style_mutations(&recreated_style, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, recreated, 5)
            .unwrap();
        engine.commit_update(prepared).unwrap();
        assert_eq!(engine.planner_paragraph_preparation_count(4, 4), Ok(1));
        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(4)
                .unwrap()
                .state
                .shape
                .active()
                .glyph_ids
                .len(),
            1
        );
    }

    #[test]
    fn update_rejects_a_capability_set_outside_the_registered_codec() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();
        let mut request = update(0, 0, 0);
        request.capability_set = 3;
        assert_eq!(
            engine.prepare_update(request, 1),
            Err(EngineError::InvalidRequest)
        );
        assert_eq!(engine.root_revision(4).unwrap(), RootRevision::default());
    }

    #[test]
    fn revision_exhaustion_does_not_advance_the_acknowledgement_fence() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();
        let first = engine.prepare_update(update(0, 0, 0), 1).unwrap();
        engine.commit_update(first).unwrap();

        let planner = engine.planners.get_mut(&4).unwrap();
        planner.revision.engine = u32::MAX;
        let request = update(u32::MAX, planner.revision.root, 1);
        assert_eq!(
            engine.prepare_update(request, 2),
            Err(EngineError::RevisionExhausted)
        );
        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .acknowledged_publication_generation,
            0
        );
    }

    #[test]
    fn projected_revisions_commit_high_water_and_charge_only_changed_publications() {
        let (mut engine, mut shaper) = shaped_outlined_engine("A");
        assert_eq!(engine.gather.view().plan_input().glyphs.len(), 1);
        engine.planners.get_mut(&4).unwrap().next_content_revision = u32::MAX - 1;

        let replacement = utf16("B");
        let bytes = text_mutation_bytes(&[(0, 1, &replacement)]);
        let mut changed = update(1, 1, 1);
        changed.text_mutations =
            parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, changed, 2)
            .unwrap();
        assert_eq!(
            engine.gather.view().plan_input().glyphs[0].content_revision,
            u32::MAX - 1
        );
        engine.commit_update(prepared).unwrap();
        assert_eq!(
            engine.planners.get(&4).unwrap().next_content_revision,
            u32::MAX
        );

        // No selected record changes, so the exhausted headroom is irrelevant.
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, update(2, 2, 2), 3)
            .unwrap();
        engine.commit_update(prepared).unwrap();
        assert_eq!(
            engine.gather.view().plan_input().glyphs[0].content_revision,
            u32::MAX - 1
        );
        assert_eq!(
            engine.planners.get(&4).unwrap().next_content_revision,
            u32::MAX
        );

        let replacement = utf16("C");
        let bytes = text_mutation_bytes(&[(0, 1, &replacement)]);
        let mut changed_again = update(3, 3, 3);
        changed_again.text_mutations =
            parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        assert_eq!(
            engine.prepare_update_with_shaper(&mut shaper, changed_again, 4),
            Err(EngineError::ResultTooLarge)
        );
        assert_eq!(engine.root_revision(4), Err(EngineError::RootMissing));
        assert_eq!(
            engine
                .invalidated_roots
                .get(&4)
                .unwrap()
                .next_content_revision,
            u32::MAX
        );
    }

    #[test]
    fn failed_query_after_staged_column_delta_resets_and_replays() {
        const GLYPH_COUNT: u32 = 2_937;
        const INTER: &[u8] =
            include_bytes!("../../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
        let mut shaper = ShaperRegistry::default();
        let extents = vec![0; GLYPH_COUNT as usize * 8];
        let mut availability = vec![u8::MAX; (GLYPH_COUNT as usize).div_ceil(8)];
        *availability.last_mut().unwrap() = (1 << (GLYPH_COUNT % 8)) - 1;
        assert_eq!(
            shaper.register_font(42, INTER, &extents, &availability, 0, 0),
            0
        );

        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_paint_codec(TechniqueId(1)))
            .unwrap();
        engine
            .register_font_binding(42, 42, GLYPH_COUNT, render_binding(GLYPH_COUNT, 1))
            .unwrap();
        engine.register_font_stack(7, &[42]).unwrap();
        engine.create_root(4).unwrap();
        let text_bytes = text_mutation_bytes(&[(0, 0, &[0x41, 0x0a, 0x42])]);
        let mut initial_style = paragraph_root_style_with_foreground(0xff00_00ff);
        let style_record = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        write_u32(
            &mut initial_style,
            style_record + abi::ENGINE_STYLE_MUTATION_TEXT_END,
            3,
        );
        let mut geometry = root_geometry_bytes();
        let constraint = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let region = constraint + abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        let exclusion = region + abi::ENGINE_REGION_RECORD_SIZE as usize;
        geometry.resize(exclusion + abi::ENGINE_EXCLUSION_RECORD_SIZE as usize, 0);
        write_u32(
            &mut geometry,
            constraint + abi::ENGINE_CONSTRAINT_MAX_LINES,
            0,
        );
        for field in [
            abi::ENGINE_CONSTRAINT_HEIGHT,
            abi::ENGINE_CONSTRAINT_VIEWPORT_BLOCK_END,
        ] {
            write_f32(&mut geometry, constraint + field, 20.0);
        }
        for field in [
            abi::ENGINE_REGION_BLOCK_END,
            abi::ENGINE_REGION_CLIP_BLOCK_END,
        ] {
            write_f32(&mut geometry, region + field, 20.0);
        }
        geometry[region + abi::ENGINE_REGION_EXCLUSION_COUNT
            ..region + abi::ENGINE_REGION_EXCLUSION_COUNT + 2]
            .copy_from_slice(&1_u16.to_le_bytes());
        write_u32(&mut geometry, exclusion + abi::ENGINE_EXCLUSION_ID, 2);
        write_u32(
            &mut geometry,
            exclusion + abi::ENGINE_EXCLUSION_REGION_ID,
            1,
        );
        write_u32(
            &mut geometry,
            exclusion + abi::ENGINE_EXCLUSION_GEOMETRY_REVISION,
            1,
        );
        geometry[exclusion + abi::ENGINE_EXCLUSION_SHAPE] = SHAPE_RECTANGLE;
        geometry[exclusion + abi::ENGINE_EXCLUSION_WRAP_SIDE] = EXCLUSION_WRAP_BOTH;
        for (field, value) in [
            (abi::ENGINE_EXCLUSION_INLINE_START, 20.0),
            (abi::ENGINE_EXCLUSION_INLINE_END, 60.0),
            (abi::ENGINE_EXCLUSION_BLOCK_START, 0.0),
            (abi::ENGINE_EXCLUSION_BLOCK_END, 40.0),
        ] {
            write_f32(&mut geometry, exclusion + field, value);
        }
        let mut initial = update(0, 0, 0);
        initial.limits.max_clusters = 3;
        initial.limits.max_lines = 256;
        initial.limits.max_slots_per_band = 4;
        initial.limits.max_output_bytes = 1 << 20;
        initial.text_mutations =
            parse_text_mutations(&text_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        initial.style_mutations =
            parse_style_mutations(&initial_style, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        initial.geometry = parse_root_geometry_with_exclusions(&geometry, 1, initial.limits);
        let replay_limits = initial.limits;
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, initial, 1)
            .unwrap();
        engine.commit_update(prepared).unwrap();
        let paragraph = engine
            .planners
            .get(&4)
            .unwrap()
            .first_paragraph_state()
            .unwrap();
        let visible_extents = super::super::layout_query::flow_extents(
            1,
            paragraph.flow_layout.committed(),
            paragraph.clusters.committed(),
            thread_typography(paragraph.geometry.committed(), 1),
        )
        .unwrap();
        assert!(visible_extents.consumed_clusters < paragraph.clusters.committed().starts.len());
        assert!(*paragraph.intrinsic_inspection.active() == IntrinsicInspection::None);
        assert_eq!(engine.gather.view().plan_input().glyphs.len(), 1);
        let prior_high_water = engine.planners.get(&4).unwrap().next_content_revision;

        let mut changed_style = paragraph_root_style_with_foreground(0x00ff_00ff);
        write_u32(
            &mut changed_style,
            style_record + abi::ENGINE_STYLE_MUTATION_TEXT_END,
            3,
        );
        let mut changed = update(1, 1, 1);
        changed.semantic_view_mask = super::super::frame::SEMANTIC_VIEW_MEASUREMENT;
        changed.limits = replay_limits;
        // Visible flow is retained; the intrinsic measurement needs both sides of the
        // exclusion, exceeding this valid one-slot query budget after gather has staged blue.
        changed.limits.max_slots_per_band = 1;
        changed.style_mutations =
            parse_style_mutations(&changed_style, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        super::super::work_attribution::reset();
        assert_eq!(
            engine.prepare_update_with_shaper(&mut shaper, changed, 2),
            Err(EngineError::ResultTooLarge)
        );
        let work = super::super::work_attribution::snapshot();
        assert!(
            work.gather_f32_changed_slots > 0,
            "staged-column failure path: work={work:?}, gather_revision_cursor={}, prior_high_water={prior_high_water}, invalidated_high_water={:?}",
            engine.gather.projected_revision_cursor(),
            engine
                .invalidated_roots
                .get(&4)
                .map(|root| root.next_content_revision),
        );
        assert_eq!(engine.root_revision(4), Err(EngineError::RootMissing));
        let burned_high_water = engine
            .invalidated_roots
            .get(&4)
            .unwrap()
            .next_content_revision;
        assert!(burned_high_water > prior_high_water);

        engine.reset_root(4).unwrap();
        let mut replay = update(0, 0, 1);
        replay.limits = replay_limits;
        replay.text_mutations =
            parse_text_mutations(&text_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        replay.style_mutations =
            parse_style_mutations(&changed_style, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        replay.geometry = parse_root_geometry_with_exclusions(&geometry, 1, replay.limits);
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, replay, 3)
            .unwrap();
        let gathered_view = engine.gather.view();
        let gathered = gathered_view.plan_input();
        assert_eq!(gathered.glyphs.len(), 1);
        assert!(gathered.glyphs[0].content_revision >= burned_high_water);
        assert_eq!(gathered.f32_fields[0][0].to_bits(), 1.0_f32.to_bits());
        engine.commit_update(prepared).unwrap();
        let packed_paint = engine
            .planners
            .get(&4)
            .unwrap()
            .plan
            .buffer_bytes(1)
            .unwrap();
        // The replay fixture has exactly one selected record in this packed buffer.
        assert_eq!(&packed_paint[..4], &1.0_f32.to_le_bytes());
        assert!(engine.planners.get(&4).unwrap().next_content_revision > burned_high_water);
    }

    #[test]
    fn reset_preserves_publication_generation_high_water() {
        let mut engine = TextEngine::default();
        engine.create_root(4).unwrap();
        engine
            .planners
            .get_mut(&4)
            .unwrap()
            .acknowledged_publication_generation = 17;

        engine.reset_root(4).unwrap();

        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .acknowledged_publication_generation,
            17
        );
    }

    #[test]
    fn reset_rejects_unknown_and_disposed_roots() {
        let mut engine = TextEngine::default();

        assert_eq!(engine.reset_root(4), Err(EngineError::RootMissing));

        engine.create_root(5).unwrap();
        engine.dispose_root(5).unwrap();

        assert_eq!(engine.reset_root(5), Err(EngineError::RootMissing));
    }

    #[test]
    fn reset_keeps_the_high_water_record_until_replacement_creation_succeeds() {
        let mut engine = TextEngine::default();
        engine.invalidated_roots.insert(
            0,
            RootHighWater {
                next_glyph_id: 12,
                next_content_revision: 8,
                acknowledged_publication_generation: 6,
            },
        );

        assert_eq!(engine.reset_root(0), Err(EngineError::InvalidHandle));
        assert_eq!(
            engine
                .invalidated_roots
                .get(&0)
                .copied()
                .unwrap()
                .next_glyph_id,
            12
        );
    }

    #[test]
    fn deleting_half_of_a_surrogate_pair_is_rejected_before_text_writes() {
        let (mut engine, _shaper) = shaped_inter_engine("😀");
        let revision = engine.root_revision(4).unwrap();
        let bytes = text_mutation_bytes(&[(0, 1, &[])]);
        let mut request = update(revision.engine, revision.root, 0);
        request.text_mutations =
            parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();

        assert_eq!(
            engine.prepare_update(request, 2),
            Err(EngineError::InvalidRequest)
        );
        assert_eq!(engine.root_revision(4), Ok(revision));
        assert_eq!(engine.root_text(4).unwrap(), &[0xd83d, 0xde00]);
    }

    #[test]
    fn validated_mutation_boundaries_match_materialized_utf16() {
        let committed = [0x41, 0xd83d, 0xde00, 0x42, 0x43];
        let bytes = text_mutation_bytes(&[
            (3, 1, &[0x44, 0x45]),
            (1, 2, &[0xd83c, 0xdf0d]),
            (0, 0, &[0x5a]),
        ]);
        let mutations = parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 3).unwrap();
        let length = validate_text_mutations(&committed, mutations).unwrap() as u32;
        let materialized = [0x5a, 0x41, 0xd83c, 0xdf0d, 0x44, 0x45, 0x43];
        assert_eq!(length as usize, materialized.len());
        for offset in 0..=length + 1 {
            assert_eq!(
                utf16_boundary_after_mutations(&committed, mutations, length, offset),
                valid_utf16_boundary(&materialized, offset),
                "offset {offset}",
            );
        }
    }

    #[test]
    fn preflight_complete_replacement_avoids_old_units_and_preserves_ordered_edits() {
        let committed = [0x61, 0xd83d, 0xde00, 0x62];
        let replacement = [0x63, 0xd83c, 0xdf0d];
        let bytes = text_mutation_bytes(&[(0, committed.len() as u32, &replacement)]);
        let mutations = parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        assert_eq!(
            validate_text_mutations(&committed, mutations),
            Ok(replacement.len())
        );
        let mut destination = vec![0xffff; committed.len()];
        super::super::work_attribution::reset();
        populate_preflight_text(&mut destination, &committed, mutations, true, 0).unwrap();
        assert_eq!(destination, replacement);
        assert_eq!(
            super::super::work_attribution::snapshot().preflight_seeded_old_units,
            0
        );

        let empty = text_mutation_bytes(&[(0, committed.len() as u32, &[])]);
        let mutations = parse_text_mutations(&empty, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        assert_eq!(validate_text_mutations(&committed, mutations), Ok(0));
        populate_preflight_text(&mut destination, &committed, mutations, true, 0).unwrap();
        assert!(destination.is_empty());
        assert_eq!(
            super::super::work_attribution::snapshot().preflight_seeded_old_units,
            0
        );

        let partial = text_mutation_bytes(&[(1, 2, &[0x78])]);
        let mutations =
            parse_text_mutations(&partial, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        assert_eq!(validate_text_mutations(&committed, mutations), Ok(3));
        populate_preflight_text(&mut destination, &committed, mutations, true, 0).unwrap();
        assert_eq!(destination, [0x61, 0x78, 0x62]);
        assert_eq!(
            super::super::work_attribution::snapshot().preflight_seeded_old_units,
            committed.len()
        );

        let ordered = text_mutation_bytes(&[(0, 0, &[0x79]), (4, 1, &[0x7a])]);
        let mutations =
            parse_text_mutations(&ordered, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        assert_eq!(validate_text_mutations(&committed, mutations), Ok(5));
        populate_preflight_text(&mut destination, &committed, mutations, true, 0).unwrap();
        assert_eq!(destination, [0x79, 0x61, 0xd83d, 0xde00, 0x7a]);
        assert_eq!(
            super::super::work_attribution::snapshot().preflight_seeded_old_units,
            committed.len() * 2
        );

        let malformed = text_mutation_bytes(&[(0, committed.len() as u32, &[0xd800])]);
        let mutations =
            parse_text_mutations(&malformed, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        assert_eq!(
            validate_text_mutations(&committed, mutations),
            Err(EngineError::InvalidRequest)
        );
    }

    #[test]
    fn publication_failure_invalidates_the_root_until_reset() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();
        let lifecycle = paragraph_mutation_bytes(&[(PARAGRAPH_MUTATION_UPSERT, 7, 0)]);
        let mut request = update(0, 0, 0);
        request.paragraph_mutations =
            parse_paragraph_mutations(&lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine.prepare_update(request, 1).unwrap();
        assert!(engine.prepared_gather_cache.is_some());
        engine
            .invalidate_after_publication_failure(prepared)
            .unwrap();
        assert!(engine.gather_cache.is_none());
        assert!(engine.prepared_gather_cache.is_none());
        assert_eq!(engine.root_revision(4), Err(EngineError::RootMissing));
        engine.reset_root(4).unwrap();
        let retry = engine.prepare_update(request, 1).unwrap();
        assert!(engine.planners.get(&4).unwrap().paragraph(7).is_some());
        engine.commit_update(retry).unwrap();
    }

    #[test]
    fn stale_publication_failure_still_discards_derived_state() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();
        let stale = engine.prepare_update(update(0, 0, 0), 1).unwrap();
        engine.commit_update(stale).unwrap();
        let current = engine.prepare_update(update(1, 1, 1), 2).unwrap();
        engine.commit_update(current).unwrap();

        assert_eq!(
            engine.invalidate_after_publication_failure(stale),
            Err(EngineError::RevisionConflict)
        );
        assert_eq!(engine.root_revision(4), Err(EngineError::RootMissing));
    }

    /// What a borrowed-layout read of paragraph 1 of root 4 serves, after the read's entry
    /// settles owed positioning as the binding does.
    fn settled_layout_count(engine: &mut TextEngine, shaper: &ShaperRegistry) -> usize {
        engine.settle_paragraph_positioning(shaper, 4, 1).unwrap();
        engine.borrowed_paragraph_layout(4, 1).unwrap()
    }

    #[test]
    fn intrinsic_inspection_follows_measure_commit_and_failure() {
        const INTER: &[u8] =
            include_bytes!("../../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
        const GLYPH_COUNT: u32 = 2937;
        let mut shaper = ShaperRegistry::default();
        assert_eq!(
            shaper.register_font(
                101,
                INTER,
                &vec![0; GLYPH_COUNT as usize * 8],
                &vec![0; (GLYPH_COUNT as usize).div_ceil(8)],
                0,
                0
            ),
            crate::STATUS_OK
        );
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine
            .register_font_binding(20, 101, GLYPH_COUNT, render_binding(GLYPH_COUNT, 1))
            .unwrap();
        engine.register_font_stack(7, &[20]).unwrap();
        engine.create_root(4).unwrap();

        let units: Vec<u16> = "first line\nsecond line\nthird line"
            .encode_utf16()
            .collect();
        let lifecycle = paragraph_mutation_bytes(&[(PARAGRAPH_MUTATION_UPSERT, 1, 0)]);
        let text = paragraph_text_mutation_bytes(&[(1, 0, 0, &units)]);
        let styles = root_style_bytes_for_text(7, units.len() as u32);
        let mut geometry = multiline_root_geometry_bytes();
        let constraint = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let region = constraint + abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        write_u32(
            &mut geometry,
            constraint + abi::ENGINE_CONSTRAINT_MAX_LINES,
            0,
        );
        for field in [
            abi::ENGINE_CONSTRAINT_HEIGHT,
            abi::ENGINE_CONSTRAINT_VIEWPORT_BLOCK_END,
        ] {
            write_f32(&mut geometry, constraint + field, 20.0);
        }
        for field in [
            abi::ENGINE_REGION_BLOCK_END,
            abi::ENGINE_REGION_CLIP_BLOCK_END,
        ] {
            write_f32(&mut geometry, region + field, 20.0);
        }
        let mut initial = update(0, 0, 0);
        initial.limits.max_clusters = 128;
        initial.limits.max_lines = 128;
        initial.limits.max_output_bytes = 16384;
        initial.semantic_view_mask = super::super::frame::SEMANTIC_VIEW_MEASUREMENT
            | super::super::frame::SEMANTIC_VIEW_BORROWED_LAYOUT;
        initial.paragraph_mutations =
            parse_paragraph_mutations(&lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        initial.text_mutations =
            parse_text_mutations(&text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        initial.style_mutations =
            parse_style_mutations(&styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        initial.geometry = parse_root_geometry(&geometry, initial.limits);
        let measured = engine
            .measure_paragraph_with_shaper(&mut shaper, initial, 1)
            .unwrap();
        engine.commit_measure(measured).unwrap();
        super::super::work_attribution::reset();
        let mut repeated_read = update(0, 0, 0);
        repeated_read.limits = initial.limits;
        repeated_read.semantic_view_mask = initial.semantic_view_mask;
        let measured = engine
            .measure_paragraph_with_shaper(&mut shaper, repeated_read, 1)
            .unwrap();
        assert!(
            !engine.measured_semantic_views(measured).unwrap().is_empty(),
            "the cached intrinsic widths still serve the measurement"
        );
        engine.commit_measure(measured).unwrap();
        assert_eq!(
            super::super::work_attribution::snapshot().measurement_intrinsic_cluster_visits,
            0,
            "reading one prepared revision must not rescan its clusters for intrinsic widths"
        );
        assert_eq!(
            super::super::work_attribution::snapshot().intrinsic_flow_preparations,
            0
        );
        let accepted_count = settled_layout_count(&mut engine, &shaper);
        let visible_count = engine
            .planners
            .get(&4)
            .unwrap()
            .paragraph(1)
            .unwrap()
            .state
            .positioned
            .active()
            .occurrence_count();
        assert_eq!(
            accepted_count, visible_count,
            "a clipped read reports only the lines that fit"
        );
        let replacement: Vec<u16> = "new first\nnew second\nnew third\nnew fourth"
            .encode_utf16()
            .collect();
        let edited = paragraph_text_mutation_bytes(&[(1, 0, units.len() as u32, &replacement)]);
        let restyled = root_style_bytes_for_text(7, replacement.len() as u32);
        let mut candidate = update(0, 0, 0);
        candidate.limits = initial.limits;
        candidate.semantic_view_mask = initial.semantic_view_mask;
        candidate.text_mutations =
            parse_text_mutations(&edited, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        candidate.style_mutations =
            parse_style_mutations(&restyled, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let rejected = engine
            .measure_paragraph_with_shaper(&mut shaper, candidate, 1)
            .unwrap();
        assert_ne!(settled_layout_count(&mut engine, &shaper), accepted_count);
        engine.invalidate_after_measure_failure(rejected).unwrap();
        assert_eq!(
            engine.borrowed_paragraph_layout(4, 1),
            Err(EngineError::RootMissing),
            "failed query delivery discards derived state instead of restoring it"
        );
        engine.reset_root(4).unwrap();
        let replayed = engine
            .measure_paragraph_with_shaper(&mut shaper, initial, 1)
            .unwrap();
        engine.commit_measure(replayed).unwrap();
        let retry = engine
            .measure_paragraph_with_shaper(&mut shaper, candidate, 1)
            .unwrap();
        let retry_count = settled_layout_count(&mut engine, &shaper);
        engine.commit_measure(retry).unwrap();
        assert_eq!(settled_layout_count(&mut engine, &shaper), retry_count);
        assert_ne!(retry_count, accepted_count);
        let mut inspection = repeated_read;
        inspection.semantic_view_mask = super::super::frame::SEMANTIC_VIEW_MEASUREMENT
            | super::super::frame::SEMANTIC_VIEW_LAYOUT_INSPECTION;
        let measured = engine
            .measure_paragraph_with_shaper(&mut shaper, inspection, 1)
            .unwrap();
        let expected = engine.measured_semantic_views(measured).unwrap().to_vec();
        engine.commit_measure(measured).unwrap();
        let (mut cold, mut cold_shaper) = shaped_engine_with_font_styles_and_geometry(
            "new first\nnew second\nnew third\nnew fourth",
            INTER,
            GLYPH_COUNT,
            &restyled,
            1,
            Some((&geometry, 0)),
        );
        let mut cold_query = update(1, 1, 1);
        cold_query.limits = inspection.limits;
        cold_query.semantic_view_mask = inspection.semantic_view_mask;
        let cold_measure = cold
            .measure_paragraph_with_shaper(&mut cold_shaper, cold_query, 1)
            .unwrap();
        let without_runtime_identity =
            |records: &[super::super::semantic_view::SemanticRecord]| {
                records
                    .iter()
                    .copied()
                    .map(|mut record| {
                        if record.kind == super::super::semantic_view::SEMANTIC_GLYPH {
                            record.id = 0;
                            record.text_end = 0; // Font handles are local to each independently constructed engine.
                        }
                        record
                    })
                    .collect::<Vec<_>>()
            };
        assert_eq!(
            without_runtime_identity(&expected),
            without_runtime_identity(cold.measured_semantic_views(cold_measure).unwrap()),
            "prepared clipped records must match independently cold layout apart from runtime identities"
        );
        let publication = inspection;
        super::super::work_attribution::reset();
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, publication, 1)
            .unwrap();
        assert_eq!(engine.prepared_semantic_views(prepared).unwrap(), expected);
        assert_eq!(
            super::super::work_attribution::snapshot().intrinsic_flow_preparations,
            0
        );
        engine.commit_update(prepared).unwrap();
        assert_eq!(settled_layout_count(&mut engine, &shaper), retry_count);
        for (width, height, max_lines, overflow, mode) in [
            (54.0, 20.0, 0, OVERFLOW_CLIP, IntrinsicInspection::Flow),
            (54.0, 20.0, 1, OVERFLOW_CLIP, IntrinsicInspection::Flow),
            (54.0, 20.0, 1, OVERFLOW_ELLIPSIS, IntrinsicInspection::Flow),
            (200.0, 1000.0, 0, OVERFLOW_CLIP, IntrinsicInspection::None),
        ] {
            for (offset, value) in [
                (constraint + abi::ENGINE_CONSTRAINT_WIDTH, width),
                (region + abi::ENGINE_REGION_INLINE_END, width),
                (region + abi::ENGINE_REGION_CLIP_INLINE_END, width),
                (constraint + abi::ENGINE_CONSTRAINT_HEIGHT, height),
                (
                    constraint + abi::ENGINE_CONSTRAINT_VIEWPORT_BLOCK_END,
                    height,
                ),
                (region + abi::ENGINE_REGION_BLOCK_END, height),
                (region + abi::ENGINE_REGION_CLIP_BLOCK_END, height),
            ] {
                write_f32(&mut geometry, offset, value);
            }
            write_u32(
                &mut geometry,
                constraint + abi::ENGINE_CONSTRAINT_MAX_LINES,
                max_lines,
            );
            geometry[constraint + abi::ENGINE_CONSTRAINT_OVERFLOW] = overflow;
            let mut changed = update(1, 1, 1);
            changed.limits = inspection.limits;
            changed.semantic_view_mask = inspection.semantic_view_mask;
            changed.geometry = parse_root_geometry(&geometry, changed.limits);
            super::super::work_attribution::reset();
            let measured = engine
                .measure_paragraph_with_shaper(&mut shaper, changed, 1)
                .unwrap();
            let expected = engine.measured_semantic_views(measured).unwrap().to_vec();
            let work = super::super::work_attribution::snapshot();
            assert_eq!(
                work.intrinsic_flow_preparations,
                usize::from(mode != IntrinsicInspection::None)
            );
            engine.commit_measure(measured).unwrap();
            assert!(
                engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .paragraph(1)
                    .unwrap()
                    .state
                    .intrinsic_inspection
                    .active()
                    == &mode
            );
            let (mut cold, mut cold_shaper) = shaped_engine_with_font_styles_and_geometry(
                "new first\nnew second\nnew third\nnew fourth",
                INTER,
                GLYPH_COUNT,
                &restyled,
                1,
                Some((&geometry, 0)),
            );
            let cold_measure = cold
                .measure_paragraph_with_shaper(&mut cold_shaper, cold_query, 1)
                .unwrap();
            assert_eq!(
                without_runtime_identity(&expected),
                without_runtime_identity(cold.measured_semantic_views(cold_measure).unwrap())
            );
            let mut cached = update(1, 1, 1);
            cached.limits = inspection.limits;
            cached.semantic_view_mask = inspection.semantic_view_mask;
            super::super::work_attribution::reset();
            let measured = engine
                .measure_paragraph_with_shaper(&mut shaper, cached, 1)
                .unwrap();
            assert_eq!(engine.measured_semantic_views(measured).unwrap(), expected);
            let work = super::super::work_attribution::snapshot();
            assert_eq!(work.intrinsic_flow_preparations, 0);
            engine.commit_measure(measured).unwrap();
        }

        let published_text = "new first\nnew second\nnew third\nnew fourth";
        let setter_text = "new first\nnew second\nnew third\nnew fifth";
        let setter_units = utf16(setter_text);
        let setter_text_bytes = paragraph_text_mutation_bytes(&[(
            1,
            0,
            published_text.encode_utf16().count() as u32,
            &setter_units,
        )]);
        let setter_styles = root_style_bytes_for_text(7, setter_units.len() as u32);
        let mut setter_geometry = geometry.clone();
        for (offset, value) in [
            (constraint + abi::ENGINE_CONSTRAINT_WIDTH, 54.0),
            (region + abi::ENGINE_REGION_INLINE_END, 54.0),
            (region + abi::ENGINE_REGION_CLIP_INLINE_END, 54.0),
            (constraint + abi::ENGINE_CONSTRAINT_HEIGHT, 20.0),
            (constraint + abi::ENGINE_CONSTRAINT_VIEWPORT_BLOCK_END, 20.0),
            (region + abi::ENGINE_REGION_BLOCK_END, 20.0),
            (region + abi::ENGINE_REGION_CLIP_BLOCK_END, 20.0),
        ] {
            write_f32(&mut setter_geometry, offset, value);
        }
        write_u32(
            &mut setter_geometry,
            constraint + abi::ENGINE_CONSTRAINT_MAX_LINES,
            1,
        );
        setter_geometry[constraint + abi::ENGINE_CONSTRAINT_OVERFLOW] = OVERFLOW_ELLIPSIS;
        let root_revision_before_setter = engine.root_revision(4).unwrap();
        let preparation_revision_before_setter = engine.planner_preparation_revision(4).unwrap();
        let mut setter = update(1, 1, 1);
        setter.limits = inspection.limits;
        let query_limits = setter.limits;
        setter.semantic_view_mask = 0;
        setter.text_mutations =
            parse_text_mutations(&setter_text_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        setter.style_mutations =
            parse_style_mutations(&setter_styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        setter.geometry = parse_root_geometry(&setter_geometry, setter.limits);
        super::super::work_attribution::reset();
        let setter = engine
            .measure_paragraph_with_shaper(&mut shaper, setter, 1)
            .unwrap();
        assert!(
            engine.measured_semantic_views(setter).unwrap().is_empty(),
            "the mask-zero setter prepares durable text without building query records"
        );
        let setter_shape_calls = crate::SHAPINGS.with(core::cell::Cell::get);
        let setter_work = super::super::work_attribution::snapshot();
        assert_eq!(setter_work.intrinsic_flow_preparations, 0);
        engine.commit_measure(setter).unwrap();
        let setter_preparation_revision = engine.planner_preparation_revision(4).unwrap();
        assert!(
            setter_shape_calls > 0,
            "the changed text is shaped by its setter"
        );
        assert_eq!(
            setter_preparation_revision,
            preparation_revision_before_setter + 1
        );
        assert_eq!(
            engine.root_revision(4).unwrap(),
            root_revision_before_setter
        );

        let mut borrowed_query = update(1, 1, 1);
        borrowed_query.limits = query_limits;
        // The query reads glyph info, so its records equal the publication's below.
        borrowed_query.semantic_view_mask = super::super::frame::SEMANTIC_VIEW_MEASUREMENT
            | super::super::frame::SEMANTIC_VIEW_BORROWED_LAYOUT
            | super::super::frame::SEMANTIC_VIEW_GLYPH_INFO;
        super::super::work_attribution::reset();
        let before_query_shape_calls = crate::SHAPINGS.with(core::cell::Cell::get);
        let measured = engine
            .measure_paragraph_with_shaper(&mut shaper, borrowed_query, 1)
            .unwrap();
        let expected = engine.measured_semantic_views(measured).unwrap().to_vec();
        let first_query_work = super::super::work_attribution::snapshot();
        let first_query_shape_calls =
            crate::SHAPINGS.with(core::cell::Cell::get) - before_query_shape_calls;
        assert!(expected.iter().any(|record| {
            record.kind == super::super::semantic_view::SEMANTIC_PARAGRAPH_MEASUREMENT
        }));
        assert!(
            expected
                .iter()
                .any(|record| { record.kind == super::super::semantic_view::SEMANTIC_LINE })
        );
        assert!(
            settled_layout_count(&mut engine, &shaper) > 0,
            "borrowed layout is available through its dedicated accessor"
        );
        assert_eq!(first_query_work.intrinsic_flow_preparations, 1);
        assert_eq!(first_query_work.measurement_intrinsic_cluster_visits, 40);
        // The mask-zero setter left positioning owed. The query, a later read of the same
        // paragraph, settles it first; positioning measures each line's ink, and the summary
        // unions lines rather than walking glyphs.
        assert_eq!(setter_work.measurement_ink_glyph_visits, 0);
        assert_eq!(first_query_work.measurement_ink_glyph_visits, 5);
        assert_eq!(first_query_shape_calls, 0);
        engine.commit_measure(measured).unwrap();
        assert_eq!(
            engine.planner_preparation_revision(4).unwrap(),
            setter_preparation_revision,
            "query-only clipped inspection does not advance the durable preparation revision"
        );
        assert_eq!(
            engine.root_revision(4).unwrap(),
            root_revision_before_setter
        );

        let (mut cold, mut cold_shaper) = shaped_engine_with_font_styles_and_geometry(
            setter_text,
            INTER,
            GLYPH_COUNT,
            &setter_styles,
            1,
            Some((&setter_geometry, 0)),
        );
        let cold_measure = cold
            .measure_paragraph_with_shaper(&mut cold_shaper, borrowed_query, 1)
            .unwrap();
        assert_eq!(engine.root_text(4).unwrap(), cold.root_text(4).unwrap());
        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(1)
                .unwrap()
                .state
                .styles
                .active()
                .resolved
                .segments(),
            cold.planners
                .get(&4)
                .unwrap()
                .paragraph(1)
                .unwrap()
                .state
                .styles
                .active()
                .resolved
                .segments()
        );
        assert_eq!(engine.font_binding(20), cold.font_binding(42));
        assert!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(1)
                .unwrap()
                .state
                .geometry
                .active()
                == cold
                    .planners
                    .get(&4)
                    .unwrap()
                    .paragraph(1)
                    .unwrap()
                    .state
                    .geometry
                    .active(),
            "retained and cold geometry fixtures match"
        );
        assert_eq!(
            without_runtime_identity(&expected),
            without_runtime_identity(cold.measured_semantic_views(cold_measure).unwrap()),
            "first-demand ellipsis measurement and lines match a cold query"
        );
        let borrowed_glyphs = |engine: &TextEngine| {
            let count = engine.borrowed_paragraph_layout(4, 1).unwrap();
            let mut glyphs = vec![super::super::positioning::SemanticGlyph::default(); count];
            for (chunk_index, chunk) in glyphs
                .chunks_mut(super::super::layout_borrow::BORROWED_GLYPH_CAPACITY)
                .enumerate()
            {
                engine
                    .borrowed_paragraph_glyphs(
                        4,
                        1,
                        chunk_index * super::super::layout_borrow::BORROWED_GLYPH_CAPACITY,
                        chunk,
                    )
                    .unwrap();
            }
            glyphs
        };
        // Both fixtures were built with the same authenticated INTER bytes, glyph count, binding,
        // and stack by `shaped_engine_with_font_styles_and_geometry`; only runtime handles differ.
        let without_glyph_runtime_identity =
            |glyphs: &[super::super::positioning::SemanticGlyph]| {
                glyphs
                    .iter()
                    .copied()
                    .map(|mut glyph| {
                        glyph.stable_id = 0;
                        glyph.font_handle = 0;
                        glyph
                    })
                    .collect::<Vec<_>>()
            };
        assert_eq!(
            without_glyph_runtime_identity(&borrowed_glyphs(&engine)),
            without_glyph_runtime_identity(&borrowed_glyphs(&cold)),
            "borrowed renderer glyphs match the cold ellipsis output"
        );
        super::super::work_attribution::reset();
        let before_repeat_shape_calls = crate::SHAPINGS.with(core::cell::Cell::get);
        let repeated = engine
            .measure_paragraph_with_shaper(&mut shaper, borrowed_query, 1)
            .unwrap();
        assert_eq!(engine.measured_semantic_views(repeated).unwrap(), expected);
        let repeated_work = super::super::work_attribution::snapshot();
        assert_eq!(
            crate::SHAPINGS.with(core::cell::Cell::get) - before_repeat_shape_calls,
            0
        );
        assert_eq!(repeated_work.intrinsic_flow_preparations, 0);
        engine.commit_measure(repeated).unwrap();
        let prepared_revision = engine.planner_preparation_revision(4).unwrap();
        assert_eq!(prepared_revision, setter_preparation_revision);

        super::super::work_attribution::reset();
        let before_publication_shape_calls = crate::SHAPINGS.with(core::cell::Cell::get);
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, borrowed_query, 2)
            .unwrap();
        assert_eq!(engine.prepared_semantic_views(prepared).unwrap(), expected);
        let publication_work = super::super::work_attribution::snapshot();
        assert_eq!(
            crate::SHAPINGS.with(core::cell::Cell::get) - before_publication_shape_calls,
            0
        );
        assert_eq!(publication_work.intrinsic_flow_preparations, 0);
        let committed = engine.commit_update(prepared).unwrap();
        assert_eq!(committed.revision, RootRevision { engine: 2, root: 2 });
        assert_eq!(engine.root_revision(4).unwrap(), committed.revision);
        assert_eq!(
            engine.planner_preparation_revision(4).unwrap(),
            prepared_revision
        );
        let planner = engine.planners.get(&4).unwrap();
        assert_eq!(
            planner.published_preparation_revision,
            planner.preparation_revision
        );
        assert_visible_shape_equal_across_registries(
            engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap(),
            cold.planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap(),
            "mask-zero setter followed by ellipsis query and publication",
            CrossRegistryHandles {
                warm_font: 101,
                cold_font: 1,
                warm_binding: 20,
                cold_binding: 42,
            },
        );
        assert_eq!(
            without_glyph_runtime_identity(&borrowed_glyphs(&engine)),
            without_glyph_runtime_identity(&borrowed_glyphs(&cold)),
            "published borrowed glyphs remain cold-equivalent"
        );
    }

    #[test]
    fn stale_measure_result_invalidates_the_derived_root() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();
        engine.reserve_root_text(4, 8).unwrap();

        let initial_bytes = text_mutation_bytes(&[(0, 0, &[0x61, 0x62, 0x63])]);
        let mut initial = update(0, 0, 0);
        initial.text_mutations =
            parse_text_mutations(&initial_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine.prepare_update(initial, 1).unwrap();
        engine.commit_update(prepared).unwrap();

        let edit_bytes = text_mutation_bytes(&[(1, 1, &[0x78])]);
        let mut query = update(1, 1, 1);
        query.text_mutations =
            parse_text_mutations(&edit_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let measured = engine.measure_paragraph(query, 1).unwrap();

        // A result must belong to the latest measured preparation. A mismatched witness is an
        // internal contract breach, so discard the derived root rather than restoring it.
        engine.planners.get_mut(&4).unwrap().measure_generation += 1;
        assert_eq!(
            engine.commit_measure(measured),
            Err(EngineError::RevisionConflict)
        );
        assert_eq!(engine.root_revision(4), Err(EngineError::RootMissing));
        assert!(engine.invalidated_roots.contains_key(&4));
    }

    #[test]
    fn unpublished_frontier_deduplicates_owners_and_retires_removed_identity() {
        let mut planner = PlannerState::default();
        for id in 1..=3 {
            planner.prepare_upsert(id, id, false).unwrap();
        }
        planner.lifecycle_prepared = true;
        planner.commit_paragraphs(true);
        for id in [3, 1, 3, 2] {
            admit_preparation_owner(
                &mut planner.pending_preparation_ids,
                &mut planner.unpublished_preparation_ids,
                id,
            )
            .unwrap();
            planner.paragraph_mut(id).unwrap().positioned_changed = true;
            let capacity = planner.unpublished_preparation_ids.capacity();
            planner.commit_paragraphs(false);
            assert!(planner.pending_preparation_ids.is_empty());
            assert_eq!(planner.unpublished_preparation_ids.capacity(), capacity);
        }
        assert_eq!(planner.unpublished_preparation_ids, [3, 1, 2]);

        // Successful measurement can adopt removal before renderer publication.
        let removed_incarnation = planner.paragraph(3).unwrap().incarnation;
        planner.paragraph_mut(3).unwrap().pending_remove = true;
        planner.pending_next_paragraph_incarnation = planner.next_paragraph_incarnation;
        planner.lifecycle_prepared = true;
        planner.commit_paragraphs(false);
        assert_eq!(planner.unpublished_preparation_ids, [1, 2]);
        planner.pending_next_paragraph_incarnation = planner.next_paragraph_incarnation;
        planner.prepare_upsert(3, 3, false).unwrap();
        assert_ne!(
            planner.paragraph(3).unwrap().incarnation,
            removed_incarnation
        );
        admit_preparation_owner(
            &mut planner.pending_preparation_ids,
            &mut planner.unpublished_preparation_ids,
            3,
        )
        .unwrap();
        planner.paragraph_mut(3).unwrap().positioned_changed = true;
        planner.lifecycle_prepared = true;
        planner.commit_paragraphs(false);
        assert_eq!(planner.unpublished_preparation_ids, [1, 2, 3]);

        // A staged edit of an already-unpublished owner must settle once, not in both passes.
        admit_preparation_owner(
            &mut planner.pending_preparation_ids,
            &mut planner.unpublished_preparation_ids,
            1,
        )
        .unwrap();
        planner.paragraph_mut(1).unwrap().positioned_changed = true;
        {
            let inspection = &mut planner.paragraph_mut(1).unwrap().state.intrinsic_inspection;
            *inspection.pending_mut() = IntrinsicInspection::Flow;
            inspection.mark_prepared();
        }
        super::super::work_attribution::reset();
        planner.commit_paragraphs(true);
        let work = super::super::work_attribution::snapshot();
        assert_eq!(work.publication_commit_visits, 3);
        assert_eq!(work.publication_ack_only_visits, 2);
        assert!(
            planner
                .paragraph(1)
                .unwrap()
                .state
                .intrinsic_inspection
                .active()
                == &IntrinsicInspection::Flow
        );
        assert!(planner.unpublished_preparation_ids.is_empty());
        assert!(planner.pending_preparation_ids.is_empty());
        assert!(
            planner
                .paragraphs
                .iter()
                .all(|p| !p.preparation_changed_since_publication)
        );
    }

    #[test]
    fn measure_rejects_foreign_semantic_rows_before_preparation() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.register_font_stack(7, &[42]).unwrap();
        engine.create_root(4).unwrap();
        engine.reserve_root_text(4, 8).unwrap();

        let lifecycle = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 1, 0),
            (PARAGRAPH_MUTATION_UPSERT, 2, 1),
        ]);
        let text = paragraph_text_mutation_bytes(&[(1, 0, 0, &[0x61]), (2, 0, 0, &[0x62])]);
        let mut initial = update(0, 0, 0);
        initial.limits.max_paragraphs = 2;
        initial.paragraph_mutations =
            parse_paragraph_mutations(&lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        initial.text_mutations =
            parse_text_mutations(&text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        let prepared = engine.prepare_update(initial, 1).unwrap();
        engine.commit_update(prepared).unwrap();

        let revision_before = engine.root_revision(4).unwrap();
        let preparation_revision_before = engine.planner_preparation_revision(4).unwrap();
        let committed_text_before = [1, 2].map(|id| {
            (
                id,
                engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .paragraph(id)
                    .unwrap()
                    .state
                    .text
                    .committed()
                    .units
                    .clone(),
            )
        });
        for (input, label) in [
            (ParagraphInputKind::Text, "text"),
            (ParagraphInputKind::Style, "style"),
            (ParagraphInputKind::Constraint, "constraint"),
            (ParagraphInputKind::InlineObject, "inline object"),
        ] {
            let mut query = update(1, 1, 1);
            query.limits.max_paragraphs = 2;
            let mut bytes: Vec<u8>;
            match input {
                ParagraphInputKind::Text => {
                    bytes =
                        paragraph_text_mutation_bytes(&[(1, 0, 0, &[0x78]), (2, 0, 0, &[0x79])]);
                    query.text_mutations =
                        parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
                }
                ParagraphInputKind::Style => {
                    bytes = root_style_bytes_for_text(7, 1);
                    write_u32(
                        &mut bytes,
                        ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize
                            + abi::ENGINE_STYLE_MUTATION_PARAGRAPH_ID,
                        2,
                    );
                    query.style_mutations =
                        parse_style_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                            .unwrap();
                }
                ParagraphInputKind::Constraint => {
                    bytes = geometry_with_constraint_owners(&[2]);
                    query.geometry = parse_test_geometry(&bytes, 1, 0, query.limits);
                }
                ParagraphInputKind::InlineObject => {
                    bytes = geometry_with_inline_object_owners(&[2]);
                    query.geometry = parse_test_geometry(&bytes, 0, 1, query.limits);
                }
            }
            assert_eq!(
                engine.measure_paragraph(query, 1),
                Err(EngineError::InvalidRequest),
                "foreign {label} rows cannot be applied while measuring paragraph 1"
            );
            assert_eq!(engine.root_revision(4), Ok(revision_before));
            assert_eq!(
                engine.planner_preparation_revision(4),
                Ok(preparation_revision_before)
            );
            for (id, expected) in &committed_text_before {
                assert_eq!(
                    engine
                        .planners
                        .get(&4)
                        .unwrap()
                        .paragraph(*id)
                        .unwrap()
                        .state
                        .text
                        .committed()
                        .units
                        .as_slice(),
                    expected.as_slice()
                );
            }
        }

        // Empty semantic input remains a valid query, and a sibling lifecycle removal is
        // allowed because lifecycle rows are separate from the single-paragraph input index.
        let mut empty_query = update(1, 1, 1);
        empty_query.limits.max_paragraphs = 2;
        let measured = engine.measure_paragraph(empty_query, 1).unwrap();
        engine.commit_measure(measured).unwrap();
        let removal = paragraph_mutation_bytes(&[(PARAGRAPH_MUTATION_REMOVE, 2, 0)]);
        let mut sibling_removal = update(1, 1, 1);
        sibling_removal.limits.max_paragraphs = 2;
        sibling_removal.paragraph_mutations =
            parse_paragraph_mutations(&removal, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let measured = engine.measure_paragraph(sibling_removal, 1).unwrap();
        engine.commit_measure(measured).unwrap();
        assert!(engine.planners.get(&4).unwrap().paragraph(2).is_none());

        let prepared = engine.prepare_update(update(1, 1, 1), 2).unwrap();
        engine.commit_update(prepared).unwrap();
        assert_eq!(
            engine.root_revision(4),
            Ok(RootRevision { engine: 2, root: 2 })
        );
        assert_eq!(engine.planners.get(&4).unwrap().active_order().len(), 1);
    }

    #[test]
    fn a_query_cannot_measure_the_paragraph_its_lifecycle_removes() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();
        engine.reserve_root_text(4, 8).unwrap();

        let initial_bytes = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 1, 0),
            (PARAGRAPH_MUTATION_UPSERT, 2, 1),
        ]);
        let mut initial = update(0, 0, 0);
        initial.limits.max_paragraphs = 2;
        initial.paragraph_mutations =
            parse_paragraph_mutations(&initial_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2)
                .unwrap();
        let prepared = engine.prepare_update(initial, 1).unwrap();
        engine.commit_update(prepared).unwrap();

        let removal_bytes = paragraph_mutation_bytes(&[(PARAGRAPH_MUTATION_REMOVE, 2, 0)]);
        let mut query = update(1, 1, 1);
        query.limits.max_paragraphs = 2;
        query.paragraph_mutations =
            parse_paragraph_mutations(&removal_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                .unwrap();
        assert_eq!(
            engine.measure_paragraph(query, 2),
            Err(EngineError::InvalidRequest)
        );
        assert!(engine.planners.get(&4).unwrap().paragraph(2).is_some());
    }

    #[test]
    fn many_sparse_windows_visit_each_retained_cluster_once_in_both_directions() {
        const UNIT_COUNT: usize = 128;
        let edits = (1..UNIT_COUNT)
            .step_by(2)
            .map(|offset| TextEdit {
                old_start: offset,
                old_end: offset + 1,
                new_start: offset,
                new_end: offset + 1,
            })
            .collect::<Vec<_>>();
        let source_run = |direction| ShapingRun {
            text_start: 0,
            text_end: UNIT_COUNT as u32,
            script: 0,
            direction,
            bidi_level: direction,
            style: ResolvedStyle::default(),
        };
        let shaped_run = ShapedRun {
            source_run: 0,
            binding_handle: 1,
            font_handle: 1,
            text_start: 0,
            text_end: UNIT_COUNT as u32,
            glyph_start: 0,
            glyph_count: UNIT_COUNT as u32,
        };

        for rtl in [false, true] {
            let clusters = if rtl {
                (0..UNIT_COUNT as u32).rev().collect()
            } else {
                (0..UNIT_COUNT as u32).collect()
            };
            let shape = ShapeArena {
                runs: vec![shaped_run],
                glyph_ids: vec![1; UNIT_COUNT],
                clusters,
                x_advances: vec![1; UNIT_COUNT],
                y_advances: vec![0; UNIT_COUNT],
                x_offsets: vec![0; UNIT_COUNT],
                y_offsets: vec![0; UNIT_COUNT],
                glyph_flags: vec![0; UNIT_COUNT],
                beyond_pairs: vec![false; UNIT_COUNT],
            };
            let before = crate::SPARSE_BOUNDARY_VISITS.with(core::cell::Cell::get);
            let mut windows = Vec::new();
            assert!(
                build_sparse_shape_windows(
                    &edits,
                    &shape,
                    shaped_run,
                    source_run(u8::from(rtl)),
                    &mut windows,
                )
                .unwrap()
            );
            let visits = crate::SPARSE_BOUNDARY_VISITS.with(core::cell::Cell::get) - before;
            assert_eq!(visits, UNIT_COUNT, "one traversal for rtl={rtl}");
            assert_eq!(windows.len(), edits.len());
            for (window, edit) in windows.iter().zip(&edits) {
                let start = edit.old_start as u32;
                let end = edit.old_end as u32;
                assert_eq!((window.old_start, window.old_end), (start, end));
                assert_eq!((window.new_start, window.new_end), (start, end));
                assert_eq!(window.probe_end, (end + 1).min(UNIT_COUNT as u32));
                let expected_glyphs = if rtl {
                    (UNIT_COUNT - edit.old_end, UNIT_COUNT - edit.old_start)
                } else {
                    (edit.old_start, edit.old_end)
                };
                assert_eq!(
                    (window.old_glyph_start, window.old_glyph_end),
                    expected_glyphs
                );
            }
        }
    }

    #[test]
    fn measured_first_label_edit_attributes_ordered_binding_expansion() {
        const INITIAL: &str = "ticker 000";
        const CHANGED: &str = "quote! 000";
        let initial_units = utf16(INITIAL);
        let changed_units = utf16(CHANGED);
        assert_eq!(initial_units.len(), changed_units.len());

        let mut template = root_geometry_bytes();
        write_u32(
            &mut template,
            ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize + abi::ENGINE_CONSTRAINT_MAX_LINES,
            0,
        );
        let header = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let stride = abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        for (paragraph_count, compositing_independent, split_transform) in [
            (100_u32, false, true),
            (100, true, true),
            (1_000, false, true),
            (1_000, true, true),
            (100, false, false),
            (100, true, false),
            (1_000, false, false),
            (1_000, true, false),
        ] {
            // This native structural discriminator uses the repository's DotGothic fixture;
            // the named publication profile uses Inter and has a separate artifact receipt.
            let (mut engine, mut shaper) =
                shaped_outlined_engine_with_draw_transform(INITIAL, split_transform);
            let draw_key_mode = if split_transform { "direct" } else { "indexed" };
            let draw_key_mask = engine.codec(9).unwrap().programs()[0].draw_key_mask;
            assert_eq!(
                draw_key_mask & crate::engine::codec::BATCH_TRANSFORM != 0,
                split_transform
            );
            let lifecycle_records: Vec<_> = (2..=paragraph_count)
                .map(|id| (PARAGRAPH_MUTATION_UPSERT, id, id - 1))
                .collect();
            let text_records: Vec<_> = (2..=paragraph_count)
                .map(|id| (id, 0, 0, initial_units.as_slice()))
                .collect();
            let style_records: Vec<_> = (2..=paragraph_count).map(|id| (id, 0)).collect();
            let lifecycle = paragraph_mutation_bytes(&lifecycle_records);
            let texts = paragraph_text_mutation_bytes(&text_records);
            let mut styles = paragraph_root_style_bytes(&style_records);
            for index in 0..style_records.len() {
                write_u32(
                    &mut styles,
                    header
                        + index * abi::ENGINE_STYLE_MUTATION_RECORD_SIZE as usize
                        + abi::ENGINE_STYLE_MUTATION_TEXT_END,
                    initial_units.len() as u32,
                );
            }
            let region_offset = header + paragraph_count as usize * stride;
            let mut geometry = vec![0; region_offset + abi::ENGINE_REGION_RECORD_SIZE as usize];
            for id in 1..=paragraph_count {
                let offset = header + (id as usize - 1) * stride;
                geometry[offset..offset + stride]
                    .copy_from_slice(&template[header..header + stride]);
                write_u32(
                    &mut geometry,
                    offset + abi::ENGINE_CONSTRAINT_PARAGRAPH_ID,
                    id,
                );
            }
            geometry[region_offset..].copy_from_slice(&template[header + stride..]);

            let mut initial = update(1, 1, 1);
            initial.compositing_independent = compositing_independent;
            initial.limits.max_paragraphs = paragraph_count;
            initial.limits.max_regions = paragraph_count;
            initial.limits.max_clusters = paragraph_count * initial_units.len() as u32;
            initial.limits.max_lines = paragraph_count;
            initial.limits.max_output_bytes = 1 << 24;
            initial.paragraph_mutations = parse_paragraph_mutations(
                &lifecycle,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                paragraph_count - 1,
            )
            .unwrap();
            initial.text_mutations = parse_text_mutations(
                &texts,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                paragraph_count - 1,
            )
            .unwrap();
            initial.style_mutations = parse_style_mutations(
                &styles,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                paragraph_count - 1,
            )
            .unwrap();
            initial.geometry = parse_geometry(
                &geometry,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                paragraph_count,
                region_offset as u32,
                1,
                0,
                0,
                0,
                0,
                initial.limits,
            )
            .unwrap();
            let limits = initial.limits;
            let prepared = engine
                .prepare_update_with_shaper(&mut shaper, initial, 2)
                .unwrap();
            let initial_plan = engine.prepared_plan(prepared).unwrap();
            assert_eq!(
                initial_plan.primitives.len(),
                if split_transform {
                    paragraph_count as usize
                } else {
                    1
                }
            );
            assert_eq!(
                initial_plan.draws.len(),
                if split_transform {
                    paragraph_count as usize
                } else {
                    1
                }
            );
            engine.commit_update(prepared).unwrap();

            let before = engine.gather.view().plan_input().glyphs.to_vec();
            let glyphs_per_owner = engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(1)
                .unwrap()
                .state
                .positioned
                .committed()
                .outlined_count();
            assert_eq!(glyphs_per_owner, 10);
            assert_eq!(before.len(), paragraph_count as usize * glyphs_per_owner);
            let bytes = paragraph_text_mutation_bytes(&[(
                1,
                0,
                initial_units.len() as u32,
                changed_units.as_slice(),
            )]);
            let mut edit = update(2, 2, 2);
            edit.compositing_independent = compositing_independent;
            edit.limits = limits;
            edit.semantic_view_mask = super::super::frame::SEMANTIC_VIEW_MEASUREMENT;
            edit.text_mutations =
                parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
            let measured = engine
                .measure_paragraph_with_shaper(&mut shaper, edit, 1)
                .unwrap();
            assert!(!engine.measured_semantic_views(measured).unwrap().is_empty());
            engine.commit_measure(measured).unwrap();

            let binding_skips_before = engine.retained_binding_compilation_skips(4).unwrap();
            super::super::work_attribution::reset();
            let mut publication = update(2, 2, 2);
            publication.compositing_independent = compositing_independent;
            publication.limits = limits;
            let prepared = engine
                .prepare_update_with_shaper(&mut shaper, publication, 3)
                .unwrap();
            let plan = engine.prepared_plan(prepared).unwrap();
            let primitive_count = plan.primitives.len();
            let changed_draw_glyphs = usize::from(plan.primitives.first().unwrap().record_count);
            let draw_count = plan.draws.len();
            let retained_host_topology = plan.retained_host_topology;
            let warm_host: Vec<_> = plan
                .primitives
                .iter()
                .map(|primitive| {
                    (
                        primitive.record_count,
                        primitive.logical_order,
                        primitive.record_index,
                        primitive.inline_start.to_bits(),
                        primitive.block_start.to_bits(),
                        primitive.inline_extent.to_bits(),
                        primitive.block_extent.to_bits(),
                    )
                })
                .collect();
            engine.commit_update(prepared).unwrap();
            let work = super::super::work_attribution::snapshot();
            let after = engine.gather.view().plan_input().glyphs.to_vec();
            let changed_glyphs = engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(1)
                .unwrap()
                .state
                .positioned
                .committed()
                .outlined_count();
            assert_eq!(changed_glyphs, 10);
            assert_eq!(
                after.len(),
                (paragraph_count as usize - 1) * glyphs_per_owner + changed_glyphs
            );
            assert_ne!(after[0].stable_id, before[0].stable_id);
            assert!((1..=changed_glyphs).contains(&work.ordered_admission_visits));
            assert!((1..=work.ordered_admission_visits).contains(&work.ordered_instance_rewrites));
            assert_eq!(
                changed_draw_glyphs,
                if split_transform {
                    changed_glyphs
                } else {
                    after.len()
                }
            );
            let (block_size, block_bytes, retained_blocks, block_capacity) =
                engine.planners.get(&4).unwrap().plan.block_stats();
            assert_eq!(block_size, 32);
            assert!(block_bytes > 0);
            if split_transform || !compositing_independent {
                assert_eq!(
                    work.draw_reduced_glyphs,
                    if split_transform {
                        changed_glyphs
                    } else {
                        after.len()
                    }
                );
                assert_eq!(work.draw_folded_blocks, 0);
                assert_eq!((retained_blocks, block_capacity), (0, 0));
            } else {
                assert!(work.draw_reduced_glyphs <= 2 * block_size + changed_glyphs);
                assert!(work.draw_folded_blocks >= after.len() / block_size - 2);
                assert_eq!(retained_blocks, after.len() / block_size);
                assert!(block_capacity >= retained_blocks);
            }
            assert_eq!(
                engine.retained_binding_compilation_skips(4),
                Ok(binding_skips_before)
            );
            assert_eq!(
                primitive_count,
                if split_transform {
                    paragraph_count as usize
                } else {
                    1
                }
            );
            assert_eq!(
                draw_count,
                if split_transform {
                    paragraph_count as usize
                } else {
                    1
                }
            );
            assert_gather_matches_full(&mut engine);
            let (mut cold, mut cold_shaper) =
                shaped_outlined_engine_with_draw_transform(CHANGED, split_transform);
            let mut cold_initial = update(1, 1, 1);
            cold_initial.compositing_independent = compositing_independent;
            cold_initial.limits = limits;
            cold_initial.paragraph_mutations = parse_paragraph_mutations(
                &lifecycle,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                paragraph_count - 1,
            )
            .unwrap();
            cold_initial.text_mutations = parse_text_mutations(
                &texts,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                paragraph_count - 1,
            )
            .unwrap();
            cold_initial.style_mutations = parse_style_mutations(
                &styles,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                paragraph_count - 1,
            )
            .unwrap();
            cold_initial.geometry = parse_geometry(
                &geometry,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                paragraph_count,
                region_offset as u32,
                1,
                0,
                0,
                0,
                0,
                limits,
            )
            .unwrap();
            let cold_prepared = cold
                .prepare_update_with_shaper(&mut cold_shaper, cold_initial, 2)
                .unwrap();
            let cold_plan = cold.prepared_plan(cold_prepared).unwrap();
            assert_eq!(cold_plan.primitives.len(), primitive_count);
            assert_eq!(cold_plan.draws.len(), draw_count);
            let cold_host: Vec<_> = cold_plan
                .primitives
                .iter()
                .map(|primitive| {
                    (
                        primitive.record_count,
                        primitive.logical_order,
                        primitive.record_index,
                        primitive.inline_start.to_bits(),
                        primitive.block_start.to_bits(),
                        primitive.inline_extent.to_bits(),
                        primitive.block_extent.to_bits(),
                    )
                })
                .collect();
            assert_eq!(warm_host, cold_host);
            assert_eq!(
                cold_plan
                    .primitives
                    .iter()
                    .map(|primitive| u32::from(primitive.record_count))
                    .sum::<u32>(),
                after.len() as u32
            );
            cold.commit_update(cold_prepared).unwrap();
            assert_gather_matches_full(&mut cold);
            let cold_gather = cold.gather.view();
            let cold_output = cold_gather.plan_input();
            assert_eq!(cold_output.glyphs.len(), after.len());
            for (warm_glyph, cold_glyph) in after.iter().zip(cold_output.glyphs) {
                let mut expected = *cold_glyph;
                expected.stable_id = warm_glyph.stable_id;
                expected.content_revision = warm_glyph.content_revision;
                expected.semantic_id = warm_glyph.semantic_id;
                assert_eq!(*warm_glyph, expected);
            }
            let warm_output = engine.gather.view();
            let warm_output = warm_output.plan_input();
            assert_eq!(
                warm_output.placement_slots.len(),
                cold_output.placement_slots.len()
            );
            let warm_placements = engine
                .planners
                .get(&4)
                .unwrap()
                .plan
                .buffer_bytes(super::super::render_plan::SESSION_PLACEMENT_BUFFER_ID)
                .unwrap();
            let cold_placements = cold
                .planners
                .get(&4)
                .unwrap()
                .plan
                .buffer_bytes(super::super::render_plan::SESSION_PLACEMENT_BUFFER_ID)
                .unwrap();
            for (warm_slot, cold_slot) in warm_output
                .placement_slots
                .iter()
                .zip(cold_output.placement_slots)
            {
                assert_ne!(*warm_slot, u32::MAX);
                assert_ne!(*cold_slot, u32::MAX);
                let warm_offset = usize::try_from(*warm_slot).unwrap().checked_mul(8).unwrap();
                let cold_offset = usize::try_from(*cold_slot).unwrap().checked_mul(8).unwrap();
                assert_eq!(
                    warm_placements.get(warm_offset..warm_offset + 8).unwrap(),
                    cold_placements.get(cold_offset..cold_offset + 8).unwrap()
                );
            }
            assert_eq!(warm_output.f32_fields, cold_output.f32_fields);
            assert_eq!(warm_output.u32_fields, cold_output.u32_fields);
            let warm_planner = engine.planners.get(&4).unwrap();
            let cold_planner = cold.planners.get(&4).unwrap();
            for id in 1..=paragraph_count {
                assert_visible_shape_equal(
                    &warm_planner.paragraph(id).unwrap().state,
                    &cold_planner.paragraph(id).unwrap().state,
                    "draw-key cold scene",
                );
            }
            std::eprintln!(
                "binding discriminator {paragraph_count} owners, compositing_independent={compositing_independent}, draw_key_mode={draw_key_mode}: glyphs={}, admission={}, rewrites={}, draw_reduced={}, primitives={primitive_count}, draws={draw_count}, retained_host_topology={retained_host_topology}",
                after.len(),
                work.ordered_admission_visits,
                work.ordered_instance_rewrites,
                work.draw_reduced_glyphs,
            );
        }
    }

    #[test]
    fn sparse_edit_work_attribution_separates_preparation_from_root_publication() {
        // Reuse the shaped cold oracle, real font and wire encoders. Counter assertions describe
        // work, not elapsed time; each phase resets after fixture setup/cold construction.
        let mut template = root_geometry_bytes();
        write_u32(
            &mut template,
            ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize + abi::ENGINE_CONSTRAINT_MAX_LINES,
            0,
        );
        let template_region = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize
            + abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        for (start, clip_start, end, clip_end, offset) in [
            (
                abi::ENGINE_REGION_INLINE_START,
                abi::ENGINE_REGION_CLIP_INLINE_START,
                abi::ENGINE_REGION_INLINE_END,
                abi::ENGINE_REGION_CLIP_INLINE_END,
                7.0,
            ),
            (
                abi::ENGINE_REGION_BLOCK_START,
                abi::ENGINE_REGION_CLIP_BLOCK_START,
                abi::ENGINE_REGION_BLOCK_END,
                abi::ENGINE_REGION_CLIP_BLOCK_END,
                11.0,
            ),
        ] {
            write_f32(&mut template, template_region + start, offset);
            write_f32(&mut template, template_region + clip_start, offset);
            write_f32(&mut template, template_region + end, 100.0 + offset);
            write_f32(&mut template, template_region + clip_end, 100.0 + offset);
        }
        const FONT: &[u8] = include_bytes!(
            "../../../../../../benches/fixtures/fonts/dot-gothic-16/DotGothic16-Regular.ttf"
        );
        let cold_styles = root_style_bytes_for_text(7, 1);
        let (cold_changed, _) = shaped_engine_with_font_styles_geometry_and_extents(
            "b",
            FONT,
            9_362,
            &cold_styles,
            1,
            Some((&template, 0)),
            true,
        );
        let cold_changed = cold_changed.planners.get(&4).unwrap();
        for paragraph_count in [10_u32, 16, 100, 1_000, 1_024] {
            let (mut engine, mut shaper) = shaped_outlined_engine("a");
            let lifecycle_records: Vec<_> = (2..=paragraph_count)
                .map(|id| (PARAGRAPH_MUTATION_UPSERT, id, id - 1))
                .collect();
            let units = [0x61_u16];
            let text_records: Vec<_> = (2..=paragraph_count)
                .map(|id| (id, 0, 0, units.as_slice()))
                .collect();
            let style_records: Vec<_> = (2..=paragraph_count).map(|id| (id, 0)).collect();
            let lifecycle = paragraph_mutation_bytes(&lifecycle_records);
            let texts = paragraph_text_mutation_bytes(&text_records);
            let styles = paragraph_root_style_bytes(&style_records);
            let mut initial = update(1, 1, 1);
            initial.limits.max_paragraphs = paragraph_count;
            initial.limits.max_regions = paragraph_count;
            initial.limits.max_clusters = paragraph_count;
            initial.limits.max_lines = paragraph_count;
            initial.limits.max_output_bytes = 1 << 24;
            initial.paragraph_mutations = parse_paragraph_mutations(
                &lifecycle,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                paragraph_count - 1,
            )
            .unwrap();
            initial.text_mutations = parse_text_mutations(
                &texts,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                paragraph_count - 1,
            )
            .unwrap();
            initial.style_mutations = parse_style_mutations(
                &styles,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                paragraph_count - 1,
            )
            .unwrap();
            // Share the existing region while assigning its constraint to every label.
            let header = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
            let stride = abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
            let region_offset = header + paragraph_count as usize * stride;
            let mut geometry = vec![0; region_offset + abi::ENGINE_REGION_RECORD_SIZE as usize];
            for id in 1..=paragraph_count {
                let offset = header + (id as usize - 1) * stride;
                geometry[offset..offset + stride]
                    .copy_from_slice(&template[header..header + stride]);
                write_u32(
                    &mut geometry,
                    offset + abi::ENGINE_CONSTRAINT_PARAGRAPH_ID,
                    id,
                );
            }
            geometry[region_offset..].copy_from_slice(&template[header + stride..]);
            initial.geometry = parse_geometry(
                &geometry,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                paragraph_count,
                region_offset as u32,
                1,
                0,
                0,
                0,
                0,
                initial.limits,
            )
            .unwrap();
            let prepared = engine
                .prepare_update_with_shaper(&mut shaper, initial, 2)
                .unwrap();
            let buffer_id = super::super::render_plan::SESSION_PLACEMENT_BUFFER_ID;
            let initial_plan = engine.prepared_plan(prepared).unwrap();
            let initial_generation = initial_plan
                .session_buffers
                .iter()
                .find(|buffer| buffer.id == buffer_id)
                .map(|buffer| buffer.generation)
                .or_else(|| {
                    initial_plan
                        .session_patches
                        .iter()
                        .find(|patch| patch.buffer_id == buffer_id)
                        .map(|patch| patch.buffer_generation)
                })
                .unwrap();
            engine.commit_update(prepared).unwrap();
            if paragraph_count == 1_024 {
                // Ten real shaped glyphs distinguish per-owner from per-glyph traversal.
                // The first cycle establishes that state outside the attributed intervals.
                // Font/geometry remain this cold fixture's, not the Inter Labs environment.
                let bulk_styles = root_style_bytes_for_text(7, 10);
                let (cold_original, _) = shaped_engine_with_font_styles_geometry_and_extents(
                    "aaaaaaaaaa",
                    FONT,
                    9_362,
                    &bulk_styles,
                    1,
                    Some((&template, 0)),
                    true,
                );
                let (cold_bulk_changed, _) = shaped_engine_with_font_styles_geometry_and_extents(
                    "bbbbbbbbbb",
                    FONT,
                    9_362,
                    &bulk_styles,
                    1,
                    Some((&template, 0)),
                    true,
                );
                let cold_original = cold_original.planners.get(&4).unwrap();
                let cold_bulk_changed = cold_bulk_changed.planners.get(&4).unwrap();
                assert_eq!(
                    cold_original
                        .first_paragraph_state()
                        .unwrap()
                        .positioned
                        .committed()
                        .outlined_count(),
                    10
                );
                assert_eq!(
                    cold_bulk_changed
                        .first_paragraph_state()
                        .unwrap()
                        .positioned
                        .committed()
                        .outlined_count(),
                    10
                );
                initial.limits.max_clusters = paragraph_count * 10;
                for (step, unit) in [0x61_u16, 0x62, 0x61].into_iter().enumerate() {
                    let revision = 2 + u32::try_from(step).unwrap();
                    super::super::work_attribution::reset();
                    for id in 1..=paragraph_count {
                        let units = [unit; 10];
                        let bytes = paragraph_text_mutation_bytes(&[(
                            id,
                            0,
                            if step == 0 { 1 } else { 10 },
                            units.as_slice(),
                        )]);
                        let mut styles = paragraph_root_style_bytes(&[(id, 0)]);
                        write_u32(
                            &mut styles,
                            ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize
                                + abi::ENGINE_STYLE_MUTATION_TEXT_END,
                            10,
                        );
                        let mut edit = update(revision, revision, revision);
                        edit.limits = initial.limits;
                        edit.semantic_view_mask = super::super::frame::SEMANTIC_VIEW_MEASUREMENT
                            | super::super::frame::SEMANTIC_VIEW_BORROWED_LAYOUT;
                        edit.text_mutations =
                            parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                                .unwrap();
                        if step == 0 {
                            edit.style_mutations = parse_style_mutations(
                                &styles,
                                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                                1,
                            )
                            .unwrap();
                        }
                        let measured = engine
                            .measure_paragraph_with_shaper(&mut shaper, edit, id)
                            .unwrap();
                        let records = engine.measured_semantic_views(measured).unwrap();
                        assert!(!records.is_empty());
                        // Use the actual Wasm setter serializer, not estimated byte counts.
                        let layout = super::super::render_plan_wire::query_layout(records).unwrap();
                        let mut output = vec![0; usize::try_from(layout.byte_length).unwrap()];
                        let encoded =
                            super::super::render_plan_wire::encode_query(records, &mut output)
                                .unwrap();
                        assert_eq!(encoded.byte_length, layout.byte_length);
                        engine.commit_measure(measured).unwrap();
                    }
                    let preparation = super::super::work_attribution::snapshot();
                    if step != 0 {
                        assert_eq!(preparation.gather_glyph_visits, 0);
                        assert_eq!(preparation.ordered_admission_visits, 0);
                        assert_eq!(preparation.draw_reduced_glyphs, 0);
                        // A summary-only read answers from flow and leaves positioning, which
                        // measures ink, to the publication.
                        assert_eq!(preparation.measurement_ink_glyph_visits, 0);
                        assert_eq!(
                            preparation.measurement_intrinsic_cluster_visits,
                            paragraph_count as usize * 10
                        );
                        assert!(preparation.query_serialized_records >= paragraph_count as usize);
                        assert!(preparation.query_serialized_bytes > 0);
                    }
                    // The reads left positioning owed; it is settled outside the attributed
                    // publication so that phase counts only gather and plan work.
                    let positioning_before = super::super::work_attribution::snapshot();
                    engine.settle_root_positioning(&shaper, 4).unwrap();
                    let positioning = super::super::work_attribution::snapshot();
                    if step != 0 {
                        assert_eq!(
                            positioning.measurement_ink_glyph_visits
                                - positioning_before.measurement_ink_glyph_visits,
                            paragraph_count as usize * 10
                        );
                    }
                    super::super::work_attribution::reset();
                    let mut publication = update(revision, revision, revision);
                    publication.limits = initial.limits;
                    assert_eq!(publication.semantic_view_mask, 0);
                    let prepared = engine
                        .prepare_update_with_shaper(&mut shaper, publication, revision + 1)
                        .unwrap();
                    engine.commit_update(prepared).unwrap();
                    let publication = super::super::work_attribution::snapshot();
                    if step != 0 {
                        assert_eq!(publication.measurement_ink_glyph_visits, 0);
                        assert_eq!(publication.measurement_intrinsic_cluster_visits, 0);
                        assert_eq!(publication.query_serialized_records, 0);
                        assert_eq!(publication.query_serialized_bytes, 0);
                        assert_eq!(
                            publication.publication_commit_visits,
                            paragraph_count as usize
                        );
                        // Only the first mismatched placement-key retained attempt remains.
                        // Exact full output dirt uses sequential physical admission; the former
                        // per-glyph fetches were leaf-local, not whole-tree descents.
                        assert_eq!(publication.rope_point_queries, 1);
                        std::eprintln!(
                            "bulk {paragraph_count}x10 step{step}: preparation={preparation:?}, publication={publication:?}"
                        );
                    }
                    // Observe cold shape/full gather outside the attributed phases.
                    let cold = if unit == 0x62 {
                        cold_bulk_changed
                    } else {
                        cold_original
                    };
                    for id in 1..=paragraph_count {
                        assert_visible_shape_equal(
                            &engine
                                .planners
                                .get(&4)
                                .unwrap()
                                .paragraph(id)
                                .unwrap()
                                .state,
                            cold.first_paragraph_state().unwrap(),
                            "bulk setter/measurement cold parity",
                        );
                    }
                    assert_gather_matches_full(&mut engine);
                }
                continue;
            }
            let clean = engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(2)
                .unwrap()
                .state
                .positioned
                .committed();
            let clean_handle = clean.placement_handle(0).unwrap();
            let clean_translation = clean.placement_translations()[0];
            assert_ne!(clean_translation.translation_inline, 0.0);
            assert_ne!(clean_translation.translation_block, 0.0);
            let clean_offset = clean_handle.slot().get() as usize * 8;
            let clean_bytes = engine
                .planners
                .get(&4)
                .unwrap()
                .plan
                .buffer_bytes(buffer_id)
                .unwrap()[clean_offset..clean_offset + 8]
                .to_vec();
            let untouched: Vec<_> = (2..=paragraph_count)
                .map(|id| {
                    let paragraph = engine.planners.get(&4).unwrap().paragraph(id).unwrap();
                    (id, committed_semantic_rows(&paragraph.state))
                })
                .collect();
            let accepted_before = engine.gather.view().plan_input().glyphs.to_vec();

            let text = text_mutation_bytes(&[(0, 1, &[0x62])]);
            let mut edit = update(2, 2, 2);
            edit.limits = initial.limits;
            edit.text_mutations =
                parse_text_mutations(&text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
            super::super::work_attribution::reset();
            let measured = engine
                .measure_paragraph_with_shaper(&mut shaper, edit, 1)
                .unwrap();
            engine.commit_measure(measured).unwrap();
            let preparation = super::super::work_attribution::snapshot();

            assert_eq!(preparation.gather_paragraph_visits, 0);
            assert_eq!(preparation.gather_glyph_visits, 0);
            assert_eq!(preparation.publication_commit_visits, 0);

            let mut publication = update(2, 2, 2);
            publication.limits = initial.limits;
            super::super::work_attribution::reset();
            let prepared = engine
                .prepare_update_with_shaper(&mut shaper, publication, 3)
                .unwrap();
            if paragraph_count == 16 {
                // Exact-capacity cold root: one changed anchor adds slot16, requiring17 live
                // records before its retired slot can be acknowledged. Clean rows must survive.
                let replacement = engine
                    .prepared_plan(prepared)
                    .unwrap()
                    .session_buffers
                    .iter()
                    .find(|buffer| buffer.id == buffer_id)
                    .unwrap();
                assert!(replacement.generation > initial_generation);
                assert!(replacement.capacity_records > 16);
            }
            engine.commit_update(prepared).unwrap();
            let clean = engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(2)
                .unwrap()
                .state
                .positioned
                .committed();
            assert_eq!(clean.placement_handle(0), Some(clean_handle));
            assert_eq!(
                &engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .plan
                    .buffer_bytes(buffer_id)
                    .unwrap()[clean_offset..clean_offset + 8],
                clean_bytes
            );
            let publication = super::super::work_attribution::snapshot();
            let accepted_after = engine.gather.view().plan_input().glyphs.to_vec();
            assert_eq!(accepted_after.len(), accepted_before.len());
            assert_ne!(accepted_after[0].stable_id, accepted_before[0].stable_id);
            assert!(accepted_after[0].content_revision > accepted_before[0].content_revision);
            for (next, prior) in accepted_after[1..].iter().zip(&accepted_before[1..]) {
                assert_eq!(next.stable_id, prior.stable_id);
                assert_eq!(next.content_revision, prior.content_revision);
            }
            assert_eq!(
                publication.gather_paragraph_visits, 1,
                "{paragraph_count} paragraphs: preparation={preparation:?}, publication={publication:?}"
            );
            assert_eq!(publication.gather_range_skips, 1);
            assert_eq!(publication.placement_key_owner_visits, 1);
            assert_eq!(publication.placement_binding_owner_visits, 1);
            assert_eq!(publication.placement_slot_checks, 1);
            assert_eq!(publication.placement_reconciled_key_groups, 2);
            assert_eq!(publication.ordered_admission_visits, 1);
            assert_eq!(publication.ordered_instance_rewrites, 1);
            assert_eq!(publication.ordered_instance_comparisons, 1);
            assert_eq!(publication.publication_commit_visits, 1);
            // Include a retained-gather attempt followed by suffix rebuild if needed.
            assert!(publication.gather_glyph_visits >= 1);
            assert!(publication.gather_glyph_visits <= 2);
            std::eprintln!(
                "{paragraph_count} paragraphs: preparation={preparation:?}, publication={publication:?}"
            );

            let planner = engine.planners.get(&4).unwrap();
            assert_visible_shape_equal(
                &planner.paragraph(1).unwrap().state,
                cold_changed.first_paragraph_state().unwrap(),
                "sparse root edit attribution",
            );
            for (id, glyphs) in &untouched {
                assert_eq!(
                    committed_semantic_rows(&planner.paragraph(*id).unwrap().state).as_slice(),
                    glyphs.as_slice(),
                );
                assert_eq!(engine.planner_paragraph_preparation_count(4, *id), Ok(1));
            }
            assert_gather_matches_full(&mut engine);

            // First/middle/last dirty owners and separated islands must jump whole clean
            // intervals. Count changes and recordless selection changes use the same fallback.
            let mut order_revision = 3;
            for (ids, units, sparse_expected) in [
                (vec![1], vec![0x63], true),
                (vec![paragraph_count / 2], vec![0x64], true),
                (vec![paragraph_count], vec![0x65], true),
                (
                    vec![1, paragraph_count / 2, paragraph_count],
                    vec![0x66],
                    true,
                ),
                (vec![paragraph_count / 2], vec![0x61, 0x62], false),
                (vec![paragraph_count / 2], vec![0x61], false),
                (vec![paragraph_count / 2], vec![0xffff], false),
                (vec![paragraph_count / 2], vec![0x61], false),
                (vec![paragraph_count], vec![0x61, 0x62], false),
                (vec![paragraph_count], vec![0x61], false),
                (vec![paragraph_count], vec![0xffff], false),
                (vec![paragraph_count], vec![0x61], false),
                // Separated growing/shrinking owners exercise cumulative range offsets.
                (vec![1, paragraph_count / 2], vec![0x61, 0x62], false),
                (vec![1, paragraph_count / 2], vec![0x61], false),
            ] {
                let revision = order_revision;
                order_revision += 1;
                let accepted_before_cycle =
                    sparse_expected.then(|| engine.gather.view().plan_input().glyphs.to_vec());
                let mut count_changed = false;
                for id in &ids {
                    let count = engine
                        .planners
                        .get(&4)
                        .unwrap()
                        .paragraph(*id)
                        .unwrap()
                        .state
                        .text
                        .committed()
                        .units
                        .len();
                    count_changed |= count != units.len();
                    let bytes = paragraph_text_mutation_bytes(&[(
                        *id,
                        0,
                        u32::try_from(count).unwrap(),
                        units.as_slice(),
                    )]);
                    let mut styles = paragraph_root_style_bytes(&[(*id, 0)]);
                    write_u32(
                        &mut styles,
                        ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize
                            + abi::ENGINE_STYLE_MUTATION_TEXT_END,
                        u32::try_from(units.len()).unwrap(),
                    );
                    let mut edit = update(revision, revision, revision);
                    edit.limits = initial.limits;
                    edit.text_mutations =
                        parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
                    // Root styles explicitly cover the text range; resizing text also resizes
                    // that authored range, exactly as a valid public assignment does.
                    if count != units.len() {
                        edit.style_mutations =
                            parse_style_mutations(&styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                                .unwrap();
                    }
                    let measured = engine
                        .measure_paragraph_with_shaper(&mut shaper, edit, *id)
                        .unwrap();
                    engine.commit_measure(measured).unwrap();
                    if count != units.len() {
                        let repeated_bytes = paragraph_text_mutation_bytes(&[(
                            *id,
                            0,
                            u32::try_from(units.len()).unwrap(),
                            units.as_slice(),
                        )]);
                        let mut repeated = update(revision, revision, revision);
                        repeated.limits = initial.limits;
                        repeated.text_mutations = parse_text_mutations(
                            &repeated_bytes,
                            ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                            1,
                        )
                        .unwrap();
                        let measured = engine
                            .measure_paragraph_with_shaper(&mut shaper, repeated, *id)
                            .unwrap();
                        engine.commit_measure(measured).unwrap();
                    }
                }
                let mut publication = update(revision, revision, revision);
                publication.limits = initial.limits;
                let placement_ranges_unchanged = ids.iter().all(|id| {
                    let paragraph = engine.planners.get(&4).unwrap().paragraph(*id).unwrap();
                    paragraph.placement_range.end - paragraph.placement_range.start
                        == paragraph
                            .state
                            .positioned
                            .active()
                            .placement_segments()
                            .len()
                });
                super::super::work_attribution::reset();
                let prepared = engine
                    .prepare_update_with_shaper(&mut shaper, publication, revision + 1)
                    .unwrap();
                engine.commit_update(prepared).unwrap();
                let work = super::super::work_attribution::snapshot();
                if placement_ranges_unchanged {
                    assert_eq!(work.placement_key_owner_visits, ids.len());
                    assert_eq!(work.placement_binding_owner_visits, ids.len());
                }
                if count_changed && ids.len() > 1 {
                    assert_eq!(work.gather_paragraph_visits, ids.len());
                    assert!(work.gather_glyph_visits <= ids.len() * (units.len() + 1));
                    assert_eq!(work.gather_envelope_splices, 1);
                    assert!(work.gather_retained_gap_rows > 0);
                }
                if count_changed && ids == [paragraph_count / 2] {
                    assert_eq!(work.gather_paragraph_visits, 1);
                    assert!(work.gather_glyph_visits <= units.len() + 1);
                }
                if !sparse_expected && ids == [paragraph_count] && units != [0xffff] {
                    // Count growth/shrink and recordless-to-selected tail preserve every
                    // preceding paragraph's physical instance records.
                    assert_eq!(work.gather_paragraph_visits, 1);
                    assert_eq!(work.ordered_admission_visits, units.len());
                    assert_eq!(work.ordered_instance_rewrites, units.len());
                    assert_eq!(work.ordered_instance_comparisons, units.len());
                }
                if sparse_expected {
                    let before = accepted_before_cycle.as_ref().unwrap();
                    let after = engine.gather.view().plan_input().glyphs.to_vec();
                    assert_eq!(before.len(), paragraph_count as usize);
                    assert_eq!(after.len(), before.len());
                    for (index, (prior, next)) in before.iter().zip(after).enumerate() {
                        let id = u32::try_from(index).unwrap() + 1;
                        if ids.contains(&id) {
                            assert_ne!(next.stable_id, prior.stable_id);
                            assert!(next.content_revision > prior.content_revision);
                        } else {
                            assert_eq!(next.stable_id, prior.stable_id);
                            assert_eq!(next.content_revision, prior.content_revision);
                        }
                    }
                    assert_eq!(work.gather_paragraph_visits, ids.len());
                    assert_eq!(work.placement_key_owner_visits, ids.len());
                    assert_eq!(work.placement_binding_owner_visits, ids.len());
                    // The exact-key attempt stops at the first changed anchor. The shared
                    // structural union independently visits one old and one new key per owner.
                    assert!((1..=ids.len()).contains(&work.placement_slot_checks));
                    assert_eq!(work.placement_reconciled_key_groups, 2 * ids.len());
                    assert_eq!(work.ordered_admission_visits, ids.len());
                    assert_eq!(work.ordered_instance_rewrites, ids.len());
                    assert_eq!(work.ordered_instance_comparisons, ids.len());
                    let intervals = if ids.len() == 3 {
                        2
                    } else if ids[0] == 1 || ids[0] == paragraph_count {
                        1
                    } else {
                        2
                    };
                    assert_eq!(work.gather_range_skips, intervals);
                }
                assert_gather_matches_full(&mut engine);
            }

            let middle = paragraph_count / 2;
            for (first_text, middle_text, segment_counts, sparse, decorate) in [
                ("aa", "a\na", [1, 3], false, false),
                ("a\na", "aa", [3, 1], false, false),
                ("b\nb", "aa", [3, 1], true, false),
                ("b\nb", "aa", [3, 1], true, true),
                ("c\nc", "aa", [3, 1], true, true),
            ] {
                for (id, value) in [(1, first_text), (middle, middle_text)] {
                    let units: Vec<_> = value.encode_utf16().collect();
                    let old = &engine
                        .planners
                        .get(&4)
                        .unwrap()
                        .paragraph(id)
                        .unwrap()
                        .state;
                    if old.text.committed().units == units && !(decorate && id == 1) {
                        continue;
                    }
                    let bytes = paragraph_text_mutation_bytes(&[(
                        id,
                        0,
                        u32::try_from(old.text.committed().units.len()).unwrap(),
                        units.as_slice(),
                    )]);
                    let mut styles = if decorate && id == 1 {
                        decorated_root_style_bytes_for_text(7, u32::try_from(units.len()).unwrap())
                    } else {
                        paragraph_root_style_bytes(&[(id, 0)])
                    };
                    write_u32(
                        &mut styles,
                        ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize
                            + abi::ENGINE_STYLE_MUTATION_TEXT_END,
                        u32::try_from(units.len()).unwrap(),
                    );
                    let mut edit = update(order_revision, order_revision, order_revision);
                    edit.limits = initial.limits;
                    edit.text_mutations =
                        parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
                    edit.style_mutations =
                        parse_style_mutations(&styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                            .unwrap();
                    // Positions in the read itself: this test inspects positioning at preparation.
                    edit.semantic_view_mask |= super::super::frame::SEMANTIC_VIEW_GLYPH_INFO;
                    let measured = engine
                        .measure_paragraph_with_shaper(&mut shaper, edit, id)
                        .unwrap();
                    engine.commit_measure(measured).unwrap();
                }
                let planner = engine.planners.get(&4).unwrap();
                assert_eq!(
                    [1, middle].map(|id| planner
                        .paragraph(id)
                        .unwrap()
                        .state
                        .positioned
                        .active()
                        .placement_segments()
                        .len()),
                    segment_counts,
                    "balanced segment changes preserve the total, not per-owner ranges",
                );
                let mut publication = update(order_revision, order_revision, order_revision);
                publication.limits = initial.limits;
                super::super::work_attribution::reset();
                let prepared = engine
                    .prepare_update_with_shaper(&mut shaper, publication, order_revision + 1)
                    .unwrap();
                engine.commit_update(prepared).unwrap();
                let work = super::super::work_attribution::snapshot();
                let owners = if sparse { 1 } else { paragraph_count as usize };
                assert_eq!(work.placement_key_owner_visits, owners);
                assert_eq!(work.placement_binding_owner_visits, owners);
                assert_gather_matches_full(&mut engine);
                for (id, value) in [(1, first_text), (middle, middle_text)] {
                    let styles = if decorate && id == 1 {
                        decorated_root_style_bytes_for_text(7, value.len() as u32)
                    } else {
                        root_style_bytes_for_text(7, value.len() as u32)
                    };
                    let (cold, _) = shaped_engine_with_font_styles_geometry_and_extents(
                        value,
                        FONT,
                        9_362,
                        &styles,
                        1,
                        Some((&template, 0)),
                        true,
                    );
                    let warm = &engine
                        .planners
                        .get(&4)
                        .unwrap()
                        .paragraph(id)
                        .unwrap()
                        .state;
                    let cold = cold
                        .planners
                        .get(&4)
                        .unwrap()
                        .first_paragraph_state()
                        .unwrap();
                    assert_visible_shape_equal(warm, cold, "balanced placement cold parity");
                }
                if decorate {
                    assert!(
                        engine
                            .planners
                            .get(&4)
                            .unwrap()
                            .gathered_source_count
                            .is_none()
                    );
                }
                order_revision += 1;
            }

            // Synchronous measurement can adopt an interior order change while the old
            // gathered workspace still exists. Bulk ranges must not borrow those endpoints.
            let lifecycle = paragraph_mutation_bytes(&[
                (PARAGRAPH_MUTATION_UPSERT, middle, middle),
                (PARAGRAPH_MUTATION_UPSERT, middle + 1, middle - 1),
            ]);
            let mut reordered = update(order_revision, order_revision, order_revision);
            reordered.limits = initial.limits;
            reordered.paragraph_mutations =
                parse_paragraph_mutations(&lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2)
                    .unwrap();
            let measured = engine
                .measure_paragraph_with_shaper(&mut shaper, reordered, 1)
                .unwrap();
            engine.commit_measure(measured).unwrap();
            assert!(
                engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .gathered_source_count
                    .is_none()
            );
            let mut publication = update(order_revision, order_revision, order_revision);
            publication.limits = initial.limits;
            let prepared = engine
                .prepare_update_with_shaper(&mut shaper, publication, order_revision + 1)
                .unwrap();
            assert_gather_matches_full(&mut engine);
            engine.commit_update(prepared).unwrap();
            assert_gather_matches_full(&mut engine);
            // A renderer that has not accepted the Rust-canonical revision requests a
            // checkpoint. Sparse occurrence metadata must not suppress full retransmission.
            let mut checkpoint = update(order_revision + 1, order_revision, order_revision);
            checkpoint.limits = initial.limits;
            super::super::work_attribution::reset();
            let prepared = engine
                .prepare_update_with_shaper(&mut shaper, checkpoint, order_revision + 2)
                .unwrap();
            assert!(prepared.checkpoint);
            let work = super::super::work_attribution::snapshot();
            assert_eq!(work.placement_key_owner_visits, paragraph_count as usize);
            assert_eq!(
                work.placement_binding_owner_visits,
                paragraph_count as usize
            );
            let plan = engine.prepared_plan(prepared).unwrap();
            assert!(!plan.session_buffers.is_empty());
            assert!(!plan.session_payload.is_empty());
            engine.commit_update(prepared).unwrap();
            assert!(engine.planners.get(&4).unwrap().placement_ranges_current);
            assert!(
                !engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .pending_placement_ranges_refresh
            );
            assert_gather_matches_full(&mut engine);
            let clean = engine
                .planners
                .get(&4)
                .unwrap()
                .paragraph(2)
                .unwrap()
                .state
                .positioned
                .committed();
            assert_eq!(clean.placement_handle(0), Some(clean_handle));
            assert_eq!(
                &engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .plan
                    .buffer_bytes(buffer_id)
                    .unwrap()[clean_offset..clean_offset + 8],
                clean_bytes
            );
        }
    }

    #[test]
    fn codec_run_accounting_respects_active_mask() {
        let codec = validated_codec(TechniqueId(1));
        let program = &codec.programs()[0];
        let field = [1.0_f32, 2.0, 3.0, 4.0, 5.0];
        let fields: [&[f32]; 1] = [&field];
        let input = super::super::plan_input::PlanInput {
            glyphs: &[],
            placement_slots: &[],
            semantic_change_masks: &[],
            f32_fields: &fields,
            u32_fields: &[],
            order_independent: false,
        };
        let starts = [0; super::super::plan_packing::MAX_PHYSICAL_BUFFERS];
        let mut payload = [0_u8; 20];
        super::super::work_attribution::reset();
        for active_buffers in [0, 1] {
            super::super::plan_packing::execute_run(
                &codec,
                CapabilitySetId(1),
                program,
                input,
                0,
                5,
                0,
                &mut payload,
                &starts,
                5,
                active_buffers,
            )
            .unwrap();
        }
        let work = super::super::work_attribution::snapshot();
        assert_eq!(work.codec_successful_runs, 2);
        assert_eq!(work.codec_run_count_bins[0].records, 5);
        assert_eq!(work.codec_run_count_bins[0].invocations, 2);
        assert_eq!(work.codec_simd_eligible_groups, 2);
        assert_eq!(work.codec_eligible_scalar_tails, 2);
        assert_eq!(work.codec_repeated_group_steps, 0);
        assert_eq!(work.codec_repeated_scalar_tail_steps, 0);
        assert_eq!(work.codec_active_f32_store_group_operations, 1);
    }

    fn assert_gather_matches_full(engine: &mut TextEngine) {
        let warm = engine.gather.view();
        let warm = warm.plan_input();
        let glyphs = warm.glyphs.to_vec();
        let placements = warm.placement_slots.to_vec();
        let f32_fields: Vec<_> = warm.f32_fields.iter().map(|field| field.to_vec()).collect();
        let u32_fields: Vec<_> = warm.u32_fields.iter().map(|field| field.to_vec()).collect();
        let mut full = CodecGatherWorkspace::default();
        let codec = engine.codecs.get(&9).unwrap();
        let planner = engine.planners.get_mut(&4).unwrap();
        if planner.placement_ranges_current
            && !planner.pending_placement_ranges_refresh
            && planner
                .plan
                .plan_view(9, CapabilitySetId(1), codec.fingerprint())
                .is_err()
        {
            for ordered in planner.active_order() {
                let paragraph = planner.paragraph(ordered.id).unwrap();
                let positioned = paragraph.state.positioned.active();
                assert_eq!(
                    paragraph.placement_range.end - paragraph.placement_range.start,
                    positioned.placement_segments().len()
                );
                for (relative, segment) in positioned.placement_segments().iter().enumerate() {
                    let run = match segment.layout_run_owner {
                        LayoutRunOwner::Paragraph => {
                            paragraph.state.clusters.active().layout_runs()
                        }
                        LayoutRunOwner::Replacement => positioned.replacement_runs(),
                    }[segment.layout_run_index as usize];
                    let key =
                        placement_logical_key(paragraph.incarnation, *segment, run.source_kind);
                    assert_eq!(
                        planner
                            .placement_slots
                            .committed_assignment(paragraph.placement_range.start + relative, key)
                            .unwrap(),
                        positioned.placement_handle(relative)
                    );
                }
            }
        }
        // After Rust adoption, verify actual session buffer bytes, not only handle metadata.
        // A prepared candidate is checked by the gather oracle below; its payload has not committed.
        if planner
            .plan
            .plan_view(9, CapabilitySetId(1), codec.fingerprint())
            .is_err()
        {
            for ordered in planner.active_order() {
                let positioned = planner
                    .paragraph(ordered.id)
                    .unwrap()
                    .state
                    .positioned
                    .active();
                for (relative, translation) in
                    positioned.placement_translations().iter().enumerate()
                {
                    let handle = positioned.placement_handle(relative).unwrap();
                    let bytes = planner
                        .plan
                        .buffer_bytes(super::super::render_plan::SESSION_PLACEMENT_BUFFER_ID)
                        .unwrap();
                    let offset = handle.slot().get() as usize * 8;
                    assert_eq!(
                        &bytes[offset..offset + 4],
                        &(translation.translation_inline as f32).to_le_bytes()
                    );
                    assert_eq!(
                        &bytes[offset + 4..offset + 8],
                        &(translation.translation_block as f32).to_le_bytes()
                    );
                }
            }
        }
        let count = planner
            .active_order()
            .iter()
            .map(|order| {
                planner
                    .paragraph(order.id)
                    .unwrap()
                    .state
                    .positioned
                    .active()
                    .outlined_count()
            })
            .sum();
        let ranges: Vec<_> = planner
            .paragraphs
            .iter()
            .map(|paragraph| paragraph.gather_range)
            .collect();
        full.begin(codec, count).unwrap();
        append_planner_gather(
            &mut full,
            planner,
            codec,
            CapabilitySetId(1),
            &engine.font_bindings,
            false,
            false,
            false,
        )
        .unwrap();
        for (paragraph, range) in planner.paragraphs.iter_mut().zip(ranges) {
            paragraph.gather_range = range;
        }
        let view = full.view();
        let input = view.plan_input();
        assert_eq!(input.glyphs.len(), glyphs.len());
        for (index, (actual, expected)) in input.glyphs.iter().zip(glyphs).enumerate() {
            assert_ne!(
                actual.content_revision, 0,
                "cold revision at record {index}"
            );
            assert_ne!(
                expected.content_revision, 0,
                "accepted revision at record {index}"
            );
            // This new workspace mints its own revisions from 1; only the accepted
            // root knows the publication history of retained records.
            let mut comparable = *actual;
            comparable.content_revision = expected.content_revision;
            assert_eq!(comparable, expected, "gather glyph at record {index}");
        }
        assert_eq!(input.placement_slots.len(), placements.len());
        for (index, (actual, expected)) in input.placement_slots.iter().zip(placements).enumerate()
        {
            assert_eq!(*actual, expected, "placement slot at record {index}");
        }
        assert_eq!(input.f32_fields.len(), f32_fields.len());
        assert_eq!(input.u32_fields.len(), u32_fields.len());
        for (field, expected) in input.f32_fields.iter().zip(f32_fields) {
            assert_eq!(*field, expected);
        }
        for (field, expected) in input.u32_fields.iter().zip(u32_fields) {
            assert_eq!(*field, expected);
        }
    }

    #[test]
    fn retained_first_line_consumes_drop_cap_across_exclusion_update() {
        const FONT: &[u8] = include_bytes!(
            "../../../../../../benches/fixtures/fonts/dot-gothic-16/DotGothic16-Regular.ttf"
        );
        let text = alloc::format!("Aabcdefghij\n{}", "klmnopqrst\n".repeat(12));
        let styles = decorated_root_style_bytes_for_text(
            7,
            u32::try_from(text.encode_utf16().count()).unwrap(),
        );
        let previous_geometry = drop_cap_exclusion_geometry_bytes(100.0, 1);
        let next_geometry = drop_cap_exclusion_geometry_bytes(140.0, 2);
        let (mut engine, mut shaper) = shaped_engine_with_font_styles_and_geometry(
            &text,
            FONT,
            9_362,
            &styles,
            1,
            Some((&previous_geometry, 1)),
        );
        let accepted = engine
            .planners
            .get(&4)
            .unwrap()
            .first_paragraph_state()
            .unwrap();
        let accepted_first_line = accepted.flow_layout.committed().lines[0];

        let mut moved = update(1, 1, 1);
        moved.limits.max_clusters = 256;
        moved.limits.max_lines = 256;
        moved.limits.max_slots_per_band = 4;
        moved.limits.max_output_bytes = 1 << 20;
        moved.geometry = parse_root_geometry_with_exclusions(&next_geometry, 1, moved.limits);
        crate::engine::retained_rope::reset_work_counters();
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, moved, 2)
            .unwrap();
        let pending = engine
            .planners
            .get(&4)
            .unwrap()
            .first_paragraph_state()
            .unwrap();
        let recomposed = pending
            .flow_layout
            .active()
            .recomposed_line_ranges()
            .expect("localized exclusion move must retain a prefix");
        assert!(recomposed[0].start > 0);
        assert_eq!(pending.flow_layout.active().lines[0], accepted_first_line);
        let retained_prefix = pending.positioned.active().occurrence_spans();
        assert!(
            retained_prefix.iter().any(|span| {
                matches!(span.line, super::super::positioning::SourceLine::Body(0))
            })
        );
        assert!(retained_prefix.iter().any(|span| {
            matches!(span.line, super::super::positioning::SourceLine::DropCap(0))
        }));
        assert!(!pending.positioned.active().decorations().is_empty());
        let _publication = engine.prepared_plan(prepared).unwrap();
        assert!(
            crate::engine::retained_rope::index_lookups() <= 16,
            "complete exclusion preparation must not index each retained line"
        );
        engine.commit_update(prepared).unwrap();

        let (cold_engine, _) = shaped_engine_with_font_styles_and_geometry(
            &text,
            FONT,
            9_362,
            &styles,
            1,
            Some((&next_geometry, 1)),
        );
        let warm = engine
            .planners
            .get(&4)
            .unwrap()
            .first_paragraph_state()
            .unwrap();
        let cold = cold_engine
            .planners
            .get(&4)
            .unwrap()
            .first_paragraph_state()
            .unwrap();
        assert_visible_shape_equal(warm, cold, "retained drop cap exclusion move");
        assert_eq!(projected_fields(warm), projected_fields(cold));
        let warm_placed = committed_placed_semantic_rows(warm);
        let cold_placed = committed_placed_semantic_rows(cold);
        assert_eq!(warm_placed.len(), cold_placed.len());
        for (mut warm_row, mut cold_row) in warm_placed.into_iter().zip(cold_placed) {
            warm_row.stable_id = 0;
            cold_row.stable_id = 0;
            assert_eq!(
                warm_row, cold_row,
                "retained drop cap placed semantic glyph"
            );
        }
        assert_eq!(
            warm.positioned.committed().decorations(),
            cold.positioned.committed().decorations()
        );
    }

    /// An edit that changes one line's cluster count rebuilds that line's clusters between the
    /// previous rows; the shadow checks in test builds hold every lane, the run-local geometry
    /// among them, to the full build, and the engine to its cold twin.
    #[test]
    fn a_topology_changing_edit_splices_its_source_run() {
        let line = "αβγ δεζ Typography is a moving system; office affine waffle. ";
        let lines: Vec<String> = (0..6).map(|index| line.repeat(3 + index)).collect();
        let text = lines.join("\n");
        let length = |text: &str| text.encode_utf16().count();
        // A typed letter, a deleted word and a pasted phrase, in the fourth line and the last.
        let middle = length(&lines[..3].join("\n")) + 1 + 40;
        let last = length(&text[..text.rfind("affine").unwrap()]) + 2;
        for (start, delete, insert) in [
            (middle, 0, "x"),
            (middle, 7, ""),
            (middle, 3, "fi ffl, "),
            (last, 0, "ffi"),
            (length(&lines[0]) + 1, 0, "λμ "),
            (length(&text), 0, "x"),
            (length(&lines[0]), 0, "y"),
            // At the first unit of a Latin run: the typed Greek letter joins the run before it.
            (
                length(&lines[0]) + 1 + length(&line[..line.find('T').unwrap()]),
                0,
                "λ",
            ),
        ] {
            let (mut engine, mut shaper) = shaped_inter_engine(&text);
            let replacement = utf16(insert);
            let bytes = text_mutation_bytes(&[(start as u32, delete as u32, &replacement)]);
            let mut request = update(1, 1, 1);
            request.limits.max_clusters = 1 << 14;
            request.limits.max_lines = 1 << 12;
            request.limits.max_output_bytes = 1 << 24;
            request.text_mutations =
                parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
            let styles =
                root_style_bytes_for_text(7, (length(&text) - delete + replacement.len()) as u32);
            request.style_mutations =
                parse_style_mutations(&styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
            super::super::work_attribution::reset();
            let measured = engine
                .measure_paragraph_with_shaper(&mut shaper, request, 1)
                .unwrap();
            let work = super::super::work_attribution::snapshot();
            assert_eq!(
                (work.cluster_source_run_splices, work.cluster_full_builds),
                (1, 0),
                "{start} -{delete} +{insert:?}"
            );
            engine.commit_measure(measured).unwrap();
            let mut edited: Vec<u16> = text.encode_utf16().collect();
            edited.splice(start..start + delete, replacement.iter().copied());
            let (cold_engine, _) = shaped_inter_engine(&String::from_utf16(&edited).unwrap());
            let warm = engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            let cold = cold_engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            assert_visible_shape_equal(warm, cold, "spliced source run");
        }
    }

    /// Edits in several lines of one request reshape each edited run alone and splice each
    /// run's clusters; the shadow checks and the cold twin hold the result.
    #[test]
    fn edits_in_several_runs_splice_each_run() {
        let line = "Typography is a moving system; office affine waffle. ";
        let lines: Vec<String> = (0..7).map(|index| line.repeat(2 + index)).collect();
        let text = lines.join("\n");
        let length = |text: &str| text.encode_utf16().count();
        let line_start = |index: usize| length(&lines[..index].join("\n")) + usize::from(index > 0);
        // (start in the text as edited so far, deleted units, inserted text), applied in order.
        let requests: [&[(usize, usize, &str)]; 3] = [
            &[
                (line_start(1) + 5, 0, "x"),
                (line_start(3) + 9, 0, "yz"),
                (line_start(5) + 12, 0, "w"),
            ],
            &[(line_start(2) + 4, 3, ""), (line_start(6) + 20, 1, "fi ")],
            &[(line_start(0) + 3, 0, "Wa"), (line_start(4) + 2, 2, "ffl")],
        ];
        for edits in requests {
            let (mut engine, mut shaper) = shaped_inter_engine(&text);
            let mut edited: Vec<u16> = text.encode_utf16().collect();
            let mut offset = 0_i64;
            let replacements: Vec<(u32, u32, Vec<u16>)> = edits
                .iter()
                .map(|(start, delete, insert)| {
                    let start = (*start as i64 + offset) as usize;
                    let units = utf16(insert);
                    edited.splice(start..start + delete, units.iter().copied());
                    offset += units.len() as i64 - *delete as i64;
                    (start as u32, *delete as u32, units)
                })
                .collect();
            let mutations: Vec<(u32, u32, &[u16])> = replacements
                .iter()
                .map(|(start, delete, units)| (*start, *delete, units.as_slice()))
                .collect();
            let bytes = text_mutation_bytes(&mutations);
            let mut request = update(1, 1, 1);
            request.limits.max_clusters = 1 << 14;
            request.limits.max_lines = 1 << 12;
            request.limits.max_output_bytes = 1 << 24;
            request.text_mutations = parse_text_mutations(
                &bytes,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                mutations.len() as u32,
            )
            .unwrap();
            let styles = root_style_bytes_for_text(7, edited.len() as u32);
            request.style_mutations =
                parse_style_mutations(&styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
            super::super::work_attribution::reset();
            let measured = engine
                .measure_paragraph_with_shaper(&mut shaper, request, 1)
                .unwrap();
            let work = super::super::work_attribution::snapshot();
            assert_eq!(
                (work.cluster_source_run_splices, work.cluster_full_builds),
                (1, 0),
                "{edits:?}"
            );
            engine.commit_measure(measured).unwrap();
            let (cold_engine, _) = shaped_inter_engine(&String::from_utf16(&edited).unwrap());
            let warm = engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            let cold = cold_engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            assert_visible_shape_equal(warm, cold, "edits in several runs");
        }
    }

    /// The same splice in right-to-left runs: the geometry of whole chunks after the edit,
    /// which a reversed run lays out first, is kept and moved.
    #[test]
    fn a_right_to_left_edit_splices_its_source_run() {
        let line = "abc defg hijkl mnopqr stu vwx yz ".repeat(6);
        let text = [line.as_str(); 5].join("\n");
        let length = |text: &str| text.encode_utf16().count();
        let middle = length(&line) * 2 + 2 + 30;
        let mut spliced = 0;
        for (start, delete, insert) in [(middle, 0, "q"), (middle, 4, ""), (middle, 1, "xyz")] {
            let (mut engine, mut shaper) = shaped_rtl_engine(&text);
            let replacement = utf16(insert);
            let bytes = text_mutation_bytes(&[(start as u32, delete as u32, &replacement)]);
            let mut request = update(1, 1, 1);
            request.limits.max_clusters = 1 << 14;
            request.limits.max_lines = 1 << 12;
            request.limits.max_output_bytes = 1 << 24;
            request.text_mutations =
                parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
            let new_length = (length(&text) - delete + replacement.len()) as u32;
            let styles = override_style_bytes_for_text(7, new_length, DIRECTION_RTL);
            request.style_mutations =
                parse_style_mutations(&styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
            super::super::work_attribution::reset();
            let measured = engine
                .measure_paragraph_with_shaper(&mut shaper, request, 1)
                .unwrap();
            let work = super::super::work_attribution::snapshot();
            spliced += work.cluster_source_run_splices;
            engine.commit_measure(measured).unwrap();
            let mut edited: Vec<u16> = text.encode_utf16().collect();
            edited.splice(start..start + delete, replacement.iter().copied());
            let (cold_engine, _) = shaped_rtl_engine(&String::from_utf16(&edited).unwrap());
            let warm = engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            let cold = cold_engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            assert_visible_shape_equal(warm, cold, "spliced right-to-left run");
        }
        assert!(spliced > 0, "no right-to-left edit spliced");
    }

    #[test]
    fn changed_resolved_dependencies_reject_copying_other_shaping_runs() {
        const FONT: &[u8] =
            include_bytes!("../../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
        fn dependency_style(
            text_end: u32,
            language: Option<&[u8]>,
            feature: Option<u32>,
        ) -> Vec<u8> {
            let mut bytes = root_style_bytes_for_text(7, text_end);
            let record = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
            let mut mask =
                crate::wire::read_u32(&bytes, record + abi::ENGINE_STYLE_MUTATION_FIELD_MASK)
                    .unwrap();
            if let Some(language) = language {
                mask |= crate::engine::frame::STYLE_FIELD_LANGUAGE;
                let offset = bytes.len();
                write_u32(
                    &mut bytes,
                    record + abi::ENGINE_STYLE_MUTATION_LANGUAGE_OFFSET,
                    offset as u32,
                );
                bytes[record + abi::ENGINE_STYLE_MUTATION_LANGUAGE_LENGTH
                    ..record + abi::ENGINE_STYLE_MUTATION_LANGUAGE_LENGTH + 2]
                    .copy_from_slice(&(language.len() as u16).to_le_bytes());
                bytes.extend_from_slice(language);
            }
            if let Some(value) = feature {
                mask |= crate::engine::frame::STYLE_FIELD_FEATURES;
                let offset = bytes.len();
                bytes.resize(offset + abi::FEATURE_RECORD_SIZE as usize, 0);
                bytes[record + abi::ENGINE_STYLE_MUTATION_FEATURE_COUNT
                    ..record + abi::ENGINE_STYLE_MUTATION_FEATURE_COUNT + 2]
                    .copy_from_slice(&1_u16.to_le_bytes());
                write_u32(
                    &mut bytes,
                    record + abi::ENGINE_STYLE_MUTATION_FEATURES_OFFSET,
                    offset as u32,
                );
                write_u32(
                    &mut bytes,
                    offset + abi::FEATURE_TAG,
                    u32::from_be_bytes(*b"kern"),
                );
                write_u32(&mut bytes, offset + abi::FEATURE_VALUE, value);
                write_u32(&mut bytes, offset + abi::FEATURE_START, 0);
                write_u32(&mut bytes, offset + abi::FEATURE_END, 1);
            }
            write_u32(
                &mut bytes,
                record + abi::ENGINE_STYLE_MUTATION_FIELD_MASK,
                mask,
            );
            bytes
        }

        let original = "alpha|bravo|charlie|delta|ΩΩΩΩ|echo";
        let edited = original.replacen("charlie", "charliX", 1);
        for (old_language, new_language, old_feature, new_feature) in [
            (Some(&b"en"[..]), Some(&b"tr"[..]), None, None),
            (None, None, Some(0), Some(1)),
        ] {
            let initial_style =
                dependency_style(utf16(original).len() as u32, old_language, old_feature);
            let (mut engine, mut shaper) =
                shaped_engine_with_font_and_styles(original, FONT, 2_937, &initial_style, 1);
            let old_runs = engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap()
                .shaping_runs
                .committed()
                .runs()
                .len();
            assert!(old_runs > 1, "the dependency must also affect a copied run");
            let units = utf16(&edited);
            let text = text_mutation_bytes(&[(0, utf16(original).len() as u32, &units)]);
            let next_style = dependency_style(units.len() as u32, new_language, new_feature);
            let mut request = update(1, 1, 1);
            request.limits.max_clusters = 256;
            request.limits.max_lines = 256;
            request.limits.max_output_bytes = 1 << 20;
            request.text_mutations =
                parse_text_mutations(&text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
            request.style_mutations =
                parse_style_mutations(&next_style, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
            let prepared = engine
                .prepare_update_with_shaper(&mut shaper, request, 2)
                .unwrap();
            assert!(
                engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .first_paragraph_state()
                    .unwrap()
                    .unicode_reused_for_text_edit,
                "the text edit must satisfy the Unicode reuse certificate"
            );
            assert!(
                engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .first_paragraph_state()
                    .unwrap()
                    .shaping_runs
                    .is_prepared(),
                "changed shaping feature or language must rebuild run metadata"
            );
            assert_eq!(
                engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .first_paragraph_state()
                    .unwrap()
                    .incremental_shape_source_run,
                None
            );
            engine.commit_update(prepared).unwrap();
            let (cold, _) =
                shaped_engine_with_font_and_styles(&edited, FONT, 2_937, &next_style, 1);
            assert_visible_shape_equal(
                engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .first_paragraph_state()
                    .unwrap(),
                cold.planners
                    .get(&4)
                    .unwrap()
                    .first_paragraph_state()
                    .unwrap(),
                "changed shaping dependency",
            );
        }
    }

    #[test]
    fn inter_assignment_labs_discriminator_matches_cold_preparation_and_gather() {
        // Independent local-column evidence, not a production invalidation policy. Snapshot
        // values, not reductions/hashes; canonical run tokens and cumulative numeric bases
        // are deliberately separate from local shaping/layout inputs. Full styles (including
        // paint) and temporary source/glyph ordinals make this conservative evidence only.
        let local_columns = |paragraph: &ParagraphState| {
            let clusters = paragraph.clusters.committed();
            let text = paragraph.text.committed();
            let styles = paragraph.styles.committed();
            let runs = paragraph.shaping_runs.committed().runs();
            let breaks = paragraph.unicode.committed().line_breaks();
            (0..clusters.starts.len())
                .map(|index| {
                    let start = clusters.starts[index] as usize;
                    let end = clusters.ends[index] as usize;
                    let glyph_start = clusters.glyph_starts[index] as usize;
                    let glyph_end = glyph_start + clusters.glyph_counts[index] as usize;
                    let style =
                        styles.resolved.segments()[clusters.style_indexes[index] as usize].style;
                    let direction = runs
                        .get(clusters.source_runs[index] as usize)
                        .map(|run| (run.direction, run.bidi_level, run.script));
                    let glyphs = (glyph_start..glyph_end)
                        .map(|glyph| {
                            (
                                clusters.glyph_ids[glyph],
                                clusters.glyph_clusters[glyph],
                                clusters.glyph_x_advances[glyph],
                                clusters.glyph_x_offsets[glyph],
                                clusters.glyph_y_offsets[glyph],
                                clusters.glyph_shape_flags[glyph],
                                clusters.glyph_stable_ids[glyph],
                            )
                        })
                        .collect::<Vec<_>>();
                    let break_start =
                        breaks.partition_point(|record| record.position <= start as u32);
                    let break_end = breaks.partition_point(|record| record.position <= end as u32);
                    (
                        (
                            clusters.starts[index],
                            clusters.ends[index],
                            clusters.stable_ids[index],
                            clusters.advances[index].to_bits(),
                            clusters.advance_units[index],
                            clusters.units_per_em[index].to_bits(),
                            clusters.flags[index],
                            clusters.binding_handles[index],
                            clusters.font_handles[index],
                            clusters.glyph_starts[index],
                            clusters.glyph_counts[index],
                        ),
                        (
                            clusters.shaped[index],
                            clusters.unsafe_before[index],
                            clusters.source_runs[index],
                            style,
                            styles.arena.resolved_language(style).map(<[u8]>::to_vec),
                            styles.arena.resolved_features(style).to_vec(),
                            direction,
                            text.units[start..end].to_vec(),
                            text.unit_ids[start..end].to_vec(),
                        ),
                        glyphs,
                        breaks[break_start..break_end]
                            .iter()
                            .map(|record| (record.position, record.required))
                            .collect::<Vec<_>>(),
                    )
                })
                .collect::<Vec<_>>()
        };
        const FONT: &[u8] =
            include_bytes!("../../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
        let original = "ab cd ef gh ij kl ".repeat(1_024);
        let original_units = utf16(&original);
        assert_eq!(original_units.len(), 18_432);
        let mut scattered = original_units.clone();
        for offset in (1..scattered.len()).step_by(1_021) {
            if scattered[offset] != 0x20 {
                scattered[offset] = 0x78;
            }
        }
        let broad = original_units
            .iter()
            .map(|unit| if *unit == 0x20 { 0x20 } else { 0x78 })
            .collect::<Vec<_>>();
        let mut styles = root_style_bytes_for_text(7, original_units.len() as u32);
        let header = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let stride = abi::ENGINE_STYLE_MUTATION_RECORD_SIZE as usize;
        write_f32(
            &mut styles,
            header + abi::ENGINE_STYLE_MUTATION_FONT_SIZE,
            24.0,
        );
        for index in 0..8_192 {
            let offset = styles.len();
            styles.resize(offset + stride, 0);
            let record = &mut styles[offset..];
            record[abi::ENGINE_STYLE_MUTATION_OPCODE] = STYLE_MUTATION_UPSERT;
            write_u32(record, abi::ENGINE_STYLE_MUTATION_STYLE_ID, index + 2);
            write_u32(record, abi::ENGINE_STYLE_MUTATION_PARAGRAPH_ID, 1);
            write_u32(record, abi::ENGINE_STYLE_MUTATION_CASCADE_ORDER, index + 1);
            write_u32(
                record,
                abi::ENGINE_STYLE_MUTATION_FIELD_MASK,
                STYLE_FIELD_FOREGROUND,
            );
            write_u32(
                record,
                abi::ENGINE_STYLE_MUTATION_TEXT_START,
                18_432 * index / 8_192,
            );
            write_u32(
                record,
                abi::ENGINE_STYLE_MUTATION_TEXT_END,
                18_432 * (index + 1) / 8_192,
            );
            write_u32(
                record,
                abi::ENGINE_STYLE_MUTATION_FOREGROUND_RGBA,
                if index % 2 == 0 {
                    0xff2f00ff
                } else {
                    0x2f7fffff
                },
            );
        }
        let mut geometry = multiline_root_geometry_bytes();
        let region = header + abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        write_f32(&mut geometry, header + abi::ENGINE_CONSTRAINT_WIDTH, 600.0);
        for field in [
            abi::ENGINE_REGION_INLINE_END,
            abi::ENGINE_REGION_CLIP_INLINE_END,
        ] {
            write_f32(&mut geometry, region + field, 600.0);
        }
        for (kind, alternate) in [
            ("unchanged", &original_units),
            ("scattered", &scattered),
            ("broad", &broad),
        ] {
            let (mut warm_engine, mut warm_shaper) =
                shaped_engine_with_font_styles_geometry_and_extents(
                    &original,
                    FONT,
                    2_937,
                    &styles,
                    8_193,
                    Some((&geometry, 0)),
                    true,
                );
            let initial = warm_engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            assert!(initial.flow_layout.committed().lines.len() > 100);
            assert!(initial.positioned.committed().outlined_count() > original_units.len() / 2);
            for (step, desired) in [alternate, &original_units].into_iter().enumerate() {
                let before_run_revisions = warm_engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .first_paragraph_state()
                    .unwrap()
                    .clusters
                    .committed()
                    .layout_runs()
                    .iter()
                    .map(|run| run.canonical_revision)
                    .collect::<Vec<_>>();
                let before_columns = local_columns(
                    warm_engine
                        .planners
                        .get(&4)
                        .unwrap()
                        .first_paragraph_state()
                        .unwrap(),
                );
                let mutation = text_mutation_bytes(&[(0, original_units.len() as u32, desired)]);
                let revision = step as u32 + 1;
                let mut request = update(revision, revision, revision);
                request.limits.max_clusters = original_units.len() as u32;
                request.limits.max_lines = original_units.len() as u32;
                request.limits.max_output_bytes = 1 << 20;
                request.text_mutations =
                    parse_text_mutations(&mutation, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
                request.style_mutations =
                    parse_style_mutations(&styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 8_193)
                        .unwrap();
                super::super::work_attribution::reset();
                // Positions in the read itself: this test inspects positioning at preparation.
                request.semantic_view_mask |= super::super::frame::SEMANTIC_VIEW_GLYPH_INFO;
                let measured = warm_engine
                    .measure_paragraph_with_shaper(&mut warm_shaper, request, 1)
                    .unwrap();
                if kind == "scattered" {
                    let candidate = warm_engine
                        .planners
                        .get(&4)
                        .unwrap()
                        .first_paragraph_state()
                        .unwrap();
                    assert!(candidate.layout_dirty.valid);
                    assert!(candidate.layout_dirty.ranges.len() > 1);
                    assert!(
                        candidate
                            .layout_dirty
                            .ranges
                            .iter()
                            .map(|range| range.len())
                            .sum::<usize>()
                            < desired.len() / 2
                    );
                }
                warm_engine.commit_measure(measured).unwrap();
                let preparation = super::super::work_attribution::snapshot();
                let warm = warm_engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .first_paragraph_state()
                    .unwrap();

                let after_columns = local_columns(warm);
                assert_eq!(before_columns.len(), after_columns.len());
                let retained_cluster_ids = before_columns
                    .iter()
                    .zip(&after_columns)
                    .filter(|(old, next)| old.0.2 == next.0.2)
                    .count();
                let retained_glyph_ids = before_columns
                    .iter()
                    .zip(&after_columns)
                    .filter(|(old, next)| {
                        old.2.len() == next.2.len()
                            && old.2.iter().zip(&next.2).all(|(a, b)| a.6 == b.6)
                    })
                    .count();
                let mut equal_clusters = 0;
                let mut unequal_intervals: Vec<core::ops::Range<u32>> = Vec::new();
                for (old, next) in before_columns.iter().zip(&after_columns) {
                    if old == next {
                        equal_clusters += 1;
                    } else if let Some(last) = unequal_intervals.last_mut()
                        && last.end == next.0.0
                    {
                        last.end = next.0.1;
                    } else {
                        unequal_intervals.push(next.0.0..next.0.1);
                    }
                }
                let unequal_units = unequal_intervals
                    .iter()
                    .map(|range| range.len())
                    .sum::<usize>();
                if kind == "unchanged" {
                    assert_eq!(equal_clusters, after_columns.len());
                    assert_eq!(retained_cluster_ids, after_columns.len());
                    assert_eq!(retained_glyph_ids, after_columns.len());
                    assert!(unequal_intervals.is_empty());
                } else if kind == "scattered" {
                    assert!(equal_clusters > after_columns.len() / 2);
                    assert!(retained_cluster_ids > after_columns.len() / 2);
                    assert!(retained_glyph_ids > after_columns.len() / 2);
                    assert!(unequal_units < desired.len() / 2);
                    assert!(unequal_intervals.len() > 1);
                }
                eprintln!(
                    "Inter {kind} step{step}: clusters={}, retained_cluster_ids={retained_cluster_ids}, retained_glyph_ids={retained_glyph_ids}, local_equal_clusters={equal_clusters}, local_unequal_intervals={}, local_unequal_units={unequal_units}",
                    after_columns.len(),
                    unequal_intervals.len(),
                );
                // This fixture has one LTR run, so source cluster ordinals directly index
                // the existing run-local block column. Distinct blocks are not segments.
                let mut dirty_blocks = before_columns
                    .iter()
                    .zip(&after_columns)
                    .enumerate()
                    .filter(|(_, (old, next))| old != next)
                    .filter_map(|(index, _)| {
                        warm.clusters
                            .committed()
                            .run_local()
                            .cluster_blocks()
                            .get(index)
                            .copied()
                    })
                    .filter(|&block| block != u32::MAX)
                    .collect::<Vec<_>>();
                dirty_blocks.sort_unstable();
                dirty_blocks.dedup();
                eprintln!(
                    "Inter {kind} step{step}: numeric_blocks={}, unique_dirty_blocks={}, placement_segments={}",
                    warm.clusters.committed().run_local().blocks().len(),
                    dirty_blocks.len(),
                    warm.positioned.committed().placement_segments().len()
                );
                assert_eq!(
                    preparation.placement_remap_numeric_rejections,
                    preparation.placement_remap_numeric_prefix_only
                        + preparation.placement_remap_numeric_anchor_only
                        + preparation.placement_remap_numeric_prefix_and_anchor
                        + preparation.placement_remap_numeric_partition
                        + preparation.placement_remap_numeric_identity
                        + preparation.placement_remap_numeric_other
                );
                assert_eq!(preparation.canonical_style_resolutions, 0);
                if kind == "scattered" {
                    assert_eq!(preparation.canonical_text_validations, 1);
                    // Only the 64-cluster chunks an edit lands in are walked cluster by
                    // cluster; the rest of the run is compared lane against lane.
                    assert!(preparation.canonical_cluster_comparisons > 0);
                    assert!(preparation.canonical_cluster_comparisons < original_units.len());
                } else if kind == "unchanged" {
                    assert_eq!(preparation.canonical_text_validations, 0);
                    assert_eq!(preparation.canonical_cluster_comparisons, 0);
                }
                let flow = warm.flow_layout.committed();
                let composed = flow
                    .recomposed_line_ranges()
                    .map(|ranges| ranges.iter().map(|range| range.len()).sum::<usize>());
                if kind == "scattered" {
                    // The edited run changes as a whole, but clean lines within it are
                    // retained through numeric correspondence and still expand exactly.
                    assert_ne!(
                        before_run_revisions,
                        warm.clusters
                            .committed()
                            .layout_runs()
                            .iter()
                            .map(|run| run.canonical_revision)
                            .collect::<Vec<_>>()
                    );
                    assert!(preparation.placement_remap_successes > 0);
                    assert!(composed.is_some_and(|count| count < flow.lines.len()));
                    assert!(preparation.flow_dirty_end_blocks < flow.lines.len() / 2);
                    let source_intervals = warm
                        .positioned
                        .committed()
                        .unpublished_source_intervals(false)
                        .expect("actual retained lines preserve source scope");
                    let source_count = source_intervals
                        .iter()
                        .map(|range| range.len())
                        .sum::<usize>();
                    assert!(
                        source_count > 0
                            && source_count < warm.positioned.committed().outlined_count()
                    );
                }
                eprintln!(
                    "Inter {kind} step{step}: shaped_runs={}, layout_runs={}, lines={}, recomposed={composed:?}, preparation={preparation:?}",
                    warm.shape.committed().runs.len(),
                    warm.clusters.committed().layout_runs().len(),
                    flow.lines.len()
                );
                let text = alloc::string::String::from_utf16(desired).unwrap();
                let (cold, _) = shaped_engine_with_font_styles_geometry_and_extents(
                    &text,
                    FONT,
                    2_937,
                    &styles,
                    8_193,
                    Some((&geometry, 0)),
                    true,
                );
                assert_visible_shape_equal(
                    warm,
                    cold.planners
                        .get(&4)
                        .unwrap()
                        .first_paragraph_state()
                        .unwrap(),
                    kind,
                );
                assert_eq!(
                    projected_fields(warm).0,
                    projected_fields(
                        cold.planners
                            .get(&4)
                            .unwrap()
                            .first_paragraph_state()
                            .unwrap()
                    )
                    .0
                );
                assert_eq!(
                    projected_fields(warm).1
                        [super::super::frame::SEMANTIC_U32_FOREGROUND_RGBA as usize],
                    projected_fields(
                        cold.planners
                            .get(&4)
                            .unwrap()
                            .first_paragraph_state()
                            .unwrap()
                    )
                    .1[super::super::frame::SEMANTIC_U32_FOREGROUND_RGBA as usize],
                );
                if kind == "scattered" {
                    // Multiple synchronous reads must preserve the accumulated source scope.
                    let first_scope = warm
                        .positioned
                        .committed()
                        .unpublished_source_intervals(false)
                        .unwrap()
                        .to_vec();
                    let mut intermediate = desired.clone();
                    intermediate[original_units.len() - 4] = 0x79;
                    for units in [&intermediate, desired] {
                        let mutations =
                            text_mutation_bytes(&[(0, original_units.len() as u32, units)]);
                        let mut measured_request = request;
                        measured_request.text_mutations =
                            parse_text_mutations(&mutations, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                                .unwrap();
                        // Positions in the read itself: this test inspects positioning at preparation.
                        measured_request.semantic_view_mask |=
                            super::super::frame::SEMANTIC_VIEW_GLYPH_INFO;
                        let measured = warm_engine
                            .measure_paragraph_with_shaper(&mut warm_shaper, measured_request, 1)
                            .unwrap();
                        warm_engine.commit_measure(measured).unwrap();
                    }
                    let final_paragraph = warm_engine
                        .planners
                        .get(&4)
                        .unwrap()
                        .first_paragraph_state()
                        .unwrap();
                    let final_scope = final_paragraph
                        .positioned
                        .committed()
                        .unpublished_source_intervals(false)
                        .expect("measured edits retain source scope");
                    assert!(first_scope.iter().all(|old| {
                        final_scope
                            .iter()
                            .any(|next| next.start <= old.start && next.end >= old.end)
                    }));
                    assert_eq!(
                        projected_fields(final_paragraph).0,
                        projected_fields(
                            cold.planners
                                .get(&4)
                                .unwrap()
                                .first_paragraph_state()
                                .unwrap()
                        )
                        .0
                    );
                }
                request.text_mutations = parse_text_mutations(&[], 0, 0).unwrap();
                request.style_mutations = parse_style_mutations(&[], 0, 0).unwrap();
                super::super::work_attribution::reset();
                super::super::retained_rope::reset_work_counters();
                let candidate = warm_engine
                    .prepare_update_with_shaper(&mut warm_shaper, request, revision + 1)
                    .unwrap();
                let publication = super::super::work_attribution::snapshot();
                let rope_work = super::super::retained_rope::work_counters();
                let rope_ordered = super::super::retained_rope::ordered_work_counters();
                eprintln!(
                    "Inter {kind} step{step}: publication={publication:?}, rope_copied_records={}, rope_source_visits={}, rope_ordered_traversals={}, rope_ordered_leaves={}, rope_ordered_records={}",
                    rope_work.0, rope_work.1, rope_ordered.0, rope_ordered.1, rope_ordered.2
                );
                if kind == "scattered" {
                    assert!(publication.gather_glyph_visits > 0);
                    assert!(publication.gather_glyph_visits < original_units.len());
                }
                assert_gather_matches_full(&mut warm_engine);
                warm_engine.commit_update(candidate).unwrap();
                assert_gather_matches_full(&mut warm_engine);
            }
        }
    }

    #[test]
    fn scattered_line_islands_match_cold_after_wrap_and_numeric_basis_changes() {
        let original = "ab cd ef gh ij kl ".repeat(128);
        let mut geometry = multiline_root_geometry_bytes();
        let constraint = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let region = constraint + abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        write_f32(
            &mut geometry,
            constraint + abi::ENGINE_CONSTRAINT_WIDTH,
            1010.0,
        );
        write_f32(
            &mut geometry,
            region + abi::ENGINE_REGION_INLINE_END,
            1010.0,
        );
        write_f32(
            &mut geometry,
            region + abi::ENGINE_REGION_CLIP_INLINE_END,
            1010.0,
        );
        let styles = root_style_bytes_for_text(7, original.len() as u32);
        // Joining two words can reconverge. An interior full-width Latin glyph
        // preserves a clean layout suffix but changes numeric prefixes/block boundaries.
        for (offset, replacement) in [(1_100, 0x78), (4, 0xff21)] {
            let (mut engine, mut shaper) =
                shaped_outlined_engine_with_styles_geometry(&original, &styles, &geometry);
            let initial = engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            let old_ink = committed_placed_semantic_rows(initial)
                .iter()
                .map(|glyph| glyph.ink_inline_start)
                .collect::<Vec<_>>();
            let old_blocks = initial.clusters.committed().run_local().blocks().to_vec();
            let mut desired = utf16(&original);
            desired[offset] = replacement;
            let bytes = text_mutation_bytes(&[(0, desired.len() as u32, &desired)]);
            let mut request = update(1, 1, 1);
            request.limits.max_clusters = desired.len() as u32;
            request.limits.max_lines = desired.len() as u32;
            request.limits.max_output_bytes = 1 << 20;
            request.text_mutations =
                parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
            super::super::work_attribution::reset();
            let measured = engine
                .measure_paragraph_with_shaper(&mut shaper, request, 1)
                .unwrap();
            engine.commit_measure(measured).unwrap();
            let warm = engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            let desired = alloc::string::String::from_utf16(&desired).unwrap();
            let (cold, _) =
                shaped_outlined_engine_with_styles_geometry(&desired, &styles, &geometry);
            let cold = cold
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            assert_visible_shape_equal(
                warm,
                cold,
                "wrap reconvergence and numeric basis cold equivalence",
            );
            if offset == 4 {
                let ranges = warm
                    .flow_layout
                    .committed()
                    .recomposed_line_ranges()
                    .unwrap();
                assert_eq!(ranges.len(), 1);
                assert!(ranges[0].end < warm.flow_layout.committed().lines.len());
                assert_ne!(warm.clusters.committed().run_local().blocks(), old_blocks);
                let mut moved = 0;
                let placed = committed_placed_semantic_rows(warm);
                for (index, old) in old_ink.iter().enumerate() {
                    if placed[index].ink_inline_start.to_bits() != old.to_bits() {
                        moved += 1;
                    }
                }
                assert!(moved > 0);
                assert_eq!(projected_fields(warm).0, projected_fields(cold).0);
                assert!(
                    warm.positioned
                        .committed()
                        .retains_recomposed_glyph_ranges()
                );
            }
            let mut publication = update(1, 1, 1);
            publication.limits = request.limits;
            let candidate = engine
                .prepare_update_with_shaper(&mut shaper, publication, 2)
                .unwrap();
            if offset == 4 {
                let plan = engine.prepared_plan(candidate).unwrap();
                assert!(
                    !plan.primitives.is_empty(),
                    "changed placed bounds require fresh primitive metadata"
                );
                assert!(!plan.draws.is_empty());
            }
            assert_gather_matches_full(&mut engine);
            engine.commit_update(candidate).unwrap();
            assert_gather_matches_full(&mut engine);
        }
    }

    #[test]
    fn retained_styles_text_only_measurement_preserves_nesting_and_rejects_invalid_endpoints() {
        const FONT: &[u8] = include_bytes!(
            "../../../../../../benches/fixtures/fonts/dot-gothic-16/DotGothic16-Regular.ttf"
        );
        let mut styles = override_style_bytes_for_text(7, 4, DIRECTION_RTL);
        let child = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize
            + abi::ENGINE_STYLE_MUTATION_RECORD_SIZE as usize;
        write_u32(
            &mut styles,
            child + abi::ENGINE_STYLE_MUTATION_TEXT_START,
            1,
        );
        write_u32(&mut styles, child + abi::ENGINE_STYLE_MUTATION_TEXT_END, 3);
        let feature_offset = styles.len();
        let feature_offset_u32 = u32::try_from(feature_offset).unwrap();
        styles.resize(feature_offset + abi::FEATURE_RECORD_SIZE as usize, 0);
        let field_mask =
            crate::wire::read_u32(&styles, child + abi::ENGINE_STYLE_MUTATION_FIELD_MASK).unwrap();
        write_u32(
            &mut styles,
            child + abi::ENGINE_STYLE_MUTATION_FIELD_MASK,
            field_mask | crate::engine::frame::STYLE_FIELD_FEATURES,
        );
        styles[child + abi::ENGINE_STYLE_MUTATION_FEATURE_COUNT
            ..child + abi::ENGINE_STYLE_MUTATION_FEATURE_COUNT + 2]
            .copy_from_slice(&1_u16.to_le_bytes());
        write_u32(
            &mut styles,
            child + abi::ENGINE_STYLE_MUTATION_FEATURES_OFFSET,
            feature_offset_u32,
        );
        write_u32(
            &mut styles,
            feature_offset + abi::FEATURE_TAG,
            u32::from_be_bytes(*b"kern"),
        );
        write_u32(&mut styles, feature_offset + abi::FEATURE_VALUE, 1);
        write_u32(&mut styles, feature_offset + abi::FEATURE_START, 1);
        write_u32(&mut styles, feature_offset + abi::FEATURE_END, 2);
        let geometry = root_geometry_bytes();
        let (mut engine, mut shaper) = shaped_engine_with_font_styles_and_geometry(
            "abcd",
            FONT,
            9_362,
            &styles,
            2,
            Some((&geometry, 0)),
        );
        let span_error = EngineError::StyleRangeInvalid(FrameFault {
            paragraph_id: 1,
            style_id: 2,
        });
        let root_error = EngineError::StyleRootInvalid(FrameFault {
            paragraph_id: 1,
            style_id: 1,
        });
        for (text, expected_error) in [
            ("wxyz", None),
            ("😀ab", Some(span_error)),
            ("abcde", Some(root_error)),
            ("a😀d", Some(span_error)),
            ("abcd", None),
        ] {
            let units = utf16(text);
            let bytes = text_mutation_bytes(&[(0, 4, &units)]);
            let mut request = update(1, 1, 1);
            request.limits.max_clusters = 256;
            request.limits.max_lines = 256;
            request.limits.max_output_bytes = 1 << 20;
            request.semantic_view_mask = super::super::frame::SEMANTIC_VIEW_MEASUREMENT;
            request.text_mutations =
                parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
            let preparation_count = engine.planner_paragraph_preparation_count(4, 1).unwrap();
            let result = engine.measure_paragraph_with_shaper(&mut shaper, request, 1);
            if let Some(expected_error) = expected_error {
                assert_eq!(result.as_ref().err().copied(), Some(expected_error));
                assert_eq!(
                    engine.planner_paragraph_preparation_count(4, 1),
                    Ok(preparation_count)
                );
            } else {
                let measured = result.unwrap();
                let state = engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .first_paragraph_state()
                    .unwrap();
                assert!(!state.styles.is_prepared());
                assert!(state.style_order_scratch.is_empty());
                assert!(state.style_nesting_scratch.is_empty());
                engine.commit_measure(measured).unwrap();
            }
            let state = engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            assert_eq!(
                state.text.committed().units,
                utf16(if expected_error.is_none() {
                    text
                } else {
                    "wxyz"
                })
            );
            assert_eq!(state.styles.committed().arena.len(), 2);
            assert!(!state.styles.is_prepared());
        }
    }

    fn topology_style_upsert_bytes(text_start: u32, text_end: u32) -> Vec<u8> {
        let header = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let record = header;
        let mut bytes = vec![0; header + abi::ENGINE_STYLE_MUTATION_RECORD_SIZE as usize];
        bytes[record + abi::ENGINE_STYLE_MUTATION_OPCODE] = STYLE_MUTATION_UPSERT;
        write_u32(&mut bytes, record + abi::ENGINE_STYLE_MUTATION_STYLE_ID, 3);
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_CASCADE_ORDER,
            2,
        );
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_PARAGRAPH_ID,
            1,
        );
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_FIELD_MASK,
            STYLE_FIELD_DIRECTION,
        );
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_TEXT_START,
            text_start,
        );
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_TEXT_END,
            text_end,
        );
        bytes[record + abi::ENGINE_STYLE_MUTATION_DIRECTION] = DIRECTION_RTL;
        bytes
    }

    #[test]
    fn crossing_style_update_is_rejected_before_publication_preparation() {
        const FONT: &[u8] = include_bytes!(
            "../../../../../../benches/fixtures/fonts/dot-gothic-16/DotGothic16-Regular.ttf"
        );
        let mut initial_styles = override_style_bytes_for_text(7, 4, DIRECTION_RTL);
        let child = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize
            + abi::ENGINE_STYLE_MUTATION_RECORD_SIZE as usize;
        write_u32(
            &mut initial_styles,
            child + abi::ENGINE_STYLE_MUTATION_TEXT_START,
            0,
        );
        write_u32(
            &mut initial_styles,
            child + abi::ENGINE_STYLE_MUTATION_TEXT_END,
            2,
        );
        let (mut engine, mut shaper) =
            shaped_engine_with_font_and_styles("abcd", FONT, 9_362, &initial_styles, 2);
        let revision = engine.root_revision(4).unwrap();
        let preparation_count = engine.planner_paragraph_preparation_count(4, 1).unwrap();
        let text = utf16("wxyz");
        let text_bytes = text_mutation_bytes(&[(0, 4, &text)]);
        let crossing_bytes = topology_style_upsert_bytes(1, 3);
        let mut crossing = update(revision.engine, revision.root, 1);
        crossing.limits.max_clusters = 256;
        crossing.limits.max_lines = 256;
        crossing.limits.max_output_bytes = 1 << 20;
        crossing.text_mutations =
            parse_text_mutations(&text_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        crossing.style_mutations =
            parse_style_mutations(&crossing_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();

        assert!(matches!(
            engine.prepare_update_with_shaper(&mut shaper, crossing, 2),
            Err(EngineError::StyleNestingInvalid(FrameFault {
                paragraph_id: 1,
                style_id: 3,
            }))
        ));
        assert_eq!(engine.root_revision(4), Ok(revision));
        assert_eq!(engine.root_text(4).unwrap(), utf16("abcd"));
        assert_eq!(
            engine.planner_paragraph_preparation_count(4, 1),
            Ok(preparation_count)
        );
        assert!(engine.planners.contains_key(&4));

        let valid_bytes = topology_style_upsert_bytes(1, 2);
        crossing.style_mutations =
            parse_style_mutations(&valid_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, crossing, 2)
            .unwrap();
        engine.commit_update(prepared).unwrap();
        assert_eq!(engine.root_text(4).unwrap(), utf16("wxyz"));
    }

    #[test]
    fn text_preflight_validates_the_resulting_style_set_before_applying_edits() {
        const FONT: &[u8] = include_bytes!(
            "../../../../../../benches/fixtures/fonts/dot-gothic-16/DotGothic16-Regular.ttf"
        );
        let mut initial_styles = override_style_bytes_for_text(7, 4, DIRECTION_RTL);
        let header = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let stride = abi::ENGINE_STYLE_MUTATION_RECORD_SIZE as usize;
        let child = header + stride;
        write_u32(
            &mut initial_styles,
            child + abi::ENGINE_STYLE_MUTATION_TEXT_START,
            1,
        );
        write_u32(
            &mut initial_styles,
            child + abi::ENGINE_STYLE_MUTATION_TEXT_END,
            4,
        );
        let third = initial_styles.len();
        initial_styles.extend_from_within(child..child + stride);
        write_u32(
            &mut initial_styles,
            third + abi::ENGINE_STYLE_MUTATION_STYLE_ID,
            3,
        );
        write_u32(
            &mut initial_styles,
            third + abi::ENGINE_STYLE_MUTATION_CASCADE_ORDER,
            2,
        );
        write_u32(
            &mut initial_styles,
            third + abi::ENGINE_STYLE_MUTATION_TEXT_START,
            2,
        );
        write_u32(
            &mut initial_styles,
            third + abi::ENGINE_STYLE_MUTATION_TEXT_END,
            3,
        );
        let (mut engine, _) =
            shaped_engine_with_font_and_styles("abcd", FONT, 9_362, &initial_styles, 3);

        // An unrelated incoming upsert cannot hide two retained ranges invalidated by the edit.
        let text = text_mutation_bytes(&[(2, 2, &[])]);
        let mut unrelated_style = override_style_bytes_for_text(7, 2, DIRECTION_RTL);
        let unrelated = header + stride;
        write_u32(
            &mut unrelated_style,
            unrelated + abi::ENGINE_STYLE_MUTATION_STYLE_ID,
            4,
        );
        write_u32(
            &mut unrelated_style,
            unrelated + abi::ENGINE_STYLE_MUTATION_TEXT_END,
            1,
        );
        let text_batch = parse_text_mutations(&text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let style_batch =
            parse_style_mutations(&unrelated_style, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        let apply_count = engine
            .planners
            .get(&4)
            .unwrap()
            .first_paragraph_state()
            .unwrap()
            .text_mutation_apply_count;
        let revision = engine.root_revision(4).unwrap();
        let mut invalid = update(revision.engine, revision.root, 1);
        invalid.text_mutations = text_batch;
        invalid.style_mutations = style_batch;
        assert_eq!(
            engine.prepare_update(invalid, 2),
            Err(EngineError::StyleRangeInvalid(FrameFault {
                paragraph_id: 1,
                style_id: 2,
            }))
        );
        assert_eq!(engine.root_text(4).unwrap(), &[0x61, 0x62, 0x63, 0x64]);
        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap()
                .text_mutation_apply_count,
            apply_count
        );

        // Replacing style 2 and removing style 3 makes the same text edit valid. The preflight
        // must validate the resulting set, not reject stale committed ranges being retired.
        let mut replacement_and_removal = override_style_bytes_for_text(7, 2, DIRECTION_RTL);
        write_u32(
            &mut replacement_and_removal,
            child + abi::ENGINE_STYLE_MUTATION_TEXT_END,
            1,
        );
        let remove = remove_style_bytes(3);
        replacement_and_removal.extend_from_slice(&remove[header..]);
        let mut valid = update(1, 1, 1);
        valid.text_mutations =
            parse_text_mutations(&text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        valid.style_mutations = parse_style_mutations(
            &replacement_and_removal,
            ENGINE_UPDATE_REQUEST_HEADER_SIZE,
            3,
        )
        .unwrap();
        let prepared = engine.prepare_update(valid, 2).unwrap();
        engine.commit_update(prepared).unwrap();
        assert_eq!(engine.root_text(4).unwrap(), &[0x61, 0x62]);
        assert_eq!(engine.planner_style_count(4), Ok(2));
    }

    #[test]
    fn text_only_edit_rejects_retained_ranges_that_collapse_after_grapheme_normalization() {
        const FONT: &[u8] = include_bytes!(
            "../../../../../../benches/fixtures/fonts/dot-gothic-16/DotGothic16-Regular.ttf"
        );
        let header = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let stride = abi::ENGINE_STYLE_MUTATION_RECORD_SIZE as usize;
        let mut styles = override_style_bytes_for_text(7, 4, DIRECTION_RTL);
        let first = header + stride;
        write_u32(
            &mut styles,
            first + abi::ENGINE_STYLE_MUTATION_TEXT_START,
            1,
        );
        write_u32(&mut styles, first + abi::ENGINE_STYLE_MUTATION_TEXT_END, 4);
        let second = styles.len();
        styles.extend_from_within(first..first + stride);
        write_u32(&mut styles, second + abi::ENGINE_STYLE_MUTATION_STYLE_ID, 3);
        write_u32(
            &mut styles,
            second + abi::ENGINE_STYLE_MUTATION_TEXT_START,
            2,
        );
        write_u32(&mut styles, second + abi::ENGINE_STYLE_MUTATION_TEXT_END, 4);
        let (mut engine, _) = shaped_engine_with_font_and_styles("abcd", FONT, 9_362, &styles, 3);
        let revision = engine.root_revision(4).unwrap();
        let preparation_count = engine.planner_paragraph_preparation_count(4, 1).unwrap();

        // Both accepted style ranges are nested and valid for ASCII. Adding two combining
        // marks makes their grapheme-normalized ranges identical, which shares one cascade
        // order and therefore cannot produce a deterministic style topology.
        let combining_text = utf16("a\u{301}\u{302}d");
        let bytes = text_mutation_bytes(&[(0, 3, &combining_text[..3])]);
        let mut invalid = update(revision.engine, revision.root, 1);
        invalid.text_mutations =
            parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        assert!(matches!(
            engine.prepare_update(invalid, 2),
            Err(EngineError::StyleNestingInvalid(_))
        ));
        assert_eq!(engine.root_revision(4), Ok(revision));
        assert_eq!(engine.root_text(4).unwrap(), utf16("abcd"));
        assert_eq!(
            engine.planner_paragraph_preparation_count(4, 1),
            Ok(preparation_count)
        );

        let replacement = utf16("xyz");
        let bytes = text_mutation_bytes(&[(0, 3, &replacement)]);
        let mut valid = update(revision.engine, revision.root, 1);
        valid.text_mutations =
            parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine.prepare_update(valid, 2).unwrap();
        engine.commit_update(prepared).unwrap();
        assert_eq!(engine.root_text(4).unwrap(), utf16("xyzd"));
    }

    #[test]
    fn sparse_edit_fuzz_matches_cold_real_font_recomputation() {
        let original = "alpha bravo charlie delta echo foxtrot golf hotel india juliet ".repeat(32);
        let mut text = utf16(&original);
        let styles = root_style_bytes_for_text(7, text.len() as u32);
        let geometry = multiline_root_geometry_bytes();
        let (mut warm_engine, mut warm_shaper) =
            shaped_outlined_engine_with_styles_geometry(&original, &styles, &geometry);
        assert!(
            warm_engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap()
                .flow_layout
                .committed()
                .lines
                .len()
                > 100
        );
        let mut retained_steps = 0;
        let eligible = text
            .iter()
            .enumerate()
            .filter_map(|(index, unit)| {
                ((b'a' as u16..=b'z' as u16).contains(unit)
                    || (b'A' as u16..=b'Z' as u16).contains(unit))
                .then_some(index)
            })
            .collect::<Vec<_>>();
        let mut random = 0x2475_1a9b_u32;
        for step in 0..32_u32 {
            let mut positions = Vec::new();
            for _ in 0..3 {
                random = random.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                positions.push(eligible[random as usize % eligible.len()]);
            }
            positions.sort_unstable();
            positions.dedup();
            let payloads = positions
                .iter()
                .map(|position| {
                    [if (b'a' as u16..=b'z' as u16).contains(&text[*position]) {
                        text[*position] - 32
                    } else {
                        text[*position] + 32
                    }]
                })
                .collect::<Vec<_>>();
            for (position, payload) in positions.iter().zip(&payloads) {
                text[*position] = payload[0];
            }
            let records = [(0, text.len() as u32, text.as_slice())];
            let bytes = text_mutation_bytes(&records);
            let mut update = update(step + 1, step + 1, step + 1);
            update.limits.max_clusters = text.len() as u32;
            update.limits.max_lines = text.len() as u32;
            update.limits.max_output_bytes = 1 << 20;
            update.text_mutations =
                parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
            super::super::work_attribution::reset();
            let prepared = warm_engine
                .prepare_update_with_shaper(&mut warm_shaper, update, step + 2)
                .unwrap();
            let candidate = warm_engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            assert!(candidate.unicode_reused_for_text_edit);
            assert!(!candidate.shaping_runs.is_prepared());
            assert!(candidate.shape.is_prepared());
            retained_steps += usize::from(
                super::super::work_attribution::snapshot().placement_remap_successes > 0,
            );
            assert_gather_matches_full(&mut warm_engine);
            warm_engine.commit_update(prepared).unwrap();
            assert_gather_matches_full(&mut warm_engine);

            let current = String::from_utf16(&text).unwrap();
            let (cold_engine, _) =
                shaped_outlined_engine_with_styles_geometry(&current, &styles, &geometry);
            let warm = warm_engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            let cold = cold_engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            assert_visible_shape_equal(warm, cold, &alloc::format!("seeded step {step}"));
            assert_eq!(
                warm.shape.committed().runs.len(),
                1,
                "seeded step {step} must retain one canonical shaped run"
            );
        }
        assert!(
            retained_steps > 0,
            "seed must exercise clean-line retention"
        );
    }

    #[test]
    fn unsafe_ligature_combining_bidi_and_length_edits_match_cold_recomputation() {
        let mut text = utf16("office a\u{301} שלום 😀 affine");
        let (mut warm_engine, mut warm_shaper) =
            shaped_inter_engine(&String::from_utf16(&text).unwrap());
        for step in 0..7_u32 {
            let edits = match step {
                0 => vec![
                    (0usize, 1usize, vec![b'O' as u16]),
                    (text.len() - 1, 1, vec![b'E' as u16]),
                ],
                1 => vec![(3, 0, vec![b'X' as u16])],
                2 => vec![(3, 1, vec![])],
                3 => vec![(
                    text.iter().position(|unit| *unit == 0x0301).unwrap(),
                    1,
                    vec![0x0300],
                )],
                4 => vec![(
                    text.iter().position(|unit| *unit == 0x05e9).unwrap(),
                    1,
                    vec![0x05e8],
                )],
                5 => vec![(
                    text.windows(2)
                        .position(|pair| pair == [0xd83d, 0xde00])
                        .unwrap(),
                    2,
                    utf16("😃"),
                )],
                6 => vec![(0, 6, utf16("אבגדהו"))],
                _ => unreachable!(),
            };
            let records = edits
                .iter()
                .map(|(start, delete, insert)| {
                    (
                        u32::try_from(*start).unwrap(),
                        u32::try_from(*delete).unwrap(),
                        insert.as_slice(),
                    )
                })
                .collect::<Vec<_>>();
            let bytes = text_mutation_bytes(&records);
            for (start, delete, insert) in &edits {
                text.splice(*start..*start + *delete, insert.iter().copied());
            }
            let styles = root_style_bytes_for_text(7, u32::try_from(text.len()).unwrap());
            let mut update = update(step + 1, step + 1, step + 1);
            update.limits.max_clusters = 256;
            update.limits.max_lines = 256;
            update.limits.max_output_bytes = 1 << 20;
            update.text_mutations = parse_text_mutations(
                &bytes,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                u32::try_from(records.len()).unwrap(),
            )
            .unwrap();
            update.style_mutations =
                parse_style_mutations(&styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
            let before_units = crate::SHAPED_UNITS.with(core::cell::Cell::get);
            let prepared = warm_engine
                .prepare_update_with_shaper(&mut warm_shaper, update, step + 2)
                .unwrap();
            if step == 6 {
                let candidate = warm_engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .first_paragraph_state()
                    .unwrap();
                assert_eq!(
                    candidate.bidi.committed().paragraph_levels.first(),
                    Some(&0)
                );
                assert_eq!(candidate.bidi.active().paragraph_levels.first(), Some(&1));
                assert!(!candidate.layout_dirty.valid);
                assert!(
                    candidate
                        .flow_layout
                        .active()
                        .recomposed_line_ranges()
                        .is_none()
                );
            }
            warm_engine.commit_update(prepared).unwrap();
            let shaped_units = crate::SHAPED_UNITS.with(core::cell::Cell::get) - before_units;
            if step == 0 {
                // The two edits lie in the first and last runs: each is reshaped whole, so
                // the unsafe concat chain around them never shapes in pieces.
                let runs = warm_engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .first_paragraph_state()
                    .unwrap()
                    .shaping_runs
                    .committed()
                    .runs();
                let length = |run: &ShapingRun| (run.text_end - run.text_start) as usize;
                assert!(
                    shaped_units >= length(&runs[0]) + length(&runs[runs.len() - 1]),
                    "Inter's unsafe concat chain must select broad shaping"
                );
            }

            let current = String::from_utf16(&text).unwrap();
            let (cold_engine, _) = shaped_inter_engine(&current);
            let warm = warm_engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            let cold = cold_engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap();
            assert_visible_shape_equal(warm, cold, &alloc::format!("fallback step {step}"));
        }
    }

    #[test]
    fn real_text_preflight_analyzes_once_and_queries_and_publication_reuse_it() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();

        let initial_text = utf16("abc");
        let initial_bytes = text_mutation_bytes(&[(0, 0, &initial_text)]);
        let mut initial = update(0, 0, 0);
        initial.text_mutations =
            parse_text_mutations(&initial_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine.prepare_update(initial, 1).unwrap();
        engine.commit_update(prepared).unwrap();

        let changed_text = utf16("a\u{301}b");
        let changed_bytes = text_mutation_bytes(&[(0, 3, &changed_text)]);
        let mut changed = update(1, 1, 1);
        changed.text_mutations =
            parse_text_mutations(&changed_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let measured = engine.measure_paragraph(changed, 1).unwrap();
        let paragraph = engine.planners.get(&4).unwrap().paragraph(1).unwrap();
        assert_eq!(paragraph.state.unicode.pending().analysis_count(), 1);
        engine.commit_measure(measured).unwrap();

        let state = &engine.planners.get(&4).unwrap().paragraph(1).unwrap().state;
        let mut cold = UnicodeAnalysis::default();
        cold.analyze(&changed_text).unwrap();
        assert_eq!(state.unicode.active().analysis_count(), 1);
        assert_eq!(
            state.unicode.active().grapheme_boundaries(),
            cold.grapheme_boundaries()
        );
        assert_eq!(state.unicode.active().line_breaks(), cold.line_breaks());
        let analysis_total =
            state.unicode.committed().analysis_count() + state.unicode.pending().analysis_count();

        let query = update(1, 1, 1);
        let measured = engine.measure_paragraph(query, 1).unwrap();
        engine.commit_measure(measured).unwrap();
        let state = &engine.planners.get(&4).unwrap().paragraph(1).unwrap().state;
        assert_eq!(
            state.unicode.committed().analysis_count() + state.unicode.pending().analysis_count(),
            analysis_total
        );

        let prepared = engine.prepare_update(update(1, 1, 1), 3).unwrap();
        engine.commit_update(prepared).unwrap();
        let state = &engine.planners.get(&4).unwrap().paragraph(1).unwrap().state;
        assert_eq!(
            state.unicode.committed().analysis_count() + state.unicode.pending().analysis_count(),
            analysis_total
        );
    }

    #[test]
    fn root_direction_reanalyzes_bidi_without_a_text_mutation() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.register_font_stack(7, &[42]).unwrap();
        engine.create_root(4).unwrap();

        let text_bytes = text_mutation_bytes(&[(0, 0, &[0x61, 0x62, 0x63, 0x64])]);
        let mut text = update(0, 0, 0);
        text.text_mutations =
            parse_text_mutations(&text_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine.prepare_update(text, 1).unwrap();
        engine.commit_update(prepared).unwrap();
        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap()
                .bidi
                .committed()
                .paragraph_levels,
            &[0]
        );

        let root_bytes = root_style_bytes_with_direction(7, DIRECTION_RTL);
        let mut root = update(1, 1, 1);
        root.style_mutations =
            parse_style_mutations(&root_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine.prepare_update(root, 2).unwrap();
        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap()
                .bidi
                .committed()
                .paragraph_levels,
            &[0]
        );
        engine.commit_update(prepared).unwrap();
        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap()
                .bidi
                .committed()
                .paragraph_levels,
            &[1]
        );
        let revision = engine.root_revision(4).unwrap();
        let edit_bytes = text_mutation_bytes(&[(0, 4, &utf16("wxyz"))]);
        let mut edit = update(revision.engine, revision.root, 1);
        edit.text_mutations =
            parse_text_mutations(&edit_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let measured = engine.measure_paragraph(edit, 1).unwrap();
        engine.commit_measure(measured).unwrap();
        for publication_generation in [None, Some(3)] {
            if let Some(generation) = publication_generation {
                let follow = engine
                    .prepare_update(update(revision.engine, revision.root, 1), generation)
                    .unwrap();
                engine.commit_update(follow).unwrap();
            }
            assert_eq!(engine.root_text(4).unwrap(), utf16("wxyz"));
            assert_eq!(
                engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .first_paragraph_state()
                    .unwrap()
                    .bidi
                    .committed()
                    .paragraph_levels,
                &[1]
            );
            assert_eq!(
                engine.dispose_font_stack(7),
                Err(EngineError::RegistrationInUse)
            );
        }
        engine.dispose_root(4).unwrap();
        assert_eq!(engine.dispose_font_stack(7), Ok(()));
    }

    #[test]
    fn retained_style_upserts_commit_and_root_removal_clears_retained_state() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.register_font_stack(7, &[42]).unwrap();
        engine.create_root(4).unwrap();

        let initial_bytes = text_mutation_bytes(&[(0, 0, &[0x61, 0x62, 0x63, 0x64])]);
        let mut initial = update(0, 0, 0);
        initial.text_mutations =
            parse_text_mutations(&initial_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine.prepare_update(initial, 1).unwrap();
        engine.commit_update(prepared).unwrap();

        let root_bytes = root_style_bytes(7);
        let mut root = update(1, 1, 1);
        root.style_mutations =
            parse_style_mutations(&root_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine.prepare_update(root, 2).unwrap();
        assert_eq!(engine.planner_style_count(4), Ok(0));
        assert_eq!(engine.planner_style_segment_count(4), Ok(0));
        engine.commit_update(prepared).unwrap();
        assert_eq!(engine.planner_style_count(4), Ok(1));
        assert_eq!(engine.planner_style_segment_count(4), Ok(1));
        assert_eq!(engine.planner_shaping_run_count(4), Ok(1));

        let remove_bytes = remove_style_bytes(1);
        let mut remove = update(2, 2, 2);
        remove.style_mutations =
            parse_style_mutations(&remove_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        assert_eq!(
            engine.prepare_update(remove, 3),
            Err(EngineError::InvalidRequest)
        );
        assert_eq!(engine.planner_style_count(4), Ok(1));

        let missing_stack_bytes = root_style_bytes(99);
        let mut missing_stack = update(2, 2, 2);
        missing_stack.style_mutations =
            parse_style_mutations(&missing_stack_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                .unwrap();
        // A style naming an unregistered font stack is caller-actionable, so it reports its own
        // status and names the paragraph and the style id the request assigned.
        assert_eq!(
            engine.prepare_update(missing_stack, 3),
            Err(EngineError::StyleFontStackMissing(FrameFault {
                paragraph_id: 1,
                style_id: 1,
            }))
        );
        assert_eq!(engine.planner_style_count(4), Ok(1));
    }

    #[test]
    fn ordered_paragraphs_commit_reorder_and_remove_as_one_planner() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();
        engine.reserve_root_text(4, 8).unwrap();

        let lifecycle_bytes = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 2, 1),
            (PARAGRAPH_MUTATION_UPSERT, 1, 0),
        ]);
        let text_bytes =
            paragraph_text_mutation_bytes(&[(1, 0, 0, &[0x61, 0x62]), (2, 0, 0, &[0x63, 0x64])]);
        let mut initial = update(0, 0, 0);
        initial.limits.max_paragraphs = 2;
        initial.paragraph_mutations =
            parse_paragraph_mutations(&lifecycle_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2)
                .unwrap();
        initial.text_mutations =
            parse_text_mutations(&text_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        let prepared = engine.prepare_update(initial, 1).unwrap();
        engine.commit_update(prepared).unwrap();

        let planner = engine.planners.get(&4).unwrap();
        assert_eq!(
            planner
                .ordered_paragraphs
                .iter()
                .map(|entry| entry.id)
                .collect::<Vec<_>>(),
            [1, 2]
        );
        assert_eq!(
            planner.paragraph(1).unwrap().state.text.committed().units,
            [0x61, 0x62]
        );
        assert_eq!(
            planner.paragraph(2).unwrap().state.text.committed().units,
            [0x63, 0x64]
        );
        let original_first_incarnation = planner.paragraph(1).unwrap().incarnation;
        let original_second_incarnation = planner.paragraph(2).unwrap().incarnation;
        assert_ne!(original_first_incarnation, original_second_incarnation);

        let reorder_bytes = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 1, 1),
            (PARAGRAPH_MUTATION_UPSERT, 2, 0),
        ]);
        let mut reorder = update(1, 1, 1);
        reorder.limits.max_paragraphs = 2;
        reorder.paragraph_mutations =
            parse_paragraph_mutations(&reorder_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2)
                .unwrap();
        let prepared = engine.prepare_update(reorder, 2).unwrap();
        engine.commit_update(prepared).unwrap();
        let planner = engine.planners.get(&4).unwrap();
        assert_eq!(
            planner
                .ordered_paragraphs
                .iter()
                .map(|entry| entry.id)
                .collect::<Vec<_>>(),
            [2, 1]
        );
        assert_eq!(
            planner.paragraph(1).unwrap().state.text.committed().units,
            [0x61, 0x62]
        );
        assert_eq!(
            planner.paragraph(2).unwrap().state.text.committed().units,
            [0x63, 0x64]
        );
        assert_eq!(
            planner.paragraph(1).unwrap().incarnation,
            original_first_incarnation
        );
        assert_eq!(
            planner.paragraph(2).unwrap().incarnation,
            original_second_incarnation
        );

        let remove_bytes = paragraph_mutation_bytes(&[(PARAGRAPH_MUTATION_REMOVE, 1, 0)]);
        let mut remove = update(2, 2, 2);
        remove.limits.max_paragraphs = 2;
        remove.paragraph_mutations =
            parse_paragraph_mutations(&remove_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine.prepare_update(remove, 3).unwrap();
        engine.commit_update(prepared).unwrap();
        let planner = engine.planners.get(&4).unwrap();
        assert_eq!(
            planner.ordered_paragraphs,
            [ParagraphOrder { order: 0, id: 2 }]
        );
        assert!(planner.paragraph(1).is_none());
        assert_eq!(
            planner.paragraph(2).unwrap().state.text.committed().units,
            [0x63, 0x64]
        );
        assert!(planner.spare_paragraph.is_some());

        let spare_text_capacity = planner
            .spare_paragraph
            .as_ref()
            .unwrap()
            .text
            .committed()
            .units
            .capacity();
        let replacement_lifecycle = paragraph_mutation_bytes(&[(PARAGRAPH_MUTATION_UPSERT, 1, 1)]);
        let replacement_text = paragraph_text_mutation_bytes(&[(1, 0, 0, &[0x7a])]);
        let mut replacement = update(3, 3, 3);
        replacement.limits.max_paragraphs = 2;
        replacement.paragraph_mutations =
            parse_paragraph_mutations(&replacement_lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                .unwrap();
        replacement.text_mutations =
            parse_text_mutations(&replacement_text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine.prepare_update(replacement, 4).unwrap();
        engine.commit_update(prepared).unwrap();
        let planner = engine.planners.get(&4).unwrap();
        let replacement = planner.paragraph(1).unwrap();
        assert_ne!(replacement.incarnation, original_first_incarnation);
        let recycled = &replacement.state;
        assert_eq!(
            recycled.text.committed().units,
            [0x7a],
            "a recycled paragraph must begin semantically empty"
        );
        assert_eq!(
            recycled.text.committed().units.capacity(),
            spare_text_capacity,
            "paragraph recycling must retain its reserved text allocation"
        );
    }

    #[test]
    fn outlined_order_only_publication_reorders_stable_ids_without_regathering() {
        let (mut engine, mut shaper) = shaped_outlined_engine_with_draw_transform("AB", false);
        let template = root_geometry_bytes();
        let header = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let stride = abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        let region_offset = header + 2 * stride;
        let mut geometry = vec![0; region_offset + abi::ENGINE_REGION_RECORD_SIZE as usize];
        for id in 1..=2_u32 {
            let offset = header + (id as usize - 1) * stride;
            geometry[offset..offset + stride].copy_from_slice(&template[header..header + stride]);
            write_u32(
                &mut geometry,
                offset + abi::ENGINE_CONSTRAINT_PARAGRAPH_ID,
                id,
            );
        }
        geometry[region_offset..].copy_from_slice(&template[header + stride..]);
        let lifecycle = paragraph_mutation_bytes(&[(PARAGRAPH_MUTATION_UPSERT, 2, 1)]);
        let text = paragraph_text_mutation_bytes(&[(2, 0, 0, &[0x43])]);
        let mut style = paragraph_root_style_bytes(&[(2, 0)]);
        write_u32(&mut style, header + abi::ENGINE_STYLE_MUTATION_TEXT_END, 1);
        let mut added = update(1, 1, 1);
        added.limits.max_paragraphs = 2;
        added.limits.max_regions = 2;
        added.limits.max_clusters = 256;
        added.limits.max_lines = 256;
        added.limits.max_output_bytes = 1 << 20;
        added.paragraph_mutations =
            parse_paragraph_mutations(&lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        added.text_mutations =
            parse_text_mutations(&text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        added.style_mutations =
            parse_style_mutations(&style, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        added.geometry = parse_geometry(
            &geometry,
            ENGINE_UPDATE_REQUEST_HEADER_SIZE,
            2,
            region_offset as u32,
            1,
            0,
            0,
            0,
            0,
            added.limits,
        )
        .unwrap();
        let limits = added.limits;
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, added, 2)
            .unwrap();
        engine.commit_update(prepared).unwrap();
        let accepted = engine.gather.view();
        let accepted = accepted.plan_input();
        let before = accepted.glyphs.to_vec();
        let accepted_slots = accepted.placement_slots.to_vec();
        assert_eq!(accepted.f32_fields.len(), 1);
        assert!(accepted.u32_fields.is_empty());
        let accepted_ink = accepted.f32_fields[0].to_vec();
        assert_eq!(before.len(), 3);
        assert_ne!(before[0].stable_id, before[1].stable_id);
        assert_ne!(before[1].stable_id, before[2].stable_id);
        assert_ne!(accepted_ink[0].to_bits(), accepted_ink[1].to_bits());
        assert!(before.iter().all(|glyph| glyph.content_revision != 0));
        let reordered_indices = [2_usize, 0, 1];
        let reordered_glyphs = reordered_indices.map(|index| before[index]);
        let reordered_slots = reordered_indices.map(|index| accepted_slots[index]);
        let reordered_ink = reordered_indices.map(|index| accepted_ink[index]);
        let original_packed = engine
            .planners
            .get(&4)
            .unwrap()
            .plan
            .buffer_bytes(1)
            .unwrap()
            .to_vec();
        assert_eq!(
            original_packed[..3 * 4],
            accepted_ink
                .iter()
                .flat_map(|value| value.to_le_bytes())
                .collect::<Vec<_>>()
        );
        let content_high_water = engine.planners.get(&4).unwrap().next_content_revision;

        let reorder = paragraph_order_mutation_bytes(&[(1, 7, 1.0), (2, 7, 0.0)]);
        let mut request = update(2, 2, 2);
        request.limits = limits;
        request.paragraph_order_mutations =
            parse_paragraph_order_mutations(&reorder, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2)
                .unwrap();
        super::super::work_attribution::reset();
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, request, 3)
            .unwrap();
        let work = super::super::work_attribution::snapshot();
        assert_eq!(work.gather_projected_register_compares, 0);
        assert_eq!(work.gather_glyph_visits, 0);
        let planner = engine.planners.get(&4).unwrap();
        assert_eq!(
            planner.reorder_stable_ids,
            reordered_glyphs.map(|glyph| glyph.stable_id)
        );
        assert_eq!(
            planner
                .active_order()
                .iter()
                .map(|entry| entry.id)
                .collect::<Vec<_>>(),
            [2, 1]
        );
        assert_eq!(engine.gather.view().plan_input().glyphs, before.as_slice());
        let publication = engine.prepared_plan(prepared).unwrap();
        assert!(
            !publication.patches.is_empty()
                || !publication.primitives.is_empty()
                || !publication.draws.is_empty()
        );
        engine.commit_update(prepared).unwrap();
        let planner = engine.planners.get(&4).unwrap();
        assert_eq!(
            planner.reorder_stable_ids,
            reordered_glyphs.map(|glyph| glyph.stable_id)
        );
        assert_eq!(planner.next_content_revision, content_high_water);
        let still_accepted = engine.gather.view();
        let still_accepted = still_accepted.plan_input();
        assert_eq!(still_accepted.glyphs, before.as_slice());
        assert_eq!(still_accepted.f32_fields[0], accepted_ink.as_slice());
        let packed = planner.plan.buffer_bytes(1).unwrap();
        let host_bytes: Vec<u8> = reordered_ink
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect();
        assert_eq!(&packed[..host_bytes.len()], host_bytes.as_slice());
        assert_ne!(
            &packed[..host_bytes.len()],
            &original_packed[..host_bytes.len()]
        );

        let mut cold = super::super::ordered_plan::OrderedPlanCompiler::default();
        let cold_f32 = [reordered_ink.as_slice()];
        let cold_masks = [u16::MAX; 3];
        cold.prepare(
            engine.codecs.get(&9).unwrap(),
            CapabilitySetId(1),
            super::super::plan_input::PlanInput {
                glyphs: &reordered_glyphs,
                placement_slots: &reordered_slots,
                semantic_change_masks: &cold_masks,
                f32_fields: &cold_f32,
                u32_fields: &[],
                order_independent: false,
            },
            true,
            4,
        )
        .unwrap();
        cold.commit().unwrap();
        assert_eq!(
            &packed[..host_bytes.len()],
            &cold.buffer_bytes(1).unwrap()[..host_bytes.len()]
        );
    }

    #[test]
    fn explicit_rank_edits_allow_temporary_duplicate_base_orders() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();
        engine.reserve_root_text(4, 8).unwrap();

        let initial_lifecycle = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 1, 0),
            (PARAGRAPH_MUTATION_UPSERT, 2, 1),
            (PARAGRAPH_MUTATION_UPSERT, 3, 2),
        ]);
        let initial_order =
            paragraph_order_mutation_bytes(&[(1, 7, 0.0), (2, 7, 1.0), (3, 7, 2.0)]);
        let mut initial = update(0, 0, 0);
        initial.limits.max_paragraphs = 3;
        initial.paragraph_mutations =
            parse_paragraph_mutations(&initial_lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 3)
                .unwrap();
        initial.paragraph_order_mutations =
            parse_paragraph_order_mutations(&initial_order, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 3)
                .unwrap();
        let prepared = engine.prepare_update(initial, 1).unwrap();
        engine.commit_update(prepared).unwrap();

        let accepted_revision = engine.planners.get(&4).unwrap().revision;
        for rank in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let bytes = paragraph_order_mutation_bytes(&[(1, 7, rank)]);
            let mut invalid_update = update(1, 1, 1);
            invalid_update.limits.max_paragraphs = 3;
            invalid_update.paragraph_order_mutations =
                parse_paragraph_order_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                    .unwrap();
            assert_eq!(
                engine.prepare_update(invalid_update, 2),
                Err(EngineError::InvalidRequest)
            );
            let mut invalid_measure = update(1, 1, 1);
            invalid_measure.limits.max_paragraphs = 3;
            invalid_measure.paragraph_order_mutations =
                parse_paragraph_order_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                    .unwrap();
            assert_eq!(
                engine.measure_paragraph(invalid_measure, 1),
                Err(EngineError::InvalidRequest)
            );
            let planner = engine.planners.get(&4).unwrap();
            assert_eq!(planner.revision, accepted_revision);
            assert!(!planner.lifecycle_prepared);
            assert_eq!(planner.paragraph(1).unwrap().placement.rank, 0.0);
        }

        // A later query with no lifecycle edit must preserve valid duplicate base orders using
        // their already-committed scoped ranks.
        let mut retained_query = update(1, 1, 1);
        retained_query.limits.max_paragraphs = 3;
        let measured = engine.measure_paragraph(retained_query, 2).unwrap();
        engine.commit_measure(measured).unwrap();

        let partial_lifecycle = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 1, 1),
            (PARAGRAPH_MUTATION_UPSERT, 2, 2),
        ]);
        let explicit_order =
            paragraph_order_mutation_bytes(&[(1, 7, 0.0), (2, 7, 1.0), (3, 7, 2.0)]);
        let mut partial_update = update(1, 1, 1);
        partial_update.limits.max_paragraphs = 3;
        partial_update.paragraph_mutations =
            parse_paragraph_mutations(&partial_lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2)
                .unwrap();
        partial_update.paragraph_order_mutations =
            parse_paragraph_order_mutations(&explicit_order, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 3)
                .unwrap();
        let prepared = engine.prepare_update(partial_update, 2).unwrap();
        engine.commit_update(prepared).unwrap();

        assert_eq!(
            engine
                .planners
                .get(&4)
                .unwrap()
                .ordered_paragraphs
                .iter()
                .map(|entry| entry.id)
                .collect::<Vec<_>>(),
            [1, 2, 3]
        );
    }

    #[test]
    fn semantic_mutations_follow_authored_order_after_a_scoped_rank_commit() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();
        engine.reserve_root_text(4, 8).unwrap();

        let lifecycle = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 1, 0),
            (PARAGRAPH_MUTATION_UPSERT, 2, 1),
        ]);
        let scoped_order = paragraph_order_mutation_bytes(&[(1, 7, 1.0), (2, 7, 0.0)]);
        let initial_text = paragraph_text_mutation_bytes(&[(1, 0, 0, &[0x61]), (2, 0, 0, &[0x62])]);
        let mut initial = update(0, 0, 0);
        initial.limits.max_paragraphs = 2;
        initial.paragraph_mutations =
            parse_paragraph_mutations(&lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        initial.paragraph_order_mutations =
            parse_paragraph_order_mutations(&scoped_order, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2)
                .unwrap();
        initial.text_mutations =
            parse_text_mutations(&initial_text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        let prepared = engine.prepare_update(initial, 1).unwrap();
        engine.commit_update(prepared).unwrap();

        let planner = engine.planners.get(&4).unwrap();
        assert_eq!(
            planner
                .ordered_paragraphs
                .iter()
                .map(|paragraph| paragraph.id)
                .collect::<Vec<_>>(),
            [2, 1],
            "the scoped rank controls renderer order"
        );
        assert_eq!(
            planner
                .paragraphs
                .iter()
                .map(|paragraph| paragraph.id)
                .collect::<Vec<_>>(),
            [1, 2],
            "semantic records retain authored order"
        );

        let replacement = paragraph_text_mutation_bytes(&[(1, 0, 1, &[0x63]), (2, 0, 1, &[0x64])]);
        let mut next = update(1, 1, 1);
        next.limits.max_paragraphs = 2;
        next.paragraph_mutations =
            parse_paragraph_mutations(&lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        next.text_mutations =
            parse_text_mutations(&replacement, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        let prepared = engine.prepare_update(next, 2).unwrap();
        engine.commit_update(prepared).unwrap();

        let planner = engine.planners.get(&4).unwrap();
        assert_eq!(
            planner.paragraph(1).unwrap().state.text.committed().units,
            [0x63]
        );
        assert_eq!(
            planner.paragraph(2).unwrap().state.text.committed().units,
            [0x64]
        );
        assert_eq!(
            planner
                .ordered_paragraphs
                .iter()
                .map(|paragraph| paragraph.id)
                .collect::<Vec<_>>(),
            [2, 1]
        );
    }

    #[test]
    fn sparse_preparation_owners_preserve_authored_order_without_root_entries() {
        let mut planner = PlannerState::default();
        for id in 1..=1_000 {
            planner.prepare_upsert(id, 1_000 - id, false).unwrap();
        }
        let bytes = paragraph_text_mutation_bytes(&[(7, 0, 0, &[0x61])]);
        let mut request = update(0, 0, 0);
        request.text_mutations =
            parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let lifecycle_bytes = paragraph_mutation_bytes(&[(PARAGRAPH_MUTATION_UPSERT, 7, 0)]);
        let lifecycle =
            parse_paragraph_mutations(&lifecycle_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                .unwrap();
        validate_lifecycle_input(
            &mut planner,
            lifecycle,
            ParagraphOrderMutationBatch::empty(),
            None,
            10_000,
        )
        .unwrap();
        planner
            .prepare_semantic_inputs(request, ParagraphInputScope::Indexed)
            .unwrap();
        assert_eq!(planner.semantic_input_spans.len(), 1);
        planner.pending_preparation_ids.extend_from_slice(&[7, 990]);
        planner.prepare_semantic_work_order().unwrap();
        assert_eq!(
            planner
                .order_sort_scratch
                .iter()
                .map(|entry| entry.1)
                .collect::<Vec<_>>(),
            [990, 7]
        );
        assert!(planner.semantic_input_spans(500).is_empty());
        planner.paragraph_mut(990).unwrap().pending_remove = true;
        planner.prepare_semantic_work_order().unwrap();
        assert_eq!(planner.order_sort_scratch.len(), 1);
        let removal_bytes = paragraph_mutation_bytes(&[(PARAGRAPH_MUTATION_REMOVE, 7, 0)]);
        let removal =
            parse_paragraph_mutations(&removal_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                .unwrap();
        assert!(
            validate_lifecycle_input(
                &mut planner,
                removal,
                ParagraphOrderMutationBatch::empty(),
                None,
                10_000,
            )
            .is_err()
        );
    }

    #[test]
    fn lifecycle_pair_order_preserves_source_lookup_and_rejects_duplicate_ids() {
        let bytes = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 9, 2),
            (PARAGRAPH_MUTATION_UPSERT, 2, 0),
            (PARAGRAPH_MUTATION_UPSERT, 7, 1),
        ]);
        let mutations =
            parse_paragraph_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 3).unwrap();
        let order_bytes =
            paragraph_order_mutation_bytes(&[(7, 5, 0.5), (9, 6, 0.75), (2, 4, 0.25)]);
        let order_mutations =
            parse_paragraph_order_mutations(&order_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 3)
                .unwrap();
        let mut planner = PlannerState::default();
        let plan =
            validate_lifecycle_input(&mut planner, mutations, order_mutations, None, 3).unwrap();
        assert_eq!(
            plan.ordered
                .iter()
                .map(|paragraph| paragraph.id)
                .collect::<Vec<_>>(),
            [2, 7, 9]
        );
        // The lifecycle ID scratch is reused for order mutations before return.
        assert_eq!(planner.lifecycle_id_scratch, [(2, 2), (7, 0), (9, 1)]);
        for (id, expected) in [(2, (4, 0.25)), (7, (5, 0.5)), (9, (6, 0.75))] {
            assert_eq!(
                planned_paragraph_rank(
                    &planner,
                    order_mutations,
                    &planner.lifecycle_id_scratch,
                    id,
                )
                .unwrap(),
                expected
            );
        }
        assert_eq!(core::mem::size_of::<(u32, u32)>(), 8);
        assert_eq!(core::mem::size_of::<(u64, u32)>(), 16);

        let duplicate = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 7, 0),
            (PARAGRAPH_MUTATION_UPSERT, 7, 1),
        ]);
        let duplicate =
            parse_paragraph_mutations(&duplicate, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        assert!(matches!(
            validate_lifecycle_input(
                &mut PlannerState::default(),
                duplicate,
                ParagraphOrderMutationBatch::empty(),
                None,
                3,
            ),
            Err(EngineError::InvalidRequest)
        ));
    }

    #[test]
    fn unchanged_lifecycle_preserves_retained_order_and_scratch() {
        let mut planner = PlannerState {
            ordered_paragraphs: (1..=1_000)
                .map(|id| ParagraphOrder { order: id, id })
                .collect(),
            pending_ordered_paragraphs: vec![ParagraphOrder { order: 9, id: 9 }],
            lifecycle_id_scratch: vec![(17, 4)],
            lifecycle_membership_scratch: vec![17],
            ..PlannerState::default()
        };

        assert!(
            validate_lifecycle_input(
                &mut planner,
                super::super::semantic_wire::ParagraphMutationBatch::empty(),
                ParagraphOrderMutationBatch::empty(),
                None,
                999,
            )
            .is_err()
        );
        assert_eq!(planner.lifecycle_id_scratch, [(17, 4)]);
        assert_eq!(planner.lifecycle_membership_scratch, [17]);

        let plan = validate_lifecycle_input(
            &mut planner,
            super::super::semantic_wire::ParagraphMutationBatch::empty(),
            ParagraphOrderMutationBatch::empty(),
            None,
            10_000,
        )
        .unwrap();

        assert_eq!(plan.creates, 0);
        assert_eq!(plan.removals, 0);
        assert_eq!(plan.placement_changes, 0);
        assert!(plan.ordered.is_empty());
        assert_eq!(planner.ordered_paragraphs.len(), 1_000);
        assert_eq!(
            planner.pending_ordered_paragraphs,
            [ParagraphOrder { order: 9, id: 9 }]
        );
        assert_eq!(planner.lifecycle_id_scratch, [(17, 4)]);
        assert_eq!(planner.lifecycle_membership_scratch, [17]);
    }

    #[test]
    fn geometry_owner_preflight_rejects_before_lifecycle_writes_and_keeps_root_usable() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();

        let lifecycle_bytes = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 7, 0),
            (PARAGRAPH_MUTATION_UPSERT, 8, 1),
        ]);
        let lifecycle =
            parse_paragraph_mutations(&lifecycle_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2)
                .unwrap();
        let mut publication = update(0, 0, 0);
        publication.limits.max_paragraphs = 2;
        publication.limits.max_regions = 3;
        publication.paragraph_mutations = lifecycle;
        let constraints = geometry_with_constraint_owners(&[7, 8, 7]);
        publication.geometry = parse_test_geometry(&constraints, 3, 0, publication.limits);

        assert_eq!(
            engine.prepare_update(publication, 1),
            Err(EngineError::InvalidRequest),
            "noncontiguous repeated constraint owners must fail during preflight"
        );
        assert_eq!(engine.root_revision(4), Ok(RootRevision::default()));
        let planner = engine.planners.get(&4).unwrap();
        assert!(planner.paragraph(7).is_none());
        assert!(planner.paragraph(8).is_none());
        assert!(!planner.lifecycle_prepared);

        // An invalid inline-object owner is rejected through the same shared preflight.
        let inline_lifecycle = paragraph_mutation_bytes(&[(PARAGRAPH_MUTATION_UPSERT, 7, 0)]);
        let inline_lifecycle =
            parse_paragraph_mutations(&inline_lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                .unwrap();
        let inline_bytes = geometry_with_inline_object_owners(&[99]);
        let mut invalid_inline = update(0, 0, 0);
        invalid_inline.limits.max_paragraphs = 2;
        invalid_inline.paragraph_mutations = inline_lifecycle;
        invalid_inline.geometry = parse_test_geometry(&inline_bytes, 0, 1, invalid_inline.limits);
        assert_eq!(
            engine.prepare_update(invalid_inline, 1),
            Err(EngineError::InvalidRequest)
        );
        assert_eq!(engine.root_revision(4), Ok(RootRevision::default()));
        assert!(engine.planners.get(&4).unwrap().paragraph(7).is_none());

        let inline_group_lifecycle_bytes = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 7, 0),
            (PARAGRAPH_MUTATION_UPSERT, 8, 1),
        ]);
        let inline_group_lifecycle = parse_paragraph_mutations(
            &inline_group_lifecycle_bytes,
            ENGINE_UPDATE_REQUEST_HEADER_SIZE,
            2,
        )
        .unwrap();
        let inline_group_bytes = geometry_with_inline_object_owners(&[7, 8, 7]);
        let mut invalid_inline_group = update(0, 0, 0);
        invalid_inline_group.limits.max_paragraphs = 2;
        invalid_inline_group.limits.max_inline_objects = 3;
        invalid_inline_group.paragraph_mutations = inline_group_lifecycle;
        invalid_inline_group.geometry =
            parse_test_geometry(&inline_group_bytes, 0, 3, invalid_inline_group.limits);
        assert_eq!(
            engine.prepare_update(invalid_inline_group, 1),
            Err(EngineError::InvalidRequest),
            "noncontiguous repeated inline-object owners must fail during preflight"
        );
        assert_eq!(engine.root_revision(4), Ok(RootRevision::default()));
        assert!(engine.planners.get(&4).unwrap().paragraph(7).is_none());
        assert!(engine.planners.get(&4).unwrap().paragraph(8).is_none());

        // The rejected inputs did not poison the root or retain the proposed lifecycle.
        let mut valid = update(0, 0, 0);
        valid.limits.max_paragraphs = 2;
        valid.paragraph_mutations = inline_lifecycle;
        let prepared = engine.prepare_update(valid, 1).unwrap();
        engine.commit_update(prepared).unwrap();
        assert_eq!(
            engine.root_revision(4),
            Ok(RootRevision { engine: 1, root: 1 })
        );
        assert!(engine.planners.get(&4).unwrap().paragraph(7).is_some());

        // Geometry for a paragraph removed by this request is also outside the projected set,
        // even though that paragraph is retained in the committed plan.
        let removal_bytes = paragraph_mutation_bytes(&[(PARAGRAPH_MUTATION_REMOVE, 7, 0)]);
        let removal =
            parse_paragraph_mutations(&removal_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                .unwrap();
        let removed_owner_bytes = geometry_with_inline_object_owners(&[7]);
        let mut removed_owner = update(1, 1, 1);
        removed_owner.paragraph_mutations = removal;
        removed_owner.geometry =
            parse_test_geometry(&removed_owner_bytes, 0, 1, removed_owner.limits);
        assert_eq!(
            engine.prepare_update(removed_owner, 2),
            Err(EngineError::InvalidRequest)
        );
        assert_eq!(
            engine.root_revision(4),
            Ok(RootRevision { engine: 1, root: 1 })
        );
        assert!(engine.planners.get(&4).unwrap().paragraph(7).is_some());
    }

    #[test]
    fn retained_gather_tracks_multi_owner_empty_output_transitions() {
        let (mut engine, mut shaper) = shaped_outlined_engine("aa");
        let lifecycle = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 2, 1),
            (PARAGRAPH_MUTATION_UPSERT, 3, 2),
        ]);
        let text =
            paragraph_text_mutation_bytes(&[(2, 0, 0, &[0x62, 0x62]), (3, 0, 0, &[0x63, 0x63])]);
        let mut styles = paragraph_root_style_bytes(&[(2, 2), (3, 3)]);
        for index in 0..2 {
            write_u32(
                &mut styles,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize
                    + index * abi::ENGINE_STYLE_MUTATION_RECORD_SIZE as usize
                    + abi::ENGINE_STYLE_MUTATION_TEXT_END,
                2,
            );
        }
        let mut initial = update(1, 1, 1);
        initial.limits.max_paragraphs = 3;
        initial.limits.max_regions = 3;
        let template = root_geometry_bytes();
        let header = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let constraint_stride = abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        let region_offset = header + 3 * constraint_stride;
        let mut geometry = vec![0; region_offset + abi::ENGINE_REGION_RECORD_SIZE as usize];
        for id in 1..=3 {
            let offset = header + (id as usize - 1) * constraint_stride;
            geometry[offset..offset + constraint_stride]
                .copy_from_slice(&template[header..header + constraint_stride]);
            write_u32(
                &mut geometry,
                offset + abi::ENGINE_CONSTRAINT_PARAGRAPH_ID,
                id,
            );
        }
        geometry[region_offset..].copy_from_slice(&template[header + constraint_stride..]);
        initial.geometry = parse_geometry(
            &geometry,
            ENGINE_UPDATE_REQUEST_HEADER_SIZE,
            3,
            region_offset as u32,
            1,
            0,
            0,
            0,
            0,
            initial.limits,
        )
        .unwrap();
        initial.paragraph_mutations =
            parse_paragraph_mutations(&lifecycle, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        initial.text_mutations =
            parse_text_mutations(&text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        initial.style_mutations =
            parse_style_mutations(&styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, initial, 2)
            .unwrap();
        engine.commit_update(prepared).unwrap();
        assert_gather_matches_full(&mut engine);

        for (revision, records, style_records, expected_counts) in [
            (
                2,
                vec![(2, 0, 2, vec![]), (3, 0, 2, vec![0x64, 0x64, 0x64])],
                vec![(2, 2, 0), (3, 3, 3)],
                [2, 0, 3],
            ),
            (3, vec![(3, 0, 3, vec![])], vec![(3, 3, 0)], [2, 0, 0]),
            (
                4,
                vec![(2, 0, 0, vec![0x66, 0x66, 0x66]), (3, 0, 0, vec![0x67])],
                vec![(2, 2, 3), (3, 3, 1)],
                [2, 3, 1],
            ),
        ] {
            let records: Vec<_> = records
                .iter()
                .map(|(id, start, delete, units)| (*id, *start, *delete, units.as_slice()))
                .collect();
            let bytes = paragraph_text_mutation_bytes(&records);
            let mut request = update(revision, revision, revision);
            request.limits.max_paragraphs = 3;
            request.text_mutations = parse_text_mutations(
                &bytes,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                u32::try_from(records.len()).unwrap(),
            )
            .unwrap();
            let style_pairs: Vec<_> = style_records
                .iter()
                .map(|(id, material, _)| (*id, *material))
                .collect();
            let mut styles = paragraph_root_style_bytes(&style_pairs);
            for (index, (_, _, end)) in style_records.iter().enumerate() {
                write_u32(
                    &mut styles,
                    ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize
                        + index * abi::ENGINE_STYLE_MUTATION_RECORD_SIZE as usize
                        + abi::ENGINE_STYLE_MUTATION_TEXT_END,
                    *end,
                );
            }
            request.style_mutations = parse_style_mutations(
                &styles,
                ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                u32::try_from(style_records.len()).unwrap(),
            )
            .unwrap();
            let prepared = engine
                .prepare_update_with_shaper(&mut shaper, request, revision + 1)
                .unwrap();
            engine.commit_update(prepared).unwrap();

            let planner = engine.planners.get(&4).unwrap();
            for (id, expected) in (1..=3).zip(expected_counts) {
                let paragraph = planner.paragraph(id).unwrap();
                assert_eq!(
                    paragraph.gather_range.unwrap().source_count(),
                    expected,
                    "paragraph {id} source range at revision {revision}"
                );
            }
            let expected_total: usize = expected_counts.into_iter().sum();
            assert_eq!(
                engine.gather.view().plan_input().glyphs.len(),
                expected_total
            );
            assert_gather_matches_full(&mut engine);
        }
    }

    #[test]
    fn paragraph_limits_unknown_semantics_and_order_collisions_are_atomic() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();
        let lifecycle_bytes = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 1, 0),
            (PARAGRAPH_MUTATION_UPSERT, 2, 1),
        ]);
        let mut too_many = update(0, 0, 0);
        too_many.paragraph_mutations =
            parse_paragraph_mutations(&lifecycle_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2)
                .unwrap();
        assert_eq!(
            engine.prepare_update(too_many, 1),
            Err(EngineError::InvalidRequest)
        );
        assert!(engine.planners.get(&4).unwrap().paragraphs.is_empty());

        let mut initial = update(0, 0, 0);
        initial.limits.max_paragraphs = 2;
        initial.paragraph_mutations =
            parse_paragraph_mutations(&lifecycle_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2)
                .unwrap();
        let prepared = engine.prepare_update(initial, 1).unwrap();
        engine.commit_update(prepared).unwrap();

        let collision_bytes = paragraph_mutation_bytes(&[(PARAGRAPH_MUTATION_UPSERT, 1, 1)]);
        let mut collision = update(1, 1, 1);
        collision.limits.max_paragraphs = 2;
        collision.paragraph_mutations =
            parse_paragraph_mutations(&collision_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1)
                .unwrap();
        assert_eq!(
            engine.prepare_update(collision, 2),
            Err(EngineError::InvalidRequest)
        );

        let duplicate_base_order = paragraph_mutation_bytes(&[
            (PARAGRAPH_MUTATION_UPSERT, 1, 1),
            (PARAGRAPH_MUTATION_UPSERT, 2, 1),
        ]);
        let duplicate_rank = paragraph_order_mutation_bytes(&[(1, 7, 0.0), (2, 7, 0.0)]);
        let mut ambiguous = update(1, 1, 1);
        ambiguous.limits.max_paragraphs = 2;
        ambiguous.paragraph_mutations =
            parse_paragraph_mutations(&duplicate_base_order, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2)
                .unwrap();
        ambiguous.paragraph_order_mutations =
            parse_paragraph_order_mutations(&duplicate_rank, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2)
                .unwrap();
        assert_eq!(
            engine.prepare_update(ambiguous, 2),
            Err(EngineError::InvalidRequest),
            "duplicate base order needs distinct explicit ranks within its scope"
        );

        let unknown_text = paragraph_text_mutation_bytes(&[(3, 0, 0, &[0x61])]);
        let mut unknown = update(1, 1, 1);
        unknown.limits.max_paragraphs = 2;
        unknown.text_mutations =
            parse_text_mutations(&unknown_text, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        assert_eq!(
            engine.prepare_update(unknown, 2),
            Err(EngineError::InvalidRequest)
        );
        let planner = engine.planners.get(&4).unwrap();
        assert_eq!(
            planner
                .ordered_paragraphs
                .iter()
                .map(|entry| entry.id)
                .collect::<Vec<_>>(),
            [1, 2]
        );
    }

    #[test]
    fn single_paragraph_planner_rejects_mixed_and_rebound_paragraph_ids() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();

        let mut mixed_bytes = text_mutation_bytes(&[(0, 0, &[0x61]), (1, 0, &[0x62])]);
        let second =
            ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize + ENGINE_TEXT_MUTATION_RECORD_SIZE as usize;
        write_u32(
            &mut mixed_bytes,
            second + ENGINE_TEXT_MUTATION_PARAGRAPH_ID,
            2,
        );
        let mixed =
            parse_text_mutations(&mixed_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 2).unwrap();
        let mut request = update(0, 0, 0);
        request.text_mutations = mixed;
        assert_eq!(
            engine.prepare_update(request, 1),
            Err(EngineError::InvalidRequest)
        );

        let initial_bytes = text_mutation_bytes(&[(0, 0, &[0x61])]);
        let mut initial = update(0, 0, 0);
        initial.text_mutations =
            parse_text_mutations(&initial_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        let prepared = engine.prepare_update(initial, 1).unwrap();
        engine.commit_update(prepared).unwrap();

        let mut rebound_bytes = text_mutation_bytes(&[(1, 0, &[0x62])]);
        write_u32(
            &mut rebound_bytes,
            ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize + ENGINE_TEXT_MUTATION_PARAGRAPH_ID,
            2,
        );
        let mut rebound = update(1, 1, 1);
        rebound.text_mutations =
            parse_text_mutations(&rebound_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        assert_eq!(
            engine.prepare_update(rebound, 2),
            Err(EngineError::InvalidRequest)
        );
        assert_eq!(engine.root_text(4).unwrap(), &[0x61]);
    }

    #[test]
    fn a_committed_planner_retains_its_codec_registration() {
        let mut engine = TextEngine::default();
        engine
            .register_codec(9, validated_codec(TechniqueId(1)))
            .unwrap();
        engine.create_root(4).unwrap();
        let first = engine.prepare_update(update(0, 0, 0), 1).unwrap();
        engine.commit_update(first).unwrap();

        assert_eq!(engine.dispose_codec(9), Err(EngineError::RegistrationInUse));
        engine.dispose_root(4).unwrap();
        engine.dispose_codec(9).unwrap();
        engine
            .register_codec(9, validated_codec(TechniqueId(2)))
            .unwrap();
    }

    fn projected_fields(
        paragraph: &ParagraphState,
    ) -> (
        [Vec<f32>; SEMANTIC_F32_FIELD_COUNT],
        [Vec<u32>; SEMANTIC_U32_FIELD_COUNT],
    ) {
        let positioned = paragraph.positioned.committed();
        let context = PositionedSourceContext {
            styles: paragraph.styles.committed().resolved.segments(),
            clusters: paragraph.clusters.committed(),
        };
        let mut cursor =
            positioned.outlined_cursor(paragraph.clusters.committed(), &paragraph.boundary_shape);
        let mut f32_fields: [Vec<f32>; SEMANTIC_F32_FIELD_COUNT] =
            core::array::from_fn(|_| Vec::new());
        let mut u32_fields: [Vec<u32>; SEMANTIC_U32_FIELD_COUNT] =
            core::array::from_fn(|_| Vec::new());
        while let Some(mark) = cursor.next_mark().unwrap() {
            let occurrence = cursor.project(mark).unwrap();
            let projected = positioned
                .projected_occurrence_row(occurrence, mark.semantic_index, 0, context)
                .unwrap();
            for (field, values) in f32_fields.iter_mut().enumerate() {
                values.push(projected.f32(field).unwrap());
            }
            for (field, values) in u32_fields.iter_mut().enumerate() {
                values.push(projected.u32(field).unwrap());
            }
        }
        (f32_fields, u32_fields)
    }

    fn committed_semantic_rows(
        paragraph: &ParagraphState,
    ) -> Vec<super::super::positioning::PositionedSemanticGlyph> {
        let positioned = paragraph.positioned.committed();
        let mut cursor = positioned
            .occurrence_cursor(0, paragraph.clusters.committed(), &paragraph.boundary_shape)
            .unwrap();
        (0..positioned.occurrence_count())
            .map(|_| cursor.next_row().unwrap().unwrap().semantic)
            .collect()
    }

    fn committed_placed_semantic_rows(
        paragraph: &ParagraphState,
    ) -> Vec<super::super::positioning::SemanticGlyph> {
        let positioned = paragraph.positioned.committed();
        committed_semantic_rows(paragraph)
            .into_iter()
            .map(|row| positioned.placed_occurrence(row).unwrap())
            .collect()
    }

    fn utf16(value: &str) -> Vec<u16> {
        value.encode_utf16().collect()
    }

    #[derive(Clone, Copy)]
    struct CrossRegistryHandles {
        warm_font: u32,
        cold_font: u32,
        warm_binding: u32,
        cold_binding: u32,
    }

    fn assert_visible_shape_equal(warm: &ParagraphState, cold: &ParagraphState, context: &str) {
        assert_visible_shape_equal_with_registry_handles(warm, cold, context, None);
    }

    fn assert_visible_shape_equal_across_registries(
        warm: &ParagraphState,
        cold: &ParagraphState,
        context: &str,
        handles: CrossRegistryHandles,
    ) {
        assert_visible_shape_equal_with_registry_handles(warm, cold, context, Some(handles));
    }

    fn assert_visible_shape_equal_with_registry_handles(
        warm: &ParagraphState,
        cold: &ParagraphState,
        context: &str,
        registry_handles: Option<CrossRegistryHandles>,
    ) {
        let (warm_shape, cold_shape) = (warm.shape.committed(), cold.shape.committed());
        assert_eq!(
            warm_shape.glyph_ids, cold_shape.glyph_ids,
            "{context}: glyph IDs"
        );
        assert_eq!(
            warm_shape.clusters, cold_shape.clusters,
            "{context}: shape clusters"
        );
        assert_eq!(
            warm_shape.x_advances, cold_shape.x_advances,
            "{context}: x advances"
        );
        assert_eq!(
            warm_shape.y_advances, cold_shape.y_advances,
            "{context}: y advances"
        );
        assert_eq!(
            warm_shape.x_offsets, cold_shape.x_offsets,
            "{context}: x offsets"
        );
        assert_eq!(
            warm_shape.y_offsets, cold_shape.y_offsets,
            "{context}: y offsets"
        );
        assert_eq!(
            warm_shape.glyph_flags, cold_shape.glyph_flags,
            "{context}: glyph flags"
        );
        let (warm_clusters, cold_clusters) = (warm.clusters.committed(), cold.clusters.committed());
        assert_eq!(
            warm_clusters.starts, cold_clusters.starts,
            "{context}: starts"
        );
        assert_eq!(warm_clusters.ends, cold_clusters.ends, "{context}: ends");
        assert_eq!(
            warm_clusters.advances, cold_clusters.advances,
            "{context}: advances"
        );
        assert_eq!(
            warm_clusters.flags, cold_clusters.flags,
            "{context}: cluster flags"
        );
        assert_eq!(
            warm_clusters.source_runs, cold_clusters.source_runs,
            "{context}: source runs"
        );
        assert_eq!(
            warm_clusters.glyph_ids, cold_clusters.glyph_ids,
            "{context}: cluster glyph IDs"
        );
        assert_eq!(
            warm_clusters.glyph_clusters, cold_clusters.glyph_clusters,
            "{context}: glyph clusters"
        );
        assert_eq!(
            warm_clusters.glyph_x_advances, cold_clusters.glyph_x_advances,
            "{context}: cluster x advances"
        );
        assert_eq!(
            warm_clusters.glyph_shape_flags, cold_clusters.glyph_shape_flags,
            "{context}: cluster shape flags"
        );
        let (warm_flow, cold_flow) = (warm.flow_layout.committed(), cold.flow_layout.committed());
        assert_eq!(warm_flow.lines, cold_flow.lines, "{context}: flow lines");
        assert_eq!(
            warm_flow.fragments, cold_flow.fragments,
            "{context}: flow fragments"
        );
        assert_eq!(
            warm_flow.drop_caps, cold_flow.drop_caps,
            "{context}: flow drop caps"
        );
        let warm_glyphs = committed_semantic_rows(warm);
        let cold_glyphs = committed_semantic_rows(cold);
        assert_eq!(
            warm_glyphs.len(),
            cold_glyphs.len(),
            "{context}: semantic glyph count"
        );
        for (warm_glyph, cold_glyph) in warm_glyphs.iter().zip(&cold_glyphs) {
            let (mut warm_glyph, mut cold_glyph) = (*warm_glyph, *cold_glyph);
            if let Some(handles) = registry_handles {
                assert_eq!(
                    warm_glyph.font_handle, handles.warm_font,
                    "{context}: warm shaping font"
                );
                assert_eq!(
                    cold_glyph.font_handle, handles.cold_font,
                    "{context}: cold shaping font"
                );
                warm_glyph.font_handle = 0;
                cold_glyph.font_handle = 0;
            }
            warm_glyph.stable_id = 0;
            warm_glyph.placement_segment = 0;
            cold_glyph.stable_id = 0;
            cold_glyph.placement_segment = 0;
            assert_eq!(
                warm_glyph, cold_glyph,
                "{context}: positioned semantic source"
            );
        }
        let warm_context = PositionedSourceContext {
            styles: warm.styles.committed().resolved.segments(),
            clusters: warm_clusters,
        };
        let cold_context = PositionedSourceContext {
            styles: cold.styles.committed().resolved.segments(),
            clusters: cold_clusters,
        };
        let mut warm_cursor = warm
            .positioned
            .committed()
            .outlined_cursor(warm_clusters, &warm.boundary_shape);
        let mut cold_cursor = cold
            .positioned
            .committed()
            .outlined_cursor(cold_clusters, &cold.boundary_shape);
        loop {
            let Some(warm_mark) = warm_cursor.next_mark().unwrap() else {
                assert!(
                    cold_cursor.next_mark().unwrap().is_none(),
                    "{context}: outlined count"
                );
                break;
            };
            let cold_mark = cold_cursor.next_mark().unwrap().expect("cold outlined row");
            let mut warm_glyph = warm
                .positioned
                .committed()
                .projected_occurrence_row(
                    warm_cursor.project(warm_mark).unwrap(),
                    warm_mark.semantic_index,
                    0,
                    warm_context,
                )
                .unwrap()
                .glyph;
            let mut cold_glyph = cold
                .positioned
                .committed()
                .projected_occurrence_row(
                    cold_cursor.project(cold_mark).unwrap(),
                    cold_mark.semantic_index,
                    0,
                    cold_context,
                )
                .unwrap()
                .glyph;
            if let Some(handles) = registry_handles {
                assert_eq!(
                    warm_glyph.font_handle, handles.warm_font,
                    "{context}: warm render font"
                );
                assert_eq!(
                    cold_glyph.font_handle, handles.cold_font,
                    "{context}: cold render font"
                );
                assert_eq!(
                    warm_glyph.binding_handle, handles.warm_binding,
                    "{context}: warm render binding"
                );
                assert_eq!(
                    cold_glyph.binding_handle, handles.cold_binding,
                    "{context}: cold render binding"
                );
                warm_glyph.font_handle = 0;
                cold_glyph.font_handle = 0;
                warm_glyph.binding_handle = 0;
                cold_glyph.binding_handle = 0;
            }
            warm_glyph.stable_id = 0;
            warm_glyph.content_revision = 0;
            warm_glyph.placement_slot = 0;
            warm_glyph.semantic_glyph_index = 0;
            cold_glyph.stable_id = 0;
            cold_glyph.content_revision = 0;
            cold_glyph.placement_slot = 0;
            cold_glyph.semantic_glyph_index = 0;
            assert_eq!(warm_glyph, cold_glyph, "{context}: projected render glyph");
        }
    }

    fn assert_local_length_edits_match_cold(
        engine: &mut TextEngine,
        shaper: &mut ShaperRegistry,
        original: &str,
        first_revision: u32,
        styles_for_text: fn(u32) -> (Vec<u8>, u32),
        cold_engine: fn(&str) -> (TextEngine, ShaperRegistry),
    ) {
        let grown = original.replacen("charlie", "charliex", 1);
        for (index, value) in [grown.as_str(), original].into_iter().enumerate() {
            let revision = first_revision + index as u32;
            let previous_len = engine
                .planners
                .get(&4)
                .unwrap()
                .first_paragraph_state()
                .unwrap()
                .text
                .committed()
                .units
                .len();
            let units = utf16(value);
            let bytes = text_mutation_bytes(&[(0, previous_len as u32, units.as_slice())]);
            let (styles, style_count) = styles_for_text(units.len() as u32);
            let mut edit = update(revision, revision, revision);
            edit.limits.max_clusters = 256;
            edit.limits.max_lines = 256;
            edit.limits.max_output_bytes = 1 << 20;
            edit.text_mutations =
                parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
            edit.style_mutations =
                parse_style_mutations(&styles, ENGINE_UPDATE_REQUEST_HEADER_SIZE, style_count)
                    .unwrap();
            let prepared = engine
                .prepare_update_with_shaper(shaper, edit, revision + 1)
                .unwrap();
            engine.commit_update(prepared).unwrap();
            let (cold, _) = cold_engine(value);
            assert_visible_shape_equal(
                engine
                    .planners
                    .get(&4)
                    .unwrap()
                    .first_paragraph_state()
                    .unwrap(),
                cold.planners
                    .get(&4)
                    .unwrap()
                    .first_paragraph_state()
                    .unwrap(),
                "retained insertion/deletion",
            );
        }
    }

    fn shaped_engine(text: &str) -> (TextEngine, ShaperRegistry) {
        const FONT: &[u8] = include_bytes!(
            "../../../../../../benches/fixtures/fonts/dot-gothic-16/DotGothic16-Regular.ttf"
        );
        shaped_engine_with_font(text, FONT, 9_362)
    }

    fn shaped_inter_engine(text: &str) -> (TextEngine, ShaperRegistry) {
        const FONT: &[u8] =
            include_bytes!("../../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
        shaped_engine_with_font(text, FONT, 2_937)
    }

    fn shaped_rtl_engine(text: &str) -> (TextEngine, ShaperRegistry) {
        const FONT: &[u8] = include_bytes!(
            "../../../../../../benches/fixtures/fonts/dot-gothic-16/DotGothic16-Regular.ttf"
        );
        let styles = override_style_bytes_for_text(
            7,
            u32::try_from(text.encode_utf16().count()).unwrap(),
            DIRECTION_RTL,
        );
        shaped_engine_with_font_and_styles(text, FONT, 9_362, &styles, 2)
    }

    fn shaped_engine_with_font(
        text: &str,
        font: &[u8],
        glyph_count: u32,
    ) -> (TextEngine, ShaperRegistry) {
        let styles = root_style_bytes_for_text(7, text.encode_utf16().count() as u32);
        shaped_engine_with_font_and_styles(text, font, glyph_count, &styles, 1)
    }

    fn shaped_engine_with_font_and_styles(
        text: &str,
        font: &[u8],
        glyph_count: u32,
        style_bytes: &[u8],
        style_count: u32,
    ) -> (TextEngine, ShaperRegistry) {
        shaped_engine_with_font_styles_and_geometry(
            text,
            font,
            glyph_count,
            style_bytes,
            style_count,
            None,
        )
    }

    fn shaped_engine_with_font_styles_and_geometry(
        text: &str,
        font: &[u8],
        glyph_count: u32,
        style_bytes: &[u8],
        style_count: u32,
        geometry: Option<(&[u8], u32)>,
    ) -> (TextEngine, ShaperRegistry) {
        shaped_engine_with_font_styles_geometry_and_extents(
            text,
            font,
            glyph_count,
            style_bytes,
            style_count,
            geometry,
            false,
        )
    }

    fn shaped_outlined_engine(text: &str) -> (TextEngine, ShaperRegistry) {
        shaped_outlined_engine_with_draw_transform(text, true)
    }

    fn shaped_outlined_engine_with_styles_geometry(
        text: &str,
        styles: &[u8],
        geometry: &[u8],
    ) -> (TextEngine, ShaperRegistry) {
        shaped_outlined_engine_with_styles_geometry_and_draw_transform(text, styles, geometry, true)
    }

    fn shaped_engine_with_font_styles_geometry_and_extents(
        text: &str,
        font: &[u8],
        glyph_count: u32,
        style_bytes: &[u8],
        style_count: u32,
        geometry: Option<(&[u8], u32)>,
        outlined: bool,
    ) -> (TextEngine, ShaperRegistry) {
        shaped_engine_with_font_styles_geometry_extents_and_draw_transform(
            text,
            font,
            glyph_count,
            style_bytes,
            style_count,
            geometry,
            outlined,
            true,
        )
    }

    fn shaped_outlined_engine_with_draw_transform(
        text: &str,
        split_transform: bool,
    ) -> (TextEngine, ShaperRegistry) {
        let styles = root_style_bytes_for_text(7, text.encode_utf16().count() as u32);
        shaped_outlined_engine_with_styles_geometry_and_draw_transform(
            text,
            &styles,
            &root_geometry_bytes(),
            split_transform,
        )
    }

    fn shaped_outlined_engine_with_styles_geometry_and_draw_transform(
        text: &str,
        styles: &[u8],
        geometry: &[u8],
        split_transform: bool,
    ) -> (TextEngine, ShaperRegistry) {
        const FONT: &[u8] = include_bytes!(
            "../../../../../../benches/fixtures/fonts/dot-gothic-16/DotGothic16-Regular.ttf"
        );
        shaped_engine_with_font_styles_geometry_extents_and_draw_transform(
            text,
            FONT,
            9_362,
            styles,
            1,
            Some((geometry, 0)),
            true,
            split_transform,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn shaped_engine_with_font_styles_geometry_extents_and_draw_transform(
        text: &str,
        font: &[u8],
        glyph_count: u32,
        style_bytes: &[u8],
        style_count: u32,
        geometry: Option<(&[u8], u32)>,
        outlined: bool,
        split_transform: bool,
    ) -> (TextEngine, ShaperRegistry) {
        let mut shaper = ShaperRegistry::default();
        let mut extents = vec![0; glyph_count as usize * 8];
        let mut availability = vec![0; (glyph_count as usize).div_ceil(8)];
        if outlined {
            // Controlled registration data for the authentic shaping font, not baked goldens:
            // every valid nonmissing glyph ID has a small rectangle and an available resource.
            for glyph in 1..glyph_count as usize {
                availability[glyph >> 3] |= 1 << (glyph & 7);
                extents[glyph * 8 + 4..glyph * 8 + 6].copy_from_slice(&500_i16.to_le_bytes());
                extents[glyph * 8 + 6..glyph * 8 + 8].copy_from_slice(&1_000_i16.to_le_bytes());
            }
        }
        assert_eq!(
            shaper.register_font(1, font, &extents, &availability, 0, 0),
            0
        );
        let mut engine = TextEngine::default();
        let mut codec = validated_codec(TechniqueId(1));
        if outlined {
            // Preserve the existing program while admitting the broad root in one buffer.
            let mut capability_sets = codec.capability_sets().to_vec();
            for capabilities in &mut capability_sets {
                capabilities.max_buffer_bytes = 1 << 20;
            }
            codec = ValidatedCodec::new(CodecDescriptor {
                capability_sets,
                programs: codec.programs().to_vec(),
            })
            .unwrap();
        }
        if !split_transform {
            let capability_sets = codec.capability_sets().to_vec();
            let mut programs = codec.programs().to_vec();
            for program in &mut programs {
                program.draw_key_mask &= !crate::engine::codec::BATCH_TRANSFORM;
            }
            codec = ValidatedCodec::new(CodecDescriptor {
                capability_sets,
                programs,
            })
            .unwrap();
        }
        engine.register_codec(9, codec).unwrap();
        engine
            .register_font_binding(42, 1, glyph_count, render_binding(glyph_count, 1))
            .unwrap();
        engine.register_font_stack(7, &[42]).unwrap();
        engine.create_root(4).unwrap();
        engine
            .reserve_root_text(4, u32::try_from(text.encode_utf16().count()).unwrap())
            .unwrap();
        // Legacy shaped_engine fixtures inspect General's private Cluster/Flow/Positioned
        // arenas directly. Keep that fixture an explicit General oracle; the Inline tests
        // below build their own production-admitted owner and compare public output.
        engine
            .planners
            .get_mut(&4)
            .unwrap()
            .spare_paragraph
            .as_mut()
            .unwrap()
            .disable_inline = true;

        let units = utf16(text);
        let text_bytes = text_mutation_bytes(&[(0, 0, &units)]);
        let mut initial = update(0, 0, 0);
        initial.limits.max_clusters = u32::try_from(units.len()).unwrap().max(256);
        initial.limits.max_lines = u32::try_from(units.len()).unwrap().max(256);
        initial.limits.max_output_bytes = 1 << 20;
        if geometry.is_some_and(|(_, exclusion_count)| exclusion_count != 0) {
            initial.limits.max_slots_per_band = 4;
        }
        initial.text_mutations =
            parse_text_mutations(&text_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        initial.style_mutations =
            parse_style_mutations(style_bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, style_count)
                .unwrap();
        if let Some((geometry_bytes, exclusion_count)) = geometry {
            initial.geometry = parse_root_geometry_with_exclusions(
                geometry_bytes,
                exclusion_count,
                initial.limits,
            );
        }
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, initial, 1)
            .unwrap();
        engine.commit_update(prepared).unwrap();
        (engine, shaper)
    }

    fn validated_codec(technique: TechniqueId) -> ValidatedCodec {
        validated_codec_with_input(technique, 0)
    }

    fn validated_paint_codec(technique: TechniqueId) -> ValidatedCodec {
        // The paint fixture changes blue while preserving red and green.
        validated_codec_with_input(technique, super::super::frame::SEMANTIC_F32_FOREGROUND_BLUE)
    }

    fn validated_paint_and_instance_codec(technique: TechniqueId) -> ValidatedCodec {
        let base = validated_paint_codec(technique);
        let mut capability_sets = base.capability_sets().to_vec();
        for capability in &mut capability_sets {
            capability.max_buffers_per_draw = 2;
        }
        let mut programs = base.programs().to_vec();
        let program = &mut programs[0];
        program.storage_key_mask |= crate::engine::codec::BATCH_MATERIAL;
        program.draw_key_mask &= !crate::engine::codec::BATCH_TRANSFORM;
        program.u32_input_count = 4;
        program.inputs.extend([
            crate::engine::codec::InputSource::semantic(
                super::super::frame::SEMANTIC_U32_REGION_ID,
            ),
            crate::engine::codec::InputSource::semantic(
                super::super::frame::SEMANTIC_U32_FLOW_THREAD_ID,
            ),
            crate::engine::codec::InputSource::semantic(
                super::super::frame::SEMANTIC_U32_TRANSFORM_INDEX,
            ),
            crate::engine::codec::InputSource::semantic(
                super::super::frame::SEMANTIC_U32_OUTLINE_RGBA,
            ),
        ]);
        program.buffers.push(BufferSchema::packed(
            BufferId(2),
            ScalarType::U32,
            4,
            BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
            1,
        ));
        for field in 0..4 {
            program
                .operations
                .push(Operation::LoadU32 { target: 1, field });
            program.operations.push(Operation::StoreU32 {
                source: 1,
                buffer: BufferId(2),
                lane: field,
            });
        }
        ValidatedCodec::new(CodecDescriptor {
            capability_sets,
            programs,
        })
        .unwrap()
    }

    fn validated_codec_with_input(technique: TechniqueId, semantic_field: u8) -> ValidatedCodec {
        ValidatedCodec::new(CodecDescriptor {
            capability_sets: vec![
                CapabilitySet {
                    id: CapabilitySetId(1),
                    flags: CAP_ORDERED_DIRECT,
                    max_buffer_bytes: 1024,
                    update_alignment: 4,
                    coalesce_gap_bytes: 0,
                    range_call_penalty_bytes: 0,
                    max_buffers_per_draw: 1,
                    max_resources_per_draw: 1,
                    max_indirect_draws: 0,
                    fragmentation_budget: 1,
                    whole_buffer_threshold_basis_points: 10_000,
                },
                CapabilitySet {
                    id: CapabilitySetId(2),
                    flags: CAP_ORDERED_DIRECT,
                    max_buffer_bytes: 1024,
                    update_alignment: 4,
                    coalesce_gap_bytes: 0,
                    range_call_penalty_bytes: 0,
                    max_buffers_per_draw: 1,
                    max_resources_per_draw: 1,
                    max_indirect_draws: 0,
                    fragmentation_budget: 1,
                    whole_buffer_threshold_basis_points: 10_000,
                },
            ],
            programs: vec![ProgramDescriptor {
                primitive_kind: 1,
                technique,
                variant: 0,
                id: ProgramId(1),
                capability_set: CapabilitySetId(0),
                resource_kind_mask: 1,
                semantic_view_mask: 0,
                storage_key_mask: BATCH_TECHNIQUE
                    | BATCH_PROGRAM
                    | BATCH_RESOURCE
                    | crate::engine::codec::BATCH_DEPTH,
                draw_key_mask: BATCH_TECHNIQUE
                    | BATCH_PROGRAM
                    | BATCH_RESOURCE
                    | crate::engine::codec::BATCH_DEPTH
                    | BATCH_ORDER
                    | crate::engine::codec::BATCH_TRANSFORM,
                f32_input_count: 1,
                u32_input_count: 0,
                inputs: vec![crate::engine::codec::InputSource::semantic(semantic_field)],
                capabilities: ProgramCapabilities::default(),
                buffers: vec![BufferSchema::packed(
                    BufferId(1),
                    ScalarType::F32,
                    1,
                    BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
                    1,
                )],
                operations: vec![
                    Operation::LoadF32 {
                        target: 0,
                        field: 0,
                    },
                    Operation::StoreF32 {
                        source: 0,
                        buffer: BufferId(1),
                        lane: 0,
                    },
                ],
            }],
        })
        .unwrap()
    }

    fn render_binding(glyph_count: u32, technique: u32) -> FontRenderBinding {
        FontRenderBinding::new(
            TechniqueId(technique),
            0,
            glyph_count,
            vec![FontStrike { ppem: 0 }],
            vec![FontResource {
                id: 1,
                generation: 1,
                kind: 1,
                reference: 0,
            }],
            (0..glyph_count)
                .map(|glyph| {
                    if glyph == 0 {
                        MISSING_RESOURCE_INDEX
                    } else {
                        0
                    }
                })
                .collect(),
            FieldTable::new(glyph_count, 0, vec![]).unwrap(),
            FieldTable::new(glyph_count, 0, vec![]).unwrap(),
            FieldTable::new(glyph_count, 0, vec![]).unwrap(),
            FieldTable::new(glyph_count, 0, vec![]).unwrap(),
            FieldTable::new(1, 0, vec![]).unwrap(),
            FieldTable::new(1, 0, vec![]).unwrap(),
        )
        .unwrap()
    }

    fn update(
        expected_engine_revision: u32,
        consumed_revision: u32,
        acknowledged_publication_generation: u32,
    ) -> UpdateRequest<'static> {
        UpdateRequest {
            root_id: 4,
            expected_engine_revision,
            consumed_revision,
            acknowledged_publication_generation,
            codec_handle: 9,
            capability_set: 1,
            semantic_view_mask: 0,
            compositing_independent: false,
            publish_bindings: false,
            limits: super::super::frame::UpdateLimits {
                max_paragraphs: 1,
                max_clusters: 1,
                max_lines: 1,
                max_regions: 1,
                max_exclusions: 1,
                max_inline_objects: 1,
                max_slots_per_band: 1,
                max_output_bytes: 128,
            },
            paragraph_mutations: super::super::semantic_wire::ParagraphMutationBatch::empty(),
            paragraph_order_mutations:
                super::super::semantic_wire::ParagraphOrderMutationBatch::empty(),
            text_mutations: super::super::semantic_wire::TextMutationBatch::empty(),
            style_mutations: super::super::semantic_wire::StyleMutationBatch::empty(),
            geometry: super::super::semantic_wire::GeometryBatch::empty(),
        }
    }

    fn root_style_bytes(font_stack_handle: u32) -> Vec<u8> {
        root_style_bytes_inner(font_stack_handle, None)
    }

    fn root_style_bytes_for_text(font_stack_handle: u32, text_end: u32) -> Vec<u8> {
        let mut bytes = root_style_bytes(font_stack_handle);
        write_u32(
            &mut bytes,
            ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize + abi::ENGINE_STYLE_MUTATION_TEXT_END,
            text_end,
        );
        bytes
    }

    fn decorated_root_style_bytes_for_text(font_stack_handle: u32, text_end: u32) -> Vec<u8> {
        let mut bytes = root_style_bytes_for_text(font_stack_handle, text_end);
        let record = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_FIELD_MASK,
            STYLE_FIELD_FONT_STACK
                | STYLE_FIELD_FONT_SIZE
                | STYLE_FIELD_LINE_HEIGHT
                | STYLE_FIELD_RASTER_PIXEL_RATIO
                | STYLE_FIELD_DECORATION,
        );
        bytes[record + abi::ENGINE_STYLE_MUTATION_DECORATION_STYLE] = DECORATION_SOLID;
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_DECORATION_FLAGS,
            DECORATION_UNDERLINE,
        );
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_DECORATION_RGBA,
            u32::MAX,
        );
        write_f32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_DECORATION_THICKNESS,
            1.0,
        );
        bytes
    }

    fn root_style_bytes_with_direction(font_stack_handle: u32, direction: u8) -> Vec<u8> {
        root_style_bytes_inner(font_stack_handle, Some(direction))
    }

    fn override_style_bytes_for_text(
        font_stack_handle: u32,
        text_end: u32,
        direction: u8,
    ) -> Vec<u8> {
        let root = root_style_bytes_for_text(font_stack_handle, text_end);
        let header = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let record_size = abi::ENGINE_STYLE_MUTATION_RECORD_SIZE as usize;
        let mut bytes = vec![0; header + record_size * 2];
        bytes[header..header + record_size].copy_from_slice(&root[header..]);
        let record = header + record_size;
        bytes[record + abi::ENGINE_STYLE_MUTATION_OPCODE] = STYLE_MUTATION_UPSERT;
        write_u32(&mut bytes, record + abi::ENGINE_STYLE_MUTATION_STYLE_ID, 2);
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_CASCADE_ORDER,
            1,
        );
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_PARAGRAPH_ID,
            1,
        );
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_FIELD_MASK,
            STYLE_FIELD_DIRECTION,
        );
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_TEXT_END,
            text_end,
        );
        bytes[record + abi::ENGINE_STYLE_MUTATION_DIRECTION] = direction;
        bytes
    }

    fn root_style_bytes_inner(font_stack_handle: u32, direction: Option<u8>) -> Vec<u8> {
        let record = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let mut bytes = vec![0; record + abi::ENGINE_STYLE_MUTATION_RECORD_SIZE as usize];
        bytes[record + abi::ENGINE_STYLE_MUTATION_OPCODE] = STYLE_MUTATION_UPSERT;
        bytes[record + abi::ENGINE_STYLE_MUTATION_FLAGS] = STYLE_FLAG_ROOT;
        write_u32(&mut bytes, record + abi::ENGINE_STYLE_MUTATION_STYLE_ID, 1);
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_PARAGRAPH_ID,
            1,
        );
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_FIELD_MASK,
            STYLE_FIELD_FONT_STACK
                | STYLE_FIELD_FONT_SIZE
                | STYLE_FIELD_LINE_HEIGHT
                | STYLE_FIELD_RASTER_PIXEL_RATIO
                | direction.map_or(0, |_| STYLE_FIELD_DIRECTION),
        );
        write_u32(&mut bytes, record + abi::ENGINE_STYLE_MUTATION_TEXT_END, 4);
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_FONT_STACK_HANDLE,
            font_stack_handle,
        );
        write_f32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_FONT_SIZE,
            16.0,
        );
        write_f32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_LINE_HEIGHT,
            1.2,
        );
        write_f32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_RASTER_PIXEL_RATIO,
            1.0,
        );
        if let Some(direction) = direction {
            bytes[record + abi::ENGINE_STYLE_MUTATION_DIRECTION] = direction;
        }
        bytes
    }

    fn write_f32(bytes: &mut [u8], offset: usize, value: f32) {
        write_u32(bytes, offset, value.to_bits());
    }

    fn remove_style_bytes(style_id: u32) -> Vec<u8> {
        let record = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let mut bytes = vec![0; record + abi::ENGINE_STYLE_MUTATION_RECORD_SIZE as usize];
        bytes[record + abi::ENGINE_STYLE_MUTATION_OPCODE] = STYLE_MUTATION_REMOVE;
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_STYLE_ID,
            style_id,
        );
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_PARAGRAPH_ID,
            1,
        );
        bytes
    }

    fn paragraph_mutation_bytes(records: &[(u8, u32, u32)]) -> Vec<u8> {
        let record_offset = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let mut bytes =
            vec![
                0;
                record_offset + records.len() * abi::ENGINE_PARAGRAPH_MUTATION_RECORD_SIZE as usize
            ];
        for (index, &(opcode, paragraph_id, order)) in records.iter().enumerate() {
            let start = record_offset + index * abi::ENGINE_PARAGRAPH_MUTATION_RECORD_SIZE as usize;
            let record =
                &mut bytes[start..start + abi::ENGINE_PARAGRAPH_MUTATION_RECORD_SIZE as usize];
            record[abi::ENGINE_PARAGRAPH_MUTATION_OPCODE] = opcode;
            write_u32(
                record,
                abi::ENGINE_PARAGRAPH_MUTATION_PARAGRAPH_ID,
                paragraph_id,
            );
            write_u32(record, abi::ENGINE_PARAGRAPH_MUTATION_ORDER, order);
        }
        bytes
    }

    fn paragraph_order_mutation_bytes(records: &[(u32, u32, f64)]) -> Vec<u8> {
        let record_offset = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let mut bytes = vec![
            0;
            record_offset
                + records.len()
                    * abi::ENGINE_PARAGRAPH_ORDER_MUTATION_RECORD_SIZE as usize
        ];
        for (index, &(paragraph_id, scope, rank)) in records.iter().enumerate() {
            let start =
                record_offset + index * abi::ENGINE_PARAGRAPH_ORDER_MUTATION_RECORD_SIZE as usize;
            let record = &mut bytes
                [start..start + abi::ENGINE_PARAGRAPH_ORDER_MUTATION_RECORD_SIZE as usize];
            write_u32(
                record,
                abi::ENGINE_PARAGRAPH_ORDER_MUTATION_PARAGRAPH_ID,
                paragraph_id,
            );
            write_u32(
                record,
                abi::ENGINE_PARAGRAPH_ORDER_MUTATION_ORDER_SCOPE,
                scope,
            );
            record[abi::ENGINE_PARAGRAPH_ORDER_MUTATION_ORDER_RANK
                ..abi::ENGINE_PARAGRAPH_ORDER_MUTATION_ORDER_RANK + 8]
                .copy_from_slice(&rank.to_le_bytes());
        }
        bytes
    }

    fn paragraph_text_mutation_bytes(records: &[(u32, u32, u32, &[u16])]) -> Vec<u8> {
        let record_offset = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let records_length = records.len() * ENGINE_TEXT_MUTATION_RECORD_SIZE as usize;
        let payload_length = records
            .iter()
            .map(|(_, _, _, insert)| insert.len() * 2)
            .sum::<usize>();
        let mut bytes = vec![0; record_offset + records_length + payload_length];
        let mut payload_offset = record_offset + records_length;
        for (index, &(paragraph_id, text_start, delete_count, insert)) in records.iter().enumerate()
        {
            let start = record_offset + index * ENGINE_TEXT_MUTATION_RECORD_SIZE as usize;
            let record = &mut bytes[start..start + ENGINE_TEXT_MUTATION_RECORD_SIZE as usize];
            record[ENGINE_TEXT_MUTATION_OPCODE] = TEXT_MUTATION_REPLACE_UTF16;
            record[ENGINE_TEXT_MUTATION_ENCODING] = TEXT_ENCODING_UTF16_LE;
            write_u32(record, ENGINE_TEXT_MUTATION_PARAGRAPH_ID, paragraph_id);
            write_u32(record, ENGINE_TEXT_MUTATION_TEXT_START, text_start);
            write_u32(record, ENGINE_TEXT_MUTATION_DELETE_COUNT, delete_count);
            if !insert.is_empty() {
                write_u32(
                    record,
                    ENGINE_TEXT_MUTATION_INSERT_OFFSET,
                    u32::try_from(payload_offset).unwrap(),
                );
                write_u32(
                    record,
                    ENGINE_TEXT_MUTATION_INSERT_COUNT,
                    u32::try_from(insert.len()).unwrap(),
                );
                for &unit in insert {
                    bytes[payload_offset..payload_offset + 2].copy_from_slice(&unit.to_le_bytes());
                    payload_offset += 2;
                }
            }
        }
        bytes
    }

    fn paragraph_root_style_bytes(records: &[(u32, u32)]) -> Vec<u8> {
        let record_offset = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let stride = abi::ENGINE_STYLE_MUTATION_RECORD_SIZE as usize;
        let mut bytes = vec![0; record_offset + records.len() * stride];
        for (index, &(paragraph_id, material_id)) in records.iter().enumerate() {
            let start = record_offset + index * stride;
            let record = &mut bytes[start..start + stride];
            record[abi::ENGINE_STYLE_MUTATION_OPCODE] = STYLE_MUTATION_UPSERT;
            record[abi::ENGINE_STYLE_MUTATION_FLAGS] = STYLE_FLAG_ROOT;
            write_u32(record, abi::ENGINE_STYLE_MUTATION_STYLE_ID, 1);
            write_u32(
                record,
                abi::ENGINE_STYLE_MUTATION_PARAGRAPH_ID,
                paragraph_id,
            );
            write_u32(
                record,
                abi::ENGINE_STYLE_MUTATION_FIELD_MASK,
                STYLE_FIELD_FONT_STACK
                    | STYLE_FIELD_MATERIAL
                    | STYLE_FIELD_FONT_SIZE
                    | STYLE_FIELD_LINE_HEIGHT
                    | STYLE_FIELD_RASTER_PIXEL_RATIO,
            );
            write_u32(record, abi::ENGINE_STYLE_MUTATION_TEXT_END, 1);
            write_u32(record, abi::ENGINE_STYLE_MUTATION_FONT_STACK_HANDLE, 7);
            write_u32(record, abi::ENGINE_STYLE_MUTATION_MATERIAL_ID, material_id);
            write_f32(record, abi::ENGINE_STYLE_MUTATION_FONT_SIZE, 16.0);
            write_f32(record, abi::ENGINE_STYLE_MUTATION_LINE_HEIGHT, 1.2);
            write_f32(record, abi::ENGINE_STYLE_MUTATION_RASTER_PIXEL_RATIO, 1.0);
        }
        bytes
    }

    fn paragraph_root_style_with_foreground(foreground_rgba: u32) -> Vec<u8> {
        let mut bytes = paragraph_root_style_bytes(&[(1, 1)]);
        let record = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_FIELD_MASK,
            STYLE_FIELD_FONT_STACK
                | STYLE_FIELD_MATERIAL
                | STYLE_FIELD_FONT_SIZE
                | STYLE_FIELD_LINE_HEIGHT
                | STYLE_FIELD_RASTER_PIXEL_RATIO
                | STYLE_FIELD_FOREGROUND,
        );
        write_u32(
            &mut bytes,
            record + abi::ENGINE_STYLE_MUTATION_FOREGROUND_RGBA,
            foreground_rgba,
        );
        bytes
    }

    fn root_geometry_bytes() -> Vec<u8> {
        let constraint = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let region = constraint + abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        let mut bytes = vec![0; region + abi::ENGINE_REGION_RECORD_SIZE as usize];
        write_u32(
            &mut bytes,
            constraint + abi::ENGINE_CONSTRAINT_PARAGRAPH_ID,
            1,
        );
        write_u32(
            &mut bytes,
            constraint + abi::ENGINE_CONSTRAINT_FLOW_THREAD_ID,
            1,
        );
        for field in [
            abi::ENGINE_CONSTRAINT_WIDTH,
            abi::ENGINE_CONSTRAINT_HEIGHT,
            abi::ENGINE_CONSTRAINT_VIEWPORT_BLOCK_END,
        ] {
            write_f32(&mut bytes, constraint + field, 100.0);
        }
        write_u32(&mut bytes, constraint + abi::ENGINE_CONSTRAINT_MAX_LINES, 1);
        bytes[constraint + abi::ENGINE_CONSTRAINT_REGION_COUNT
            ..constraint + abi::ENGINE_CONSTRAINT_REGION_COUNT + 2]
            .copy_from_slice(&1_u16.to_le_bytes());
        bytes[constraint + abi::ENGINE_CONSTRAINT_WIDTH_MODE] = AXIS_EXACT;
        bytes[constraint + abi::ENGINE_CONSTRAINT_HEIGHT_MODE] = AXIS_EXACT;
        bytes[constraint + abi::ENGINE_CONSTRAINT_WRAP] = WRAP_WORD;
        bytes[constraint + abi::ENGINE_CONSTRAINT_ALIGN] = ALIGN_START;
        bytes[constraint + abi::ENGINE_CONSTRAINT_OVERFLOW] = OVERFLOW_CLIP;
        bytes[constraint + abi::ENGINE_CONSTRAINT_BLOCK_ALIGN] = BLOCK_ALIGN_START;
        bytes[constraint + abi::ENGINE_CONSTRAINT_LAST_LINE] = LAST_LINE_AUTO;

        write_u32(&mut bytes, region + abi::ENGINE_REGION_ID, 1);
        write_u32(&mut bytes, region + abi::ENGINE_REGION_GEOMETRY_REVISION, 1);
        write_u32(&mut bytes, region + abi::ENGINE_REGION_TRANSFORM_INDEX, 1);
        bytes[region + abi::ENGINE_REGION_SHAPE] = SHAPE_RECTANGLE;
        bytes[region + abi::ENGINE_REGION_WRITING_MODE] = WRITING_HORIZONTAL_TB;
        bytes[region + abi::ENGINE_REGION_TEXT_ORIENTATION] = ORIENTATION_MIXED;
        for field in [
            abi::ENGINE_REGION_INLINE_END,
            abi::ENGINE_REGION_BLOCK_END,
            abi::ENGINE_REGION_CLIP_INLINE_END,
            abi::ENGINE_REGION_CLIP_BLOCK_END,
        ] {
            write_f32(&mut bytes, region + field, 100.0);
        }
        bytes
    }

    fn geometry_with_constraint_owners(owners: &[u32]) -> Vec<u8> {
        let template = root_geometry_bytes();
        let header = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let constraint_stride = abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        let region_stride = abi::ENGINE_REGION_RECORD_SIZE as usize;
        let region_template = header + constraint_stride;
        let regions_offset = header + owners.len() * constraint_stride;
        let mut bytes = vec![0; regions_offset + region_stride];
        for (index, &owner) in owners.iter().enumerate() {
            let start = header + index * constraint_stride;
            bytes[start..start + constraint_stride]
                .copy_from_slice(&template[header..header + constraint_stride]);
            write_u32(
                &mut bytes,
                start + abi::ENGINE_CONSTRAINT_PARAGRAPH_ID,
                owner,
            );
        }
        bytes[regions_offset..regions_offset + region_stride]
            .copy_from_slice(&template[region_template..region_template + region_stride]);
        bytes
    }

    fn geometry_with_inline_object_owners(owners: &[u32]) -> Vec<u8> {
        let header = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let stride = abi::ENGINE_INLINE_OBJECT_RECORD_SIZE as usize;
        let mut bytes = vec![0; header + owners.len() * stride];
        for (index, &owner) in owners.iter().enumerate() {
            let start = header + index * stride;
            write_u32(
                &mut bytes,
                start + abi::ENGINE_INLINE_OBJECT_PARAGRAPH_ID,
                owner,
            );
            bytes[start + abi::ENGINE_INLINE_OBJECT_BASELINE_ALIGNMENT] = 1;
        }
        bytes
    }

    fn parse_test_geometry(
        bytes: &[u8],
        constraint_count: u32,
        inline_object_count: u32,
        limits: super::super::frame::UpdateLimits,
    ) -> super::super::semantic_wire::GeometryBatch<'_> {
        let header = ENGINE_UPDATE_REQUEST_HEADER_SIZE;
        let constraints_length = constraint_count * abi::ENGINE_CONSTRAINT_RECORD_SIZE;
        let regions_offset = if constraint_count == 0 {
            0
        } else {
            header + constraints_length
        };
        let inline_objects_offset = if inline_object_count == 0 {
            0
        } else {
            header + constraints_length
        };
        parse_geometry(
            bytes,
            if constraint_count == 0 { 0 } else { header },
            constraint_count,
            regions_offset,
            u32::from(constraint_count != 0),
            0,
            0,
            inline_objects_offset,
            inline_object_count,
            limits,
        )
        .unwrap()
    }

    fn multiline_root_geometry_bytes() -> Vec<u8> {
        let mut bytes = root_geometry_bytes();
        let constraint = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let region = constraint + abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        write_u32(&mut bytes, constraint + abi::ENGINE_CONSTRAINT_MAX_LINES, 0);
        for field in [
            abi::ENGINE_CONSTRAINT_HEIGHT,
            abi::ENGINE_CONSTRAINT_VIEWPORT_BLOCK_END,
        ] {
            write_f32(&mut bytes, constraint + field, 20_000.0);
        }
        for field in [
            abi::ENGINE_REGION_BLOCK_END,
            abi::ENGINE_REGION_CLIP_BLOCK_END,
        ] {
            write_f32(&mut bytes, region + field, 20_000.0);
        }
        bytes
    }

    fn drop_cap_exclusion_geometry_bytes(block_start: f32, revision: u32) -> Vec<u8> {
        let constraint = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let region = constraint + abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        let exclusion = region + abi::ENGINE_REGION_RECORD_SIZE as usize;
        let mut bytes = root_geometry_bytes();
        bytes.resize(exclusion + abi::ENGINE_EXCLUSION_RECORD_SIZE as usize, 0);
        for field in [
            abi::ENGINE_CONSTRAINT_HEIGHT,
            abi::ENGINE_CONSTRAINT_VIEWPORT_BLOCK_END,
        ] {
            write_f32(&mut bytes, constraint + field, 2_000.0);
        }
        write_u32(
            &mut bytes,
            constraint + abi::ENGINE_CONSTRAINT_MAX_LINES,
            256,
        );
        bytes[constraint + abi::ENGINE_CONSTRAINT_DROP_CAP_LINES] = 3;
        bytes[constraint + abi::ENGINE_CONSTRAINT_DROP_CAP_ALIGNMENT] = DROP_CAP_ALIGN_BASELINE;
        bytes[constraint + abi::ENGINE_CONSTRAINT_DROP_CAP_SIDE] = DROP_CAP_SIDE_INLINE_START;
        bytes[region + abi::ENGINE_REGION_EXCLUSION_COUNT
            ..region + abi::ENGINE_REGION_EXCLUSION_COUNT + 2]
            .copy_from_slice(&1_u16.to_le_bytes());
        for field in [
            abi::ENGINE_REGION_BLOCK_END,
            abi::ENGINE_REGION_CLIP_BLOCK_END,
        ] {
            write_f32(&mut bytes, region + field, 2_000.0);
        }

        write_u32(&mut bytes, exclusion + abi::ENGINE_EXCLUSION_ID, 2);
        write_u32(&mut bytes, exclusion + abi::ENGINE_EXCLUSION_REGION_ID, 1);
        write_u32(
            &mut bytes,
            exclusion + abi::ENGINE_EXCLUSION_GEOMETRY_REVISION,
            revision,
        );
        bytes[exclusion + abi::ENGINE_EXCLUSION_SHAPE] = SHAPE_RECTANGLE;
        bytes[exclusion + abi::ENGINE_EXCLUSION_WRAP_SIDE] = EXCLUSION_WRAP_BOTH;
        write_f32(
            &mut bytes,
            exclusion + abi::ENGINE_EXCLUSION_INLINE_START,
            20.0,
        );
        write_f32(
            &mut bytes,
            exclusion + abi::ENGINE_EXCLUSION_INLINE_END,
            60.0,
        );
        write_f32(
            &mut bytes,
            exclusion + abi::ENGINE_EXCLUSION_BLOCK_START,
            block_start,
        );
        write_f32(
            &mut bytes,
            exclusion + abi::ENGINE_EXCLUSION_BLOCK_END,
            block_start + 40.0,
        );
        bytes
    }

    fn parse_root_geometry(
        bytes: &[u8],
        limits: super::super::frame::UpdateLimits,
    ) -> super::super::semantic_wire::GeometryBatch<'_> {
        parse_root_geometry_with_exclusions(bytes, 0, limits)
    }

    fn parse_root_geometry_with_exclusions(
        bytes: &[u8],
        exclusion_count: u32,
        limits: super::super::frame::UpdateLimits,
    ) -> super::super::semantic_wire::GeometryBatch<'_> {
        let constraint = ENGINE_UPDATE_REQUEST_HEADER_SIZE;
        let region = constraint + abi::ENGINE_CONSTRAINT_RECORD_SIZE;
        let exclusions = if exclusion_count == 0 {
            0
        } else {
            region + abi::ENGINE_REGION_RECORD_SIZE
        };
        parse_geometry(
            bytes,
            constraint,
            1,
            region,
            1,
            exclusions,
            exclusion_count,
            0,
            0,
            limits,
        )
        .unwrap()
    }

    fn test_preflight_candidate(
        committed: &[u16],
        mutations: super::super::semantic_wire::TextMutationBatch<'_>,
    ) -> (PreflightTextCandidate, Vec<TextEdit>) {
        let mut candidate = PreflightTextCandidate::default();
        candidate.text.extend_from_slice(committed);
        for index in 0..mutations.len() {
            apply_text_mutation(
                &mut candidate.text,
                mutations.get(index).expect("test mutation exists"),
            )
            .expect("test mutation applies");
        }
        let mut edits = Vec::new();
        if let Some(reconciliation) = text_reconciliation(mutations, committed.len()) {
            collect_text_edits(committed, &candidate.text, reconciliation, &mut edits, 0).unwrap();
        }
        candidate.edit_end = edits.len();
        candidate.unicode.analyze(&candidate.text).unwrap();
        candidate.unicode_state = CandidateUnicode::Prepared;
        (candidate, edits)
    }

    fn text_mutation_bytes(records: &[(u32, u32, &[u16])]) -> Vec<u8> {
        let record_offset = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let records_length = records.len() * ENGINE_TEXT_MUTATION_RECORD_SIZE as usize;
        let payload_length = records
            .iter()
            .map(|(_, _, insert)| insert.len() * 2)
            .sum::<usize>();
        let mut bytes = vec![0; record_offset + records_length + payload_length];
        let mut payload_offset = record_offset + records_length;
        for (index, &(text_start, delete_count, insert)) in records.iter().enumerate() {
            let start = record_offset + index * ENGINE_TEXT_MUTATION_RECORD_SIZE as usize;
            let end = start + ENGINE_TEXT_MUTATION_RECORD_SIZE as usize;
            let record = &mut bytes[start..end];
            record[ENGINE_TEXT_MUTATION_OPCODE] = TEXT_MUTATION_REPLACE_UTF16;
            record[ENGINE_TEXT_MUTATION_ENCODING] = TEXT_ENCODING_UTF16_LE;
            write_u32(record, ENGINE_TEXT_MUTATION_PARAGRAPH_ID, 1);
            write_u32(record, ENGINE_TEXT_MUTATION_TEXT_START, text_start);
            write_u32(record, ENGINE_TEXT_MUTATION_DELETE_COUNT, delete_count);
            if !insert.is_empty() {
                write_u32(
                    record,
                    ENGINE_TEXT_MUTATION_INSERT_OFFSET,
                    u32::try_from(payload_offset).unwrap(),
                );
                write_u32(
                    record,
                    ENGINE_TEXT_MUTATION_INSERT_COUNT,
                    u32::try_from(insert.len()).unwrap(),
                );
                for &unit in insert {
                    bytes[payload_offset..payload_offset + 2].copy_from_slice(&unit.to_le_bytes());
                    payload_offset += 2;
                }
            }
        }
        bytes
    }

    const INLINE_F32_WIRE_FIELDS: usize =
        super::super::frame::SEMANTIC_F32_SHADOW_OFFSET_Y_EM as usize + 1;
    const INLINE_U32_WIRE_FIELDS: usize =
        super::super::frame::SEMANTIC_U32_PLACEMENT_SLOT as usize + 1;

    fn inline_complete_codec() -> ValidatedCodec {
        let base = validated_codec(TechniqueId(1));
        let mut capability_sets = base.capability_sets().to_vec();
        for set in &mut capability_sets {
            set.max_buffer_bytes = 1 << 20;
        }
        let mut programs = base.programs().to_vec();
        let program = &mut programs[0];
        program.f32_input_count = u8::try_from(INLINE_F32_WIRE_FIELDS).unwrap();
        program.u32_input_count = u8::try_from(INLINE_U32_WIRE_FIELDS).unwrap();
        program.inputs = (0..INLINE_F32_WIRE_FIELDS)
            .chain(0..INLINE_U32_WIRE_FIELDS)
            .map(|field| crate::engine::codec::InputSource::semantic(u8::try_from(field).unwrap()))
            .collect();
        // The original LoadF32/StoreF32 program remains the generic physical executor.
        // Declaring every field also makes the gather materialize IR-unused effect columns.
        ValidatedCodec::new(CodecDescriptor {
            capability_sets,
            programs,
        })
        .unwrap()
    }

    fn inline_or_general_inter(
        text: &str,
        force_general: bool,
        width: f32,
        effect: bool,
    ) -> (TextEngine, ShaperRegistry, Vec<u8>) {
        const INTER: &[u8] =
            include_bytes!("../../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
        const GLYPHS: u32 = 2_937;
        let mut shaper = ShaperRegistry::default();
        let mut extents = vec![0; GLYPHS as usize * 8];
        let mut availability = vec![0; (GLYPHS as usize).div_ceil(8)];
        for glyph in 1..GLYPHS as usize {
            availability[glyph >> 3] |= 1 << (glyph & 7);
            extents[glyph * 8 + 4..glyph * 8 + 6].copy_from_slice(&500_i16.to_le_bytes());
            extents[glyph * 8 + 6..glyph * 8 + 8].copy_from_slice(&1_000_i16.to_le_bytes());
        }
        let space_glyph = read_fonts::FontRef::new(INTER)
            .unwrap()
            .cmap()
            .unwrap()
            .map_codepoint(u32::from(' '))
            .unwrap()
            .to_u32() as usize;
        assert!(space_glyph > 0 && space_glyph < GLYPHS as usize);
        availability[space_glyph >> 3] &= !(1 << (space_glyph & 7));
        extents[space_glyph * 8..space_glyph * 8 + 8].fill(0);
        assert_eq!(
            shaper.register_font(1, INTER, &extents, &availability, 0, 0),
            0
        );
        let mut engine = TextEngine::default();
        engine.register_codec(9, inline_complete_codec()).unwrap();
        engine
            .register_font_binding(42, 1, GLYPHS, render_binding(GLYPHS, 1))
            .unwrap();
        engine.register_font_stack(7, &[42]).unwrap();
        engine.create_root(4).unwrap();
        engine.reserve_root_text(4, 64).unwrap();
        // The implicit first paragraph is installed from this spare during the first update.
        engine
            .planners
            .get_mut(&4)
            .unwrap()
            .spare_paragraph
            .as_mut()
            .unwrap()
            .disable_inline = force_general;

        let mut style = root_style_bytes_for_text(7, text.encode_utf16().count() as u32);
        if effect {
            let record = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
            let mask = u32::from_le_bytes(
                style[record + abi::ENGINE_STYLE_MUTATION_FIELD_MASK
                    ..record + abi::ENGINE_STYLE_MUTATION_FIELD_MASK + 4]
                    .try_into()
                    .unwrap(),
            );
            write_u32(
                &mut style,
                record + abi::ENGINE_STYLE_MUTATION_FIELD_MASK,
                mask | STYLE_FIELD_OUTLINE,
            );
            write_u32(
                &mut style,
                record + abi::ENGINE_STYLE_MUTATION_OUTLINE_RGBA,
                0xff22_3344,
            );
            write_f32(
                &mut style,
                record + abi::ENGINE_STYLE_MUTATION_OUTLINE_WIDTH,
                1.25,
            );
        }
        let mut geometry = root_geometry_bytes();
        let constraint = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let region = constraint + abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        write_f32(
            &mut geometry,
            constraint + abi::ENGINE_CONSTRAINT_WIDTH,
            width,
        );
        geometry[constraint + abi::ENGINE_CONSTRAINT_OVERFLOW] =
            super::super::frame::OVERFLOW_VISIBLE;
        for field in [
            abi::ENGINE_REGION_INLINE_END,
            abi::ENGINE_REGION_CLIP_INLINE_END,
        ] {
            write_f32(&mut geometry, region + field, width);
        }
        let units = utf16(text);
        let bytes = text_mutation_bytes(&[(0, 0, &units)]);
        let mut initial = update(0, 0, 0);
        initial.limits.max_clusters = 256;
        initial.limits.max_lines = 256;
        initial.limits.max_output_bytes = 1 << 20;
        initial.text_mutations =
            parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        initial.style_mutations =
            parse_style_mutations(&style, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
        initial.geometry = parse_root_geometry(&geometry, initial.limits);
        let prepared = engine
            .prepare_update_with_shaper(&mut shaper, initial, 1)
            .unwrap();
        engine.commit_update(prepared).unwrap();
        (engine, shaper, geometry)
    }

    fn assert_inline_owner(engine: &TextEngine, inline: bool) {
        let state = &engine.planners.get(&4).unwrap().paragraph(1).unwrap().state;
        assert_eq!(
            matches!(state.prepared_layout.committed(), PreparedLayout::Inline(_)),
            inline
        );
    }

    fn inline_measurement_and_glyphs(
        engine: &mut TextEngine,
        shaper: &mut ShaperRegistry,
    ) -> (
        Vec<super::super::semantic_view::SemanticRecord>,
        Vec<super::super::positioning::SemanticGlyph>,
    ) {
        let revision = engine.root_revision(4).unwrap().engine;
        let mut query = update(revision, revision, revision);
        query.limits.max_clusters = 256;
        query.limits.max_lines = 256;
        query.limits.max_output_bytes = 1 << 20;
        query.semantic_view_mask = super::super::frame::SEMANTIC_VIEW_MEASUREMENT;
        let measured = engine
            .measure_paragraph_with_shaper(shaper, query, 1)
            .unwrap();
        let records = engine.measured_semantic_views(measured).unwrap().to_vec();
        engine.commit_measure(measured).unwrap();
        let count = engine.borrowed_paragraph_layout(4, 1).unwrap();
        let mut glyphs = vec![super::super::positioning::SemanticGlyph::default(); count];
        engine
            .borrowed_paragraph_glyphs(4, 1, 0, &mut glyphs)
            .unwrap();
        (records, glyphs)
    }

    fn assert_inline_matches_general(
        inline: &mut TextEngine,
        inline_shaper: &mut ShaperRegistry,
        general: &mut TextEngine,
        general_shaper: &mut ShaperRegistry,
    ) {
        assert_inline_owner(inline, true);
        assert_inline_owner(general, false);
        let (inline_measurement, inline_glyphs) =
            inline_measurement_and_glyphs(inline, inline_shaper);
        let (general_measurement, general_glyphs) =
            inline_measurement_and_glyphs(general, general_shaper);
        assert_eq!(
            inline_measurement, general_measurement,
            "immediate measurement records"
        );
        assert_eq!(
            inline_glyphs, general_glyphs,
            "all 52-byte placed glyph records"
        );
        for (left, right) in inline_glyphs.iter().zip(&general_glyphs) {
            assert_eq!(
                [
                    left.font_size.to_bits(),
                    left.inline_origin.to_bits(),
                    left.block_origin.to_bits(),
                    left.inline_advance.to_bits(),
                    left.ink_inline_start.to_bits(),
                    left.ink_block_start.to_bits(),
                    left.ink_inline_extent.to_bits(),
                    left.ink_block_extent.to_bits()
                ],
                [
                    right.font_size.to_bits(),
                    right.inline_origin.to_bits(),
                    right.block_origin.to_bits(),
                    right.inline_advance.to_bits(),
                    right.ink_inline_start.to_bits(),
                    right.ink_block_start.to_bits(),
                    right.ink_inline_extent.to_bits(),
                    right.ink_block_extent.to_bits()
                ],
                "placed glyph float bits"
            );
        }

        // The registered Inter space has no outline. Keep it in the semantic source stream
        // and copy two outlined records on opposite sides of an interior space.
        let leaf = match inline
            .planners
            .get(&4)
            .unwrap()
            .paragraph(1)
            .unwrap()
            .state
            .prepared_layout
            .committed()
        {
            PreparedLayout::Inline(leaf) => leaf,
            PreparedLayout::General => unreachable!(),
        };
        assert!(
            leaf.semantic_count() > leaf.outlined_count(),
            "a real space must be semantic-only"
        );
        let units = inline.root_text(4).unwrap();
        let outlined = |index: usize| leaf.row(index as u32).unwrap().has_outline;
        let gap = (0..inline_glyphs.len())
            .find(|&index| {
                units.get(inline_glyphs[index].cluster as usize) == Some(&0x20)
                    && (0..index).any(&outlined)
                    && (index + 1..inline_glyphs.len()).any(&outlined)
            })
            .expect("an interior semantic-only space");
        assert!(!outlined(gap));
        let left = (0..gap).find(|&index| outlined(index)).unwrap();
        let right = (gap + 1..inline_glyphs.len())
            .find(|&index| outlined(index))
            .unwrap();
        let selected = [
            inline_glyphs[left].stable_id,
            inline_glyphs[right].stable_id,
        ];
        assert_ne!(selected[0], selected[1]);
        assert!(matches!(
            inline.copy_glyphs(4, 1, 9, 1, &[inline_glyphs[gap].stable_id]),
            Err(EngineError::InvalidRequest)
        ));
        assert!(matches!(
            general.copy_glyphs(4, 1, 9, 1, &[general_glyphs[gap].stable_id]),
            Err(EngineError::InvalidRequest)
        ));
        let a = inline.copy_glyphs(4, 1, 9, 1, &selected).unwrap();
        let b = general.copy_glyphs(4, 1, 9, 1, &selected).unwrap();
        let codec = inline.codecs.get(&9).unwrap();
        let av = a
            .plan_view(9, CapabilitySetId(1), codec.fingerprint())
            .unwrap();
        let bv = b
            .plan_view(9, CapabilitySetId(1), codec.fingerprint())
            .unwrap();
        assert_eq!(
            av.payload, bv.payload,
            "independent copy across semantic-only space"
        );
        assert_eq!(
            av.session_payload, bv.session_payload,
            "independent placement payload"
        );

        let mut publication_views = Vec::new();
        for (engine, shaper) in [
            (&mut *inline, &mut *inline_shaper),
            (&mut *general, &mut *general_shaper),
        ] {
            let revision = engine.root_revision(4).unwrap().engine;
            let mut publication = update(revision, revision, revision);
            publication.limits.max_clusters = 256;
            publication.limits.max_lines = 256;
            publication.limits.max_output_bytes = 1 << 20;
            let prepared = engine
                .prepare_update_with_shaper(shaper, publication, revision + 1)
                .unwrap();
            let codec = engine.codecs.get(&9).unwrap();
            let view = engine
                .planners
                .get(&4)
                .unwrap()
                .plan
                .plan_view(9, CapabilitySetId(1), codec.fingerprint())
                .unwrap();
            publication_views.push((
                view.buffers.to_vec(),
                view.payload.to_vec(),
                view.session_payload.to_vec(),
            ));
            engine.commit_update(prepared).unwrap();
        }

        // Compare declared register columns and the physical committed draw buffer.
        let a = inline.gather.view();
        let b = general.gather.view();
        let a = a.plan_input();
        let b = b.plan_input();
        assert_eq!(a.glyphs, b.glyphs, "published declared glyphs");
        assert_eq!(a.f32_fields.len(), INLINE_F32_WIRE_FIELDS);
        assert_eq!(a.u32_fields.len(), INLINE_U32_WIRE_FIELDS);
        assert_eq!(a.f32_fields.len(), b.f32_fields.len());
        assert_eq!(a.u32_fields.len(), b.u32_fields.len());
        for (left, right) in a.f32_fields.iter().zip(b.f32_fields.iter()) {
            assert_eq!(
                left.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
                right.iter().map(|v| v.to_bits()).collect::<Vec<_>>()
            );
        }
        for (left, right) in a.u32_fields.iter().zip(b.u32_fields.iter()) {
            assert_eq!(left, right);
        }
        let inline_plan = &inline.planners.get(&4).unwrap().plan;
        let general_plan = &general.planners.get(&4).unwrap().plan;
        let (inline_buffers, inline_payload, inline_session_payload) = &publication_views[0];
        let (general_buffers, general_payload, general_session_payload) = &publication_views[1];
        assert_eq!(
            inline_buffers, general_buffers,
            "published physical buffer records"
        );
        assert_eq!(
            inline_payload, general_payload,
            "published physical payload"
        );
        assert_eq!(
            inline_session_payload, general_session_payload,
            "published session payload"
        );
        for buffer in inline_buffers {
            assert_eq!(
                inline_plan.buffer_bytes(buffer.id),
                general_plan.buffer_bytes(buffer.id),
                "committed physical buffer {}",
                buffer.id
            );
        }
    }

    #[test]
    fn inline_spaced_inter_labels_admit_and_match_cold_general() {
        for (text, effects) in [
            ("alpha 0", false),
            ("alpha 0000", false),
            (" bravo 0000", false),
            ("alpha 0000  ", false),
            ("alpha  0000", false),
            ("alpha 0000", true),
        ] {
            let (mut inline, mut inline_shaper, _) =
                inline_or_general_inter(text, false, 160.0, effects);
            let (mut general, mut general_shaper, _) =
                inline_or_general_inter(text, true, 160.0, effects);
            assert_inline_matches_general(
                &mut inline,
                &mut inline_shaper,
                &mut general,
                &mut general_shaper,
            );
            if effects {
                let view = inline.gather.view();
                let declared = view.plan_input();
                assert!(
                    declared.f32_fields
                        [usize::from(super::super::frame::SEMANTIC_F32_OUTLINE_WIDTH_EM)]
                    .iter()
                    .any(|value| *value > 0.0)
                );
                assert!(
                    declared.u32_fields
                        [usize::from(super::super::frame::SEMANTIC_U32_OUTLINE_RGBA)]
                    .contains(&0xff22_3344)
                );
            }
        }
    }

    #[test]
    fn inline_partial_label_edits_keep_one_shaping_call_and_general_parity() {
        let (mut inline, mut inline_shaper, _) =
            inline_or_general_inter("alpha 0000", false, 160.0, false);
        let (mut general, mut general_shaper, _) =
            inline_or_general_inter("alpha 0000", true, 160.0, false);
        for (prefix, digit, next) in [
            ("bravo", None, "bravo 0000"),
            ("alpha", Some("1"), "alpha 0001"),
        ] {
            let before_count = inline.borrowed_paragraph_layout(4, 1).unwrap();
            let mut before =
                vec![super::super::positioning::SemanticGlyph::default(); before_count];
            inline
                .borrowed_paragraph_glyphs(4, 1, 0, &mut before)
                .unwrap();
            let prefix_units = utf16(prefix);
            let digit_units = digit.map(utf16);
            let mut mutations = vec![(0, 5, prefix_units.as_slice())];
            if let Some(ref units) = digit_units {
                mutations.push((9, 1, units.as_slice()));
            }
            let bytes = text_mutation_bytes(&mutations);
            for (engine, shaper) in [
                (&mut inline, &mut inline_shaper),
                (&mut general, &mut general_shaper),
            ] {
                let revision = engine.root_revision(4).unwrap().engine;
                let mut edit = update(revision, revision, revision);
                edit.limits.max_clusters = 256;
                edit.limits.max_lines = 256;
                edit.limits.max_output_bytes = 1 << 20;
                edit.text_mutations =
                    parse_text_mutations(&bytes, ENGINE_UPDATE_REQUEST_HEADER_SIZE, 1).unwrap();
                super::super::work_attribution::reset();
                let measured = engine
                    .measure_paragraph_with_shaper(shaper, edit, 1)
                    .unwrap();
                let work = super::super::work_attribution::snapshot();
                assert_eq!(work.shape_calls, 1, "one shaping call for {next}");
                engine.commit_measure(measured).unwrap();
            }
            let after_count = inline.borrowed_paragraph_layout(4, 1).unwrap();
            let mut after = vec![super::super::positioning::SemanticGlyph::default(); after_count];
            inline
                .borrowed_paragraph_glyphs(4, 1, 0, &mut after)
                .unwrap();
            assert_eq!(after.len(), before.len(), "equal-length partial edit");
            for index in 5..9 {
                assert_eq!(
                    after[index].stable_id, before[index].stable_id,
                    "unchanged suffix glyph ID for {next} at {index}"
                );
            }
            assert_inline_matches_general(
                &mut inline,
                &mut inline_shaper,
                &mut general,
                &mut general_shaper,
            );
        }
    }

    #[test]
    fn inline_width_failure_promotes_from_raw_shape_without_reshaping() {
        let (mut engine, mut shaper, mut geometry) =
            inline_or_general_inter("alpha 0000", false, 160.0, false);
        assert_inline_owner(&engine, true);
        let constraint = ENGINE_UPDATE_REQUEST_HEADER_SIZE as usize;
        let region = constraint + abi::ENGINE_CONSTRAINT_RECORD_SIZE as usize;
        write_f32(
            &mut geometry,
            constraint + abi::ENGINE_CONSTRAINT_WIDTH,
            24.0,
        );
        for field in [
            abi::ENGINE_REGION_INLINE_END,
            abi::ENGINE_REGION_CLIP_INLINE_END,
        ] {
            write_f32(&mut geometry, region + field, 24.0);
        }
        let mut request = update(1, 1, 1);
        request.limits.max_clusters = 256;
        request.limits.max_lines = 256;
        request.limits.max_output_bytes = 1 << 20;
        request.geometry = parse_root_geometry(&geometry, request.limits);
        super::super::work_attribution::reset();
        let measured = engine
            .measure_paragraph_with_shaper(&mut shaper, request, 1)
            .unwrap();
        assert_eq!(super::super::work_attribution::snapshot().shape_calls, 0);
        engine.commit_measure(measured).unwrap();
        assert_inline_owner(&engine, false);
    }

    include!("state/change_class_tests.rs");
    include!("state/refusal_tests.rs");
    include!("state/deferred_positioning_tests.rs");
    include!("state/run_local_prefix_tests.rs");
    include!("state/resized_window_tests.rs");
    include!("state/detached_cluster_tests.rs");
    include!("state_gather_equivalence_tests.rs");
}
