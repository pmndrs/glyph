use harfrust::{CharExt, decompose};
use read_fonts::{
    FontRef, TableProvider, TopLevelTable,
    collections::IntSet,
    tables::{cff::Cff, cff2::Cff2, name::NameId},
    types::{GlyphId, Tag},
};
use serde::{Deserialize, Serialize};
use skera::{DEFAULT_DROP_TABLES, Plan, SubsetFlags};
use skrifa::{GlyphNameSource, MetadataProvider};
use std::{borrow::Cow, string::String, string::ToString, vec::Vec};
use write_fonts::FontBuilder;

use crate::{
    BakeError, BakeErrorCode,
    layout_features::{LayoutFeatureSelection, ResolvedLayoutFeatures},
    postscript_outlines::{GlyphSlot, PostScriptOutlines},
    sfnt::{reject_envelope, reject_unsupported_face},
};

const MAX_UNICODE_RANGES: usize = 4_096;
const MAX_UNICODE: u32 = 0x10_ffff;
const LEGACY_KERN: Tag = Tag::new(b"kern");
const SURROGATE_START: u32 = 0xd800;
const SURROGATE_END: u32 = 0xdfff;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UnicodeRangeV0 {
    pub start: u32,
    pub end: u32,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FontSelectionV0 {
    pub format_version: u8,
    pub font_face_index: u32,
    pub unicode_ranges: Vec<UnicodeRangeV0>,
    /// `--layout-features` tokens: `*` (first only) starts from every feature, otherwise the bake starts from
    /// hb-subset's default list; `tag` or `+tag` adds, `-tag` removes. `None` keeps the default list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout_features: Option<Vec<String>>,
}

#[derive(Debug)]
pub struct PreparedFontV0 {
    pub bytes: Vec<u8>,
    pub report: PreparedFontReportV0,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedFontReportV0 {
    pub format_version: u8,
    pub source_bytes: usize,
    pub prepared_bytes: usize,
    pub font_face_index: u32,
    pub glyph_count: u32,
    pub fingerprint: String,
    /// Added layout features the source has no GSUB or GPOS feature for, sorted.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub missing_layout_features: Vec<String>,
    /// Source layout features this preparation did not keep, sorted. The core bake records them in the artifact.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub dropped_layout_features: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontInspectionV0 {
    pub format_version: u8,
    pub font_face_index: u32,
    pub glyph_count: u32,
    pub glyph_name_source: GlyphInspectionNameSource,
    pub glyphs: Vec<GlyphInspectionV0>,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum GlyphInspectionNameSource {
    Post,
    Cff,
    None,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlyphInspectionV0 {
    pub code_point: u32,
    pub glyph_id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

pub fn prepare_font(
    source: &[u8],
    selection: FontSelectionV0,
) -> Result<PreparedFontV0, BakeError> {
    let unicode_ranges = validate_selection(&selection)?;
    let feature_selection = selection
        .layout_features
        .as_deref()
        .map(LayoutFeatureSelection::parse)
        .transpose()?
        .unwrap_or_default();
    reject_envelope(source)?;
    let font = parse_font(source, selection.font_face_index)?;
    reject_unsupported_face(&font)?;
    let mut unicodes = IntSet::<u32>::empty();
    for range in unicode_ranges {
        insert_scalar_range(&mut unicodes, range);
    }
    let every_code_point = matches!(
        unicode_ranges,
        [UnicodeRangeV0 {
            start: 0,
            end: MAX_UNICODE
        }]
    );

    if !every_code_point {
        keep_what_shaping_draws(&font, &mut unicodes);
    }

    // A bake of every code point keeps the source's glyph count as well as its IDs (below): the last glyph is kept
    // explicitly, so the original source still rasterizes the prepared font glyph for glyph.
    let mut glyphs = IntSet::<GlyphId>::empty();
    if every_code_point {
        let count = font.glyph_names().num_glyphs();
        if count > 0 {
            glyphs.insert(GlyphId::new(count - 1));
        }
    }
    let mut drop_tables = DEFAULT_DROP_TABLES.iter().copied().collect::<IntSet<Tag>>();
    // The shaper knows a wrong GDEF by the lengths of these tables, which a subset changes.
    let len = |tag: &[u8; 4]| {
        font.table_data(Tag::new(tag))
            .map_or(0, |data| data.len() as u32)
    };
    if harfrust::is_gdef_blocklisted(len(b"GDEF"), len(b"GSUB"), len(b"GPOS")) {
        drop_tables.insert(Tag::new(b"GDEF"));
    }
    let mut layout_scripts = IntSet::<Tag>::empty();
    layout_scripts.invert();
    let ResolvedLayoutFeatures {
        kept: layout_features,
        missing: missing_layout_features,
        dropped: dropped_layout_features,
    } = feature_selection.resolve(&font);
    let mut name_ids = IntSet::<NameId>::empty();
    name_ids.insert_range(NameId::from(0)..=NameId::from(6));
    let mut name_languages = IntSet::<u16>::empty();
    name_languages.insert(0x0409);
    // skera has no CFF, CFF2 or legacy `kern` subsetter and leaves those tables out. A Unicode subset of a CFF or CFF2
    // font gets an outline table for the glyphs it keeps from `subset_postscript`. A legacy `kern` table is copied in
    // whole, which needs every glyph at its source ID: a subset of a kern-only font then kerns like a full bake. A bake
    // of every code point (one without `--unicodes`) keeps source glyph IDs too, so they stay the IDs `glyph glyphs`
    // reports, and copies the source outline table as it is. The cost of retaining IDs is per-glyph metadata (metrics,
    // glyph extents and raster records) for the empty IDs below the highest kept glyph.
    let postscript_outlines = [Cff::TAG, Cff2::TAG]
        .into_iter()
        .find_map(|tag| font.table_data(tag).map(|data| (tag, data.as_bytes())));
    let legacy_kern = font.table_data(LEGACY_KERN).map(|data| data.as_bytes());
    let subset = |retain_glyph_ids: bool, glyphs: &IntSet<GlyphId>| {
        // hb-subset drops the .notdef outline by default; a glyph the font lacks must still draw the font's own box.
        let mut flags = SubsetFlags::SUBSET_FLAGS_NOTDEF_OUTLINE;
        if retain_glyph_ids {
            flags |= SubsetFlags::SUBSET_FLAGS_RETAIN_GIDS;
        }
        let plan = Plan::new(
            glyphs,
            &unicodes,
            &font,
            flags,
            &drop_tables,
            &layout_scripts,
            &layout_features,
            &name_ids,
            &name_languages,
        );
        skera::subset_font(&font, &plan).map_err(|error| {
            BakeError::new(
                BakeErrorCode::SubsettingFailed,
                format!("font subsetting failed: {error}"),
            )
        })
    };
    let (subset, outlines) = match postscript_outlines {
        Some((tag, table)) if !every_code_point => {
            let (subset, table) =
                subset_postscript(tag, table, &unicodes, legacy_kern.is_some(), subset)?;
            (subset, Some((tag, Cow::Owned(table))))
        }
        _ => (
            subset(
                postscript_outlines.is_some() || legacy_kern.is_some() || every_code_point,
                &glyphs,
            )?,
            postscript_outlines.map(|(tag, table)| (tag, Cow::Borrowed(table))),
        ),
    };
    let bytes = with_tables_skera_omits(subset, outlines, legacy_kern)?;
    let prepared_font = parse_font(&bytes, 0)?;
    let glyph_count = prepared_font.glyph_names().num_glyphs();
    let report = PreparedFontReportV0 {
        format_version: 0,
        source_bytes: source.len(),
        prepared_bytes: bytes.len(),
        font_face_index: 0,
        glyph_count,
        fingerprint: pmndrs_glyph_raster_artifact::fingerprint128(
            &bytes,
            pmndrs_glyph_raster_artifact::SOURCE_FINGERPRINT_V0,
        ),
        missing_layout_features,
        dropped_layout_features,
    };
    Ok(PreparedFontV0 { bytes, report })
}

/// Adds the characters that shaping may draw for those asked for: their parts, letters put together of them, and what
/// stands in for them. It follows Unicode, not the shapers: a glyph too many does no harm, and one too few is a hole.
fn keep_what_shaping_draws(font: &FontRef<'_>, unicodes: &mut IntSet<u32>) {
    let charmap = font.charmap();
    let has = |c: &u32| charmap.map(*c).is_some();
    // A mark can go between a letter and its accent: `ê` and U+0323 make `ệ`, by way of `e`.
    let has_marks = unicodes.intersects_range(0x300..=0x36f);
    for c in unicodes.clone().iter() {
        // Letters of these scripts, from Devanagari to Khmer and beyond, are taken apart though a font has them.
        let is_split = matches!(c, 0x900..=0x1cff | 0x10000..=0x16fff);
        let mut whole = Some(c).filter(|c| is_split || has_marks || !has(c));
        while let Some((first, second)) = whole.and_then(parts) {
            // One half is of no use.
            if second != 0 && !has(&second) {
                break;
            }
            unicodes.extend([first, second].into_iter().filter(|c| *c != 0));
            whole = Some(first);
        }
        // A mark without a letter stands on a circle. Most marks have a class; these are the scripts and signs of those
        // without one, since a table of all marks would add 10 KB to the baker.
        let is_classless = is_split
            || matches!(c, 0x488..=0x489 | 0x7a6..=0x7b0 | 0x20dd..=0x20e4 | 0xa670..=0xa672 | 0xa800..=0xabff);
        if (is_classless || c.combining_class() != 0) && has(&c) {
            unicodes.insert(0x25cc);
        }
    }
    // Hangul is left out: a few jamo would bring all 11,172 syllables.
    let wholes: Vec<_> = (0..0xac00)
        .chain(0xd7a4..0x20000)
        .filter_map(|c| Some((c, parts(c).filter(|(_, second)| *second != 0)?)))
        .collect();
    let mut count = 0;
    while count != unicodes.len() {
        count = unicodes.len();
        for (whole, (first, second)) in &wholes {
            if unicodes.contains(*first) && unicodes.contains(*second) {
                unicodes.insert(*whole);
            }
        }
    }
    // Thai fonts without GSUB have shifted marks here, as Windows and the Mac had them.
    if unicodes.intersects_range(0xe01..=0xe4e) {
        unicodes.insert_range(0xf700..=0xf71a);
        unicodes.insert_range(0xf884..=0xf89e);
    }
}

/// What a character is made of, or the one that stands in for it and 0.
fn parts(c: u32) -> Option<(u32, u32)> {
    match c {
        // Sara am of Thai and Lao, and Khmer vowels: Unicode does not take them apart, shaping does.
        0xe33 | 0xeb3 => Some((c + 0x1a, c - 1)),
        0x17be | 0x17bf | 0x17c0 | 0x17c4 | 0x17c5 => Some((0x17c1, c)),
        0xa0 | 0x2002..=0x200a | 0x202f | 0x205f | 0x3000 => Some((0x20, 0)),
        0x2011 => Some((0x2010, 0)),
        _ => decompose(c),
    }
}

/// `subset` with the outline and legacy `kern` tables skera left out of it.
fn with_tables_skera_omits(
    subset: Vec<u8>,
    outlines: Option<(Tag, Cow<'_, [u8]>)>,
    legacy_kern: Option<&[u8]>,
) -> Result<Vec<u8>, BakeError> {
    if outlines.is_none() && legacy_kern.is_none() {
        return Ok(subset);
    }
    let mut builder = FontBuilder::new();
    if let Some((tag, table)) = outlines {
        builder.add_raw(tag, table);
    }
    if let Some(kern) = legacy_kern {
        builder.add_raw(LEGACY_KERN, kern);
    }
    Ok(builder.copy_missing_tables(parse_font(&subset, 0)?).build())
}

/// Subsets a CFF or CFF2 font: its other tables through `subset`, and its outline table (`table`) for the glyphs
/// those keep.
///
/// skera does not report the glyphs it kept, so they are read back from a subset that retains glyph IDs: the glyphs
/// its `cmap` and `GSUB` can produce, which are the only ones shaping can ask an outline for. A second subset then
/// renumbers the glyphs. skera numbers them in source order, so the kept glyphs in order are its glyphs; when its
/// glyph count or `cmap` disagrees with that, or a legacy `kern` table needs source IDs, the result is the subset
/// with retained IDs and the unreachable glyphs left empty.
fn subset_postscript(
    tag: Tag,
    table: &[u8],
    unicodes: &IntSet<u32>,
    retain_glyph_ids: bool,
    subset: impl Fn(bool, &IntSet<GlyphId>) -> Result<Vec<u8>, BakeError>,
) -> Result<(Vec<u8>, Vec<u8>), BakeError> {
    let outlines = PostScriptOutlines::read(table, tag == Cff2::TAG)?;
    let mut requested = IntSet::<GlyphId>::empty();
    let mut retained = subset(true, &requested)?;
    let mut kept = reachable_glyphs(&parse_font(&retained, 0)?, unicodes)?;
    // A `seac` composite draws two other glyphs that no table names.
    let accents = outlines.accent_components(kept.iter());
    if accents.iter().any(|glyph| !kept.contains(*glyph)) {
        requested.extend(accents);
        retained = subset(true, &requested)?;
        kept = reachable_glyphs(&parse_font(&retained, 0)?, unicodes)?;
        kept.union(&requested);
    }
    if !retain_glyph_ids {
        let renumbered = subset(false, &requested)?;
        if renumbers_to(
            &parse_font(&renumbered, 0)?,
            &parse_font(&retained, 0)?,
            &kept,
        ) {
            let glyphs = kept
                .iter()
                .map(|source| GlyphSlot {
                    source,
                    outline: true,
                })
                .collect::<Vec<_>>();
            return Ok((renumbered, outlines.subset(&glyphs)?));
        }
    }
    let count = glyph_count(&parse_font(&retained, 0)?)?;
    let glyphs = (0..count)
        .map(GlyphId::new)
        .map(|source| GlyphSlot {
            source,
            outline: kept.contains(source),
        })
        .collect::<Vec<_>>();
    let table = outlines.subset(&glyphs)?;
    Ok((retained, table))
}

/// Every glyph shaping the font can produce: `.notdef`, the glyphs its `cmap` maps, and the closure of those under
/// its `GSUB`, computed as skera computes the set it keeps.
fn reachable_glyphs(
    font: &FontRef<'_>,
    unicodes: &IntSet<u32>,
) -> Result<IntSet<GlyphId>, BakeError> {
    let unreadable = |error: read_fonts::ReadError| {
        BakeError::new(
            BakeErrorCode::SubsettingFailed,
            format!("font subsetting failed: the subset's layout tables cannot be read: {error}"),
        )
    };
    let mut glyphs = IntSet::<GlyphId>::empty();
    glyphs.insert(GlyphId::NOTDEF);
    glyphs.extend(font.charmap().mappings().map(|(_, glyph)| glyph));
    if let Ok(cmap) = font.cmap() {
        // Variation sequences map to glyphs the code point's own mapping does not name.
        cmap.closure_glyphs(unicodes, &mut glyphs);
    }
    if let Ok(gsub) = font.gsub() {
        let features = gsub
            .collect_features(&IntSet::all(), &IntSet::all(), &IntSet::all())
            .map_err(unreadable)?;
        let lookups = gsub.collect_lookups(&features).map_err(unreadable)?;
        gsub.closure_glyphs(&lookups, &mut glyphs)
            .map_err(unreadable)?;
    }
    Ok(glyphs)
}

/// Whether `renumbered` holds exactly `kept`, numbered in order: the glyph counts match and every code point maps to
/// the glyph that stands where its source glyph does among the kept ones.
fn renumbers_to(renumbered: &FontRef<'_>, retained: &FontRef<'_>, kept: &IntSet<GlyphId>) -> bool {
    if glyph_count(renumbered).ok().map(u64::from) != Some(kept.len()) {
        return false;
    }
    let sources = kept.iter().collect::<Vec<_>>();
    let retained = retained.charmap();
    renumbered.charmap().mappings().all(|(code_point, glyph)| {
        sources.get(glyph.to_u32() as usize).copied() == retained.map(code_point)
    })
}

fn glyph_count(font: &FontRef<'_>) -> Result<u32, BakeError> {
    font.maxp()
        .map(|maxp| u32::from(maxp.num_glyphs()))
        .map_err(|error| {
            BakeError::new(
                BakeErrorCode::InvalidTable,
                format!("failed to read maxp: {error}"),
            )
        })
}

pub fn inspect_font(source: &[u8], font_face_index: u32) -> Result<FontInspectionV0, BakeError> {
    let font = parse_font(source, font_face_index)?;
    let names = font.glyph_names();
    let glyph_name_source = match names.source() {
        GlyphNameSource::Post => GlyphInspectionNameSource::Post,
        GlyphNameSource::Cff => GlyphInspectionNameSource::Cff,
        GlyphNameSource::Synthesized => GlyphInspectionNameSource::None,
    };
    let mut glyphs = Vec::new();
    for (code_point, glyph_id) in font.charmap().mappings() {
        let name = names
            .get(glyph_id)
            .filter(|value| !value.is_synthesized())
            .map(|value| value.as_str().to_string());
        glyphs.push(GlyphInspectionV0 {
            code_point,
            glyph_id: glyph_id.to_u32(),
            name,
        });
    }
    Ok(FontInspectionV0 {
        format_version: 0,
        font_face_index,
        glyph_count: names.num_glyphs(),
        glyph_name_source,
        glyphs,
    })
}

fn parse_font(source: &[u8], font_face_index: u32) -> Result<FontRef<'_>, BakeError> {
    FontRef::from_index(source, font_face_index).map_err(|error| {
        BakeError::new(
            BakeErrorCode::InvalidFont,
            format!("failed to parse font face {font_face_index}: {error}"),
        )
    })
}

fn validate_selection(selection: &FontSelectionV0) -> Result<&[UnicodeRangeV0], BakeError> {
    if selection.format_version != 0 {
        return Err(BakeError::new(
            BakeErrorCode::InvalidSelection,
            format!(
                "unsupported font selection format version {}",
                selection.format_version
            ),
        ));
    }
    if selection.unicode_ranges.is_empty() {
        return Err(BakeError::new(
            BakeErrorCode::InvalidSelection,
            "font selection requires at least one Unicode range",
        ));
    }
    if selection.unicode_ranges.len() > MAX_UNICODE_RANGES {
        return Err(BakeError::new(
            BakeErrorCode::InvalidSelection,
            format!("font selection exceeds {MAX_UNICODE_RANGES} Unicode ranges"),
        ));
    }
    let mut previous_end = None;
    for range in &selection.unicode_ranges {
        if range.start > range.end || range.end > MAX_UNICODE {
            return Err(BakeError::new(
                BakeErrorCode::InvalidSelection,
                "Unicode ranges must be ordered inclusive values within U+10FFFF",
            ));
        }
        if previous_end.is_some_and(|end| range.start <= end) {
            return Err(BakeError::new(
                BakeErrorCode::InvalidSelection,
                "Unicode ranges must be sorted and non-overlapping",
            ));
        }
        previous_end = Some(range.end);
    }
    Ok(&selection.unicode_ranges)
}

fn insert_scalar_range(unicodes: &mut IntSet<u32>, range: &UnicodeRangeV0) {
    if range.start < SURROGATE_START {
        unicodes.insert_range(range.start..=range.end.min(SURROGATE_START - 1));
    }
    if range.end > SURROGATE_END {
        unicodes.insert_range(range.start.max(SURROGATE_END + 1)..=range.end);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const INTER: &[u8] =
        include_bytes!("../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
    const SOURCE_SERIF: &[u8] = include_bytes!(
        "../../../../../benches/fixtures/fonts/source-serif-4.005/SourceSerif4-Regular.ttf"
    );
    const DANCING_SCRIPT: &[u8] = include_bytes!(
        "../../../../../benches/fixtures/fonts/dancing-script-3.000/DancingScript-Regular.otf"
    );
    const NOTO_SANS_CJK_JP: &[u8] = include_bytes!(
        "../../../../../benches/fixtures/fonts/noto-sans-cjk-2.004/NotoSansCJKjp-Regular.otf"
    );

    fn subset(source: &[u8], ranges: &[(u32, u32)]) -> PreparedFontV0 {
        subset_with_features(source, ranges, None).expect("subset")
    }

    fn subset_with_features(
        source: &[u8],
        ranges: &[(u32, u32)],
        layout_features: Option<&[&str]>,
    ) -> Result<PreparedFontV0, BakeError> {
        prepare_font(
            source,
            FontSelectionV0 {
                format_version: 0,
                font_face_index: 0,
                layout_features: layout_features
                    .map(|tags| tags.iter().map(|tag| tag.to_string()).collect()),
                unicode_ranges: ranges
                    .iter()
                    .map(|&(start, end)| UnicodeRangeV0 { start, end })
                    .collect(),
            },
        )
    }

    use crate::postscript_outlines::tests::outline;

    fn layout_feature_tags(font: &FontRef<'_>) -> String {
        let mut tags = crate::layout_features::source_feature_tags(font)
            .iter()
            .map(|tag| tag.to_string())
            .collect::<Vec<_>>();
        tags.sort();
        tags.join(" ")
    }

    const ASCII: &[(u32, u32)] = &[(0x20, 0x7e)];
    const EVERY_CODE_POINT: &[(u32, u32)] = &[(0, MAX_UNICODE)];

    /// Each selection's features and glyph count equal `hb-subset --unicodes=20-7e` (HarfBuzz 14.4.0) with the
    /// matching `--layout-features` options, an independent subsetter run on the same input.
    #[test]
    fn ascii_selections_match_hb_subset() {
        for (name, source, tokens, features, glyphs) in [
            // `hb-subset` defaults: the common set.
            (
                "Source Serif 4",
                SOURCE_SERIF,
                None,
                "dnom frac kern liga locl numr",
                167,
            ),
            ("Inter", INTER, None, "calt dnom frac kern numr", 178),
            (
                "Inter",
                INTER,
                Some(&[][..]),
                "calt dnom frac kern numr",
                178,
            ),
            // `--layout-features+=smcp,onum`
            (
                "Source Serif 4",
                SOURCE_SERIF,
                Some(&["smcp", "+onum"][..]),
                "dnom frac kern liga locl numr onum smcp",
                224,
            ),
            // `--layout-features-=liga`
            (
                "Source Serif 4",
                SOURCE_SERIF,
                Some(&["-liga"][..]),
                "dnom frac kern locl numr",
                158,
            ),
            // `--layout-features='*'`. Source Serif's `ss01`/`ss02` are Cyrillic alternates an ASCII subset drops.
            (
                "Source Serif 4",
                SOURCE_SERIF,
                Some(&["*"][..]),
                "aalt c2sc case dnom frac kern liga lnum locl numr onum ordn pnum sinf size smcp subs sups tnum zero",
                330,
            ),
            // `--layout-features='*' --layout-features-=ss01,ss02`
            (
                "Inter",
                INTER,
                Some(&["*", "-ss01", "-ss02"][..]),
                "aalt calt case cpsp cv01 cv02 cv03 cv04 cv05 cv06 cv08 cv09 cv10 cv11 cv12 cv13 dlig dnom frac kern \
                 numr ordn pnum salt sinf ss03 ss04 ss05 ss06 ss07 subs sups tnum zero",
                484,
            ),
        ] {
            let prepared = subset_with_features(source, ASCII, tokens).expect("subset");
            let font = FontRef::new(&prepared.bytes).expect("subset font");
            assert_eq!(layout_feature_tags(&font), features, "{name} {tokens:?}");
            assert_eq!(prepared.report.glyph_count, glyphs, "{name} {tokens:?}");
        }
    }

    #[test]
    fn a_full_bake_and_a_subset_bake_keep_the_same_features() {
        // A bake without `--unicodes` prepares every code point with the same default, so for the same code points the
        // two agree. A full bake keeps source glyph IDs.
        for (name, source) in [("Source Serif 4", SOURCE_SERIF), ("Inter", INTER)] {
            let source_font = FontRef::new(source).expect("source font");
            let full = subset(source, EVERY_CODE_POINT);
            let full_font = FontRef::new(&full.bytes).expect("full font");
            let mapped = source_font
                .charmap()
                .mappings()
                .map(|(code_point, _)| (code_point, code_point))
                .collect::<Vec<_>>();
            let covered = subset(source, &mapped);
            let covered_font = FontRef::new(&covered.bytes).expect("covered font");
            assert_eq!(
                layout_feature_tags(&full_font),
                layout_feature_tags(&covered_font),
                "{name}"
            );
            assert_eq!(
                full.report.dropped_layout_features,
                covered.report.dropped_layout_features
            );
            assert_eq!(
                full_font.charmap().map('A'),
                source_font.charmap().map('A'),
                "{name} keeps glyph IDs"
            );
            assert_eq!(
                full.report.glyph_count,
                source_font.glyph_names().num_glyphs(),
                "{name} keeps the glyph count"
            );
        }
    }

    #[test]
    fn the_default_drops_discretionary_features_and_reports_them() {
        let prepared = subset(SOURCE_SERIF, EVERY_CODE_POINT);
        let font = FontRef::new(&prepared.bytes).expect("full font");
        let kept = layout_feature_tags(&font);
        for tag in ["smcp", "c2sc", "onum", "tnum", "zero", "ss01"] {
            assert!(!kept.split(' ').any(|kept| kept == tag), "{tag} dropped");
            assert!(
                prepared
                    .report
                    .dropped_layout_features
                    .iter()
                    .any(|dropped| dropped == tag),
                "{tag} reported"
            );
        }
        // `hb-subset --unicodes='*' --retain-gids` keeps the same features.
        assert_eq!(kept, "ccmp dnom frac kern liga locl mark mkmk numr");

        let every = subset_with_features(SOURCE_SERIF, EVERY_CODE_POINT, Some(&["*"]))
            .expect("every feature");
        assert!(every.report.dropped_layout_features.is_empty());
        let without = subset_with_features(SOURCE_SERIF, EVERY_CODE_POINT, Some(&["*", "-ss01"]))
            .expect("all but ss01");
        assert_eq!(without.report.dropped_layout_features, ["ss01"]);
    }

    #[test]
    fn layout_feature_selection_reports_absent_tags() {
        let prepared =
            subset_with_features(INTER, ASCII, Some(&["smcp", "ss01", "zzzz"])).expect("subset");
        assert_eq!(prepared.report.missing_layout_features, ["smcp", "zzzz"]);
    }

    /// Inter with its GPOS removed and a legacy `kern` table holding `pairs`, as a kern-only font is built.
    fn kern_only_inter(pairs: &[(char, char, i16)]) -> (Vec<u8>, Vec<(u16, u16, i16)>) {
        let source = FontRef::new(INTER).expect("Inter");
        let mut ids = pairs
            .iter()
            .map(|&(left, right, value)| {
                let id = |c| source.charmap().map(c).expect("mapped").to_u32() as u16;
                (id(left), id(right), value)
            })
            .collect::<Vec<_>>();
        ids.sort();
        let mut kern = Vec::new();
        kern.extend_from_slice(&0u16.to_be_bytes()); // version
        kern.extend_from_slice(&1u16.to_be_bytes()); // nTables
        kern.extend_from_slice(&0u16.to_be_bytes()); // subtable version
        kern.extend_from_slice(&((14 + 6 * ids.len()) as u16).to_be_bytes());
        kern.extend_from_slice(&1u16.to_be_bytes()); // horizontal, format 0
        kern.extend_from_slice(&(ids.len() as u16).to_be_bytes());
        kern.extend_from_slice(&[0, 6, 0, 0, 0, 0]); // searchRange, entrySelector, rangeShift
        for (left, right, value) in &ids {
            kern.extend_from_slice(&left.to_be_bytes());
            kern.extend_from_slice(&right.to_be_bytes());
            kern.extend_from_slice(&value.to_be_bytes());
        }
        let mut builder = FontBuilder::new();
        for record in source.table_directory().table_records() {
            let tag = record.tag();
            if tag != Tag::new(b"GPOS") {
                builder.add_raw(tag, source.table_data(tag).expect("table").as_bytes());
            }
        }
        builder.add_raw(LEGACY_KERN, kern);
        (builder.build(), ids)
    }

    /// The kerning value a legacy `kern` format 0 table gives a glyph pair.
    fn legacy_kerning(font: &FontRef<'_>, left: u16, right: u16) -> Option<i16> {
        let kern = font.table_data(LEGACY_KERN)?;
        let bytes = kern.as_bytes();
        let pairs = u16::from_be_bytes([bytes[10], bytes[11]]) as usize;
        (0..pairs).map(|index| 18 + index * 6).find_map(|at| {
            let pair = (
                u16::from_be_bytes([bytes[at], bytes[at + 1]]),
                u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]),
            );
            (pair == (left, right)).then(|| i16::from_be_bytes([bytes[at + 4], bytes[at + 5]]))
        })
    }

    #[test]
    fn a_subset_of_a_kern_only_font_kerns_like_a_full_bake() {
        let (source, pairs) = kern_only_inter(&[('A', 'V', -120), ('T', 'o', -90)]);
        for ranges in [ASCII, EVERY_CODE_POINT] {
            let prepared = subset(&source, ranges);
            let font = FontRef::new(&prepared.bytes).expect("prepared font");
            for &(left_char, right_char, _) in &[('A', 'V', 0), ('T', 'o', 0)] {
                let left = font.charmap().map(left_char).expect("mapped").to_u32() as u16;
                let right = font.charmap().map(right_char).expect("mapped").to_u32() as u16;
                let expected = pairs
                    .iter()
                    .find(|pair| (pair.0, pair.1) == (left, right))
                    .map(|pair| pair.2);
                assert!(
                    expected.is_some(),
                    "{ranges:?} keeps source glyph IDs for {left_char}{right_char}"
                );
                assert_eq!(
                    legacy_kerning(&font, left, right),
                    expected,
                    "{ranges:?} {left_char}{right_char} kerning"
                );
            }
        }
    }

    /// A font whose `calt` widens a space by glyph arithmetic that wraps past 65,536, as Noto Sans CJK's does between
    /// Korean words: the shaper's `HangulCalt.ttf` stretched to `WIDE_SPACE + 1` empty glyphs, every glyph past its
    /// own seven taking the last one's advance, with a `GSUB` of one single substitution stored as a glyph delta.
    fn wrapping_single_substitution() -> Vec<u8> {
        const HANGUL: &[u8] = include_bytes!("../../shaper/tests/fonts/HangulCalt.ttf");
        const WIDE_SPACE: u16 = 40_000;
        let source = FontRef::new(HANGUL).expect("HangulCalt");
        let table = |tag: &[u8; 4]| {
            source
                .table_data(Tag::new(tag))
                .expect("table")
                .as_bytes()
                .to_vec()
        };
        let space = source.charmap().map(' ').expect("space").to_u32() as u16;
        let glyphs = WIDE_SPACE + 1;
        let mut maxp = table(b"maxp");
        maxp[4..6].copy_from_slice(&glyphs.to_be_bytes());
        let mut hmtx = table(b"hmtx");
        // Seven glyphs with an advance each, then only the side bearings of the others.
        hmtx.resize(hmtx.len() + 2 * (usize::from(glyphs) - 7), 0);
        let gsub = [
            &[1, 0, 10, 30, 44][..],       // version, ScriptList, FeatureList, LookupList
            &[1, 0x4446, 0x4c54, 8, 4, 0], // DFLT and its default language system
            &[0, 0xffff, 1, 0],            // which has feature 0
            &[1, 0x6361, 0x6c74, 8, 0, 1, 0], // calt, which has lookup 0
            &[1, 4, 1, 0, 1, 8],           // a single substitution with one subtable
            &[1, 6, WIDE_SPACE.wrapping_sub(space)], // format 1 and its delta
            &[1, 1, space],                // coverage
        ]
        .concat()
        .iter()
        .flat_map(|value: &u16| value.to_be_bytes())
        .collect::<Vec<_>>();
        let mut builder = FontBuilder::new();
        builder.add_raw(Tag::new(b"maxp"), maxp);
        builder.add_raw(Tag::new(b"hmtx"), hmtx);
        builder.add_raw(Tag::new(b"loca"), vec![0; 2 * (usize::from(glyphs) + 1)]);
        builder.add_raw(Tag::new(b"GSUB"), gsub);
        for tag in [b"OS/2", b"cmap", b"glyf", b"head", b"hhea", b"name"] {
            builder.add_raw(Tag::new(tag), table(tag));
        }
        builder.build()
    }

    /// The clusters and advances HarfRust shapes `text` to, and the glyph each comes from.
    fn shape(font: &[u8], text: &str) -> (Vec<(u32, i32)>, Vec<u32>) {
        let font = harfrust::FontRef::new(font).expect("font");
        let mut buffer = harfrust::UnicodeBuffer::new();
        buffer.push_str(text);
        buffer.guess_segment_properties();
        let data = harfrust::ShaperData::new(&font);
        let output = data
            .shaper(&font)
            .build()
            .shape(buffer, harfrust::ShapeOptions::new());
        output
            .glyph_infos()
            .iter()
            .zip(output.glyph_positions())
            .map(|(info, position)| ((info.cluster, position.x_advance), info.glyph_id))
            .unzip()
    }

    #[test]
    fn a_prepared_font_keeps_a_substitution_whose_glyph_delta_wraps() {
        let source = wrapping_single_substitution();
        let text = "\u{ac00} \u{ac00}";
        let (placed, glyphs) = shape(&source, text);
        assert_eq!(placed, [(0, 900), (3, 800), (4, 900)]);
        assert_eq!(glyphs, [4, 40_000, 4]);
        // Every code point keeps the source's glyph IDs; a subset numbers its glyphs in source order.
        for (ranges, expected) in [
            (EVERY_CODE_POINT, [4, 40_000, 4]),
            (&[(0x20, 0x20), (0xac00, 0xac00)][..], [2, 3, 2]),
        ] {
            let prepared = subset(&source, ranges);
            assert_eq!(
                shape(&prepared.bytes, text),
                (placed.clone(), expected.to_vec()),
                "{ranges:?}"
            );
        }
    }

    #[test]
    fn inspection_reports_exact_nominal_glyph_ids() {
        let inspection = inspect_font(INTER, 0).expect("inspect Inter");
        let capital_a = inspection
            .glyphs
            .iter()
            .find(|glyph| glyph.code_point == u32::from('A'))
            .expect("A mapping");

        assert_eq!(capital_a.glyph_id, 2);
        assert_eq!(capital_a.name.as_deref(), Some("A"));
        assert!(inspection.glyph_count > 2_000);
    }

    #[test]
    fn selection_rejects_overlapping_ranges_before_font_parsing() {
        let error = prepare_font(
            &[],
            FontSelectionV0 {
                format_version: 0,
                font_face_index: 0,
                layout_features: None,
                unicode_ranges: vec![
                    UnicodeRangeV0 {
                        start: 0x20,
                        end: 0x7e,
                    },
                    UnicodeRangeV0 {
                        start: 0x7e,
                        end: 0xff,
                    },
                ],
            },
        )
        .expect_err("overlapping selection");

        assert_eq!(error.code, BakeErrorCode::InvalidSelection);
    }

    /// Source and prepared glyphs that must draw alike: every code point of `ranges` the source maps.
    fn assert_code_points_draw_alike(
        name: &str,
        source: &FontRef<'_>,
        prepared: &FontRef<'_>,
        ranges: &[(u32, u32)],
    ) {
        let mut drawn = 0;
        for code_point in ranges.iter().flat_map(|&(start, end)| start..=end) {
            let Some(glyph) = source.charmap().map(code_point) else {
                assert_eq!(
                    prepared.charmap().map(code_point),
                    None,
                    "{name} U+{code_point:04X}"
                );
                continue;
            };
            let prepared_glyph = prepared
                .charmap()
                .map(code_point)
                .unwrap_or_else(|| panic!("{name} keeps U+{code_point:04X}"));
            let commands = outline(source, glyph);
            drawn += usize::from(!commands.is_empty());
            assert_eq!(
                outline(prepared, prepared_glyph),
                commands,
                "{name} U+{code_point:04X}"
            );
        }
        assert!(drawn > 0, "{name} draws something");
    }

    #[test]
    fn a_cff_subset_holds_only_the_glyphs_its_code_points_reach() {
        // (font, ranges, glyphs, most prepared bytes). The glyph counts equal `hb-subset --unicodes=...` (HarfBuzz
        // 14.4.0) on the same input, whose files are 1,808, 31,500, 2,692 and 16,760 bytes; these are 2,608, 32,304,
        // 3,864 and 17,808, larger by the strings and Font DICTs this keeps numbered. Before the outline table was
        // subset the four prepared fonts were 75,736, 94,236, 15,981,356 and 15,969,864 bytes, with the source's
        // glyph IDs: 65,159 and 63,163 of them for the CID-keyed font.
        for (name, source, ranges, glyphs, ceiling) in [
            (
                "name-keyed DancingScript A",
                DANCING_SCRIPT,
                &[(0x41, 0x41)][..],
                2,
                3_200,
            ),
            (
                "name-keyed DancingScript ASCII",
                DANCING_SCRIPT,
                ASCII,
                112,
                39_000,
            ),
            (
                "CID-keyed NotoSansCJKjp あ",
                NOTO_SANS_CJK_JP,
                &[(0x3042, 0x3042)][..],
                3,
                4_700,
            ),
            (
                "CID-keyed NotoSansCJKjp ASCII",
                NOTO_SANS_CJK_JP,
                ASCII,
                129,
                21_500,
            ),
        ] {
            let prepared = subset(source, ranges);
            assert_eq!(prepared.report.glyph_count, glyphs, "{name}");
            assert!(
                prepared.bytes.len() <= ceiling,
                "{name}: {} bytes exceed {ceiling}",
                prepared.bytes.len()
            );
            let font = FontRef::new(&prepared.bytes).expect("subset font");
            assert_eq!(
                u32::from(font.maxp().expect("maxp").num_glyphs()),
                glyphs,
                "{name} outline and maxp glyph counts agree"
            );
            let original = FontRef::new(source).expect("source font");
            assert_code_points_draw_alike(name, &original, &font, ranges);
            // A code point outside the subset is unmapped, so text draws glyph 0, the source's own `.notdef`.
            assert_eq!(font.charmap().map('é'), None, "{name}");
            let notdef = outline(&original, GlyphId::NOTDEF);
            assert!(!notdef.is_empty(), "{name} has a .notdef outline");
            assert_eq!(outline(&font, GlyphId::NOTDEF), notdef, "{name} .notdef");
        }
    }

    #[test]
    fn a_cff_subset_keeps_the_glyphs_a_seac_composite_draws() {
        // Inter's tables around a CFF table whose Aacute is `seac` of A and acute. No table names the two
        // components for Aacute, so a subset of U+00C1 alone has to find them in the charstring.
        let inter = FontRef::new(INTER).expect("Inter");
        let glyph =
            |character: char| inter.charmap().map(character).expect("mapped").to_u32() as u16;
        let glyphs = inter.maxp().expect("maxp").num_glyphs();
        // Standard string IDs 34 and 125 are `A` and `acute`, which the standard encoding gives codes 65 and 194.
        let string_ids = (1..glyphs)
            .map(|id| match id {
                id if id == glyph('A') => 34,
                id if id == glyph('´') => 125,
                id => 1_000 + id,
            })
            .collect::<Vec<_>>();
        let mut builder = FontBuilder::new();
        builder.add_raw(
            Cff::TAG,
            crate::postscript_outlines::synthetic::cff_with_seac(&string_ids, glyph('Á'), 65, 194),
        );
        for record in inter.table_directory().table_records() {
            let tag = record.tag();
            if ![&b"glyf"[..], b"loca", b"GSUB"].contains(&&tag.to_be_bytes()[..]) {
                builder.add_raw(tag, inter.table_data(tag).expect("table").as_bytes());
            }
        }
        let source = builder.build();
        let original = FontRef::new(&source).expect("source font");
        let composite = outline(&original, GlyphId::new(u32::from(glyph('Á'))));
        assert_eq!(composite.matches('M').count(), 2, "{composite}");

        let ranges = &[(0xc1, 0xc1)];
        let prepared = subset(&source, ranges);
        let font = FontRef::new(&prepared.bytes).expect("subset font");
        // .notdef, A, acute and Aacute
        assert_eq!(prepared.report.glyph_count, 4);
        assert_code_points_draw_alike("seac", &original, &font, ranges);
    }
}
