//! Word wrap in words wider than their line: the work, and that what a cursor remembers of the word changes nothing.

use super::*;

/// Spaces that hold a word together, letters narrower than nothing and corrected boundaries, in words of up to `longest`
/// clusters.
fn words(seed: u64, target: usize, longest: u64) -> ClusterArena {
    let mut random = Lcg(seed);
    let (mut advances, mut flags) = (vec![], vec![]);
    while advances.len() < target {
        for _ in 0..1 + random.below(longest) {
            let narrow = random.below(12) == 0;
            let units = if narrow {
                -(random.below(9 * 65_536) as i64)
            } else {
                random.below(9 * 65_536) as i64
            };
            advances.push(units as f64 * UNIT);
            let kinds = [
                CLUSTER_SAFE_BEFORE,
                CLUSTER_SAFE_BEFORE,
                0,
                CLUSTER_BREAK_CORRECTION,
                CLUSTER_SAFE_BEFORE | CLUSTER_SPACE,
            ];
            flags.push(kinds[random.below(5) as usize]);
        }
        match random.below(6) {
            0 => *flags.last_mut().unwrap() |= CLUSTER_ALLOWED_BREAK,
            1 => *flags.last_mut().unwrap() |= CLUSTER_ALLOWED_BREAK | CLUSTER_BREAK_CORRECTION,
            2 => {
                advances.push(0.0);
                flags.push(CLUSTER_HARD_BREAK);
            }
            _ => {
                for _ in 0..1 + random.below(3) {
                    advances.push(3.0);
                    flags.push(SPACE);
                }
                *flags.last_mut().unwrap() |= CLUSTER_ALLOWED_BREAK;
            }
        }
    }
    make_quantized_clusters(&advances, &flags)
}

/// A price for every boundary, some of them of whole lines, and signs the font joins.
struct Priced(u64);

impl Priced {
    fn at(&self, boundary: usize, side: u64) -> Correction {
        let mut random = Lcg(self.0 ^ ((boundary as u64) << 8) ^ side);
        random.next();
        units(random.signed(12 * 65_536), random.signed(65_536))
    }
}

impl BreakCorrections for Priced {
    fn left(&mut self, boundary: usize) -> Result<Correction, EngineError> {
        Ok(self.at(boundary, 0))
    }
    fn right(&mut self, boundary: usize) -> Result<Correction, EngineError> {
        Ok(self.at(boundary, 1))
    }
    fn whole_line(&mut self, start: usize, end: usize) -> Result<Option<Correction>, EngineError> {
        Ok((end - start < 4).then(|| self.at(end, 2 + start as u64)))
    }
    fn joined(&mut self, boundary: usize) -> Result<bool, EngineError> {
        Ok(boundary.is_multiple_of(5))
    }
}

/// Without the sparse index, and without the chunk summaries either, as short, dense and very wide texts fit.
fn kernels(clusters: ClusterArena) -> [ClusterArena; 3] {
    let without = |chunks: bool| {
        let mut plain = make_quantized_clusters(&clusters.advances, &clusters.flags);
        plain.word_breaks.clear();
        if !chunks {
            plain.chunk_flags_or.clear();
        }
        plain
    };
    let (chunked, scalar) = (without(true), without(false));
    [clusters, chunked, scalar]
}

fn scanned() -> usize {
    SCANNED.with(core::cell::Cell::get)
}

#[test]
fn a_long_word_is_read_once_however_many_lines_it_breaks_into() {
    let count = 40 * 64;
    let (mut advances, mut flags) = (vec![9.0; count], vec![CLUSTER_SAFE_BEFORE; count]);
    // Letters narrower than nothing far down the word do not make a line read on to them.
    (advances[count - 9], advances[count - 200]) = (-1.0, -2.0);
    flags[count - 70] |= CLUSTER_SPACE;
    for clusters in kernels(make_quantized_clusters(&advances, &flags)) {
        for repeats in [false, true] {
            let mut cursor = LineCursor::default();
            let before = scanned();
            let mut lines = 0;
            while !cursor.is_complete(count) {
                let start = cursor;
                let line = layout_next_line_integer(
                    &clusters,
                    &mut cursor,
                    Some(30 * 65_536),
                    WRAP_WORD,
                    0.0,
                    &mut NoCorrections,
                )
                .unwrap()
                .unwrap();
                // Every other line stands in a flow of another width already.
                if repeats && lines % 2 == 1 {
                    cursor = start;
                    repeat_line(&clusters, &mut cursor, &line, &mut NoCorrections).unwrap();
                }
                lines += 1;
            }
            assert!(lines > count / 4);
            let read = scanned() - before;
            assert!(
                read < 3 * count,
                "{lines} lines read {read} of {count} clusters"
            );
        }
    }
}

#[test]
fn a_line_inside_a_word_is_the_line_a_fresh_cursor_fits() {
    let mut inside = 0;
    for seed in 0..60 {
        for clusters in kernels(words(seed, 400, [6, 40, 300][seed as usize % 3])) {
            let mut random = Lcg(seed ^ 77);
            let mut prices = Priced(seed);
            let mut cursor = LineCursor::default();
            let facts = ClusterLineFacts::from(&clusters);
            while !cursor.is_complete(clusters.starts.len()) && !cursor.trailing_empty {
                let mut fresh = LineCursor {
                    start_correction: cursor.start_correction,
                    ..LineCursor::at_cluster(cursor.cluster())
                };
                let width = Some(random.below(60 * 65_536) as i64);
                let shrink = [0.0, 0.3][random.below(2) as usize];
                let start = cursor;
                let mut fit = |cursor: &mut LineCursor| {
                    layout_next_line_witnessed(
                        &facts,
                        cursor,
                        width,
                        WRAP_WORD,
                        shrink,
                        &mut prices,
                    )
                    .unwrap()
                    .unwrap()
                };
                let ((line, witness), (expected, expected_witness)) =
                    (fit(&mut cursor), fit(&mut fresh));
                assert_eq!(
                    (line, witness.read_end),
                    (expected, expected_witness.read_end),
                    "seed {seed} from {}",
                    start.cluster()
                );
                assert_eq!(
                    (
                        cursor.cluster,
                        cursor.trailing_empty,
                        cursor.start_correction
                    ),
                    (fresh.cluster, fresh.trailing_empty, fresh.start_correction)
                );
                if random.below(3) == 0 {
                    cursor = start;
                    repeat_line(&clusters, &mut cursor, &line, &mut prices).unwrap();
                    assert_eq!(cursor.cluster, fresh.cluster);
                }
                inside += usize::from(
                    start.cluster() > 0
                        && clusters.flags[start.cluster() - 1]
                            & (CLUSTER_ALLOWED_BREAK | CLUSTER_HARD_BREAK)
                            == 0,
                );
            }
        }
    }
    assert!(inside > 3_000, "{inside} lines began inside a word");
}
