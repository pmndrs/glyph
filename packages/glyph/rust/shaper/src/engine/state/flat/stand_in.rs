//! Answers a root's updates with the flat engine.
//!
//! The other engine takes in an update's text, styles and constraints and lays out nothing
//! (`TextEngine::inputs_only`). The flat paragraph takes them from it as an edit of its own.

use super::*;
use crate::engine::{
    flow_geometry::FlowGeometryArena,
    frame::{
        ALIGN_START, AXIS_EXACT, AXIS_UNCONSTRAINED, BLOCK_ALIGN_START, ORIENTATION_MIXED,
        OVERFLOW_VISIBLE, PreparedUpdate, SHAPE_RECTANGLE, WRITING_HORIZONTAL_TB,
    },
    semantic_wire::{FlowConstraint, FlowRegion},
};

struct Root {
    id: u32,
    wrap: u8,
    paragraph: FlatParagraph,
    publisher: FlatPublisher,
}

#[derive(Default)]
pub(crate) struct StandIn {
    /// Publications that were sent.
    pub sent: u32,
    roots: Vec<Root>,
}

/// What a root's one paragraph is after the update that is prepared.
struct Source<'a> {
    text: &'a [u16],
    styles: FlatStyles,
    constraint: FlowConstraint,
    owner: FlatOwner,
}

/// The block end of a region without one, as `engine-encoding.ts` writes it.
const UNBOUNDED: f32 = 16_777_216.0;

/// A setting of the paragraph that the flat engine would lay out as if it were not there. Both
/// records are taken apart whole, so that a new field has to be answered for here.
fn missing_setting(geometry: &FlowGeometryArena) -> Option<&'static str> {
    let [constraint] = &geometry.constraints[..] else {
        return Some("flow");
    };
    let [region] = &geometry.regions[..] else {
        return Some("columns");
    };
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
        region_count: _,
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
    } = region.record;
    let whole = [0.0, 0.0, width, UNBOUNDED];
    let settings = [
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

impl TextEngine {
    /// An error if the root holds more than the flat engine has.
    fn flat_source(&self, root: u32) -> Flat<Source<'_>> {
        let missing = FlatError::Engine(EngineError::InvalidRequest);
        let planner = self.planners.get(&root).ok_or(missing)?;
        let [ordered] = planner.active_order()[..] else {
            return Err(EngineError::Unsupported("several texts in a root").into());
        };
        let state = &planner.paragraph(ordered.id).ok_or(missing)?.state;
        let geometry = state.geometry.active();
        if let Some(name) = missing_setting(geometry) {
            return Err(EngineError::Unsupported(name).into());
        }
        let ([constraint], [region]) = (&geometry.constraints[..], &geometry.regions[..]) else {
            return Err(missing);
        };
        let styles = state.styles.active();
        Ok(Source {
            text: &state.text.active().units,
            styles: FlatStyles::new(&styles.arena, styles.resolved.segments()),
            constraint: *constraint,
            owner: FlatOwner {
                paragraph_id: ordered.id,
                transform_index: region.record.transform_index,
                region_id: region.record.id,
                flow_thread_id: constraint.flow_thread_id,
                clip_id: 0,
            },
        })
    }
}

impl StandIn {
    /// Brings the root's flat paragraph to what the engine holds and prepares its publication.
    pub fn publish(
        &mut self,
        engine: &TextEngine,
        shaper: &mut ShaperRegistry,
        prepared: PreparedUpdate,
    ) -> Flat<RenderPlanView<'_>> {
        let (root, codec) = (prepared.root_id, prepared.codec_handle);
        let source = engine.flat_source(root)?;
        // The wrap mode is fixed when a paragraph is made, so another one makes a new paragraph.
        self.roots
            .retain(|own| own.id != root || own.wrap == source.constraint.wrap);
        let mut context = engine
            .flat_context(shaper, codec, prepared.capability_set)
            .ok_or(EngineError::InvalidRequest)?;
        let at = match self.roots.iter().position(|own| own.id == root) {
            Some(at) => at,
            None => {
                let style = source.styles.first().ok_or(EngineError::InvalidRequest)?;
                let config = FlatConfig {
                    font_stack: style.font_stack_handle,
                    font_size: style.font_size,
                    line_height: style.line_height,
                    letter_spacing: style.letter_spacing,
                    word_spacing: style.word_spacing,
                    raster_pixel_ratio: style.raster_pixel_ratio,
                    foreground_rgba: style.foreground_rgba,
                    width: source.constraint.width,
                    wrap: source.constraint.wrap,
                    direction: style.direction,
                };
                let paragraph = FlatParagraph::new(&mut context, config)?;
                grow(&mut self.roots, 1)?;
                self.roots.push(Root {
                    id: root,
                    wrap: source.constraint.wrap,
                    paragraph,
                    publisher: FlatPublisher::default(),
                });
                self.roots.len() - 1
            }
        };
        let own = &mut self.roots[at];
        let paragraph = &mut own.paragraph;
        if paragraph.valid {
            paragraph.resize(&mut context, source.constraint.width)?;
            let (old, new) = (paragraph.text(), source.text);
            let same = |a: &u16, b: &u16| a == b;
            let mut start = old.iter().zip(new).take_while(|(a, b)| same(a, b)).count();
            // A surrogate pair is edited whole.
            start -= usize::from(start > 0 && (0xd800..0xdc00).contains(&new[start - 1]));
            let rest = old[start..].iter().rev().zip(new[start..].iter().rev());
            let mut kept = rest.take_while(|(a, b)| same(a, b)).count();
            kept -= usize::from(kept > 0 && (0xdc00..0xe000).contains(&new[new.len() - kept]));
            let removed = old.len() - start - kept;
            let inserted = &new[start..new.len() - kept];
            paragraph.update(&mut context, start, removed, inserted, Some(source.styles))?;
        } else {
            paragraph.set_styled(&mut context, source.text, source.styles)?;
        }
        paragraph.set_owner(&context, source.owner)?;
        let checkpoint = prepared.checkpoint;
        own.publisher.publish(&context, paragraph, checkpoint)?;
        if own.publisher.is_checkpoint() != checkpoint {
            return Err(EngineError::RevisionConflict.into());
        }
        Ok(own.publisher.plan(codec))
    }

    pub fn sent(&mut self, root: u32) {
        if let Some(own) = self.roots.iter_mut().find(|own| own.id == root) {
            self.sent += 1;
            own.publisher.published(&mut own.paragraph);
        }
    }

    pub fn forget(&mut self, root: u32) {
        self.roots.retain(|own| own.id != root);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{
        flow_geometry::RetainedRegion,
        frame::{
            ALIGN_JUSTIFY, AXIS_AT_MOST, LAST_LINE_AUTO, OVERFLOW_CLIP, OVERFLOW_ELLIPSIS,
            WRAP_WORD,
        },
    };

    fn plain() -> FlowGeometryArena {
        FlowGeometryArena {
            constraints: vec![FlowConstraint {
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
            }],
            regions: vec![RetainedRegion {
                record: FlowRegion {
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
                vertex_start: 0,
            }],
            ..FlowGeometryArena::default()
        }
    }

    #[test]
    fn a_setting_the_flat_engine_lacks_is_refused_by_name() {
        assert_eq!(missing_setting(&plain()), None);
        type Set = fn(&mut FlowConstraint);
        let cases: [(&str, Set); 12] = [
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
            let mut geometry = plain();
            set(&mut geometry.constraints[0]);
            assert_eq!(missing_setting(&geometry), Some(name));
            assert!(crate::UNSUPPORTED.contains(&name));
        }
        let mut columns = plain();
        columns.regions.push(columns.regions[0]);
        assert_eq!(missing_setting(&columns), Some("columns"));
        let regions: [fn(&mut FlowRegion); 5] = [
            |own| own.writing_mode = WRITING_HORIZONTAL_TB + 1,
            |own| own.block_start = 1.0,
            |own| own.inline_end = 50.0,
            |own| own.block_end = 50.0,
            |own| own.clip_block_end = 50.0,
        ];
        for set in regions {
            let mut geometry = plain();
            set(&mut geometry.regions[0].record);
            assert_eq!(missing_setting(&geometry), Some("flow"));
        }
    }
}
