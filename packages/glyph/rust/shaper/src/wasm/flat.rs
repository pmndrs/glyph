//! The roots that the flat engine answers for.

use super::*;
use crate::engine::{
    flat::{FlatRoot, Refusal},
    frame::RootRevision,
    render_plan_wire::publication_layout,
};

#[derive(Default)]
pub(super) struct FlatHost {
    /// Whether new roots are the flat engine's.
    pub(super) is_on: bool,
    pub(super) roots: crate::engine::id_map::IdMap<FlatRoot>,
    /// Publications sent for updates.
    sent: u32,
}

/// Writes what a root's update made where its host reads it, or why there is nothing.
pub(super) fn send(
    state: &mut WasmState,
    root_id: u32,
    revision: RootRevision,
    made: Result<(), Refusal>,
    most_bytes: u32,
    grow_output: bool,
) -> u32 {
    let host = &mut state.flat;
    let (Some(root), Some(transport)) =
        (host.roots.get_mut(&root_id), state.frames.get_mut(&root_id))
    else {
        return 0;
    };
    let mut bytes = 0;
    let staged = match made {
        Err(refusal) => Err((engine_status(refusal.error), refusal.fault)),
        Ok(()) => (|| {
            let plan = root.plan();
            let layout = publication_layout(plan, &[])?;
            bytes = layout.byte_length;
            if bytes > most_bytes {
                return Err(STATUS_RESULT_TOO_LARGE);
            }
            if grow_output {
                transport.reserve_publish_capacity(bytes)?;
            } else {
                transport.ensure_publish_capacity(bytes)?;
            }
            transport.stage_publication(plan, &[], layout)
        })()
        .map_err(|status| (status, root.too_large().fault)),
    };
    match staged {
        Ok(staged) => {
            host.sent += 1;
            let pointer = transport.publish_success(root.commit(root_id), staged);
            u32::try_from(pointer).unwrap_or(0)
        }
        Err((status, fault)) => {
            publish_attributed_failure(state, root_id, revision, status, fault, 0, bytes, 0)
        }
    }
}

/// Answers a preparation, which publishes nothing, with the sizes that were asked for.
pub(super) fn answer(
    state: &mut WasmState,
    root_id: u32,
    revision: RootRevision,
    made: Result<(), Refusal>,
    most_bytes: u32,
    grow_output: bool,
) -> u32 {
    let (Some(root), Some(transport)) = (
        state.flat.roots.get_mut(&root_id),
        state.frames.get_mut(&root_id),
    ) else {
        return 0;
    };
    let (status, fault, bytes, flags) = match made {
        Ok(()) => {
            let views = &root.measured;
            match stage_views(transport, root_id, revision, views, most_bytes, grow_output) {
                Ok(pointer) => return u32::try_from(pointer).unwrap_or(0),
                Err((status, bytes)) => {
                    // What it says was taken in, which its host does not learn.
                    root.lose();
                    (status, FrameFault::default(), bytes, 0)
                }
            }
        }
        Err(refusal) => {
            let flags = if refusal.is_confined {
                crate::engine::frame::RESULT_FLAG_PARAGRAPH_REFUSED
            } else {
                0
            };
            (engine_status(refusal.error), refusal.fault, 0, flags)
        }
    };
    publish_attributed_failure(state, root_id, revision, status, fault, 0, bytes, flags)
}

/// Turns on or off that the flat engine answers for the roots created from now on.
#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_glyph_flat_stand_in(on: u32) {
    with_state(|state| state.flat.is_on = on != 0);
}

/// How many publications the flat engine made for updates.
#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_glyph_flat_stand_in_count() -> u32 {
    with_state(|state| state.flat.sent)
}
