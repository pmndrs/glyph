//! Word wrap in words wider than their line: the work, and that reading them in chunks changes no line.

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
    // The last chunk is a whole one.
    advances.truncate(target);
    flags.truncate(target);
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

#[test]
fn a_line_inside_a_word_reads_the_rest_of_the_word_in_chunks() {
    let count = 40 * 64;
    let (mut advances, mut flags) = (vec![9.0; count], vec![CLUSTER_SAFE_BEFORE; count]);
    // Neither do a space that holds the word together and a letter narrower than nothing make it read letters.
    advances[count - 100] = -1.0;
    flags[count - 70] |= CLUSTER_SPACE;
    let clusters = make_quantized_clusters(&advances, &flags);
    let before = SCANNED.with(core::cell::Cell::get);
    let lines = fit_all_integer(&clusters, Some(30 * 65_536), WRAP_WORD, 0.0).len();
    let read = SCANNED.with(core::cell::Cell::get) - before;
    // The chunks, and the letters of the one a line starts in and of the last one.
    let most = lines * (count / 64 + 3 * 64);
    assert!(
        lines > count / 4 && read < most,
        "{lines} lines read {read}, at most {most}"
    );
}

#[test]
fn a_word_read_in_chunks_breaks_where_it_does_read_by_letters() {
    let (mut inside, skipped) = (0, chunk_skips());
    for seed in 0..60 {
        let mut chunked = words(seed, 10 * 64, [40, 300, 600][seed as usize % 3]);
        chunked.word_breaks.clear();
        let mut lettered = make_quantized_clusters(&chunked.advances, &chunked.flags);
        lettered.word_breaks.clear();
        lettered.chunk_flags_or.clear();
        let mut random = Lcg(seed ^ 77);
        let mut cursor = LineCursor::default();
        while !cursor.is_complete(chunked.starts.len()) && !cursor.trailing_empty {
            let start = cursor;
            let width = Some(random.below(60 * 65_536) as i64);
            let shrink = [0.0, 0.3][random.below(2) as usize];
            let [by_chunks, by_letters] = [&chunked, &lettered].map(|clusters| {
                cursor = start;
                let facts = ClusterLineFacts::from(clusters);
                let prices = &mut Priced(seed);
                let fitted = layout_next_line_witnessed(
                    &facts,
                    &mut cursor,
                    width,
                    WRAP_WORD,
                    shrink,
                    prices,
                );
                let (line, witness) = fitted.unwrap().unwrap();
                (line, witness.read_end, cursor)
            });
            assert_eq!(by_chunks, by_letters, "seed {seed} from {start:?}");
            let line_start = start.cluster();
            let ends = CLUSTER_ALLOWED_BREAK | CLUSTER_HARD_BREAK;
            inside += usize::from(line_start > 0 && chunked.flags[line_start - 1] & ends == 0);
        }
    }
    let skipped = chunk_skips() - skipped;
    assert!(
        inside > 2_000 && skipped > 2_000,
        "{inside} lines began inside a word, {skipped} chunks were read whole"
    );
}
