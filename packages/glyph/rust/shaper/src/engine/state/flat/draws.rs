//! The draw calls of a paragraph, kept up to date by the segments an edit writes.

use super::*;
use crate::engine::codec::BATCH_MATERIAL;

/// Records one after another that one draw call can draw. Rows no record uses may lie between.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FlatDraw {
    /// Stays while an edit leaves records of the draw standing.
    pub id: u32,
    pub technique: u32,
    pub program_variant: u16,
    pub resource: FontResource,
    /// 0 unless the program draws materials apart.
    pub material: u32,
    pub record_start: u32,
    pub record_count: u32,
}

impl FlatDraw {
    pub fn record_end(&self) -> u32 {
        self.record_start + self.record_count
    }

    fn draws_with(&self, other: &Self) -> bool {
        (
            self.technique,
            self.program_variant,
            self.resource,
            self.material,
        ) == (
            other.technique,
            other.program_variant,
            other.resource,
            other.material,
        )
    }
}

/// What draws the glyphs of a font.
#[derive(Clone, Copy)]
struct Program<'a> {
    binding: &'a FontRenderBinding,
    by_material: bool,
}

impl Program<'_> {
    /// A draw of `records`, without an id.
    fn draw(&self, resource: u32, style: &ResolvedStyle, records: Range<u32>) -> Flat<FlatDraw> {
        let resources = self.binding.resources();
        Ok(FlatDraw {
            id: 0,
            technique: self.binding.technique().0,
            program_variant: self.binding.program_variant(),
            resource: *resources
                .get(resource as usize)
                .ok_or(EngineError::InvalidRequest)?,
            material: if self.by_material {
                style.material_id
            } else {
                0
            },
            record_start: records.start,
            record_count: records.end - records.start,
        })
    }
}

/// Adds a draw after the others, as part of the last one if that can draw it.
fn push(draws: &mut Vec<FlatDraw>, next: FlatDraw) -> Flat<()> {
    if let Some(last) = draws.last_mut()
        && last.draws_with(&next)
    {
        last.record_count = next.record_end() - last.record_start;
        return Ok(());
    }
    grow(draws, 1)?;
    draws.push(next);
    Ok(())
}

impl FlatParagraph {
    /// The draw calls of the paragraph, in drawing order.
    pub fn draws(&self) -> &[FlatDraw] {
        &self.draws
    }

    /// Works the draws out again that hold records of `segments`, the ones an edit wrote. The
    /// records of all others are where they were.
    pub(super) fn redraw(&mut self, context: &FlatContext<'_>, segments: Range<usize>) -> Flat<()> {
        let drawn = |segment: &&Segment| segment.record_count != 0;
        let low = self.segments[..segments.start]
            .iter()
            .rfind(drawn)
            .map_or(0, Segment::record_end);
        let high = self.segments[segments.end..]
            .iter()
            .find(drawn)
            .map_or(u32::MAX, |segment| segment.record_start);
        // The draws that reach into what was written, and the parts of them that stand.
        let first = self.draws.partition_point(|draw| draw.record_end() < low);
        let last = self.draws.partition_point(|draw| draw.record_start <= high);
        let mut fresh = core::mem::take(&mut self.fresh_draws);
        fresh.clear();
        if let Some(before) = self.draws[first..last].first()
            && before.record_start < low
        {
            let record_count = low - before.record_start;
            let standing = FlatDraw {
                record_count,
                ..*before
            };
            push(&mut fresh, standing)?;
        }
        self.scan(context, segments, &mut fresh)?;
        if let Some(after) = self.draws[first..last].last()
            && after.record_end() > high
        {
            let next = FlatDraw {
                // The part before the edit has the id of a draw cut in two.
                id: if after.record_start < low {
                    0
                } else {
                    after.id
                },
                record_start: high,
                record_count: after.record_end() - high,
                ..*after
            };
            push(&mut fresh, next)?;
        }
        self.name_draws(context, first..last, &mut fresh)?;
        grow(&mut self.draws, fresh.len())?;
        self.draws.splice(first..last, fresh.iter().copied());
        self.fresh_draws = fresh;
        Ok(())
    }

    /// Gives each of `fresh` that has no id the one of a draw like it that it replaces, or a new one.
    fn name_draws(
        &self,
        context: &FlatContext<'_>,
        replaced: Range<usize>,
        fresh: &mut [FlatDraw],
    ) -> Flat<()> {
        for at in 0..fresh.len() {
            if fresh[at].id != 0 {
                continue;
            }
            let known = self.draws[replaced.clone()].iter().find(|old| {
                old.draws_with(&fresh[at]) && fresh.iter().all(|draw| draw.id != old.id)
            });
            fresh[at].id = match known {
                Some(known) => known.id,
                None => names::mint(context.next_id, 1)?,
            };
        }
        Ok(())
    }

    /// Adds the draws of `segments`, without ids.
    fn scan(
        &self,
        context: &FlatContext<'_>,
        segments: Range<usize>,
        draws: &mut Vec<FlatDraw>,
    ) -> Flat<()> {
        let mut near = 0;
        let mut program: Option<(u16, Program<'_>)> = None;
        for segment in &self.segments[segments] {
            if segment.record_count == 0 {
                continue;
            }
            let program = match program {
                Some((font, known)) if font == segment.font => known,
                _ => {
                    let (binding, codec) = Encoder::program(context, self.fonts.get(segment.font))?;
                    let by_material = codec.draw_key_mask & BATCH_MATERIAL != 0;
                    let found = Program {
                        binding,
                        by_material,
                    };
                    program.insert((segment.font, found)).1
                }
            };
            let styled = program.by_material && !self.styles.is_uniform();
            let moved = if segment.is_island() && (styled || segment.resource == SEVERAL) {
                self.islands
                    .text_moved(segment.first_glyph(), &self.bounds, &mut near)
            } else {
                0
            };
            match self.only_style(segment, styled, moved) {
                Some(style) if segment.resource != SEVERAL => {
                    let records = segment.record_start..segment.record_end();
                    push(draws, program.draw(segment.resource, style, records)?)?;
                }
                _ => self.scan_glyphs(context, segment, moved, program, draws)?,
            }
        }
        Ok(())
    }

    fn shape_of(&self, segment: &Segment) -> &ShapeArena {
        if segment.is_island() {
            &self.islands.shape
        } else {
            &self.shape
        }
    }

    /// The style that decides the material of the whole segment, if one does.
    fn only_style(&self, segment: &Segment, styled: bool, moved: u32) -> Option<&ResolvedStyle> {
        if !styled {
            return Some(self.styles.first());
        }
        let clusters = &self.shape_of(segment).clusters;
        let glyphs = segment.glyphs();
        // The clusters of a segment go one way, so its ends hold all of its text.
        let first = clusters[glyphs.start].wrapping_add(moved);
        let last = clusters[glyphs.end - 1].wrapping_add(moved);
        (self.styles.index(first) == self.styles.index(last)).then(|| &self.styles.at(first).style)
    }

    /// The draws of a segment whose glyphs differ in resource or material.
    fn scan_glyphs(
        &self,
        context: &FlatContext<'_>,
        segment: &Segment,
        moved: u32,
        program: Program<'_>,
        draws: &mut Vec<FlatDraw>,
    ) -> Flat<()> {
        let shape = self.shape_of(segment);
        let font = self.fonts.get(segment.font);
        let mut record = segment.record_start;
        let mut styles = None;
        for glyph in segment.drawn() {
            let style = self.styles.at(shape.clusters[glyph].wrapping_add(moved));
            let ink = match &styles {
                Some((start, ink)) if *start == style.text_start => ink,
                _ => {
                    let ink = Drawable::new(&style.style, context, font)?;
                    &styles.insert((style.text_start, ink)).1
                }
            };
            if let Some(resource) = ink.resource(shape.glyph_ids[glyph]) {
                push(
                    draws,
                    program.draw(resource, &style.style, record..record + 1)?,
                )?;
                record += 1;
            }
        }
        Ok(())
    }
}
