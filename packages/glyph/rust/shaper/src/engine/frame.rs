pub(crate) const RESULT_FLAG_CHECKPOINT: u32 = 1;
pub(crate) const RESULT_FLAG_RETAINED_HOST_TOPOLOGY: u32 = 1 << 1;
pub(crate) const RESULT_FLAG_ROOT_INVALIDATED: u32 = 1 << 2;
/// The failure is one paragraph's: it was reset to empty and the rest of the root is intact.
pub(crate) const RESULT_FLAG_PARAGRAPH_REFUSED: u32 = 1 << 3;
pub(crate) const FRAME_FLAG_COMPOSITING_INDEPENDENT: u32 = 1;
/// The host's transform table changed since the publication it last accepted. Draw records name
/// transforms only by identity, so equal records do not show the change: the plan publishes its
/// bindings anyway and the host receives the display list that carries the new table.
pub(crate) const FRAME_FLAG_PUBLISH_BINDINGS: u32 = 1 << 1;
pub(crate) const FRAME_FLAGS: u32 =
    FRAME_FLAG_COMPOSITING_INDEPENDENT | FRAME_FLAG_PUBLISH_BINDINGS;
pub(crate) const SEMANTIC_VIEW_MEASUREMENT: u32 = 1 << 0;
pub(crate) const SEMANTIC_VIEW_LAYOUT_INSPECTION: u32 = 1 << 1;
pub(crate) const SEMANTIC_VIEW_BORROWED_LAYOUT: u32 = 1 << 2;
/// The measurement must carry glyph counts, line glyph spans and ink: the read positions its
/// paragraph instead of leaving positioning owed.
pub(crate) const SEMANTIC_VIEW_GLYPH_INFO: u32 = 1 << 3;
/// A read first returns its paragraph's glyph info as prepared before this request's input, for
/// a host still holding a summary of that preparation whose facts were deferred. The record is
/// flagged `MEASUREMENT_FLAG_PRIOR_GLYPH_INFO`. A batch names those paragraphs in its trailer.
pub(crate) const SEMANTIC_VIEW_PRIOR_GLYPH_INFO: u32 = 1 << 4;
/// A summary-only read's measurement carries glyph info whenever it costs nothing more: its
/// paragraph is positioned once preparation ends (an inline leaf, or layout that positioning
/// already describes). Otherwise positioning stays owed and the facts deferred, as without it.
pub(crate) const SEMANTIC_VIEW_AVAILABLE_GLYPH_INFO: u32 = 1 << 5;
pub(crate) const SEMANTIC_VIEW_MASK: u32 = SEMANTIC_VIEW_MEASUREMENT
    | SEMANTIC_VIEW_LAYOUT_INSPECTION
    | SEMANTIC_VIEW_BORROWED_LAYOUT
    | SEMANTIC_VIEW_GLYPH_INFO
    | SEMANTIC_VIEW_PRIOR_GLYPH_INFO
    | SEMANTIC_VIEW_AVAILABLE_GLYPH_INFO;

pub(crate) const TEXT_MUTATION_REPLACE_UTF16: u8 = 1;
pub(crate) const TEXT_ENCODING_UTF16_LE: u8 = 1;
pub(crate) const STYLE_MUTATION_UPSERT: u8 = 1;
pub(crate) const STYLE_MUTATION_REMOVE: u8 = 2;
pub(crate) const STYLE_FLAG_ROOT: u8 = 1;
pub(crate) const STYLE_FLAG_LIGATURES: u8 = 2;
pub(crate) const STYLE_FIELD_FONT_STACK: u32 = 1 << 0;
pub(crate) const STYLE_FIELD_MATERIAL: u32 = 1 << 1;
pub(crate) const STYLE_FIELD_LANGUAGE: u32 = 1 << 2;
pub(crate) const STYLE_FIELD_FEATURES: u32 = 1 << 3;
pub(crate) const STYLE_FIELD_FONT_SIZE: u32 = 1 << 4;
pub(crate) const STYLE_FIELD_LINE_HEIGHT: u32 = 1 << 5;
pub(crate) const STYLE_FIELD_LETTER_SPACING: u32 = 1 << 6;
pub(crate) const STYLE_FIELD_WORD_SPACING: u32 = 1 << 7;
pub(crate) const STYLE_FIELD_BASELINE_SHIFT: u32 = 1 << 8;
pub(crate) const STYLE_FIELD_RASTER_PIXEL_RATIO: u32 = 1 << 9;
pub(crate) const STYLE_FIELD_DIRECTION: u32 = 1 << 10;
pub(crate) const STYLE_FIELD_FOREGROUND: u32 = 1 << 11;
pub(crate) const STYLE_FIELD_DECORATION: u32 = 1 << 12;
pub(crate) const STYLE_FIELD_OPACITY: u32 = 1 << 13;
pub(crate) const STYLE_FIELD_OUTLINE: u32 = 1 << 14;
pub(crate) const STYLE_FIELD_SHADOW: u32 = 1 << 15;
pub(crate) const STYLE_FIELD_LIGATURES: u32 = 1 << 16;
pub(crate) const STYLE_FIELD_MASK: u32 = (1 << 17) - 1;
pub(crate) const DECORATION_NONE: u8 = 0;
pub(crate) const DECORATION_SOLID: u8 = 1;
pub(crate) const DECORATION_DOUBLE: u8 = 2;
pub(crate) const DECORATION_DOTTED: u8 = 3;
pub(crate) const DECORATION_DASHED: u8 = 4;
pub(crate) const DECORATION_WAVY: u8 = 5;
pub(crate) const DECORATION_UNDERLINE: u32 = 1 << 0;
pub(crate) const DECORATION_OVERLINE: u32 = 1 << 1;
pub(crate) const DECORATION_LINE_THROUGH: u32 = 1 << 2;
pub(crate) const DECORATION_SKIP_INK: u32 = 1 << 3;
pub(crate) const DECORATION_FLAGS_MASK: u32 = (1 << 4) - 1;
pub(crate) const SHAPE_RECTANGLE: u8 = 1;
pub(crate) const SHAPE_POLYGON: u8 = 2;
pub(crate) const WRITING_HORIZONTAL_TB: u8 = 1;
pub(crate) const WRITING_VERTICAL_RL: u8 = 2;
pub(crate) const WRITING_VERTICAL_LR: u8 = 3;
pub(crate) const ORIENTATION_MIXED: u8 = 1;
pub(crate) const ORIENTATION_UPRIGHT: u8 = 2;
pub(crate) const ORIENTATION_SIDEWAYS: u8 = 3;
pub(crate) const AXIS_UNCONSTRAINED: u8 = 1;
pub(crate) const AXIS_AT_MOST: u8 = 2;
pub(crate) const AXIS_EXACT: u8 = 3;
pub(crate) const WRAP_NONE: u8 = 1;
pub(crate) const WRAP_WORD: u8 = 2;
pub(crate) const WRAP_CHARACTER: u8 = 3;
pub(crate) const ALIGN_START: u8 = 1;
pub(crate) const ALIGN_CENTER: u8 = 2;
pub(crate) const ALIGN_END: u8 = 3;
pub(crate) const ALIGN_JUSTIFY: u8 = 4;
pub(crate) const LAST_LINE_AUTO: u8 = 1;
pub(crate) const LAST_LINE_JUSTIFY: u8 = 2;
pub(crate) const DROP_CAP_ALIGN_TEXT_TOP: u8 = 1;
pub(crate) const DROP_CAP_ALIGN_BASELINE: u8 = 2;
pub(crate) const DROP_CAP_SIDE_INLINE_START: u8 = 1;
pub(crate) const DROP_CAP_SIDE_INLINE_END: u8 = 2;
pub(crate) const OVERFLOW_VISIBLE: u8 = 1;
pub(crate) const OVERFLOW_CLIP: u8 = 2;
pub(crate) const OVERFLOW_ELLIPSIS: u8 = 3;
pub(crate) const BLOCK_ALIGN_START: u8 = 1;
pub(crate) const BLOCK_ALIGN_CENTER: u8 = 2;
pub(crate) const BLOCK_ALIGN_END: u8 = 3;
pub(crate) const EXCLUSION_WRAP_BOTH: u8 = 1;
pub(crate) const EXCLUSION_WRAP_INLINE_START: u8 = 2;
pub(crate) const EXCLUSION_WRAP_INLINE_END: u8 = 3;
pub(crate) const EXCLUSION_WRAP_LARGEST: u8 = 4;
pub(crate) const BASELINE_ALPHABETIC: u8 = 1;
pub(crate) const BASELINE_TEXT_TOP: u8 = 2;
pub(crate) const BASELINE_MIDDLE: u8 = 3;
pub(crate) const BASELINE_TEXT_BOTTOM: u8 = 4;
pub(crate) const DEFAULT_ROOT_TEXT_CAPACITY: u32 = 1024;
pub(crate) const SEMANTIC_F32_INLINE_START: u8 = 0;
pub(crate) const SEMANTIC_F32_BLOCK_START: u8 = 1;
pub(crate) const SEMANTIC_F32_INLINE_EXTENT: u8 = 2;
pub(crate) const SEMANTIC_F32_BLOCK_EXTENT: u8 = 3;
pub(crate) const SEMANTIC_F32_FONT_SIZE: u8 = 4;
pub(crate) const SEMANTIC_F32_RASTER_PIXEL_RATIO: u8 = 5;
pub(crate) const SEMANTIC_F32_INLINE_ORIGIN: u8 = 6;
pub(crate) const SEMANTIC_F32_BLOCK_ORIGIN: u8 = 7;
pub(crate) const SEMANTIC_F32_FOREGROUND_RED: u8 = 8;
pub(crate) const SEMANTIC_F32_FOREGROUND_GREEN: u8 = 9;
pub(crate) const SEMANTIC_F32_FOREGROUND_BLUE: u8 = 10;
pub(crate) const SEMANTIC_F32_FOREGROUND_ALPHA: u8 = 11;
pub(crate) const SEMANTIC_F32_INVERSE_FONT_SIZE: u8 = 12;
pub(crate) const SEMANTIC_F32_OUTLINE_WIDTH_EM: u8 = 13;
pub(crate) const SEMANTIC_F32_SHADOW_OFFSET_X_EM: u8 = 14;
pub(crate) const SEMANTIC_F32_SHADOW_OFFSET_Y_EM: u8 = 15;
pub(crate) const SEMANTIC_U32_FOREGROUND_RGBA: u8 = 0;
pub(crate) const SEMANTIC_U32_CLUSTER_ID: u8 = 1;
pub(crate) const SEMANTIC_U32_REGION_ID: u8 = 2;
pub(crate) const SEMANTIC_U32_FLOW_THREAD_ID: u8 = 3;
pub(crate) const SEMANTIC_U32_TRANSFORM_INDEX: u8 = 4;
pub(crate) const SEMANTIC_U32_STABLE_GLYPH_ID: u8 = 5;
pub(crate) const SEMANTIC_U32_OUTLINE_RGBA: u8 = 6;
pub(crate) const SEMANTIC_U32_SHADOW_RGBA: u8 = 7;
pub(crate) const SEMANTIC_U32_PLACEMENT_SLOT: u8 = 8;
/// The glyph's position in its paragraph's layout order: the index `glyphs()` reports it at.
pub(crate) const SEMANTIC_U32_GLYPH_INDEX: u8 = 9;
pub(crate) const PARAGRAPH_MUTATION_UPSERT: u8 = 1;
pub(crate) const PARAGRAPH_MUTATION_REMOVE: u8 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct UpdateRequest<'a> {
    pub root_id: u32,
    pub expected_engine_revision: u32,
    pub consumed_revision: u32,
    pub acknowledged_publication_generation: u32,
    pub codec_handle: u32,
    pub capability_set: u32,
    pub semantic_view_mask: u32,
    pub compositing_independent: bool,
    pub publish_bindings: bool,
    pub limits: UpdateLimits,
    pub paragraph_mutations: super::semantic_wire::ParagraphMutationBatch<'a>,
    pub paragraph_order_mutations: super::semantic_wire::ParagraphOrderMutationBatch<'a>,
    pub text_mutations: super::semantic_wire::TextMutationBatch<'a>,
    pub style_mutations: super::semantic_wire::StyleMutationBatch<'a>,
    pub geometry: super::semantic_wire::GeometryBatch<'a>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct UpdateLimits {
    pub max_paragraphs: u32,
    pub max_clusters: u32,
    pub max_lines: u32,
    pub max_regions: u32,
    pub max_exclusions: u32,
    pub max_inline_objects: u32,
    pub max_slots_per_band: u32,
    pub max_output_bytes: u32,
}

impl UpdateLimits {
    pub fn all_nonzero(self) -> bool {
        self.max_paragraphs != 0
            && self.max_clusters != 0
            && self.max_lines != 0
            && self.max_regions != 0
            && self.max_exclusions != 0
            && self.max_inline_objects != 0
            && self.max_slots_per_band != 0
            && self.max_output_bytes != 0
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct RootRevision {
    pub engine: u32,
    pub root: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct PreparedUpdate {
    pub(super) root_id: u32,
    pub(super) previous: RootRevision,
    pub(super) next: RootRevision,
    pub(super) required_base_revision: u32,
    pub(super) checkpoint: bool,
    pub(super) codec_handle: u32,
    pub(super) capability_set: u32,
    pub(super) codec_fingerprint: u64,
    pub(super) preparation_revision: u32,
}

impl PreparedUpdate {
    pub(crate) fn root_id(self) -> u32 {
        self.root_id
    }
}

/// Witness of a staged paragraph preparation. Semantic records are ready to encode while
/// renderer-plan revision and acknowledgement remain untouched; after successful result encoding,
/// the Wasm boundary may commit the retained semantic/positioning state through this witness.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct MeasuredParagraph {
    pub(super) root_id: u32,
    pub(super) revision: RootRevision,
    pub(super) preparation_revision: u32,
    pub(super) measure_generation: u32,
    pub(super) codec_handle: u32,
    pub(super) codec_fingerprint: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct CommittedUpdate {
    pub root_id: u32,
    pub revision: RootRevision,
    pub required_base_revision: u32,
    pub checkpoint: bool,
}
