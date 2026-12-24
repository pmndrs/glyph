//! Reads a compiled font.

use super::hb_tag_t;
use super::ot_layout::TableIndex;
use crate::format::*;
use crate::types::GlyphId;

/// Glyph extents, in font units.
#[derive(Clone, Copy, Default, Debug)]
pub struct GlyphExtents {
    pub x_bearing: i32,
    pub y_bearing: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, Copy, Default)]
pub(crate) struct Layout {
    pub present: bool,
    scripts: usize,
    features: usize,
    pub lookups: usize,
    variations: usize,
}

/// A compiled font, at one set of variation coordinates.
#[derive(Clone)]
pub struct hb_font_t<'a> {
    pub(crate) w: &'a [u16],
    /// Glyph extents the host keeps, read instead of the font's own.
    pub(crate) extents: Option<HostExtents<'a>>,
    pub(crate) units_per_em: u16,
    pub(crate) flags: u16,
    pub(crate) layout: [Layout; 2],
    advances: usize,
    advance_count: usize,
    ascii: usize,
    glyph_props: usize,
    pub(crate) kern: usize,
    #[cfg(feature = "variations")]
    pub(crate) instance: Option<&'a super::instance::Instance>,
}

/// Glyph ink boxes a host already holds: four little-endian `i16` per glyph (x min, y min, x max,
/// y max) and one bit per glyph that has a box.
#[derive(Clone, Copy)]
pub struct HostExtents<'a> {
    pub records: &'a [u8],
    pub availability: &'a [u8],
}

impl HostExtents<'_> {
    fn bounds(&self, glyph: usize) -> Option<[i32; 4]> {
        if self.availability.get(glyph / 8)? >> (glyph % 8) & 1 == 0 {
            return None;
        }
        let record = self.records.get(glyph * 8..glyph * 8 + 8)?;
        let side = |i: usize| i16::from_le_bytes([record[i * 2], record[i * 2 + 1]]) as i32;
        Some([side(0), side(1), side(2), side(3)])
    }
}

impl<'a> hb_font_t<'a> {
    /// Uses the host's glyph extents.
    pub fn with_extents(mut self, extents: HostExtents<'a>) -> Self {
        self.extents = Some(extents);
        self
    }

    /// Wraps a compiled font. `None` when the words are not a compiled font of this version.
    pub fn new(w: &'a [u16]) -> Option<Self> {
        let mut font = Self {
            w,
            extents: None,
            units_per_em: 0,
            flags: 0,
            layout: [Layout::default(); 2],
            advances: 0,
            advance_count: 0,
            ascii: 0,
            glyph_props: 0,
            kern: 0,
            #[cfg(feature = "variations")]
            instance: None,
        };
        if font.w(0) != MAGIC || font.w(1) != VERSION || font.d(H_LEN) != w.len() {
            return None;
        }
        font.units_per_em = font.w(H_UPEM);
        font.flags = font.w(H_FLAGS);
        let advances = font.section(S_ADVANCES);
        font.advances = advances + 1;
        font.advance_count = font.w(advances) as usize;
        font.ascii = font.section(S_CMAP);
        font.glyph_props = font.d(font.section(S_GDEF));
        font.kern = font.section(S_KERN);
        for (i, flag) in [F_GSUB, F_GPOS].into_iter().enumerate() {
            let at = font.section(S_GSUB + i);
            font.layout[i] = Layout {
                present: font.flags & flag != 0,
                scripts: font.d(at),
                features: font.d(at + 2),
                lookups: font.d(at + 4),
                variations: font.d(at + 6),
            };
        }
        Some(font)
    }

    #[inline(always)]
    pub(crate) fn w(&self, at: usize) -> u16 {
        self.w.get(at).copied().unwrap_or(0)
    }
    #[inline(always)]
    pub(crate) fn d(&self, at: usize) -> usize {
        self.w(at) as usize | (self.w(at + 1) as usize) << 16
    }
    #[inline]
    pub(crate) fn words(&self, at: usize, len: usize) -> &'a [u16] {
        self.w.get(at..at + len).unwrap_or_default()
    }
    pub(crate) fn section(&self, index: usize) -> usize {
        self.d(H_SECTIONS + index * 2)
    }

    /// Looks a glyph up in a glyph map.
    #[inline]
    pub(crate) fn map(&self, at: usize, glyph: u32) -> u16 {
        self.glyph_map(at).get(self, glyph)
    }

    /// Reads a glyph map's header, for a caller that looks up many glyphs.
    #[inline]
    pub(crate) fn glyph_map(&self, at: usize) -> GlyphMap<'a> {
        let words = self.w.get(at..).unwrap_or_default();
        let (kind, first, len, data) = match words {
            [kind, first, len, data @ ..] => (*kind, *first, *len, data),
            _ => (M_EMPTY, 0, 0, &[][..]),
        };
        GlyphMap {
            kind,
            first: first as u32,
            len: len as u32,
            data,
            at,
        }
    }

    #[inline(never)]
    fn map_sparse(&self, at: usize, kind: u16, glyph: u32) -> u16 {
        let count = self.w(at + 1) as usize;
        let starts = self.words(at + 2, count);
        let after = starts.partition_point(|s| *s as u32 <= glyph);
        let Some(i) = after.checked_sub(1) else {
            return MISS;
        };
        let distance = glyph - starts[i] as u32;
        if kind == M_LIST {
            return if distance == 0 { i as u16 } else { MISS };
        }
        if glyph > self.w(at + 2 + count + i) as u32 {
            return MISS;
        }
        let value = self.w(at + 2 + count * 2 + i);
        if kind == M_STEP {
            value.wrapping_add(distance as u16)
        } else {
            value
        }
    }

    /// Glyph class: a map whose misses are class zero.
    #[inline]
    pub(crate) fn class(&self, at: usize, glyph: u32) -> u16 {
        let class = self.map(at, glyph);
        if class == MISS {
            0
        } else {
            class
        }
    }

    pub(crate) fn has_glyph_classes(&self) -> bool {
        self.flags & F_GLYPH_CLASSES != 0
    }

    #[inline]
    pub(crate) fn glyph_props(&self, glyph: GlyphId) -> u16 {
        let index = self.map(self.glyph_props, glyph.to_u32());
        if index == MISS {
            return 0;
        }
        self.w(self.section(S_GDEF) + 4 + index as usize)
    }

    pub(crate) fn is_mark_glyph(&self, glyph: u32, set: u16) -> bool {
        let sets = self.d(self.section(S_GDEF) + 2);
        set < self.w(sets) && self.map(self.d(sets + 1 + set as usize * 2), glyph) != MISS
    }

    /// Resolves an anchor of the shared pool at the current coordinates.
    pub(crate) fn anchor(&self, index: u16) -> (f32, f32) {
        let pool = self.section(S_ANCHORS);
        let size = self.w(pool) as usize;
        let at = pool + 1 + (index as usize - 1) * size;
        let mut x = self.w(at) as i16 as f32;
        let mut y = self.w(at + 1) as i16 as f32;
        if size == 4 {
            x += self.delta(self.w(at + 2));
            y += self.delta(self.w(at + 3));
        }
        (x, y)
    }

    /// Variation delta for a compiled delta index; zero is no delta.
    #[cfg(not(feature = "variations"))]
    #[inline(always)]
    pub(crate) fn delta(&self, _index: u16) -> f32 {
        0.0
    }

    // Character mapping

    #[inline]
    pub(crate) fn nominal_glyph(&self, c: u32) -> Option<GlyphId> {
        let glyph = if c < 0x80 {
            self.w(self.ascii + c as usize)
        } else {
            self.nominal_glyph_slow(c)
        };
        (glyph != MISS).then(|| glyph.into())
    }

    /// Per plane: `n lasts[n] starts[n] deltas[n] arrays[n]`, an array offset of zero means the
    /// glyph is the character plus the delta.
    fn nominal_glyph_slow(&self, c: u32) -> u16 {
        let plane = c >> 16;
        if plane > 16 {
            return MISS;
        }
        let at = self.d(self.ascii + 0x80 + plane as usize * 2);
        if at == 0 {
            return MISS;
        }
        let c = c as u16;
        let count = self.w(at) as usize;
        let i = self.words(at + 1, count).partition_point(|last| *last < c);
        let start = self.w(at + 1 + count + i);
        if i == count || start > c {
            return MISS;
        }
        let delta = self.w(at + 1 + count * 2 + i);
        let array = self.w(at + 1 + count * 3 + i) as usize;
        if array == 0 {
            c.wrapping_add(delta)
        } else {
            self.w(at + count * 4 + array + (c - start) as usize)
        }
    }

    /// `n (selector d, table d)…`; table is `ranges n (start d, last d)… n (character d, glyph)…`.
    pub(crate) fn variant_glyph(&self, c: u32, selector: u32) -> Option<GlyphId> {
        let at = self.section(S_UVS);
        if at == 0 {
            return None;
        }
        let find = |at: usize, step: usize, count: usize, key: u32| {
            let (mut lo, mut hi) = (0, count);
            while lo < hi {
                let mid = (lo + hi) / 2;
                if self.d(at + mid * step) as u32 <= key {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            lo.checked_sub(1).map(|i| at + i * step)
        };
        let record = find(at + 1, 4, self.w(at) as usize, selector)?;
        if self.d(record) as u32 != selector {
            return None;
        }
        let table = self.d(record + 2);
        let ranges = self.w(table) as usize;
        if let Some(range) = find(table + 1, 4, ranges, c) {
            if c <= self.d(range + 2) as u32 {
                return self.nominal_glyph(c);
            }
        }
        let table = table + 1 + ranges * 4;
        let record = find(table + 1, 3, self.w(table) as usize, c)?;
        (self.d(record) as u32 == c).then(|| self.w(record + 2).into())
    }

    // Metrics

    #[inline]
    pub(crate) fn advance_width(&self, glyph: u32) -> i32 {
        // Glyphs past the table share its last advance.
        let advance = if self.advance_count == 0 {
            if glyph < self.w(H_NUM_GLYPHS) as u32 {
                self.units_per_em / 2
            } else {
                0
            }
        } else {
            self.w(self.advances + (glyph as usize).min(self.advance_count - 1))
        };
        advance as i32 + self.advance_delta(glyph)
    }

    #[cfg(not(feature = "variations"))]
    #[inline(always)]
    fn advance_delta(&self, _glyph: u32) -> i32 {
        0
    }

    /// Vertical metrics: `n heights[n] n origins[n]`, the last entry covering later glyphs.
    /// The compiler always writes both; vertical runs are refused for fonts without them.
    pub(crate) fn has_vertical_metrics(&self) -> bool {
        self.section(S_VERTICAL) != 0
    }
    pub(crate) fn advance_height(&self, glyph: u32) -> i32 {
        let at = self.section(S_VERTICAL);
        let count = self.w(at) as usize;
        -(self.w(at + 1 + (glyph as usize).min(count - 1)) as i16 as i32)
    }
    pub(crate) fn vertical_origin(&self, glyph: u32) -> i32 {
        let at = self.section(S_VERTICAL);
        let at = at + 1 + self.w(at) as usize;
        let count = self.w(at) as usize;
        self.w(at + 1 + (glyph as usize).min(count - 1)) as i16 as i32
    }

    pub(crate) fn extents(&self, glyph: u32) -> Option<GlyphExtents> {
        let at = glyph as usize * 4;
        let bounds: [i32; 4] = if let Some(host) = self.extents {
            host.bounds(glyph as usize)?
        } else {
            let section = self.section(S_EXTENTS);
            if section == 0 || glyph >= self.w(section) as u32 {
                return None;
            }
            let bounds = core::array::from_fn(|i| self.w(section + 1 + at + i) as i16 as i32);
            // Fonts do hold boxes with min above max, so only the extreme one is "unavailable".
            if (bounds[0], bounds[2]) == (i16::MAX as i32, i16::MIN as i32) {
                return None;
            }
            bounds
        };
        Some(GlyphExtents {
            x_bearing: bounds[0],
            y_bearing: bounds[3],
            width: bounds[2] - bounds[0],
            height: bounds[1] - bounds[3],
        })
    }

    // Layout tables

    pub(crate) fn layout_tables(&self) -> impl Iterator<Item = (TableIndex, LayoutTable<'_>)> {
        TableIndex::iter().filter_map(|index| Some((index, self.layout_table(index)?)))
    }
    pub(crate) fn layout_table(&self, index: TableIndex) -> Option<LayoutTable<'_>> {
        let table = self.layout[index as usize];
        table.present.then_some(LayoutTable { f: self, table })
    }
}

/// Scripts, languages and features of GSUB or GPOS.
#[derive(Clone, Copy)]
pub(crate) struct LayoutTable<'a> {
    f: &'a hb_font_t<'a>,
    table: Layout,
}

impl<'a> LayoutTable<'a> {
    fn tag(&self, at: usize) -> hb_tag_t {
        hb_tag_t::from_be_bytes((self.f.d(at) as u32).to_be_bytes())
    }

    /// Index of the tag in `n (tag d, offset d)…`.
    fn find_tag(&self, at: usize, tag: hb_tag_t) -> Option<u16> {
        (0..self.f.w(at)).find(|i| self.tag(at + 1 + *i as usize * 4) == tag)
    }

    pub(crate) fn select_script(&self, tags: &[hb_tag_t]) -> Option<(bool, u16, hb_tag_t)> {
        let fallbacks = [b"DFLT", b"dflt", b"latn"].map(hb_tag_t::new);
        for (found, tags) in [(true, tags), (false, &fallbacks[..])] {
            for &tag in tags {
                if let Some(index) = self.find_tag(self.table.scripts, tag) {
                    return Some((found, index, tag));
                }
            }
        }
        None
    }

    /// `default langsys d, n (tag d, langsys d)…`
    fn script(&self, index: u16) -> usize {
        self.f.d(self.table.scripts + 3 + index as usize * 4)
    }

    pub(crate) fn select_script_language(&self, script: u16, tags: &[hb_tag_t]) -> Option<u16> {
        let languages = self.script(script) + 2;
        tags.iter()
            .chain(&[hb_tag_t::new(b"dflt")])
            .find_map(|tag| self.find_tag(languages, *tag))
    }

    /// `required feature, n features[n]`
    fn langsys(&self, script: u16, language: Option<u16>) -> Option<usize> {
        let at = self.script(script);
        let at = match language {
            Some(index) => self.f.d(at + 5 + index as usize * 4),
            None => self.f.d(at),
        };
        (at != 0).then_some(at)
    }

    fn feature_tag(&self, index: u16) -> Option<hb_tag_t> {
        let at = self.table.features;
        (index < self.f.w(at)).then(|| self.tag(at + 1 + index as usize * 4))
    }

    pub(crate) fn get_required_language_feature(
        &self,
        script: u16,
        language: Option<u16>,
    ) -> Option<(u16, hb_tag_t)> {
        let index = self.f.w(self.langsys(script, language)?);
        if index == 0xFFFF {
            return None;
        }
        Some((index, self.feature_tag(index)?))
    }

    pub(crate) fn find_language_feature(
        &self,
        script: u16,
        language: Option<u16>,
        tag: hb_tag_t,
    ) -> Option<u16> {
        let at = self.langsys(script, language)?;
        self.f
            .words(at + 2, self.f.w(at + 1) as usize)
            .iter()
            .copied()
            .find(|index| self.feature_tag(*index) == Some(tag))
    }

    pub(crate) fn feature_index(&self, tag: hb_tag_t) -> Option<u16> {
        self.find_tag(self.table.features, tag)
    }

    /// The feature substitutions that apply at normalized coordinates.
    #[cfg(feature = "variations")]
    pub(crate) fn variation(&self, coords: &[i16]) -> Option<u32> {
        let at = self.table.variations;
        let count = if at == 0 { 0 } else { self.f.w(at) as usize };
        let holds = |record: &usize| {
            let conditions = self.f.d(at + 1 + record * 4);
            let count = self.f.w(conditions);
            conditions == 0
                || count != NEVER
                    && self
                        .f
                        .words(conditions + 1, count as usize * 3)
                        .chunks_exact(3)
                        .all(|c| {
                            let coord = coords.get(c[0] as usize).copied().unwrap_or(0);
                            (c[1] as i16..=c[2] as i16).contains(&coord)
                        })
        };
        (0..count).find(holds).map(|record| record as u32)
    }

    /// Lookups of a feature, after any substitution the variation coordinates select.
    pub(crate) fn feature_lookups(&self, index: u16, variation: Option<u32>) -> &'a [u16] {
        let f = self.f;
        let mut at = 0;
        if let Some(variation) = variation {
            // `n (conditions d, substitutions d)…`; substitutions are `n (feature, lookups d)…`.
            let subst = f.d(self.table.variations + 3 + variation as usize * 4);
            for i in 0..f.w(subst) as usize {
                if f.w(subst + 1 + i * 3) == index {
                    at = f.d(subst + 2 + i * 3);
                }
            }
        }
        if at == 0 && index < f.w(self.table.features) {
            at = f.d(self.table.features + 3 + index as usize * 4);
        }
        if at == 0 {
            return &[];
        }
        f.words(at + 1, f.w(at) as usize)
    }

    pub(crate) fn lookup_count(&self) -> u16 {
        self.f.w(self.table.lookups)
    }
}

impl<'a> hb_font_t<'a> {
    #[cfg(feature = "variations")]
    pub(crate) fn feature_variation(&self, table: TableIndex, coords: &[i16]) -> Option<u32> {
        self.layout_table(table)?.variation(coords)
    }
    /// Whether the font is at an instance other than its default.
    pub(crate) fn varies(&self) -> bool {
        #[cfg(feature = "variations")]
        return self.instance.is_some();
        #[cfg(not(feature = "variations"))]
        false
    }
    pub(crate) fn has_trak(&self) -> bool {
        false
    }
}

/// A glyph map with its header read.
#[derive(Clone, Copy)]
pub(crate) struct GlyphMap<'a> {
    kind: u16,
    first: u32,
    len: u32,
    data: &'a [u16],
    at: usize,
}

impl GlyphMap<'_> {
    /// Whether a miss costs one comparison, so nothing cheaper can filter glyphs first.
    #[inline]
    pub(crate) fn is_direct(&self) -> bool {
        matches!(self.kind, M_DENSE8 | M_DENSE16 | M_BITS)
    }

    /// Whether the glyph lies in the span a direct map covers.
    #[inline(always)]
    pub(crate) fn in_range(&self, glyph: u32) -> bool {
        !self.is_direct() || glyph.wrapping_sub(self.first) < self.len
    }

    #[inline(always)]
    pub(crate) fn get(&self, font: &hb_font_t, glyph: u32) -> u16 {
        if !self.is_direct() {
            return font.map_sparse(self.at, self.kind, glyph);
        }
        let index = glyph.wrapping_sub(self.first);
        if index >= self.len {
            return MISS;
        }
        let index = index as usize;
        let word = |i: usize| self.data.get(i).copied().unwrap_or(MISS);
        match self.kind {
            M_DENSE8 => match word(index / 2) >> (index % 2 * 8) & 0xFF {
                0xFF => MISS,
                value => value,
            },
            M_DENSE16 => word(index),
            _ if word(index / 16) >> (index % 16) & 1 != 0 => 0,
            _ => MISS,
        }
    }
}
