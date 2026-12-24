//! What a renderer is told of a flat paragraph: the same plan the retained engine publishes.
//!
//! The paragraph's lanes are the only copy of its records. A publication names the rows written
//! since the last one and carries their bytes. Nothing of the last publication is kept but what
//! decides whether the renderer's bindings still hold.

use super::*;
use crate::engine::{
    codec::{BATCH_TRANSFORM, BUFFER_USAGE_COPY_DST, BUFFER_USAGE_STORAGE, ScalarType},
    codec_gather::{PAINT_LAYER_GLYPH, PAINT_LAYER_OVER_DECORATION, PAINT_LAYER_UNDER_DECORATION},
    plan_packing::record_alignment_for_stride,
    render_plan::{
        BUFFER_ORDERED_DIRECT, BUFFER_SESSION_SHARED, BufferRecord, CODEC_BUFFER_PLACEMENT,
        DrawRecord, PATCH_ALLOCATE_OR_RESIZE, PATCH_WRITE, PRIMITIVE_DECORATION, PRIMITIVE_GLYPH,
        PatchRecord, PrimitiveRecord, RESOURCE_ACTION_CREATE, RESOURCE_ACTION_RETAIN,
        RETIRE_BUFFER, RETIRE_RESOURCE, RenderPlanView, ResourceRecord, RetirementRecord,
        SESSION_PLACEMENT_BUFFER_ID,
    },
};

/// The most rows of one draw. Its length is 16 bits on the wire.
const DRAW_ROWS: u32 = 1 << 15;

/// A buffer the renderer holds.
#[derive(Clone, Copy, Default)]
struct Held {
    id: u32,
    generation: u32,
    rows: u32,
}

impl Held {
    /// Makes this the next generation, with room for `rows`, and retires the one before.
    fn replace(
        &mut self,
        rows: u32,
        stride: u32,
        retirements: &mut Vec<RetirementRecord>,
    ) -> Flat<()> {
        if self.generation != 0 {
            retire(retirements, *self, stride)?;
        }
        self.generation += 1;
        self.rows = rows;
        Ok(())
    }
}

/// The patches of a publication and the bytes they carry.
#[derive(Default)]
struct Writes {
    patches: Vec<PatchRecord>,
    payload: Vec<u8>,
}

/// Publishes one paragraph to one renderer.
#[derive(Default)]
pub struct FlatPublisher {
    /// One per buffer of each of the paragraph's tables, in their order.
    held: Vec<Held>,
    /// One per buffer of its decoration table.
    held_decorations: Vec<Held>,
    placements: Held,
    next_buffer: u32,
    codec: Option<(u64, u32)>,
    /// Ids of draws too long for one record: the draw's, the part's place, and the part's.
    parts: Vec<(u32, u32, u32)>,
    /// The bindings the renderer has.
    live: Bindings,
    /// Whether what was prepared last never reached the renderer, which then needs everything.
    unsent: bool,
    checkpoint: bool,

    next: Bindings,
    replaced: bool,
    same_draws: bool,
    writes: Writes,
    session: Writes,
    session_buffers: Vec<BufferRecord>,
    retirements: Vec<RetirementRecord>,
    session_retirements: Vec<RetirementRecord>,
}

#[derive(Default)]
struct Bindings {
    resources: Vec<ResourceRecord>,
    buffers: Vec<BufferRecord>,
    primitives: Vec<PrimitiveRecord>,
    draws: Vec<DrawRecord>,
}

impl Bindings {
    fn clear(&mut self) {
        self.resources.clear();
        self.buffers.clear();
        self.primitives.clear();
        self.draws.clear();
    }

    /// Whether the draw objects made for `live` draw `self` too: only ids and bounds may differ.
    fn draws_like(&self, live: &Self) -> bool {
        self.draws.len() == live.draws.len()
            && self.draws.iter().zip(&live.draws).all(|(next, live)| {
                *next
                    == DrawRecord {
                        id: next.id,
                        ..*live
                    }
            })
            && self
                .primitives
                .iter()
                .zip(&live.primitives)
                .all(|(next, live)| {
                    *next
                        == PrimitiveRecord {
                            id: next.id,
                            inline_start: next.inline_start,
                            block_start: next.block_start,
                            inline_extent: next.inline_extent,
                            block_extent: next.block_extent,
                            ..*live
                        }
                })
    }
}

fn too_large<T>(_: T) -> FlatError {
    EngineError::ResultTooLarge.into()
}

fn bytes_of(rows: u32, stride: u32) -> Flat<u32> {
    rows.checked_mul(stride)
        .ok_or(EngineError::ResultTooLarge.into())
}

impl Writes {
    fn clear(&mut self) {
        self.patches.clear();
        self.payload.clear();
    }

    fn allocate(&mut self, buffer: Held, stride: u32) -> Flat<()> {
        grow(&mut self.patches, 1)?;
        self.patches.push(PatchRecord {
            opcode: PATCH_ALLOCATE_OR_RESIZE,
            buffer_id: buffer.id,
            buffer_generation: buffer.generation,
            byte_length: bytes_of(buffer.rows, stride)?,
            ..PatchRecord::default()
        });
        Ok(())
    }

    /// Writes each of `ranges`, whose bytes `fill` appends.
    fn write_all(
        &mut self,
        buffer: Held,
        stride: u32,
        ranges: &[Range<u32>],
        fill: impl Fn(&mut Vec<u8>, Range<usize>),
    ) -> Flat<()> {
        for rows in ranges.iter().filter(|rows| !rows.is_empty()) {
            self.write(buffer, stride, rows.clone(), &fill)?;
        }
        Ok(())
    }

    /// Writes `rows`, whose bytes `fill` appends.
    fn write(
        &mut self,
        buffer: Held,
        stride: u32,
        rows: Range<u32>,
        fill: impl FnOnce(&mut Vec<u8>, Range<usize>),
    ) -> Flat<()> {
        let byte_length = bytes_of(rows.end - rows.start, stride)?;
        let payload_start = u32::try_from(self.payload.len()).map_err(too_large)?;
        grow(&mut self.payload, byte_length as usize)?;
        fill(&mut self.payload, rows.start as usize..rows.end as usize);
        grow(&mut self.patches, 1)?;
        self.patches.push(PatchRecord {
            opcode: PATCH_WRITE,
            buffer_id: buffer.id,
            buffer_generation: buffer.generation,
            destination_offset: bytes_of(rows.start, stride)?,
            byte_length,
            payload_start,
            ..PatchRecord::default()
        });
        Ok(())
    }
}

/// How the renderer takes ranges of a buffer.
struct Ranges {
    alignment: u32,
    gap: u32,
    most: usize,
}

impl Ranges {
    fn new(context: &FlatContext<'_>, stride: u32) -> Flat<Self> {
        let capability = context
            .codec
            .capability_set(context.capability_set)
            .ok_or(EngineError::InvalidRequest)?;
        let gap = capability
            .coalesce_gap_bytes
            .max(capability.range_call_penalty_bytes);
        Ok(Self {
            alignment: record_alignment_for_stride(stride, capability.update_alignment.max(1)),
            gap: gap / stride,
            most: usize::from(capability.fragmentation_budget.max(1)),
        })
    }

    /// The first `rows` rows as one range.
    fn whole(rows: u32, out: &mut Vec<Range<u32>>) -> Flat<()> {
        out.clear();
        grow(out, 1)?;
        out.push(0..rows);
        Ok(())
    }

    /// The end of whole aligned stretches that hold `rows` rows.
    fn aligned(&self, rows: u32) -> u32 {
        rows.next_multiple_of(self.alignment)
    }

    /// Dirty rows as few enough ranges.
    fn of(&self, dirty: &Dirty, rows: u32, out: &mut Vec<Range<u32>>) -> Flat<()> {
        out.clear();
        for span in dirty.spans(rows) {
            let start = span.start / self.alignment * self.alignment;
            let end = self.aligned(span.end);
            match out.last_mut() {
                Some(last) if start <= last.end.saturating_add(self.gap) => last.end = end,
                _ => {
                    grow(out, 1)?;
                    out.push(start..end);
                }
            }
        }
        // Too many: the rows between them are sent along where those are fewest.
        let mut gap = self.gap;
        while out.len() > self.most {
            gap = gap.saturating_mul(2).saturating_add(1);
            out.dedup_by(|next, last| {
                let near = next.start <= last.end.saturating_add(gap);
                if near {
                    last.end = next.end;
                }
                near
            });
        }
        Ok(())
    }
}

impl FlatPublisher {
    /// Prepares what `paragraph` has to tell the renderer: everything for a `checkpoint`, which
    /// needs nothing of the renderer, and what changed since the last publication otherwise.
    /// `published` then says that the renderer was sent it. Without that, or after an error, the
    /// next publication is a checkpoint.
    pub fn publish(
        &mut self,
        context: &FlatContext<'_>,
        paragraph: &FlatParagraph,
        checkpoint: bool,
    ) -> Flat<()> {
        self.next.clear();
        self.writes.clear();
        self.session.clear();
        self.session_buffers.clear();
        self.retirements.clear();
        self.session_retirements.clear();
        if !paragraph.valid {
            return Err(EngineError::InvalidRequest.into());
        }
        let checkpoint = checkpoint || core::mem::replace(&mut self.unsent, true);
        self.checkpoint = checkpoint;
        let codec = (context.codec.fingerprint(), context.capability_set.0);
        // The records are what another codec wrote.
        if self.codec.is_some_and(|before| before != codec) {
            return Err(EngineError::InvalidRequest.into());
        }
        self.codec = Some(codec);
        self.replaced = checkpoint;
        let mut ranges = Vec::new();
        self.write_tables(context, paragraph, checkpoint, &mut ranges)?;
        self.write_placements(context, paragraph, checkpoint, &mut ranges)?;
        self.bind(context, paragraph, checkpoint)?;
        self.same_draws = !self.replaced && self.next.draws_like(&self.live);
        Ok(())
    }

    fn write_tables(
        &mut self,
        context: &FlatContext<'_>,
        paragraph: &FlatParagraph,
        checkpoint: bool,
        ranges: &mut Vec<Range<u32>>,
    ) -> Flat<()> {
        let mut held = core::mem::take(&mut self.held);
        let end = paragraph.record_end;
        let records = (&paragraph.dirty.records, end, end);
        let written = paragraph.tables.iter().try_fold(0, |at, table| {
            self.write_table(context, table, (&mut held, at), records, checkpoint, ranges)
        });
        self.held = held;
        written?;
        let Some(table) = paragraph.decoration_table() else {
            return Ok(());
        };
        let live = u32::try_from(paragraph.decoration_rows().len()).map_err(too_large)?;
        // The rows past the live ones hold what was there before.
        let used = u32::try_from(table.rows()).map_err(too_large)?;
        let rows = (&paragraph.dirty.decorations, live, used);
        let mut held = core::mem::take(&mut self.held_decorations);
        let written = self.write_table(context, table, (&mut held, 0), rows, checkpoint, ranges);
        self.held_decorations = held;
        written.map(|_| ())
    }

    /// Writes a table whose first buffer is `held` as number `at`, whose first `live` rows can be
    /// drawn, and which is zeros past the first `used`. Returns the number after its last buffer.
    fn write_table(
        &mut self,
        context: &FlatContext<'_>,
        table: &FlatTable,
        (held, mut at): (&mut Vec<Held>, usize),
        (dirty, live, used): (&Dirty, u32, u32),
        checkpoint: bool,
        ranges: &mut Vec<Range<u32>>,
    ) -> Flat<usize> {
        let rows = u32::try_from(table.rows()).map_err(too_large)?;
        let program = table.program(context)?;
        for (schema, bytes) in program.buffers.iter().zip(&table.buffers) {
            let stride = u32::from(schema.stride);
            if at == held.len() {
                grow(held, 1)?;
                held.push(Held::default());
            }
            let held = &mut held[at];
            at += 1;
            let grown = held.rows < rows;
            if grown {
                if held.id == 0 {
                    self.next_buffer += 1;
                    held.id = self.next_buffer;
                }
                held.replace(rows, stride, &mut self.retirements)?;
                self.replaced = true;
            }
            if grown || checkpoint {
                self.writes.allocate(*held, stride)?;
            }
            let sent = Ranges::new(context, stride)?;
            if checkpoint {
                Ranges::whole(rows, ranges)?;
            } else if grown {
                // A new buffer is zeros.
                Ranges::whole(sent.aligned(used).min(rows), ranges)?;
            } else {
                sent.of(dirty, rows, ranges)?;
            }
            self.writes
                .write_all(*held, stride, ranges, |payload, rows| {
                    let stride = stride as usize;
                    payload.extend_from_slice(&bytes[rows.start * stride..rows.end * stride]);
                })?;
            grow(&mut self.next.buffers, 1)?;
            self.next.buffers.push(BufferRecord {
                id: held.id,
                generation: held.generation,
                program_id: program.id.0,
                codec_buffer_id: schema.id.0,
                scalar_type: schema.scalar as u8,
                vector_width: schema.vector_width,
                strategy: BUFFER_ORDERED_DIRECT,
                flags: schema.usage as u16,
                live_records: live,
                capacity_records: rows,
                byte_length: bytes_of(rows, stride)?,
            });
        }
        Ok(at)
    }

    /// A placement row is where a segment starts and, if a program publishes the glyph's index,
    /// how many glyphs come before it, in four floats then.
    fn write_placements(
        &mut self,
        context: &FlatContext<'_>,
        paragraph: &FlatParagraph,
        checkpoint: bool,
        ranges: &mut Vec<Range<u32>>,
    ) -> Flat<()> {
        let rows = u32::try_from(paragraph.placements.len()).map_err(too_large)?;
        let bases = context.codec.reads_layout_index();
        let width: u8 = if bases { 4 } else { 2 };
        let stride = u32::from(width) * 4;
        let held = &mut self.placements;
        let grown = held.rows < rows;
        if grown {
            held.id = SESSION_PLACEMENT_BUFFER_ID;
            let rows = rows.next_power_of_two().max(least_rows(context)?);
            held.replace(rows, stride, &mut self.session_retirements)?;
        }
        let sent = Ranges::new(context, stride)?;
        if grown || checkpoint && held.rows != 0 {
            self.replaced = true;
            self.session.allocate(*held, stride)?;
            self.session_buffers.push(BufferRecord {
                id: held.id,
                generation: held.generation,
                program_id: 0,
                codec_buffer_id: CODEC_BUFFER_PLACEMENT,
                scalar_type: ScalarType::F32 as u8,
                vector_width: width,
                strategy: BUFFER_SESSION_SHARED,
                flags: (BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST) as u16,
                live_records: rows,
                capacity_records: held.rows,
                byte_length: bytes_of(held.rows, stride)?,
            });
            Ranges::whole(rows, ranges)?;
        } else {
            sent.of(&paragraph.dirty.placements, rows, ranges)?;
        }
        self.session
            .write_all(*held, stride, ranges, |payload, rows| {
                for row in rows {
                    // A slot without a segment is read by no record.
                    let [inline, block] = paragraph.placements[row];
                    payload.extend_from_slice(&inline.to_le_bytes());
                    payload.extend_from_slice(&block.to_le_bytes());
                    if bases {
                        let base = paragraph.glyph_bases[row] as f32;
                        payload.extend_from_slice(&base.to_le_bytes());
                        payload.extend_from_slice(&[0; 4]);
                    }
                }
            })?;
        Ok(())
    }

    /// The resources, primitives and draws of the paragraph's draw calls, in drawing order.
    fn bind(
        &mut self,
        context: &FlatContext<'_>,
        paragraph: &FlatParagraph,
        checkpoint: bool,
    ) -> Flat<()> {
        let [under, over] = paragraph.decoration_draws();
        let passes = [
            (PAINT_LAYER_UNDER_DECORATION, under),
            (PAINT_LAYER_GLYPH, &paragraph.draws),
            (PAINT_LAYER_OVER_DECORATION, over),
        ];
        self.parts.retain(|(draw, _, _)| {
            let mut draws = passes.iter().flat_map(|(_, draws)| *draws);
            draws.any(|other| other.id == *draw && other.record_count > DRAW_ROWS)
        });
        let mut segments = paragraph.segments.iter().peekable();
        for (layer, draws) in passes {
            for draw in draws {
                self.bind_draw(context, paragraph, (layer, draw), &mut segments, checkpoint)?;
            }
        }
        self.drop_resources()
    }

    fn bind_draw<'a>(
        &mut self,
        context: &FlatContext<'_>,
        paragraph: &FlatParagraph,
        (layer, draw): (u32, &FlatDraw),
        segments: &mut core::iter::Peekable<impl Iterator<Item = &'a Segment>>,
        checkpoint: bool,
    ) -> Flat<()> {
        let mut buffer_start = 0;
        let table = paragraph
            .tables
            .iter()
            .chain(paragraph.decoration_table())
            .find(|table| {
                let own = (table.technique, table.program_variant)
                    == (draw.technique, draw.program_variant);
                if !own {
                    buffer_start += table.buffers.len() as u32;
                }
                own
            })
            .ok_or(EngineError::InvalidRequest)?;
        let program = table.program(context)?;
        let glyphs = layer == PAINT_LAYER_GLYPH;
        let resource_start = if glyphs {
            self.resource(draw, checkpoint)?
        } else {
            0
        };
        let mut start = draw.record_start;
        let mut part = 0;
        while start < draw.record_end() {
            let count = (draw.record_end() - start).min(DRAW_ROWS);
            let id = self.part_id(context, draw.id, part)?;
            part += 1;
            let ink = if glyphs {
                part_ink(paragraph, segments, start + count)
            } else {
                rows_ink(paragraph, start..start + count)
            };
            let record_index = start;
            start += count;
            if ink == NO_INK {
                // Nothing but slack, where an edit removed much.
                continue;
            }
            let order = u32::try_from(self.next.draws.len()).map_err(too_large)?;
            grow(&mut self.next.primitives, 1)?;
            self.next.primitives.push(PrimitiveRecord {
                id,
                kind: if glyphs {
                    PRIMITIVE_GLYPH
                } else {
                    PRIMITIVE_DECORATION
                },
                technique_id: draw.technique,
                resource_id: draw.resource.id,
                resource_generation: draw.resource.generation,
                program_id: program.id.0,
                program_variant: draw.program_variant,
                record_count: count as u16,
                buffer_id: self
                    .next
                    .buffers
                    .get(buffer_start as usize)
                    .ok_or(EngineError::InvalidRequest)?
                    .id,
                record_index,
                logical_order: order,
                clip_id: paragraph.owner.clip_id,
                inline_start: ink[0],
                block_start: ink[1],
                inline_extent: ink[2] - ink[0],
                block_extent: ink[3] - ink[1],
                ..PrimitiveRecord::default()
            });
            grow(&mut self.next.draws, 1)?;
            self.next.draws.push(DrawRecord {
                id,
                program_id: program.id.0,
                program_variant: draw.program_variant,
                material_id: draw.material,
                clip_id: paragraph.owner.clip_id,
                depth_key: layer,
                transform_id: if program.draw_key_mask & BATCH_TRANSFORM != 0 {
                    paragraph.owner.paragraph_id
                } else {
                    0
                },
                primitive_start: order,
                primitive_count: 1,
                buffer_start,
                buffer_count: table.buffers.len() as u32,
                resource_start,
                resource_count: u32::from(glyphs),
                order_token: order,
                ..DrawRecord::default()
            });
        }
        Ok(())
    }

    /// Retires the resources that no draw uses any more.
    fn drop_resources(&mut self) -> Flat<()> {
        for resource in &self.live.resources {
            let of = |other: &&ResourceRecord| {
                (other.id, other.generation) == (resource.id, resource.generation)
            };
            if self.next.resources.iter().find(of).is_none() {
                grow(&mut self.retirements, 1)?;
                self.retirements.push(RetirementRecord {
                    kind: RETIRE_RESOURCE,
                    id: resource.id,
                    generation: resource.generation,
                    ..RetirementRecord::default()
                });
                self.replaced = true;
            }
        }
        Ok(())
    }

    /// Where the draw's resource is among the ones published.
    fn resource(&mut self, draw: &FlatDraw, checkpoint: bool) -> Flat<u32> {
        let resource = draw.resource;
        let own = |record: &ResourceRecord| {
            (record.id, record.generation) == (resource.id, resource.generation)
        };
        if let Some(at) = self.next.resources.iter().position(own) {
            return Ok(at as u32);
        }
        let held = !checkpoint && self.live.resources.iter().any(own);
        grow(&mut self.next.resources, 1)?;
        self.next.resources.push(ResourceRecord {
            id: resource.id,
            generation: resource.generation,
            technique_id: draw.technique,
            resource_kind: resource.kind,
            action: if held {
                RESOURCE_ACTION_RETAIN
            } else {
                RESOURCE_ACTION_CREATE
            },
            reference_id: resource.reference,
            ..ResourceRecord::default()
        });
        Ok(self.next.resources.len() as u32 - 1)
    }

    fn part_id(&mut self, context: &FlatContext<'_>, draw: u32, part: u32) -> Flat<u32> {
        if part == 0 {
            return Ok(draw);
        }
        let known = self
            .parts
            .iter()
            .find(|known| (known.0, known.1) == (draw, part));
        if let Some((_, _, id)) = known {
            return Ok(*id);
        }
        let id = names::mint(context.next_id, 1)?;
        grow(&mut self.parts, 1)?;
        self.parts.push((draw, part, id));
        Ok(id)
    }

    /// Whether the publication names its bindings, and the renderer's are not the ones to use.
    pub fn publishes_bindings(&self) -> bool {
        self.replaced
            || self.next.draws != self.live.draws
            || self.next.primitives != self.live.primitives
    }

    pub fn is_checkpoint(&self) -> bool {
        self.checkpoint
    }

    pub(crate) fn plan(&self, codec_handle: u32) -> RenderPlanView<'_> {
        let (codec_fingerprint, capability_set) = self.codec.unwrap_or_default();
        let plan = RenderPlanView {
            retained_host_topology: self.same_draws,
            codec_handle,
            capability_set,
            codec_fingerprint,
            patches: &self.writes.patches,
            payload: &self.writes.payload,
            retirements: &self.retirements,
            session_buffers: &self.session_buffers,
            session_patches: &self.session.patches,
            session_payload: &self.session.payload,
            session_retirements: &self.session_retirements,
            ..RenderPlanView::default()
        };
        if !self.publishes_bindings() {
            return plan;
        }
        RenderPlanView {
            resources: &self.next.resources,
            buffers: &self.next.buffers,
            primitives: &self.next.primitives,
            draws: &self.next.draws,
            ..plan
        }
    }

    /// Says that the renderer was sent what `publish` prepared. It has everything then, unless it
    /// asks for a checkpoint.
    pub fn published(&mut self, paragraph: &mut FlatParagraph) {
        core::mem::swap(&mut self.live, &mut self.next);
        self.unsent = false;
        paragraph.clear_dirty();
    }
}

/// What the decorations of `rows` cover.
fn rows_ink(paragraph: &FlatParagraph, rows: Range<u32>) -> [f32; 4] {
    let mut ink = NO_INK;
    for row in &paragraph.decoration_rows()[rows.start as usize..rows.end as usize] {
        let own = row.ink();
        for axis in 0..2 {
            ink[axis] = ink[axis].min(own[axis]);
            ink[axis + 2] = ink[axis + 2].max(own[axis + 2]);
        }
    }
    ink
}

/// The ink of the segments up to the record `end`, where a part of a draw ends. One that reaches
/// past it stays the next of `segments`, for the part that follows.
fn part_ink<'a>(
    paragraph: &FlatParagraph,
    segments: &mut core::iter::Peekable<impl Iterator<Item = &'a Segment>>,
    end: u32,
) -> [f32; 4] {
    let mut ink = NO_INK;
    while let Some(segment) = segments.peek() {
        if segment.record_count != 0 {
            if segment.record_start >= end {
                break;
            }
            let [inline, block] = paragraph.placements[segment.slot as usize];
            let own = paragraph.boxes[segment.slot as usize];
            ink[0] = ink[0].min(inline + own[0]);
            ink[1] = ink[1].min(block + own[1]);
            ink[2] = ink[2].max(inline + own[2]);
            ink[3] = ink[3].max(block + own[3]);
            if segment.record_end() > end {
                break;
            }
        }
        segments.next();
    }
    ink
}

fn retire(retirements: &mut Vec<RetirementRecord>, buffer: Held, stride: u32) -> Flat<()> {
    grow(retirements, 1)?;
    retirements.push(RetirementRecord {
        kind: RETIRE_BUFFER,
        id: buffer.id,
        generation: buffer.generation,
        byte_length: bytes_of(buffer.rows, stride)?,
        ..RetirementRecord::default()
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ranges(marked: &[Range<u32>], (alignment, gap, most): (u32, u32, usize)) -> Vec<Range<u32>> {
        let mut dirty = Dirty::default();
        for rows in marked {
            dirty.mark(rows.clone());
        }
        let mut out = Vec::new();
        let ranges = Ranges {
            alignment,
            gap,
            most,
        };
        ranges.of(&dirty, 1024, &mut out).unwrap();
        out
    }

    #[test]
    fn ranges_hold_all_dirty_rows_in_whole_aligned_stretches() {
        const PAGE: u32 = Dirty::PAGE;
        let far = [0..1, 6 * PAGE..6 * PAGE + 1];
        let apart = vec![0..PAGE, 6 * PAGE..7 * PAGE];
        assert_eq!(ranges(&far, (1, 0, 8)), apart);
        let ends = |joined: Vec<Range<u32>>| (joined.len(), joined[0].start, joined[0].end);
        // Rows 0 to 4 and 4 to 8, which touch.
        assert_eq!(ends(ranges(&far, (4 * PAGE, 0, 8))), (1, 0, 8 * PAGE));
        assert_eq!(ends(ranges(&far, (1, 5 * PAGE, 8))), (1, 0, 7 * PAGE));
        assert_eq!(ends(ranges(&far, (1, 0, 1))), (1, 0, 7 * PAGE));
    }

    #[test]
    fn too_many_ranges_join_where_little_lies_between() {
        const PAGE: u32 = Dirty::PAGE;
        let marked = [0, 2, 4, 40].map(|page| page * PAGE..page * PAGE + 1);
        let joined = vec![0..5 * PAGE, 40 * PAGE..41 * PAGE];
        assert_eq!(ranges(&marked, (1, 0, 3)), joined);
        assert_eq!(ranges(&marked, (1, 0, 2)), joined);
    }
}
