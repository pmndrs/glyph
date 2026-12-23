//! Which operations a script, language, direction and set of features run, and under which masks.

use super::load::Program;
use super::wire::*;
use alloc::vec;
use alloc::vec::Vec;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Direction {
    LeftToRight,
    RightToLeft,
    TopToBottom,
    BottomToTop,
}

/// A feature over the clusters `start..end`; `0..u32::MAX` is the whole text.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Feature {
    pub tag: u32,
    pub value: u32,
    pub start: u32,
    pub end: u32,
}

impl Feature {
    fn is_whole(&self) -> bool {
        (self.start, self.end) == (0, u32::MAX)
    }
}

#[derive(Clone, Copy)]
pub(super) struct Step {
    pub op: u32,
    pub mask: u32,
    /// Whether a zero-width joiner between glyphs is passed over.
    pub joins: bool,
    /// Bits of the trigger lane that ask for a visit.
    pub bits: u32,
}

/// Steps that share one filling of the trigger lane, with their bits by class: those of a glyph
/// that can start one, and of one that can follow.
pub(super) struct Round {
    pub steps: Vec<Step>,
    pub positions: bool,
    pub triggers: Vec<(u32, u32)>,
}

/// Mask bits of glyphs that carry no other feature.
const WHOLE: u32 = 1 << 31;

pub struct Plan {
    pub(super) direction: Direction,
    /// Whether text without special characters can take the plain path.
    pub(super) is_plain: bool,
    pub(super) rounds: Vec<Round>,
    pub(super) mask: u32,
    /// Bits for the digits before a fraction slash, the slash and the digits after it.
    pub(super) fraction: Option<[u32; 3]>,
    pub(super) unmirrored: u32,
    /// Mask, value and clusters of features over part of the text.
    pub(super) ranges: Vec<(u32, u32, u32, u32)>,
}

struct Wanted {
    slot: usize,
    whole: bool,
    max: u32,
    default: u32,
}

impl Plan {
    /// `None` when the program does not cover the script (an ISO 15924 tag), or lacks vertical
    /// metrics for a vertical direction. `languages` are OpenType tags, best first.
    pub fn new(
        program: &Program,
        direction: Direction,
        script: u32,
        languages: &[u32],
        features: &[Feature],
    ) -> Option<Self> {
        let horizontal = matches!(direction, Direction::LeftToRight | Direction::RightToLeft);
        if !horizontal && !program.has_vertical_metrics() {
            return None;
        }
        let script = program.scripts.iter().find(|s| s.tag == script)?;
        let systems = [0, 1].map(|table| {
            let (default, others) = &script.systems[table];
            let of = |tag: &u32| others.iter().find(|o| o.0 == *tag);
            let system = languages.iter().find_map(of).map_or(*default, |o| o.1);
            &program.systems[system as usize]
        });

        // Features in the order of their names, which is the order mask bits are given out in.
        let mut masks = vec![(0, 0); program.features.len()];
        let mut mask = WHOLE;
        let mut free = 4;
        for (slot, (tag, when)) in program.features.iter().enumerate() {
            let on = match *when {
                ALWAYS => true,
                HORIZONTAL => horizontal,
                VERTICAL => !horizontal,
                LEFT_TO_RIGHT => direction == Direction::LeftToRight,
                RIGHT_TO_LEFT => direction == Direction::RightToLeft,
                _ => false,
            };
            let found =
                *when == FOUND || *when == UNMIRRORED && direction == Direction::RightToLeft;
            let mut wanted = (on || found).then_some(Wanted {
                slot,
                whole: on,
                max: 1,
                default: on as u32,
            });
            for feature in features.iter().filter(|f| f.tag == *tag) {
                let whole = feature.is_whole();
                let Some(wanted) = &mut wanted else {
                    let default = if whole { feature.value } else { 0 };
                    wanted = Some(Wanted {
                        slot,
                        whole,
                        max: feature.value,
                        default,
                    });
                    continue;
                };
                wanted.whole = whole;
                if whole {
                    wanted.max = feature.value;
                    wanted.default = feature.value;
                } else {
                    wanted.max = wanted.max.max(feature.value);
                }
            }
            let Some(Wanted {
                slot,
                whole,
                max,
                default,
            }) = wanted
            else {
                continue;
            };
            // A plain switch over the whole text shares one bit that every glyph has.
            let shared = whole && max == 1;
            let bits = if shared {
                0
            } else {
                (32 - max.leading_zeros()).min(8)
            };
            // Fonts can kern and track without the features, which then still hold bits: a range
            // of them changes the bit they share with others.
            let is_known = on && matches!(&tag.to_be_bytes(), b"kern" | b"trak")
                || systems.iter().any(|s| s.features.contains(&(slot as u32)));
            if max == 0 || free + bits >= 31 || !is_known {
                continue;
            }
            if shared {
                masks[slot] = (WHOLE, 31);
            } else {
                masks[slot] = ((1 << bits) - 1 << free, free);
                free += bits;
                mask |= default << masks[slot].1 & masks[slot].0;
            }
        }
        let named = |tag: &[u8; 4]| {
            let tag = u32::from_be_bytes(*tag);
            let slot = program.features.binary_search_by_key(&tag, |f| f.0).ok();
            slot.map_or((0, 0), |slot| masks[slot])
        };
        let first = |tag: &[u8; 4]| {
            let (mask, shift) = named(tag);
            mask & 1 << shift
        };

        let mut rounds: Vec<Round> = Vec::new();
        for (table, system) in systems.iter().enumerate() {
            let mut used = 32;
            for (op, slots) in &system.ops {
                let mask = slots.iter().fold(0, |m, slot| m | masks[*slot as usize].0);
                let triggers = &program.triggers[*op as usize];
                if mask == 0 {
                    continue;
                }
                if used + triggers.len() > 32 {
                    used = 0;
                    rounds.push(Round {
                        steps: Vec::new(),
                        positions: table == 1,
                        triggers: vec![(0, 0); program.classes],
                    });
                }
                let round = rounds.last_mut()?;
                let mut bits = 0;
                for trigger in triggers {
                    let bit = 1 << used;
                    used += 1;
                    bits |= bit;
                    trigger
                        .start
                        .iter()
                        .for_each(|c| round.triggers[*c as usize].0 |= bit);
                    trigger
                        .next
                        .iter()
                        .for_each(|c| round.triggers[*c as usize].1 |= bit);
                    if trigger.next.is_empty() {
                        round.triggers.iter_mut().for_each(|t| t.1 |= bit);
                    }
                }
                let joins = |slot: &u32| {
                    let (tag, _) = program.features[*slot as usize];
                    masks[*slot as usize].0 == 0 || !matches!(&tag.to_be_bytes(), b"mark" | b"mkmk")
                };
                round.steps.push(Step {
                    op: *op,
                    mask,
                    joins: slots.iter().all(joins),
                    bits,
                });
            }
        }
        let [frac, numr, dnom] = [b"frac", b"numr", b"dnom"].map(first);
        let ranges = features.iter().filter(|f| !f.is_whole()).filter_map(|f| {
            let (mask, shift) = named(&f.tag.to_be_bytes());
            (mask != 0).then(|| (mask, f.value << shift & mask, f.start, f.end))
        });
        let ranges: Vec<_> = ranges.collect();
        Some(Self {
            direction,
            is_plain: direction == Direction::LeftToRight && ranges.is_empty(),
            rounds,
            mask,
            fraction: (frac != 0 || numr != 0 && dnom != 0).then_some([
                numr | frac,
                frac,
                frac | dnom,
            ]),
            unmirrored: first(b"rtlm"),
            ranges,
        })
    }
}
