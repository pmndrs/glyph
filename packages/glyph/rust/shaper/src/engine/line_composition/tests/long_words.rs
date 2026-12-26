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

/// A price for every boundary, some of them of whole lines, and signs the font joins; no prices without a seed.
#[derive(Default)]
struct Priced {
    seed: Option<u64>,
    word: LongWord,
}

impl Priced {
    fn at(&self, boundary: usize, side: u64) -> Correction {
        let Some(seed) = self.seed else {
            return Correction::ZERO;
        };
        let mut random = Lcg(seed ^ ((boundary as u64) << 8) ^ side);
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
    fn long_word(&mut self) -> Option<&mut LongWord> {
        Some(&mut self.word)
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

fn fit(
    clusters: &ClusterArena,
    cursor: &mut LineCursor,
    width: i64,
    shrink: f64,
    prices: &mut Priced,
) -> (ComposedLine, u32) {
    let facts = ClusterLineFacts::from(clusters);
    let fitted = layout_next_line_witnessed(&facts, cursor, Some(width), WRAP_WORD, shrink, prices);
    let (line, witness) = fitted.unwrap().unwrap();
    (line, witness.read_end)
}

#[test]
fn a_long_word_is_read_once_however_many_lines_it_breaks_into() {
    let count = 40 * 64;
    let (mut advances, mut flags) = (vec![9.0; count], vec![CLUSTER_SAFE_BEFORE; count]);
    // Letters narrower than nothing far down the word do not make a line read on to them.
    (advances[count - 9], advances[count - 200]) = (-1.0, -2.0);
    flags[count - 70] |= CLUSTER_SPACE;
    for clusters in kernels(make_quantized_clusters(&advances, &flags)) {
        let mut known: alloc::vec::Vec<ComposedLine> = vec![];
        // The second time, every other line is taken from the first.
        for repeats in [false, true] {
            let (mut cursor, mut prices) = (LineCursor::default(), Priced::default());
            let before = scanned();
            for index in 0.. {
                if cursor.is_complete(count) {
                    break;
                }
                if repeats && index % 2 == 1 {
                    repeat_line(&clusters, &mut cursor, &known[index], &mut prices).unwrap();
                } else {
                    let (line, _) = fit(&clusters, &mut cursor, 30 * 65_536, 0.0, &mut prices);
                    known.push(line);
                }
            }
            let read = scanned() - before;
            assert!(
                known.len() > count / 4 && read < 4 * count,
                "{} lines read {read} of {count} clusters",
                known.len()
            );
        }
    }
}

#[test]
fn a_line_inside_a_word_is_the_line_fitted_without_knowing_the_word() {
    let mut inside = 0;
    for seed in 0..60 {
        for clusters in kernels(words(seed, 400, [6, 40, 300][seed as usize % 3])) {
            let mut random = Lcg(seed ^ 77);
            let priced = || Priced {
                seed: Some(seed),
                ..Priced::default()
            };
            let (mut cursor, mut prices) = (LineCursor::default(), priced());
            while !cursor.is_complete(clusters.starts.len()) && !cursor.trailing_empty {
                let start = cursor;
                // A band tries a line again when the line turns out taller, and may find another width.
                for _ in 0..1 + random.below(2) {
                    let width = random.below(60 * 65_536) as i64;
                    let shrink = [0.0, 0.3][random.below(2) as usize];
                    let mut alone = start;
                    cursor = start;
                    assert_eq!(
                        fit(&clusters, &mut cursor, width, shrink, &mut prices),
                        fit(&clusters, &mut alone, width, shrink, &mut priced()),
                        "seed {seed} from {start:?}"
                    );
                    assert_eq!(cursor, alone);
                }
                let line_start = start.cluster();
                let ends = CLUSTER_ALLOWED_BREAK | CLUSTER_HARD_BREAK;
                inside += usize::from(line_start > 0 && clusters.flags[line_start - 1] & ends == 0);
            }
        }
    }
    assert!(inside > 3_000, "{inside} lines began inside a word");
}
