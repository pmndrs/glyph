//! Answers a root's updates with the flat engine, for comparing what renderers draw.
//!
//! The retained engine takes every update as always. The flat paragraph then takes the same text,
//! styles and width from it, as an edit of its own, and its publication goes out instead.

use super::*;
use crate::engine::semantic_wire::FlowConstraint;

struct Root {
    id: u32,
    paragraph: FlatParagraph,
    publisher: FlatPublisher,
}

#[derive(Default)]
pub(crate) struct StandIn {
    pub is_on: bool,
    /// Publications that were sent.
    pub sent: u32,
    roots: Vec<Root>,
}

/// What a root's one paragraph is, as the retained engine committed it.
struct Source<'a> {
    text: &'a [u16],
    styles: FlatStyles,
    constraint: FlowConstraint,
    owner: FlatOwner,
}

impl TextEngine {
    /// An error if the root holds more than the flat engine has.
    fn flat_source(&self, root: u32) -> Flat<Source<'_>> {
        let missing = FlatError::Engine(EngineError::InvalidRequest);
        let planner = self.planners.get(&root).ok_or(missing)?;
        let [ordered] = planner.ordered_paragraphs[..] else {
            return Err(missing);
        };
        let state = &planner.paragraph(ordered.id).ok_or(missing)?.state;
        let geometry = state.geometry.committed();
        let ([constraint], [region]) = (&geometry.constraints[..], &geometry.regions[..]) else {
            return Err(missing);
        };
        let styles = state.styles.committed();
        Ok(Source {
            text: &state.text.committed().units,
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
        root: u32,
        (codec, capability_set): (u32, u32),
        checkpoint: bool,
    ) -> Flat<&FlatPublisher> {
        let source = engine.flat_source(root)?;
        let mut context = engine
            .flat_context(shaper, codec, capability_set)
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
        own.publisher.publish(&context, paragraph, checkpoint)?;
        Ok(&own.publisher)
    }

    pub fn sent(&mut self, root: u32) {
        self.sent += 1;
        if let Some(own) = self.roots.iter_mut().find(|own| own.id == root) {
            own.publisher.published(&mut own.paragraph);
        }
    }

    pub fn forget(&mut self, root: u32) {
        self.roots.retain(|own| own.id != root);
    }
}
