//! The one way into the shaping core: a window of UTF-16, a plan and output lanes go in, glyphs
//! and their flags come out. The core behind it is HarfRust today, and none of its types pass
//! this file, so another core replaces this file alone.
//!
//! `Window` and `Lanes` mean what the bytecode shaper's `program::{Text, Lanes}` mean: clusters
//! are UTF-16 offsets, flags have the same bits, and right-to-left glyphs come out in visual
//! order. All text is horizontal, so no lane holds a vertical advance.

use alloc::vec::Vec;

use harfrust::{
    BufferClusterLevel, BufferFlags, Direction, Feature, FontRef, GlyphExtents, Language,
    ShapeOptions, ShapePlan, ShaperData, SimpleTextPlan, Tag, UnicodeBuffer,
    font::{BuiltinFontFuncs, FontFuncs},
};
use read_fonts::TableProvider;

use crate::cold_growth::ColdGrowth;
use crate::{
    FeatureRecord, FontInkTable, FontMetrics, STATUS_INVALID_FONT, STATUS_INVALID_REQUEST,
    STATUS_RESULT_TOO_LARGE, language_tags,
};

const MAX_CACHED_PLANS_PER_FONT: usize = 64;
const DEFAULT_BUFFER_CAPACITY: usize = 32_768;
const DEFAULT_FEATURE_CAPACITY: usize = 128;
/// Characters of surrounding text the core looks at on each side.
const CONTEXT_LIMIT: usize = 5;

/// How to shape: what a cached plan is chosen by.
#[derive(Clone, Copy)]
pub(crate) struct Plan<'a> {
    /// 0 left to right, 1 right to left.
    pub direction: u8,
    /// ISO 15924 tag.
    pub script: u32,
    /// BCP 47, ASCII lowercase.
    pub language: Option<&'a [u8]>,
    /// Their ranges are clusters.
    pub features: &'a [FeatureRecord],
}

/// What to shape.
#[derive(Clone, Copy)]
pub(crate) struct Window<'a> {
    /// An unpaired surrogate is read as U+FFFD.
    pub units: &'a [u16],
    /// The cluster of the first unit; the others count from it.
    pub first_cluster: u32,
    /// The text before and after, which letters can join; the core reads five characters of it.
    pub around: [&'a [u16]; 2],
    /// Starts text 1, ends text 2, report unsafe to concatenate 0x40, and beyond pairs 0x100.
    pub flags: u32,
}

/// One entry per glyph in each lane, in font units.
#[derive(Default)]
pub(crate) struct Lanes {
    pub glyphs: Vec<u16>,
    pub clusters: Vec<u32>,
    /// Unsafe to break 1, unsafe to concatenate 2, unsafe beyond pairs 4.
    pub flags: Vec<u8>,
    pub x_advances: Vec<i32>,
    pub x_offsets: Vec<i32>,
    pub y_offsets: Vec<i32>,
    /// `None` when no legacy kern table was consulted, else whether one of its subtables could
    /// match a glyph here, in which case every glyph is unsafe to concatenate.
    pub kern_table: Option<bool>,
}

impl Lanes {
    pub(crate) fn len(&self) -> usize {
        self.glyphs.len()
    }

    fn fill(&mut self, shaped: &harfrust::GlyphBuffer) -> Result<(), u32> {
        self.glyphs.clear();
        self.clusters.clear();
        self.flags.clear();
        self.x_advances.clear();
        self.x_offsets.clear();
        self.y_offsets.clear();
        self.kern_table = shaped.kern_table_flagged();
        let count = shaped.len();
        self.reserve(count).ok_or(STATUS_RESULT_TOO_LARGE)?;
        for (info, position) in shaped.glyph_infos().iter().zip(shaped.glyph_positions()) {
            debug_assert_eq!(position.y_advance, 0);
            self.glyphs
                .push(u16::try_from(info.glyph_id).map_err(|_| STATUS_RESULT_TOO_LARGE)?);
            self.clusters.push(info.cluster);
            self.flags.push(info.flags().to_bits() as u8);
            self.x_advances.push(position.x_advance);
            self.x_offsets.push(position.x_offset);
            self.y_offsets.push(position.y_offset);
        }
        Ok(())
    }

    /// Turns the core's clusters, the finest it has, into the graphemes that start at `starts`.
    /// A grapheme has the flags of the glyphs at its start: no line ends inside it and no text is
    /// joined there. One that starts inside a cluster has all three.
    pub(crate) fn join_graphemes(&mut self, starts: &[u32]) {
        // Clusters rise or fall steadily, so one walk from the first finds every grapheme.
        let first = self.clusters.first().copied().unwrap_or(0);
        let mut at = starts.partition_point(|start| *start <= first) - 1;
        let mut from = 0;
        while let Some(&cluster) = self.clusters.get(from) {
            while starts.get(at + 1).is_some_and(|next| *next <= cluster) {
                at += 1;
            }
            while starts[at] > cluster {
                at -= 1;
            }
            let own = starts[at]..starts.get(at + 1).copied().unwrap_or(u32::MAX);
            let glyphs = self.clusters[from..].iter();
            let to = from + glyphs.take_while(|cluster| own.contains(cluster)).count();
            let leading = (from..to).filter(|glyph| self.clusters[*glyph] == own.start);
            let flags = leading.map(|glyph| self.flags[glyph]).reduce(|a, b| a | b);
            self.clusters[from..to].fill(own.start);
            self.flags[from..to].fill(flags.unwrap_or(7));
            from = to;
        }
    }

    fn reserve(&mut self, count: usize) -> Option<()> {
        self.glyphs.try_reserve_cold(count).ok()?;
        self.clusters.try_reserve_cold(count).ok()?;
        self.flags.try_reserve_cold(count).ok()?;
        self.x_advances.try_reserve_cold(count).ok()?;
        self.x_offsets.try_reserve_cold(count).ok()?;
        self.y_offsets.try_reserve_cold(count).ok()
    }
}

/// The glyph count and vertical metrics of a font's bytes; decoration metrics are zero, the host
/// supplies them.
pub(crate) fn read_font(bytes: &[u8]) -> Option<(usize, FontMetrics)> {
    let font = FontRef::new(bytes).ok()?;
    let glyphs = usize::from(font.maxp().ok()?.num_glyphs());
    let (head, hhea, os2) = (font.head().ok()?, font.hhea().ok()?, font.os2().ok());
    let units_per_em = head.units_per_em();
    let authored = |height: Option<i16>| {
        height
            .and_then(|height| u16::try_from(height).ok())
            .filter(|height| *height != 0)
    };
    let cap_height = authored(os2.as_ref().and_then(|table| table.s_cap_height()));
    let x_height = authored(os2.as_ref().and_then(|table| table.sx_height()));
    let fallback_cap_height =
        u16::try_from((u32::from(units_per_em) * 66 + 50) / 100).unwrap_or(u16::MAX);
    let metrics = FontMetrics {
        units_per_em,
        ascender: hhea.ascender().to_i16(),
        cap_height: cap_height.unwrap_or(fallback_cap_height),
        x_height: x_height.unwrap_or(units_per_em / 2),
        height_fallbacks: u8::from(cap_height.is_none()) | (u8::from(x_height.is_none()) << 1),
        descender: hhea.descender().to_i16(),
        line_gap: hhea.line_gap().to_i16(),
        underline_position: 0,
        underline_thickness: 0,
        strikeout_position: 0,
        strikeout_size: 0,
    };
    Some((glyphs, metrics))
}

/// A font as the core holds it, with the plans made for it.
pub(crate) struct Font {
    bytes: Vec<u8>,
    data: ShaperData,
    plans: Vec<CachedPlan>,
}

impl Font {
    pub(crate) fn new(bytes: &[u8]) -> Option<Self> {
        let data = ShaperData::new(&FontRef::new(bytes).ok()?);
        Some(Self {
            bytes: bytes.to_vec(),
            data,
            plans: Vec::new(),
        })
    }

    /// What it was made from.
    pub(crate) fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    pub(crate) fn plan_count(&self) -> usize {
        self.plans.len()
    }
}

/// The core's reusable buffers.
pub(crate) struct Core {
    buffer: Option<UnicodeBuffer>,
    context: Vec<u32>,
    features: Vec<Feature>,
}

impl Default for Core {
    fn default() -> Self {
        Self {
            buffer: Some(UnicodeBuffer::new()),
            context: Vec::new(),
            features: Vec::new(),
        }
    }
}

impl Core {
    pub(crate) fn initialize(&mut self) -> Result<(), u32> {
        let Some(buffer) = self.buffer.as_mut() else {
            return Err(STATUS_INVALID_REQUEST);
        };
        if !buffer.reserve(DEFAULT_BUFFER_CAPACITY) {
            return Err(STATUS_RESULT_TOO_LARGE);
        }
        self.context
            .try_reserve_exact_cold(CONTEXT_LIMIT.saturating_sub(self.context.len()))
            .map_err(|_| STATUS_RESULT_TOO_LARGE)?;
        self.features
            .try_reserve_exact_cold(DEFAULT_FEATURE_CAPACITY)
            .map_err(|_| STATUS_RESULT_TOO_LARGE)
    }

    /// Replaces the lanes' contents with the window's glyphs. `ink` places marks the font has no
    /// anchors for.
    pub(crate) fn shape(
        &mut self,
        font: &mut Font,
        ink: FontInkTable<'_>,
        plan: Plan<'_>,
        window: Window<'_>,
        lanes: &mut Lanes,
    ) -> Result<(), u32> {
        let (shaped, simple) = self.run(font, ink, plan, window, SimpleText::Allowed)?;
        #[cfg(test)]
        if simple {
            crate::engine::work_attribution::record(|work| {
                work.simple_text_calls += 1;
                work.simple_text_utf16_units += window.units.len();
            });
        }
        // Tests and the layout oracle shape every accepted item a second time with HarfRust and
        // require the same glyphs, so each run they make proves the simple path on its inputs.
        #[cfg(any(test, feature = "oracle"))]
        if simple {
            self.buffer = Some(UnicodeBuffer::new());
            let (reference, _) = self.run(font, ink, plan, window, SimpleText::Refused)?;
            assert!(
                same_glyphs(&shaped, &reference),
                "simple-text shaping differs from HarfRust for units {}..{}",
                window.first_cluster,
                window.first_cluster as usize + window.units.len(),
            );
        }
        #[cfg(not(any(test, feature = "oracle")))]
        let _ = simple;
        let filled = lanes.fill(&shaped);
        self.buffer = Some(shaped.clear());
        filled
    }

    /// Shapes one window, and says whether the simple-text path produced it without HarfRust.
    fn run(
        &mut self,
        font: &mut Font,
        ink: FontInkTable<'_>,
        plan: Plan<'_>,
        window: Window<'_>,
        simple_text: SimpleText,
    ) -> Result<(harfrust::GlyphBuffer, bool), u32> {
        let mut buffer = self.buffer.take().ok_or(STATUS_INVALID_REQUEST)?;
        if let Err(status) = self.prepare(font, plan, window, &mut buffer) {
            self.buffer = Some(buffer);
            return Err(status);
        }
        let (Ok(font_ref), Some(cached)) = (FontRef::new(&font.bytes), font.plans.last_mut())
        else {
            self.buffer = Some(buffer);
            return Err(STATUS_INVALID_FONT);
        };
        let shaper = font.data.shaper(&font_ref).build();
        if simple_text == SimpleText::Allowed
            && let Some(simple) = cached.simple.as_mut()
        {
            match simple.shape(&shaper, &cached.plan, buffer) {
                Ok(shaped) => return Ok((shaped, true)),
                Err(unshaped) => buffer = unshaped,
            }
        }
        // The reference shaping that verifies a simple item is not work the product does.
        #[cfg(test)]
        if simple_text == SimpleText::Allowed {
            crate::engine::work_attribution::record(|work| {
                work.harfrust_calls += 1;
                work.harfrust_utf16_units += window.units.len();
            });
        }
        let mut extents = Extents(ink);
        let options = ShapeOptions::new()
            .features(&self.features)
            .plan(Some(&cached.plan))
            .font_funcs(Some(&mut extents));
        Ok((shaper.shape(buffer, options), false))
    }

    /// Makes the plan the font's last one and fills the buffer.
    fn prepare(
        &mut self,
        font: &mut Font,
        plan: Plan<'_>,
        window: Window<'_>,
        buffer: &mut UnicodeBuffer,
    ) -> Result<(), u32> {
        let direction = match plan.direction {
            0 => Direction::LeftToRight,
            1 => Direction::RightToLeft,
            _ => return Err(STATUS_INVALID_REQUEST),
        };
        let script =
            harfrust::Script::from_iso15924_tag(Tag::from_be_bytes(plan.script.to_be_bytes()))
                .ok_or(STATUS_INVALID_REQUEST)?;
        let language = plan
            .language
            .map(|value| parse_language(value).ok_or(STATUS_INVALID_REQUEST))
            .transpose()?;
        let features = &mut self.features;
        shape_features(plan, window, features)?;
        if let Some(index) = font
            .plans
            .iter()
            .position(|cached| plan_key_matches(&cached.key, plan, language.as_ref(), features))
        {
            let cached = font.plans.remove(index);
            font.plans.push(cached);
        } else {
            let font_ref = FontRef::new(&font.bytes).map_err(|_| STATUS_INVALID_FONT)?;
            let shaper = font.data.shaper(&font_ref).build();
            let tags = language
                .as_ref()
                .map(|language| language_tags::resolve(language.as_bytes()))
                .unwrap_or_default();
            let mut language_tags = [Tag::default(); 3];
            for (tag, value) in language_tags.iter_mut().zip(tags.as_slice()) {
                *tag = Tag::from_u32(*value);
            }
            let shape_plan = ShapePlan::new_with_language_tags(
                &shaper,
                direction,
                Some(script),
                language.as_ref(),
                &language_tags[..tags.as_slice().len()],
                features,
            );
            if font.plans.len() == MAX_CACHED_PLANS_PER_FONT {
                font.plans.remove(0);
            }
            let key = PlanKey {
                direction: plan.direction,
                script: plan.script,
                language: language.as_ref().map(|value| value.as_bytes().to_vec()),
                features: features
                    .iter()
                    .map(|feature| PlanFeatureKey {
                        tag: u32::from_be_bytes(feature.tag.to_be_bytes()),
                        value: feature.value,
                        global: feature.start == 0 && feature.end == u32::MAX,
                    })
                    .collect(),
            };
            let simple = SimpleTextPlan::new(&shaper, &shape_plan);
            font.plans.push(CachedPlan {
                key,
                plan: shape_plan,
                simple,
            });
        }

        buffer.clear();
        let mut at = 0;
        while at < window.units.len() {
            let (character, consumed) = decode_scalar(window.units, at);
            buffer.add(character, window.first_cluster + at as u32);
            at += consumed;
        }
        let [before, after] = window.around;
        if !before.is_empty() {
            decode_context(before, Side::Before, &mut self.context)?;
            buffer.set_pre_context_codepoints(&self.context);
        }
        if !after.is_empty() {
            decode_context(after, Side::After, &mut self.context)?;
            buffer.set_post_context_codepoints(&self.context);
        }
        buffer.set_direction(direction);
        buffer.set_script(script);
        if let Some(language) = language {
            buffer.set_language(language);
        }
        buffer.set_cluster_level(BufferClusterLevel::MonotoneCharacters);
        buffer.set_flags(BufferFlags::from_bits(window.flags).ok_or(STATUS_INVALID_REQUEST)?);
        Ok(())
    }
}

struct CachedPlan {
    key: PlanKey,
    plan: ShapePlan,
    /// The characters this plan shapes to their nominal glyphs whatever surrounds them, derived
    /// once with the plan; `None` when the plan runs a stage that view does not model.
    simple: Option<SimpleTextPlan>,
}

#[derive(Clone, PartialEq, Eq)]
struct PlanKey {
    direction: u8,
    script: u32,
    language: Option<Vec<u8>>,
    features: Vec<PlanFeatureKey>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct PlanFeatureKey {
    tag: u32,
    value: u32,
    global: bool,
}

/// Whether an item may take the simple-text path. The reference shaping that verifies it may not.
#[derive(Clone, Copy, PartialEq, Eq)]
enum SimpleText {
    Allowed,
    #[cfg(any(test, feature = "oracle"))]
    Refused,
}

/// Every column the engine reads from a shaped item.
#[cfg(any(test, feature = "oracle"))]
fn same_glyphs(left: &harfrust::GlyphBuffer, right: &harfrust::GlyphBuffer) -> bool {
    let rows = |buffer: &harfrust::GlyphBuffer| {
        buffer
            .glyph_infos()
            .iter()
            .zip(buffer.glyph_positions())
            .map(|(info, position)| {
                (
                    info.glyph_id,
                    info.cluster,
                    info.flags().to_bits(),
                    position.x_advance,
                    position.y_advance,
                    position.x_offset,
                    position.y_offset,
                )
            })
            .collect::<Vec<_>>()
    };
    rows(left) == rows(right)
}

fn plan_key_matches(
    key: &PlanKey,
    plan: Plan<'_>,
    language: Option<&Language>,
    features: &[Feature],
) -> bool {
    key.direction == plan.direction
        && key.script == plan.script
        && key.language.as_deref() == language.map(Language::as_bytes)
        && key.features.len() == features.len()
        && key.features.iter().zip(features).all(|(cached, feature)| {
            cached.tag == u32::from_be_bytes(feature.tag.to_be_bytes())
                && cached.value == feature.value
                && cached.global == (feature.start == 0 && feature.end == u32::MAX)
        })
}

fn shape_features(
    plan: Plan<'_>,
    window: Window<'_>,
    output: &mut Vec<Feature>,
) -> Result<(), u32> {
    output.clear();
    output
        .try_reserve_cold(plan.features.len())
        .map_err(|_| STATUS_RESULT_TOO_LARGE)?;
    let start = window.first_cluster;
    let end = start + window.units.len() as u32;
    output.extend(plan.features.iter().map(|feature| {
        let global = feature.start <= start && feature.end >= end;
        Feature {
            tag: Tag::from_be_bytes(feature.tag.to_be_bytes()),
            value: feature.value,
            start: if global { 0 } else { feature.start },
            end: if global { u32::MAX } else { feature.end },
        }
    }));
    Ok(())
}

/// Baked ink boxes as HarfRust asks for them.
struct Extents<'a>(FontInkTable<'a>);

impl Extents<'_> {
    fn of(&self, glyph: u32) -> Option<GlyphExtents> {
        let ink = self.0.extents(glyph)?;
        Some(GlyphExtents {
            x_bearing: ink.x_min,
            y_bearing: ink.y_max,
            width: ink.x_max - ink.x_min,
            height: ink.y_min - ink.y_max,
        })
    }
}

impl FontFuncs for Extents<'_> {
    fn extents(
        &mut self,
        _builtin: &BuiltinFontFuncs,
        glyph: read_fonts::types::GlyphId,
    ) -> Option<GlyphExtents> {
        self.of(glyph.to_u32())
    }
}

#[derive(Clone, Copy, Debug)]
enum Side {
    Before,
    After,
}

/// The characters nearest the window, nearest first.
fn decode_context(units: &[u16], side: Side, decoded: &mut Vec<u32>) -> Result<(), u32> {
    decoded.clear();
    decoded
        .try_reserve_exact_cold(CONTEXT_LIMIT.min(units.len()))
        .map_err(|_| STATUS_RESULT_TOO_LARGE)?;
    let mut start = 0;
    if matches!(side, Side::Before) {
        start = units.len();
        let mut count = 0;
        while start > 0 && count < CONTEXT_LIMIT {
            let last = start - 1;
            start -= if (0xdc00..=0xdfff).contains(&units[last])
                && last > 0
                && (0xd800..=0xdbff).contains(&units[last - 1])
            {
                2
            } else {
                1
            };
            count += 1;
        }
    }
    while start < units.len() && decoded.len() < CONTEXT_LIMIT {
        let (character, consumed) = decode_scalar(units, start);
        decoded.push(character as u32);
        start += consumed;
    }
    if matches!(side, Side::Before) {
        decoded.reverse();
    }
    Ok(())
}

fn decode_scalar(units: &[u16], index: usize) -> (char, usize) {
    let first = units[index];
    if (0xd800..=0xdbff).contains(&first)
        && let Some(second) = units.get(index + 1).copied()
        && (0xdc00..=0xdfff).contains(&second)
    {
        let scalar = 0x1_0000 + (((first as u32 - 0xd800) << 10) | (second as u32 - 0xdc00));
        return (
            char::from_u32(scalar).unwrap_or(char::REPLACEMENT_CHARACTER),
            2,
        );
    }
    (
        char::from_u32(first as u32).unwrap_or(char::REPLACEMENT_CHARACTER),
        1,
    )
}

fn parse_language(bytes: &[u8]) -> Option<Language> {
    if crate::valid_language_bytes(bytes) {
        Language::new(bytes)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn context_decoder_matches_utf16_and_caps_both_directions_at_five_scalars() {
        fn assert_contexts_match(text: &[u16]) {
            for start in 0..=text.len() {
                for end in start..=text.len() {
                    let units = &text[start..end];
                    let expected = core::char::decode_utf16(units.iter().copied())
                        .map(|decoded| decoded.unwrap_or(char::REPLACEMENT_CHARACTER) as u32)
                        .collect::<Vec<_>>();
                    for direction in [Side::Before, Side::After] {
                        let mut expected = expected.clone();
                        match direction {
                            Side::Before => expected.reverse(),
                            Side::After => {}
                        }
                        expected.truncate(CONTEXT_LIMIT);
                        let mut decoded = Vec::new();
                        decode_context(units, direction, &mut decoded).unwrap();
                        assert_eq!(
                            decoded, expected,
                            "text={text:?}, range={start}..{end}, direction={direction:?}"
                        );
                    }
                }
            }
        }

        let alphabet = [0x0041, 0xd83d, 0xde00];
        for length in 0usize..=6 {
            for encoded in 0..alphabet.len().pow(length as u32) {
                let mut value = encoded;
                let mut text = Vec::with_capacity(length);
                for _ in 0..length {
                    text.push(alphabet[value % alphabet.len()]);
                    value /= alphabet.len();
                }
                assert_contexts_match(&text);
            }
        }

        let mut long = alloc::vec![0x0041; 128];
        long.extend([0xd83d, 0xde00]);
        let mut decoded = Vec::new();
        decode_context(&long, Side::Before, &mut decoded).unwrap();
        assert_eq!(decoded, [0x1f600, 0x41, 0x41, 0x41, 0x41]);
        assert_eq!(decoded.len(), CONTEXT_LIMIT);

        decode_context(&long, Side::After, &mut decoded).unwrap();
        assert_eq!(decoded, [0x41_u32; CONTEXT_LIMIT]);
        assert_eq!(decoded.len(), CONTEXT_LIMIT);
    }

    #[test]
    fn languages_preserve_canonical_cjk_tags_and_reject_malformed_bytes() {
        for language in [b"zh-hans".as_slice(), b"zh-hant", b"ja", b"ko"] {
            let parsed = parse_language(language).expect("canonical language tag");
            assert_eq!(parsed.as_bytes(), language);
        }

        for language in [
            b"".as_slice(),
            b"x",
            b"en-",
            b"en--us",
            b"en_us",
            b"en\0us",
            b"en\nus",
            b"123",
            b"englishish",
            &[0xff],
        ] {
            assert!(parse_language(language).is_none(), "accepted {language:?}");
        }

        let excessive = alloc::vec![b'a'; u16::MAX as usize + 1];
        assert!(parse_language(&excessive).is_none());
    }

    #[test]
    fn flat_extents_preserve_the_baked_coordinate_contract() {
        let records = [
            0, 0, 0, 0, 0, 0, 0, 0, // absent glyph 0
            0xf6, 0xff, 0xec, 0xff, 0x1e, 0x00, 0x28, 0x00, // -10,-20,30,40
        ];
        let extents = Extents(FontInkTable {
            records: &records,
            availability: &[0b10],
        });
        assert!(extents.of(0).is_none());
        let present = extents.of(1).unwrap();
        assert_eq!(present.x_bearing, -10);
        assert_eq!(present.y_bearing, 40);
        assert_eq!(present.width, 40);
        assert_eq!(present.height, -60);
    }
}
