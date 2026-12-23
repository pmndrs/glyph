//! Legacy `kern` kerning over compiled subtables.

use super::buffer::*;
use super::ot_layout::TableIndex;
use super::ot_layout_common::lookup_flags;
use super::ot_layout_gpos_table::attach_type;
use super::ot_layout_gsubgpos::{skipping_iterator_t, OT::hb_ot_apply_context_t};
use super::ot_shape_plan::hb_ot_shape_plan_t;
use super::{hb_font_t, hb_mask_t};
use crate::format::*;

pub fn hb_ot_layout_kern(plan: &hb_ot_shape_plan_t, face: &hb_font_t, buffer: &mut hb_buffer_t) {
    buffer.scratch_flags |= HB_BUFFER_SCRATCH_FLAG_KERN_TABLE;
    let table = face.kern;
    let mut reversed = false;
    let mut seen_cross_stream = false;
    for i in 0..face.w(table) as usize {
        let at = face.d(table + 1 + i * 2);
        let flags = face.w(at);
        if buffer.direction.is_horizontal() != (flags & KERN_HORIZONTAL != 0) {
            continue;
        }
        let first = face.d(at + 2);
        if !buffer
            .info
            .iter()
            .any(|info| face.map(first, info.glyph_id) != MISS)
        {
            continue;
        }
        let cross_stream = flags & KERN_CROSS_STREAM != 0;
        if !seen_cross_stream && cross_stream {
            seen_cross_stream = true;
            buffer.unsafe_beyond_pairs(None, None);
            // Attach all glyphs into a chain.
            let chain = if buffer.direction.is_forward() { -1 } else { 1 };
            for pos in &mut buffer.pos {
                pos.set_attach_type(attach_type::CURSIVE);
                pos.set_attach_chain(chain);
                // We intentionally don't set BufferScratchFlags::HAS_GPOS_ATTACHMENT,
                // since there needs to be a non-zero attachment for post-positioning to
                // be needed.
            }
        }
        if buffer.direction.is_backward() != reversed {
            buffer.reverse();
            reversed = !reversed;
        }
        match face.w(at + 1) {
            KERN_MACHINE => state_machine(plan, face, buffer, at, cross_stream),
            kind if plan.requested_kerning => {
                pairs(face, buffer, plan.kern_mask, cross_stream, at, kind);
            }
            _ => {}
        }
    }
    if reversed {
        buffer.reverse();
    }
}

/// Pair value: `flags kind, first map d, second map d, …` then for `KERN_PAIRS` set offsets d…
/// with sets of `n seconds[n] values[n]`, for `KERN_MATRIX` `columns values…`.
fn pair_value(face: &hb_font_t, at: usize, kind: u16, left: u32, right: u32) -> i32 {
    let first = face.map(face.d(at + 2), left);
    if first == MISS {
        return 0;
    }
    let value = if kind == KERN_PAIRS {
        let set = face.d(at + 6 + first as usize * 2);
        let count = face.w(set) as usize;
        let seconds = face.words(set + 1, count);
        match seconds.binary_search_by(|g| (*g as u32).cmp(&right)) {
            Ok(i) => face.w(set + 1 + count + i),
            Err(_) => 0,
        }
    } else {
        let second = face.map(face.d(at + 4), right);
        if second == MISS {
            return 0;
        }
        face.w(at + 7 + first as usize * face.w(at + 6) as usize + second as usize)
    };
    value as i16 as i32
}

fn pairs(
    face: &hb_font_t,
    buffer: &mut hb_buffer_t,
    kern_mask: hb_mask_t,
    cross_stream: bool,
    at: usize,
    kind: u16,
) {
    buffer.unsafe_to_concat_pair(None, None);
    buffer.scratch_flags |= HB_BUFFER_SCRATCH_FLAG_KERN_TABLE_FLAGGED;
    let mut ctx = hb_ot_apply_context_t::new(TableIndex::GPOS, face, buffer);
    ctx.set_lookup_mask(kern_mask);
    ctx.lookup_props = u32::from(lookup_flags::IGNORE_MARKS);
    ctx.update_matchers();

    let horizontal = ctx.buffer.direction.is_horizontal();
    let mut i = 0;
    let mut iter = skipping_iterator_t::new(&mut ctx, false);
    while i < iter.buffer.len {
        if (iter.buffer.info[i].mask & kern_mask) == 0 {
            i += 1;
            continue;
        }
        iter.reset_fast(i);
        let mut unsafe_to = 0;
        if !iter.next(Some(&mut unsafe_to)) {
            i += 1;
            continue;
        }
        let j = iter.index();
        let simple_pair = !cross_stream && j == i + 1;
        if !simple_pair {
            iter.buffer.unsafe_beyond_pairs(Some(i), Some(j + 1));
        }
        let info = &iter.buffer.info;
        let kern = pair_value(face, at, kind, info[i].glyph_id, info[j].glyph_id);
        if kern != 0 {
            let pos = &mut iter.buffer.pos;
            if cross_stream {
                if horizontal {
                    pos[j].y_offset = kern;
                } else {
                    pos[j].x_offset = kern;
                }
                iter.buffer.scratch_flags |= HB_BUFFER_SCRATCH_FLAG_HAS_GPOS_ATTACHMENT;
            } else {
                let kern1 = kern >> 1;
                let kern2 = kern - kern1;
                let axis = |pos: &mut GlyphPosition, advance: i32, offset: i32| {
                    let (a, o) = if horizontal {
                        (&mut pos.x_advance, &mut pos.x_offset)
                    } else {
                        (&mut pos.y_advance, &mut pos.y_offset)
                    };
                    *a = a.saturating_add(advance);
                    *o = o.saturating_add(offset);
                };
                axis(&mut pos[i], kern1, 0);
                axis(&mut pos[j], kern2, kern2);
            }
            if simple_pair {
                iter.buffer.unsafe_to_break_pair(Some(i), Some(j + 1));
            } else {
                iter.buffer.unsafe_to_break(Some(i), Some(j + 1));
            }
        }
        i = j;
    }
}

/// `flags kind, first map d, unused d, class map d, classes, entries…`; an entry is
/// `next state, flags, values d` with eight values.
fn state_machine(
    plan: &hb_ot_shape_plan_t,
    face: &hb_font_t,
    buffer: &mut hb_buffer_t,
    at: usize,
    cross_stream: bool,
) {
    buffer.unsafe_beyond_pairs(None, None);
    let classes = face.d(at + 6);
    let class_count = face.w(at + 8) as usize;
    let horizontal = buffer.direction.is_horizontal();
    let kern_mask = plan.kern_mask;
    let mut stack = [0; 8];
    let mut depth = 0;
    let mut state = 0;
    buffer.idx = 0;
    loop {
        let class = if buffer.idx < buffer.len {
            let class = face.map(classes, buffer.cur(0).glyph_id & 0xFFFF);
            if class == MISS {
                1
            } else {
                class
            }
        } else {
            0
        };
        let entry = at + 9 + (state * class_count + class as usize) * 4;
        let flags = face.w(entry + 1);
        if flags & KERN_ENTRY_INVALID != 0 {
            break;
        }
        if flags & KERN_ENTRY_SAFE == 0 && buffer.backtrack_len() > 0 && buffer.idx < buffer.len {
            buffer.unsafe_to_break_from_outbuffer(
                Some(buffer.backtrack_len() - 1),
                Some(buffer.idx + 1),
            );
        }
        if flags & KERN_ENTRY_PUSH != 0 {
            if depth < stack.len() {
                stack[depth] = buffer.idx;
                depth += 1;
            } else {
                depth = 0; // Probably not what CoreText does, but better?
            }
        }
        if flags & KERN_ENTRY_VALUES != 0 {
            let mut value = face.d(entry + 2);
            if value == 0 {
                depth = 0;
            }
            let mut last = false;
            while !last && depth != 0 {
                depth -= 1;
                let idx = stack[depth];
                let mut v = face.w(value) as i16 as i32;
                value += 1;
                if idx >= buffer.len {
                    continue;
                }
                // "The end of the list is marked by an odd value..."
                last = v & 1 != 0;
                v &= !1;
                let glyph_mask = buffer.info[idx].mask;
                let pos = &mut buffer.pos[idx];
                if cross_stream {
                    let offset = |pos: &mut GlyphPosition, v: Option<i32>| {
                        let o = if horizontal {
                            &mut pos.y_offset
                        } else {
                            &mut pos.x_offset
                        };
                        *o = v.map_or(0, |v| o.saturating_add(v));
                    };
                    // The following flag is undocumented in the spec, but described
                    // in the 'kern' table example.
                    if v == -0x8000 {
                        pos.set_attach_type(0);
                        pos.set_attach_chain(0);
                        offset(pos, None);
                    } else if pos.attach_type() != 0 {
                        offset(pos, Some(v));
                        buffer.scratch_flags |= HB_BUFFER_SCRATCH_FLAG_HAS_GPOS_ATTACHMENT;
                    }
                } else if glyph_mask & kern_mask != 0 {
                    if horizontal {
                        pos.x_advance = pos.x_advance.saturating_add(v);
                        pos.x_offset = pos.x_offset.saturating_add(v);
                    } else if pos.y_offset == 0 {
                        // CoreText doesn't do crossStream kerning in vertical. We do.
                        pos.y_advance = pos.y_advance.saturating_add(v);
                        pos.y_offset = pos.y_offset.saturating_add(v);
                    }
                }
            }
        }
        state = face.w(entry) as usize;
        if buffer.idx >= buffer.len {
            break;
        }
        buffer.max_ops -= 1;
        if flags & KERN_ENTRY_STAY == 0 || buffer.max_ops <= 0 {
            buffer.next_glyph();
        }
    }
}
