//! What a renderer is told of the texts of a root: the same plan the retained engine publishes.
//!
//! The lanes of a text are the only copy of its records. All texts share the buffers, each with a
//! block of rows of its own, so that one draw runs over many of them. A publication names the rows
//! written since the last one and carries their bytes. Nothing of the last publication is kept but
//! what decides whether the renderer's bindings still hold.

use super::{
    blocks::{Block, Blocks, places},
    *,
};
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
    sort,
};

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

/// The buffers that a program draws a layer from, whichever texts it draws.
struct Shared {
    program: Program,
    /// One per buffer of the program.
    held: Vec<Held>,
    blocks: Blocks,
    /// The places of the texts in the order that they are drawn.
    order: Vec<u32>,
}

impl Shared {
    /// Orders the texts that begin with the same key one after another, by `order`, so that labels
    /// of a font are one draw whatever stands between them. The keys come in the order that they
    /// first do. Says whether that is another order than before.
    fn sort(&mut self, texts: &[(u32, &mut FlatParagraph)], order: &[u32]) -> Flat<bool> {
        let (mut keys, mut pairs) = (Vec::new(), Vec::new());
        grow(&mut keys, order.len())?;
        sort::prepare_pairs(&mut pairs, order.len())?;
        let mut key: Option<DrawKey> = None;
        for (place, at) in (0..).zip(order) {
            let text = &texts[*at as usize].1;
            key =
                (self.program.draws_of(text).next()).map_or(key, |(draw, _)| Some(draw.key(text)));
            let prefix = key.map_or(0, |(material, resource, _)| {
                sort::pack2(material, resource.id)
            });
            keys.push(key);
            pairs.push((prefix, place));
        }
        sort::sort_pairs_by(&mut pairs, &mut |one, other| {
            keys[one as usize].cmp(&keys[other as usize])
        });
        let (mut first, mut last) = (0, None);
        for pair in &mut pairs {
            let place = pair.1;
            let key = Some(keys[place as usize]);
            if core::mem::replace(&mut last, key) != key {
                first = place;
            }
            *pair = (sort::pack2(first, place), order[place as usize]);
        }
        sort::sort_pairs(&mut pairs);
        let sorted = pairs.iter().map(|(_, at)| *at);
        if self.order.iter().copied().eq(sorted.clone()) {
            return Ok(false);
        }
        self.order.clear();
        grow(&mut self.order, order.len())?;
        self.order.extend(sorted);
        Ok(true)
    }
}

/// How the draws of a text differ from the ones a publication was told of.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Differs {
    No,
    /// They hold others of its records.
    InRecords,
    /// They read something else too, so the text may belong between others.
    InKeys,
}

/// What two draws of a program have in common to be one: material, resource and clip.
type DrawKey = (u32, FontResource, u32);

impl FlatDraw {
    fn key(&self, text: &FlatParagraph) -> DrawKey {
        (self.material, self.resource, text.seen.clip_id)
    }
}

/// What names a program and the layer it draws: its technique and variant, and the layer.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Program(u32, u16, u32);

impl Program {
    fn draws(table: &FlatTable, layer: u32) -> Self {
        Self(table.technique, table.program_variant, layer)
    }

    fn find<'a>(self, context: &'a FlatContext<'_>) -> Flat<&'a ProgramDescriptor> {
        let technique = crate::engine::codec::TechniqueId(self.0);
        context
            .codec
            .program(context.capability_set, technique, self.1)
            .ok_or(EngineError::InvalidRequest)
    }

    /// The draws of `text` that it has, and their ink. Where an edit removed much is nothing but
    /// slack, which none draws.
    fn draws_of(self, text: &FlatParagraph) -> impl Iterator<Item = &(FlatDraw, [f32; 4])> {
        let own = move |(draw, ink): &&(FlatDraw, [f32; 4])| {
            *ink != NO_INK && self == Self(draw.technique, draw.program_variant, self.2)
        };
        text.seen.draws[self.2 as usize].iter().filter(own)
    }

    /// The table of `text` whose rows it draws, what is dirty of it, and how many rows are not zeros.
    fn table(self, text: &FlatParagraph) -> Option<(&FlatTable, &Dirty, u32)> {
        let own = |table: &&FlatTable| Self::draws(table, self.2) == self;
        if self.2 == PAINT_LAYER_GLYPH {
            let table = text.tables.iter().find(own)?;
            return Some((table, &text.dirty.records, text.record_end));
        }
        let layer = text.decoration_layer(self.2);
        let table = layer.table.as_ref().filter(own)?;
        Some((table, &layer.dirty, layer.rows.len() as u32))
    }
}

/// The texts of a root by their ids, sorted.
pub type FlatTexts<'a, 'b> = &'a mut [(u32, &'b mut FlatParagraph)];

/// Publishes the texts of a root to one renderer.
#[derive(Default)]
pub struct FlatPublisher {
    tables: Vec<Shared>,
    placements: Held,
    slots: Blocks,
    next_buffer: u32,
    /// The bindings the renderer has.
    live: Bindings,
    checkpoint: bool,

    next: Bindings,
    replaced: bool,
    same_draws: bool,
    /// Whether `next` was made. The renderer's bindings hold otherwise.
    is_bound: bool,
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

/// Where the first draw of its key begins, and where a draw does: the place of the text and the
/// first record there.
type Stand = [(u32, u32); 2];

/// Orders the draws layer by layer, and in a layer by where each key first draws. Where a text
/// outgrew its rows its key has several, which stay one after another.
fn order_draws(draws: &mut Vec<DrawRecord>, stands: &mut [Stand]) -> Flat<()> {
    let key = |draw: &DrawRecord| {
        [
            draw.depth_key,
            draw.program_id,
            draw.material_id,
            draw.resource_start,
            draw.clip_id,
            draw.transform_id,
        ]
    };
    let mut pairs = Vec::new();
    sort::prepare_pairs(&mut pairs, draws.len())?;
    let prefixes = draws.iter().map(|draw| u64::from(draw.material_id));
    pairs.extend(prefixes.zip(0..));
    sort::sort_pairs_by(&mut pairs, &mut |one, other| {
        let [one, other] = [one, other].map(|at| (key(&draws[at as usize]), stands[at as usize]));
        one.cmp(&other)
    });
    let mut first = None;
    for (prefix, at) in &mut pairs {
        let (key, own) = (key(&draws[*at as usize]), &mut stands[*at as usize]);
        let (_, stand) = first
            .filter(|(held, _)| *held == key)
            .unwrap_or((key, own[0]));
        first = Some((key, stand));
        own[0] = stand;
        *prefix = sort::pack2(key[0], stand.0);
    }
    sort::sort_pairs_by(&mut pairs, &mut |one, other| {
        stands[one as usize].cmp(&stands[other as usize])
    });
    sort::apply_pair_order(draws, &mut pairs);
    for (token, draw) in (0..).zip(draws) {
        draw.order_token = token;
    }
    Ok(())
}

fn too_large<T>(_: T) -> EngineError {
    EngineError::ResultTooLarge
}

fn bytes_of(rows: u32, stride: u32) -> Flat<u32> {
    rows.checked_mul(stride).ok_or(EngineError::ResultTooLarge)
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

    /// Makes the buffer if it is new, and finds the ranges of `changed` to send of it.
    fn send(
        &mut self,
        context: &FlatContext<'_>,
        (buffer, stride): (Held, u32),
        blocks: &Blocks,
        checkpoint: bool,
        (changed, ranges): (&[Range<u32>], &mut Vec<Range<u32>>),
    ) -> Flat<()> {
        if (blocks.is_anew() || checkpoint) && buffer.rows != 0 {
            self.allocate(buffer, stride)?;
        }
        Ranges::new(context, stride)?.of(changed, ranges)?;
        if checkpoint {
            // The renderer may hold the buffer, with anything in it.
            ranges.clear();
            grow(ranges, 1)?;
            ranges.push(0..buffer.rows);
        }
        Ok(())
    }

    /// Writes each of `ranges`, whose bytes `fill` appends.
    fn write_all(
        &mut self,
        buffer: Held,
        stride: u32,
        ranges: &[Range<u32>],
        fill: impl Fn(&mut Vec<u8>, Range<u32>),
    ) -> Flat<()> {
        for rows in ranges {
            let byte_length = bytes_of(rows.end - rows.start, stride)?;
            let payload_start = u32::try_from(self.payload.len()).map_err(too_large)?;
            grow(&mut self.payload, byte_length as usize)?;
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
            fill(&mut self.payload, rows.clone());
        }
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

    /// The changed rows, sorted, as few enough ranges of whole aligned stretches.
    fn of(&self, changed: &[Range<u32>], out: &mut Vec<Range<u32>>) -> Flat<()> {
        out.clear();
        for rows in changed.iter().filter(|rows| !rows.is_empty()) {
            let start = rows.start / self.alignment * self.alignment;
            let end = rows.end.next_multiple_of(self.alignment);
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
    /// Gives a new text the slots of a short one, and says where they start.
    pub(super) fn reserve(&mut self, context: &FlatContext<'_>, text: u32) -> Flat<u32> {
        self.slots.push(text, usize::MAX, least_rows(context)?)
    }

    /// Prepares what `texts` have to tell the renderer: everything for a `checkpoint`, which needs
    /// nothing of the renderer, and what changed since the last publication otherwise. With
    /// `bindings` it names the draws even if they are the same.
    /// `published` then says that the renderer was sent it. Without that, or after an error, only a
    /// new publisher and a checkpoint go on.
    /// `order` has the places in `texts` in the order that they paint: of two that begin with the same
    /// key, the later one covers the other. All texts of a key, like a font, paint with the first.
    /// `changed` are the places in `texts` of those that changed since the last publication, by
    /// ascending place. It is for the same texts in the same order as then; `None` is
    /// for others.
    pub fn publish(
        &mut self,
        context: &FlatContext<'_>,
        texts: FlatTexts<'_, '_>,
        order: &[u32],
        changed: Option<&[usize]>,
        checkpoint: bool,
        bindings: bool,
    ) -> Flat<()> {
        let changed = changed.filter(|_| !checkpoint);
        self.next.clear();
        self.writes.clear();
        self.session.clear();
        self.session_buffers.clear();
        self.retirements.clear();
        self.session_retirements.clear();
        self.checkpoint = checkpoint;
        self.replaced = checkpoint || bindings;
        let least = least_rows(context)?;
        self.place_slots(context, texts, changed, least)?;
        // Records name their slots, so a text whose slots moved wrote all of them again.
        let changed = changed.filter(|_| !self.slots.is_fitted());
        let mut is_same = !self.replaced && changed.is_some();
        let mut is_sorted = changed.is_some();
        for at in places(changed, texts.len()) {
            let differs = texts[at].1.see()?;
            is_same &= differs == Differs::No;
            is_sorted &= differs != Differs::InKeys;
            self.share_tables(&*texts[at].1)?;
        }
        let texts = &*texts;
        let (mut dirty, mut ranges) = (Vec::new(), Vec::new());
        let mut tables = core::mem::take(&mut self.tables);
        let written = tables.iter_mut().try_for_each(|table| {
            let is_sorted = is_sorted || !table.sort(texts, order)?;
            let changed = changed.filter(|_| is_sorted);
            let program = table.program;
            let rows = |at: usize| {
                let (id, text) = &texts[at];
                let own = program.table(text).map_or(0, |(own, ..)| own.rows());
                Ok((*id, u32::try_from(own).map_err(too_large)?))
            };
            let blocks = &mut table.blocks;
            blocks.place(changed, texts.len(), Some(&table.order), rows, least)?;
            is_same &= !table.blocks.is_fitted();
            self.write_table(context, texts, changed, table, (&mut dirty, &mut ranges))
        });
        self.tables = tables;
        written?;
        self.write_placements(context, texts, changed, (&mut dirty, &mut ranges))?;
        self.is_bound = !is_same;
        if self.is_bound {
            self.bind(context, texts, order)?;
        }
        self.same_draws = !self.replaced && (is_same || self.next.draws_like(&self.live));
        Ok(())
    }

    /// Settles where the slots of each text start, which its records name.
    fn place_slots(
        &mut self,
        context: &FlatContext<'_>,
        texts: FlatTexts<'_, '_>,
        changed: Option<&[usize]>,
        least: u32,
    ) -> Flat<()> {
        let rows = |at: usize| {
            let (id, text) = &texts[at];
            let slots = u32::try_from(text.placements.len()).map_err(too_large)?;
            Ok((*id, slots.next_power_of_two().max(least)))
        };
        self.slots.place(changed, texts.len(), None, rows, least)?;
        if !self.slots.is_fitted() {
            return Ok(());
        }
        for block in self.slots.iter().filter(|block| block.is_new) {
            let (_, text) = &mut texts[block.at];
            let owner = FlatOwner {
                slot_base: block.start,
                ..text.owner
            };
            if text.valid {
                text.set_owner(context, owner)?;
            } else {
                text.owner = owner;
            }
        }
        Ok(())
    }

    /// Makes shared buffers for each program that `text` draws with.
    fn share_tables(&mut self, text: &FlatParagraph) -> Flat<()> {
        let glyphs = text.tables.iter().map(|table| (PAINT_LAYER_GLYPH, table));
        let layers = [PAINT_LAYER_UNDER_DECORATION, PAINT_LAYER_OVER_DECORATION].into_iter();
        let layers =
            layers.filter_map(|layer| Some((layer, text.decoration_layer(layer).table.as_ref()?)));
        for (layer, table) in glyphs.chain(layers) {
            let program = Program::draws(table, layer);
            if self.tables.iter().all(|shared| shared.program != program) {
                grow(&mut self.tables, 1)?;
                self.tables.push(Shared {
                    program,
                    held: alloc::vec![Held::default(); table.buffers.len()],
                    blocks: Blocks::default(),
                    order: Vec::new(),
                });
            }
        }
        Ok(())
    }

    fn write_table(
        &mut self,
        context: &FlatContext<'_>,
        texts: &[(u32, &mut FlatParagraph)],
        changed: Option<&[usize]>,
        Shared {
            program,
            held,
            blocks,
            ..
        }: &mut Shared,
        (dirty, ranges): (&mut Vec<Range<u32>>, &mut Vec<Range<u32>>),
    ) -> Flat<()> {
        let own = |at: usize| program.table(&*texts[at].1);
        let blocks = &*blocks;
        let of = |at: usize| own(at).map(|(_, dirty, used)| (dirty, used));
        blocks.changed(changed, of, dirty)?;
        let capacity = blocks.capacity();
        let program = program.find(context)?;
        for (at, (schema, held)) in program.buffers.iter().zip(held).enumerate() {
            let stride = u32::from(schema.stride);
            if held.id == 0 {
                self.next_buffer += 1;
                held.id = self.next_buffer;
            }
            if blocks.is_anew() {
                held.replace(capacity, stride, &mut self.retirements)?;
                self.replaced = true;
            }
            self.writes.send(
                context,
                (*held, stride),
                blocks,
                self.checkpoint,
                (dirty, ranges),
            )?;
            self.writes
                .write_all(*held, stride, ranges, |payload, rows| {
                    let stride = stride as usize;
                    blocks.read(rows, stride, payload, |text, row, out| {
                        let bytes = own(text).map_or(&[][..], |(table, ..)| &table.buffers[at]);
                        let bytes = bytes.get(row * stride..).unwrap_or_default();
                        let length = bytes.len().min(out.len());
                        out[..length].copy_from_slice(&bytes[..length]);
                    });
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
                live_records: blocks.end(),
                capacity_records: capacity,
                byte_length: bytes_of(capacity, stride)?,
            });
        }
        Ok(())
    }

    /// A placement row is where a segment starts and, if a program publishes the glyph's index,
    /// how many glyphs come before it, in four floats then.
    fn write_placements(
        &mut self,
        context: &FlatContext<'_>,
        texts: &[(u32, &mut FlatParagraph)],
        changed: Option<&[usize]>,
        (dirty, ranges): (&mut Vec<Range<u32>>, &mut Vec<Range<u32>>),
    ) -> Flat<()> {
        let bases = context.codec.reads_layout_index();
        let width: u8 = if bases { 4 } else { 2 };
        let stride = u32::from(width) * 4;
        let (blocks, held) = (&self.slots, &mut self.placements);
        if blocks.is_anew() {
            held.id = SESSION_PLACEMENT_BUFFER_ID;
            held.replace(blocks.capacity(), stride, &mut self.session_retirements)?;
        }
        let of = |at: usize| {
            let text = &texts[at].1;
            Some((&text.dirty.placements, text.placements.len() as u32))
        };
        blocks.changed(changed, of, dirty)?;
        self.session.send(
            context,
            (*held, stride),
            blocks,
            self.checkpoint,
            (dirty, ranges),
        )?;
        if blocks.is_anew() || self.checkpoint && held.rows != 0 {
            self.replaced = true;
            self.session_buffers.push(BufferRecord {
                id: held.id,
                generation: held.generation,
                program_id: 0,
                codec_buffer_id: CODEC_BUFFER_PLACEMENT,
                scalar_type: ScalarType::F32 as u8,
                vector_width: width,
                strategy: BUFFER_SESSION_SHARED,
                flags: (BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST) as u16,
                live_records: blocks.end(),
                capacity_records: held.rows,
                byte_length: bytes_of(held.rows, stride)?,
            });
        }
        self.session
            .write_all(*held, stride, ranges, |payload, rows| {
                let stride = stride as usize;
                blocks.read(rows, stride, payload, |text, row, out| {
                    let text = &texts[text].1;
                    // A slot without a segment is read by no record.
                    let placements = text.placements.get(row..).unwrap_or_default();
                    for (at, (out, own)) in out.chunks_exact_mut(stride).zip(placements).enumerate()
                    {
                        out[..4].copy_from_slice(&own[0].to_le_bytes());
                        out[4..8].copy_from_slice(&own[1].to_le_bytes());
                        if bases {
                            let base = text.glyph_bases[row + at] as f32;
                            out[8..12].copy_from_slice(&base.to_le_bytes());
                        }
                    }
                });
            })
    }

    /// The resources, primitives and draws of all texts, in the order they paint. One draw goes on
    /// over the next text of its table if that one's rows follow, it can draw them, and no text of
    /// several draws from this table has its place between the two, whose own might have to paint
    /// there.
    fn bind(
        &mut self,
        context: &FlatContext<'_>,
        texts: &[(u32, &mut FlatParagraph)],
        order: &[u32],
    ) -> Flat<()> {
        let mut places = Vec::new();
        grow(&mut places, order.len())?;
        places.resize(order.len(), (0, 0, 0));
        let tables = core::mem::take(&mut self.tables);
        let (mut buffer_start, mut stands) = (0, Vec::new());
        let bound = tables.iter().try_for_each(|table| {
            let program = table.program.find(context)?;
            let mut mixed = 0;
            for (place, at) in (0..).zip(order) {
                let mut draws = table.program.draws_of(&texts[*at as usize].1);
                let before = mixed;
                mixed += u32::from(draws.nth(1).is_some());
                places[*at as usize] = (place, before, mixed);
            }
            let (mut last, mut next) = (None, (0, 0));
            for at in &table.order {
                let Some((index, block)) = table.blocks.of(*at) else {
                    continue;
                };
                let (place, before, mixed) = places[*at as usize];
                if core::mem::replace(&mut next, (index + 1, mixed)) != (index, before) {
                    last = None;
                }
                let text = (&*texts[*at as usize].1, place);
                let last = (&mut last, &mut stands);
                self.bind_text(table, text, block, (program, buffer_start), last)?;
            }
            buffer_start += table.held.len() as u32;
            Ok(())
        });
        self.tables = tables;
        bound?;
        order_draws(&mut self.next.draws, &mut stands)?;
        self.drop_resources()
    }

    /// Binds the draws that read `block` of `table`, and joins them to the last draw where
    /// that one, whose key and transform are `last`, can draw them too. The rest get a stand.
    fn bind_text(
        &mut self,
        table: &Shared,
        (text, place): (&FlatParagraph, u32),
        block: &Block,
        (program, buffer_start): (&ProgramDescriptor, u32),
        (last, stands): (&mut Option<(DrawKey, u32)>, &mut Vec<Stand>),
    ) -> Flat<()> {
        let layer = table.program.2;
        let glyphs = layer == PAINT_LAYER_GLYPH;
        for (draw, ink) in table.program.draws_of(text) {
            let record_index = block.start + draw.record_start;
            let transform_id = if program.draw_key_mask & BATCH_TRANSFORM != 0 {
                text.owner.paragraph_id
            } else {
                0
            };
            let clip_id = text.seen.clip_id;
            let next = (draw.key(text), transform_id);
            if let (Some(span), true) = (self.next.primitives.last_mut(), *last == Some(next)) {
                // The rows between them are zeros.
                span.record_count = record_index + draw.record_count - span.record_index;
                let inline_end = (span.inline_start + span.inline_extent).max(ink[2]);
                let block_end = (span.block_start + span.block_extent).max(ink[3]);
                span.inline_start = span.inline_start.min(ink[0]);
                span.block_start = span.block_start.min(ink[1]);
                span.inline_extent = inline_end - span.inline_start;
                span.block_extent = block_end - span.block_start;
                continue;
            }
            *last = Some(next);
            let resource_start = if glyphs { self.resource(draw)? } else { 0 };
            let order = u32::try_from(self.next.draws.len()).map_err(too_large)?;
            grow(&mut self.next.primitives, 1)?;
            self.next.primitives.push(PrimitiveRecord {
                id: draw.id,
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
                record_count: draw.record_count,
                buffer_id: table.held[0].id,
                record_index,
                logical_order: order,
                clip_id,
                inline_start: ink[0],
                block_start: ink[1],
                inline_extent: ink[2] - ink[0],
                block_extent: ink[3] - ink[1],
                ..PrimitiveRecord::default()
            });
            grow(stands, 1)?;
            stands.push([(place, draw.record_start); 2]);
            grow(&mut self.next.draws, 1)?;
            self.next.draws.push(DrawRecord {
                id: draw.id,
                program_id: program.id.0,
                program_variant: draw.program_variant,
                material_id: draw.material,
                clip_id,
                depth_key: layer,
                transform_id,
                primitive_start: order,
                primitive_count: 1,
                buffer_start,
                buffer_count: table.held.len() as u32,
                resource_start,
                resource_count: u32::from(glyphs),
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
    fn resource(&mut self, draw: &FlatDraw) -> Flat<u32> {
        let resource = draw.resource;
        let own = |record: &ResourceRecord| {
            (record.id, record.generation) == (resource.id, resource.generation)
        };
        if let Some(at) = self.next.resources.iter().position(own) {
            return Ok(at as u32);
        }
        let held = !self.checkpoint && self.live.resources.iter().any(own);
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

    /// Whether the publication names its bindings, and the renderer's are not the ones to use.
    pub fn publishes_bindings(&self) -> bool {
        self.is_bound
            && (self.replaced
                || self.next.draws != self.live.draws
                || self.next.primitives != self.live.primitives)
    }

    pub fn is_checkpoint(&self) -> bool {
        self.checkpoint
    }

    /// What was prepared, without the codec that its host knows.
    pub(crate) fn plan(&self) -> RenderPlanView<'_> {
        let plan = RenderPlanView {
            retained_host_topology: self.same_draws,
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
    /// asks for a checkpoint. Then nothing of the texts is dirty any more.
    pub fn published(&mut self) {
        if self.is_bound {
            core::mem::swap(&mut self.live, &mut self.next);
        }
        self.slots.sent();
        for table in &mut self.tables {
            table.blocks.sent();
        }
    }
}

/// What a publication was told of the draws of a text and their ink, by layer.
#[derive(Clone, Debug, Default)]
pub(super) struct Seen {
    clip_id: u32,
    draws: [Vec<(FlatDraw, [f32; 4])>; 3],
}

impl FlatParagraph {
    /// Looks at the draws again and says how they differ.
    fn see(&mut self) -> Flat<Differs> {
        let mut seen = core::mem::take(&mut self.seen);
        let clip_id = core::mem::replace(&mut seen.clip_id, self.owner.clip_id);
        let mut differs = if clip_id == self.owner.clip_id {
            Differs::No
        } else {
            Differs::InKeys
        };
        let [under, over] = self.decoration_layers();
        let mut segments = self.segments.iter().peekable();
        let layers = [&under.draws, &self.draws, &over.draws];
        for (layer, (draws, seen)) in (0..).zip(layers.into_iter().zip(&mut seen.draws)) {
            if draws.len() != seen.len() {
                differs = Differs::InKeys;
            }
            seen.truncate(draws.len());
            grow(seen, draws.len() - seen.len())?;
            for (at, draw) in draws.iter().enumerate() {
                let ink = if layer == PAINT_LAYER_GLYPH {
                    segments_ink(self, &mut segments, draw.record_end())
                } else {
                    rows_ink(
                        self.decoration_layer(layer),
                        draw.record_start..draw.record_end(),
                    )
                };
                let next = (*draw, ink);
                match seen.get_mut(at) {
                    Some(seen) => {
                        let old = core::mem::replace(seen, next);
                        if !old.0.draws_with(draw) || (old.1 == NO_INK) != (ink == NO_INK) {
                            differs = Differs::InKeys;
                        } else if old != next {
                            differs = differs.max(Differs::InRecords);
                        }
                    }
                    None => seen.push(next),
                }
            }
        }
        self.seen = seen;
        Ok(differs)
    }
}

/// What the decorations of `rows` cover.
fn rows_ink(layer: &DecorationLayer, rows: Range<u32>) -> [f32; 4] {
    let mut ink = NO_INK;
    for row in &layer.rows[rows.start as usize..rows.end as usize] {
        let own = row.ink();
        for axis in 0..2 {
            ink[axis] = ink[axis].min(own[axis]);
            ink[axis + 2] = ink[axis + 2].max(own[axis + 2]);
        }
    }
    ink
}

/// The ink of the segments up to the record `end`. One that reaches past it stays the next of
/// `segments`, for the draw that follows.
fn segments_ink<'a>(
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
        let mut out = Vec::new();
        let ranges = Ranges {
            alignment,
            gap,
            most,
        };
        ranges.of(marked, &mut out).unwrap();
        out
    }

    #[test]
    fn ranges_hold_all_dirty_rows_in_whole_aligned_stretches() {
        const PAGE: u32 = Dirty::PAGE;
        let far = [0..PAGE, 6 * PAGE..7 * PAGE];
        assert_eq!(ranges(&far, (1, 0, 8)), far);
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
