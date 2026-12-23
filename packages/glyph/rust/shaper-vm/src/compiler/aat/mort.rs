//! The older `mort` table. Its machines count states and lists by bytes from the head of the
//! subtable, classes and cells are bytes, and a machine can have states before the first one.
//! What its subtables do is what those of `morx` do.

use super::*;
use std::cell::RefCell;

/// A subtable from its head to the end of the table: fonts read past the ends of subtables.
#[derive(Clone, Copy)]
struct Bytes<'a>(&'a [u8]);

impl Bytes<'_> {
    fn number(&self, at: usize, size: usize) -> Option<u32> {
        let bytes = self.0.get(at..at.checked_add(size)?)?;
        Some(bytes.iter().fold(0, |n, byte| n << 8 | *byte as u32))
    }
    fn word(&self, at: usize) -> Option<u16> {
        Some(self.number(at, 2)? as u16)
    }
    /// A field of the head, which was checked.
    fn field(&self, number: usize) -> usize {
        self.word(number * 2).unwrap_or(0) as usize
    }
    /// A word of the list that starts at `list`, named by a place in the subtable.
    fn listed(&self, list: usize, place: i64) -> Option<u16> {
        let into = usize::try_from(place - list as i64).ok()?;
        self.word(list + into / 2 * 2)
    }
}

struct States<'a> {
    bytes: Bytes<'a>,
    /// States by the number they are given here, in the order they are met.
    numbers: RefCell<Vec<i32>>,
}

impl<'a> States<'a> {
    fn new(bytes: Bytes<'a>) -> Self {
        let numbers = RefCell::new(vec![0]);
        Self { bytes, numbers }
    }

    fn all_classes(&self) -> impl Iterator<Item = (u16, u16)> + '_ {
        let at = self.bytes.field(1);
        let [first, count] = [at, at + 2].map(|at| self.bytes.word(at).unwrap_or(0));
        (first..=u16::MAX)
            .zip(at + 4..at + 4 + count as usize)
            .filter_map(|(glyph, at)| Some((glyph, self.bytes.number(at, 1)? as u16)))
    }
}

impl<T: FixedSize + bytemuck::AnyBitPattern> super::States<T> for States<'_> {
    const CAN_IDLE: bool = false;

    fn count(&self) -> usize {
        self.bytes.field(0)
    }
    fn classes(&self) -> Map {
        self.all_classes().collect()
    }
    fn listed(&self, _: u32, is_wanted: &dyn Fn(u16) -> bool) -> BTreeSet<u16> {
        let all = self.all_classes().filter(|(_, class)| is_wanted(*class));
        all.map(|(glyph, _)| glyph).collect()
    }
    fn all_listed(&self, _: u32) -> BTreeSet<u16> {
        super::States::<T>::listed(self, 0, &|class| class != OUTSIDE)
    }
    fn entry(&self, state: u16, class: u16) -> Option<StateEntry<T>> {
        let [classes, _, states_at, entries_at] = [0, 1, 2, 3].map(|i| self.bytes.field(i) as i32);
        let class = if (class as i32) < classes {
            class
        } else {
            OUTSIDE
        };
        let state = *self.numbers.borrow().get(state as usize)?;
        let cell = usize::try_from(states_at + state * classes + class as i32).ok()?;
        let entry = self.bytes.number(cell, 1)? as usize;
        let at = entries_at as usize + entry * StateEntry::<T>::RAW_BYTE_LEN;
        let mut entry = StateEntry::<T>::read(FontData::new(self.bytes.0.get(at..)?)).ok()?;
        let next = (entry.new_state as i32 - states_at) / classes;
        entry.new_state = position(&mut self.numbers.borrow_mut(), next) as u16;
        Some(entry)
    }
}

/// Glyphs are replaced by a word of the subtable, whose place is a number of words added to the
/// number of the glyph.
struct Contextual {
    offsets: Vec<i16>,
}

impl Lower<morx::ContextualEntryData> for Contextual {
    fn acts(entry: &StateEntry<morx::ContextualEntryData>) -> bool {
        entry.payload.mark_index.get() != 0 || entry.payload.current_index.get() != 0
    }
    fn actions(
        &mut self,
        entry: &StateEntry<morx::ContextualEntryData>,
        at_end: bool,
    ) -> Result<Vec<Action>> {
        let both = [
            (At::Mark, entry.payload.mark_index),
            (At::Here, entry.payload.current_index),
        ];
        let both = both.map(|(at, offset)| (at, offset.get() as i16));
        let replacements = both.into_iter().filter(|(_, offset)| *offset != 0);
        let mut actions: Vec<_> = replacements
            .map(|(at, offset)| Action::Replace(at, position(&mut self.offsets, offset)))
            .collect();
        if entry.flags & MARKS != 0 {
            actions.push(Action::Mark);
        }
        Ok(guard(actions, at_end))
    }
}

/// Fills in what a contextual machine replaces, for the glyphs it can do that to. Others would be
/// taken to have whatever is stored where a word of theirs would be.
fn replacements(bytes: Bytes, offsets: &[i16], machine: &mut Machine, glyphs: u32) {
    let list = bytes.field(4);
    let has = |column: usize, wanted: fn(&Action) -> bool| {
        let edges = machine.table.iter().map(|row| &machine.edges[row[column]]);
        edges.flat_map(|edge| &edge.actions).any(wanted)
    };
    let replaces = |action: &Action| matches!(action, Action::Replace(At::Here, _));
    let touches = |action: &Action| matches!(action, Action::Replace(At::Here, _) | Action::Mark);
    // At the end of the text the last glyph is replaced, whatever its class, and until a place is
    // marked the first one is.
    let is_any = has(END, replaces) || replaces_unmarked(machine);
    let columns: Vec<bool> = (0..machine.starts.len())
        .map(|column| is_any || has(column, touches))
        .collect();
    let known = machine.class_of.keys().copied();
    let all = (0..=DELETED).take(glyphs as usize).chain(known);
    let mut to_do: Vec<u16> = all
        .chain([DELETED])
        .filter(|glyph| columns[machine.column(*glyph)])
        .collect();
    let mut seen: BTreeSet<u16> = to_do.iter().copied().collect();
    let mut maps = vec![Map::new(); offsets.len()];
    while let Some(glyph) = to_do.pop() {
        for (map, offset) in maps.iter_mut().zip(offsets) {
            let place = (*offset as i64 + glyph as i64) * 2;
            let new = bytes.listed(list, place).filter(|new| *new != 0);
            let Some(new) = new else { continue };
            map.insert(glyph, new);
            if seen.insert(new) {
                to_do.push(new);
            }
        }
    }
    machine.maps = maps;
}

/// Whether the machine can replace a marked glyph before it marks one.
fn replaces_unmarked(machine: &Machine) -> bool {
    let mut met = BTreeSet::from([0]);
    let mut to_do = vec![0];
    while let Some(state) = to_do.pop() {
        for edge in machine.table[state]
            .iter()
            .map(|edge| &machine.edges[*edge])
        {
            let has = |wanted: fn(&Action) -> bool| edge.actions.iter().any(wanted);
            if !has(|a| *a == Action::NeedsMark)
                && has(|a| matches!(a, Action::Replace(At::Mark, _)))
            {
                return true;
            }
            if !has(|a| *a == Action::Mark) && !edge.halts && met.insert(edge.next) {
                to_do.push(edge.next);
            }
        }
    }
    false
}

struct Ligature<'a> {
    bytes: Bytes<'a>,
    /// Where the components of each map start, less the glyph, and whether the sum ends with them.
    maps: Vec<(i32, bool)>,
}

impl<T> Lower<T> for Ligature<'_> {
    fn acts(entry: &StateEntry<T>) -> bool {
        entry.flags & 0x3FFF != 0
    }
    fn actions(&mut self, entry: &StateEntry<T>, at_end: bool) -> Result<Vec<Action>> {
        let mut actions = Vec::new();
        if at_end {
            return Ok(actions);
        }
        if entry.flags & MARKS != 0 {
            actions.push(Action::Push);
        }
        if <Self as Lower<T>>::acts(entry) {
            let list = self.bytes.field(4);
            let into = (entry.flags as usize & 0x3FFF).checked_sub(list);
            let from = into.map(|into| list + into / 4 * 4);
            let word = |at| from.and_then(|from| self.bytes.number(from + at * 4, 4));
            let (terms, falls_short) = terms(word, &mut self.maps, |offset, ends| (offset, ends))?;
            let is_sum = |term: &Term| term.ends_sum;
            // The sum becomes a number of a ligature, and goes on from there.
            if terms.iter().position(is_sum) < terms.len().checked_sub(1)
                && terms.iter().any(is_sum)
            {
                return refuse("a list of mort ligature actions that goes on after a ligature");
            }
            actions.push(Action::Fold(terms, falls_short));
        }
        Ok(actions)
    }
}

/// The chains of a `mort` table that was checked.
pub fn substitutions(bytes: &[u8], glyphs: u32) -> Result<Vec<Chain>> {
    let table = Bytes(bytes);
    let number = |at: usize, size: usize| {
        let number = table.number(at, size);
        number.or_refuse("a mort table that ends too early")
    };
    let mut chains = Vec::new();
    let mut start = 8;
    for _ in 0..number(4, 4)? {
        let features = number(start + 8, 2)? as usize;
        let mut switches = Vec::new();
        for feature in 0..features {
            let at = start + 12 + feature * 12;
            switches.push(Switch {
                kind: number(at, 2)? as u16,
                setting: number(at + 2, 2)? as u16,
                add: number(at + 4, 4)?,
                keep: number(at + 8, 4)?,
            });
        }
        let mut at = start + 12 + features * 12;
        let mut substitutions = Vec::new();
        for _ in 0..number(start + 10, 2)? {
            let coverage = number(at + 2, 2)?;
            let own = Bytes(bytes.get(at + 8..).unwrap_or(&[]));
            if let Some((rewrite, starts)) = rewrite(own, coverage as u8, glyphs)? {
                let (along, backward) = ways(coverage >> 8);
                substitutions.push(Substitution {
                    flags: number(at + 4, 4)?,
                    along,
                    backward,
                    rewrite,
                    starts,
                });
            }
            at += number(at, 2)? as usize;
        }
        chains.push(Chain {
            default: number(start, 4)?,
            switches,
            substitutions,
            looks_again: true,
        });
        start += number(start + 4, 4)? as usize;
    }
    Ok(chains)
}

/// `None` for a kind there is not.
fn rewrite(bytes: Bytes, kind: u8, glyphs: u32) -> Result<Option<(Rewrite, BTreeSet<u16>)>> {
    type NoPayload = read_fonts::tables::aat::NoPayload;
    let states = States::new(bytes);
    let (machine, anew) = match kind {
        0 => {
            let lower = &mut Rearrangement;
            (machine::<NoPayload, _>(&states, glyphs, lower)?, false)
        }
        1 => {
            let mut lower = Contextual {
                offsets: Vec::new(),
            };
            let mut machine = machine(&states, glyphs, &mut lower)?;
            replacements(bytes, &lower.offsets, &mut machine, glyphs);
            (machine, false)
        }
        2 => {
            let mut lower = Ligature {
                bytes,
                maps: Vec::new(),
            };
            let mut machine = machine::<NoPayload, _>(&states, glyphs, &mut lower)?;
            let [components_at, ligatures_at] = [5, 6].map(|i| bytes.field(i));
            let component = |(offset, _): &(i32, bool), glyph: u16| {
                let number = (glyph as u32).wrapping_add(*offset as u32);
                bytes.listed(components_at, number as i64 * 2)
            };
            let ligature = |sum: usize| bytes.word(ligatures_at + sum / 2 * 2);
            components(&lower.maps, component, ligature, ligatures_at, &mut machine);
            // Sums are places from the head, and here count from the first ligature.
            for (map, (_, ends)) in machine.maps.iter_mut().zip(&lower.maps) {
                let values = map.values_mut().filter(|_| *ends);
                values.for_each(|value| *value = value.wrapping_sub(ligatures_at as u16));
            }
            (machine, true)
        }
        4 => {
            let lookup = LookupU16::read(FontData::new(bytes.0));
            let lookup = lookup.or_refuse("a mort lookup that cannot be read")?;
            return Ok(Some(each(&lookup, glyphs)));
        }
        5 => {
            let all = bytes.0.get(bytes.field(4)..).unwrap_or(&[]);
            let all = FontData::new(all).read_array(0..all.len() / 2 * 2);
            let mut lower = Insertion(all.or_refuse("a mort list of glyphs to insert")?);
            (machine(&states, glyphs, &mut lower)?, true)
        }
        _ => return Ok(None),
    };
    let starts = starts_of(&machine);
    Ok(Some((Rewrite::Machine(machine, anew), starts)))
}
