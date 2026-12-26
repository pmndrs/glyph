//! Unsafe legal breaks: which the fitter classifies, how often, and how a font that flags every boundary is bounded.

use core::cell::Cell;

use super::*;
use crate::engine::{
    cluster_state::{
        CLUSTER_ALLOWED_BREAK, CLUSTER_BREAK_CORRECTION, CLUSTER_SAFE_BEFORE, ISLAND_CAP,
    },
    frame::WRAP_WORD,
    line_composition::{LineCursor, layout_next_line_integer},
};

const UNIT: i64 = 1 << 16;

/// `count` one-unit clusters whose every boundary but the last is a corrected break, in one font.
fn corrected_arena(count: usize) -> ClusterArena {
    let mut c = ClusterArena::default();
    for i in 0..count {
        c.starts.push(i as u32);
        c.ends.push(i as u32 + 1);
        c.advance_units.push(UNIT);
        c.source_runs.push(0);
        c.binding_handles.push(1);
        c.font_handles.push(1);
        c.glyph_counts.push(1);
        let last = i + 1 == count;
        c.flags.push(match (i, last) {
            (0, _) => CLUSTER_SAFE_BEFORE | CLUSTER_ALLOWED_BREAK | CLUSTER_BREAK_CORRECTION,
            (_, true) => 0,
            _ => CLUSTER_ALLOWED_BREAK | CLUSTER_BREAK_CORRECTION,
        });
    }
    c
}

/// Answers every break as a plain corrected one and counts what the fitter asks.
#[derive(Default)]
struct Counting {
    priced: usize,
}

impl BreakCorrections for Counting {
    fn left(&mut self, _: usize) -> Result<Correction, EngineError> {
        self.priced += 1;
        Ok(Correction::ZERO)
    }
    fn right(&mut self, _: usize) -> Result<Correction, EngineError> {
        self.priced += 1;
        Ok(Correction::ZERO)
    }
    fn whole_line(&mut self, _: usize, _: usize) -> Result<Option<Correction>, EngineError> {
        self.priced += 1;
        Ok(None)
    }
}

fn lines(
    clusters: &ClusterArena,
    wrap: u8,
    width: i64,
    corrections: &mut impl BreakCorrections,
) -> usize {
    let mut cursor = LineCursor::at_cluster(0);
    let mut lines = 0;
    while layout_next_line_integer(clusters, &mut cursor, Some(width), wrap, 0.0, corrections)
        .unwrap()
        .is_some()
    {
        lines += 1;
    }
    lines
}

#[test]
fn an_island_ends_a_set_number_of_clusters_from_its_boundary() {
    // One chain: a letter further away must not decide what happens at a boundary.
    let clusters = corrected_arena(10 * ISLAND_CAP);
    assert_eq!(clusters.island(1), (0, 1 + ISLAND_CAP));
    let boundary = 5 * ISLAND_CAP;
    assert_eq!(
        clusters.island(boundary),
        (boundary - ISLAND_CAP, boundary + ISLAND_CAP)
    );
}

/// Inter, registered as font 1 with empty extents: enough to shape islands for real.
fn inter() -> ShaperRegistry {
    const INTER: &[u8] =
        include_bytes!("../../../../../../../benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
    let mut registry = ShaperRegistry::default();
    let extents = vec![0u8; 2937 * 8];
    let availability = vec![0u8; 2937usize.div_ceil(8)];
    assert_eq!(
        registry.register_font(1, INTER, &extents, &availability, 0, 0),
        0
    );
    registry
}

/// `text` in font 1, a cluster per unit, a corrected break after each space.
fn text_arena(text: &[u16]) -> ClusterArena {
    let mut c = corrected_arena(text.len());
    for (i, unit) in text.iter().enumerate() {
        c.units_per_em.push(1000.0);
        c.index_at.push(i as u32);
        c.glyph_starts.push(i as u32);
        c.glyph_ids.push(0);
        c.stable_ids.push(i as u32 + 1);
        // Words break after a space, and only there.
        if *unit == 0x20 {
            c.flags[i] |= CLUSTER_SPACE | CLUSTER_HANGS;
        } else {
            c.flags[i] &= !(CLUSTER_ALLOWED_BREAK | CLUSTER_BREAK_CORRECTION);
        }
        // Only the cluster after a space is unsafe to break before, so each island is a space and its neighbour.
        if i == 0 || text[i - 1] != 0x20 {
            c.flags[i] |= CLUSTER_SAFE_BEFORE;
        }
    }
    c
}

/// Lays `clusters` out in lines `width` units wide and gives each line its edge records, as a layout does.
fn lay_out(
    clusters: &ClusterArena,
    text: &[u16],
    width: i64,
    registry: &mut ShaperRegistry,
) -> BoundaryShapeArena {
    let styles = StyleArena::default();
    let run = ShapingRun {
        text_start: 0,
        text_end: text.len() as u32,
        script: u32::from_be_bytes(*b"Latn"),
        direction: 0,
        bidi_level: 0,
        style: Default::default(),
    };
    let shaper = RefCell::new(registry);
    let mut corrections = ShapedBreakCorrections {
        shaper: &shaper,
        text,
        runs: &[run],
        styles: &styles,
        clusters,
    };
    let mut cursor = LineCursor::at_cluster(0);
    let mut out = BoundaryShapeArena::default();
    let mut next_glyph_id = 1;
    while let Some(line) = layout_next_line_integer(
        clusters,
        &mut cursor,
        Some(width * UNIT),
        WRAP_WORD,
        0.0,
        &mut corrections,
    )
    .unwrap()
    {
        let fragment = FlowFragment {
            line,
            slot_start: 0.0,
            slot_end: 0.0,
            indent: 0.0,
            flexible_end: false,
            boundary_index: NO_BOUNDARY,
            lead_index: NO_BOUNDARY,
            tail_index: NO_BOUNDARY,
        };
        corrections
            .line_edge_records(fragment, 0, (&mut out, &[]), &mut next_glyph_id)
            .unwrap();
    }
    out
}

fn shapings() -> usize {
    crate::SHAPINGS.with(Cell::get)
}

fn drawn(out: &BoundaryShapeArena) -> (Vec<u16>, Vec<u32>, Vec<i32>) {
    let s = &out.shape;
    (
        s.glyph_ids.clone(),
        s.clusters.clone(),
        s.x_advances.clone(),
    )
}

#[test]
fn a_geometry_only_relayout_shapes_no_island() {
    let text: Vec<u16> = "Reveals one grapheme at a time".encode_utf16().collect();
    let (clusters, mut registry) = (text_arena(&text), inter());
    let before = shapings();
    let first = lay_out(&clusters, &text, 14, &mut registry);
    assert!(shapings() > before, "a cold layout shapes its islands");
    assert!(!first.records.is_empty(), "the layout drew line edges");
    // The same clusters laid out again, as a width change does: pricing and edge records reuse the islands.
    let before = shapings();
    let again = lay_out(&clusters, &text, 15, &mut registry);
    assert_eq!(shapings() - before, 0, "a relayout reshaped an island");
    assert_eq!(drawn(&again), drawn(&first));
}

#[test]
fn consecutive_retries_of_overlapping_line_edges_reuse_shaping() {
    let text: Vec<u16> = "office affine".encode_utf16().collect();
    let mut clusters = text_arena(&text);
    // One shaping island makes the two edges of the trial line overlap.
    for flags in &mut clusters.flags[1..] {
        *flags &= !CLUSTER_SAFE_BEFORE;
    }
    let mut registry = inter();
    let shaper = RefCell::new(&mut registry);
    let styles = StyleArena::default();
    let runs = [ShapingRun {
        text_start: 0,
        text_end: text.len() as u32,
        script: u32::from_be_bytes(*b"Latn"),
        direction: 0,
        bidi_level: 0,
        style: Default::default(),
    }];
    let mut corrections = ShapedBreakCorrections {
        shaper: &shaper,
        text: &text,
        runs: &runs,
        styles: &styles,
        clusters: &clusters,
    };

    let before = shapings();
    let first = corrections.whole_line(2, 5).unwrap().unwrap();
    assert_eq!(shapings() - before, 1);
    assert_eq!(corrections.whole_line(2, 5).unwrap(), Some(first));
    assert_eq!(
        shapings() - before,
        1,
        "retrying the exact line must reuse its shaping"
    );

    corrections.delta((2, 5), (false, true), None).unwrap();
    assert_eq!(
        shapings() - before,
        2,
        "edge flags change the shaping context"
    );
    corrections.delta((3, 6), (false, true), None).unwrap();
    assert_eq!(
        shapings() - before,
        3,
        "a different range needs fresh shaping"
    );
}

/// The clusters ask for a virama or a joining letter only from U+0300 on. U+00AD, which joining skips, is always a
/// cluster of its own, and alone it joins nothing.
#[test]
fn no_character_below_u0300_joins_the_next_letter() {
    let beh = '\u{628}';
    let joins = |before: &str| harfrust::joins(before.chars(), core::iter::once(beh));
    let below: Vec<char> = ('\0'..'\u{300}').collect();
    assert!(below.iter().all(|c| !joins(&c.to_string())));
    let skipped: Vec<_> = below
        .iter()
        .filter(|c| joins(&format!("{beh}{c}")))
        .collect();
    assert_eq!(skipped, [&'\u{ad}']);
    assert!(joins("\u{628}\u{34f}") && joins("\u{200d}") && joins("\u{94d}"));
}
