//! Character maps: every mapping HarfBuzz would return, enumerated.

use super::arabic_symbols::{Run, SIMPLIFIED, TRADITIONAL};
use super::lookups::nameable;
use super::macroman::UNICODE_TO_MACROMAN;
use super::out::{push_d, Out};
use super::{refuse, Result};
use crate::format::*;
use read_fonts::tables::cmap::{Cmap, Cmap4, CmapSubtable, MapVariant, PlatformId};
use read_fonts::{FontRef, TableProvider};
use std::collections::{BTreeMap, BTreeSet};

/// Which other character has the glyph, where a character has none itself.
#[derive(Clone, Copy)]
enum Fallback {
    None,
    /// The bytes are private characters from U+F000.
    Symbol,
    Arabic(&'static [Run]),
}

impl Fallback {
    /// Fonts of symbols say in the high byte of an old field which characters they really hold.
    fn of_symbols(font: &FontRef) -> Self {
        let old = font.os2().ok().filter(|os2| os2.version() == 0);
        // The parsed field leaves out the bits it has no name for.
        let page = old.and_then(|os2| os2.offset_data().read_at::<u8>(62).ok());
        match page.unwrap_or(0) {
            0 => Self::Symbol,
            0xB2 => Self::Arabic(SIMPLIFIED),
            0xB3 => Self::Arabic(TRADITIONAL),
            _ => Self::None,
        }
    }

    fn of(self, c: u32) -> Option<u32> {
        match self {
            Self::None => None,
            Self::Symbol => (c <= 0xFF).then_some(0xF000 + c),
            Self::Arabic(runs) => runs.iter().find_map(|run| {
                let at = c.checked_sub(run.first.into())?;
                (at < run.count.into()).then_some(u32::from(run.private) + at * u32::from(run.step))
            }),
        }
    }
}

struct Charmap<'a> {
    subtable: CmapSubtable<'a>,
    is_mac_roman: bool,
    fallback: Fallback,
}

impl<'a> Charmap<'a> {
    fn new(font: &FontRef, cmap: &Cmap<'a>) -> Option<Self> {
        use PlatformId::{Macintosh, Unicode, Windows};
        [
            (Windows, 0),
            (Windows, 10),
            (Unicode, 6),
            (Unicode, 4),
            (Windows, 1),
            (Unicode, 3),
            (Unicode, 2),
            (Unicode, 1),
            (Unicode, 0),
            (Macintosh, 0),
        ]
        .into_iter()
        .find_map(|(platform, encoding)| {
            cmap.encoding_records()
                .iter()
                .filter(|r| r.platform_id() == platform && r.encoding_id() == encoding)
                .filter_map(|r| r.subtable(cmap.offset_data()).ok())
                .find(|s| {
                    use CmapSubtable::*;
                    matches!(
                        s,
                        Format0(_)
                            | Format4(_)
                            | Format6(_)
                            | Format10(_)
                            | Format12(_)
                            | Format13(_)
                    )
                })
                .map(|subtable| Self {
                    subtable,
                    is_mac_roman: platform == Macintosh,
                    fallback: match (platform, encoding) {
                        (Windows, 0) => Fallback::of_symbols(font),
                        _ => Fallback::None,
                    },
                })
        })
    }

    fn map(&self, c: u32) -> Option<u32> {
        if self.is_mac_roman && c > 0x7F {
            let index = UNICODE_TO_MACROMAN
                .iter()
                .position(|m| u32::from(*m) == c)?;
            return self.glyph(0x80 + index as u32);
        }
        self.glyph(c).or_else(|| self.glyph(self.fallback.of(c)?))
    }

    /// A character that is mapped to glyph 0 has no glyph.
    fn glyph(&self, c: u32) -> Option<u32> {
        let glyph = match &self.subtable {
            CmapSubtable::Format0(t) => t.map_codepoint(c)?.to_u32(),
            CmapSubtable::Format4(t) => segment_glyph(t, c)?,
            CmapSubtable::Format6(t) => t.map_codepoint(c)?.to_u32(),
            CmapSubtable::Format10(t) => c
                .checked_sub(t.start_char_code())
                .filter(|i| *i < t.num_chars())
                .and_then(|i| t.glyph_id_array().get(i as usize))?
                .get()
                .into(),
            CmapSubtable::Format12(t) => t.map_codepoint(c)?.to_u32(),
            CmapSubtable::Format13(t) => t.map_codepoint(c)?.to_u32(),
            _ => return None,
        };
        (glyph != 0).then_some(glyph)
    }
}

/// Some fonts have segments that overlap, and which one is found depends on how they are searched.
fn segment_glyph(table: &Cmap4, c: u32) -> Option<u32> {
    let c = u16::try_from(c).ok()?;
    let count = usize::from(table.seg_count_x2() / 2);
    let (mut from, mut to) = (0, count);
    while from < to {
        // The middle of the segments left, and the earlier of two.
        let at = from + (to - from - 1) / 2;
        let start = table.start_code().get(at)?.get();
        if c > table.end_code().get(at)?.get() {
            from = at + 1;
        } else if c < start {
            to = at;
        } else {
            let delta = table.id_delta().get(at)?.get() as u16;
            let offset = usize::from(table.id_range_offsets().get(at)?.get());
            if offset == 0 {
                return Some(c.wrapping_add(delta).into());
            }
            let index = (offset / 2 + usize::from(c - start) + at).checked_sub(count)?;
            let glyph = table.glyph_id_array().get(index)?.get();
            return (glyph != 0).then_some(glyph.wrapping_add(delta).into());
        }
    }
    None
}

/// Writes the character map section and the variation sequence section.
pub(super) fn write(out: &mut Out, font: &FontRef) -> Result<(u32, u32)> {
    let cmap = font.cmap().ok();
    let charmap = cmap.as_ref().and_then(|cmap| Charmap::new(font, cmap));
    let mut chars = BTreeMap::new();
    if let Some(charmap) = &charmap {
        for c in 0..=0x10FFFF {
            if let Some(glyph) = charmap.map(c) {
                // The end of a list of segments, which some fonts write as if it meant something.
                if (c, glyph) == (0xFFFF, MISS as u32) {
                    continue;
                }
                let glyph = nameable(glyph, out.glyphs);
                if glyph == MISS {
                    return refuse(format!("U+{c:04X} maps to glyph {glyph}"));
                }
                chars.insert(c, glyph);
            }
        }
    }
    let mut section: Vec<u16> = (0..0x80)
        .map(|c| chars.get(&c).copied().unwrap_or(MISS))
        .collect();
    for plane in 0..=16u32 {
        let first = (plane << 16).max(0x80);
        let table = plane_table(chars.range(first..(plane + 1) << 16))?;
        let at = table.map_or(0, |t| out.blob(t));
        push_d(&mut section, at);
    }
    let section = out.blob(section);
    let variants = match &cmap {
        Some(cmap) => variants(out, cmap)?,
        None => 0,
    };
    Ok((section, variants))
}

fn plane_table<'a>(chars: impl Iterator<Item = (&'a u32, &'a u16)>) -> Result<Option<Vec<u16>>> {
    // Runs of one delta, then neighbouring short runs joined into glyph arrays.
    let mut runs: Vec<(u16, Vec<u16>)> = Vec::new();
    for (c, g) in chars {
        let c = *c as u16;
        match runs.last_mut() {
            Some((start, glyphs))
                if *start as usize + glyphs.len() == c as usize
                    && glyphs.last().unwrap().wrapping_add(1) == *g =>
            {
                glyphs.push(*g);
            }
            _ => runs.push((c, vec![*g])),
        }
    }
    if runs.is_empty() {
        return Ok(None);
    }
    let mut segments: Vec<(u16, Vec<u16>, bool)> = Vec::new();
    for (start, glyphs) in runs {
        let short = glyphs.len() < 8;
        if let Some((s, all, is_short)) = segments.last_mut() {
            let gap = start as usize - (*s as usize + all.len());
            if short && *is_short && gap <= 4 {
                all.extend(std::iter::repeat_n(MISS, gap));
                all.extend(glyphs);
                continue;
            }
        }
        segments.push((start, glyphs, short));
    }
    let count = segments.len();
    let mut table = vec![count as u16];
    table.extend(segments.iter().map(|s| s.0 + (s.1.len() - 1) as u16));
    table.extend(segments.iter().map(|s| s.0));
    let mut arrays: Vec<u16> = Vec::new();
    let mut offsets = Vec::new();
    for (start, glyphs, _) in &segments {
        let sequential = glyphs.windows(2).all(|w| w[1] == w[0].wrapping_add(1));
        table.push(glyphs[0].wrapping_sub(*start));
        if sequential {
            offsets.push(0);
        } else {
            let Ok(at) = u16::try_from(arrays.len() + 1) else {
                return refuse("a character map plane too large for its arrays");
            };
            offsets.push(at);
            arrays.extend(glyphs);
        }
    }
    table.extend(offsets);
    table.extend(arrays);
    Ok(Some(table))
}

fn variants(out: &mut Out, cmap: &Cmap) -> Result<u32> {
    let Some(table) = cmap
        .encoding_records()
        .iter()
        .filter_map(|r| r.subtable(cmap.offset_data()).ok())
        .find_map(|s| match s {
            CmapSubtable::Format14(t) => Some(t),
            _ => None,
        })
    else {
        return Ok(0);
    };
    let mut selectors: BTreeMap<u32, (BTreeSet<u32>, BTreeMap<u32, u16>)> = BTreeMap::new();
    for record in table.var_selector() {
        let selector: u32 = record.var_selector().into();
        let mut chars = BTreeSet::new();
        if let Some(Ok(defaults)) = record.default_uvs(table.offset_data()) {
            for range in defaults.ranges() {
                let start: u32 = range.start_unicode_value().into();
                chars.extend(start..=start + range.additional_count() as u32);
            }
        }
        if let Some(Ok(mappings)) = record.non_default_uvs(table.offset_data()) {
            chars.extend(
                mappings
                    .uvs_mapping()
                    .iter()
                    .map(|m| -> u32 { m.unicode_value().into() }),
            );
        }
        let (defaults, glyphs) = selectors.entry(selector).or_default();
        for c in chars {
            match table.map_variant(c, selector) {
                Some(MapVariant::UseDefault) => {
                    defaults.insert(c);
                }
                Some(MapVariant::Variant(g)) => {
                    let glyph = nameable(g.to_u32(), out.glyphs);
                    if glyph == MISS {
                        return refuse("a variation sequence glyph above 0xFFFE");
                    }
                    glyphs.insert(c, glyph);
                }
                None => {}
            }
        }
    }
    let mut section = vec![selectors.len() as u16];
    for (selector, (defaults, glyphs)) in selectors {
        let mut ranges: Vec<(u32, u32)> = Vec::new();
        for c in defaults {
            match ranges.last_mut() {
                Some((_, last)) if *last + 1 == c => *last = c,
                _ => ranges.push((c, c)),
            }
        }
        let (Ok(range_count), Ok(glyph_count)) =
            (u16::try_from(ranges.len()), u16::try_from(glyphs.len()))
        else {
            return refuse("too many variation sequences");
        };
        let mut table = vec![range_count];
        for (first, last) in ranges {
            push_d(&mut table, first);
            push_d(&mut table, last);
        }
        table.push(glyph_count);
        for (c, g) in glyphs {
            push_d(&mut table, c);
            table.push(g);
        }
        push_d(&mut section, selector);
        let at = out.blob(table);
        push_d(&mut section, at);
    }
    Ok(out.blob(section))
}
