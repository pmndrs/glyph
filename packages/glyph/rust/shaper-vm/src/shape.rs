//! The shaping entry point: text in from two slices, glyphs out to caller-owned lanes.

use crate::vm::buffer::{hb_buffer_t, GlyphInfo, GlyphPosition};
use crate::vm::font_funcs::FontFuncsDispatch;
use crate::vm::ot_shape::OtShapeContext;
use crate::{BufferClusterLevel, BufferFlags, Feature, Font, Plan};

/// Characters of context kept on each side.
pub const CONTEXT_LIMIT: usize = 5;

/// Reusable shaping storage. Once it has grown to a text length it does not allocate again.
pub struct Buffer(hb_buffer_t);

impl Default for Buffer {
    fn default() -> Self {
        Self(hb_buffer_t::new())
    }
}

fn units<'a>(before: &'a [u16], after: &'a [u16]) -> impl DoubleEndedIterator<Item = u16> + 'a {
    before.iter().chain(after).copied()
}

impl Buffer {
    /// Starts a run whose text is `before` followed by `after`, the two sides of a gap or of a
    /// storage boundary. Clusters count UTF-16 units from `first_cluster`; an unpaired surrogate
    /// is read as U+FFFD.
    pub fn set_text(&mut self, before: &[u16], after: &[u16], first_cluster: u32) {
        self.0.clear();
        // Growth that fails leaves the buffer unsuccessful, which shaping reports.
        let _ = self.0.ensure(before.len() + after.len());
        let mut cluster = first_cluster;
        for c in char::decode_utf16(units(before, after)) {
            let c = c.unwrap_or(char::REPLACEMENT_CHARACTER);
            self.0.add(c as u32, cluster);
            cluster += c.len_utf16() as u32;
        }
    }

    /// Adds one character, for callers that decode their own text.
    pub fn add(&mut self, c: char, cluster: u32) {
        self.0.add(c as u32, cluster);
    }

    /// Makes room for a run of `units` characters; false when memory runs out.
    #[must_use]
    pub fn reserve(&mut self, units: usize) -> bool {
        self.0.ensure(units)
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }

    /// Text that precedes the run, as two slices in reading order. The nearest five characters
    /// are used.
    pub fn set_pre_context(&mut self, before: &[u16], after: &[u16]) {
        let mut reversed = units(before, after).rev().peekable();
        let mut len = 0;
        while len < CONTEXT_LIMIT {
            let Some(unit) = reversed.next() else { break };
            let lead = reversed.next_if(|lead| {
                (0xDC00..0xE000).contains(&unit) && (0xD800..0xDC00).contains(lead)
            });
            self.0.context[0][len] = scalar(lead, unit);
            len += 1;
        }
        self.0.context_len[0] = len;
    }

    /// Text that follows the run.
    pub fn set_post_context(&mut self, before: &[u16], after: &[u16]) {
        let mut len = 0;
        for c in char::decode_utf16(units(before, after)).take(CONTEXT_LIMIT) {
            self.0.context[1][len] = c.unwrap_or(char::REPLACEMENT_CHARACTER) as u32;
            len += 1;
        }
        self.0.context_len[1] = len;
    }

    pub fn set_flags(&mut self, flags: BufferFlags) {
        self.0.flags = flags;
    }

    pub fn set_cluster_level(&mut self, level: BufferClusterLevel) {
        self.0.cluster_level = level as u32;
    }
}

fn scalar(lead: Option<u16>, unit: u16) -> u32 {
    match lead {
        Some(lead) => 0x10000 + ((lead as u32 - 0xD800) << 10) + (unit as u32 - 0xDC00),
        None => char::from_u32(unit as u32).unwrap_or(char::REPLACEMENT_CHARACTER) as u32,
    }
}

/// Shapes the buffer's text. `None` when the font lacks what the direction needs: vertical runs
/// require vertical metrics.
pub fn shape<'a>(
    font: &Font,
    plan: &Plan,
    features: &[Feature],
    buffer: &'a mut Buffer,
) -> Option<Glyphs<'a>> {
    // Vertical metrics are compiled for the default instance only.
    if !plan.direction.is_horizontal() && (!font.has_vertical_metrics() || font.varies()) {
        return None;
    }
    let inner = &mut buffer.0;
    inner.direction = plan.direction;
    inner.script = plan.script;
    inner.enter();
    if inner.len > 0 {
        OtShapeContext {
            plan,
            face: font,
            buffer: inner,
            features,
            target_direction: plan.direction,
            point_size: None,
            font_funcs: &mut FontFuncsDispatch::new(font),
        }
        .shape_internal();
    }
    inner.leave();
    Some(Glyphs(inner))
}

/// Shaped glyphs, valid until the buffer is used again.
pub struct Glyphs<'a>(&'a hb_buffer_t);

/// Caller-owned output columns, each at least as long as the glyph count.
pub struct Lanes<'a> {
    pub glyphs: &'a mut [u16],
    pub clusters: &'a mut [u32],
    /// Unsafe to break 1, unsafe to concatenate 2, unsafe to concatenate beyond pairs 4.
    pub flags: &'a mut [u8],
    pub x_advances: &'a mut [i32],
    pub x_offsets: &'a mut [i32],
    pub y_offsets: &'a mut [i32],
}

impl Glyphs<'_> {
    #[allow(clippy::len_without_is_empty)]
    pub fn len(&self) -> usize {
        self.0.len
    }
    pub fn infos(&self) -> &[GlyphInfo] {
        &self.0.info[..self.0.len]
    }
    pub fn positions(&self) -> &[GlyphPosition] {
        &self.0.pos[..self.0.len]
    }
    /// `None` when the plan did not kern through a legacy `kern` table; otherwise whether a
    /// subtable of it could match a glyph of this run.
    pub fn kern_table_flagged(&self) -> Option<bool> {
        use crate::vm::buffer::{
            HB_BUFFER_SCRATCH_FLAG_KERN_TABLE, HB_BUFFER_SCRATCH_FLAG_KERN_TABLE_FLAGGED,
        };
        let flags = self.0.scratch_flags;
        (flags & HB_BUFFER_SCRATCH_FLAG_KERN_TABLE != 0)
            .then_some(flags & HB_BUFFER_SCRATCH_FLAG_KERN_TABLE_FLAGGED != 0)
    }

    /// Copies a horizontal run into the lanes and returns its glyph count, or `None` when a lane
    /// is too short.
    pub fn write(&self, lanes: &mut Lanes) -> Option<usize> {
        let n = self.len();
        let glyphs = lanes.glyphs.get_mut(..n)?;
        let clusters = lanes.clusters.get_mut(..n)?;
        let flags = lanes.flags.get_mut(..n)?;
        let x_advances = lanes.x_advances.get_mut(..n)?;
        let x_offsets = lanes.x_offsets.get_mut(..n)?;
        let y_offsets = lanes.y_offsets.get_mut(..n)?;
        for (i, (info, pos)) in self.infos().iter().zip(self.positions()).enumerate() {
            glyphs[i] = info.glyph_id as u16;
            clusters[i] = info.cluster;
            flags[i] = info.flags().to_bits() as u8;
            x_advances[i] = pos.x_advance;
            x_offsets[i] = pos.x_offset;
            y_offsets[i] = pos.y_offset;
        }
        Some(n)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec::Vec;

    /// Every split of every short text over a letter and both halves of a surrogate pair.
    #[test]
    fn context_keeps_the_nearest_five_characters_of_either_side() {
        let alphabet = [0x0041, 0xD83D, 0xDE00];
        let mut buffer = Buffer::default();
        for length in 0..=7u32 {
            for encoded in 0..alphabet.len().pow(length) {
                let digit = |i| encoded / alphabet.len().pow(i) % alphabet.len();
                let text: Vec<u16> = (0..length).map(|i| alphabet[digit(i)]).collect();
                let characters: Vec<u32> = char::decode_utf16(text.iter().copied())
                    .map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER) as u32)
                    .collect();
                let after: Vec<u32> = characters.iter().copied().take(5).collect();
                let before: Vec<u32> = characters.iter().rev().copied().take(5).collect();
                for split in 0..=text.len() {
                    let (a, b) = text.split_at(split);
                    buffer.set_pre_context(a, b);
                    buffer.set_post_context(a, b);
                    let kept = |i: usize| &buffer.0.context[i][..buffer.0.context_len[i]];
                    assert_eq!((kept(0), kept(1)), (&before[..], &after[..]), "{text:x?}");
                }
            }
        }
    }
}
