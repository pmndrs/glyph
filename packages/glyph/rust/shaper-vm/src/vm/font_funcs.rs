//! The font queries text-side shaping code makes.

use super::buffer::hb_buffer_t;
use super::face::{hb_font_t, GlyphExtents};
use crate::types::GlyphId;

pub(crate) struct FontFuncsDispatch<'a> {
    face: &'a hb_font_t<'a>,
}

impl<'a> FontFuncsDispatch<'a> {
    pub(crate) fn new(face: &'a hb_font_t<'a>) -> Self {
        Self { face }
    }
    pub(crate) fn font(&self) -> &'a hb_font_t<'a> {
        self.face
    }
    #[inline]
    pub(crate) fn nominal_glyph(&mut self, c: u32) -> Option<GlyphId> {
        self.face.nominal_glyph(c)
    }
    pub(crate) fn has_glyph(&mut self, c: u32) -> bool {
        self.nominal_glyph(c).is_some()
    }
    pub(crate) fn variant_glyph(&mut self, c: u32, vs: u32) -> Option<GlyphId> {
        self.face.variant_glyph(c, vs)
    }
    pub(crate) fn advance_width(&mut self, glyph: GlyphId) -> i32 {
        self.face.advance_width(glyph.to_u32())
    }
    pub(crate) fn advance_height(&mut self, glyph: GlyphId) -> i32 {
        self.face.advance_height(glyph.to_u32())
    }
    pub(crate) fn vertical_origin(&mut self, glyph: GlyphId) -> (i32, i32) {
        (
            self.advance_width(glyph) / 2,
            self.face.vertical_origin(glyph.to_u32()),
        )
    }
    pub(crate) fn extents(&mut self, glyph: GlyphId) -> Option<GlyphExtents> {
        self.face.extents(glyph.to_u32())
    }
    pub(crate) fn populate_advance_widths(&mut self, buffer: &mut hb_buffer_t) {
        let len = buffer.len;
        for (info, pos) in buffer.info[..len].iter().zip(&mut buffer.pos[..len]) {
            pos.x_advance = self.face.advance_width(info.glyph_id);
        }
    }
}
