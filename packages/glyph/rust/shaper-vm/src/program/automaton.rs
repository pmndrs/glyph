//! State machines: tables of the library and of fonts share one layout.
//!
//! An automaton reads one symbol after another. A symbol has a class, and state and class name an
//! edge: the next state, flags, and an operand that whoever runs the automaton gives its meaning.

use super::load::Reader;
use super::record::Run;
use super::script::{CATEGORY_SHIFT, POSITION_SHIFT};
use super::wire::*;
use alloc::vec::Vec;

#[derive(Clone, Copy, Default)]
pub(super) struct Edge {
    /// Zero where nothing goes on.
    pub next: u32,
    pub flags: u32,
    pub operand: u32,
}

pub(super) struct Automaton {
    /// The class of each symbol, or `PAST`.
    classes: Vec<u32>,
    width: usize,
    /// The number of an edge, by state and then class.
    cells: Vec<u32>,
    edges: Vec<Edge>,
}

impl Automaton {
    /// Reads one, and checks that whatever it reads next it stays inside its tables.
    pub fn read(r: &mut Reader) -> Option<Self> {
        let n = r.count();
        let classes = r.all(n);
        let width = r.num() as usize;
        let n = r.count();
        let cells = r.all(n);
        let n = r.count();
        let [next, flags, operands] = [0; 3].map(|_| r.all(n));
        let edges = next.into_iter().zip(flags).zip(operands);
        let edges = edges.map(|((next, flags), operand)| Edge {
            next,
            flags,
            operand,
        });
        let edges: Vec<_> = edges.collect();
        let states = cells.len().checked_div(width)?;
        let is_sound = states > START as usize
            && cells.len() == states * width
            && cells.iter().all(|edge| (*edge as usize) < edges.len())
            && edges.iter().all(|edge| (edge.next as usize) < states)
            && classes.iter().all(|c| *c == PAST || (*c as usize) < width);
        is_sound.then_some(Self {
            classes,
            width,
            cells,
            edges,
        })
    }

    /// Symbols it does not know are looked past.
    #[inline(always)]
    pub fn class(&self, symbol: u32) -> u32 {
        self.classes.get(symbol as usize).copied().unwrap_or(PAST)
    }

    /// The edge for a class that is not `PAST`.
    #[inline(always)]
    pub fn edge(&self, state: u32, class: u32) -> Edge {
        self.edges[self.cells[state as usize * self.width + class as usize] as usize]
    }
}

/// Runs an automaton over a run, between the categories of what is around it, and labels records
/// or the syllables it accepts: see `SCAN`.
pub(super) fn scan(automaton: &Automaton, [before, after]: [Option<u32>; 2], run: &mut Run) {
    let count = run.glyphs.len();
    run.side.resize(count, 0);
    let outside = |state: u32, category: Option<u32>| {
        let class = automaton.class(category?);
        (class != PAST).then(|| automaton.edge(state, class))
    };
    let class = |run: &Run, at: usize| automaton.class(run.side[at] >> CATEGORY_SHIFT & 255);
    let following = |run: &Run, from: usize| {
        let read = |at: &usize| class(run, *at) != PAST;
        (from..count).find(read).unwrap_or(count)
    };
    let label = |run: &mut Run, at: usize, label: u32| {
        if label != 0 {
            let side = &mut run.side[at];
            *side = *side & !(255 << POSITION_SHIFT) | label << POSITION_SHIFT;
        }
    };
    let mut state = outside(START, before).map_or(START, |edge| edge.next.max(START));
    let mut start = following(run, 0);
    let (mut at, mut last) = (start, None);
    // The longest syllable so far: where it ends, its last record, and the edge to that.
    let mut found: Option<(usize, usize, Edge)> = None;
    let mut serial = 1;
    loop {
        let edge = if at < count {
            automaton.edge(state, class(run, at))
        } else {
            Edge::default()
        };
        let Edge {
            next,
            flags,
            operand,
        } = edge;
        if next != 0 {
            let accepts = flags & ACCEPTS != 0;
            if !accepts {
                label(run, at, operand & 255);
            }
            match last {
                // What a syllable has in it is marked when it ends.
                _ if accepts && last.is_some() => {}
                Some(last) => {
                    label(run, last, operand >> 8 & 255);
                    if flags & LINKS != 0 {
                        run.joined(last, at + 1);
                    } else if flags & (WAITS | REACHES) != 0 {
                        run.unsafe_to_concat(last, at + 1);
                    }
                }
                None if flags & REACHES != 0 => {
                    // From the last syllable's end, with what is looked past between the two.
                    let read = |at: &usize| accepts && class(run, *at) != PAST;
                    let from = (0..start).rev().find(read).unwrap_or(0);
                    run.unsafe_to_concat(from, at + 1);
                }
                None => {}
            }
            last = Some(at);
            state = next;
            at = following(run, at + 1);
            if accepts {
                found = last.map(|last| (at, last, edge));
            }
            continue;
        }
        // The text cannot go on, or is over.
        let accepted = found.take();
        if accepted.is_some_and(|found| found.0 < at) {
            // It read on for nothing, and stopped here.
            run.unsafe_to_concat(start, (at + 1).min(count));
        }
        let Some((end, last_in, edge)) = accepted else {
            if at < count {
                // Nothing starts with this record. It is passed over.
                start = following(run, start + 1);
                (at, state, last) = (start, START, None);
                continue;
            }
            break;
        };
        for side in &mut run.side[start..end] {
            *side = *side & !255 | serial << 4 | edge.operand & 15;
        }
        run.unsafe_to_break(start, end);
        if edge.flags & WAITS != 0 {
            run.unsafe_to_concat(last_in, (end + 1).min(count));
        }
        serial = serial % 15 + 1;
        (start, at, state, last) = (end, end, START, None);
        if start == count {
            break;
        }
    }
    if let (Some(last), Some(edge)) = (last, outside(state, after)) {
        label(run, last, edge.operand >> 8 & 255);
        if edge.flags & LINKS != 0 {
            run.joined(last, count);
        } else if edge.flags & WAITS != 0 {
            run.unsafe_to_concat(last, count);
        }
    }
}
