//! HarfRust as the reference for every item tests and the layout oracle shape.

use alloc::vec::Vec;

use harfrust::font::{BuiltinFontFuncs, FontFuncs};
use pmndrs_glyph_shaper_vm::{Feature, Glyphs};
use read_fonts::FontRef;

use crate::{FlatExtents, PlanFeatureKey, PlanKey, ShapeRangeRef, ShapeRunRef, language_tags};

pub(crate) struct Reference {
    data: harfrust::ShaperData,
    plans: Vec<(PlanKey, harfrust::ShapePlan)>,
}

impl FontFuncs for FlatExtents<'_> {
    fn extents(
        &mut self,
        _builtin: &BuiltinFontFuncs,
        glyph: read_fonts::types::GlyphId,
    ) -> Option<harfrust::GlyphExtents> {
        self.extent_for_glyph(usize::try_from(glyph.to_u32()).ok()?)
    }
}

impl FlatExtents<'_> {
    pub(crate) fn extent_for_glyph(&self, glyph: usize) -> Option<harfrust::GlyphExtents> {
        let raw = self.raw_extent_for_glyph(glyph)?;
        Some(harfrust::GlyphExtents {
            x_bearing: raw.x_min,
            y_bearing: raw.y_max,
            width: raw.x_max - raw.x_min,
            height: raw.y_min - raw.y_max,
        })
    }
}

fn decode(units: &[u16], first: u32) -> Vec<(char, u32)> {
    let mut at = first;
    char::decode_utf16(units.iter().copied())
        .map(|unit| {
            let character = unit.unwrap_or(char::REPLACEMENT_CHARACTER);
            let cluster = at;
            at += character.len_utf16() as u32;
            (character, cluster)
        })
        .collect()
}

impl Reference {
    pub(crate) fn new(font: &FontRef<'_>) -> Self {
        Self {
            data: harfrust::ShaperData::new(font),
            plans: Vec::new(),
        }
    }

    /// Panics when HarfRust shapes the item to anything but `shaped`.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn check(
        &mut self,
        sfnt: &[u8],
        (records, availability): (&[u8], &[u8]),
        text: &[u16],
        run: ShapeRunRef<'_>,
        range: ShapeRangeRef,
        language: Option<&[u8]>,
        features: &[Feature],
        shaped: &Glyphs<'_>,
    ) {
        use harfrust::{BufferClusterLevel as Level, Direction, Tag};
        let font = FontRef::new(sfnt).unwrap();
        let shaper = self.data.shaper(&font).build();
        let direction =
            [Direction::LeftToRight, Direction::RightToLeft][usize::from(run.direction)];
        let script =
            harfrust::Script::from_iso15924_tag(Tag::from_be_bytes(run.script.to_be_bytes()))
                .unwrap();
        let key = PlanKey {
            direction: run.direction,
            script: run.script,
            language: language.map(<[u8]>::to_vec),
            features: features
                .iter()
                .map(|feature| PlanFeatureKey {
                    tag: u32::from_be_bytes(feature.tag.to_be_bytes()),
                    value: feature.value,
                    global: feature.start == 0 && feature.end == u32::MAX,
                })
                .collect(),
        };
        let features: Vec<_> = features
            .iter()
            .map(|feature| harfrust::Feature {
                tag: Tag::from_be_bytes(feature.tag.to_be_bytes()),
                value: feature.value,
                start: feature.start,
                end: feature.end,
            })
            .collect();
        let language = language.and_then(harfrust::Language::new);
        if !self.plans.iter().any(|(cached, _)| *cached == key) {
            let tags = language
                .as_ref()
                .map(|language| language_tags::resolve(language.as_bytes()))
                .unwrap_or_default();
            let tags: Vec<_> = tags
                .as_slice()
                .iter()
                .map(|tag| Tag::from_be_bytes(tag.to_be_bytes()))
                .collect();
            let plan = harfrust::ShapePlan::new_with_language_tags(
                &shaper,
                direction,
                Some(script),
                language.as_ref(),
                &tags,
                &features,
            );
            self.plans.push((key.clone(), plan));
        }
        let plan = &self
            .plans
            .iter()
            .find(|(cached, _)| *cached == key)
            .unwrap()
            .1;

        let (start, end) = (range.item_start as usize, range.item_end as usize);
        let mut buffer = harfrust::UnicodeBuffer::new();
        for (character, cluster) in decode(&text[start..end], range.item_start) {
            buffer.add(character, cluster);
        }
        let before = decode(&text[start.min(range.context_start as usize)..start], 0);
        let before: Vec<_> = before.iter().rev().take(5).map(|c| c.0 as u32).collect();
        let after = decode(&text[end..end.max(range.context_end as usize)], 0);
        let after: Vec<_> = after.iter().take(5).map(|c| c.0 as u32).collect();
        buffer.set_pre_context_codepoints(&before);
        buffer.set_post_context_codepoints(&after);
        buffer.set_direction(direction);
        buffer.set_script(script);
        if let Some(language) = language {
            buffer.set_language(language);
        }
        let levels = [
            Level::MonotoneGraphemes,
            Level::MonotoneCharacters,
            Level::Characters,
            Level::Graphemes,
        ];
        buffer.set_cluster_level(levels[usize::from(run.cluster_level)]);
        buffer.set_flags(harfrust::BufferFlags::from_bits(range.flags).unwrap());
        let mut extents = FlatExtents {
            records,
            availability,
        };
        let options = harfrust::ShapeOptions::new()
            .features(&features)
            .plan(Some(plan))
            .font_funcs(Some(&mut extents));
        let expected = shaper.shape(buffer, options);
        let expected_rows = expected
            .glyph_infos()
            .iter()
            .zip(expected.glyph_positions());
        let expected_rows = expected_rows.map(|(info, position)| {
            let advance = (position.x_advance, position.y_advance);
            let offset = (position.x_offset, position.y_offset);
            let flags = info.flags().to_bits();
            (info.glyph_id, info.cluster, flags, advance, offset)
        });
        let rows = shaped.infos().iter().zip(shaped.positions());
        let rows = rows.map(|(info, position)| {
            let advance = (position.x_advance, position.y_advance);
            let offset = (position.x_offset, position.y_offset);
            let flags = info.flags().to_bits();
            (info.glyph_id, info.cluster, flags, advance, offset)
        });
        assert!(
            rows.eq(expected_rows) && shaped.kern_table_flagged() == expected.kern_table_flagged(),
            "the shaper VM differs from HarfRust for units {start}..{end}",
        );
    }
}
