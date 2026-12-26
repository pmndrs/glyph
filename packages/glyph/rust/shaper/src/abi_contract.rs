use alloc::string::{String, ToString};
use core::mem::{align_of, offset_of, size_of};
use serde_json::json;

use crate::engine::codec::{
    BATCH_CLIP, BATCH_DEPTH, BATCH_MATERIAL, BATCH_ORDER, BATCH_PROGRAM, BATCH_RESOURCE,
    BATCH_TECHNIQUE, BATCH_TRANSFORM, BUFFER_USAGE_COPY_DST, BUFFER_USAGE_STORAGE,
    BUFFER_USAGE_VERTEX, CAP_ALIAS_VEC2, CAP_ALIAS_VEC4, CAP_INDIRECT_DRAWS, CAP_ORDERED_DIRECT,
    CAP_STORAGE_BUFFERS, INPUT_GLYPH, INPUT_RESOURCE, INPUT_SEMANTIC, INPUT_STRIKE, OP_ADD_F32,
    OP_CONSTANT_F32, OP_CONSTANT_U32, OP_CONVERT_U32_TO_F32, OP_LESS_THAN_F32, OP_LOAD_F32,
    OP_LOAD_U32, OP_MULTIPLY_F32, OP_SELECT_F32, OP_STORE_F32, OP_STORE_U16, OP_STORE_U32,
    OP_SUBTRACT_F32, ScalarType,
};
use crate::engine::frame::{
    ALIGN_CENTER, ALIGN_END, ALIGN_JUSTIFY, ALIGN_START, AXIS_AT_MOST, AXIS_EXACT,
    AXIS_UNCONSTRAINED, BASELINE_ALPHABETIC, BASELINE_MIDDLE, BASELINE_TEXT_BOTTOM,
    BASELINE_TEXT_TOP, BLOCK_ALIGN_CENTER, BLOCK_ALIGN_END, BLOCK_ALIGN_START, DECORATION_DASHED,
    DECORATION_DOTTED, DECORATION_DOUBLE, DECORATION_FLAGS_MASK, DECORATION_LINE_THROUGH,
    DECORATION_NONE, DECORATION_OVERLINE, DECORATION_SKIP_INK, DECORATION_SOLID,
    DECORATION_UNDERLINE, DECORATION_WAVY, DEFAULT_ROOT_TEXT_CAPACITY, DROP_CAP_ALIGN_BASELINE,
    DROP_CAP_ALIGN_TEXT_TOP, DROP_CAP_SIDE_INLINE_END, DROP_CAP_SIDE_INLINE_START,
    EXCLUSION_WRAP_BOTH, EXCLUSION_WRAP_INLINE_END, EXCLUSION_WRAP_INLINE_START,
    EXCLUSION_WRAP_LARGEST, LAST_LINE_AUTO, LAST_LINE_JUSTIFY, ORIENTATION_MIXED,
    ORIENTATION_SIDEWAYS, ORIENTATION_UPRIGHT, OVERFLOW_CLIP, OVERFLOW_ELLIPSIS, OVERFLOW_VISIBLE,
    PARAGRAPH_MUTATION_REMOVE, PARAGRAPH_MUTATION_UPSERT, RESULT_FLAG_CHECKPOINT,
    RESULT_FLAG_PARAGRAPH_REFUSED, RESULT_FLAG_RETAINED_HOST_TOPOLOGY,
    RESULT_FLAG_ROOT_INVALIDATED, SEMANTIC_F32_BLOCK_EXTENT, SEMANTIC_F32_BLOCK_ORIGIN,
    SEMANTIC_F32_BLOCK_START, SEMANTIC_F32_FONT_SIZE, SEMANTIC_F32_FOREGROUND_ALPHA,
    SEMANTIC_F32_FOREGROUND_BLUE, SEMANTIC_F32_FOREGROUND_GREEN, SEMANTIC_F32_FOREGROUND_RED,
    SEMANTIC_F32_INLINE_EXTENT, SEMANTIC_F32_INLINE_ORIGIN, SEMANTIC_F32_INLINE_START,
    SEMANTIC_F32_INVERSE_FONT_SIZE, SEMANTIC_F32_OUTLINE_WIDTH_EM, SEMANTIC_F32_RASTER_PIXEL_RATIO,
    SEMANTIC_F32_SHADOW_OFFSET_X_EM, SEMANTIC_F32_SHADOW_OFFSET_Y_EM, SEMANTIC_U32_CLUSTER_ID,
    SEMANTIC_U32_FLOW_THREAD_ID, SEMANTIC_U32_FOREGROUND_RGBA, SEMANTIC_U32_GLYPH_INDEX,
    SEMANTIC_U32_OUTLINE_RGBA, SEMANTIC_U32_PLACEMENT_SLOT, SEMANTIC_U32_REGION_ID,
    SEMANTIC_U32_SHADOW_RGBA, SEMANTIC_U32_STABLE_GLYPH_ID, SEMANTIC_U32_TRANSFORM_INDEX,
    SEMANTIC_VIEW_AVAILABLE_GLYPH_INFO, SEMANTIC_VIEW_BORROWED_LAYOUT, SEMANTIC_VIEW_GLYPH_INFO,
    SEMANTIC_VIEW_LAYOUT_INSPECTION, SEMANTIC_VIEW_MEASUREMENT, SEMANTIC_VIEW_PRIOR_GLYPH_INFO,
    SHAPE_POLYGON, SHAPE_RECTANGLE, STYLE_FIELD_BASELINE_SHIFT, STYLE_FIELD_DECORATION,
    STYLE_FIELD_DIRECTION, STYLE_FIELD_FEATURES, STYLE_FIELD_FONT_SIZE, STYLE_FIELD_FONT_STACK,
    STYLE_FIELD_FOREGROUND, STYLE_FIELD_LANGUAGE, STYLE_FIELD_LETTER_SPACING,
    STYLE_FIELD_LIGATURES, STYLE_FIELD_LINE_HEIGHT, STYLE_FIELD_MASK, STYLE_FIELD_MATERIAL,
    STYLE_FIELD_OPACITY, STYLE_FIELD_OUTLINE, STYLE_FIELD_RASTER_PIXEL_RATIO, STYLE_FIELD_SHADOW,
    STYLE_FIELD_WORD_SPACING, STYLE_FLAG_LIGATURES, STYLE_FLAG_ROOT, STYLE_MUTATION_REMOVE,
    STYLE_MUTATION_UPSERT, TEXT_ENCODING_UTF16_LE, TEXT_MUTATION_REPLACE_UTF16, WRAP_CHARACTER,
    WRAP_NONE, WRAP_WORD, WRITING_HORIZONTAL_TB, WRITING_VERTICAL_LR, WRITING_VERTICAL_RL,
};
use crate::engine::render_plan::{
    BUFFER_ORDERED_DIRECT, BUFFER_SESSION_SHARED, BufferRecord, CODEC_BUFFER_PLACEMENT,
    DiagnosticRecord, DrawRecord, PATCH_ALLOCATE_OR_RESIZE, PATCH_COPY, PATCH_FILL, PATCH_RETIRE,
    PATCH_WRITE, PRIMITIVE_CLIP, PRIMITIVE_CODEC, PRIMITIVE_DECORATION, PRIMITIVE_GLYPH,
    PRIMITIVE_INLINE_OBJECT, PatchRecord, PrimitiveRecord, RESOURCE_ACTION_CREATE,
    RESOURCE_ACTION_RETAIN, RESOURCE_ACTION_UPDATE, RETIRE_BUFFER, RETIRE_OUTPUT_BYTES,
    RETIRE_RESOURCE, RETIRE_SLOT_RANGE, ResourceRecord, RetirementRecord,
    SESSION_PLACEMENT_BUFFER_ID,
};
use crate::engine::semantic_view::{
    SEMANTIC_CARET, SEMANTIC_CLUSTER, SEMANTIC_FRAGMENT, SEMANTIC_GLYPH, SEMANTIC_INSERTED_GLYPH,
    SEMANTIC_LINE, SEMANTIC_PARAGRAPH_MEASUREMENT, SEMANTIC_RUN, SEMANTIC_SELECTION,
    SemanticRecord,
};
use crate::engine::{
    SemanticGlyph,
    editing::{
        Rect,
        wire::{
            TEXT_AFFINITY_DOWNSTREAM, TEXT_AFFINITY_UPSTREAM, TEXT_ARGUMENT_END,
            TEXT_ARGUMENT_OFFSET, TEXT_ARGUMENT_START, TEXT_DIRECTION_BACKWARD,
            TEXT_DIRECTION_DOWN, TEXT_DIRECTION_FORWARD, TEXT_DIRECTION_LEFT, TEXT_DIRECTION_RIGHT,
            TEXT_DIRECTION_UP, TEXT_NO_BOUNDARY, TEXT_QUERY_CLIPPED, TEXT_QUERY_DOWNSTREAM,
            TEXT_QUERY_SECONDARY, TEXT_REASON_INSIDE_GRAPHEME, TEXT_REASON_NOT_INTEGER,
            TEXT_REASON_OUT_OF_RANGE, TEXT_REASON_REVERSED, TEXT_UNIT_GRAPHEME, TEXT_UNIT_LINE,
            TEXT_UNIT_SENTENCE, TEXT_UNIT_WORD, TextQueryResult,
        },
    },
    layout_borrow::BorrowedLayoutDescriptor,
};

pub const ABI_VERSION: u32 = 3;
pub const SHAPER_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const HARFRUST_VERSION: &str = "0.12.0";
pub const HARFRUST_COMMIT: &str = "60b28ea22b5261710018d69c168a762bcb28794c";
pub const UNICODE_VERSION: &str = "17.0.0";

#[repr(C)]
struct CodecRequestHeader {
    byte_length: u32,
    capability_sets_offset: u32,
    capability_set_count: u32,
    programs_offset: u32,
    program_count: u32,
    buffers_offset: u32,
    buffer_count: u32,
    operations_offset: u32,
    operation_count: u32,
    inputs_offset: u32,
    input_count: u32,
}

#[repr(C)]
struct CodecCapabilitySetRecord {
    id: u32,
    flags: u32,
    max_buffer_bytes: u32,
    update_alignment: u32,
    coalesce_gap_bytes: u32,
    range_call_penalty_bytes: u32,
    max_buffers_per_draw: u16,
    max_resources_per_draw: u16,
    max_indirect_draws: u16,
    fragmentation_budget: u16,
    whole_buffer_threshold_basis_points: u16,
    reserved: [u16; 3],
}

#[repr(C)]
struct CodecProgramRecord {
    technique_id: u32,
    program_id: u32,
    capability_set_id: u32,
    resource_kind_mask: u32,
    semantic_view_mask: u32,
    storage_key_mask: u32,
    paint_capabilities: u32,
    compositing_capabilities: u32,
    buffer_start: u32,
    operation_start: u32,
    variant: u16,
    buffer_count: u16,
    operation_count: u16,
    reserved0: u16,
    f32_input_count: u8,
    u32_input_count: u8,
    primitive_kind: u16,
    draw_key_mask: u32,
    input_start: u32,
    input_count: u16,
    reserved1: u16,
}

#[repr(C)]
struct CodecInputRecord {
    scope: u8,
    field: u8,
    reserved: u16,
}

#[repr(C)]
struct FontBindingRequestHeader {
    abi_version: u32,
    byte_length: u32,
    technique_id: u32,
    program_variant: u16,
    reserved0: u16,
    glyph_count: u32,
    strike_count: u32,
    resource_count: u32,
    glyph_f32_field_count: u8,
    glyph_u32_field_count: u8,
    strike_f32_field_count: u8,
    strike_u32_field_count: u8,
    resource_f32_field_count: u8,
    resource_u32_field_count: u8,
    reserved1: u16,
    strikes_offset: u32,
    resources_offset: u32,
    resource_indices_offset: u32,
    glyph_f32_offset: u32,
    glyph_u32_offset: u32,
    strike_f32_offset: u32,
    strike_u32_offset: u32,
    resource_f32_offset: u32,
    resource_u32_offset: u32,
    reserved2: u32,
}

#[repr(C)]
struct FontBindingStrikeRecord {
    ppem: u32,
    reserved: u32,
}

#[repr(C)]
struct FontBindingResourceRecord {
    id: u32,
    generation: u32,
    kind: u16,
    reserved: u16,
    reference: u32,
}

#[repr(C)]
struct CodecBufferRecord {
    id: u16,
    scalar: u8,
    vector_width: u8,
    alignment: u16,
    stride: u16,
    usage: u32,
    capacity_class: u16,
    reserved0: u16,
}

#[repr(C)]
struct CodecOperationRecord {
    opcode: u8,
    target: u8,
    operand0: u8,
    operand1: u8,
    immediate0: u32,
    immediate1: u32,
    immediate2: u32,
}

#[repr(C)]
struct EngineUpdateRequestHeader {
    abi_version: u32,
    byte_length: u32,
    root_id: u32,
    expected_engine_revision: u32,
    consumed_revision: u32,
    acknowledged_publication_generation: u32,
    codec_handle: u32,
    capability_set: u32,
    flags: u32,
    semantic_view_mask: u32,
    max_clusters: u32,
    max_lines: u32,
    max_regions: u32,
    max_exclusions: u32,
    max_inline_objects: u32,
    max_slots_per_band: u32,
    max_output_bytes: u32,
    text_mutations_offset: u32,
    text_mutation_count: u32,
    style_mutations_offset: u32,
    style_mutation_count: u32,
    constraints_offset: u32,
    constraint_count: u32,
    regions_offset: u32,
    region_count: u32,
    exclusions_offset: u32,
    exclusion_count: u32,
    inline_objects_offset: u32,
    inline_object_count: u32,
    codec_parameters_offset: u32,
    codec_parameters_length: u32,
    max_paragraphs: u32,
    paragraph_mutations_offset: u32,
    paragraph_mutation_count: u32,
    paragraph_order_mutations_offset: u32,
    paragraph_order_mutation_count: u32,
}

#[repr(C)]
struct EngineUpdateBatchEntry {
    root_id: u32,
    request_length: u32,
    result_pointer: u32,
    status: u32,
}

#[repr(C)]
struct EngineParagraphMutationRecord {
    opcode: u8,
    flags: u8,
    reserved0: u16,
    paragraph_id: u32,
    order: u32,
}

#[repr(C)]
struct EngineParagraphOrderMutationRecord {
    paragraph_id: u32,
    order_scope: u32,
    order_rank: f64,
}

#[repr(C)]
struct EngineTextMutationRecord {
    opcode: u8,
    encoding: u8,
    reserved0: u16,
    text_start: u32,
    delete_count: u32,
    insert_offset: u32,
    insert_count: u32,
    paragraph_id: u32,
}

#[repr(C)]
struct EngineStyleMutationRecord {
    opcode: u8,
    direction: u8,
    decoration_style: u8,
    flags: u8,
    style_id: u32,
    cascade_order: u32,
    field_mask: u32,
    text_start: u32,
    text_end: u32,
    font_stack_handle: u32,
    material_id: u32,
    language_offset: u32,
    language_length: u16,
    feature_count: u16,
    features_offset: u32,
    font_size: f32,
    line_height: f32,
    letter_spacing: f32,
    word_spacing: f32,
    baseline_shift: f32,
    raster_pixel_ratio: f32,
    foreground_rgba: u32,
    decoration_rgba: u32,
    decoration_flags: u32,
    decoration_thickness: f32,
    decoration_offset: f32,
    opacity: f32,
    outline_rgba: u32,
    outline_width: f32,
    shadow_rgba: u32,
    shadow_offset_x: f32,
    shadow_offset_y: f32,
    paragraph_id: u32,
}

#[repr(C)]
struct EngineConstraintRecord {
    flow_thread_id: u32,
    geometry_revision: u32,
    width: f32,
    height: f32,
    viewport_block_start: f32,
    viewport_block_end: f32,
    resume_block_offset: f32,
    max_lines: u32,
    region_start: u32,
    resume_cluster: u32,
    region_count: u16,
    resume_region: u16,
    width_mode: u8,
    height_mode: u8,
    wrap: u8,
    align: u8,
    overflow: u8,
    block_align: u8,
    flags: u16,
    paragraph_id: u32,
    first_line_indent: f32,
    space_before: f32,
    space_after: f32,
    justify_min_word_space_ratio: f32,
    justify_max_word_space_ratio: f32,
    justify_letter_space_expansion: f32,
    last_line: u8,
    drop_cap_lines: u8,
    drop_cap_alignment: u8,
    drop_cap_side: u8,
    drop_cap_margin_inline: f32,
    drop_cap_margin_block: f32,
    drop_cap_vertices_offset: u32,
    drop_cap_vertex_count: u16,
    drop_cap_reserved: u16,
}

#[repr(C)]
struct EngineFlowVertexRecord {
    inline: f32,
    block: f32,
}

#[repr(C)]
struct EngineRegionRecord {
    id: u32,
    geometry_revision: u32,
    transform_index: u32,
    vertices_offset: u32,
    vertex_count: u16,
    exclusion_start: u16,
    exclusion_count: u16,
    flags: u16,
    shape: u8,
    writing_mode: u8,
    text_orientation: u8,
    reserved0: u8,
    inline_start: f32,
    block_start: f32,
    inline_end: f32,
    block_end: f32,
    clip_inline_start: f32,
    clip_block_start: f32,
    clip_inline_end: f32,
    clip_block_end: f32,
}

#[repr(C)]
struct EngineExclusionRecord {
    id: u32,
    region_id: u32,
    geometry_revision: u32,
    vertices_offset: u32,
    vertex_count: u16,
    flags: u16,
    shape: u8,
    wrap_side: u8,
    reserved0: u16,
    inline_start: f32,
    block_start: f32,
    inline_end: f32,
    block_end: f32,
    margin_inline: f32,
    margin_block: f32,
}

#[repr(C)]
struct EngineInlineObjectRecord {
    id: u32,
    content_revision: u32,
    text_offset: u32,
    material_id: u32,
    resource_id: u32,
    resource_generation: u32,
    inline_extent: f32,
    block_extent: f32,
    baseline_offset: f32,
    margin_inline_start: f32,
    margin_inline_end: f32,
    margin_block_start: f32,
    margin_block_end: f32,
    baseline_alignment: u8,
    flags: u8,
    reserved0: u16,
    paragraph_id: u32,
}

#[repr(C, align(16))]
struct EngineResultHeader {
    abi_version: u32,
    byte_length: u32,
    status: u32,
    flags: u32,
    root_id: u32,
    engine_revision: u32,
    revision: u32,
    required_base_revision: u32,
    publication_generation: u32,
    request_capacity: u32,
    required_request_capacity: u32,
    result_capacity: u32,
    required_result_capacity: u32,
    codec_handle: u32,
    capability_set: u32,
    codec_fingerprint_low: u32,
    codec_fingerprint_high: u32,
    semantic_views_offset: u32,
    semantic_view_count: u32,
    resources_offset: u32,
    resource_count: u32,
    buffers_offset: u32,
    buffer_count: u32,
    patches_offset: u32,
    patch_count: u32,
    primitives_offset: u32,
    primitive_count: u32,
    draws_offset: u32,
    draw_count: u32,
    retirements_offset: u32,
    retirement_count: u32,
    diagnostics_offset: u32,
    diagnostic_count: u32,
    /// Paragraph a rejection is attributed to, or zero when the status names none. Occupies the
    /// tail padding this 16-byte-aligned header already carried, so the header size is unchanged.
    fault_paragraph_id: u32,
    /// Style the rejection is attributed to, under the request's own `styleId`, or zero.
    fault_style_id: u32,
}

#[repr(C)]
struct FeatureRecord {
    tag: u32,
    value: u32,
    start: u32,
    end: u32,
}

macro_rules! layout {
    ($size:ident, $alignment:ident, $type:ty) => {
        pub const $size: u32 = size_of::<$type>() as u32;
        pub const $alignment: u32 = align_of::<$type>() as u32;
    };
}

layout!(
    CODEC_REQUEST_HEADER_SIZE,
    CODEC_REQUEST_HEADER_ALIGNMENT,
    CodecRequestHeader
);
layout!(
    CODEC_CAPABILITY_SET_RECORD_SIZE,
    CODEC_CAPABILITY_SET_RECORD_ALIGNMENT,
    CodecCapabilitySetRecord
);
layout!(
    CODEC_PROGRAM_RECORD_SIZE,
    CODEC_PROGRAM_RECORD_ALIGNMENT,
    CodecProgramRecord
);
layout!(
    CODEC_BUFFER_RECORD_SIZE,
    CODEC_BUFFER_RECORD_ALIGNMENT,
    CodecBufferRecord
);
layout!(
    CODEC_OPERATION_RECORD_SIZE,
    CODEC_OPERATION_RECORD_ALIGNMENT,
    CodecOperationRecord
);
layout!(
    CODEC_INPUT_RECORD_SIZE,
    CODEC_INPUT_RECORD_ALIGNMENT,
    CodecInputRecord
);
layout!(
    FONT_BINDING_REQUEST_HEADER_SIZE,
    FONT_BINDING_REQUEST_HEADER_ALIGNMENT,
    FontBindingRequestHeader
);
layout!(
    FONT_BINDING_STRIKE_RECORD_SIZE,
    FONT_BINDING_STRIKE_RECORD_ALIGNMENT,
    FontBindingStrikeRecord
);
layout!(
    FONT_BINDING_RESOURCE_RECORD_SIZE,
    FONT_BINDING_RESOURCE_RECORD_ALIGNMENT,
    FontBindingResourceRecord
);
layout!(
    ENGINE_UPDATE_REQUEST_HEADER_SIZE,
    ENGINE_UPDATE_REQUEST_HEADER_ALIGNMENT,
    EngineUpdateRequestHeader
);
layout!(
    ENGINE_UPDATE_BATCH_ENTRY_SIZE,
    ENGINE_UPDATE_BATCH_ENTRY_ALIGNMENT,
    EngineUpdateBatchEntry
);
layout!(
    ENGINE_PARAGRAPH_MUTATION_RECORD_SIZE,
    ENGINE_PARAGRAPH_MUTATION_RECORD_ALIGNMENT,
    EngineParagraphMutationRecord
);
layout!(
    ENGINE_PARAGRAPH_ORDER_MUTATION_RECORD_SIZE,
    ENGINE_PARAGRAPH_ORDER_MUTATION_RECORD_ALIGNMENT,
    EngineParagraphOrderMutationRecord
);
layout!(
    ENGINE_TEXT_MUTATION_RECORD_SIZE,
    ENGINE_TEXT_MUTATION_RECORD_ALIGNMENT,
    EngineTextMutationRecord
);
layout!(
    ENGINE_STYLE_MUTATION_RECORD_SIZE,
    ENGINE_STYLE_MUTATION_RECORD_ALIGNMENT,
    EngineStyleMutationRecord
);
layout!(
    ENGINE_CONSTRAINT_RECORD_SIZE,
    ENGINE_CONSTRAINT_RECORD_ALIGNMENT,
    EngineConstraintRecord
);
layout!(
    ENGINE_FLOW_VERTEX_RECORD_SIZE,
    ENGINE_FLOW_VERTEX_RECORD_ALIGNMENT,
    EngineFlowVertexRecord
);
layout!(
    ENGINE_REGION_RECORD_SIZE,
    ENGINE_REGION_RECORD_ALIGNMENT,
    EngineRegionRecord
);
layout!(
    ENGINE_EXCLUSION_RECORD_SIZE,
    ENGINE_EXCLUSION_RECORD_ALIGNMENT,
    EngineExclusionRecord
);
layout!(
    ENGINE_INLINE_OBJECT_RECORD_SIZE,
    ENGINE_INLINE_OBJECT_RECORD_ALIGNMENT,
    EngineInlineObjectRecord
);
layout!(
    ENGINE_RESULT_HEADER_SIZE,
    ENGINE_RESULT_HEADER_ALIGNMENT,
    EngineResultHeader
);
layout!(
    SEMANTIC_RECORD_SIZE,
    SEMANTIC_RECORD_ALIGNMENT,
    SemanticRecord
);
layout!(
    BORROWED_LAYOUT_DESCRIPTOR_SIZE,
    BORROWED_LAYOUT_DESCRIPTOR_ALIGNMENT,
    BorrowedLayoutDescriptor
);
layout!(
    TEXT_QUERY_RESULT_SIZE,
    TEXT_QUERY_RESULT_ALIGNMENT,
    TextQueryResult
);
layout!(TEXT_RECT_SIZE, TEXT_RECT_ALIGNMENT, Rect);
layout!(
    BORROWED_GLYPH_RECORD_SIZE,
    BORROWED_GLYPH_RECORD_ALIGNMENT,
    SemanticGlyph
);
layout!(
    RESOURCE_RECORD_SIZE,
    RESOURCE_RECORD_ALIGNMENT,
    ResourceRecord
);
layout!(BUFFER_RECORD_SIZE, BUFFER_RECORD_ALIGNMENT, BufferRecord);
layout!(PATCH_RECORD_SIZE, PATCH_RECORD_ALIGNMENT, PatchRecord);
layout!(
    PRIMITIVE_RECORD_SIZE,
    PRIMITIVE_RECORD_ALIGNMENT,
    PrimitiveRecord
);
layout!(DRAW_RECORD_SIZE, DRAW_RECORD_ALIGNMENT, DrawRecord);
layout!(
    RETIREMENT_RECORD_SIZE,
    RETIREMENT_RECORD_ALIGNMENT,
    RetirementRecord
);
layout!(
    DIAGNOSTIC_RECORD_SIZE,
    DIAGNOSTIC_RECORD_ALIGNMENT,
    DiagnosticRecord
);
layout!(FEATURE_RECORD_SIZE, FEATURE_RECORD_ALIGNMENT, FeatureRecord);

macro_rules! field_offset {
    ($name:ident, $type:ty, $field:ident) => {
        pub const $name: usize = offset_of!($type, $field);
    };
}

field_offset!(CODEC_BYTE_LENGTH, CodecRequestHeader, byte_length);
field_offset!(
    CODEC_CAPABILITY_SETS_OFFSET,
    CodecRequestHeader,
    capability_sets_offset
);
field_offset!(
    CODEC_CAPABILITY_SET_COUNT,
    CodecRequestHeader,
    capability_set_count
);
field_offset!(CODEC_PROGRAMS_OFFSET, CodecRequestHeader, programs_offset);
field_offset!(CODEC_PROGRAM_COUNT, CodecRequestHeader, program_count);
field_offset!(CODEC_BUFFERS_OFFSET, CodecRequestHeader, buffers_offset);
field_offset!(CODEC_BUFFER_COUNT, CodecRequestHeader, buffer_count);
field_offset!(
    CODEC_OPERATIONS_OFFSET,
    CodecRequestHeader,
    operations_offset
);
field_offset!(CODEC_OPERATION_COUNT, CodecRequestHeader, operation_count);
field_offset!(CODEC_INPUTS_OFFSET, CodecRequestHeader, inputs_offset);
field_offset!(CODEC_INPUT_COUNT, CodecRequestHeader, input_count);
field_offset!(CODEC_CAPABILITY_SET_ID, CodecCapabilitySetRecord, id);
field_offset!(CODEC_CAPABILITY_SET_FLAGS, CodecCapabilitySetRecord, flags);
field_offset!(
    CODEC_CAPABILITY_SET_MAX_BUFFER_BYTES,
    CodecCapabilitySetRecord,
    max_buffer_bytes
);
field_offset!(
    CODEC_CAPABILITY_SET_UPDATE_ALIGNMENT,
    CodecCapabilitySetRecord,
    update_alignment
);
field_offset!(
    CODEC_CAPABILITY_SET_COALESCE_GAP_BYTES,
    CodecCapabilitySetRecord,
    coalesce_gap_bytes
);
field_offset!(
    CODEC_CAPABILITY_SET_RANGE_CALL_PENALTY_BYTES,
    CodecCapabilitySetRecord,
    range_call_penalty_bytes
);
field_offset!(
    CODEC_CAPABILITY_SET_MAX_BUFFERS_PER_DRAW,
    CodecCapabilitySetRecord,
    max_buffers_per_draw
);
field_offset!(
    CODEC_CAPABILITY_SET_MAX_RESOURCES_PER_DRAW,
    CodecCapabilitySetRecord,
    max_resources_per_draw
);
field_offset!(
    CODEC_CAPABILITY_SET_MAX_INDIRECT_DRAWS,
    CodecCapabilitySetRecord,
    max_indirect_draws
);
field_offset!(
    CODEC_CAPABILITY_SET_FRAGMENTATION_BUDGET,
    CodecCapabilitySetRecord,
    fragmentation_budget
);
field_offset!(
    CODEC_CAPABILITY_SET_WHOLE_BUFFER_THRESHOLD_BASIS_POINTS,
    CodecCapabilitySetRecord,
    whole_buffer_threshold_basis_points
);
field_offset!(
    CODEC_CAPABILITY_SET_RESERVED,
    CodecCapabilitySetRecord,
    reserved
);
field_offset!(CODEC_PROGRAM_TECHNIQUE_ID, CodecProgramRecord, technique_id);
field_offset!(CODEC_PROGRAM_ID, CodecProgramRecord, program_id);
field_offset!(
    CODEC_PROGRAM_CAPABILITY_SET_ID,
    CodecProgramRecord,
    capability_set_id
);
field_offset!(
    CODEC_PROGRAM_RESOURCE_KIND_MASK,
    CodecProgramRecord,
    resource_kind_mask
);
field_offset!(
    CODEC_PROGRAM_SEMANTIC_VIEW_MASK,
    CodecProgramRecord,
    semantic_view_mask
);
field_offset!(
    CODEC_PROGRAM_STORAGE_KEY_MASK,
    CodecProgramRecord,
    storage_key_mask
);
field_offset!(CODEC_PROGRAM_VARIANT, CodecProgramRecord, variant);
field_offset!(
    CODEC_PROGRAM_F32_INPUT_COUNT,
    CodecProgramRecord,
    f32_input_count
);
field_offset!(
    CODEC_PROGRAM_U32_INPUT_COUNT,
    CodecProgramRecord,
    u32_input_count
);
field_offset!(
    CODEC_PROGRAM_PAINT_CAPABILITIES,
    CodecProgramRecord,
    paint_capabilities
);
field_offset!(
    CODEC_PROGRAM_COMPOSITING_CAPABILITIES,
    CodecProgramRecord,
    compositing_capabilities
);
field_offset!(CODEC_PROGRAM_BUFFER_START, CodecProgramRecord, buffer_start);
field_offset!(CODEC_PROGRAM_BUFFER_COUNT, CodecProgramRecord, buffer_count);
field_offset!(CODEC_PROGRAM_RESERVED0, CodecProgramRecord, reserved0);
field_offset!(
    CODEC_PROGRAM_PRIMITIVE_KIND,
    CodecProgramRecord,
    primitive_kind
);
field_offset!(
    CODEC_PROGRAM_OPERATION_START,
    CodecProgramRecord,
    operation_start
);
field_offset!(
    CODEC_PROGRAM_OPERATION_COUNT,
    CodecProgramRecord,
    operation_count
);
field_offset!(
    CODEC_PROGRAM_DRAW_KEY_MASK,
    CodecProgramRecord,
    draw_key_mask
);
field_offset!(CODEC_PROGRAM_INPUT_START, CodecProgramRecord, input_start);
field_offset!(CODEC_PROGRAM_INPUT_COUNT, CodecProgramRecord, input_count);
field_offset!(CODEC_PROGRAM_RESERVED1, CodecProgramRecord, reserved1);
field_offset!(CODEC_BUFFER_ID, CodecBufferRecord, id);
field_offset!(CODEC_BUFFER_SCALAR, CodecBufferRecord, scalar);
field_offset!(CODEC_BUFFER_VECTOR_WIDTH, CodecBufferRecord, vector_width);
field_offset!(CODEC_BUFFER_ALIGNMENT, CodecBufferRecord, alignment);
field_offset!(CODEC_BUFFER_STRIDE, CodecBufferRecord, stride);
field_offset!(CODEC_BUFFER_USAGE, CodecBufferRecord, usage);
field_offset!(
    CODEC_BUFFER_CAPACITY_CLASS,
    CodecBufferRecord,
    capacity_class
);
field_offset!(CODEC_BUFFER_RESERVED0, CodecBufferRecord, reserved0);
field_offset!(CODEC_OPERATION_OPCODE, CodecOperationRecord, opcode);
field_offset!(CODEC_OPERATION_TARGET, CodecOperationRecord, target);
field_offset!(CODEC_INPUT_SCOPE, CodecInputRecord, scope);
field_offset!(CODEC_INPUT_FIELD, CodecInputRecord, field);
field_offset!(CODEC_INPUT_RESERVED, CodecInputRecord, reserved);
field_offset!(
    FONT_BINDING_ABI_VERSION,
    FontBindingRequestHeader,
    abi_version
);
field_offset!(
    FONT_BINDING_BYTE_LENGTH,
    FontBindingRequestHeader,
    byte_length
);
field_offset!(
    FONT_BINDING_TECHNIQUE_ID,
    FontBindingRequestHeader,
    technique_id
);
field_offset!(
    FONT_BINDING_PROGRAM_VARIANT,
    FontBindingRequestHeader,
    program_variant
);
field_offset!(FONT_BINDING_RESERVED0, FontBindingRequestHeader, reserved0);
field_offset!(
    FONT_BINDING_GLYPH_COUNT,
    FontBindingRequestHeader,
    glyph_count
);
field_offset!(
    FONT_BINDING_STRIKE_COUNT,
    FontBindingRequestHeader,
    strike_count
);
field_offset!(
    FONT_BINDING_RESOURCE_COUNT,
    FontBindingRequestHeader,
    resource_count
);
field_offset!(
    FONT_BINDING_GLYPH_F32_FIELD_COUNT,
    FontBindingRequestHeader,
    glyph_f32_field_count
);
field_offset!(
    FONT_BINDING_GLYPH_U32_FIELD_COUNT,
    FontBindingRequestHeader,
    glyph_u32_field_count
);
field_offset!(
    FONT_BINDING_STRIKE_F32_FIELD_COUNT,
    FontBindingRequestHeader,
    strike_f32_field_count
);
field_offset!(
    FONT_BINDING_STRIKE_U32_FIELD_COUNT,
    FontBindingRequestHeader,
    strike_u32_field_count
);
field_offset!(
    FONT_BINDING_RESOURCE_F32_FIELD_COUNT,
    FontBindingRequestHeader,
    resource_f32_field_count
);
field_offset!(
    FONT_BINDING_RESOURCE_U32_FIELD_COUNT,
    FontBindingRequestHeader,
    resource_u32_field_count
);
field_offset!(FONT_BINDING_RESERVED1, FontBindingRequestHeader, reserved1);
field_offset!(
    FONT_BINDING_STRIKES_OFFSET,
    FontBindingRequestHeader,
    strikes_offset
);
field_offset!(
    FONT_BINDING_RESOURCES_OFFSET,
    FontBindingRequestHeader,
    resources_offset
);
field_offset!(
    FONT_BINDING_RESOURCE_INDICES_OFFSET,
    FontBindingRequestHeader,
    resource_indices_offset
);
field_offset!(
    FONT_BINDING_GLYPH_F32_OFFSET,
    FontBindingRequestHeader,
    glyph_f32_offset
);
field_offset!(
    FONT_BINDING_GLYPH_U32_OFFSET,
    FontBindingRequestHeader,
    glyph_u32_offset
);
field_offset!(
    FONT_BINDING_STRIKE_F32_OFFSET,
    FontBindingRequestHeader,
    strike_f32_offset
);
field_offset!(
    FONT_BINDING_STRIKE_U32_OFFSET,
    FontBindingRequestHeader,
    strike_u32_offset
);
field_offset!(
    FONT_BINDING_RESOURCE_F32_OFFSET,
    FontBindingRequestHeader,
    resource_f32_offset
);
field_offset!(
    FONT_BINDING_RESOURCE_U32_OFFSET,
    FontBindingRequestHeader,
    resource_u32_offset
);
field_offset!(FONT_BINDING_RESERVED2, FontBindingRequestHeader, reserved2);
field_offset!(FONT_BINDING_STRIKE_PPEM, FontBindingStrikeRecord, ppem);
field_offset!(
    FONT_BINDING_STRIKE_RESERVED,
    FontBindingStrikeRecord,
    reserved
);
field_offset!(FONT_BINDING_RESOURCE_ID, FontBindingResourceRecord, id);
field_offset!(
    FONT_BINDING_RESOURCE_GENERATION,
    FontBindingResourceRecord,
    generation
);
field_offset!(FONT_BINDING_RESOURCE_KIND, FontBindingResourceRecord, kind);
field_offset!(
    FONT_BINDING_RESOURCE_RESERVED,
    FontBindingResourceRecord,
    reserved
);
field_offset!(
    FONT_BINDING_RESOURCE_REFERENCE,
    FontBindingResourceRecord,
    reference
);
field_offset!(CODEC_OPERATION_OPERAND0, CodecOperationRecord, operand0);
field_offset!(CODEC_OPERATION_OPERAND1, CodecOperationRecord, operand1);
field_offset!(CODEC_OPERATION_IMMEDIATE0, CodecOperationRecord, immediate0);
field_offset!(CODEC_OPERATION_IMMEDIATE1, CodecOperationRecord, immediate1);
field_offset!(CODEC_OPERATION_IMMEDIATE2, CodecOperationRecord, immediate2);
field_offset!(
    ENGINE_UPDATE_ABI_VERSION,
    EngineUpdateRequestHeader,
    abi_version
);
field_offset!(ENGINE_UPDATE_BATCH_ROOT_ID, EngineUpdateBatchEntry, root_id);
field_offset!(
    ENGINE_UPDATE_BATCH_REQUEST_LENGTH,
    EngineUpdateBatchEntry,
    request_length
);
field_offset!(
    ENGINE_UPDATE_BATCH_RESULT_POINTER,
    EngineUpdateBatchEntry,
    result_pointer
);
field_offset!(ENGINE_UPDATE_BATCH_STATUS, EngineUpdateBatchEntry, status);
field_offset!(
    ENGINE_UPDATE_BYTE_LENGTH,
    EngineUpdateRequestHeader,
    byte_length
);
field_offset!(ENGINE_UPDATE_ROOT_ID, EngineUpdateRequestHeader, root_id);
field_offset!(
    ENGINE_UPDATE_EXPECTED_ENGINE_REVISION,
    EngineUpdateRequestHeader,
    expected_engine_revision
);
field_offset!(
    ENGINE_UPDATE_CONSUMED_REVISION,
    EngineUpdateRequestHeader,
    consumed_revision
);
field_offset!(
    ENGINE_UPDATE_ACKNOWLEDGED_PUBLICATION_GENERATION,
    EngineUpdateRequestHeader,
    acknowledged_publication_generation
);
field_offset!(
    ENGINE_UPDATE_CODEC_HANDLE,
    EngineUpdateRequestHeader,
    codec_handle
);
field_offset!(
    ENGINE_UPDATE_CAPABILITY_SET,
    EngineUpdateRequestHeader,
    capability_set
);
field_offset!(ENGINE_UPDATE_FLAGS, EngineUpdateRequestHeader, flags);
field_offset!(
    ENGINE_UPDATE_SEMANTIC_VIEW_MASK,
    EngineUpdateRequestHeader,
    semantic_view_mask
);
field_offset!(
    ENGINE_UPDATE_MAX_CLUSTERS,
    EngineUpdateRequestHeader,
    max_clusters
);
field_offset!(
    ENGINE_UPDATE_MAX_LINES,
    EngineUpdateRequestHeader,
    max_lines
);
field_offset!(
    ENGINE_UPDATE_MAX_REGIONS,
    EngineUpdateRequestHeader,
    max_regions
);
field_offset!(
    ENGINE_UPDATE_MAX_EXCLUSIONS,
    EngineUpdateRequestHeader,
    max_exclusions
);
field_offset!(
    ENGINE_UPDATE_MAX_INLINE_OBJECTS,
    EngineUpdateRequestHeader,
    max_inline_objects
);
field_offset!(
    ENGINE_UPDATE_MAX_SLOTS_PER_BAND,
    EngineUpdateRequestHeader,
    max_slots_per_band
);
field_offset!(
    ENGINE_UPDATE_MAX_OUTPUT_BYTES,
    EngineUpdateRequestHeader,
    max_output_bytes
);
field_offset!(
    ENGINE_UPDATE_TEXT_MUTATIONS_OFFSET,
    EngineUpdateRequestHeader,
    text_mutations_offset
);
field_offset!(
    ENGINE_UPDATE_TEXT_MUTATION_COUNT,
    EngineUpdateRequestHeader,
    text_mutation_count
);
field_offset!(
    ENGINE_UPDATE_STYLE_MUTATIONS_OFFSET,
    EngineUpdateRequestHeader,
    style_mutations_offset
);
field_offset!(
    ENGINE_UPDATE_STYLE_MUTATION_COUNT,
    EngineUpdateRequestHeader,
    style_mutation_count
);
field_offset!(
    ENGINE_UPDATE_CONSTRAINTS_OFFSET,
    EngineUpdateRequestHeader,
    constraints_offset
);
field_offset!(
    ENGINE_UPDATE_CONSTRAINT_COUNT,
    EngineUpdateRequestHeader,
    constraint_count
);
field_offset!(
    ENGINE_UPDATE_REGIONS_OFFSET,
    EngineUpdateRequestHeader,
    regions_offset
);
field_offset!(
    ENGINE_UPDATE_REGION_COUNT,
    EngineUpdateRequestHeader,
    region_count
);
field_offset!(
    ENGINE_UPDATE_EXCLUSIONS_OFFSET,
    EngineUpdateRequestHeader,
    exclusions_offset
);
field_offset!(
    ENGINE_UPDATE_EXCLUSION_COUNT,
    EngineUpdateRequestHeader,
    exclusion_count
);
field_offset!(
    ENGINE_UPDATE_INLINE_OBJECTS_OFFSET,
    EngineUpdateRequestHeader,
    inline_objects_offset
);
field_offset!(
    ENGINE_UPDATE_INLINE_OBJECT_COUNT,
    EngineUpdateRequestHeader,
    inline_object_count
);
field_offset!(
    ENGINE_UPDATE_CODEC_PARAMETERS_OFFSET,
    EngineUpdateRequestHeader,
    codec_parameters_offset
);
field_offset!(
    ENGINE_UPDATE_CODEC_PARAMETERS_LENGTH,
    EngineUpdateRequestHeader,
    codec_parameters_length
);
field_offset!(
    ENGINE_UPDATE_MAX_PARAGRAPHS,
    EngineUpdateRequestHeader,
    max_paragraphs
);
field_offset!(
    ENGINE_UPDATE_PARAGRAPH_MUTATIONS_OFFSET,
    EngineUpdateRequestHeader,
    paragraph_mutations_offset
);
field_offset!(
    ENGINE_UPDATE_PARAGRAPH_MUTATION_COUNT,
    EngineUpdateRequestHeader,
    paragraph_mutation_count
);
field_offset!(
    ENGINE_UPDATE_PARAGRAPH_ORDER_MUTATIONS_OFFSET,
    EngineUpdateRequestHeader,
    paragraph_order_mutations_offset
);
field_offset!(
    ENGINE_UPDATE_PARAGRAPH_ORDER_MUTATION_COUNT,
    EngineUpdateRequestHeader,
    paragraph_order_mutation_count
);
field_offset!(
    ENGINE_PARAGRAPH_MUTATION_OPCODE,
    EngineParagraphMutationRecord,
    opcode
);
field_offset!(
    ENGINE_PARAGRAPH_MUTATION_FLAGS,
    EngineParagraphMutationRecord,
    flags
);
field_offset!(
    ENGINE_PARAGRAPH_MUTATION_RESERVED0,
    EngineParagraphMutationRecord,
    reserved0
);
field_offset!(
    ENGINE_PARAGRAPH_MUTATION_PARAGRAPH_ID,
    EngineParagraphMutationRecord,
    paragraph_id
);
field_offset!(
    ENGINE_PARAGRAPH_MUTATION_ORDER,
    EngineParagraphMutationRecord,
    order
);
field_offset!(
    ENGINE_PARAGRAPH_ORDER_MUTATION_PARAGRAPH_ID,
    EngineParagraphOrderMutationRecord,
    paragraph_id
);
field_offset!(
    ENGINE_PARAGRAPH_ORDER_MUTATION_ORDER_SCOPE,
    EngineParagraphOrderMutationRecord,
    order_scope
);
field_offset!(
    ENGINE_PARAGRAPH_ORDER_MUTATION_ORDER_RANK,
    EngineParagraphOrderMutationRecord,
    order_rank
);
field_offset!(
    ENGINE_TEXT_MUTATION_OPCODE,
    EngineTextMutationRecord,
    opcode
);
field_offset!(
    ENGINE_TEXT_MUTATION_ENCODING,
    EngineTextMutationRecord,
    encoding
);
field_offset!(
    ENGINE_TEXT_MUTATION_RESERVED0,
    EngineTextMutationRecord,
    reserved0
);
field_offset!(
    ENGINE_TEXT_MUTATION_TEXT_START,
    EngineTextMutationRecord,
    text_start
);
field_offset!(
    ENGINE_TEXT_MUTATION_DELETE_COUNT,
    EngineTextMutationRecord,
    delete_count
);
field_offset!(
    ENGINE_TEXT_MUTATION_INSERT_OFFSET,
    EngineTextMutationRecord,
    insert_offset
);
field_offset!(
    ENGINE_TEXT_MUTATION_INSERT_COUNT,
    EngineTextMutationRecord,
    insert_count
);
field_offset!(
    ENGINE_TEXT_MUTATION_PARAGRAPH_ID,
    EngineTextMutationRecord,
    paragraph_id
);
field_offset!(
    ENGINE_STYLE_MUTATION_OPCODE,
    EngineStyleMutationRecord,
    opcode
);
field_offset!(
    ENGINE_STYLE_MUTATION_DIRECTION,
    EngineStyleMutationRecord,
    direction
);
field_offset!(
    ENGINE_STYLE_MUTATION_DECORATION_STYLE,
    EngineStyleMutationRecord,
    decoration_style
);
field_offset!(
    ENGINE_STYLE_MUTATION_FLAGS,
    EngineStyleMutationRecord,
    flags
);
field_offset!(
    ENGINE_STYLE_MUTATION_STYLE_ID,
    EngineStyleMutationRecord,
    style_id
);
field_offset!(
    ENGINE_STYLE_MUTATION_CASCADE_ORDER,
    EngineStyleMutationRecord,
    cascade_order
);
field_offset!(
    ENGINE_STYLE_MUTATION_FIELD_MASK,
    EngineStyleMutationRecord,
    field_mask
);
field_offset!(
    ENGINE_STYLE_MUTATION_TEXT_START,
    EngineStyleMutationRecord,
    text_start
);
field_offset!(
    ENGINE_STYLE_MUTATION_TEXT_END,
    EngineStyleMutationRecord,
    text_end
);
field_offset!(
    ENGINE_STYLE_MUTATION_FONT_STACK_HANDLE,
    EngineStyleMutationRecord,
    font_stack_handle
);
field_offset!(
    ENGINE_STYLE_MUTATION_MATERIAL_ID,
    EngineStyleMutationRecord,
    material_id
);
field_offset!(
    ENGINE_STYLE_MUTATION_LANGUAGE_OFFSET,
    EngineStyleMutationRecord,
    language_offset
);
field_offset!(
    ENGINE_STYLE_MUTATION_LANGUAGE_LENGTH,
    EngineStyleMutationRecord,
    language_length
);
field_offset!(
    ENGINE_STYLE_MUTATION_FEATURE_COUNT,
    EngineStyleMutationRecord,
    feature_count
);
field_offset!(
    ENGINE_STYLE_MUTATION_FEATURES_OFFSET,
    EngineStyleMutationRecord,
    features_offset
);
field_offset!(
    ENGINE_STYLE_MUTATION_FONT_SIZE,
    EngineStyleMutationRecord,
    font_size
);
field_offset!(
    ENGINE_STYLE_MUTATION_LINE_HEIGHT,
    EngineStyleMutationRecord,
    line_height
);
field_offset!(
    ENGINE_STYLE_MUTATION_LETTER_SPACING,
    EngineStyleMutationRecord,
    letter_spacing
);
field_offset!(
    ENGINE_STYLE_MUTATION_WORD_SPACING,
    EngineStyleMutationRecord,
    word_spacing
);
field_offset!(
    ENGINE_STYLE_MUTATION_BASELINE_SHIFT,
    EngineStyleMutationRecord,
    baseline_shift
);
field_offset!(
    ENGINE_STYLE_MUTATION_RASTER_PIXEL_RATIO,
    EngineStyleMutationRecord,
    raster_pixel_ratio
);
field_offset!(
    ENGINE_STYLE_MUTATION_FOREGROUND_RGBA,
    EngineStyleMutationRecord,
    foreground_rgba
);
field_offset!(
    ENGINE_STYLE_MUTATION_DECORATION_RGBA,
    EngineStyleMutationRecord,
    decoration_rgba
);
field_offset!(
    ENGINE_STYLE_MUTATION_DECORATION_FLAGS,
    EngineStyleMutationRecord,
    decoration_flags
);
field_offset!(
    ENGINE_STYLE_MUTATION_DECORATION_THICKNESS,
    EngineStyleMutationRecord,
    decoration_thickness
);
field_offset!(
    ENGINE_STYLE_MUTATION_DECORATION_OFFSET,
    EngineStyleMutationRecord,
    decoration_offset
);
field_offset!(
    ENGINE_STYLE_MUTATION_OPACITY,
    EngineStyleMutationRecord,
    opacity
);
field_offset!(
    ENGINE_STYLE_MUTATION_OUTLINE_RGBA,
    EngineStyleMutationRecord,
    outline_rgba
);
field_offset!(
    ENGINE_STYLE_MUTATION_OUTLINE_WIDTH,
    EngineStyleMutationRecord,
    outline_width
);
field_offset!(
    ENGINE_STYLE_MUTATION_SHADOW_RGBA,
    EngineStyleMutationRecord,
    shadow_rgba
);
field_offset!(
    ENGINE_STYLE_MUTATION_SHADOW_OFFSET_X,
    EngineStyleMutationRecord,
    shadow_offset_x
);
field_offset!(
    ENGINE_STYLE_MUTATION_SHADOW_OFFSET_Y,
    EngineStyleMutationRecord,
    shadow_offset_y
);
field_offset!(
    ENGINE_STYLE_MUTATION_PARAGRAPH_ID,
    EngineStyleMutationRecord,
    paragraph_id
);
field_offset!(
    ENGINE_CONSTRAINT_FLOW_THREAD_ID,
    EngineConstraintRecord,
    flow_thread_id
);
field_offset!(
    ENGINE_CONSTRAINT_GEOMETRY_REVISION,
    EngineConstraintRecord,
    geometry_revision
);
field_offset!(ENGINE_CONSTRAINT_WIDTH, EngineConstraintRecord, width);
field_offset!(ENGINE_CONSTRAINT_HEIGHT, EngineConstraintRecord, height);
field_offset!(
    ENGINE_CONSTRAINT_VIEWPORT_BLOCK_START,
    EngineConstraintRecord,
    viewport_block_start
);
field_offset!(
    ENGINE_CONSTRAINT_VIEWPORT_BLOCK_END,
    EngineConstraintRecord,
    viewport_block_end
);
field_offset!(
    ENGINE_CONSTRAINT_RESUME_BLOCK_OFFSET,
    EngineConstraintRecord,
    resume_block_offset
);
field_offset!(
    ENGINE_CONSTRAINT_MAX_LINES,
    EngineConstraintRecord,
    max_lines
);
field_offset!(
    ENGINE_CONSTRAINT_REGION_START,
    EngineConstraintRecord,
    region_start
);
field_offset!(
    ENGINE_CONSTRAINT_RESUME_CLUSTER,
    EngineConstraintRecord,
    resume_cluster
);
field_offset!(
    ENGINE_CONSTRAINT_REGION_COUNT,
    EngineConstraintRecord,
    region_count
);
field_offset!(
    ENGINE_CONSTRAINT_RESUME_REGION,
    EngineConstraintRecord,
    resume_region
);
field_offset!(
    ENGINE_CONSTRAINT_WIDTH_MODE,
    EngineConstraintRecord,
    width_mode
);
field_offset!(
    ENGINE_CONSTRAINT_HEIGHT_MODE,
    EngineConstraintRecord,
    height_mode
);
field_offset!(ENGINE_CONSTRAINT_WRAP, EngineConstraintRecord, wrap);
field_offset!(ENGINE_CONSTRAINT_ALIGN, EngineConstraintRecord, align);
field_offset!(ENGINE_CONSTRAINT_OVERFLOW, EngineConstraintRecord, overflow);
field_offset!(
    ENGINE_CONSTRAINT_BLOCK_ALIGN,
    EngineConstraintRecord,
    block_align
);
field_offset!(ENGINE_CONSTRAINT_FLAGS, EngineConstraintRecord, flags);
field_offset!(
    ENGINE_CONSTRAINT_PARAGRAPH_ID,
    EngineConstraintRecord,
    paragraph_id
);
field_offset!(
    ENGINE_CONSTRAINT_FIRST_LINE_INDENT,
    EngineConstraintRecord,
    first_line_indent
);
field_offset!(
    ENGINE_CONSTRAINT_SPACE_BEFORE,
    EngineConstraintRecord,
    space_before
);
field_offset!(
    ENGINE_CONSTRAINT_SPACE_AFTER,
    EngineConstraintRecord,
    space_after
);
field_offset!(
    ENGINE_CONSTRAINT_JUSTIFY_MIN_WORD_SPACE_RATIO,
    EngineConstraintRecord,
    justify_min_word_space_ratio
);
field_offset!(
    ENGINE_CONSTRAINT_JUSTIFY_MAX_WORD_SPACE_RATIO,
    EngineConstraintRecord,
    justify_max_word_space_ratio
);
field_offset!(
    ENGINE_CONSTRAINT_JUSTIFY_LETTER_SPACE_EXPANSION,
    EngineConstraintRecord,
    justify_letter_space_expansion
);
field_offset!(
    ENGINE_CONSTRAINT_LAST_LINE,
    EngineConstraintRecord,
    last_line
);
field_offset!(
    ENGINE_CONSTRAINT_DROP_CAP_LINES,
    EngineConstraintRecord,
    drop_cap_lines
);
field_offset!(
    ENGINE_CONSTRAINT_DROP_CAP_ALIGNMENT,
    EngineConstraintRecord,
    drop_cap_alignment
);
field_offset!(
    ENGINE_CONSTRAINT_DROP_CAP_SIDE,
    EngineConstraintRecord,
    drop_cap_side
);
field_offset!(
    ENGINE_CONSTRAINT_DROP_CAP_MARGIN_INLINE,
    EngineConstraintRecord,
    drop_cap_margin_inline
);
field_offset!(
    ENGINE_CONSTRAINT_DROP_CAP_MARGIN_BLOCK,
    EngineConstraintRecord,
    drop_cap_margin_block
);
field_offset!(
    ENGINE_CONSTRAINT_DROP_CAP_VERTICES_OFFSET,
    EngineConstraintRecord,
    drop_cap_vertices_offset
);
field_offset!(
    ENGINE_CONSTRAINT_DROP_CAP_VERTEX_COUNT,
    EngineConstraintRecord,
    drop_cap_vertex_count
);
field_offset!(
    ENGINE_CONSTRAINT_DROP_CAP_RESERVED,
    EngineConstraintRecord,
    drop_cap_reserved
);
field_offset!(ENGINE_FLOW_VERTEX_INLINE, EngineFlowVertexRecord, inline);
field_offset!(ENGINE_FLOW_VERTEX_BLOCK, EngineFlowVertexRecord, block);
field_offset!(ENGINE_REGION_ID, EngineRegionRecord, id);
field_offset!(
    ENGINE_REGION_GEOMETRY_REVISION,
    EngineRegionRecord,
    geometry_revision
);
field_offset!(
    ENGINE_REGION_TRANSFORM_INDEX,
    EngineRegionRecord,
    transform_index
);
field_offset!(
    ENGINE_REGION_VERTICES_OFFSET,
    EngineRegionRecord,
    vertices_offset
);
field_offset!(ENGINE_REGION_VERTEX_COUNT, EngineRegionRecord, vertex_count);
field_offset!(
    ENGINE_REGION_EXCLUSION_START,
    EngineRegionRecord,
    exclusion_start
);
field_offset!(
    ENGINE_REGION_EXCLUSION_COUNT,
    EngineRegionRecord,
    exclusion_count
);
field_offset!(ENGINE_REGION_FLAGS, EngineRegionRecord, flags);
field_offset!(ENGINE_REGION_SHAPE, EngineRegionRecord, shape);
field_offset!(ENGINE_REGION_WRITING_MODE, EngineRegionRecord, writing_mode);
field_offset!(
    ENGINE_REGION_TEXT_ORIENTATION,
    EngineRegionRecord,
    text_orientation
);
field_offset!(ENGINE_REGION_RESERVED0, EngineRegionRecord, reserved0);
field_offset!(ENGINE_REGION_INLINE_START, EngineRegionRecord, inline_start);
field_offset!(ENGINE_REGION_BLOCK_START, EngineRegionRecord, block_start);
field_offset!(ENGINE_REGION_INLINE_END, EngineRegionRecord, inline_end);
field_offset!(ENGINE_REGION_BLOCK_END, EngineRegionRecord, block_end);
field_offset!(
    ENGINE_REGION_CLIP_INLINE_START,
    EngineRegionRecord,
    clip_inline_start
);
field_offset!(
    ENGINE_REGION_CLIP_BLOCK_START,
    EngineRegionRecord,
    clip_block_start
);
field_offset!(
    ENGINE_REGION_CLIP_INLINE_END,
    EngineRegionRecord,
    clip_inline_end
);
field_offset!(
    ENGINE_REGION_CLIP_BLOCK_END,
    EngineRegionRecord,
    clip_block_end
);
field_offset!(ENGINE_EXCLUSION_ID, EngineExclusionRecord, id);
field_offset!(ENGINE_EXCLUSION_REGION_ID, EngineExclusionRecord, region_id);
field_offset!(
    ENGINE_EXCLUSION_GEOMETRY_REVISION,
    EngineExclusionRecord,
    geometry_revision
);
field_offset!(
    ENGINE_EXCLUSION_VERTICES_OFFSET,
    EngineExclusionRecord,
    vertices_offset
);
field_offset!(
    ENGINE_EXCLUSION_VERTEX_COUNT,
    EngineExclusionRecord,
    vertex_count
);
field_offset!(ENGINE_EXCLUSION_FLAGS, EngineExclusionRecord, flags);
field_offset!(ENGINE_EXCLUSION_SHAPE, EngineExclusionRecord, shape);
field_offset!(ENGINE_EXCLUSION_WRAP_SIDE, EngineExclusionRecord, wrap_side);
field_offset!(ENGINE_EXCLUSION_RESERVED0, EngineExclusionRecord, reserved0);
field_offset!(
    ENGINE_EXCLUSION_INLINE_START,
    EngineExclusionRecord,
    inline_start
);
field_offset!(
    ENGINE_EXCLUSION_BLOCK_START,
    EngineExclusionRecord,
    block_start
);
field_offset!(
    ENGINE_EXCLUSION_INLINE_END,
    EngineExclusionRecord,
    inline_end
);
field_offset!(ENGINE_EXCLUSION_BLOCK_END, EngineExclusionRecord, block_end);
field_offset!(
    ENGINE_EXCLUSION_MARGIN_INLINE,
    EngineExclusionRecord,
    margin_inline
);
field_offset!(
    ENGINE_EXCLUSION_MARGIN_BLOCK,
    EngineExclusionRecord,
    margin_block
);
field_offset!(ENGINE_INLINE_OBJECT_ID, EngineInlineObjectRecord, id);
field_offset!(
    ENGINE_INLINE_OBJECT_CONTENT_REVISION,
    EngineInlineObjectRecord,
    content_revision
);
field_offset!(
    ENGINE_INLINE_OBJECT_TEXT_OFFSET,
    EngineInlineObjectRecord,
    text_offset
);
field_offset!(
    ENGINE_INLINE_OBJECT_MATERIAL_ID,
    EngineInlineObjectRecord,
    material_id
);
field_offset!(
    ENGINE_INLINE_OBJECT_RESOURCE_ID,
    EngineInlineObjectRecord,
    resource_id
);
field_offset!(
    ENGINE_INLINE_OBJECT_RESOURCE_GENERATION,
    EngineInlineObjectRecord,
    resource_generation
);
field_offset!(
    ENGINE_INLINE_OBJECT_INLINE_EXTENT,
    EngineInlineObjectRecord,
    inline_extent
);
field_offset!(
    ENGINE_INLINE_OBJECT_BLOCK_EXTENT,
    EngineInlineObjectRecord,
    block_extent
);
field_offset!(
    ENGINE_INLINE_OBJECT_BASELINE_OFFSET,
    EngineInlineObjectRecord,
    baseline_offset
);
field_offset!(
    ENGINE_INLINE_OBJECT_MARGIN_INLINE_START,
    EngineInlineObjectRecord,
    margin_inline_start
);
field_offset!(
    ENGINE_INLINE_OBJECT_MARGIN_INLINE_END,
    EngineInlineObjectRecord,
    margin_inline_end
);
field_offset!(
    ENGINE_INLINE_OBJECT_MARGIN_BLOCK_START,
    EngineInlineObjectRecord,
    margin_block_start
);
field_offset!(
    ENGINE_INLINE_OBJECT_MARGIN_BLOCK_END,
    EngineInlineObjectRecord,
    margin_block_end
);
field_offset!(
    ENGINE_INLINE_OBJECT_BASELINE_ALIGNMENT,
    EngineInlineObjectRecord,
    baseline_alignment
);
field_offset!(ENGINE_INLINE_OBJECT_FLAGS, EngineInlineObjectRecord, flags);
field_offset!(
    ENGINE_INLINE_OBJECT_RESERVED0,
    EngineInlineObjectRecord,
    reserved0
);
field_offset!(
    ENGINE_INLINE_OBJECT_PARAGRAPH_ID,
    EngineInlineObjectRecord,
    paragraph_id
);
field_offset!(ENGINE_RESULT_ABI_VERSION, EngineResultHeader, abi_version);
field_offset!(ENGINE_RESULT_BYTE_LENGTH, EngineResultHeader, byte_length);
field_offset!(ENGINE_RESULT_STATUS, EngineResultHeader, status);
field_offset!(ENGINE_RESULT_FLAGS, EngineResultHeader, flags);
field_offset!(ENGINE_RESULT_ROOT_ID, EngineResultHeader, root_id);
field_offset!(
    ENGINE_RESULT_ENGINE_REVISION,
    EngineResultHeader,
    engine_revision
);
field_offset!(ENGINE_RESULT_REVISION, EngineResultHeader, revision);
field_offset!(
    ENGINE_RESULT_REQUIRED_BASE_REVISION,
    EngineResultHeader,
    required_base_revision
);
field_offset!(
    ENGINE_RESULT_PUBLICATION_GENERATION,
    EngineResultHeader,
    publication_generation
);
field_offset!(
    ENGINE_RESULT_REQUEST_CAPACITY,
    EngineResultHeader,
    request_capacity
);
field_offset!(
    ENGINE_RESULT_REQUIRED_REQUEST_CAPACITY,
    EngineResultHeader,
    required_request_capacity
);
field_offset!(
    ENGINE_RESULT_RESULT_CAPACITY,
    EngineResultHeader,
    result_capacity
);
field_offset!(
    ENGINE_RESULT_REQUIRED_RESULT_CAPACITY,
    EngineResultHeader,
    required_result_capacity
);
field_offset!(ENGINE_RESULT_CODEC_HANDLE, EngineResultHeader, codec_handle);
field_offset!(
    ENGINE_RESULT_CAPABILITY_SET,
    EngineResultHeader,
    capability_set
);
field_offset!(
    ENGINE_RESULT_CODEC_FINGERPRINT_LOW,
    EngineResultHeader,
    codec_fingerprint_low
);
field_offset!(
    ENGINE_RESULT_CODEC_FINGERPRINT_HIGH,
    EngineResultHeader,
    codec_fingerprint_high
);
field_offset!(
    ENGINE_RESULT_SEMANTICS_OFFSET,
    EngineResultHeader,
    semantic_views_offset
);
field_offset!(
    ENGINE_RESULT_SEMANTICS_COUNT,
    EngineResultHeader,
    semantic_view_count
);
field_offset!(
    ENGINE_RESULT_RESOURCES_OFFSET,
    EngineResultHeader,
    resources_offset
);
field_offset!(
    ENGINE_RESULT_RESOURCE_COUNT,
    EngineResultHeader,
    resource_count
);
field_offset!(
    ENGINE_RESULT_BUFFERS_OFFSET,
    EngineResultHeader,
    buffers_offset
);
field_offset!(ENGINE_RESULT_BUFFER_COUNT, EngineResultHeader, buffer_count);
field_offset!(
    ENGINE_RESULT_PATCHES_OFFSET,
    EngineResultHeader,
    patches_offset
);
field_offset!(ENGINE_RESULT_PATCH_COUNT, EngineResultHeader, patch_count);
field_offset!(
    ENGINE_RESULT_PRIMITIVES_OFFSET,
    EngineResultHeader,
    primitives_offset
);
field_offset!(
    ENGINE_RESULT_PRIMITIVE_COUNT,
    EngineResultHeader,
    primitive_count
);
field_offset!(ENGINE_RESULT_DRAWS_OFFSET, EngineResultHeader, draws_offset);
field_offset!(ENGINE_RESULT_DRAW_COUNT, EngineResultHeader, draw_count);
field_offset!(
    ENGINE_RESULT_RETIREMENTS_OFFSET,
    EngineResultHeader,
    retirements_offset
);
field_offset!(
    ENGINE_RESULT_RETIREMENT_COUNT,
    EngineResultHeader,
    retirement_count
);
field_offset!(
    ENGINE_RESULT_DIAGNOSTICS_OFFSET,
    EngineResultHeader,
    diagnostics_offset
);
field_offset!(
    ENGINE_RESULT_DIAGNOSTIC_COUNT,
    EngineResultHeader,
    diagnostic_count
);
field_offset!(
    ENGINE_RESULT_FAULT_PARAGRAPH_ID,
    EngineResultHeader,
    fault_paragraph_id
);
field_offset!(
    ENGINE_RESULT_FAULT_STYLE_ID,
    EngineResultHeader,
    fault_style_id
);
field_offset!(SEMANTIC_ID, SemanticRecord, id);
field_offset!(SEMANTIC_KIND, SemanticRecord, kind);
field_offset!(SEMANTIC_FLAGS, SemanticRecord, flags);
field_offset!(SEMANTIC_PARENT_ID, SemanticRecord, parent_id);
field_offset!(SEMANTIC_TEXT_START, SemanticRecord, text_start);
field_offset!(SEMANTIC_TEXT_END, SemanticRecord, text_end);
field_offset!(SEMANTIC_ITEM_START, SemanticRecord, item_start);
field_offset!(SEMANTIC_ITEM_COUNT, SemanticRecord, item_count);
field_offset!(SEMANTIC_INLINE_START, SemanticRecord, inline_start);
field_offset!(SEMANTIC_BLOCK_START, SemanticRecord, block_start);
field_offset!(SEMANTIC_INLINE_EXTENT, SemanticRecord, inline_extent);
field_offset!(SEMANTIC_BLOCK_EXTENT, SemanticRecord, block_extent);
field_offset!(SEMANTIC_INLINE_ADVANCE, SemanticRecord, inline_advance);
field_offset!(SEMANTIC_INK_INLINE_START, SemanticRecord, ink_inline_start);
field_offset!(SEMANTIC_INK_BLOCK_START, SemanticRecord, ink_block_start);
field_offset!(
    SEMANTIC_INK_INLINE_EXTENT,
    SemanticRecord,
    ink_inline_extent
);
field_offset!(SEMANTIC_INK_BLOCK_EXTENT, SemanticRecord, ink_block_extent);
field_offset!(SEMANTIC_CAP_HEIGHT_TOP, SemanticRecord, cap_height_top);
field_offset!(SEMANTIC_X_HEIGHT_TOP, SemanticRecord, x_height_top);
field_offset!(SEMANTIC_ASCENT, SemanticRecord, ascent);
field_offset!(
    SEMANTIC_MIN_CONTENT_WIDTH,
    SemanticRecord,
    min_content_width
);
field_offset!(
    SEMANTIC_MAX_CONTENT_WIDTH,
    SemanticRecord,
    max_content_width
);
field_offset!(
    BORROWED_LAYOUT_GENERATION,
    BorrowedLayoutDescriptor,
    generation
);
field_offset!(BORROWED_LAYOUT_ROOT_ID, BorrowedLayoutDescriptor, root_id);
field_offset!(
    BORROWED_LAYOUT_PARAGRAPH_ID,
    BorrowedLayoutDescriptor,
    paragraph_id
);
field_offset!(
    BORROWED_LAYOUT_GLYPH_COUNT,
    BorrowedLayoutDescriptor,
    glyph_count
);
field_offset!(TEXT_QUERY_FLAGS, TextQueryResult, flags);
field_offset!(TEXT_QUERY_OFFSET, TextQueryResult, offset);
field_offset!(TEXT_QUERY_END, TextQueryResult, end);
field_offset!(TEXT_QUERY_LINE, TextQueryResult, line);
field_offset!(TEXT_QUERY_LEVEL, TextQueryResult, level);
field_offset!(TEXT_QUERY_X, TextQueryResult, x);
field_offset!(TEXT_QUERY_Y, TextQueryResult, y);
field_offset!(TEXT_QUERY_WIDTH, TextQueryResult, width);
field_offset!(TEXT_QUERY_HEIGHT, TextQueryResult, height);
field_offset!(TEXT_QUERY_SECONDARY_X, TextQueryResult, secondary_x);
field_offset!(TEXT_QUERY_SECONDARY_Y, TextQueryResult, secondary_y);
field_offset!(
    TEXT_QUERY_SECONDARY_HEIGHT,
    TextQueryResult,
    secondary_height
);
field_offset!(TEXT_QUERY_ERROR_OFFSET, TextQueryResult, error_offset);
field_offset!(TEXT_QUERY_ERROR_DETAIL, TextQueryResult, error_detail);
field_offset!(
    TEXT_QUERY_ERROR_TEXT_LENGTH,
    TextQueryResult,
    error_text_length
);
field_offset!(TEXT_QUERY_ERROR_BEFORE, TextQueryResult, error_before);
field_offset!(TEXT_QUERY_ERROR_AFTER, TextQueryResult, error_after);
field_offset!(TEXT_RECT_X, Rect, x);
field_offset!(TEXT_RECT_Y, Rect, y);
field_offset!(TEXT_RECT_WIDTH, Rect, width);
field_offset!(TEXT_RECT_HEIGHT, Rect, height);
field_offset!(BORROWED_GLYPH_STABLE_ID, SemanticGlyph, stable_id);
field_offset!(BORROWED_GLYPH_FONT_HANDLE, SemanticGlyph, font_handle);
field_offset!(BORROWED_GLYPH_CLUSTER, SemanticGlyph, cluster);
field_offset!(BORROWED_GLYPH_GLYPH_ID, SemanticGlyph, glyph_id);
field_offset!(BORROWED_GLYPH_FLAGS, SemanticGlyph, flags);
field_offset!(BORROWED_GLYPH_BIDI_LEVEL, SemanticGlyph, bidi_level);
field_offset!(BORROWED_GLYPH_FONT_SIZE, SemanticGlyph, font_size);
field_offset!(BORROWED_GLYPH_INLINE_ORIGIN, SemanticGlyph, inline_origin);
field_offset!(BORROWED_GLYPH_BLOCK_ORIGIN, SemanticGlyph, block_origin);
field_offset!(BORROWED_GLYPH_INLINE_ADVANCE, SemanticGlyph, inline_advance);
field_offset!(
    BORROWED_GLYPH_INK_INLINE_START,
    SemanticGlyph,
    ink_inline_start
);
field_offset!(
    BORROWED_GLYPH_INK_BLOCK_START,
    SemanticGlyph,
    ink_block_start
);
field_offset!(
    BORROWED_GLYPH_INK_INLINE_EXTENT,
    SemanticGlyph,
    ink_inline_extent
);
field_offset!(
    BORROWED_GLYPH_INK_BLOCK_EXTENT,
    SemanticGlyph,
    ink_block_extent
);
field_offset!(RESOURCE_ID, ResourceRecord, id);
field_offset!(RESOURCE_GENERATION, ResourceRecord, generation);
field_offset!(RESOURCE_TECHNIQUE_ID, ResourceRecord, technique_id);
field_offset!(RESOURCE_KIND, ResourceRecord, resource_kind);
field_offset!(RESOURCE_ACTION, ResourceRecord, action);
field_offset!(RESOURCE_FLAGS, ResourceRecord, flags);
field_offset!(RESOURCE_REFERENCE_ID, ResourceRecord, reference_id);
field_offset!(RESOURCE_LOWER_BOUND, ResourceRecord, lower_bound);
field_offset!(RESOURCE_UPPER_BOUND, ResourceRecord, upper_bound);
field_offset!(RESOURCE_AUXILIARY0, ResourceRecord, auxiliary0);
field_offset!(RESOURCE_AUXILIARY1, ResourceRecord, auxiliary1);
field_offset!(BUFFER_ID, BufferRecord, id);
field_offset!(BUFFER_GENERATION, BufferRecord, generation);
field_offset!(BUFFER_PROGRAM_ID, BufferRecord, program_id);
field_offset!(BUFFER_CODEC_BUFFER_ID, BufferRecord, codec_buffer_id);
field_offset!(BUFFER_SCALAR_TYPE, BufferRecord, scalar_type);
field_offset!(BUFFER_VECTOR_WIDTH, BufferRecord, vector_width);
field_offset!(BUFFER_STRATEGY, BufferRecord, strategy);
field_offset!(BUFFER_FLAGS, BufferRecord, flags);
field_offset!(BUFFER_LIVE_RECORDS, BufferRecord, live_records);
field_offset!(BUFFER_CAPACITY_RECORDS, BufferRecord, capacity_records);
field_offset!(BUFFER_BYTE_LENGTH, BufferRecord, byte_length);
field_offset!(PATCH_OPCODE, PatchRecord, opcode);
field_offset!(PATCH_FLAGS, PatchRecord, flags);
field_offset!(PATCH_BUFFER_ID, PatchRecord, buffer_id);
field_offset!(PATCH_BUFFER_GENERATION, PatchRecord, buffer_generation);
field_offset!(PATCH_DESTINATION_OFFSET, PatchRecord, destination_offset);
field_offset!(PATCH_BYTE_LENGTH, PatchRecord, byte_length);
field_offset!(PATCH_PAYLOAD_OFFSET, PatchRecord, payload_start);
field_offset!(PATCH_SOURCE_BUFFER_ID, PatchRecord, source_buffer_id);
field_offset!(PATCH_SOURCE_OFFSET, PatchRecord, source_offset);
field_offset!(PATCH_FILL_VALUE, PatchRecord, fill_value);
field_offset!(PRIMITIVE_ID, PrimitiveRecord, id);
field_offset!(PRIMITIVE_KIND, PrimitiveRecord, kind);
field_offset!(PRIMITIVE_FLAGS, PrimitiveRecord, flags);
field_offset!(PRIMITIVE_TECHNIQUE_ID, PrimitiveRecord, technique_id);
field_offset!(PRIMITIVE_RESOURCE_ID, PrimitiveRecord, resource_id);
field_offset!(
    PRIMITIVE_RESOURCE_GENERATION,
    PrimitiveRecord,
    resource_generation
);
field_offset!(PRIMITIVE_PROGRAM_ID, PrimitiveRecord, program_id);
field_offset!(PRIMITIVE_PROGRAM_VARIANT, PrimitiveRecord, program_variant);
field_offset!(PRIMITIVE_RECORD_COUNT, PrimitiveRecord, record_count);
field_offset!(PRIMITIVE_BUFFER_ID, PrimitiveRecord, buffer_id);
field_offset!(PRIMITIVE_RECORD_INDEX, PrimitiveRecord, record_index);
field_offset!(PRIMITIVE_LOGICAL_ORDER, PrimitiveRecord, logical_order);
field_offset!(PRIMITIVE_CLIP_ID, PrimitiveRecord, clip_id);
field_offset!(PRIMITIVE_SEMANTIC_ID, PrimitiveRecord, semantic_id);
field_offset!(PRIMITIVE_INLINE_START, PrimitiveRecord, inline_start);
field_offset!(PRIMITIVE_BLOCK_START, PrimitiveRecord, block_start);
field_offset!(PRIMITIVE_INLINE_EXTENT, PrimitiveRecord, inline_extent);
field_offset!(PRIMITIVE_BLOCK_EXTENT, PrimitiveRecord, block_extent);
field_offset!(DRAW_ID, DrawRecord, id);
field_offset!(DRAW_PROGRAM_ID, DrawRecord, program_id);
field_offset!(DRAW_PROGRAM_VARIANT, DrawRecord, program_variant);
field_offset!(DRAW_FLAGS, DrawRecord, flags);
field_offset!(DRAW_MATERIAL_ID, DrawRecord, material_id);
field_offset!(DRAW_CLIP_ID, DrawRecord, clip_id);
field_offset!(DRAW_DEPTH_KEY, DrawRecord, depth_key);
field_offset!(DRAW_TRANSFORM_ID, DrawRecord, transform_id);
field_offset!(DRAW_PRIMITIVE_START, DrawRecord, primitive_start);
field_offset!(DRAW_PRIMITIVE_COUNT, DrawRecord, primitive_count);
field_offset!(DRAW_BUFFER_START, DrawRecord, buffer_start);
field_offset!(DRAW_BUFFER_COUNT, DrawRecord, buffer_count);
field_offset!(DRAW_RESOURCE_START, DrawRecord, resource_start);
field_offset!(DRAW_RESOURCE_COUNT, DrawRecord, resource_count);
field_offset!(DRAW_ORDER_TOKEN, DrawRecord, order_token);
field_offset!(RETIREMENT_KIND, RetirementRecord, kind);
field_offset!(RETIREMENT_FLAGS, RetirementRecord, flags);
field_offset!(RETIREMENT_ID, RetirementRecord, id);
field_offset!(RETIREMENT_GENERATION, RetirementRecord, generation);
field_offset!(RETIREMENT_BYTE_OFFSET, RetirementRecord, byte_offset);
field_offset!(RETIREMENT_BYTE_LENGTH, RetirementRecord, byte_length);
field_offset!(DIAGNOSTIC_CODE, DiagnosticRecord, code);
field_offset!(DIAGNOSTIC_SEVERITY, DiagnosticRecord, severity);
field_offset!(DIAGNOSTIC_PHASE, DiagnosticRecord, phase);
field_offset!(DIAGNOSTIC_SUBJECT_ID, DiagnosticRecord, subject_id);
field_offset!(DIAGNOSTIC_VALUE0, DiagnosticRecord, value0);
field_offset!(DIAGNOSTIC_VALUE1, DiagnosticRecord, value1);
field_offset!(
    DIAGNOSTIC_DURATION_NANOS_LOW,
    DiagnosticRecord,
    duration_nanos_low
);
field_offset!(
    DIAGNOSTIC_DURATION_NANOS_HIGH,
    DiagnosticRecord,
    duration_nanos_high
);
field_offset!(FEATURE_TAG, FeatureRecord, tag);
field_offset!(FEATURE_VALUE, FeatureRecord, value);
field_offset!(FEATURE_START, FeatureRecord, start);
field_offset!(FEATURE_END, FeatureRecord, end);

pub fn json() -> String {
    json!({
        "name": "pmndrs-glyph-shaper",
        "version": ABI_VERSION,
        "endianness": "little",
        "pointerWidth": 32,
        "memory": "memory",
        "versions": {
            "shaper": SHAPER_VERSION,
            "harfrust": HARFRUST_VERSION,
            "harfrustCommit": HARFRUST_COMMIT,
            "unicode": UNICODE_VERSION,
            "fontFormat": 0
        },
        "functions": {
            "abiVersion": "pmndrs_glyph_shaper_abi_version",
            "initialize": "pmndrs_glyph_shaper_initialize",
            "allocate": "pmndrs_glyph_shaper_alloc",
            "deallocate": "pmndrs_glyph_shaper_dealloc",
            "registerFont": "pmndrs_glyph_shaper_register_font",
            "disposeFont": "pmndrs_glyph_shaper_dispose_font",
            "fontCount": "pmndrs_glyph_shaper_font_count",
            "retainedFontBytes": "pmndrs_glyph_shaper_retained_font_bytes",
            "shapePlanCount": "pmndrs_glyph_shaper_shape_plan_count",
            "registerFontStack": "pmndrs_glyph_engine_register_font_stack",
            "disposeFontStack": "pmndrs_glyph_engine_dispose_font_stack",
            "fontStackCount": "pmndrs_glyph_engine_font_stack_count",
            "registerFontBinding": "pmndrs_glyph_engine_register_font_binding",
            "disposeFontBinding": "pmndrs_glyph_engine_dispose_font_binding",
            "fontBindingCount": "pmndrs_glyph_engine_font_binding_count",
            "registerCodec": "pmndrs_glyph_engine_register_codec",
            "disposeCodec": "pmndrs_glyph_engine_dispose_codec",
            "codecCount": "pmndrs_glyph_engine_codec_count",
            "createRoot": "pmndrs_glyph_engine_create_root",
            "reserveRoot": "pmndrs_glyph_engine_reserve_root",
            "resetRoot": "pmndrs_glyph_engine_reset_root",
            "disposeRoot": "pmndrs_glyph_engine_dispose_root",
            "rootCount": "pmndrs_glyph_engine_root_count",
            "requestPointer": "pmndrs_glyph_engine_request_ptr",
            "requestCapacity": "pmndrs_glyph_engine_request_capacity",
            "reserveUpdateBatch": "pmndrs_glyph_engine_reserve_update_batch",
            "updateBatchPointer": "pmndrs_glyph_engine_update_batch_ptr",
            "updateBatchCapacity": "pmndrs_glyph_engine_update_batch_capacity",
            "textUpdate": "pmndrs_glyph_engine_update",
            "textUpdateBatch": "pmndrs_glyph_engine_update_batch",
            "measureParagraph": "pmndrs_glyph_engine_measure_paragraph",
            "prepareBatch": "pmndrs_glyph_engine_prepare_batch",
            "borrowParagraphLayout": "pmndrs_glyph_engine_borrow_paragraph_layout",
            "borrowParagraphGlyphs": "pmndrs_glyph_engine_borrow_paragraph_glyphs",
            "copyGlyphs": "pmndrs_glyph_engine_copy_glyphs",
            "copyDecorations": "pmndrs_glyph_engine_copy_decorations",
            "textQueryPointer": "pmndrs_glyph_engine_text_query_ptr",
            "textRectsPointer": "pmndrs_glyph_engine_text_rects_ptr",
            "textCaret": "pmndrs_glyph_engine_text_caret",
            "textHitTest": "pmndrs_glyph_engine_text_hit_test",
            "textMove": "pmndrs_glyph_engine_text_move",
            "textBoundary": "pmndrs_glyph_engine_text_boundary",
            "textRangeRects": "pmndrs_glyph_engine_text_range_rects",
            "textCheckRange": "pmndrs_glyph_engine_text_check_range"
        },
        "layouts": {
            "codecRequest": {
                "size": CODEC_REQUEST_HEADER_SIZE,
                "alignment": CODEC_REQUEST_HEADER_ALIGNMENT,
                "byteLength": CODEC_BYTE_LENGTH,
                "capabilitySetsOffset": CODEC_CAPABILITY_SETS_OFFSET,
                "capabilitySetCount": CODEC_CAPABILITY_SET_COUNT,
                "programsOffset": CODEC_PROGRAMS_OFFSET,
                "programCount": CODEC_PROGRAM_COUNT,
                "buffersOffset": CODEC_BUFFERS_OFFSET,
                "bufferCount": CODEC_BUFFER_COUNT,
                "operationsOffset": CODEC_OPERATIONS_OFFSET,
                "operationCount": CODEC_OPERATION_COUNT,
                "inputsOffset": CODEC_INPUTS_OFFSET,
                "inputCount": CODEC_INPUT_COUNT
            },
            "codecCapabilitySet": {
                "size": CODEC_CAPABILITY_SET_RECORD_SIZE,
                "alignment": CODEC_CAPABILITY_SET_RECORD_ALIGNMENT,
                "id": CODEC_CAPABILITY_SET_ID,
                "flags": CODEC_CAPABILITY_SET_FLAGS,
                "maxBufferBytes": CODEC_CAPABILITY_SET_MAX_BUFFER_BYTES,
                "updateAlignment": CODEC_CAPABILITY_SET_UPDATE_ALIGNMENT,
                "coalesceGapBytes": CODEC_CAPABILITY_SET_COALESCE_GAP_BYTES,
                "rangeCallPenaltyBytes": CODEC_CAPABILITY_SET_RANGE_CALL_PENALTY_BYTES,
                "maxBuffersPerDraw": CODEC_CAPABILITY_SET_MAX_BUFFERS_PER_DRAW,
                "maxResourcesPerDraw": CODEC_CAPABILITY_SET_MAX_RESOURCES_PER_DRAW,
                "maxIndirectDraws": CODEC_CAPABILITY_SET_MAX_INDIRECT_DRAWS,
                "fragmentationBudget": CODEC_CAPABILITY_SET_FRAGMENTATION_BUDGET,
                "wholeBufferThresholdBasisPoints": CODEC_CAPABILITY_SET_WHOLE_BUFFER_THRESHOLD_BASIS_POINTS,
                "reserved": CODEC_CAPABILITY_SET_RESERVED
            },
            "codecProgram": {
                "size": CODEC_PROGRAM_RECORD_SIZE,
                "alignment": CODEC_PROGRAM_RECORD_ALIGNMENT,
                "techniqueId": CODEC_PROGRAM_TECHNIQUE_ID,
                "programId": CODEC_PROGRAM_ID,
                "capabilitySetId": CODEC_PROGRAM_CAPABILITY_SET_ID,
                "resourceKindMask": CODEC_PROGRAM_RESOURCE_KIND_MASK,
                "semanticViewMask": CODEC_PROGRAM_SEMANTIC_VIEW_MASK,
                "storageKeyMask": CODEC_PROGRAM_STORAGE_KEY_MASK,
                "drawKeyMask": CODEC_PROGRAM_DRAW_KEY_MASK,
                "variant": CODEC_PROGRAM_VARIANT,
                "f32InputCount": CODEC_PROGRAM_F32_INPUT_COUNT,
                "u32InputCount": CODEC_PROGRAM_U32_INPUT_COUNT,
                "paintCapabilities": CODEC_PROGRAM_PAINT_CAPABILITIES,
                "compositingCapabilities": CODEC_PROGRAM_COMPOSITING_CAPABILITIES,
                "bufferStart": CODEC_PROGRAM_BUFFER_START,
                "bufferCount": CODEC_PROGRAM_BUFFER_COUNT,
                "primitiveKind": CODEC_PROGRAM_PRIMITIVE_KIND,
                "operationStart": CODEC_PROGRAM_OPERATION_START,
                "operationCount": CODEC_PROGRAM_OPERATION_COUNT,
                "reserved0": CODEC_PROGRAM_RESERVED0,
                "inputStart": CODEC_PROGRAM_INPUT_START,
                "inputCount": CODEC_PROGRAM_INPUT_COUNT,
                "reserved1": CODEC_PROGRAM_RESERVED1
            },
            "codecBuffer": {
                "size": CODEC_BUFFER_RECORD_SIZE,
                "alignment": CODEC_BUFFER_RECORD_ALIGNMENT,
                "id": CODEC_BUFFER_ID,
                "scalar": CODEC_BUFFER_SCALAR,
                "vectorWidth": CODEC_BUFFER_VECTOR_WIDTH,
                "alignment": CODEC_BUFFER_ALIGNMENT,
                "stride": CODEC_BUFFER_STRIDE,
                "usage": CODEC_BUFFER_USAGE,
                "capacityClass": CODEC_BUFFER_CAPACITY_CLASS,
                "reserved0": CODEC_BUFFER_RESERVED0
            },
            "codecOperation": {
                "size": CODEC_OPERATION_RECORD_SIZE,
                "alignment": CODEC_OPERATION_RECORD_ALIGNMENT,
                "opcode": CODEC_OPERATION_OPCODE,
                "target": CODEC_OPERATION_TARGET,
                "operand0": CODEC_OPERATION_OPERAND0,
                "operand1": CODEC_OPERATION_OPERAND1,
                "immediate0": CODEC_OPERATION_IMMEDIATE0,
                "immediate1": CODEC_OPERATION_IMMEDIATE1,
                "immediate2": CODEC_OPERATION_IMMEDIATE2
            },
            "codecInput": {
                "size": CODEC_INPUT_RECORD_SIZE,
                "alignment": CODEC_INPUT_RECORD_ALIGNMENT,
                "scope": CODEC_INPUT_SCOPE,
                "field": CODEC_INPUT_FIELD,
                "reserved": CODEC_INPUT_RESERVED
            },
            "fontBindingRequest": {
                "size": FONT_BINDING_REQUEST_HEADER_SIZE,
                "alignment": FONT_BINDING_REQUEST_HEADER_ALIGNMENT,
                "abiVersion": FONT_BINDING_ABI_VERSION,
                "byteLength": FONT_BINDING_BYTE_LENGTH,
                "techniqueId": FONT_BINDING_TECHNIQUE_ID,
                "programVariant": FONT_BINDING_PROGRAM_VARIANT,
                "reserved0": FONT_BINDING_RESERVED0,
                "glyphCount": FONT_BINDING_GLYPH_COUNT,
                "strikeCount": FONT_BINDING_STRIKE_COUNT,
                "resourceCount": FONT_BINDING_RESOURCE_COUNT,
                "glyphF32FieldCount": FONT_BINDING_GLYPH_F32_FIELD_COUNT,
                "glyphU32FieldCount": FONT_BINDING_GLYPH_U32_FIELD_COUNT,
                "strikeF32FieldCount": FONT_BINDING_STRIKE_F32_FIELD_COUNT,
                "strikeU32FieldCount": FONT_BINDING_STRIKE_U32_FIELD_COUNT,
                "resourceF32FieldCount": FONT_BINDING_RESOURCE_F32_FIELD_COUNT,
                "resourceU32FieldCount": FONT_BINDING_RESOURCE_U32_FIELD_COUNT,
                "reserved1": FONT_BINDING_RESERVED1,
                "strikesOffset": FONT_BINDING_STRIKES_OFFSET,
                "resourcesOffset": FONT_BINDING_RESOURCES_OFFSET,
                "resourceIndicesOffset": FONT_BINDING_RESOURCE_INDICES_OFFSET,
                "glyphF32Offset": FONT_BINDING_GLYPH_F32_OFFSET,
                "glyphU32Offset": FONT_BINDING_GLYPH_U32_OFFSET,
                "strikeF32Offset": FONT_BINDING_STRIKE_F32_OFFSET,
                "strikeU32Offset": FONT_BINDING_STRIKE_U32_OFFSET,
                "resourceF32Offset": FONT_BINDING_RESOURCE_F32_OFFSET,
                "resourceU32Offset": FONT_BINDING_RESOURCE_U32_OFFSET,
                "reserved2": FONT_BINDING_RESERVED2
            },
            "fontBindingStrike": {
                "size": FONT_BINDING_STRIKE_RECORD_SIZE,
                "alignment": FONT_BINDING_STRIKE_RECORD_ALIGNMENT,
                "ppem": FONT_BINDING_STRIKE_PPEM,
                "reserved": FONT_BINDING_STRIKE_RESERVED
            },
            "fontBindingResource": {
                "size": FONT_BINDING_RESOURCE_RECORD_SIZE,
                "alignment": FONT_BINDING_RESOURCE_RECORD_ALIGNMENT,
                "id": FONT_BINDING_RESOURCE_ID,
                "generation": FONT_BINDING_RESOURCE_GENERATION,
                "kind": FONT_BINDING_RESOURCE_KIND,
                "reserved": FONT_BINDING_RESOURCE_RESERVED,
                "reference": FONT_BINDING_RESOURCE_REFERENCE
            },
            "engineUpdateRequest": {
                "size": ENGINE_UPDATE_REQUEST_HEADER_SIZE,
                "alignment": ENGINE_UPDATE_REQUEST_HEADER_ALIGNMENT,
                "abiVersion": ENGINE_UPDATE_ABI_VERSION,
                "byteLength": ENGINE_UPDATE_BYTE_LENGTH,
                "rootId": ENGINE_UPDATE_ROOT_ID,
                "expectedEngineRevision": ENGINE_UPDATE_EXPECTED_ENGINE_REVISION,
                "consumedRevision": ENGINE_UPDATE_CONSUMED_REVISION,
                "acknowledgedPublicationGeneration": ENGINE_UPDATE_ACKNOWLEDGED_PUBLICATION_GENERATION,
                "codecHandle": ENGINE_UPDATE_CODEC_HANDLE,
                "capabilitySet": ENGINE_UPDATE_CAPABILITY_SET,
                "flags": ENGINE_UPDATE_FLAGS,
                "semanticViewMask": ENGINE_UPDATE_SEMANTIC_VIEW_MASK,
                "maxClusters": ENGINE_UPDATE_MAX_CLUSTERS,
                "maxLines": ENGINE_UPDATE_MAX_LINES,
                "maxRegions": ENGINE_UPDATE_MAX_REGIONS,
                "maxExclusions": ENGINE_UPDATE_MAX_EXCLUSIONS,
                "maxInlineObjects": ENGINE_UPDATE_MAX_INLINE_OBJECTS,
                "maxSlotsPerBand": ENGINE_UPDATE_MAX_SLOTS_PER_BAND,
                "maxOutputBytes": ENGINE_UPDATE_MAX_OUTPUT_BYTES,
                "textMutationsOffset": ENGINE_UPDATE_TEXT_MUTATIONS_OFFSET,
                "textMutationCount": ENGINE_UPDATE_TEXT_MUTATION_COUNT,
                "styleMutationsOffset": ENGINE_UPDATE_STYLE_MUTATIONS_OFFSET,
                "styleMutationCount": ENGINE_UPDATE_STYLE_MUTATION_COUNT,
                "constraintsOffset": ENGINE_UPDATE_CONSTRAINTS_OFFSET,
                "constraintCount": ENGINE_UPDATE_CONSTRAINT_COUNT,
                "regionsOffset": ENGINE_UPDATE_REGIONS_OFFSET,
                "regionCount": ENGINE_UPDATE_REGION_COUNT,
                "exclusionsOffset": ENGINE_UPDATE_EXCLUSIONS_OFFSET,
                "exclusionCount": ENGINE_UPDATE_EXCLUSION_COUNT,
                "inlineObjectsOffset": ENGINE_UPDATE_INLINE_OBJECTS_OFFSET,
                "inlineObjectCount": ENGINE_UPDATE_INLINE_OBJECT_COUNT,
                "codecParametersOffset": ENGINE_UPDATE_CODEC_PARAMETERS_OFFSET,
                "codecParametersLength": ENGINE_UPDATE_CODEC_PARAMETERS_LENGTH,
                "maxParagraphs": ENGINE_UPDATE_MAX_PARAGRAPHS,
                "paragraphMutationsOffset": ENGINE_UPDATE_PARAGRAPH_MUTATIONS_OFFSET,
                "paragraphMutationCount": ENGINE_UPDATE_PARAGRAPH_MUTATION_COUNT,
                "paragraphOrderMutationsOffset": ENGINE_UPDATE_PARAGRAPH_ORDER_MUTATIONS_OFFSET,
                "paragraphOrderMutationCount": ENGINE_UPDATE_PARAGRAPH_ORDER_MUTATION_COUNT
            },
            "engineUpdateBatchEntry": {
                "size": ENGINE_UPDATE_BATCH_ENTRY_SIZE,
                "alignment": ENGINE_UPDATE_BATCH_ENTRY_ALIGNMENT,
                "rootId": ENGINE_UPDATE_BATCH_ROOT_ID,
                "requestLength": ENGINE_UPDATE_BATCH_REQUEST_LENGTH,
                "resultPointer": ENGINE_UPDATE_BATCH_RESULT_POINTER,
                "status": ENGINE_UPDATE_BATCH_STATUS
            },
            "engineParagraphMutation": {
                "size": ENGINE_PARAGRAPH_MUTATION_RECORD_SIZE,
                "alignment": ENGINE_PARAGRAPH_MUTATION_RECORD_ALIGNMENT,
                "opcode": ENGINE_PARAGRAPH_MUTATION_OPCODE,
                "flags": ENGINE_PARAGRAPH_MUTATION_FLAGS,
                "reserved0": ENGINE_PARAGRAPH_MUTATION_RESERVED0,
                "paragraphId": ENGINE_PARAGRAPH_MUTATION_PARAGRAPH_ID,
                "order": ENGINE_PARAGRAPH_MUTATION_ORDER
            },
            "engineParagraphOrderMutation": {
                "size": ENGINE_PARAGRAPH_ORDER_MUTATION_RECORD_SIZE,
                "alignment": ENGINE_PARAGRAPH_ORDER_MUTATION_RECORD_ALIGNMENT,
                "paragraphId": ENGINE_PARAGRAPH_ORDER_MUTATION_PARAGRAPH_ID,
                "orderScope": ENGINE_PARAGRAPH_ORDER_MUTATION_ORDER_SCOPE,
                "orderRank": ENGINE_PARAGRAPH_ORDER_MUTATION_ORDER_RANK
            },
            "engineTextMutation": {
                "size": ENGINE_TEXT_MUTATION_RECORD_SIZE,
                "alignment": ENGINE_TEXT_MUTATION_RECORD_ALIGNMENT,
                "opcode": ENGINE_TEXT_MUTATION_OPCODE,
                "encoding": ENGINE_TEXT_MUTATION_ENCODING,
                "reserved0": ENGINE_TEXT_MUTATION_RESERVED0,
                "textStart": ENGINE_TEXT_MUTATION_TEXT_START,
                "deleteCount": ENGINE_TEXT_MUTATION_DELETE_COUNT,
                "insertOffset": ENGINE_TEXT_MUTATION_INSERT_OFFSET,
                "insertCount": ENGINE_TEXT_MUTATION_INSERT_COUNT,
                "paragraphId": ENGINE_TEXT_MUTATION_PARAGRAPH_ID
            },
            "engineStyleMutation": {
                "size": ENGINE_STYLE_MUTATION_RECORD_SIZE,
                "alignment": ENGINE_STYLE_MUTATION_RECORD_ALIGNMENT,
                "opcode": ENGINE_STYLE_MUTATION_OPCODE,
                "direction": ENGINE_STYLE_MUTATION_DIRECTION,
                "decorationStyle": ENGINE_STYLE_MUTATION_DECORATION_STYLE,
                "flags": ENGINE_STYLE_MUTATION_FLAGS,
                "styleId": ENGINE_STYLE_MUTATION_STYLE_ID,
                "cascadeOrder": ENGINE_STYLE_MUTATION_CASCADE_ORDER,
                "fieldMask": ENGINE_STYLE_MUTATION_FIELD_MASK,
                "textStart": ENGINE_STYLE_MUTATION_TEXT_START,
                "textEnd": ENGINE_STYLE_MUTATION_TEXT_END,
                "fontStackHandle": ENGINE_STYLE_MUTATION_FONT_STACK_HANDLE,
                "materialId": ENGINE_STYLE_MUTATION_MATERIAL_ID,
                "languageOffset": ENGINE_STYLE_MUTATION_LANGUAGE_OFFSET,
                "languageLength": ENGINE_STYLE_MUTATION_LANGUAGE_LENGTH,
                "featureCount": ENGINE_STYLE_MUTATION_FEATURE_COUNT,
                "featuresOffset": ENGINE_STYLE_MUTATION_FEATURES_OFFSET,
                "fontSize": ENGINE_STYLE_MUTATION_FONT_SIZE,
                "lineHeight": ENGINE_STYLE_MUTATION_LINE_HEIGHT,
                "letterSpacing": ENGINE_STYLE_MUTATION_LETTER_SPACING,
                "wordSpacing": ENGINE_STYLE_MUTATION_WORD_SPACING,
                "baselineShift": ENGINE_STYLE_MUTATION_BASELINE_SHIFT,
                "rasterPixelRatio": ENGINE_STYLE_MUTATION_RASTER_PIXEL_RATIO,
                "foregroundRgba": ENGINE_STYLE_MUTATION_FOREGROUND_RGBA,
                "decorationRgba": ENGINE_STYLE_MUTATION_DECORATION_RGBA,
                "decorationFlags": ENGINE_STYLE_MUTATION_DECORATION_FLAGS,
                "decorationThickness": ENGINE_STYLE_MUTATION_DECORATION_THICKNESS,
                "decorationOffset": ENGINE_STYLE_MUTATION_DECORATION_OFFSET,
                "opacity": ENGINE_STYLE_MUTATION_OPACITY,
                "outlineRgba": ENGINE_STYLE_MUTATION_OUTLINE_RGBA,
                "outlineWidth": ENGINE_STYLE_MUTATION_OUTLINE_WIDTH,
                "shadowRgba": ENGINE_STYLE_MUTATION_SHADOW_RGBA,
                "shadowOffsetX": ENGINE_STYLE_MUTATION_SHADOW_OFFSET_X,
                "shadowOffsetY": ENGINE_STYLE_MUTATION_SHADOW_OFFSET_Y,
                "paragraphId": ENGINE_STYLE_MUTATION_PARAGRAPH_ID
            },
            "engineConstraint": {
                "size": ENGINE_CONSTRAINT_RECORD_SIZE,
                "alignment": ENGINE_CONSTRAINT_RECORD_ALIGNMENT,
                "flowThreadId": ENGINE_CONSTRAINT_FLOW_THREAD_ID,
                "geometryRevision": ENGINE_CONSTRAINT_GEOMETRY_REVISION,
                "width": ENGINE_CONSTRAINT_WIDTH,
                "height": ENGINE_CONSTRAINT_HEIGHT,
                "viewportBlockStart": ENGINE_CONSTRAINT_VIEWPORT_BLOCK_START,
                "viewportBlockEnd": ENGINE_CONSTRAINT_VIEWPORT_BLOCK_END,
                "resumeBlockOffset": ENGINE_CONSTRAINT_RESUME_BLOCK_OFFSET,
                "maxLines": ENGINE_CONSTRAINT_MAX_LINES,
                "regionStart": ENGINE_CONSTRAINT_REGION_START,
                "resumeCluster": ENGINE_CONSTRAINT_RESUME_CLUSTER,
                "regionCount": ENGINE_CONSTRAINT_REGION_COUNT,
                "resumeRegion": ENGINE_CONSTRAINT_RESUME_REGION,
                "widthMode": ENGINE_CONSTRAINT_WIDTH_MODE,
                "heightMode": ENGINE_CONSTRAINT_HEIGHT_MODE,
                "wrap": ENGINE_CONSTRAINT_WRAP,
                "align": ENGINE_CONSTRAINT_ALIGN,
                "overflow": ENGINE_CONSTRAINT_OVERFLOW,
                "blockAlign": ENGINE_CONSTRAINT_BLOCK_ALIGN,
                "flags": ENGINE_CONSTRAINT_FLAGS,
                "paragraphId": ENGINE_CONSTRAINT_PARAGRAPH_ID,
                "firstLineIndent": ENGINE_CONSTRAINT_FIRST_LINE_INDENT,
                "spaceBefore": ENGINE_CONSTRAINT_SPACE_BEFORE,
                "spaceAfter": ENGINE_CONSTRAINT_SPACE_AFTER,
                "justifyMinWordSpaceRatio": ENGINE_CONSTRAINT_JUSTIFY_MIN_WORD_SPACE_RATIO,
                "justifyMaxWordSpaceRatio": ENGINE_CONSTRAINT_JUSTIFY_MAX_WORD_SPACE_RATIO,
                "justifyLetterSpaceExpansion": ENGINE_CONSTRAINT_JUSTIFY_LETTER_SPACE_EXPANSION,
                "lastLine": ENGINE_CONSTRAINT_LAST_LINE,
                "dropCapLines": ENGINE_CONSTRAINT_DROP_CAP_LINES,
                "dropCapAlignment": ENGINE_CONSTRAINT_DROP_CAP_ALIGNMENT,
                "dropCapSide": ENGINE_CONSTRAINT_DROP_CAP_SIDE,
                "dropCapMarginInline": ENGINE_CONSTRAINT_DROP_CAP_MARGIN_INLINE,
                "dropCapMarginBlock": ENGINE_CONSTRAINT_DROP_CAP_MARGIN_BLOCK,
                "dropCapVerticesOffset": ENGINE_CONSTRAINT_DROP_CAP_VERTICES_OFFSET,
                "dropCapVertexCount": ENGINE_CONSTRAINT_DROP_CAP_VERTEX_COUNT,
                "dropCapReserved": ENGINE_CONSTRAINT_DROP_CAP_RESERVED
            },
            "engineFlowVertex": {
                "size": ENGINE_FLOW_VERTEX_RECORD_SIZE,
                "alignment": ENGINE_FLOW_VERTEX_RECORD_ALIGNMENT,
                "inline": ENGINE_FLOW_VERTEX_INLINE,
                "block": ENGINE_FLOW_VERTEX_BLOCK
            },
            "engineRegion": {
                "size": ENGINE_REGION_RECORD_SIZE,
                "alignment": ENGINE_REGION_RECORD_ALIGNMENT,
                "id": ENGINE_REGION_ID,
                "geometryRevision": ENGINE_REGION_GEOMETRY_REVISION,
                "transformIndex": ENGINE_REGION_TRANSFORM_INDEX,
                "verticesOffset": ENGINE_REGION_VERTICES_OFFSET,
                "vertexCount": ENGINE_REGION_VERTEX_COUNT,
                "exclusionStart": ENGINE_REGION_EXCLUSION_START,
                "exclusionCount": ENGINE_REGION_EXCLUSION_COUNT,
                "flags": ENGINE_REGION_FLAGS,
                "shape": ENGINE_REGION_SHAPE,
                "writingMode": ENGINE_REGION_WRITING_MODE,
                "textOrientation": ENGINE_REGION_TEXT_ORIENTATION,
                "reserved0": ENGINE_REGION_RESERVED0,
                "inlineStart": ENGINE_REGION_INLINE_START,
                "blockStart": ENGINE_REGION_BLOCK_START,
                "inlineEnd": ENGINE_REGION_INLINE_END,
                "blockEnd": ENGINE_REGION_BLOCK_END,
                "clipInlineStart": ENGINE_REGION_CLIP_INLINE_START,
                "clipBlockStart": ENGINE_REGION_CLIP_BLOCK_START,
                "clipInlineEnd": ENGINE_REGION_CLIP_INLINE_END,
                "clipBlockEnd": ENGINE_REGION_CLIP_BLOCK_END
            },
            "engineExclusion": {
                "size": ENGINE_EXCLUSION_RECORD_SIZE,
                "alignment": ENGINE_EXCLUSION_RECORD_ALIGNMENT,
                "id": ENGINE_EXCLUSION_ID,
                "regionId": ENGINE_EXCLUSION_REGION_ID,
                "geometryRevision": ENGINE_EXCLUSION_GEOMETRY_REVISION,
                "verticesOffset": ENGINE_EXCLUSION_VERTICES_OFFSET,
                "vertexCount": ENGINE_EXCLUSION_VERTEX_COUNT,
                "flags": ENGINE_EXCLUSION_FLAGS,
                "shape": ENGINE_EXCLUSION_SHAPE,
                "wrapSide": ENGINE_EXCLUSION_WRAP_SIDE,
                "reserved0": ENGINE_EXCLUSION_RESERVED0,
                "inlineStart": ENGINE_EXCLUSION_INLINE_START,
                "blockStart": ENGINE_EXCLUSION_BLOCK_START,
                "inlineEnd": ENGINE_EXCLUSION_INLINE_END,
                "blockEnd": ENGINE_EXCLUSION_BLOCK_END,
                "marginInline": ENGINE_EXCLUSION_MARGIN_INLINE,
                "marginBlock": ENGINE_EXCLUSION_MARGIN_BLOCK
            },
            "engineInlineObject": {
                "size": ENGINE_INLINE_OBJECT_RECORD_SIZE,
                "alignment": ENGINE_INLINE_OBJECT_RECORD_ALIGNMENT,
                "id": ENGINE_INLINE_OBJECT_ID,
                "contentRevision": ENGINE_INLINE_OBJECT_CONTENT_REVISION,
                "textOffset": ENGINE_INLINE_OBJECT_TEXT_OFFSET,
                "materialId": ENGINE_INLINE_OBJECT_MATERIAL_ID,
                "resourceId": ENGINE_INLINE_OBJECT_RESOURCE_ID,
                "resourceGeneration": ENGINE_INLINE_OBJECT_RESOURCE_GENERATION,
                "inlineExtent": ENGINE_INLINE_OBJECT_INLINE_EXTENT,
                "blockExtent": ENGINE_INLINE_OBJECT_BLOCK_EXTENT,
                "baselineOffset": ENGINE_INLINE_OBJECT_BASELINE_OFFSET,
                "marginInlineStart": ENGINE_INLINE_OBJECT_MARGIN_INLINE_START,
                "marginInlineEnd": ENGINE_INLINE_OBJECT_MARGIN_INLINE_END,
                "marginBlockStart": ENGINE_INLINE_OBJECT_MARGIN_BLOCK_START,
                "marginBlockEnd": ENGINE_INLINE_OBJECT_MARGIN_BLOCK_END,
                "baselineAlignment": ENGINE_INLINE_OBJECT_BASELINE_ALIGNMENT,
                "flags": ENGINE_INLINE_OBJECT_FLAGS,
                "reserved0": ENGINE_INLINE_OBJECT_RESERVED0,
                "paragraphId": ENGINE_INLINE_OBJECT_PARAGRAPH_ID
            },
            "engineResult": {
                "size": ENGINE_RESULT_HEADER_SIZE,
                "alignment": ENGINE_RESULT_HEADER_ALIGNMENT,
                "abiVersion": ENGINE_RESULT_ABI_VERSION,
                "byteLength": ENGINE_RESULT_BYTE_LENGTH,
                "status": ENGINE_RESULT_STATUS,
                "flags": ENGINE_RESULT_FLAGS,
                "rootId": ENGINE_RESULT_ROOT_ID,
                "engineRevision": ENGINE_RESULT_ENGINE_REVISION,
                "revision": ENGINE_RESULT_REVISION,
                "requiredBaseRevision": ENGINE_RESULT_REQUIRED_BASE_REVISION,
                "publicationGeneration": ENGINE_RESULT_PUBLICATION_GENERATION,
                "requestCapacity": ENGINE_RESULT_REQUEST_CAPACITY,
                "requiredRequestCapacity": ENGINE_RESULT_REQUIRED_REQUEST_CAPACITY,
                "resultCapacity": ENGINE_RESULT_RESULT_CAPACITY,
                "requiredResultCapacity": ENGINE_RESULT_REQUIRED_RESULT_CAPACITY,
                "codecHandle": ENGINE_RESULT_CODEC_HANDLE,
                "capabilitySet": ENGINE_RESULT_CAPABILITY_SET,
                "codecFingerprintLow": ENGINE_RESULT_CODEC_FINGERPRINT_LOW,
                "codecFingerprintHigh": ENGINE_RESULT_CODEC_FINGERPRINT_HIGH,
                "semanticViewsOffset": ENGINE_RESULT_SEMANTICS_OFFSET,
                "semanticViewCount": ENGINE_RESULT_SEMANTICS_COUNT,
                "resourcesOffset": ENGINE_RESULT_RESOURCES_OFFSET,
                "resourceCount": ENGINE_RESULT_RESOURCE_COUNT,
                "buffersOffset": ENGINE_RESULT_BUFFERS_OFFSET,
                "bufferCount": ENGINE_RESULT_BUFFER_COUNT,
                "patchesOffset": ENGINE_RESULT_PATCHES_OFFSET,
                "patchCount": ENGINE_RESULT_PATCH_COUNT,
                "primitivesOffset": ENGINE_RESULT_PRIMITIVES_OFFSET,
                "primitiveCount": ENGINE_RESULT_PRIMITIVE_COUNT,
                "drawsOffset": ENGINE_RESULT_DRAWS_OFFSET,
                "drawCount": ENGINE_RESULT_DRAW_COUNT,
                "retirementsOffset": ENGINE_RESULT_RETIREMENTS_OFFSET,
                "retirementCount": ENGINE_RESULT_RETIREMENT_COUNT,
                "diagnosticsOffset": ENGINE_RESULT_DIAGNOSTICS_OFFSET,
                "diagnosticCount": ENGINE_RESULT_DIAGNOSTIC_COUNT,
                "faultParagraphId": ENGINE_RESULT_FAULT_PARAGRAPH_ID,
                "faultStyleId": ENGINE_RESULT_FAULT_STYLE_ID
            },
            "engineSemanticView": {
                "size": SEMANTIC_RECORD_SIZE,
                "alignment": SEMANTIC_RECORD_ALIGNMENT,
                "id": SEMANTIC_ID,
                "kind": SEMANTIC_KIND,
                "flags": SEMANTIC_FLAGS,
                "parentId": SEMANTIC_PARENT_ID,
                "textStart": SEMANTIC_TEXT_START,
                "textEnd": SEMANTIC_TEXT_END,
                "itemStart": SEMANTIC_ITEM_START,
                "itemCount": SEMANTIC_ITEM_COUNT,
                "inlineStart": SEMANTIC_INLINE_START,
                "blockStart": SEMANTIC_BLOCK_START,
                "inlineExtent": SEMANTIC_INLINE_EXTENT,
                "blockExtent": SEMANTIC_BLOCK_EXTENT,
                "inlineAdvance": SEMANTIC_INLINE_ADVANCE,
                "inkInlineStart": SEMANTIC_INK_INLINE_START,
                "inkBlockStart": SEMANTIC_INK_BLOCK_START,
                "inkInlineExtent": SEMANTIC_INK_INLINE_EXTENT,
                "inkBlockExtent": SEMANTIC_INK_BLOCK_EXTENT,
                "ascent": SEMANTIC_ASCENT,
                "minContentWidth": SEMANTIC_MIN_CONTENT_WIDTH,
                "maxContentWidth": SEMANTIC_MAX_CONTENT_WIDTH,
                "fontAscent": SEMANTIC_INLINE_START,
                "fontDescent": SEMANTIC_INLINE_ADVANCE,
                "capHeight": SEMANTIC_MIN_CONTENT_WIDTH,
                "xHeight": SEMANTIC_MAX_CONTENT_WIDTH,
                "capHeightTop": SEMANTIC_CAP_HEIGHT_TOP,
                "xHeightTop": SEMANTIC_X_HEIGHT_TOP
            },
            "textQueryResult": {
                "size": TEXT_QUERY_RESULT_SIZE,
                "alignment": TEXT_QUERY_RESULT_ALIGNMENT,
                "flags": TEXT_QUERY_FLAGS,
                "offset": TEXT_QUERY_OFFSET,
                "end": TEXT_QUERY_END,
                "rectCount": TEXT_QUERY_END,
                "line": TEXT_QUERY_LINE,
                "level": TEXT_QUERY_LEVEL,
                "x": TEXT_QUERY_X,
                "y": TEXT_QUERY_Y,
                "width": TEXT_QUERY_WIDTH,
                "height": TEXT_QUERY_HEIGHT,
                "secondaryX": TEXT_QUERY_SECONDARY_X,
                "secondaryY": TEXT_QUERY_SECONDARY_Y,
                "secondaryHeight": TEXT_QUERY_SECONDARY_HEIGHT,
                "goalX": TEXT_QUERY_SECONDARY_X,
                "errorOffset": TEXT_QUERY_ERROR_OFFSET,
                "errorDetail": TEXT_QUERY_ERROR_DETAIL,
                "errorTextLength": TEXT_QUERY_ERROR_TEXT_LENGTH,
                "errorBefore": TEXT_QUERY_ERROR_BEFORE,
                "errorAfter": TEXT_QUERY_ERROR_AFTER
            },
            "textRect": {
                "size": TEXT_RECT_SIZE,
                "alignment": TEXT_RECT_ALIGNMENT,
                "x": TEXT_RECT_X,
                "y": TEXT_RECT_Y,
                "width": TEXT_RECT_WIDTH,
                "height": TEXT_RECT_HEIGHT
            },
            "borrowedLayoutDescriptor": {
                "size": BORROWED_LAYOUT_DESCRIPTOR_SIZE,
                "alignment": BORROWED_LAYOUT_DESCRIPTOR_ALIGNMENT,
                "generation": BORROWED_LAYOUT_GENERATION,
                "rootId": BORROWED_LAYOUT_ROOT_ID,
                "paragraphId": BORROWED_LAYOUT_PARAGRAPH_ID,
                "glyphCount": BORROWED_LAYOUT_GLYPH_COUNT
            },
            "borrowedGlyph": {
                "size": BORROWED_GLYPH_RECORD_SIZE,
                "alignment": BORROWED_GLYPH_RECORD_ALIGNMENT,
                "stableId": BORROWED_GLYPH_STABLE_ID,
                "fontHandle": BORROWED_GLYPH_FONT_HANDLE,
                "cluster": BORROWED_GLYPH_CLUSTER,
                "glyphId": BORROWED_GLYPH_GLYPH_ID,
                "flags": BORROWED_GLYPH_FLAGS,
                "bidiLevel": BORROWED_GLYPH_BIDI_LEVEL,
                "fontSize": BORROWED_GLYPH_FONT_SIZE,
                "inlineOrigin": BORROWED_GLYPH_INLINE_ORIGIN,
                "blockOrigin": BORROWED_GLYPH_BLOCK_ORIGIN,
                "inlineAdvance": BORROWED_GLYPH_INLINE_ADVANCE,
                "inkInlineStart": BORROWED_GLYPH_INK_INLINE_START,
                "inkBlockStart": BORROWED_GLYPH_INK_BLOCK_START,
                "inkInlineExtent": BORROWED_GLYPH_INK_INLINE_EXTENT,
                "inkBlockExtent": BORROWED_GLYPH_INK_BLOCK_EXTENT
            },
            "engineResource": {
                "size": RESOURCE_RECORD_SIZE,
                "alignment": RESOURCE_RECORD_ALIGNMENT,
                "id": RESOURCE_ID,
                "generation": RESOURCE_GENERATION,
                "techniqueId": RESOURCE_TECHNIQUE_ID,
                "resourceKind": RESOURCE_KIND,
                "action": RESOURCE_ACTION,
                "flags": RESOURCE_FLAGS,
                "referenceId": RESOURCE_REFERENCE_ID,
                "lowerBound": RESOURCE_LOWER_BOUND,
                "upperBound": RESOURCE_UPPER_BOUND,
                "auxiliary0": RESOURCE_AUXILIARY0,
                "auxiliary1": RESOURCE_AUXILIARY1
            },
            "engineBuffer": {
                "size": BUFFER_RECORD_SIZE,
                "alignment": BUFFER_RECORD_ALIGNMENT,
                "id": BUFFER_ID,
                "generation": BUFFER_GENERATION,
                "programId": BUFFER_PROGRAM_ID,
                "codecBufferId": BUFFER_CODEC_BUFFER_ID,
                "scalarType": BUFFER_SCALAR_TYPE,
                "vectorWidth": BUFFER_VECTOR_WIDTH,
                "strategy": BUFFER_STRATEGY,
                "flags": BUFFER_FLAGS,
                "liveRecords": BUFFER_LIVE_RECORDS,
                "capacityRecords": BUFFER_CAPACITY_RECORDS,
                "byteLength": BUFFER_BYTE_LENGTH
            },
            "enginePatch": {
                "size": PATCH_RECORD_SIZE,
                "alignment": PATCH_RECORD_ALIGNMENT,
                "opcode": PATCH_OPCODE,
                "flags": PATCH_FLAGS,
                "bufferId": PATCH_BUFFER_ID,
                "bufferGeneration": PATCH_BUFFER_GENERATION,
                "destinationOffset": PATCH_DESTINATION_OFFSET,
                "byteLength": PATCH_BYTE_LENGTH,
                "payloadOffset": PATCH_PAYLOAD_OFFSET,
                "sourceBufferId": PATCH_SOURCE_BUFFER_ID,
                "sourceOffset": PATCH_SOURCE_OFFSET,
                "fillValue": PATCH_FILL_VALUE
            },
            "enginePrimitive": {
                "size": PRIMITIVE_RECORD_SIZE,
                "alignment": PRIMITIVE_RECORD_ALIGNMENT,
                "id": PRIMITIVE_ID,
                "kind": PRIMITIVE_KIND,
                "flags": PRIMITIVE_FLAGS,
                "techniqueId": PRIMITIVE_TECHNIQUE_ID,
                "resourceId": PRIMITIVE_RESOURCE_ID,
                "resourceGeneration": PRIMITIVE_RESOURCE_GENERATION,
                "programId": PRIMITIVE_PROGRAM_ID,
                "programVariant": PRIMITIVE_PROGRAM_VARIANT,
                "recordCount": PRIMITIVE_RECORD_COUNT,
                "bufferId": PRIMITIVE_BUFFER_ID,
                "recordIndex": PRIMITIVE_RECORD_INDEX,
                "logicalOrder": PRIMITIVE_LOGICAL_ORDER,
                "clipId": PRIMITIVE_CLIP_ID,
                "semanticId": PRIMITIVE_SEMANTIC_ID,
                "inlineStart": PRIMITIVE_INLINE_START,
                "blockStart": PRIMITIVE_BLOCK_START,
                "inlineExtent": PRIMITIVE_INLINE_EXTENT,
                "blockExtent": PRIMITIVE_BLOCK_EXTENT
            },
            "engineDraw": {
                "size": DRAW_RECORD_SIZE,
                "alignment": DRAW_RECORD_ALIGNMENT,
                "id": DRAW_ID,
                "programId": DRAW_PROGRAM_ID,
                "programVariant": DRAW_PROGRAM_VARIANT,
                "flags": DRAW_FLAGS,
                "materialId": DRAW_MATERIAL_ID,
                "clipId": DRAW_CLIP_ID,
                "depthKey": DRAW_DEPTH_KEY,
                "transformId": DRAW_TRANSFORM_ID,
                "primitiveStart": DRAW_PRIMITIVE_START,
                "primitiveCount": DRAW_PRIMITIVE_COUNT,
                "bufferStart": DRAW_BUFFER_START,
                "bufferCount": DRAW_BUFFER_COUNT,
                "resourceStart": DRAW_RESOURCE_START,
                "resourceCount": DRAW_RESOURCE_COUNT,
                "orderToken": DRAW_ORDER_TOKEN
            },
            "engineRetirement": {
                "size": RETIREMENT_RECORD_SIZE,
                "alignment": RETIREMENT_RECORD_ALIGNMENT,
                "kind": RETIREMENT_KIND,
                "flags": RETIREMENT_FLAGS,
                "id": RETIREMENT_ID,
                "generation": RETIREMENT_GENERATION,
                "byteOffset": RETIREMENT_BYTE_OFFSET,
                "byteLength": RETIREMENT_BYTE_LENGTH
            },
            "engineDiagnostic": {
                "size": DIAGNOSTIC_RECORD_SIZE,
                "alignment": DIAGNOSTIC_RECORD_ALIGNMENT,
                "code": DIAGNOSTIC_CODE,
                "severity": DIAGNOSTIC_SEVERITY,
                "phase": DIAGNOSTIC_PHASE,
                "subjectId": DIAGNOSTIC_SUBJECT_ID,
                "value0": DIAGNOSTIC_VALUE0,
                "value1": DIAGNOSTIC_VALUE1,
                "durationNanosLow": DIAGNOSTIC_DURATION_NANOS_LOW,
                "durationNanosHigh": DIAGNOSTIC_DURATION_NANOS_HIGH
            },
            "feature": {
                "size": FEATURE_RECORD_SIZE,
                "alignment": FEATURE_RECORD_ALIGNMENT,
                "tag": FEATURE_TAG,
                "value": FEATURE_VALUE,
                "start": FEATURE_START,
                "end": FEATURE_END
            },
        },
        "codec": {
            "capabilityFlags": {
                "storageBuffers": CAP_STORAGE_BUFFERS,
                "indirectDraws": CAP_INDIRECT_DRAWS,
                "aliasVec2": CAP_ALIAS_VEC2,
                "aliasVec4": CAP_ALIAS_VEC4,
                "orderedDirect": CAP_ORDERED_DIRECT
            },
            "batchFields": {
                "technique": BATCH_TECHNIQUE,
                "resource": BATCH_RESOURCE,
                "program": BATCH_PROGRAM,
                "material": BATCH_MATERIAL,
                "clip": BATCH_CLIP,
                "depth": BATCH_DEPTH,
                "order": BATCH_ORDER,
                "transform": BATCH_TRANSFORM
            },
            "bufferUsage": {
                "vertex": BUFFER_USAGE_VERTEX,
                "storage": BUFFER_USAGE_STORAGE,
                "copyDst": BUFFER_USAGE_COPY_DST
            },
            "scalarTypes": {
                "f32": ScalarType::F32 as u8,
                "u32": ScalarType::U32 as u8,
                "u16": ScalarType::U16 as u8
            },
            "inputScopes": {
                "semantic": INPUT_SEMANTIC,
                "glyph": INPUT_GLYPH,
                "resource": INPUT_RESOURCE,
                "strike": INPUT_STRIKE
            },
            "opcodes": {
                "loadF32": OP_LOAD_F32,
                "loadU32": OP_LOAD_U32,
                "constantF32": OP_CONSTANT_F32,
                "constantU32": OP_CONSTANT_U32,
                "addF32": OP_ADD_F32,
                "subtractF32": OP_SUBTRACT_F32,
                "multiplyF32": OP_MULTIPLY_F32,
                "lessThanF32": OP_LESS_THAN_F32,
                "selectF32": OP_SELECT_F32,
                "convertU32ToF32": OP_CONVERT_U32_TO_F32,
                "storeF32": OP_STORE_F32,
                "storeU32": OP_STORE_U32,
                "storeU16": OP_STORE_U16
            }
        },
        "engine": {
            "borrowedGlyphCapacity": crate::engine::layout_borrow::BORROWED_GLYPH_CAPACITY,
            "defaultRootTextCapacity": DEFAULT_ROOT_TEXT_CAPACITY,
            "frameFlags": {
                "compositingIndependent": crate::engine::frame::FRAME_FLAG_COMPOSITING_INDEPENDENT,
                "publishBindings": crate::engine::frame::FRAME_FLAG_PUBLISH_BINDINGS
            },
            "semanticF32Fields": {
                "inlineStart": SEMANTIC_F32_INLINE_START,
                "blockStart": SEMANTIC_F32_BLOCK_START,
                "inlineExtent": SEMANTIC_F32_INLINE_EXTENT,
                "blockExtent": SEMANTIC_F32_BLOCK_EXTENT,
                "fontSize": SEMANTIC_F32_FONT_SIZE,
                "rasterPixelRatio": SEMANTIC_F32_RASTER_PIXEL_RATIO,
                "inlineOrigin": SEMANTIC_F32_INLINE_ORIGIN,
                "blockOrigin": SEMANTIC_F32_BLOCK_ORIGIN,
                "foregroundRed": SEMANTIC_F32_FOREGROUND_RED,
                "foregroundGreen": SEMANTIC_F32_FOREGROUND_GREEN,
                "foregroundBlue": SEMANTIC_F32_FOREGROUND_BLUE,
                "foregroundAlpha": SEMANTIC_F32_FOREGROUND_ALPHA,
                "inverseFontSize": SEMANTIC_F32_INVERSE_FONT_SIZE,
                "outlineWidthEm": SEMANTIC_F32_OUTLINE_WIDTH_EM,
                "shadowOffsetXEm": SEMANTIC_F32_SHADOW_OFFSET_X_EM,
                "shadowOffsetYEm": SEMANTIC_F32_SHADOW_OFFSET_Y_EM
            },
            "semanticU32Fields": {
                "foregroundRgba": SEMANTIC_U32_FOREGROUND_RGBA,
                "clusterId": SEMANTIC_U32_CLUSTER_ID,
                "regionId": SEMANTIC_U32_REGION_ID,
                "flowThreadId": SEMANTIC_U32_FLOW_THREAD_ID,
                "transformIndex": SEMANTIC_U32_TRANSFORM_INDEX,
                "stableGlyphId": SEMANTIC_U32_STABLE_GLYPH_ID,
                "outlineRgba": SEMANTIC_U32_OUTLINE_RGBA,
                "shadowRgba": SEMANTIC_U32_SHADOW_RGBA,
                "placementSlot": SEMANTIC_U32_PLACEMENT_SLOT,
                "glyphIndex": SEMANTIC_U32_GLYPH_INDEX
            },
            "paragraphMutationOpcodes": {
                "upsert": PARAGRAPH_MUTATION_UPSERT,
                "remove": PARAGRAPH_MUTATION_REMOVE
            },
            "textMutationOpcodes": {
                "replaceUtf16": TEXT_MUTATION_REPLACE_UTF16
            },
            "textEncodings": {
                "utf16Le": TEXT_ENCODING_UTF16_LE
            },
            "styleMutationOpcodes": {
                "upsert": STYLE_MUTATION_UPSERT,
                "remove": STYLE_MUTATION_REMOVE
            },
            "styleFlags": {
                "root": STYLE_FLAG_ROOT,
                "ligatures": STYLE_FLAG_LIGATURES
            },
            "styleFields": {
                "fontStack": STYLE_FIELD_FONT_STACK,
                "material": STYLE_FIELD_MATERIAL,
                "language": STYLE_FIELD_LANGUAGE,
                "features": STYLE_FIELD_FEATURES,
                "fontSize": STYLE_FIELD_FONT_SIZE,
                "lineHeight": STYLE_FIELD_LINE_HEIGHT,
                "letterSpacing": STYLE_FIELD_LETTER_SPACING,
                "wordSpacing": STYLE_FIELD_WORD_SPACING,
                "baselineShift": STYLE_FIELD_BASELINE_SHIFT,
                "rasterPixelRatio": STYLE_FIELD_RASTER_PIXEL_RATIO,
                "direction": STYLE_FIELD_DIRECTION,
                "foreground": STYLE_FIELD_FOREGROUND,
                "decoration": STYLE_FIELD_DECORATION,
                "opacity": STYLE_FIELD_OPACITY,
                "outline": STYLE_FIELD_OUTLINE,
                "shadow": STYLE_FIELD_SHADOW,
                "ligatures": STYLE_FIELD_LIGATURES,
                "all": STYLE_FIELD_MASK
            },
            "decorationStyles": {
                "none": DECORATION_NONE,
                "solid": DECORATION_SOLID,
                "double": DECORATION_DOUBLE,
                "dotted": DECORATION_DOTTED,
                "dashed": DECORATION_DASHED,
                "wavy": DECORATION_WAVY
            },
            "decorationFlags": {
                "underline": DECORATION_UNDERLINE,
                "overline": DECORATION_OVERLINE,
                "lineThrough": DECORATION_LINE_THROUGH,
                "skipInk": DECORATION_SKIP_INK,
                "all": DECORATION_FLAGS_MASK
            },
            "flowShapeKinds": {
                "rectangle": SHAPE_RECTANGLE,
                "polygon": SHAPE_POLYGON
            },
            "writingModes": {
                "horizontalTb": WRITING_HORIZONTAL_TB,
                "verticalRl": WRITING_VERTICAL_RL,
                "verticalLr": WRITING_VERTICAL_LR
            },
            "textOrientations": {
                "mixed": ORIENTATION_MIXED,
                "upright": ORIENTATION_UPRIGHT,
                "sideways": ORIENTATION_SIDEWAYS
            },
            "axisModes": {
                "unconstrained": AXIS_UNCONSTRAINED,
                "atMost": AXIS_AT_MOST,
                "exact": AXIS_EXACT
            },
            "wrapModes": {
                "none": WRAP_NONE,
                "word": WRAP_WORD,
                "character": WRAP_CHARACTER
            },
            "inlineAlignments": {
                "start": ALIGN_START,
                "center": ALIGN_CENTER,
                "end": ALIGN_END,
                "justify": ALIGN_JUSTIFY
            },
            "lastLinePolicies": {
                "auto": LAST_LINE_AUTO,
                "justify": LAST_LINE_JUSTIFY
            },
            "dropCapAlignments": {
                "textTop": DROP_CAP_ALIGN_TEXT_TOP,
                "baseline": DROP_CAP_ALIGN_BASELINE
            },
            "dropCapSides": {
                "inlineStart": DROP_CAP_SIDE_INLINE_START,
                "inlineEnd": DROP_CAP_SIDE_INLINE_END
            },
            "overflowModes": {
                "visible": OVERFLOW_VISIBLE,
                "clip": OVERFLOW_CLIP,
                "ellipsis": OVERFLOW_ELLIPSIS
            },
            "blockAlignments": {
                "start": BLOCK_ALIGN_START,
                "center": BLOCK_ALIGN_CENTER,
                "end": BLOCK_ALIGN_END
            },
            "exclusionWrapSides": {
                "both": EXCLUSION_WRAP_BOTH,
                "inlineStart": EXCLUSION_WRAP_INLINE_START,
                "inlineEnd": EXCLUSION_WRAP_INLINE_END,
                "largest": EXCLUSION_WRAP_LARGEST
            },
            "inlineObjectBaselines": {
                "alphabetic": BASELINE_ALPHABETIC,
                "textTop": BASELINE_TEXT_TOP,
                "middle": BASELINE_MIDDLE,
                "textBottom": BASELINE_TEXT_BOTTOM
            },
            "resultFlags": {
                "checkpoint": RESULT_FLAG_CHECKPOINT,
                "retainedHostTopology": RESULT_FLAG_RETAINED_HOST_TOPOLOGY,
                "rootInvalidated": RESULT_FLAG_ROOT_INVALIDATED,
                "paragraphRefused": RESULT_FLAG_PARAGRAPH_REFUSED
            },
            "semanticViewMasks": {
                "all": SEMANTIC_VIEW_MEASUREMENT | SEMANTIC_VIEW_LAYOUT_INSPECTION,
                "measurement": SEMANTIC_VIEW_MEASUREMENT,
                "layoutInspection": SEMANTIC_VIEW_LAYOUT_INSPECTION,
                "borrowedLayout": SEMANTIC_VIEW_BORROWED_LAYOUT,
                "glyphInfo": SEMANTIC_VIEW_GLYPH_INFO,
                "priorGlyphInfo": SEMANTIC_VIEW_PRIOR_GLYPH_INFO,
                "availableGlyphInfo": SEMANTIC_VIEW_AVAILABLE_GLYPH_INFO
            },
            "measurementFlags": {
                "overflowed": crate::engine::layout_query::MEASUREMENT_FLAG_OVERFLOWED,
                "inkBounds": crate::engine::layout_query::MEASUREMENT_FLAG_INK_BOUNDS,
                "glyphsDeferred": crate::engine::layout_query::MEASUREMENT_FLAG_GLYPHS_DEFERRED,
                "priorGlyphInfo": crate::engine::layout_query::MEASUREMENT_FLAG_PRIOR_GLYPH_INFO
            },
            "glyphFlags": {
                "unsafeToBreak": crate::engine::shaping_state::GLYPH_FLAG_UNSAFE_TO_BREAK,
                "unsafeToConcat": crate::engine::shaping_state::GLYPH_FLAG_UNSAFE_TO_CONCAT,
                "produced": crate::engine::shaping_state::GLYPH_FLAGS_PRODUCED
            },
            "semanticKinds": {
                "line": SEMANTIC_LINE,
                "fragment": SEMANTIC_FRAGMENT,
                "run": SEMANTIC_RUN,
                "cluster": SEMANTIC_CLUSTER,
                "caret": SEMANTIC_CARET,
                "selection": SEMANTIC_SELECTION,
                "insertedGlyph": SEMANTIC_INSERTED_GLYPH,
                "paragraphMeasurement": SEMANTIC_PARAGRAPH_MEASUREMENT,
                "glyph": SEMANTIC_GLYPH
            },
            "resourceActions": {
                "create": RESOURCE_ACTION_CREATE,
                "update": RESOURCE_ACTION_UPDATE,
                "retain": RESOURCE_ACTION_RETAIN
            },
            "bufferStrategies": {
                "orderedDirect": BUFFER_ORDERED_DIRECT,
                "sessionShared": BUFFER_SESSION_SHARED
            },
            "internalBufferBindings": {
                "placement": CODEC_BUFFER_PLACEMENT
            },
            "internalBufferIds": {
                "placement": SESSION_PLACEMENT_BUFFER_ID
            },
            "patchOpcodes": {
                "allocateOrResize": PATCH_ALLOCATE_OR_RESIZE,
                "write": PATCH_WRITE,
                "fill": PATCH_FILL,
                "copy": PATCH_COPY,
                "retire": PATCH_RETIRE
            },
            "primitiveKinds": {
                "glyph": PRIMITIVE_GLYPH,
                "decoration": PRIMITIVE_DECORATION,
                "inlineObject": PRIMITIVE_INLINE_OBJECT,
                "clip": PRIMITIVE_CLIP,
                "codec": PRIMITIVE_CODEC
            },
            "retirementKinds": {
                "resource": RETIRE_RESOURCE,
                "buffer": RETIRE_BUFFER,
                "slotRange": RETIRE_SLOT_RANGE,
                "outputBytes": RETIRE_OUTPUT_BYTES
            }
        },
        "textQuery": {
            "flags": {
                "secondary": TEXT_QUERY_SECONDARY,
                "clipped": TEXT_QUERY_CLIPPED,
                "downstream": TEXT_QUERY_DOWNSTREAM
            },
            "affinity": {
                "upstream": TEXT_AFFINITY_UPSTREAM,
                "downstream": TEXT_AFFINITY_DOWNSTREAM
            },
            "unit": {
                "grapheme": TEXT_UNIT_GRAPHEME,
                "word": TEXT_UNIT_WORD,
                "sentence": TEXT_UNIT_SENTENCE,
                "line": TEXT_UNIT_LINE
            },
            "direction": {
                "forward": TEXT_DIRECTION_FORWARD,
                "backward": TEXT_DIRECTION_BACKWARD,
                "left": TEXT_DIRECTION_LEFT,
                "right": TEXT_DIRECTION_RIGHT,
                "up": TEXT_DIRECTION_UP,
                "down": TEXT_DIRECTION_DOWN
            },
            "reason": {
                "notInteger": TEXT_REASON_NOT_INTEGER,
                "outOfRange": TEXT_REASON_OUT_OF_RANGE,
                "reversed": TEXT_REASON_REVERSED,
                "insideGrapheme": TEXT_REASON_INSIDE_GRAPHEME
            },
            "argument": {
                "offset": TEXT_ARGUMENT_OFFSET,
                "start": TEXT_ARGUMENT_START,
                "end": TEXT_ARGUMENT_END
            },
            "noBoundary": TEXT_NO_BOUNDARY
        },
        "status": {
            "ok": 0,
            "invalidHandle": 1,
            "invalidFont": 2,
            "invalidExtents": 3,
            "handleConflict": 4,
            "fontMissing": 5,
            "invalidRequest": 6,
            "resultTooLarge": 7,
            "codecConflict": 8,
            "codecMissing": 9,
            "rootConflict": 10,
            "rootMissing": 11,
            "revisionConflict": 12,
            "fontStackMissing": 13,
            "fontInUse": 14,
            "styleRangeInvalid": 15,
            "styleSplitsCluster": 16,
            "styleNestingInvalid": 17,
            "styleRootInvalid": 18,
            "fontMetricsMissing": 19,
            "registrationInUse": 20,
            "textOffsetInvalid": 21,
            "textQueryInvalid": 22
        }
    })
    .to_string()
}
