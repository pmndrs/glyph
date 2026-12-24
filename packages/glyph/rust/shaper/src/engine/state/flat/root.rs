//! A root as its host drives it: updates and preparations off the wire, its texts, and what the
//! renderer was sent of them.

use super::{
    super::text_mutation::{
        apply_text_mutations, decoded_inserted_units, valid_utf16_boundary_pair,
    },
    *,
};
use crate::engine::{
    frame::{
        ALIGN_START, AXIS_EXACT, AXIS_UNCONSTRAINED, BLOCK_ALIGN_START, CommittedUpdate,
        ORIENTATION_MIXED, OVERFLOW_VISIBLE, RootRevision, SEMANTIC_VIEW_GLYPH_INFO,
        SEMANTIC_VIEW_LAYOUT_INSPECTION, SEMANTIC_VIEW_MASK, SEMANTIC_VIEW_MEASUREMENT,
        SHAPE_RECTANGLE, UpdateRequest, WRITING_HORIZONTAL_TB,
    },
    id_map::IdMap,
    layout_query::MEASUREMENT_FLAG_PRIOR_GLYPH_INFO,
    semantic_wire::{FlowConstraint, FlowRegion, GeometryBatch, ParagraphMutation, RecordSpan},
    sort,
    state::{MeasuredParagraphs, PreparationTarget},
};
use alloc::boxed::Box;

#[derive(Default)]
pub(crate) struct FlatRoot {
    revision: RootRevision,
    /// Set by a failure that its host answers with a new start.
    is_lost: bool,
    /// The last generation the renderer said it has.
    acknowledged: u32,
    codec: Option<(u32, u32)>,
    codec_fingerprint: u64,
    texts: IdMap<Text>,
    /// The places of the texts, by ascending id, in the order that they paint.
    order: Vec<u32>,
    /// Whether there are other texts than at the last publication, or another order.
    has_others: bool,
    publisher: FlatPublisher,
    /// The sizes that its host asked for, which a preparation answers with and a publication carries.
    pub measured: Vec<SemanticRecord>,
}

/// It draws nothing before its text comes and after an error.
#[derive(Default)]
struct Text {
    paragraph: Box<FlatParagraph>,
    /// Whether its host removed it, which the renderer is still to be told.
    is_gone: bool,
    /// Whether its host spoke of it since the last publication.
    is_changed: bool,
    /// Whether its host was told its size without the glyph info.
    owes_info: bool,
    order: u32,
    /// What it trades places with the others of, unless it is 0, and its rank among those.
    scope: u32,
    rank: f64,
}

/// The records of one text in a request: its edits, styles, constraints and inline objects.
type Part = (u32, [RecordSpan; 4]);

/// Why a root has nothing to send or to answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Refusal {
    pub error: EngineError,
    /// The paragraph and the style at fault, 0 where none is.
    pub fault: FrameFault,
    /// Whether a preparation failed, which loses that paragraph alone: it draws nothing until its host
    /// says all of it again. An update that fails loses the root.
    pub is_confined: bool,
}

impl Refusal {
    fn of(paragraph_id: u32, error: EngineError) -> Self {
        let fault = FrameFault {
            paragraph_id,
            ..error.fault()
        };
        Self {
            error,
            fault,
            is_confined: false,
        }
    }
}

impl From<EngineError> for Refusal {
    fn from(error: EngineError) -> Self {
        Self::of(0, error)
    }
}

/// The block end of a region without one, as `engine-encoding.ts` writes it.
const UNBOUNDED: f32 = 16_777_216.0;

/// What the paragraph is laid out in and who draws it, or the name of what is missing here.
fn settings(
    geometry: GeometryBatch<'_>,
    slot_base: u32,
) -> Flat<Option<(FlatSettings, FlatOwner)>> {
    if geometry.inline_object_count() != 0 {
        return Err(EngineError::Unsupported("inlineObjects"));
    }
    let Some(constraint) = geometry.constraint(0) else {
        return Ok(None);
    };
    let region = geometry.region(constraint.region_start as usize);
    let region = region.ok_or(EngineError::InvalidRequest)?;
    if let Some(name) = missing_setting(&constraint, &region) {
        return Err(EngineError::Unsupported(name));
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
        slot_base,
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

    /// A text that its host did not remove.
    pub fn paragraph(&self, id: u32) -> Option<&FlatParagraph> {
        let text = self.texts.get(&id).filter(|text| !text.is_gone);
        text.map(|text| &*text.paragraph)
    }

    pub fn revision(&self) -> Result<RootRevision, EngineError> {
        if self.is_lost {
            return Err(EngineError::RootMissing);
        }
        Ok(self.revision)
    }

    /// Where the graphemes of a paragraph's text start, and its end.
    pub fn grapheme_boundaries(&self, paragraph_id: u32) -> Option<&[u32]> {
        let paragraph = self.paragraph(paragraph_id).filter(|_| !self.is_lost);
        paragraph.map(|paragraph| &*paragraph.bounds)
    }

    /// A failure of the root, which names its text if there is only one.
    fn refuse(&self, error: EngineError) -> Refusal {
        let mut ids = self.texts.iter().map(|(id, _)| id);
        let only = ids.next().filter(|_| ids.next().is_none());
        Refusal::of(only.unwrap_or(0), error)
    }

    /// Why what was prepared cannot be sent.
    pub fn too_large(&self) -> Refusal {
        self.refuse(EngineError::ResultTooLarge)
    }

    /// Whether the codec with this handle may not go yet.
    pub fn uses_codec(&self, handle: u32) -> bool {
        self.codec.is_some_and(|(own, _)| own == handle)
    }

    /// Whether the font stack with this handle may not go yet.
    pub fn uses_font_stack(&self, handle: u32) -> bool {
        self.texts.values().any(|text| {
            let paragraph = &text.paragraph;
            paragraph.valid && paragraph.styles.arena.references_font_stack(handle)
        })
    }

    /// Loses the root, whose host then says all of it again.
    pub fn lose(&mut self) {
        self.is_lost = true;
    }

    /// Takes in what `request` says of each text and lays it out, by ascending id. After an error of
    /// its own a text draws nothing until its host says all of it again, and the texts after it are
    /// as they were.
    pub fn prepare(
        &mut self,
        engine: &TextEngine,
        shaper: &mut ShaperRegistry,
        request: UpdateRequest<'_>,
        target: PreparationTarget<'_>,
    ) -> Result<(), Refusal> {
        let views = request.semantic_view_mask;
        if views & SEMANTIC_VIEW_LAYOUT_INSPECTION != 0 {
            return Err(EngineError::Unsupported("semanticViews").into());
        }
        self.measured.clear();
        let codec = (request.codec_handle, request.capability_set);
        if !request.limits.all_nonzero() || self.codec.is_some_and(|held| held != codec) {
            return Err(EngineError::InvalidRequest.into());
        }
        let mut context = engine
            .flat_context(shaper, codec.0, codec.1)
            .ok_or(EngineError::CodecMissing)?;
        let (ids, parts) = self.parts(request)?;
        self.codec = Some(codec);
        self.codec_fingerprint = context.codec.fingerprint();
        if let Some(ids) = ids {
            self.name(&context, request, &ids)?;
        }
        // A text that is read is measured even if nothing is said of it.
        let read = match target {
            PreparationTarget::One(id) => Some(id),
            PreparationTarget::Dirty(..) => None,
        };
        let read = read.filter(|read| parts.iter().all(|(id, _)| id != read));
        let parts = parts.into_iter().map(|(id, spans)| (id, Some(spans)));
        for (id, spans) in parts.chain(read.map(|id| (id, None))) {
            let text = self.texts.get_mut(&id).ok_or(EngineError::InvalidRequest)?;
            let paragraph = &mut *text.paragraph;
            let measured = &mut self.measured;
            let made = (|| {
                if target.reads_prior(id, views) && paragraph.valid {
                    let summary = measured.len();
                    paragraph.measure(measured, true)?;
                    measured[summary].flags |= MEASUREMENT_FLAG_PRIOR_GLYPH_INFO;
                }
                if let Some(spans) = spans {
                    text.is_changed = true;
                    lay_out(paragraph, &mut context, request, spans)?;
                }
                if views & SEMANTIC_VIEW_MEASUREMENT != 0 && target.reads(id) {
                    text.owes_info = views & SEMANTIC_VIEW_GLYPH_INFO == 0;
                    paragraph.measure(measured, !text.owes_info)?;
                }
                Ok(())
            })();
            made.map_err(|error| {
                paragraph.empty();
                Refusal {
                    is_confined: true,
                    ..Refusal::of(id, error)
                }
            })?;
        }
        Ok(())
    }

    /// The texts there are after `request` if it makes or removes any, and what it says of each, both
    /// by ascending id. Changes nothing, so that a request that contradicts itself leaves the root as
    /// it was.
    fn parts(&self, request: UpdateRequest<'_>) -> Result<(Option<Vec<u32>>, Vec<Part>), Refusal> {
        let mut ids = Vec::new();
        let mutations = request.paragraph_mutations;
        let orders = request.paragraph_order_mutations;
        let mut names_texts = mutations.len() + orders.len() != 0;
        if names_texts {
            grow(&mut ids, self.texts.len() + mutations.len())?;
            let here = self.texts.iter().filter(|(_, text)| !text.is_gone);
            ids.extend(here.map(|(id, _)| id));
        }
        // A host says what it removes first.
        for index in 0..mutations.len() {
            match mutations.get(index).ok_or(EngineError::InvalidRequest)? {
                ParagraphMutation::Remove { paragraph_id } => {
                    let at = ids.binary_search(&paragraph_id);
                    ids.remove(
                        at.map_err(|_| Refusal::of(paragraph_id, EngineError::InvalidRequest))?,
                    );
                }
                ParagraphMutation::Upsert {
                    paragraph_id: 0, ..
                } => return Err(EngineError::InvalidRequest.into()),
                ParagraphMutation::Upsert { paragraph_id, .. } => {
                    if let Err(at) = ids.binary_search(&paragraph_id) {
                        ids.insert(at, paragraph_id);
                    }
                }
            }
        }
        for index in 0..orders.len() {
            let own = orders.get(index).ok_or(EngineError::InvalidRequest)?;
            if ids.binary_search(&own.paragraph_id).is_err() {
                return Err(Refusal::of(own.paragraph_id, EngineError::InvalidRequest));
            }
        }
        let (texts, styles) = (request.text_mutations, request.style_mutations);
        let geometry = request.geometry;
        let boxes = geometry.constraint_count();
        let ends = [
            texts.len(),
            styles.len(),
            boxes,
            geometry.inline_object_count(),
        ];
        let id_at = |kind: usize, at: usize| match kind {
            0 => texts.paragraph_id(at),
            1 => styles.paragraph_id(at),
            2 => geometry.paragraph_id(at),
            _ => geometry.paragraph_id(boxes + at),
        };
        let mut parts: Vec<Part> = Vec::new();
        let mut at = [0; 4];
        loop {
            let mut next = u32::MAX;
            for kind in (0..4).filter(|kind| at[*kind] < ends[*kind]) {
                next = next.min(id_at(kind, at[kind]).ok_or(EngineError::InvalidRequest)?);
            }
            if at == ends {
                return Ok((names_texts.then_some(ids), parts));
            }
            // A request that declares nothing is about the only text there is.
            if !names_texts && self.texts.values().all(|text| text.is_gone) {
                names_texts = true;
                ids.push(next);
            }
            let is_there = if names_texts {
                ids.binary_search(&next).is_ok()
            } else {
                self.texts.get(&next).is_some_and(|text| !text.is_gone)
            };
            let is_sorted = parts.last().is_none_or(|(last, _)| *last < next);
            if next == 0 || !is_sorted || !is_there {
                return Err(Refusal::of(next, EngineError::InvalidRequest));
            }
            let spans = core::array::from_fn(|kind| {
                let start = at[kind];
                while at[kind] < ends[kind] && id_at(kind, at[kind]) == Some(next) {
                    at[kind] += 1;
                }
                RecordSpan {
                    start,
                    end: at[kind],
                }
            });
            grow(&mut parts, 1)?;
            parts.push((next, spans));
        }
    }

    /// Lets go of the texts that `request` removes, makes the new ones among `ids`, and notes how they
    /// are ordered.
    fn name(
        &mut self,
        context: &FlatContext<'_>,
        request: UpdateRequest<'_>,
        ids: &[u32],
    ) -> Flat<()> {
        self.has_others = true;
        let mutations = request.paragraph_mutations;
        for index in 0..mutations.len() {
            if let Some(ParagraphMutation::Remove { paragraph_id }) = mutations.get(index)
                && let Some(text) = self.texts.get_mut(&paragraph_id)
            {
                text.paragraph.empty();
                text.is_gone = true;
            }
        }
        for id in ids {
            if let Some(text) = self.texts.get_mut(id) {
                text.is_gone = false;
                continue;
            }
            let mut text = Text::default();
            text.paragraph.owner.paragraph_id = *id;
            text.paragraph.owner.slot_base = self.publisher.reserve(context, *id)?;
            self.texts.insert(*id, text);
        }
        for index in 0..mutations.len() {
            if let Some(ParagraphMutation::Upsert {
                paragraph_id,
                order,
            }) = mutations.get(index)
                && let Some(text) = self.texts.get_mut(&paragraph_id)
            {
                text.order = order;
            }
        }
        let orders = request.paragraph_order_mutations;
        for own in (0..orders.len()).filter_map(|index| orders.get(index)) {
            if let Some(text) = self.texts.get_mut(&own.paragraph_id) {
                (text.scope, text.rank) = (own.scope, own.rank);
            }
        }
        Ok(())
    }

    /// Sorts the texts by the order their host gave them, then by id. Those of a scope trade the
    /// places they have so by their ranks.
    fn sort(&mut self) -> Flat<()> {
        let here = self.texts.values().filter(|text| !text.is_gone);
        let mut texts: Vec<&Text> = Vec::new();
        grow(&mut texts, self.texts.len())?;
        texts.extend(here);
        let (mut all, mut held, mut ranked) = (Vec::new(), Vec::new(), Vec::new());
        for pairs in [&mut all, &mut held, &mut ranked] {
            sort::prepare_pairs(pairs, texts.len())?;
        }
        all.extend(
            (0..)
                .zip(&texts)
                .map(|(at, text)| (u64::from(text.order), at)),
        );
        sort::sort_pairs(&mut all);
        for (place, (_, at)) in (0..).zip(&all) {
            let text = texts[*at as usize];
            if text.scope != 0 {
                held.push((u64::from(text.scope), place));
                ranked.push((sort::f64_key(text.rank), place));
            }
        }
        sort::sort_pairs(&mut held);
        sort::sort_pairs(&mut ranked);
        let at = |place: u32| all[place as usize].1;
        for (rank, own) in (0..).zip(&mut ranked) {
            own.0 = sort::pack2(texts[at(own.1) as usize].scope, rank);
        }
        sort::sort_pairs(&mut ranked);
        self.order.clear();
        grow(&mut self.order, all.len())?;
        self.order.extend(all.iter().map(|(_, at)| *at));
        for ((_, place), (_, own)) in held.iter().zip(&ranked) {
            self.order[*place as usize] = at(*own);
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
    ) -> Result<(), Refusal> {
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
        let views = request.semantic_view_mask & SEMANTIC_VIEW_MASK;
        if views & !SEMANTIC_VIEW_GLYPH_INFO != 0 {
            return Err(EngineError::Unsupported("semanticViews").into());
        }
        self.is_lost = true;
        self.acknowledged = request.acknowledged_publication_generation;
        let none = MeasuredParagraphs::Only(&[]);
        let target = PreparationTarget::Dirty(none, none);
        self.prepare(engine, shaper, request, target)
            .map_err(|refusal| Refusal {
                is_confined: false,
                ..refusal
            })?;
        let context = engine
            .flat_context(shaper, request.codec_handle, request.capability_set)
            .ok_or(EngineError::CodecMissing)?;
        if views != 0 {
            let texts = self.texts.iter_mut().map(|(_, text)| text);
            for text in texts.filter(|text| text.owes_info && text.paragraph.valid) {
                text.paragraph.measure(&mut self.measured, true)?;
                text.owes_info = false;
            }
        }
        let checkpoint = self.revision.root == 0 || request.consumed_revision != self.revision.root;
        let bindings = request.publish_bindings;
        if self.has_others {
            self.sort()?;
        }
        let made = {
            let (mut texts, mut changed) = (Vec::new(), Vec::new());
            grow(&mut texts, self.texts.len())?;
            for (id, text) in self.texts.iter_mut().filter(|(_, text)| !text.is_gone) {
                if text.is_changed {
                    grow(&mut changed, 1)?;
                    changed.push(texts.len());
                }
                texts.push((id, &mut *text.paragraph));
            }
            let changed = (!self.has_others).then_some(&changed[..]);
            self.publisher.publish(
                &context,
                &mut texts,
                &self.order,
                changed,
                checkpoint,
                bindings,
            )
        };
        made.map_err(|error| self.refuse(error))
    }

    /// What `update` prepared.
    pub fn plan(&self) -> RenderPlanView<'_> {
        let (codec_handle, capability_set) = self.codec.unwrap_or_default();
        RenderPlanView {
            codec_handle,
            capability_set,
            codec_fingerprint: self.codec_fingerprint,
            ..self.publisher.plan()
        }
    }

    /// Says that the renderer was sent it.
    pub fn commit(&mut self, root_id: u32) -> CommittedUpdate {
        let checkpoint = self.publisher.is_checkpoint();
        let required_base_revision = if checkpoint { 0 } else { self.revision.root };
        self.publisher.published();
        if core::mem::take(&mut self.has_others) {
            let gone = self.texts.iter().filter(|(_, text)| text.is_gone);
            let gone: Vec<u32> = gone.map(|(id, _)| id).collect();
            for id in gone {
                self.texts.remove(&id);
            }
        }
        for (_, text) in self.texts.iter_mut() {
            text.is_changed = false;
            text.paragraph.clear_dirty();
        }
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

/// Brings one text to what its records in `request` say.
fn lay_out(
    paragraph: &mut FlatParagraph,
    context: &mut FlatContext<'_>,
    request: UpdateRequest<'_>,
    [edits, changes, constraints, inline_objects]: [RecordSpan; 4],
) -> Flat<()> {
    let invalid = |_| EngineError::InvalidRequest;
    let edits = request.text_mutations.span(edits).map_err(invalid)?;
    let changes = request.style_mutations.span(changes).map_err(invalid)?;
    let geometry = request.geometry.spans(constraints, inline_objects);
    let geometry = geometry.map_err(invalid)?;
    let old = paragraph.text();
    let mut inserted = Vec::new();
    let (mut start, mut removed) = (0, 0);
    if edits.len() == 1 {
        let edit = edits.get(0).ok_or(EngineError::InvalidRequest)?;
        (start, removed) = (edit.text_start as usize, edit.delete_count as usize);
        grow(&mut inserted, edit.insert_utf16_le.len() / 2)?;
        inserted.extend(decoded_inserted_units(edit.insert_utf16_le));
    } else if edits.len() > 1 {
        removed = old.len();
        inserted = old.to_vec();
        apply_text_mutations(&mut inserted, edits)?;
    }
    let end = start
        .checked_add(removed)
        .filter(|end| *end <= old.len())
        .ok_or(EngineError::InvalidRequest)?;
    // A range of a style is a range of the new text, whoever moved it.
    let styles = if edits.len() == 0 && changes.len() == 0 {
        None
    } else {
        let none = StyleArena::default();
        let held = if paragraph.valid {
            &paragraph.styles.arena
        } else {
            &none
        };
        let units = old.len() - removed + inserted.len();
        let units = u32::try_from(units).map_err(|_| EngineError::ResultTooLarge)?;
        // The new text, which is not written anywhere yet: an edit costs no copy of a long one.
        let unit = |at: usize| match at.checked_sub(start) {
            None => old.get(at).copied(),
            Some(at) => {
                let kept = || old.get(end + at - inserted.len());
                inserted.get(at).or_else(kept).copied()
            }
        };
        let is_boundary = |at: u32| {
            let before = || unit(at.checked_sub(1)? as usize);
            at <= units && valid_utf16_boundary_pair(before(), unit(at as usize))
        };
        Some(FlatStyles::after(
            held,
            changes,
            units,
            is_boundary,
            context.stacks,
        )?)
    };
    let text = Some(FlatText {
        start,
        removed,
        inserted: &inserted,
    });
    let (settings, owner) = settings(geometry, paragraph.owner.slot_base)?.unzip();
    let owner = owner.unwrap_or(paragraph.owner);
    if !paragraph.valid {
        // Its records are still to be written.
        paragraph.owner = owner;
    }
    let change = FlatChange {
        text,
        styles,
        settings,
    };
    if paragraph.valid || change.styles.is_some() || settings.is_some() {
        paragraph.apply(context, change)?;
        paragraph.set_owner(context, owner)?;
    }
    Ok(())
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
