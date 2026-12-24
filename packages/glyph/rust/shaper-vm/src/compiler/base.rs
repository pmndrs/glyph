//! Tables that others are read with. As in the reference, one that is missing or damaged counts as
//! an empty one, and what it would say is what is common.

use read_fonts::tables::glyf::{Glyf, Glyph};
use read_fonts::tables::loca::Loca;
use read_fonts::types::{GlyphId, Tag};
use read_fonts::{FontRef, TableProvider};

pub fn units_per_em(font: &FontRef) -> u16 {
    let head = font.head().ok();
    let head = head.filter(|t| t.version().major == 1 && t.magic_number() == 0x5F0F_3CF5);
    let em = head.map(|t| t.units_per_em());
    em.filter(|em| (16..=16384).contains(em)).unwrap_or(1000)
}

pub fn glyph_count(font: &FontRef) -> u32 {
    let maxp = font.maxp().ok();
    let maxp = maxp.filter(|t| t.version().to_major_minor().0 == 0 || t.offset_data().len() >= 32);
    maxp.map_or(0, |t| t.num_glyphs().into())
}

/// How far glyphs move the pen in one direction, and where they start.
pub struct Moves<'a> {
    bytes: &'a [u8],
    /// Glyphs with both numbers. Those after them have the last advance.
    long: usize,
    pub count: usize,
}

impl<'a> Moves<'a> {
    pub fn along(font: &FontRef<'a>) -> Self {
        Self::new(font, [b"hhea", b"hmtx"])
    }

    pub fn down(font: &FontRef<'a>) -> Self {
        Self::new(font, [b"vhea", b"vmtx"])
    }

    fn new(font: &FontRef<'a>, tags: [&[u8; 4]; 2]) -> Self {
        let table = |tag| font.table_data(Tag::new(tag)).map(|data| data.as_bytes());
        let [head, bytes] = tags.map(|tag| table(tag).unwrap_or_default());
        let said = match head {
            [0, 1, ..] if head.len() >= 36 => number(head, 34) as usize,
            _ => 0,
        };
        let long = said.min(bytes.len() / 4);
        let short =
            (bytes.len() / 2 - long * 2).min((glyph_count(font) as usize).saturating_sub(long));
        Self {
            bytes,
            long,
            count: if long == 0 { 0 } else { long + short },
        }
    }

    /// Nothing without the table, and zero for glyphs it leaves out.
    pub fn advance(&self, glyph: u32) -> Option<u16> {
        let last = self.long.checked_sub(1)?;
        let glyph = glyph as usize;
        let at = (glyph < self.count).then(|| glyph.min(last) * 4);
        Some(at.map_or(0, |at| number(self.bytes, at)))
    }

    pub fn bearing(&self, glyph: u32) -> i16 {
        let glyph = glyph as usize;
        let at = glyph.min(self.long) * 2 + glyph * 2 + (glyph < self.long) as usize * 2;
        (glyph < self.count)
            .then(|| number(self.bytes, at))
            .unwrap_or(0) as i16
    }
}

fn number(bytes: &[u8], at: usize) -> u16 {
    u16::from_be_bytes([bytes[at], bytes[at + 1]])
}

/// Quadratic outlines of glyphs.
pub struct Glyphs<'a> {
    loca: Loca<'a>,
    glyf: Glyf<'a>,
}

impl<'a> Glyphs<'a> {
    pub fn new(font: &FontRef<'a>) -> Option<Self> {
        let format = font.head().map_or(0, |head| head.index_to_loc_format());
        let size = [2, 4].get(format as usize)?;
        let data = font.table_data(Tag::new(b"loca"))?;
        let places = (data.len() / size).min(glyph_count(font) as usize + 1);
        let loca = Loca::read(data.slice(0..places * size)?, format == 1).ok()?;
        let glyf = font.glyf().unwrap_or_default();
        (!loca.is_empty()).then_some(Self { loca, glyf })
    }

    pub fn count(&self) -> u32 {
        self.loca.len() as u32
    }

    /// The outline of a glyph, unless it is empty or damaged. Nothing if there is no such glyph.
    pub fn get(&self, glyph: GlyphId) -> Option<Option<Glyph<'a>>> {
        let has = glyph.to_u32() < self.count();
        has.then(|| self.loca.get_glyf(glyph, &self.glyf).ok().flatten())
    }
}
