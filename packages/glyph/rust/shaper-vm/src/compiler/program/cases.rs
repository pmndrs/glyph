//! Which lookups stand in for those of features at places in a design space: every kind of condition
//! a font can put on that, and the one number they come to.

use super::cells::Cells;
use super::ir::Ir;
use crate::compiler::{refuse, Result};
use crate::format::*;
use crate::program::wire::CELL_UNDER;
use read_fonts::tables::variations::DeltaSetIndex;
use read_fonts::types::Tag;
use read_fonts::{FontRef, TableProvider};
use std::collections::{BTreeMap, BTreeSet};

/// Conditions within conditions deeper than this do not hold.
const MOST_DEPTH: usize = 64;
/// Shared conditions can stand for far more than a font has bytes.
const MOST_CONDITIONS: usize = 1 << 16;
/// How many cases one table can have.
const MOST_CASES: usize = 1 << 12;

#[derive(Clone)]
pub enum Condition {
    Constant(bool),
    /// An axis, and the least and most of where on it this holds.
    Within(u16, [i16; 2]),
    /// Whether a number and what the design adds to it are more than nothing.
    Positive(i16, DeltaSetIndex),
    All(Vec<Condition>),
    Any(Vec<Condition>),
    Not(Box<Condition>),
}

impl Condition {
    pub fn holds_at_rest(&self) -> bool {
        match self {
            Self::Constant(holds) => *holds,
            Self::Within(_, [least, most]) => (*least..=*most).contains(&0),
            Self::Positive(number, _) => *number > 0,
            Self::All(all) => all.iter().all(Self::holds_at_rest),
            Self::Any(any) => any.iter().any(Self::holds_at_rest),
            Self::Not(condition) => !condition.holds_at_rest(),
        }
    }

    /// The cell that is `yes` where this holds, and else `no`. `row` gives what the design adds.
    fn decide(
        &self,
        cells: &mut Cells,
        axes: usize,
        row: &mut impl FnMut(&mut Cells, i16, DeltaSetIndex) -> usize,
        [yes, no]: [usize; 2],
    ) -> usize {
        match self {
            Self::Constant(true) => yes,
            Self::Constant(false) => no,
            Self::Within(axis, ends) => {
                let at = match (*axis as usize) < axes {
                    true => cells.coordinate(*axis),
                    false => 0,
                };
                let [least, most] = ends.map(|end| cells.number(Cells::along(end)));
                let within = cells.step(CELL_UNDER, &[most, at, no, yes]);
                cells.step(CELL_UNDER, &[at, least, no, within])
            }
            Self::Positive(number, by) => {
                let sum = row(cells, *number, *by);
                cells.step(CELL_UNDER, &[0, sum, yes, no])
            }
            Self::All(all) => {
                let all = all.iter().rev();
                all.fold(yes, |yes, one| one.decide(cells, axes, row, [yes, no]))
            }
            Self::Any(any) => {
                let any = any.iter().rev();
                any.fold(no, |no, one| one.decide(cells, axes, row, [yes, no]))
            }
            Self::Not(condition) => condition.decide(cells, axes, row, [no, yes]),
        }
    }
}

/// Where it applies, if none before it does, and the lookups of features there.
pub struct Case {
    pub condition: Condition,
    pub lists: BTreeMap<u16, Vec<u16>>,
}

/// The cell that is one more than the first case that holds, or zero.
pub fn first(
    cases: &[Case],
    cells: &mut Cells,
    axes: usize,
    row: &mut impl FnMut(&mut Cells, i16, DeltaSetIndex) -> usize,
) -> usize {
    let mut first = 0;
    for (i, case) in cases.iter().enumerate().rev() {
        let this = cells.number((i + 1) as f32);
        first = case.condition.decide(cells, axes, row, [this, first]);
    }
    first
}

/// What a font says of features that change, read by hand since parsers do not know all of it.
struct Bytes<'a> {
    all: &'a [u8],
    left: usize,
}

impl Bytes<'_> {
    fn number(&self, at: usize, size: usize) -> Option<usize> {
        let bytes = self.all.get(at..at.checked_add(size)?)?;
        Some(bytes.iter().fold(0, |n, byte| n << 8 | *byte as usize))
    }

    /// Where an offset leads, nowhere for zero.
    fn offset(&self, from: usize, at: usize, size: usize) -> Option<Option<usize>> {
        let offset = self.number(at, size)?;
        Some(if offset == 0 {
            None
        } else {
            Some(from.checked_add(offset)?)
        })
    }

    /// One that is not there holds, and one that cannot be read or is of no known kind does not.
    fn condition(&mut self, at: Option<usize>, depth: usize) -> Result<Condition> {
        let Some(at) = at else {
            return Ok(Condition::Constant(true));
        };
        if self.left == 0 {
            return refuse("conditions that stand for more than 65536 others");
        }
        self.left -= 1;
        let never = Condition::Constant(false);
        if depth == MOST_DEPTH {
            return Ok(never);
        }
        let short = |i: usize| self.number(at + i, 2).map(|v| v as u16);
        Ok(match short(0) {
            Some(1) => match (short(2), short(4), short(6)) {
                (Some(axis), Some(least), Some(most)) => {
                    Condition::Within(axis, [least as i16, most as i16])
                }
                _ => never,
            },
            Some(2) => match (short(2), short(4), short(6)) {
                (Some(number), Some(outer), Some(inner)) => {
                    Condition::Positive(number as i16, DeltaSetIndex { outer, inner })
                }
                _ => never,
            },
            Some(3) => match self.conditions(at, [2, 1, 3], depth)? {
                Some(all) => Condition::All(all),
                None => never,
            },
            Some(4) => match self.conditions(at, [2, 1, 3], depth)? {
                Some(any) => Condition::Any(any),
                None => never,
            },
            Some(5) => match self.offset(at, at + 2, 3) {
                Some(of) => Condition::Not(Box::new(self.condition(of, depth + 1)?)),
                None => never,
            },
            _ => never,
        })
    }

    /// A list by where its count is, and the sizes of that and of offsets.
    fn conditions(
        &mut self,
        table: usize,
        [at, count, size]: [usize; 3],
        depth: usize,
    ) -> Result<Option<Vec<Condition>>> {
        let first = table + at + count;
        let Some(count) = self.number(table + at, count) else {
            return Ok(None);
        };
        let mut all = Vec::new();
        for i in 0..count {
            let Some(at) = self.offset(table, first + i * size, size) else {
                return Ok(None);
            };
            all.push(self.condition(at, depth + 1)?);
        }
        Ok(Some(all))
    }

    /// Where the table starts.
    fn start(&self) -> Option<usize> {
        let is_newer = self.number(0, 2)? == 1 && self.number(2, 2)? >= 1;
        let start = self.offset(0, 10, 4)?.filter(|_| is_newer)?;
        (self.number(start, 2)? == 1).then_some(start)
    }

    /// The condition of every record.
    fn records(&mut self) -> Result<Vec<Condition>> {
        let mut records = Vec::new();
        let start = self.start().unwrap_or(self.all.len());
        for i in 0..self.number(start + 4, 4).unwrap_or(0) {
            let Some(set) = self.offset(start, start + 8 + i * 8, 4) else {
                break;
            };
            records.push(match set {
                None => Condition::Constant(true),
                Some(set) => match self.conditions(set, [0, 2, 4], 0)? {
                    Some(all) => Condition::All(all),
                    None => Condition::Constant(false),
                },
            });
        }
        Ok(records)
    }

    /// Lookups that features gain one by one, for the first record of each feature.
    fn gains(&self) -> Option<BTreeMap<u16, Gains>> {
        let start = self.start()?;
        let mut all = BTreeMap::new();
        if self.number(start + 2, 2)? == 0 {
            return Some(all);
        }
        let at = start + 8 + self.number(start + 4, 4)?.checked_mul(8)?;
        for i in 0..self.number(at, 4)? {
            let at = at + 4 + i * 6;
            let feature = self.number(at, 2)? as u16;
            let mut gains = Gains::default();
            if let Some(table) = self.offset(start, at + 2, 4)? {
                gains.keeps = self.number(table + 4, 2)? & 1 != 0;
                for i in 0..self.number(table + 6, 4)? {
                    let at = table + 10 + i * 8;
                    let condition = self.offset(table, at, 4)?;
                    let mut lookups = Vec::new();
                    if let Some(list) = self.offset(table, at + 4, 4)? {
                        for i in 0..self.number(list, 2)? {
                            lookups.push(self.number(list + 2 + i * 2, 2)? as u16);
                        }
                    }
                    gains.lookups.push((condition, lookups));
                }
            }
            all.entry(feature).or_insert(gains);
        }
        Some(all)
    }
}

/// What stands in for the lookups of a feature.
#[derive(Default)]
struct Gains {
    /// Whether its own stay.
    keeps: bool,
    /// Where a condition is, if there is one, and the lookups it asks for.
    lookups: Vec<(Option<usize>, Vec<u16>)>,
}

impl Gains {
    /// The lookups of a feature that had others, by the places of the conditions that hold.
    fn apply(&self, before: Vec<u16>, that_hold: &BTreeSet<usize>) -> Vec<u16> {
        let mut all = if self.keeps { before } else { Vec::new() };
        let holds = |at: &Option<usize>| at.is_none_or(|at| that_hold.contains(&at));
        let more = self.lookups.iter().filter(|(at, _)| holds(at));
        all.extend(more.flat_map(|(_, lookups)| lookups));
        all
    }
}

fn bytes(all: &[u8]) -> Bytes<'_> {
    Bytes {
        all,
        left: MOST_CONDITIONS,
    }
}

/// Lookups of a layout table that features gain one by one.
pub fn gained(table: &[u8]) -> BTreeSet<u16> {
    let gains = bytes(table).gains().unwrap_or_default();
    let lists = gains.into_values().flat_map(|gains| gains.lookups);
    lists.flat_map(|(_, lookups)| lookups).collect()
}

pub fn read(font: &FontRef, ir: Ir, table: usize) -> Result<Vec<Case>> {
    let lists = match ir.section(table) {
        0 => return Ok(Vec::new()),
        section => ir.tagged(ir.d(section + 2)),
    };
    let tag = Tag::new(if table == S_GSUB { b"GSUB" } else { b"GPOS" });
    let Some(data) = font.data_for_tag(tag) else {
        return Ok(Vec::new());
    };
    let mut bytes = bytes(data.as_bytes());
    let words = |list: usize| ir.words(list + 1, ir.w(list) as usize).to_vec();
    // The front end has read the substitutions.
    let instead = substitutions(ir, table).into_iter().map(|at| {
        let of = |i: usize| (ir.w(at + 1 + i * 3), words(ir.d(at + 2 + i * 3)));
        (0..ir.w(at) as usize).map(of).collect()
    });
    let records = bytes.records()?.into_iter().zip(instead);
    let mut cases: Vec<Case> = records
        .map(|(condition, lists)| Case { condition, lists })
        .collect();
    let gains = bytes.gains().unwrap_or_default();
    if gains.is_empty() {
        return Ok(cases);
    }
    cases.push(Case {
        condition: Condition::Constant(true),
        lists: BTreeMap::new(),
    });
    let own = |feature: u16| {
        lists
            .get(feature as usize)
            .map_or(Vec::new(), |f| words(f.1))
    };
    with_gains(&mut bytes, &cases, &gains, own)
}

/// Every way in which the conditions of single lookups can come out together, and in each of those
/// the cases there are without them. `own` gives the lookups a feature has by default.
fn with_gains(
    bytes: &mut Bytes,
    cases: &[Case],
    gains: &BTreeMap<u16, Gains>,
    own: impl Fn(u16) -> Vec<u16>,
) -> Result<Vec<Case>> {
    let places = gains.values().flat_map(|gains| &gains.lookups);
    let places: BTreeSet<usize> = places.filter_map(|(at, _)| *at).collect();
    let count = 1usize.checked_shl(places.len() as u32).unwrap_or(0);
    let all = count.checked_mul(cases.len());
    if count == 0 || all.is_none_or(|all| all > MOST_CASES) {
        return refuse("too many conditions on single lookups");
    }
    // Each with its opposite.
    let mut conditions = Vec::new();
    for at in &places {
        let condition = bytes.condition(Some(*at), 0)?;
        conditions.push([Condition::Not(Box::new(condition.clone())), condition]);
    }
    let mut both = Vec::new();
    for ways in 0..count {
        let holds = |i: usize| ways >> i & 1;
        let ways = conditions.iter().enumerate();
        let ways: Vec<_> = ways.map(|(i, both)| both[holds(i)].clone()).collect();
        let that_hold = places.iter().enumerate().filter(|(i, _)| holds(*i) == 1);
        let that_hold: BTreeSet<usize> = that_hold.map(|(_, at)| *at).collect();
        for case in cases {
            let mut all = ways.clone();
            all.push(case.condition.clone());
            let mut lists = case.lists.clone();
            for (feature, gains) in gains {
                let before = lists.remove(feature).unwrap_or_else(|| own(*feature));
                lists.insert(*feature, gains.apply(before, &that_hold));
            }
            both.push(Case {
                condition: Condition::All(all),
                lists,
            });
        }
    }
    Ok(both)
}

/// Where the front end put the substitutions of a table's records.
fn substitutions(ir: Ir, table: usize) -> Vec<usize> {
    let at = match ir.section(table) {
        0 => 0,
        section => ir.d(section + 6),
    };
    let count = if at == 0 { 0 } else { ir.w(at) as usize };
    (0..count).map(|i| ir.d(at + 3 + i * 4)).collect()
}
