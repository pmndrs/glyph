#![cfg_attr(not(feature = "std"), no_std)]
#![recursion_limit = "256"]

extern crate alloc;

mod abi_contract;
pub mod bidi;
mod cold_growth;
pub mod engine;
pub mod line_break;
mod shaping;
pub mod unicode;
#[cfg_attr(not(any(target_arch = "wasm32", test)), allow(dead_code))]
mod wire;

#[cfg(all(target_arch = "wasm32", feature = "oracle"))]
mod oracle_wasm;
#[cfg(target_arch = "wasm32")]
mod wasm;

use alloc::vec::Vec;
use core::cell::Cell;

use pmndrs_glyph_shaper_vm::program::Program;

// Counts the shapings this thread performs, so tests can pin where a layout reuses glyphs.
#[cfg(test)]
extern crate std;
#[cfg(test)]
std::thread_local! {
    pub(crate) static SHAPINGS: Cell<usize> = const { Cell::new(0) };
    pub(crate) static SHAPED_UNITS: Cell<usize> = const { Cell::new(0) };
    pub(crate) static SPARSE_BOUNDARY_VISITS: Cell<usize> = const { Cell::new(0) };
}
pub const STATUS_OK: u32 = 0;
pub const STATUS_INVALID_HANDLE: u32 = 1;
pub const STATUS_INVALID_FONT: u32 = 2;
pub const STATUS_INVALID_EXTENTS: u32 = 3;
pub const STATUS_HANDLE_CONFLICT: u32 = 4;
pub const STATUS_FONT_MISSING: u32 = 5;
pub const STATUS_INVALID_REQUEST: u32 = 6;
pub const STATUS_RESULT_TOO_LARGE: u32 = 7;
pub const STATUS_CODEC_CONFLICT: u32 = 8;
pub const STATUS_CODEC_MISSING: u32 = 9;
pub const STATUS_ROOT_CONFLICT: u32 = 10;
pub const STATUS_ROOT_MISSING: u32 = 11;
pub const STATUS_REVISION_CONFLICT: u32 = 12;
pub const STATUS_FONT_STACK_MISSING: u32 = 13;
pub const STATUS_FONT_IN_USE: u32 = 14;
// Caller-actionable frame rejections. Each names a fault a host can correct in the request it
// authored, and each carries the offending paragraph -- and where one style owns the cause, that
// style -- in the result header's fault fields. `STATUS_INVALID_REQUEST` keeps every remaining
// cause and never names one.
pub const STATUS_STYLE_RANGE_INVALID: u32 = 15;
pub const STATUS_STYLE_SPLITS_CLUSTER: u32 = 16;
pub const STATUS_STYLE_NESTING_INVALID: u32 = 17;
pub const STATUS_STYLE_ROOT_INVALID: u32 = 18;
pub const STATUS_FONT_METRICS_MISSING: u32 = 19;
pub const STATUS_REGISTRATION_IN_USE: u32 = 20;
/// An editing query was given an offset it cannot use: not a whole number in range, a reversed
/// range, or inside a grapheme. The query's result record says which, and the nearest boundaries.
pub const STATUS_TEXT_OFFSET_INVALID: u32 = 21;
/// An editing query was given a point, goal, unit, direction or affinity it cannot use.
pub const STATUS_TEXT_QUERY_INVALID: u32 = 22;
/// The status of the first of `UNSUPPORTED`; the others follow it.
pub const STATUS_UNSUPPORTED: u32 = 256;
/// What the flat engine does not have yet, by its public name. Goes when the list is empty.
pub const UNSUPPORTED: [&str; 17] = [
    "several texts in a root",
    "width",
    "height",
    "maxLines",
    "overflow",
    "align",
    "firstLineIndent",
    "spaceBefore",
    "spaceAfter",
    "dropCap",
    "exclusions",
    "columns",
    "flow",
    "inlineObjects",
    "measure()",
    "glyph and caret queries",
    "cluster order",
];

pub struct ShaperRegistry {
    /// Registered fonts in ascending handle order as dense parallel arrays. The
    /// positioning and measurement loops resolve the same handle for long consecutive
    /// runs, so lookups short-circuit through `last_font` and otherwise binary-search
    /// the contiguous handle array; registration and disposal are cold paths that keep
    /// the order sorted.
    font_handles: Vec<u32>,
    fonts: Vec<RegisteredFont>,
    last_font: Cell<usize>,
    core: shaping::Core,
    /// The glyphs of the last shaped window.
    lanes: shaping::Lanes,
}

impl Default for ShaperRegistry {
    fn default() -> Self {
        Self {
            font_handles: Vec::new(),
            fonts: Vec::new(),
            last_font: Cell::new(usize::MAX),
            core: shaping::Core::default(),
            lanes: shaping::Lanes::default(),
        }
    }
}

struct RegisteredFont {
    shaping: shaping::Font,
    extents: Vec<u8>,
    availability: Vec<u8>,
    metrics: FontMetrics,
    registered_bytes: usize,
}

impl RegisteredFont {
    fn ink(&self) -> FontInkTable<'_> {
        FontInkTable {
            records: &self.extents,
            availability: &self.availability,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FontMetrics {
    pub units_per_em: u16,
    pub ascender: i16,
    pub cap_height: u16,
    pub x_height: u16,
    /// Bit 0: cap height fallback; bit 1: x-height fallback.
    pub height_fallbacks: u8,
    pub descender: i16,
    pub line_gap: i16,
    pub underline_position: i16,
    pub underline_thickness: i16,
    pub strikeout_position: i16,
    pub strikeout_size: i16,
}

/// Packs a decoration metric pair as `(position << 16) | thickness`, both `i16` bit patterns.
/// The host supplies values from the validated artifact metrics; the font program does not
/// retain `post`, so underline values cannot be re-derived in the engine.
#[cfg(test)]
pub(crate) fn pack_decoration_metrics(position: i16, value: i16) -> u32 {
    (u32::from(position as u16) << 16) | u32::from(value as u16)
}

fn unpack_decoration_metrics(packed: u32) -> (i16, i16) {
    ((packed >> 16) as u16 as i16, packed as u16 as i16)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FontGlyphExtents {
    pub x_min: i32,
    pub y_min: i32,
    pub x_max: i32,
    pub y_max: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FeatureRecord {
    pub tag: u32,
    pub value: u32,
    pub start: u32,
    pub end: u32,
}

#[derive(Clone, Copy)]
pub(crate) struct ShapeRangeRef {
    pub item_start: u32,
    pub item_end: u32,
    pub context_start: u32,
    pub context_end: u32,
    /// Whether it starts the text, 1, and ends it, 2.
    pub edges: u32,
}

#[derive(Clone, Copy)]
pub(crate) struct ShapeRunRef<'a> {
    pub text_start: u32,
    pub text_end: u32,
    pub script: u32,
    pub language: Option<&'a [u8]>,
    pub features: &'a [FeatureRecord],
    pub direction: u8,
    /// Where the text's graphemes start: the clusters the shaper is given.
    pub graphemes: &'a [u32],
}

impl ShaperRegistry {
    pub fn register_font(
        &mut self,
        handle: u32,
        program: &[u8],
        extents: &[u8],
        availability: &[u8],
        underline_packed: u32,
        strikeout_packed: u32,
    ) -> u32 {
        if handle == 0 {
            return STATUS_INVALID_HANDLE;
        }
        let Err(index) = self.font_handles.binary_search(&handle) else {
            return STATUS_HANDLE_CONFLICT;
        };
        let Some(shaping) = shaping::Font::new(program) else {
            return STATUS_INVALID_FONT;
        };
        if !valid_extents(extents, availability) {
            return STATUS_INVALID_EXTENTS;
        }
        let (underline_position, underline_thickness) = unpack_decoration_metrics(underline_packed);
        let (strikeout_position, strikeout_size) = unpack_decoration_metrics(strikeout_packed);
        let metrics = FontMetrics {
            underline_position,
            underline_thickness,
            strikeout_position,
            strikeout_size,
            ..shaping.metrics()
        };
        self.font_handles.insert(index, handle);
        self.fonts.insert(
            index,
            RegisteredFont {
                shaping,
                extents: extents.to_vec(),
                availability: availability.to_vec(),
                metrics,
                registered_bytes: program.len() + extents.len() + availability.len(),
            },
        );
        STATUS_OK
    }

    /// Resolves a handle to its dense index. The memo makes the common consecutive
    /// same-font resolution one compare; a stale memo is harmless because the hit is
    /// accepted only when the handle stored at that index still matches.
    fn font_index(&self, handle: u32) -> Option<usize> {
        let last = self.last_font.get();
        if self.font_handles.get(last) == Some(&handle) {
            return Some(last);
        }
        self.search_font_index(handle)
    }

    // The memo hit above is inlined into every caller; the search is not.
    #[inline(never)]
    fn search_font_index(&self, handle: u32) -> Option<usize> {
        let index = self.font_handles.binary_search(&handle).ok()?;
        self.last_font.set(index);
        Some(index)
    }

    pub(crate) fn font_metrics(&self, handle: u32) -> Option<FontMetrics> {
        self.font_index(handle)
            .map(|index| self.fonts[index].metrics)
    }

    pub(crate) fn font_glyph_extents(&self, handle: u32, glyph: u32) -> Option<FontGlyphExtents> {
        self.fonts[self.font_index(handle)?].ink().extents(glyph)
    }

    pub(crate) fn font_program(&self, handle: u32) -> Option<&Program> {
        Some(self.fonts[self.font_index(handle)?].shaping.program())
    }

    /// The font's ink boxes as one table, for a caller that reads many glyphs of one font.
    pub(crate) fn font_ink_table(&self, handle: u32) -> Option<FontInkTable<'_>> {
        Some(self.fonts[self.font_index(handle)?].ink())
    }

    pub fn dispose_font(&mut self, handle: u32) -> u32 {
        match self.font_handles.binary_search(&handle) {
            Ok(index) => {
                self.font_handles.remove(index);
                self.fonts.remove(index);
                STATUS_OK
            }
            Err(_) => STATUS_FONT_MISSING,
        }
    }

    pub(crate) fn with_shaped_run<T>(
        &mut self,
        font_handle: u32,
        text: &[u16],
        run: ShapeRunRef<'_>,
        consume: impl FnOnce(&shaping::Lanes) -> Result<T, u32>,
    ) -> Result<T, u32> {
        let range = ShapeRangeRef {
            item_start: run.text_start,
            item_end: run.text_end,
            context_start: run.text_start,
            context_end: run.text_end,
            edges: 0,
        };
        self.with_shaped_range(font_handle, text, run, range, consume)
    }

    pub(crate) fn with_shaped_range<T>(
        &mut self,
        font_handle: u32,
        text: &[u16],
        run: ShapeRunRef<'_>,
        range: ShapeRangeRef,
        consume: impl FnOnce(&shaping::Lanes) -> Result<T, u32>,
    ) -> Result<T, u32> {
        #[cfg(test)]
        {
            SHAPINGS.with(|count| count.set(count.get() + 1));
            SHAPED_UNITS.with(|count| {
                count.set(
                    count
                        .get()
                        .saturating_add(range.item_end.saturating_sub(range.item_start) as usize),
                );
            });
        }
        let index = self.font_index(font_handle).ok_or(STATUS_FONT_MISSING)?;
        let units = |start: u32, end: u32| {
            text.get(start as usize..end as usize)
                .ok_or(STATUS_INVALID_REQUEST)
        };
        let context = |start: u32, end: u32| units(start.min(end), end);
        let window = shaping::Window {
            units: units(range.item_start, range.item_end)?,
            first_cluster: range.item_start,
            graphemes: run.graphemes,
            around: [
                context(range.context_start, range.item_start)?,
                context(range.item_end, range.context_end)?,
            ],
            edges: range.edges,
        };
        let plan = shaping::Plan {
            direction: run.direction,
            script: run.script,
            language: run.language,
            features: run.features,
        };
        let font = &mut self.fonts[index].shaping;
        self.core.shape(font, plan, window, &mut self.lanes)?;
        consume(&self.lanes)
    }

    pub fn font_count(&self) -> u32 {
        self.fonts.len().try_into().unwrap_or(u32::MAX)
    }

    pub fn contains_font(&self, handle: u32) -> bool {
        self.font_index(handle).is_some()
    }

    pub fn glyph_count(&self, handle: u32) -> Option<u32> {
        let font = &self.fonts[self.font_index(handle)?];
        u32::try_from(font.extents.len() / 8).ok()
    }

    pub fn registered_font_bytes(&self) -> u32 {
        self.fonts
            .iter()
            .map(|font| font.registered_bytes)
            .try_fold(0_u32, |total, bytes| {
                total.checked_add(bytes.try_into().unwrap_or(u32::MAX))
            })
            .unwrap_or(u32::MAX)
    }

    pub fn shape_plan_count(&self) -> u32 {
        self.fonts
            .iter()
            .map(|font| u32::try_from(font.shaping.plan_count()).unwrap_or(u32::MAX))
            .fold(0_u32, u32::saturating_add)
    }
}

/// A registered font's glyph ink boxes: eight bytes per glyph and one availability bit.
#[derive(Clone, Copy)]
pub(crate) struct FontInkTable<'a> {
    records: &'a [u8],
    availability: &'a [u8],
}

impl FontInkTable<'_> {
    /// The ink box of a glyph the font has an outline for.
    pub(crate) fn extents(&self, glyph: u32) -> Option<FontGlyphExtents> {
        let (box_units, available) = self.units(u16::try_from(glyph).ok()?);
        let [x_min, y_min, x_max, y_max] = box_units.map(i32::from);
        available.then_some(FontGlyphExtents {
            x_min,
            y_min,
            x_max,
            y_max,
        })
    }

    /// `[x_min, y_min, x_max, y_max]` in font units and whether the glyph has an outline; zeros
    /// and `false` for a glyph the font has no outline for.
    #[inline]
    pub(crate) fn units(&self, glyph: u16) -> ([i16; 4], bool) {
        let glyph = usize::from(glyph);
        let available = self
            .availability
            .get(glyph >> 3)
            .is_some_and(|byte| byte & (1 << (glyph & 7)) != 0);
        match self.records.get(glyph * 8..glyph * 8 + 8) {
            Some(record) if available => (
                [
                    i16::from_le_bytes([record[0], record[1]]),
                    i16::from_le_bytes([record[2], record[3]]),
                    i16::from_le_bytes([record[4], record[5]]),
                    i16::from_le_bytes([record[6], record[7]]),
                ],
                true,
            ),
            _ => ([0; 4], false),
        }
    }
}

pub(crate) fn valid_language_bytes(bytes: &[u8]) -> bool {
    if bytes.len() > u16::MAX as usize {
        return false;
    }

    let mut subtags = bytes.split(|byte| *byte == b'-');
    let Some(primary) = subtags.next() else {
        return false;
    };
    let primary_is_private_or_grandfathered = matches!(primary, [b'x' | b'X'] | [b'i' | b'I']);
    if !(2..=8).contains(&primary.len()) && !primary_is_private_or_grandfathered {
        return false;
    }
    if !primary.iter().all(u8::is_ascii_alphabetic) {
        return false;
    }

    let mut subtag_count = 0;
    for subtag in subtags {
        if subtag.is_empty() || subtag.len() > 8 || !subtag.iter().all(u8::is_ascii_alphanumeric) {
            return false;
        }
        subtag_count += 1;
    }
    if primary_is_private_or_grandfathered && subtag_count == 0 {
        return false;
    }
    true
}

pub(crate) fn valid_utf16_boundary(text: &[u16], offset: u32) -> bool {
    let Ok(offset) = usize::try_from(offset) else {
        return false;
    };
    if offset == 0 || offset >= text.len() {
        return offset <= text.len();
    }
    !((0xd800..=0xdbff).contains(&text[offset - 1]) && (0xdc00..=0xdfff).contains(&text[offset]))
}

/// They say how many glyphs the font has: its rules can write more, which nothing is known of.
fn valid_extents(extents: &[u8], availability: &[u8]) -> bool {
    let glyph_count = extents.len() / 8;
    if glyph_count == 0
        || !extents.len().is_multiple_of(8)
        || availability.len() != glyph_count.div_ceil(8)
    {
        return false;
    }
    if glyph_count & 7 != 0 {
        let used = glyph_count & 7;
        let mask = !((1_u8 << used) - 1);
        if availability.last().is_none_or(|last| last & mask != 0) {
            return false;
        }
    }
    for glyph in 0..glyph_count {
        let present = availability[glyph >> 3] & (1 << (glyph & 7)) != 0;
        if !present
            && extents[glyph * 8..glyph * 8 + 8]
                .iter()
                .any(|byte| *byte != 0)
        {
            return false;
        }
    }
    true
}

pub fn shaper_abi_json() -> alloc::string::String {
    abi_contract::json()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registration_retains_packed_decoration_metrics() {
        const INTER: &[u8] =
            include_bytes!("../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
        let glyph_count = 2937usize;
        let extents = alloc::vec![0u8; glyph_count * 8];
        let availability = alloc::vec![0u8; glyph_count.div_ceil(8)];
        let mut registry = ShaperRegistry::default();
        // Inter-Regular 4.1: OS/2 cap-height 1490 and strikeout 671/140, post underline -348/140.
        assert_eq!(
            registry.register_font(
                7,
                INTER,
                &extents,
                &availability,
                pack_decoration_metrics(-348, 140),
                pack_decoration_metrics(671, 140),
            ),
            STATUS_OK
        );
        let metrics = registry.font_metrics(7).expect("registered font metrics");
        assert_eq!(metrics.cap_height, 1490);
        assert_eq!(metrics.x_height, 1118);
        assert_eq!(metrics.height_fallbacks, 0);
        assert_eq!(metrics.underline_position, -348);
        assert_eq!(metrics.underline_thickness, 140);
        assert_eq!(metrics.strikeout_position, 671);
        assert_eq!(metrics.strikeout_size, 140);
    }

    /// Rules may write glyphs a font does not have, which have no extents.
    #[test]
    fn a_font_whose_rules_write_past_its_glyphs_registers() {
        let mut font =
            include_bytes!("../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf")
                .to_vec();
        // Every table that counts glyphs has 1500, and the rules go on past them.
        for (tag, at) in [(b"maxp", 4), (b"hhea", 34)] {
            let record = font.windows(4).position(|own| own == tag).unwrap();
            let start = u32::from_be_bytes(font[record + 8..record + 12].try_into().unwrap());
            let at = start as usize + at;
            font[at..at + 2].copy_from_slice(&1500u16.to_be_bytes());
        }
        let hmtx = font.windows(4).position(|tag| tag == b"hmtx").unwrap();
        font[hmtx + 12..hmtx + 16].copy_from_slice(&6000u32.to_be_bytes());
        let (extents, availability) = ([0; 1500 * 8], [0; 1500_usize.div_ceil(8)]);
        let mut registry = ShaperRegistry::default();
        assert_eq!(
            registry.register_font(1, &font, &extents, &availability, 0, 0),
            STATUS_OK
        );
        assert_eq!(registry.glyph_count(1), Some(1500));
        assert!(registry.fonts[0].shaping.program().glyph_count() > 1500);
    }

    /// A font says whether its typographic metrics are the ones to use, as HarfBuzz and browsers do.
    #[test]
    fn line_metrics_are_those_the_font_chooses() {
        let mut font = include_bytes!(
            "../../../../../benches/fixtures/fonts/source-serif-4.005/SourceSerif4-Regular.ttf"
        )
        .to_vec();
        let record = font.windows(4).position(|tag| tag == b"OS/2").unwrap();
        let os2 = u32::from_be_bytes(font[record + 8..record + 12].try_into().unwrap()) as usize;
        for (at, value) in [(68, 700i16), (70, -200), (72, 90)] {
            font[os2 + at..os2 + at + 2].copy_from_slice(&value.to_be_bytes());
        }
        let mut lines = |chosen: bool| {
            font[os2 + 63] = font[os2 + 63] & 0x7f | u8::from(chosen) << 7;
            let metrics = shaping::Font::new(&font).unwrap().metrics();
            [metrics.ascender, metrics.descender, metrics.line_gap]
        };
        assert_eq!(lines(false), [1036, -335, 0]);
        assert_eq!(lines(true), [700, -200, 90]);
    }

    #[test]
    fn dense_font_lookups_stay_exact_across_disposal_and_reuse() {
        const INTER: &[u8] =
            include_bytes!("../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
        let glyph_count = 2937usize;
        let extents_a = alloc::vec![0u8; glyph_count * 8];
        let extents_b = alloc::vec![0u8; glyph_count * 8];
        let availability = alloc::vec![0u8; glyph_count.div_ceil(8)];
        let mut registry = ShaperRegistry::default();
        assert_eq!(
            registry.register_font(9, INTER, &extents_a, &availability, 0, 0),
            STATUS_OK
        );
        assert_eq!(
            registry.register_font(3, INTER, &extents_b, &availability, 0, 0),
            STATUS_OK
        );
        // Alternating queries exercise the memo's miss path; the same handle twice
        // exercises its hit path.
        assert!(registry.font_metrics(9).is_some());
        assert!(registry.font_metrics(9).is_some());
        assert!(registry.font_metrics(3).is_some());
        assert!(registry.contains_font(9));
        // Disposal shifts the dense arrays under a warm memo; the handle re-check
        // must reject the stale index and every surviving lookup stays exact.
        assert_eq!(registry.dispose_font(3), STATUS_OK);
        assert!(registry.font_metrics(3).is_none());
        assert!(registry.font_metrics(9).is_some());
        assert_eq!(registry.glyph_count(9), Some(glyph_count as u32));
        // Re-registering a lower handle shifts index assignments again.
        assert_eq!(
            registry.register_font(2, INTER, &extents_b, &availability, 0, 0),
            STATUS_OK
        );
        assert!(registry.font_metrics(2).is_some());
        assert!(registry.font_metrics(9).is_some());
        assert_eq!(registry.font_count(), 2);
        assert_eq!(registry.dispose_font(9), STATUS_OK);
        assert_eq!(registry.dispose_font(9), STATUS_FONT_MISSING);
        assert_eq!(registry.font_count(), 1);
    }

    #[test]
    fn a_window_outside_the_text_is_refused_and_the_next_one_shapes() {
        const INTER: &[u8] =
            include_bytes!("../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
        let mut registry = ShaperRegistry::default();
        let extents = alloc::vec![0u8; 2937 * 8];
        let availability = alloc::vec![0u8; 2937_usize.div_ceil(8)];
        assert_eq!(
            registry.register_font(1, INTER, &extents, &availability, 0, 0),
            STATUS_OK
        );
        let run = ShapeRunRef {
            text_start: 0,
            text_end: 4,
            script: u32::from_be_bytes(*b"Latn"),
            language: None,
            features: &[],
            direction: 0,
            graphemes: &[0, 1, 2, 3],
        };
        let text = [0x54, 0x65, 0x78, 0x74];
        let mut shape = |item_end, context_end| {
            let range = ShapeRangeRef {
                item_start: 1,
                item_end,
                context_start: 0,
                context_end,
                edges: 0,
            };
            registry.with_shaped_range(1, &text, run, range, |lanes| Ok(lanes.clusters.clone()))
        };
        assert_eq!(shape(5, 5), Err(STATUS_INVALID_REQUEST));
        assert_eq!(shape(3, 5), Err(STATUS_INVALID_REQUEST));
        assert_eq!(shape(3, 4), Ok(alloc::vec![1, 2]));
    }

    /// Text whose neighbours lend it no script reaches the core as `Zyyy`, which a run that goes
    /// right to left turns grapheme by grapheme, marks after their base. The glyphs are those of
    /// `hb-shape --direction=rtl --script=Zyyy --no-glyph-names` 15.2.0.
    #[test]
    fn right_to_left_text_without_a_script_shapes_as_harfbuzz_does() {
        const INTER: &[u8] =
            include_bytes!("../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
        let mut registry = ShaperRegistry::default();
        let (extents, availability) = ([0; 2937 * 8], [0; 2937_usize.div_ceil(8)]);
        assert_eq!(
            registry.register_font(1, INTER, &extents, &availability, 0, 0),
            STATUS_OK
        );
        // No letters at all, and brackets whose Script_Extensions exclude Hebrew on both sides.
        type Case = (
            &'static str,
            core::ops::Range<u32>,
            &'static [(u16, u32, i32)],
        );
        let cases: [Case; 2] = [
            (
                "(\u{2192}\u{301} -",
                0..5,
                &[
                    (1459, 4, 942),
                    (1777, 3, 576),
                    (1805, 1, 1954),
                    (1770, 1, 0),
                    (1438, 0, 747),
                ],
            ),
            (
                "\u{5d0}\u{3008}\u{3001}\u{3009}\u{5d0}",
                1..4,
                &[(0, 3, 1344), (0, 2, 1344), (0, 1, 1344)],
            ),
        ];
        for (text, run, expected) in cases {
            let units: alloc::vec::Vec<u16> = text.encode_utf16().collect();
            let mut analysis = unicode::UnicodeAnalysis::default();
            analysis.analyze(&units).unwrap();
            let item = unicode::ScriptItem {
                text_start: run.start,
                text_end: run.end,
                script: unicode::COMMON_SCRIPT,
            };
            assert!(analysis.script_items().contains(&item), "{text}");
            let run = ShapeRunRef {
                text_start: run.start,
                text_end: run.end,
                script: item.script,
                language: None,
                features: &[],
                direction: 1,
                graphemes: analysis.grapheme_boundaries(),
            };
            let glyphs = registry.with_shaped_run(1, &units, run, |lanes| {
                assert!(
                    lanes
                        .x_offsets
                        .iter()
                        .chain(&lanes.y_offsets)
                        .all(|offset| *offset == 0)
                );
                Ok((0..lanes.len())
                    .map(|at| (lanes.glyphs[at], lanes.clusters[at], lanes.x_advances[at]))
                    .collect::<alloc::vec::Vec<_>>())
            });
            assert_eq!(glyphs.as_deref(), Ok(expected), "{text}");
        }
    }

    #[test]
    fn registration_rejects_invalid_payloads_and_disposes_owned_state() {
        let mut registry = ShaperRegistry::default();
        assert_eq!(
            registry.register_font(0, &[], &[], &[], 0, 0),
            STATUS_INVALID_HANDLE
        );
        assert_eq!(
            registry.register_font(1, &[], &[], &[], 0, 0),
            STATUS_INVALID_FONT
        );
        assert_eq!(registry.font_count(), 0);
        assert_eq!(registry.dispose_font(1), STATUS_FONT_MISSING);
    }
}
