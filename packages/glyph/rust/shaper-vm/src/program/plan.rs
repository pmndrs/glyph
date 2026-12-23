//! Which operations a script, language, direction and set of features run, and under which masks.

use super::load::Program;
use super::record::{JOINER, NON_JOINER};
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
    /// Properties of the joiners that are not passed over.
    pub stops: u32,
    /// Whether alternates are picked by chance.
    pub is_random: bool,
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

/// The choice of alternate that leaves it to chance.
pub(super) const BY_CHANCE: u32 = 255;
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
    pub(super) style: usize,
    /// Mask of each form a letter takes, none for form zero.
    pub(super) forms: Vec<u32>,
    /// Whether characters stand in for a `vert` feature.
    pub(super) upright: bool,
    /// Whether the legacy kern table is consulted.
    pub(super) kerns: bool,
    /// Whether marks are placed by their boxes.
    pub(super) stacks_marks: bool,
    /// Whether marks take no room.
    pub(super) flat_marks: bool,
}

/// Rounds being filled.
struct Rounds<'a> {
    program: &'a Program,
    all: Vec<Round>,
    /// Bits of the last round that are taken.
    used: usize,
}

impl Rounds<'_> {
    fn add(&mut self, op: u32, mask: u32, stops: u32, is_random: bool, positions: bool) {
        let triggers = &self.program.triggers[op as usize];
        if self.used + triggers.len() > 32 {
            self.used = 0;
            self.all.push(Round {
                steps: Vec::new(),
                positions,
                triggers: vec![(0, 0); self.program.classes * self.program.kinds],
            });
        }
        let Some(round) = self.all.last_mut() else {
            return;
        };
        // A pair that ends at a glyph without the feature says so, whatever that glyph is.
        let kind = self.program.ops[op as usize].kind;
        let ends = mask & WHOLE == 0 && matches!(kind, PAIR | PAIR_BOTH);
        let mut bits = 0;
        for trigger in triggers {
            let bit = 1 << self.used;
            self.used += 1;
            bits |= bit;
            for class in &trigger.start {
                round.triggers[*class as usize].0 |= bit;
            }
            for class in &trigger.next {
                round.triggers[*class as usize].1 |= bit;
            }
            if ends || trigger.next.is_empty() {
                round.triggers.iter_mut().for_each(|t| t.1 |= bit);
            }
        }
        round.steps.push(Step {
            op,
            mask,
            stops,
            is_random,
            bits,
        });
    }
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
        let (_, setups) = program.scripts.iter().find(|s| s.0 == script)?;
        let setup = &program.setups[setups[!horizontal as usize]];
        let style = &program.styles[setup.style];
        let systems = [0, 1].map(|table| {
            let (default, others) = &setup.systems[table];
            let of = |tag: &u32| others.iter().find(|o| o.0 == *tag);
            let system = languages.iter().find_map(of).map_or(*default, |o| o.1);
            &program.systems[system as usize]
        });

        // Features in the order of their names, which is the order mask bits are given out in.
        let mut masks = vec![(0, 0); program.features.len()];
        let mut mask = WHOLE;
        let mut free = 4;
        for (slot, (tag, says)) in program.features.iter().zip(&style.features).enumerate() {
            let when = says & WHEN;
            let on = match when {
                ALWAYS => true,
                HORIZONTAL => horizontal,
                VERTICAL => !horizontal,
                LEFT_TO_RIGHT => direction == Direction::LeftToRight,
                RIGHT_TO_LEFT => direction == Direction::RightToLeft,
                _ => false,
            };
            let found = when == FOUND || when == UNMIRRORED && direction == Direction::RightToLeft;
            let most = if says & RANDOM != 0 { BY_CHANCE } else { 1 };
            let mut wanted = (on || found).then_some(Wanted {
                slot,
                whole: on,
                max: most,
                default: if on { most } else { 0 },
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
            // What a font can do without operations still holds bits: a range of such a feature
            // changes the bit it shares with others.
            let is_known = (on || found) && says & KNOWN != 0
                || systems.iter().any(|s| s.features.contains(&(slot as u32)));
            if max == 0 || free + bits >= 31 || !is_known {
                continue;
            }
            if shared {
                masks[slot] = (WHOLE, 31);
            } else {
                masks[slot] = (((1 << bits) - 1) << free, free);
                free += bits;
                mask |= default << masks[slot].1 & masks[slot].0;
            }
        }
        let named = |tag: &[u8; 4]| {
            let tag = u32::from_be_bytes(*tag);
            let slot = program.features.binary_search(&tag).ok();
            slot.map_or((0, 0), |slot| masks[slot])
        };
        let first = |tag: &[u8; 4]| {
            let (mask, shift) = named(tag);
            mask & 1 << shift
        };

        let mut rounds = Rounds {
            program,
            all: Vec::new(),
            used: 32,
        };
        for (table, system) in systems.iter().enumerate() {
            rounds.used = 32;
            for (op, slots) in &system.ops {
                let mask = slots.iter().fold(0, |m, slot| m | masks[*slot as usize].0);
                let on = slots.iter().filter(|slot| masks[**slot as usize].0 != 0);
                let says = on.fold(0, |says, slot| says | style.features[*slot as usize]);
                let mut stops = 0;
                for (says_so, joiner) in [(MANUAL, JOINER), (APART, NON_JOINER)] {
                    stops |= if says & says_so != 0 { joiner } else { 0 };
                }
                if mask != 0 {
                    rounds.add(*op, mask, stops, says & RANDOM != 0, table == 1);
                }
            }
        }
        // The legacy table stands in for a kerning feature, even one that is there but turned off.
        let name = if horizontal { b"kern" } else { b"vkrn" };
        let slot = program.features.binary_search(&u32::from_be_bytes(*name));
        let has_feature = slot.is_ok_and(|slot| systems[1].features.contains(&(slot as u32)));
        let kerns = program.kern_table != 0 && !(has_feature && named(name).0 != 0);
        for (op, _) in program.kerns.iter().filter(|k| k.1 == horizontal && kerns) {
            let mask = named(name).0;
            if mask != 0 || program.ops[*op as usize].kind == KERN_STATES {
                rounds.add(*op, mask, 0, false, true);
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
            is_plain: direction == Direction::LeftToRight
                && ranges.is_empty()
                && style.way != BACKWARD,
            rounds: rounds.all,
            mask,
            fraction: (frac != 0 || numr != 0 && dnom != 0).then_some([
                numr | frac,
                frac,
                frac | dnom,
            ]),
            unmirrored: first(b"rtlm"),
            ranges,
            style: setup.style,
            forms: [0]
                .into_iter()
                .chain(style.forms.iter().map(|slot| match slot.checked_sub(1) {
                    Some(slot) => masks[slot as usize].0 & 1 << masks[slot as usize].1,
                    None => 0,
                }))
                .collect(),
            upright: !horizontal && first(b"vert") == 0,
            kerns,
            stacks_marks: !program.extents.is_empty(),
            flat_marks: !(kerns && program.kern_table & HAS_KERN_STATES != 0),
        })
    }
}
