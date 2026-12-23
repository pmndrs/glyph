//! Which operations a script, language, direction and set of features run, and under which masks.

use super::load::Program;
use super::passes::Chosen;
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

/// A feature asked for. Plans know nothing of places in the text: `Text::ranges` says where the
/// features that are not over all of it go.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Feature {
    pub tag: u32,
    pub value: u32,
    pub is_whole: bool,
}

#[derive(Clone, Copy)]
pub(super) struct Step {
    pub op: u32,
    pub mask: u32,
    /// Properties of the joiners that are not passed over.
    pub stops: u32,
    /// Whether alternates are picked by chance.
    pub is_random: bool,
    /// Whether it looks no further than a syllable.
    pub per_syllable: bool,
    /// Bits of the trigger lane that ask for a visit.
    pub bits: u32,
}

/// Steps that share one filling of the trigger lane, with their bits by class: those of a glyph
/// that can start one, and of one that can follow.
pub(super) struct Round {
    /// A step of the script that runs instead of operations, or zero.
    pub script: u32,
    pub steps: Vec<Step>,
    pub positions: bool,
    pub triggers: Vec<(u32, u32)>,
}

/// The choice of alternate that leaves it to chance.
pub(super) const BY_CHANCE: u32 = 255;

pub struct Plan {
    pub(super) direction: Direction,
    /// The cases of the font's design it was made for.
    pub(super) cases: [u32; 2],
    /// Whether text without special characters can take the plain path.
    pub(super) is_plain: bool,
    pub(super) rounds: Vec<Round>,
    pub(super) mask: u32,
    /// Bits for the digits before a fraction slash, the slash and the digits after it.
    pub(super) fraction: Option<[u32; 3]>,
    pub(super) unmirrored: u32,
    /// Mask and value of each feature over part of the text, none for what the font does not do.
    pub(super) ranged: Vec<(u32, u32)>,
    pub(super) style: usize,
    /// The system substitutions come from.
    pub(super) system: usize,
    /// What steps are told: see `PARAMETERS`.
    pub(super) version: u32,
    pub(super) parameters: [i32; PARAMETERS],
    /// Mask and lowest bit of each feature.
    pub(super) masks: Vec<(u32, u32)>,
    /// Whether characters stand in for a `vert` feature.
    pub(super) upright: bool,
    /// Whether the font's passes substitute glyphs, and what requests make of them.
    pub(super) rewrites: bool,
    pub(super) chosen: Vec<Chosen>,
    /// Where positions come from: `FROM_LOOKUPS` and the like.
    pub(super) from: u32,
    /// Whether the font's passes kern after lookups that do not.
    pub(super) adds_kerning: bool,
    /// Bits of glyphs that kern.
    pub(super) kern_mask: u32,
    /// Whether the legacy kern table is consulted.
    pub(super) kerns: bool,
    /// Whether marks are placed by their boxes.
    pub(super) stacks_marks: bool,
    /// `FLATTENS_EARLY` or `FLATTENS_LATE` when marks take no room.
    pub(super) flattens: u32,
    /// Whether they then stay where they were, over the glyph before.
    pub(super) keeps_places: bool,
    /// What the style asks for.
    pub(super) asks: u32,
    /// Whether the font has a `mark` feature that is on.
    pub(super) is_anchored: bool,
}

/// Bits taken of a round that takes no more operations, not even one that looks for no glyph.
const FULL: usize = 33;

/// Rounds being filled.
struct Rounds<'a> {
    program: &'a Program,
    all: Vec<Round>,
    /// Bits of the last round that are taken.
    used: usize,
}

impl Rounds<'_> {
    fn add(&mut self, step: Step, positions: bool) {
        let Step { op, mask, .. } = step;
        let triggers = &self.program.triggers[op as usize];
        if self.used + triggers.len() > 32 {
            self.used = 0;
            self.all.push(Round {
                script: 0,
                steps: Vec::new(),
                positions,
                triggers: vec![(0, 0); self.program.classes * self.program.kinds + 1],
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
        round.steps.push(Step { bits, ..step });
    }

    /// Runs a step of the script after the operations so far.
    fn script(&mut self, script: u32) {
        self.used = FULL;
        self.all.push(Round {
            script,
            steps: Vec::new(),
            positions: false,
            triggers: Vec::new(),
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
    /// The lowest mask bit of a feature, given one more than its place, or zero.
    pub(super) fn lowest(&self, slot: u32) -> u32 {
        let slot = (slot as usize).checked_sub(1);
        slot.map_or(0, |slot| self.masks[slot].0 & 1 << self.masks[slot].1)
    }

    /// Whether the plan holds where the program is now: other features can apply after
    /// `Program::set_position`.
    pub fn serves(&self, program: &Program) -> bool {
        self.cases == program.cases
    }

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
        let mut listed = program.scripts.iter();
        let (_, parameters, setups) = listed.find(|s| s.0 == script).or(program.scripts.first())?;
        let way = match direction {
            Direction::LeftToRight => 0,
            Direction::RightToLeft => 1,
            _ => 2,
        };
        let setup = &program.setups[setups[way].checked_sub(1)?];
        let style = &program.styles[setup.style];
        let chosen = [0, 1].map(|table| {
            let (default, others) = &setup.systems[table];
            let of = |tag: &u32| others.iter().find(|o| o.0 == *tag);
            let system = languages.iter().find_map(of).map_or(*default, |o| o.1) as usize;
            let others = &program.systems[system].others;
            let case = (program.cases[table] as usize).checked_sub(1);
            let other = case.and_then(|case| others.get(case));
            other.map_or(system, |other| *other as usize)
        });
        let systems = chosen.map(|system| &program.systems[system]);

        // Features in the order of their names, which is the order mask bits are given out in.
        let mut masks = vec![(0, 0); program.features.len()];
        // Features last asked for over the whole text, which leaves no say to ranges before.
        let mut settled = vec![false; program.features.len()];
        // Whether each takes part, even one that the font lacks.
        let mut takes_part = vec![false; program.features.len()];
        let mut mask = WHOLE;
        let mut free = 4;
        for (slot, (tag, says)) in program.features.iter().zip(&style.features).enumerate() {
            let when = says & WHEN;
            let on = match when {
                ALWAYS | FORCED => true,
                HORIZONTAL => horizontal,
                VERTICAL => !horizontal,
                LEFT_TO_RIGHT => direction == Direction::LeftToRight,
                RIGHT_TO_LEFT => direction == Direction::RightToLeft,
                _ => false,
            };
            let found = when == FOUND || when == UNMIRRORED && direction == Direction::RightToLeft;
            let most = if says & RANDOM != 0 { BY_CHANCE } else { 1 };
            let waits = when == DOWN_ON_REQUEST && !horizontal;
            let mut wanted = (on || found || waits).then_some(Wanted {
                slot,
                whole: on || waits,
                max: if waits { 0 } else { most },
                default: if on { most } else { 0 },
            });
            for feature in features
                .iter()
                .filter(|f| f.tag == *tag && !matches!(when, NEVER | FORCED))
            {
                let whole = feature.is_whole;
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
            settled[slot] = whole;
            let is_kept_from_some = says & KEPT_FROM_SOME != 0;
            let max = max.max(is_kept_from_some as u32);
            // A plain switch over the whole text shares one bit that every glyph has.
            let shared = whole && max == 1 && !is_kept_from_some;
            let bits = if shared {
                0
            } else {
                (32 - max.leading_zeros()).min(8)
            };
            if max == 0 || free + bits > 31 {
                continue;
            }
            takes_part[slot] = true;
            // What a font can do without operations still holds bits: a range of such a feature
            // changes the bit it shares with others.
            let is_known = (on || found || waits) && says & KNOWN != 0
                || systems.iter().any(|s| s.features.contains(&(slot as u32)));
            if !is_known {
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
        // What a language always does, some of it where a feature takes part or does not.
        for state in [true, false] {
            let holds = takes_part.iter().map(|takes_part| *takes_part == state);
            masks.extend(holds.map(|holds| if holds { (WHOLE, 31) } else { (0, 0) }));
        }
        masks.push((WHOLE, 31));
        let named = |tag: &[u8; 4]| {
            let tag = u32::from_be_bytes(*tag);
            let slot = program.features.binary_search(&tag).ok();
            slot.map_or((0, 0), |slot| masks[slot])
        };
        let first = |tag: &[u8; 4]| {
            let (mask, shift) = named(tag);
            mask & 1 << shift
        };

        // Joined forms are made up only when all of them may be used.
        let made_up = made_up(program.features.len()) as u32;
        let is_off = |(says, (mask, _)): (&u32, &(u32, u32))| says & NEEDED != 0 && *mask == 0;
        let makes_up = !style.features.iter().zip(&masks).any(is_off);
        let mut rounds = Rounds {
            program,
            all: Vec::new(),
            used: FULL,
        };
        for (table, system) in systems.iter().enumerate() {
            // What comes next starts a round of its own.
            rounds.used = FULL;
            if table == 1 && setup.from != FROM_LOOKUPS {
                break;
            }
            for (op, slots) in &system.ops {
                if slots.is_empty() {
                    rounds.script(*op);
                    continue;
                }
                let is_made_up = slots.last() == Some(&made_up);
                if is_made_up && !makes_up {
                    continue;
                }
                let on = || {
                    let slots = slots.iter().filter(|slot| **slot < made_up);
                    slots
                        .map(|slot| *slot as usize)
                        .filter(|s| masks[*s].0 != 0)
                };
                let says = |slot: usize| style.features.get(slot).copied().unwrap_or(ALWAYS);
                let mask = on().fold(0, |mask, slot| mask | masks[slot].0);
                let mut stops = 0;
                for (says_so, joiner) in [(MANUAL, JOINER), (APART, NON_JOINER)] {
                    stops |= if !is_made_up && on().any(|slot| says(slot) & says_so != 0) {
                        joiner
                    } else {
                        0
                    };
                }
                // The reference sorts by these, and what else a feature says counts for the first.
                let first = on().min_by_key(|slot| {
                    let has = |bit| (says(*slot) & bit != 0) as u32;
                    let looks_past = [1 - has(APART), 1 - has(MANUAL)];
                    (looks_past, has(RANDOM), masks[*slot].0, has(PER_SYLLABLE))
                });
                let says = first.map_or(0, says);
                if mask != 0 {
                    let step = Step {
                        op: *op,
                        mask,
                        stops,
                        is_random: says & RANDOM != 0,
                        per_syllable: says & PER_SYLLABLE != 0 && table == 0,
                        bits: 0,
                    };
                    rounds.add(step, table == 1);
                }
            }
        }
        // The legacy table stands in for a kerning feature, even one that is there but turned off.
        let name = if horizontal { b"kern" } else { b"vkrn" };
        let slot = program.features.binary_search(&u32::from_be_bytes(*name));
        let has_feature = slot.is_ok_and(|slot| systems[1].features.contains(&(slot as u32)));
        let falls_back = style.asks & FALLS_BACK != 0;
        let has_feature = has_feature && setup.from == FROM_LOOKUPS && named(name).0 != 0;
        // Passes that place glyphs stand in for the table.
        let has_passes = program.kern_table & HAS_PLACING != 0 && !has_feature;
        let adds_kerning = has_passes && setup.from == FROM_LOOKUPS;
        let has_passes = has_passes || setup.from == FROM_PASSES;
        let has_table = program.kern_table & HAS_KERN != 0;
        let kerns = has_table && falls_back && !has_feature && !has_passes;
        for (op, _) in program.kerns.iter().filter(|k| k.1 == horizontal && kerns) {
            let mask = named(name).0;
            let says = &program.ops[*op as usize];
            let is_simple = says.kind == KERN && program.code[says.at] & CROSSES == 0;
            // Beside lookups only pairs along the line count.
            let is_wanted = is_simple || setup.from != FROM_LOOKUPS;
            if is_wanted && (mask != 0 || says.kind == MACHINE) {
                let step = Step {
                    op: *op,
                    mask,
                    stops: 0,
                    is_random: false,
                    per_syllable: false,
                    bits: 0,
                };
                rounds.add(step, true);
            }
        }
        let [frac, numr, dnom] = [b"frac", b"numr", b"dnom"].map(first);
        let ranged = features.iter().filter(|f| !f.is_whole);
        let ranged = ranged.map(|f| {
            // A last setting for the whole text takes back all ranges before it.
            let last = features.iter().rfind(|other| other.tag == f.tag);
            let slot = program.features.binary_search(&f.tag).ok();
            let says = slot.map_or(0, |slot| style.features[slot]);
            let is_taken_back =
                last.is_some_and(|last| last.is_whole) && says & KEPT_FROM_SOME == 0;
            // And what a script insists on is on throughout.
            if is_taken_back || says & WHEN == FORCED {
                return (0, 0);
            }
            let (mask, shift) = named(&f.tag.to_be_bytes());
            (mask, f.value << shift & mask)
        });
        let ranged: Vec<_> = ranged.collect();
        let crosses = kerns && program.kern_table & HAS_KERN_CROSS != 0;
        let keeps_places = setup.from != FROM_LOOKUPS && !has_passes && !crosses;
        let has_machine =
            has_passes && !adds_kerning || kerns && program.kern_table & HAS_KERN_STATES != 0;
        let mut ranges = 0..;
        let choices = features.iter().filter_map(|f| {
            let range = if f.is_whole { None } else { ranges.next() };
            Chosen::new(&program.choices, f.tag, f.value, range)
        });
        let is_anchored = setup.from != FROM_NOWHERE && first(b"mark") != 0;
        Some(Self {
            direction,
            cases: program.cases,
            is_plain: direction == Direction::LeftToRight
                && ranged.iter().all(|r| r.0 == 0)
                && style.asks & IS_PLAIN != 0,
            rounds: rounds.all,
            mask,
            fraction: (frac != 0 || numr != 0 && dnom != 0).then_some([
                numr | frac,
                frac,
                frac | dnom,
            ]),
            unmirrored: first(b"rtlm"),
            ranged,
            style: setup.style,
            upright: !horizontal && first(b"vert") == 0,
            chosen: choices.collect(),
            rewrites: setup.rewrites,
            from: setup.from,
            adds_kerning,
            kern_mask: named(name).0,
            kerns,
            stacks_marks: keeps_places && falls_back,
            flattens: if has_machine {
                0
            } else {
                style.asks & (FLATTENS_EARLY | FLATTENS_LATE)
            },
            keeps_places: keeps_places && !setup.rewrites,
            asks: style.asks,
            is_anchored,
            system: chosen[0],
            version: setup.version,
            parameters: *parameters,
            masks,
        })
    }
}
