//! What a baked file shapes against HarfBuzz 15.2.0 with the original font, over the characters the bake keeps.
//!
//! The compiler's own tests compile original fonts. A bake compiles what the subsetter leaves of one, so what the
//! subsetter loses shows only here. The requests and results are the frozen ones, which need no library.

#![cfg(feature = "subsetting")]

use std::collections::{BTreeMap, BTreeSet};

use pmndrs_glyph_font_baker::{
    BakeDescriptorV0, FontSelectionV0, UnicodeRangeV0, bake_font, prepare_font,
};
use pmndrs_glyph_harfbuzz_oracle::{Glyph, Request, compare, frozen};
use pmndrs_glyph_shaper_vm::program::{self, Direction, Feature, Plan, Program, Run, Text};

/// The program of the file the Node bake writes: the prepared font goes through the core bake. A whole font is baked
/// with every feature, a subset with the usual ones.
fn bake(source: &[u8], kept: Option<&BTreeSet<u32>>) -> (Program, Vec<String>) {
    let range = |(start, end)| UnicodeRangeV0 { start, end };
    let (unicode_ranges, layout_features) = match kept {
        None => (vec![range((0, 0x10_ffff))], Some(vec!["*".into()])),
        Some(kept) => (kept.iter().map(|&c| range((c, c))).collect(), None),
    };
    let selection = FontSelectionV0 {
        format_version: 0,
        font_face_index: 0,
        unicode_ranges,
        layout_features,
    };
    let prepared = prepare_font(source, selection).expect("prepared font");
    let baked = bake_font(&prepared.bytes, BakeDescriptorV0::new(0)).expect("baked font");
    let file = &baked.artifacts[0].bytes;
    let json = 20 + u32::from_le_bytes(file[12..16].try_into().unwrap()) as usize;
    let document: serde_json::Value = serde_json::from_slice(&file[20..json]).expect("GLB JSON");
    let length = document["bufferViews"][0]["byteLength"].as_u64().unwrap() as usize;
    let program = Program::new(&file[json + 8..][..length]).expect("baked program");
    (program, prepared.report.dropped_layout_features)
}

/// `None` for a script the file has no steps for.
fn shape(program: &Program, r: &Request) -> Option<Vec<Glyph>> {
    let directions = [
        Direction::LeftToRight,
        Direction::RightToLeft,
        Direction::TopToBottom,
        Direction::BottomToTop,
    ];
    let whole = |f: &pmndrs_glyph_harfbuzz_oracle::Feature| (f.start, f.end) == (0, u32::MAX);
    let features: Vec<_> = r
        .features
        .iter()
        .map(|f| Feature {
            tag: u32::from_be_bytes(f.tag),
            value: f.value,
            is_whole: whole(f),
        })
        .collect();
    let ranges: Vec<_> = r
        .features
        .iter()
        .filter(|f| !whole(f))
        .map(|f| f.start..f.end)
        .collect();
    // The frozen requests name an OpenType language system by its number.
    let language = r.language.as_ref().map(|l| {
        let number = l.strip_prefix("x-hbot-").expect("a language system");
        u32::from_str_radix(number, 16).expect("a language system")
    });
    let plan = Plan::new(
        program,
        directions[usize::from(r.direction)],
        u32::from_be_bytes(r.script),
        language.as_slice(),
        &features,
    )?;
    let text = Text {
        units: [&r.text[r.item.clone()], &[]],
        first_cluster: r.item.start as u32,
        starts: &[],
        around: [&r.text[..r.item.start], &r.text[r.item.end..]],
        ranges: &ranges,
        flags: r.flags,
        level: r.level,
    };
    let mut run = Run::default();
    program::shape(program, &plan, &text, &mut run).expect("shapes");
    let glyphs = run.glyphs().iter().zip(run.positions());
    Some(
        glyphs
            .map(|(glyph, position)| Glyph {
                id: u32::from(glyph.glyph()),
                cluster: glyph.cluster,
                flags: u32::from(glyph.flags()),
                advance: (position.x_advance, position.y_advance),
                offset: (position.x_offset, position.y_offset),
            })
            .collect(),
    )
}

fn characters(r: &Request) -> impl Iterator<Item = u32> + '_ {
    char::decode_utf16(r.text.iter().copied()).filter_map(|c| Some(c.ok()? as u32))
}

/// Compares every request that the kept characters and features can ask, and says what differs.
fn check(font: &frozen::Frozen, kept: Option<&BTreeSet<u32>>, report: &mut Vec<String>) {
    let (program, dropped) = bake(&font.data, kept);
    // A subset numbers its glyphs anew, in their old order. Each has to stand for one glyph of the original.
    let mut original = BTreeMap::<u32, u32>::new();
    let (mut compared, mut left_out, mut wrong) = (0, 0, Vec::new());
    for (r, expected) in &font.cases {
        // A character the font lacks is not kept. Files leave marks unplaced on the glyph that stands for it.
        let is_kept = expected.iter().all(|g| g.id != 0)
            && characters(r).all(|c| kept.is_none_or(|kept| kept.contains(&c)))
            && !r.features.iter().any(|f| {
                let tag = f.tag.trim_ascii_end();
                dropped.iter().any(|d| d.trim_end().as_bytes() == tag)
            });
        let Some(mut actual) = is_kept.then(|| shape(&program, r)).flatten() else {
            left_out += 1;
            continue;
        };
        compared += 1;
        for (a, e) in actual.iter_mut().zip(expected) {
            if kept.is_some() {
                a.id = *original.entry(a.id).or_insert(e.id);
                // What HarfBuzz marks for a rule that no kept character reaches is safe here.
                a.flags |= e.flags;
            }
        }
        if let Err(error) = compare(expected, &actual) {
            wrong.push(format!("{}\n    {error}", r.to_json()));
        }
    }
    let name = font.font.rsplit('/').next().unwrap();
    let what = if kept.is_some() { "subset" } else { "whole" };
    println!(
        "{name}, {what}: {compared} compared, {left_out} left out, {} differ",
        wrong.len()
    );
    assert_ne!(compared, 0, "{name}, {what}");
    if !original.is_empty() && !original.values().is_sorted_by(|a, b| a < b) {
        wrong.push("a glyph stands for two, or out of order".into());
    }
    if let Some(first) = wrong.first() {
        report.push(format!(
            "{name}, {what}: {} of {compared} differ, first\n  {first}",
            wrong.len()
        ));
    }
}

#[test]
fn baked_files_shape_as_harfbuzz_does_with_the_original_font() {
    let mut report = Vec::new();
    for font in frozen::all().expect("frozen results") {
        check(&font, None, &mut report);
        // The characters of every other request, but for spaces as wide as a digit or a point that may not be kept,
        // and with the two that shaping composes from others: without them it would rightly show the parts.
        let kept = font.cases.iter().step_by(2);
        let kept = kept.flat_map(|(r, _)| characters(r));
        let kept = kept.filter(|c| ![0x2007, 0x2008].contains(c));
        let kept = kept.chain(['í', '큐'].map(u32::from)).collect();
        check(&font, Some(&kept), &mut report);
    }
    assert!(report.is_empty(), "{}", report.join("\n"));
}
