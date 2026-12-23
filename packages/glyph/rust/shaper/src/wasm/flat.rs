//! Raw exports that drive one flat paragraph, for timing it against the retained engine.

use super::*;
use crate::engine::flat::{Dirty, FlatConfig, FlatError, FlatParagraph};

const UNSUPPORTED: u32 = 0xffff;

/// One paragraph and the words `flat_report` returns.
#[derive(Default)]
pub(super) struct FlatHost {
    paragraph: Option<FlatParagraph>,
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
        let config = FlatConfig {
            font_stack,
            font_size,
            line_height,
            letter_spacing: 0.0,
            word_spacing: 0.0,
            raster_pixel_ratio: 1.0,
            foreground_rgba: 0xffff_ffff,
            width,
            wrap: wrap as u8,
            direction: crate::bidi::DIRECTION_AUTO,
        };
        match FlatParagraph::new(&mut context, config) {
            Ok(paragraph) => {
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
    update((pointer, units), |paragraph, context, text| {
        paragraph.set_text(context, text)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_glyph_flat_replace(
    start: u32,
    removed: u32,
    pointer: u32,
    units: u32,
) -> u32 {
    update((pointer, units), |paragraph, context, text| {
        paragraph.replace(context, start as usize, removed as usize, text)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_glyph_flat_resize(width: f32) -> u32 {
    update((0, 0), |paragraph, context, _| {
        paragraph.resize(context, width)
    })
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
