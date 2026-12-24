//! Raw exports that drive one flat paragraph, for timing it against the retained engine.

use super::*;
use crate::engine::{
    flat::{
        Dirty, FlatChange, FlatError, FlatParagraph, FlatPublisher, FlatSettings, FlatStyle,
        FlatText, StandIn,
    },
    frame::{CommittedUpdate, RootRevision},
    render_plan_wire::publication_layout,
    transport::StagedPlan,
};

const UNSUPPORTED: u32 = 0xffff;

/// One paragraph and the words `flat_report` returns.
#[derive(Default)]
pub(super) struct FlatHost {
    paragraph: Option<FlatParagraph>,
    pub(super) stand_in: StandIn,
    publisher: FlatPublisher,
    /// Publications sent.
    revision: u32,
    /// Why the last publication failed.
    status: u32,
    codec: u32,
    capability_set: u32,
    report: [u32; 12],
}

fn status(result: Result<(), FlatError>) -> u32 {
    match result {
        Ok(()) => STATUS_OK,
        Err(FlatError::Unsupported(_)) => UNSUPPORTED,
        Err(FlatError::Engine(error)) => engine_status(error),
    }
}

/// Runs `operation` on the paragraph with the two lanes of an owned allocation read as UTF-16.
fn update(
    (pointer, units): (u32, u32),
    operation: impl FnOnce(
        &mut FlatParagraph,
        &mut crate::engine::flat::FlatContext<'_>,
        &[u16],
    ) -> Result<(), FlatError>,
) -> u32 {
    with_state(|state| {
        let Some(bytes) = state
            .allocations
            .iter()
            .find(|entry| entry.pointer == pointer && entry.requested_length >= units * 2)
            .map(|entry| &entry.bytes[..units as usize * 2])
            .or((units == 0).then_some(&[]))
        else {
            return STATUS_INVALID_REQUEST;
        };
        let mut text: Vec<u16> = Vec::with_capacity(units as usize);
        text.extend(
            bytes
                .chunks_exact(2)
                .map(|unit| u16::from_le_bytes([unit[0], unit[1]])),
        );
        let host = &mut state.flat;
        let (Some(paragraph), Some(mut context)) = (
            host.paragraph.as_mut(),
            state
                .engine
                .flat_context(&mut state.registry, host.codec, host.capability_set),
        ) else {
            return STATUS_INVALID_HANDLE;
        };
        status(operation(paragraph, &mut context, &text))
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_glyph_flat_create(
    font_stack: u32,
    codec: u32,
    capability_set: u32,
    font_size: f32,
    line_height: f32,
    width: f32,
    wrap: u32,
) -> u32 {
    with_state(|state| {
        let Some(mut context) =
            state
                .engine
                .flat_context(&mut state.registry, codec, capability_set)
        else {
            return STATUS_INVALID_HANDLE;
        };
        let style = FlatStyle {
            font_stack,
            font_size,
            line_height,
            letter_spacing: 0.0,
            word_spacing: 0.0,
            raster_pixel_ratio: 1.0,
            foreground_rgba: 0xffff_ffff,
            direction: crate::bidi::DIRECTION_AUTO,
        };
        let change = FlatChange {
            text: None,
            styles: Some(style.over(0)),
            settings: Some(FlatSettings {
                width,
                wrap: wrap as u8,
            }),
        };
        let mut paragraph = FlatParagraph::default();
        match paragraph.apply(&mut context, change) {
            Ok(()) => {
                state.flat = FlatHost {
                    paragraph: Some(paragraph),
                    codec,
                    capability_set,
                    ..FlatHost::default()
                };
                STATUS_OK
            }
            Err(error) => status(Err(error)),
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_glyph_flat_set_text(pointer: u32, units: u32) -> u32 {
    update((pointer, units), |paragraph, context, inserted| {
        let text = FlatText {
            start: 0,
            removed: paragraph.text().len(),
            inserted,
        };
        let change = FlatChange {
            text: Some(text),
            ..FlatChange::default()
        };
        paragraph.apply(context, change)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_glyph_flat_replace(
    start: u32,
    removed: u32,
    pointer: u32,
    units: u32,
) -> u32 {
    update((pointer, units), |paragraph, context, inserted| {
        let text = FlatText {
            start: start as usize,
            removed: removed as usize,
            inserted,
        };
        let change = FlatChange {
            text: Some(text),
            ..FlatChange::default()
        };
        paragraph.apply(context, change)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_glyph_flat_resize(width: f32) -> u32 {
    update((0, 0), |paragraph, context, _| {
        let settings = FlatSettings {
            width,
            ..paragraph.settings()
        };
        let change = FlatChange {
            settings: Some(settings),
            ..FlatChange::default()
        };
        paragraph.apply(context, change)
    })
}

/// Publishes the paragraph through the frame of `root_id`: everything if `checkpoint` is not 0, and
/// what changed since the last publication otherwise. Returns the result's address, or 0 if it
/// failed; `flat_publish_status` says why, and the next one is a checkpoint.
#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_glyph_flat_publish(root_id: u32, checkpoint: u32) -> u32 {
    with_state(|state| match publish(state, root_id, checkpoint != 0) {
        Ok(pointer) => {
            state.flat.status = STATUS_OK;
            pointer
        }
        Err(status) => {
            state.flat.status = status;
            0
        }
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_glyph_flat_publish_status() -> u32 {
    with_state(|state| state.flat.status)
}

/// Turns on or off that updates answer with the flat engine's publication. A renderer that was
/// sent the other engine's has to be a new one.
#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_glyph_flat_stand_in(on: u32) {
    with_state(|state| state.flat.stand_in.is_on = on != 0);
}

/// How many publications the flat engine made in place of the retained one's.
#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_glyph_flat_stand_in_count() -> u32 {
    with_state(|state| state.flat.stand_in.sent)
}

/// Stages the flat engine's plan over the retained engine's, whose update `commit` is.
pub(super) fn stand_in(
    state: &mut WasmState,
    commit: CommittedUpdate,
    staged: StagedPlan,
) -> Result<StagedPlan, u32> {
    let host = &mut state.flat;
    if !host.stand_in.is_on {
        return Ok(staged);
    }
    let made = host.stand_in.publish(
        &state.engine,
        &mut state.registry,
        commit.root_id,
        (staged.codec_handle, staged.capability_set),
        commit.checkpoint,
    );
    let publisher = match made {
        Ok(publisher) => publisher,
        Err(error) => {
            host.status = status(Err(error));
            return Err(host.status);
        }
    };
    if publisher.is_checkpoint() != commit.checkpoint {
        return Err(STATUS_REVISION_CONFLICT);
    }
    let plan = publisher.plan(staged.codec_handle);
    let layout = publication_layout(plan, &[])?;
    let transport = state
        .frames
        .get_mut(&commit.root_id)
        .ok_or(STATUS_ROOT_MISSING)?;
    transport.reserve_publish_capacity(layout.byte_length)?;
    let staged = transport.stage_publication(plan, &[], layout)?;
    host.stand_in.sent(commit.root_id);
    Ok(staged)
}

fn publish(state: &mut WasmState, root_id: u32, checkpoint: bool) -> Result<u32, u32> {
    let host = &mut state.flat;
    let paragraph = host.paragraph.as_mut().ok_or(STATUS_INVALID_HANDLE)?;
    let transport = state.frames.get_mut(&root_id).ok_or(STATUS_ROOT_MISSING)?;
    let context = state
        .engine
        .flat_context(&mut state.registry, host.codec, host.capability_set)
        .ok_or(STATUS_INVALID_HANDLE)?;
    let result = host.publisher.publish(&context, paragraph, checkpoint);
    match status(result) {
        STATUS_OK => {}
        failed => return Err(failed),
    }
    let plan = host.publisher.plan(host.codec);
    let layout = publication_layout(plan, &[])?;
    transport.reserve_publish_capacity(layout.byte_length)?;
    transport.next_publication_generation()?;
    let revision = host
        .revision
        .checked_add(1)
        .ok_or(STATUS_RESULT_TOO_LARGE)?;
    let staged = transport.stage_publication(plan, &[], layout)?;
    let checkpoint = host.publisher.is_checkpoint();
    let commit = CommittedUpdate {
        root_id,
        revision: RootRevision {
            engine: revision,
            root: revision,
        },
        required_base_revision: if checkpoint { 0 } else { host.revision },
        checkpoint,
    };
    let pointer = transport.publish_success(commit, staged);
    host.publisher.published(paragraph);
    host.revision = revision;
    u32::try_from(pointer).map_err(|_| STATUS_RESULT_TOO_LARGE)
}

/// Points at: dirty records and their spans, dirty placements and theirs, record and line counts,
/// the four work counters, then the first instance buffer and the bytes of one record.
#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_glyph_flat_report() -> u32 {
    with_state(|state| {
        let Some(paragraph) = &state.flat.paragraph else {
            return 0;
        };
        let (dirty, work) = (paragraph.dirty(), paragraph.work());
        let total = |dirty: &Dirty, rows: u32| {
            dirty.spans(rows).fold((0, 0), |(count, spans), span| {
                (count + span.end - span.start, spans + 1)
            })
        };
        let capacity = paragraph.record_capacity();
        let (records, record_spans) = total(&dirty.records, capacity);
        let (placements, placement_spans) =
            total(&dirty.placements, paragraph.placements().len() as u32);
        // The fixtures have one font, so one program.
        let buffers = paragraph
            .tables()
            .first()
            .map_or(&[][..], |table| &table.buffers);
        let bytes: usize = buffers.iter().map(Vec::len).sum();
        state.flat.report = [
            records,
            record_spans,
            placements,
            placement_spans,
            paragraph.record_count(),
            paragraph.lines().len() as u32,
            work.shaped_units,
            work.fitted_lines,
            work.placed_clusters,
            work.gathered_records,
            buffers
                .first()
                .map_or(0, |buffer| buffer.as_ptr() as usize as u32),
            (bytes / capacity.max(1) as usize) as u32,
        ];
        state.flat.report.as_ptr() as usize as u32
    })
}
