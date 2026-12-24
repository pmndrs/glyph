//! Which operations a script, language, direction and set of features run, and under which masks.

use super::language;
use super::load::{Op, Program};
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

/// What kind of shaping a script asks for: see `STYLES`.
pub(super) struct Style {
    /// `FORWARD`, `BACKWARD` or `EITHER`.
    pub way: u32,
    pub steps: [u32; 4],
    pub splits: u32,
    pub joins_pairs: u32,
}

/// Steps that share one filling of the trigger lane, with their bits by class: those of a glyph
/// that can start one, and of one that can follow. The last are of no class: those deleted glyphs
/// start, and those that can start at the last glyph of a syllable.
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
    pub(super) style: Style,
    /// Where the tests of what features replace are.
    pub(super) tests: u32,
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
    /// What the style asks for: `COMPOSES`, `FALLS_BACK` and the like.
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
        let program = self.program;
        let Op { kind, skip, at, .. } = program.ops[op as usize];
        // Those that begin with the glyphs they are for, alone or as runs, start at these.
        let has_keys = matches!(kind, SINGLE | ALTERNATE | MULTIPLE | POSITION);
        let triggers = program.table_at(program.table(TRIGGERS).at(op as usize, 0));
        let count = triggers.len() + has_keys as usize;
        if self.used + count > 32 {
            self.used = 0;
            self.all.push(Round {
                script: 0,
                steps: Vec::new(),
                positions,
                triggers: vec![(0, 0); program.classes * program.kinds + 1],
            });
        }
        let Some(round) = self.all.last_mut() else {
            return;
        };
        // A pair that ends at a glyph without the feature says so, whatever that glyph is.
        let ends = mask & WHOLE == 0 && matches!(kind, PAIR | PAIR_BOTH);
        let bits = ((1 << count) - 1) << self.used;
        for trigger in 0..triggers.len() {
            let bit = 1 << (self.used + trigger);
            let [start, next, starts_gone] = [0, 1, 2].map(|column| triggers.at(trigger, column));
            for (class, round) in round.triggers.iter_mut().enumerate() {
                let class = class as u32;
                if program.has(start, class) {
                    round.0 |= bit;
                }
                if ends || next == 0 || program.has(next - 1, class) {
                    round.1 |= bit;
                }
            }
            if let Some(none) = round.triggers.last_mut() {
                none.0 |= bit * starts_gone.min(1);
                none.1 |= bit * !step.per_syllable as u32;
            }
        }
        if has_keys {
            let bit = 1 << self.used;
            let table = &program.words[at..];
            let keys = table[0] as usize;
            let circle = program.glyph_of(0x25CC).map(|circle| circle & 0xFFFF);
            for i in 1..=keys {
                let first = table[i] as u32;
                let count = if kind == SINGLE {
                    table[keys + i] as u32
                } else {
                    1
                };
                for glyph in first..first + count {
                    let Some(class) = program.class_of(glyph) else {
                        continue;
                    };
                    // A circle put in has a class of its own.
                    let put_in = (Some(glyph) == circle).then_some(program.put_in >> 16);
                    for class in [Some(class), put_in].into_iter().flatten() {
                        for kind in 0..program.kinds {
                            let class = class + (kind * program.classes) as u32;
                            if !program.has(skip, class) {
                                round.triggers[class as usize].0 |= bit;
                            }
                        }
                    }
                }
            }
            round.triggers.iter_mut().for_each(|t| t.1 |= bit);
        }
        self.used += count;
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

/// Scripts written from right to left, after the four written either way. All others are written
/// from left to right.
const SCRIPT_WAYS: &[u8] =
    b"HungItalRunrTfngArabHebrSyrcThaaCprtKharPhnxNkooLydiAvstArmiPhliPrtiSarb\
OrkhSamrMandMercMeroManiMendNbatNarbPalmPhlpHatrAdlmRohgSogoSogdElymChrsYeziOugrGaraSidt";

/// `FORWARD`, `BACKWARD` or `EITHER`.
fn way(script: u32) -> u32 {
    let script = script.to_be_bytes();
    let place = SCRIPT_WAYS
        .as_chunks()
        .0
        .iter()
        .position(|name| *name == script);
    place.map_or(FORWARD, |place| if place < 4 { EITHER } else { BACKWARD })
}

/// The bit scripts switch glyphs on by, the lowest of a feature's value. The font's own rules go by
/// all of them.
fn lowest((mask, shift): (u32, u32)) -> u32 {
    mask & 1 << shift
}

impl Plan {
    /// The lowest mask bit of a feature, given one more than its place, or zero.
    pub(super) fn lowest(&self, slot: u32) -> u32 {
        let slot = (slot as usize).checked_sub(1);
        slot.map_or(0, |slot| lowest(self.masks[slot]))
    }

    /// Whether the plan holds where the program is now: other features can apply after
    /// `Program::set_position`.
    pub fn serves(&self, program: &Program) -> bool {
        self.cases == program.cases
    }

    /// `None` when the program does not cover the script (an ISO 15924 tag), or lacks vertical
    /// metrics for a vertical direction. `language` is BCP 47 in small letters, or empty.
    /// Whoever splits text by script gives characters of none, such as spaces and brackets, that of
    /// what is beside them.
    pub fn new(
        program: &Program,
        direction: Direction,
        script: u32,
        language: &[u8],
        features: &[Feature],
    ) -> Option<Self> {
        let horizontal = matches!(direction, Direction::LeftToRight | Direction::RightToLeft);
        if !horizontal && !program.has_vertical_metrics() {
            return None;
        }
        let scripts = program.table(SCRIPTS);
        if scripts.len() == 0 {
            return None;
        }
        let languages = language::tags(program, language);
        // The first stands for those that are not listed.
        let runs = way(script);
        let script = scripts.column(0).iter().position(|name| *name == script);
        let script = |column: usize| scripts.at(script.unwrap_or(0), column);
        let way = match direction {
            Direction::LeftToRight => 0,
            Direction::RightToLeft => 1,
            _ => 2,
        };
        let setup = script(1 + PARAMETERS + way).checked_sub(1)? as usize;
        let setup = |column: usize| program.table(SETUPS).at(setup, column);
        let (version, how) = (setup(1), setup(2));
        let (from, rewrites) = (how & !REWRITES, how & REWRITES != 0);
        let style = |column: usize| program.table(STYLES).at(setup(0) as usize, column);
        let asks = style(0);
        let names = program.table(FEATURE_NAMES).column(0);
        // What the style says of each feature of the font: `WHEN`, `MANUAL` and the like.
        let said = program.table_at(style(7));
        let said = names
            .iter()
            .map(|name| said.find(*name).unwrap_or(ON_REQUEST));
        let said: Vec<u32> = said.collect();
        let systems = [0, 1].map(|table| {
            let column = 3 + 2 * table;
            let others = program.table_at(setup(column + 1));
            let of = |tag: &u32| others.column(0).iter().position(|other| other == tag);
            let own = languages.iter().find_map(of);
            let system = own.map_or(setup(column), |own| others.at(own, 1)) as usize;
            // Another can stand in for it where the program is in its design.
            let case = (program.cases[table] as usize).checked_sub(1);
            let all = program.table(STANDING_IN + table);
            let all = (system < all.len()).then(|| program.table_at(all.at(system, 0)).column(0));
            let other = case.and_then(|case| all?.get(case));
            let system = other.map_or(system, |other| *other as usize);
            move |column: usize| program.table(SUBSTITUTING + table).at(system, column)
        });
        let listed = systems
            .each_ref()
            .map(|system| program.table_at(system(0)).column(0));

        // Features in the order of their names, which is the order mask bits are given out in.
        let mut masks = vec![(0, 0); names.len()];
        // Features last asked for over the whole text, which leaves no say to ranges before.
        let mut settled = vec![false; names.len()];
        // Whether each takes part, even one that the font lacks.
        let mut takes_part = vec![false; names.len()];
        let mut mask = WHOLE;
        let mut free = 4;
        for (slot, (tag, says)) in names.iter().zip(&said).enumerate() {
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
                || listed.iter().any(|listed| listed.contains(&(slot as u32)));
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
            let slot = names.binary_search(&tag).ok();
            slot.map_or((0, 0), |slot| masks[slot])
        };
        let first = |tag: &[u8; 4]| lowest(named(tag));

        // Joined forms are made up only when all of them may be used.
        let made_up = made_up(names.len()) as u32;
        let is_off = |(says, (mask, _)): (&u32, &(u32, u32))| says & NEEDED != 0 && *mask == 0;
        let makes_up = !said.iter().zip(&masks).any(is_off);
        let mut rounds = Rounds {
            program,
            all: Vec::new(),
            used: FULL,
        };
        for (table, system) in systems.iter().enumerate() {
            let ops = program.table_at(system(1));
            // What comes next starts a round of its own.
            rounds.used = FULL;
            if table == 1 && from != FROM_LOOKUPS {
                break;
            }
            for (op, slots) in ops.column(0).iter().zip(ops.column(1)) {
                let op = if table == 1 {
                    op + program.substitutions
                } else if *op < program.substitutions {
                    *op
                } else {
                    rounds.script(op - program.substitutions + 1);
                    continue;
                };
                let slots = program.table_at(*slots).column(0);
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
                let says = |slot: usize| said.get(slot).copied().unwrap_or(ALWAYS);
                let of = if is_made_up { lowest } else { |(mask, _)| mask };
                let mask = on().fold(0, |mask, slot| mask | of(masks[slot]));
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
                        op,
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
        let slot = names.binary_search(&u32::from_be_bytes(*name));
        let has_feature = slot.is_ok_and(|slot| listed[1].contains(&(slot as u32)));
        let falls_back = asks & FALLS_BACK != 0;
        let has_feature = has_feature && from == FROM_LOOKUPS && named(name).0 != 0;
        // Passes that place glyphs stand in for the table.
        let has_passes = program.kern_table & HAS_PLACING != 0 && !has_feature;
        let adds_kerning = has_passes && from == FROM_LOOKUPS;
        let has_passes = has_passes || from == FROM_PASSES;
        let has_table = program.kern_table & HAS_KERN != 0;
        let kerns = has_table && falls_back && !has_feature && !has_passes;
        let across = program.table(KERNS).column(0).iter();
        let own = (program.first_kern()..).zip(across);
        for (op, _) in own.filter(|k| kerns && (*k.1 != 0) == horizontal) {
            let mask = named(name).0;
            let says = &program.ops[op];
            let is_simple = says.kind == KERN && says.at as u32 & CROSSES == 0;
            // Beside lookups only pairs along the line count.
            let is_wanted = is_simple || from != FROM_LOOKUPS;
            if is_wanted && (mask != 0 || says.kind == MACHINE) {
                let step = Step {
                    op: op as u32,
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
            let slot = names.binary_search(&f.tag).ok();
            let says = slot.map_or(0, |slot| said[slot]);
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
        let keeps_places = from != FROM_LOOKUPS && !has_passes && !crosses;
        let has_machine =
            has_passes && !adds_kerning || kerns && program.kern_table & HAS_KERN_STATES != 0;
        let mut ranges = 0..;
        let choices = program.table(CHOICES);
        let mut chosen = Vec::new();
        let is_for = |row: &usize| match choices.at(*row, 0).checked_sub(LANGUAGE) {
            None => false,
            Some(0) => language.is_empty(),
            Some(rule) => {
                let name = program.table_at(program.table(LANGUAGES).at(rule as usize - 1, 0));
                language::begins(name.column(0), language, |c| *c != b'-')
            }
        };
        for row in (0..choices.len()).filter(is_for) {
            chosen.push(Chosen::new(choices, row, 0, None));
        }
        for f in features {
            let range = if f.is_whole { None } else { ranges.next() };
            let fits = |row: &usize| choices.at(*row, 0) == f.tag && choices.at(*row, 1) <= f.value;
            if let Some(row) = (0..choices.len()).rfind(fits) {
                chosen.push(Chosen::new(choices, row, f.value, range));
            }
        }
        let is_anchored = from != FROM_NOWHERE && first(b"mark") != 0;
        Some(Self {
            direction,
            cases: program.cases,
            is_plain: direction == Direction::LeftToRight
                && ranged.iter().all(|r| r.0 == 0)
                && runs != BACKWARD
                && asks & IS_PLAIN != 0,
            rounds: rounds.all,
            mask,
            fraction: (frac != 0 || numr != 0 && dnom != 0).then_some([
                numr | frac,
                frac,
                frac | dnom,
            ]),
            unmirrored: first(b"rtlm"),
            ranged,
            style: Style {
                way: runs,
                steps: [1, 2, 3, 4].map(style),
                splits: style(5),
                joins_pairs: style(6),
            },
            upright: !horizontal && first(b"vert") == 0,
            chosen,
            rewrites,
            from,
            adds_kerning,
            kern_mask: named(name).0,
            kerns,
            stacks_marks: keeps_places && falls_back,
            flattens: if has_machine {
                0
            } else {
                asks & (FLATTENS_EARLY | FLATTENS_LATE)
            },
            keeps_places: keeps_places && !rewrites,
            asks,
            is_anchored,
            tests: systems[0](2),
            version,
            parameters: core::array::from_fn(|i| script(1 + i) as i32),
            masks,
        })
    }
}
