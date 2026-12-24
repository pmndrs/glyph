//! A root as its host drives it: updates and preparations off the wire, one paragraph, and what
//! the renderer was sent of it.

use super::{
    super::text_mutation::{apply_text_mutations, decoded_inserted_units},
    *,
};
use crate::engine::{
    frame::{
        ALIGN_START, AXIS_EXACT, AXIS_UNCONSTRAINED, BLOCK_ALIGN_START, CommittedUpdate,
        ORIENTATION_MIXED, OVERFLOW_VISIBLE, RootRevision, SEMANTIC_VIEW_MASK, SHAPE_RECTANGLE,
        UpdateRequest, WRITING_HORIZONTAL_TB,
    },
    semantic_wire::{FlowConstraint, FlowRegion, GeometryBatch, ParagraphMutation},
};

#[derive(Default)]
pub(crate) struct FlatRoot {
    revision: RootRevision,
    /// Set by a failure that its host answers with a new start.
    is_lost: bool,
    /// The last generation the renderer said it has.
    acknowledged: u32,
    codec: Option<(u32, u32)>,
    /// Its paragraph, which draws nothing before its text comes and after an error.
    id: Option<u32>,
    paragraph: FlatParagraph,
    publisher: FlatPublisher,
}

/// The block end of a region without one, as `engine-encoding.ts` writes it.
const UNBOUNDED: f32 = 16_777_216.0;

/// What the paragraph is laid out in and who draws it, or the name of what is missing here.
fn settings(geometry: GeometryBatch<'_>) -> Flat<Option<(FlatSettings, FlatOwner)>> {
    if geometry.inline_object_count() != 0 {
        return Err(EngineError::Unsupported("inlineObjects").into());
    }
    let Some(constraint) = geometry.constraint(0) else {
        return Ok(None);
    };
    let region = geometry.region(constraint.region_start as usize);
    let region = region.ok_or(EngineError::InvalidRequest)?;
    if let Some(name) = missing_setting(&constraint, &region) {
        return Err(EngineError::Unsupported(name).into());
    }
    let settings = FlatSettings {
        width: constraint.width,
        wrap: constraint.wrap,
    };
    let owner = FlatOwner {
        paragraph_id: constraint.paragraph_id,
        transform_index: region.transform_index,
        region_id: region.id,
        flow_thread_id: constraint.flow_thread_id,
        clip_id: 0,
    };
    Ok(Some((settings, owner)))
}

/// A setting of the paragraph that the flat engine would lay out as if it were not there. Both
/// records are taken apart whole, so that a new field has to be answered for here.
fn missing_setting(constraint: &FlowConstraint, region: &FlowRegion) -> Option<&'static str> {
    let FlowConstraint {
        paragraph_id: _,
        flow_thread_id: _,
        width,
        // Only of a height mode that is refused.
        height: _,
        viewport_block_start,
        viewport_block_end,
        resume_block_offset,
        max_lines,
        region_start: _,
        resume_cluster,
        region_count,
        resume_region,
        width_mode,
        height_mode,
        wrap: _,
        align,
        overflow,
        block_align,
        first_line_indent,
        space_before,
        space_after,
        // Only of justified text, which is refused.
        justify_min_word_space_ratio: _,
        justify_max_word_space_ratio: _,
        justify_letter_space_expansion: _,
        last_line: _,
        drop_cap_lines,
        // Only of a drop cap, which is refused.
        drop_cap_alignment: _,
        drop_cap_side: _,
        drop_cap_margin_inline: _,
        drop_cap_margin_block: _,
        drop_cap_vertices_offset: _,
        drop_cap_vertex_count: _,
    } = *constraint;
    let FlowRegion {
        id: _,
        geometry_revision: _,
        transform_index: _,
        // Only of a polygon, which is refused.
        vertices_offset: _,
        vertex_count: _,
        exclusion_start: _,
        exclusion_count,
        shape,
        writing_mode,
        text_orientation,
        inline_start,
        block_start,
        inline_end,
        block_end,
        clip_inline_start,
        clip_block_start,
        clip_inline_end,
        clip_block_end,
    } = *region;
    let whole = [0.0, 0.0, width, UNBOUNDED];
    let settings = [
        ("columns", region_count != 1),
        ("width", width_mode != AXIS_EXACT),
        ("height", height_mode != AXIS_UNCONSTRAINED),
        ("maxLines", max_lines != 0),
        ("overflow", overflow != OVERFLOW_VISIBLE),
        (
            "align",
            [align, block_align] != [ALIGN_START, BLOCK_ALIGN_START],
        ),
        ("firstLineIndent", first_line_indent != 0.0),
        ("spaceBefore", space_before != 0.0),
        ("spaceAfter", space_after != 0.0),
        ("dropCap", drop_cap_lines != 0),
        ("exclusions", exclusion_count != 0),
        (
            "flow",
            [shape, writing_mode, text_orientation]
                != [SHAPE_RECTANGLE, WRITING_HORIZONTAL_TB, ORIENTATION_MIXED]
                || [inline_start, block_start, inline_end, block_end] != whole
                || [
                    clip_inline_start,
                    clip_block_start,
                    clip_inline_end,
                    clip_block_end,
                ] != whole
                || [viewport_block_start, viewport_block_end] != [0.0, UNBOUNDED]
                || resume_block_offset != 0.0
                || (resume_cluster, resume_region) != (0, 0),
        ),
    ];
    settings
        .into_iter()
        .find_map(|(name, is_missing)| is_missing.then_some(name))
}

impl FlatRoot {
    /// The root after its host lost track of it. The renderer keeps the generation it has.
    pub fn reset(&mut self) {
        *self = Self {
            acknowledged: self.acknowledged,
            ..Self::default()
        };
    }

    #[cfg(test)]
    pub fn paragraph(&self) -> &FlatParagraph {
        &self.paragraph
    }

    pub fn revision(&self) -> Result<RootRevision, EngineError> {
        if self.is_lost {
            return Err(EngineError::RootMissing);
        }
        Ok(self.revision)
    }

    /// Its paragraph, if that draws nothing until its host says all of it again.
    pub fn refused(&self) -> Option<u32> {
        self.id.filter(|_| !self.paragraph.valid)
    }

    /// Whether the codec with this handle may not go yet.
    pub fn uses_codec(&self, handle: u32) -> bool {
        self.codec.is_some_and(|(own, _)| own == handle)
    }

    /// Whether the font stack with this handle may not go yet.
    pub fn uses_font_stack(&self, handle: u32) -> bool {
        self.paragraph.valid && self.paragraph.styles.arena.references_font_stack(handle)
    }

    /// Takes in what `request` says of the paragraph and lays it out. After an error of its own
    /// the paragraph draws nothing until its host says all of it again.
    pub fn prepare(
        &mut self,
        engine: &TextEngine,
        shaper: &mut ShaperRegistry,
        request: UpdateRequest<'_>,
    ) -> Flat<()> {
        if request.semantic_view_mask & SEMANTIC_VIEW_MASK != 0 {
            return Err(EngineError::Unsupported("measure()").into());
        }
        let codec = (request.codec_handle, request.capability_set);
        if !request.limits.all_nonzero() || *self.codec.get_or_insert(codec) != codec {
            return Err(EngineError::InvalidRequest.into());
        }
        let mut context = engine
            .flat_context(shaper, codec.0, codec.1)
            .ok_or(EngineError::CodecMissing)?;
        self.name(request)?;
        self.lay_out(&mut context, request).map_err(|error| {
            self.paragraph.empty();
            match (error, self.id) {
                (FlatError::Engine(error), Some(id)) => error.in_paragraph(id).into(),
                _ => error,
            }
        })
    }

    /// Settles which paragraph `request` is about.
    fn name(&mut self, request: UpdateRequest<'_>) -> Flat<()> {
        let mutations = request.paragraph_mutations;
        for index in 0..mutations.len() {
            match mutations.get(index).ok_or(EngineError::InvalidRequest)? {
                ParagraphMutation::Remove { paragraph_id } if self.id == Some(paragraph_id) => {
                    self.id = None;
                    self.paragraph.empty();
                }
                ParagraphMutation::Remove { .. } => return Err(EngineError::InvalidRequest.into()),
                ParagraphMutation::Upsert { paragraph_id, .. } => {
                    if *self.id.get_or_insert(paragraph_id) != paragraph_id {
                        return Err(EngineError::Unsupported("several texts in a root").into());
                    }
                }
            }
        }
        match request_semantic_paragraph_id(request)? {
            Some(id) if *self.id.get_or_insert(id) != id => Err(EngineError::InvalidRequest.into()),
            _ => Ok(()),
        }
    }

    fn lay_out(&mut self, context: &mut FlatContext<'_>, request: UpdateRequest<'_>) -> Flat<()> {
        let paragraph = &mut self.paragraph;
        let old = paragraph.text();
        let texts = request.text_mutations;
        let mut inserted = Vec::new();
        let (mut start, mut end) = (0, 0);
        if texts.len() == 1 {
            let text = texts.get(0).ok_or(EngineError::InvalidRequest)?;
            start = text.text_start as usize;
            end = start.saturating_add(text.delete_count as usize);
            grow(&mut inserted, text.insert_utf16_le.len() / 2)?;
            inserted.extend(decoded_inserted_units(text.insert_utf16_le));
        } else if texts.len() > 1 {
            end = old.len();
            inserted = old.to_vec();
            apply_text_mutations(&mut inserted, texts)?;
        }
        if start > end || end > old.len() {
            return Err(EngineError::InvalidRequest.into());
        }
        let removed = end - start;
        let units = old.len() - removed + inserted.len();
        let unit = |at: usize| match at.checked_sub(start) {
            None => old[at],
            Some(at) => *inserted
                .get(at)
                .unwrap_or_else(|| &old[end + at - inserted.len()]),
        };
        let is_boundary = |at: u32| {
            let at = at as usize;
            at == 0
                || at == units
                || at < units && valid_utf16_boundary(&[unit(at - 1), unit(at)], 1)
        };
        // A range of a style is a range of the new text, whoever moved it.
        let styles = if texts.len() == 0 && request.style_mutations.len() == 0 {
            None
        } else {
            let none = StyleArena::default();
            let held = if paragraph.valid {
                &paragraph.styles.arena
            } else {
                &none
            };
            let units = u32::try_from(units).map_err(|_| EngineError::ResultTooLarge)?;
            let changes = request.style_mutations;
            Some(FlatStyles::after(
                held,
                changes,
                units,
                is_boundary,
                context.stacks,
            )?)
        };
        let (settings, owner) = settings(request.geometry)?.unzip();
        let owner = owner.unwrap_or(paragraph.owner);
        if !paragraph.valid {
            // Its records are still to be written.
            paragraph.owner = owner;
        }
        let change = FlatChange {
            text: Some(FlatText {
                start,
                removed,
                inserted: &inserted,
            }),
            styles,
            settings,
        };
        if paragraph.valid || change.styles.is_some() || settings.is_some() {
            paragraph.apply(context, change)?;
            paragraph.set_owner(context, owner)?;
        }
        Ok(())
    }

    /// Prepares the publication `generation`, which holds what `request` says and what was
    /// prepared before it.
    pub fn update(
        &mut self,
        engine: &TextEngine,
        shaper: &mut ShaperRegistry,
        request: UpdateRequest<'_>,
        generation: u32,
    ) -> Flat<()> {
        if request.expected_engine_revision != self.revision.engine
            || request.consumed_revision > self.revision.root
            || !(self.acknowledged..generation)
                .contains(&request.acknowledged_publication_generation)
        {
            return Err(EngineError::RevisionConflict.into());
        }
        if self.revision.engine == u32::MAX {
            return Err(EngineError::RevisionExhausted.into());
        }
        self.is_lost = true;
        self.acknowledged = request.acknowledged_publication_generation;
        self.prepare(engine, shaper, request)?;
        let context = engine
            .flat_context(shaper, request.codec_handle, request.capability_set)
            .ok_or(EngineError::CodecMissing)?;
        let checkpoint = self.revision.root == 0 || request.consumed_revision != self.revision.root;
        let bindings = request.publish_bindings;
        self.publisher
            .publish(&context, &self.paragraph, checkpoint, bindings)
    }

    /// What `update` prepared.
    pub fn plan(&self) -> RenderPlanView<'_> {
        self.publisher.plan(self.codec.unwrap_or_default().0)
    }

    /// Says that the renderer was sent it.
    pub fn commit(&mut self, root_id: u32) -> CommittedUpdate {
        let checkpoint = self.publisher.is_checkpoint();
        let required_base_revision = if checkpoint { 0 } else { self.revision.root };
        self.publisher.published(&mut self.paragraph);
        self.is_lost = false;
        self.revision.engine += 1;
        self.revision.root += 1;
        CommittedUpdate {
            root_id,
            revision: self.revision,
            required_base_revision,
            checkpoint,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::frame::{
        ALIGN_JUSTIFY, AXIS_AT_MOST, LAST_LINE_AUTO, OVERFLOW_CLIP, OVERFLOW_ELLIPSIS, WRAP_WORD,
    };

    fn plain() -> (FlowConstraint, FlowRegion) {
        (
            FlowConstraint {
                paragraph_id: 1,
                flow_thread_id: 1,
                width: 100.0,
                height: 0.0,
                viewport_block_start: 0.0,
                viewport_block_end: UNBOUNDED,
                resume_block_offset: 0.0,
                max_lines: 0,
                region_start: 0,
                resume_cluster: 0,
                region_count: 1,
                resume_region: 0,
                width_mode: AXIS_EXACT,
                height_mode: AXIS_UNCONSTRAINED,
                wrap: WRAP_WORD,
                align: ALIGN_START,
                overflow: OVERFLOW_VISIBLE,
                block_align: BLOCK_ALIGN_START,
                first_line_indent: 0.0,
                space_before: 0.0,
                space_after: 0.0,
                justify_min_word_space_ratio: 0.0,
                justify_max_word_space_ratio: 0.0,
                justify_letter_space_expansion: 0.0,
                last_line: LAST_LINE_AUTO,
                drop_cap_lines: 0,
                drop_cap_alignment: 0,
                drop_cap_side: 0,
                drop_cap_margin_inline: 0.0,
                drop_cap_margin_block: 0.0,
                drop_cap_vertices_offset: 0,
                drop_cap_vertex_count: 0,
            },
            FlowRegion {
                id: 1,
                geometry_revision: 1,
                transform_index: 0,
                vertices_offset: 0,
                vertex_count: 0,
                exclusion_start: 0,
                exclusion_count: 0,
                shape: SHAPE_RECTANGLE,
                writing_mode: WRITING_HORIZONTAL_TB,
                text_orientation: ORIENTATION_MIXED,
                inline_start: 0.0,
                block_start: 0.0,
                inline_end: 100.0,
                block_end: UNBOUNDED,
                clip_inline_start: 0.0,
                clip_block_start: 0.0,
                clip_inline_end: 100.0,
                clip_block_end: UNBOUNDED,
            },
        )
    }

    #[test]
    fn a_setting_the_flat_engine_lacks_is_refused_by_name() {
        let (constraint, region) = plain();
        assert_eq!(missing_setting(&constraint, &region), None);
        type Set = fn(&mut FlowConstraint);
        let cases: [(&str, Set); 13] = [
            ("columns", |own| own.region_count = 2),
            ("width", |own| own.width_mode = AXIS_AT_MOST),
            ("width", |own| own.width_mode = AXIS_UNCONSTRAINED),
            ("height", |own| own.height_mode = AXIS_EXACT),
            ("maxLines", |own| own.max_lines = 1),
            ("overflow", |own| own.overflow = OVERFLOW_CLIP),
            ("overflow", |own| own.overflow = OVERFLOW_ELLIPSIS),
            ("align", |own| own.align = ALIGN_JUSTIFY),
            ("firstLineIndent", |own| own.first_line_indent = 1.0),
            ("spaceBefore", |own| own.space_before = 1.0),
            ("spaceAfter", |own| own.space_after = 1.0),
            ("dropCap", |own| own.drop_cap_lines = 2),
            ("flow", |own| own.resume_block_offset = 1.0),
        ];
        for (name, set) in cases {
            let mut own = constraint;
            set(&mut own);
            assert_eq!(missing_setting(&own, &region), Some(name));
            assert!(crate::UNSUPPORTED.contains(&name));
        }
        let regions: [fn(&mut FlowRegion); 5] = [
            |own| own.writing_mode = WRITING_HORIZONTAL_TB + 1,
            |own| own.block_start = 1.0,
            |own| own.inline_end = 50.0,
            |own| own.block_end = 50.0,
            |own| own.clip_block_end = 50.0,
        ];
        for set in regions {
            let mut own = region;
            set(&mut own);
            assert_eq!(missing_setting(&constraint, &own), Some("flow"));
        }
    }
}
