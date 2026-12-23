//! Reads Apple's layout tables into machines over glyph classes.
//!
//! A machine is a class for each glyph and an edge for each state and class. An edge says where to
//! go, whether the glyph is looked at again, whether a line can break before it, and what to do.
//! The kinds of subtable differ only in what their edges do, so each is lowered to one short list
//! of actions, and nothing after this module knows which kind it came from.
//!
//! Tables are read with the parser the reference uses and queried for every glyph and every state
//! that can be reached, so a malformed table means here what it means there. States nothing leads
//! to, classes that act alike and states that act alike are gone from the result.

use super::{languages, refuse, sound, OrRefuse, Result};
use read_fonts::tables::aat::{ExtendedStateTable, Lookup, LookupU16, LookupValue, StateEntry};
use read_fonts::tables::ankr::Ankr;
use read_fonts::tables::feat::FeatureName;
use read_fonts::tables::trak::TrackData;
use read_fonts::tables::{kerx, morx};
use read_fonts::types::{BigEndian, FixedSize, GlyphId, Tag};
use read_fonts::{FontData, FontRead, FontReadWithArgs, FontRef, TableProvider};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::hash::Hash;

mod mort;

/// The glyph that stands for a deleted one.
pub const DELETED: u16 = 0xFFFF;
/// The column of the end of the text, and those of glyphs without a class and deleted ones before
/// columns are merged.
pub const END: usize = 0;
const OUTSIDE: u16 = 1;
const GONE: u16 = 2;
/// Cells a machine may have before states and columns are merged.
const MOST_CELLS: usize = 1 << 24;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum At {
    /// The place that was marked, or the first one.
    Mark,
    /// The current glyph, or the last one at the end of the text.
    Here,
}

/// What an edge does, in order. Places are counted among the glyphs written so far.
#[derive(Clone, PartialEq, Eq, Hash, Debug)]
pub enum Action {
    /// Stops here unless a place was marked before.
    NeedsMark,
    /// Marks the place the edge started at.
    Mark,
    /// Ends the marked range after the current glyph.
    Close,
    /// Takes glyphs from the ends of the marked range to the other end: how many from the start and
    /// from the end, and whether each lot is flipped.
    Swap([u8; 2], [bool; 2]),
    /// Replaces a glyph by what a map says of it, if anything.
    Replace(At, usize),
    /// Puts glyphs beside another: whether before it.
    Insert(At, bool, Vec<u16>),
    /// Remembers the place.
    Push(Push),
    /// Forgets all places.
    Clear,
    /// Takes places back, adding up what a map says of the glyph at each. Where a term ends a sum,
    /// the glyph there becomes what the sum stands for, and those after it that were remembered are
    /// deleted.
    /// The flag says that the list ends without its last term, and then takes one more place back.
    Fold(Vec<Term>, bool),
    /// Takes places back and moves the glyph at each. An odd number is the last. With more places
    /// than numbers it only forgets them all.
    Shift(Vec<i16>),
    /// Moves the glyphs at the last eight places, going back from the last and around. They start
    /// out full of the first place of all, and none is forgotten.
    Retrace(Vec<i16>),
    /// Attaches the glyph to the marked one, moved by so much, or with a point of each in the same
    /// place, or as it is.
    Hang(Hang),
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Push {
    Always,
    /// However often the edge stays there.
    Once,
    /// Or forgets all when that is one too many.
    AmongFew,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct Term {
    pub map: usize,
    pub ends_sum: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Hang {
    By(i32, i32),
    /// Maps of points, of the marked glyph and of this one. A glyph without a point has it at the
    /// origin.
    Points(usize, usize),
    /// The font does not say how: the rest of the edge is left out once a place is marked.
    Missing,
}

#[derive(Clone, PartialEq, Eq, Hash, Default, Debug)]
pub struct Edge {
    pub next: usize,
    /// The machine stops, and nothing else counts.
    pub halts: bool,
    /// The glyph is looked at again.
    pub stays: bool,
    /// The text cannot be broken before the glyph.
    pub cuts: bool,
    /// The reference takes it for one that does something.
    pub acts: bool,
    pub actions: Vec<Action>,
}

/// Numbers by glyph.
pub type Map = BTreeMap<u16, u16>;
pub type Points = BTreeMap<u16, (i16, i16)>;

#[derive(Clone, Default)]
pub struct Machine {
    /// Columns of the glyphs that have one, and the column of the rest.
    pub class_of: Map,
    pub outside: u16,
    /// By column: whether the machine is worth running for a glyph in it. Glyphs without a column
    /// never are.
    pub starts: Vec<bool>,
    /// Edges by state, then column.
    pub table: Vec<Vec<usize>>,
    pub edges: Vec<Edge>,
    pub maps: Vec<Map>,
    pub points: Vec<Points>,
    /// Glyphs by sum.
    pub sums: Vec<u16>,
    /// Cells of the table in the font that can be reached, before merging.
    pub cells: usize,
    /// The reference leaves it out for text without a glyph it does anything at.
    pub can_idle: bool,
}

impl Machine {
    pub fn column(&self, glyph: u16) -> usize {
        self.class_of.get(&glyph).copied().unwrap_or(self.outside) as usize
    }
    pub fn starts_at(&self, glyph: u16) -> bool {
        self.class_of
            .get(&glyph)
            .is_some_and(|class| self.starts[*class as usize])
    }
    /// Glyphs the reference takes the machine to do something at, in some state.
    pub fn does(&self) -> BTreeSet<u16> {
        let acts = |column| (0..self.table.len()).any(|state| self.edge(state, column).acts);
        let acts: Vec<bool> = (0..self.starts.len()).map(acts).collect();
        let glyphs = 0..=DELETED;
        glyphs.filter(|glyph| acts[self.column(*glyph)]).collect()
    }
    pub fn edge(&self, state: usize, column: usize) -> &Edge {
        &self.edges[self.table[state][column]]
    }
}

pub struct Substitution {
    /// Runs when the chain's flags have one of these.
    pub flags: u32,
    /// Whether it applies to horizontal and to vertical text.
    pub along: [bool; 2],
    /// Whether it runs from the end of the text in left-to-right and in right-to-left text.
    pub backward: [bool; 2],
    pub rewrite: Machine,
    /// Glyphs it is worth running for.
    pub starts: BTreeSet<u16>,
}

/// What a request for a feature setting does to a chain's flags.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Switch {
    pub kind: u16,
    pub setting: u16,
    pub keep: u32,
    pub add: u32,
}

pub struct Chain {
    pub default: u32,
    pub switches: Vec<Switch>,
    pub substitutions: Vec<Substitution>,
    /// Each is worth running only for glyphs there are as it starts, not for ones there were.
    pub looks_again: bool,
}

/// Values by row and column of the glyphs that have one. Other glyphs do not kern.
pub struct Pairs {
    pub rows: Map,
    pub columns: Map,
    pub cells: Vec<Vec<i32>>,
}

pub enum Kerning {
    Pairs(Pairs),
    Machine(Machine),
}

pub struct Placement {
    pub horizontal: bool,
    /// Moves glyphs across the line.
    pub crosses: bool,
    /// Runs without the kerning feature.
    pub is_unasked: bool,
    /// Whether it runs from the end of the text in left-to-right and in right-to-left text.
    pub backward: [bool; 2],
    pub kerning: Kerning,
    pub starts: BTreeSet<u16>,
}

// How entries of any extended state table say that they mark a place and that they stay.
const MARKS: u16 = 0x8000;
const STAYS: u16 = 0x4000;

/// What one kind of subtable makes of its entries.
trait Lower<T> {
    fn acts(entry: &StateEntry<T>) -> bool;
    /// The actions of an entry, met at the end of the text or before.
    fn actions(&mut self, entry: &StateEntry<T>, at_end: bool) -> Result<Vec<Action>>;
}

/// A state table, of either way to write one.
trait States<T> {
    /// Whether the reference leaves such machines out: see `can_idle`.
    const CAN_IDLE: bool;
    /// How many classes there are.
    fn count(&self) -> usize;
    fn classes(&self) -> Map;
    /// Glyphs listed with a class that is wanted.
    fn listed(&self, glyphs: u32, is_wanted: &dyn Fn(u16) -> bool) -> BTreeSet<u16>;
    fn all_listed(&self, glyphs: u32) -> BTreeSet<u16>;
    /// States are numbered from the one it starts in.
    fn entry(&self, state: u16, class: u16) -> Option<StateEntry<T>>;
}

impl<T: FixedSize + bytemuck::AnyBitPattern> States<T> for ExtendedStateTable<'_, T> {
    const CAN_IDLE: bool = true;

    fn count(&self) -> usize {
        self.n_classes
    }
    fn classes(&self) -> Map {
        values(&self.class_table)
    }
    fn listed(&self, glyphs: u32, is_wanted: &dyn Fn(u16) -> bool) -> BTreeSet<u16> {
        listed::<u16>(&self.class_table.lookup, glyphs, is_wanted)
    }
    fn all_listed(&self, glyphs: u32) -> BTreeSet<u16> {
        all_listed::<u16>(&self.class_table.lookup, glyphs)
    }
    fn entry(&self, state: u16, class: u16) -> Option<StateEntry<T>> {
        ExtendedStateTable::entry(self, state, class).ok()
    }
}

/// The reference looks at what the classes of larger tables do no closer.
const MOST_SORTED: usize = 512;

/// Glyphs a lookup lists, as the reference collects them: by going through the segments, which in
/// a malformed table need not be what a search would find.
fn listed<T: LookupValue>(
    lookup: &Lookup,
    glyphs: u32,
    mut is_wanted: impl FnMut(T) -> bool,
) -> BTreeSet<u16> {
    let mut set = BTreeSet::new();
    match lookup {
        Lookup::Format0(l) => {
            for (i, value) in l.values::<T>().unwrap_or(&[]).iter().enumerate() {
                if i < glyphs.min(0x10000) as usize && is_wanted(value.get()) {
                    set.insert(i as u16);
                }
            }
        }
        Lookup::Format2(l) => {
            for segment in l.segments::<T>().unwrap_or(&[]) {
                let (first, value) = (segment.first_glyph.get(), segment.value);
                if first != DELETED && is_wanted(value.get()) {
                    set.extend(first..=segment.last_glyph.get());
                }
            }
        }
        Lookup::Format4(l) => {
            for (at, segment) in l.segments().iter().enumerate() {
                let first = segment.first_glyph();
                if first == DELETED {
                    continue;
                }
                for (i, value) in l.segment_values::<T>(at).unwrap_or(&[]).iter().enumerate() {
                    if is_wanted(value.get()) {
                        set.extend(u16::try_from(first as usize + i));
                    }
                }
            }
        }
        Lookup::Format6(l) => {
            for entry in l.entries::<T>().unwrap_or(&[]) {
                let (glyph, value) = (entry.glyph.get(), entry.value);
                if is_wanted(value.get()) && glyph != DELETED {
                    set.insert(glyph);
                }
            }
        }
        Lookup::Format8(l) => {
            let first = l.first_glyph();
            for (i, value) in l.value_array().iter().enumerate() {
                if first != DELETED && is_wanted(T::from_u16(value.get())) {
                    set.extend(u16::try_from(first as usize + i));
                }
            }
        }
        Lookup::Format10(l) => {
            let first = l.first_glyph();
            for i in 0..l.glyph_count() {
                // The reference wraps the index too.
                let value = l.value::<T>(first.wrapping_add(i));
                if first != DELETED && value.is_ok_and(&mut is_wanted) {
                    set.extend(first.checked_add(i));
                }
            }
        }
    }
    set
}

/// The same without a filter, for which the reference takes shorter ways.
fn all_listed<T: LookupValue>(lookup: &Lookup, glyphs: u32) -> BTreeSet<u16> {
    let range = |first: u16, count: usize| -> BTreeSet<u16> {
        let last = first as usize + count.max(1) - 1;
        (first..=last.min(0xFFFF) as u16).collect()
    };
    match lookup {
        Lookup::Format0(_) => range(0, glyphs as usize),
        Lookup::Format4(l) => l
            .segments()
            .iter()
            .filter(|s| s.first_glyph() != DELETED)
            .flat_map(|s| s.first_glyph()..=s.last_glyph())
            .collect(),
        Lookup::Format8(l) if l.first_glyph() != DELETED => {
            range(l.first_glyph(), l.value_array().len())
        }
        Lookup::Format10(l) if l.first_glyph() != DELETED => {
            range(l.first_glyph(), l.glyph_count() as usize)
        }
        Lookup::Format8(_) | Lookup::Format10(_) => BTreeSet::new(),
        _ => listed::<T>(lookup, glyphs, |_| true),
    }
}

/// What a lookup says of a glyph where its values can have any width, and zero where it does not.
/// Lists from one glyph on have values as wide as `size`, not of two bytes at most.
fn any_value<T: LookupValue + Into<u32>>(lookup: &Lookup, size: usize, glyph: u16) -> u32 {
    let from = |first: u16| glyph.checked_sub(first).map(usize::from);
    let number = |data: FontData, at: usize, size: usize| {
        let bytes = data.as_bytes().get(at..at + size)?;
        Some(bytes.iter().fold(0, |n, byte| n << 8 | *byte as u32))
    };
    let found = match lookup {
        Lookup::Format8(l) => {
            let place = from(l.first_glyph()).filter(|i| *i < l.glyph_count() as usize);
            place.and_then(|i| number(l.offset_data(), 6 + i * size, size))
        }
        Lookup::Format10(l) => {
            let place = from(l.first_glyph()).filter(|i| *i < l.glyph_count() as usize);
            let size = l.unit_size() as usize;
            place.and_then(|i| number(l.offset_data(), 8 + i * size, size))
        }
        _ if glyph == DELETED => None,
        _ => lookup.value::<T>(glyph).ok().map(T::into),
    };
    found.unwrap_or(0)
}

/// What a lookup says of every glyph.
fn values(lookup: &LookupU16) -> Map {
    let all = (0..=DELETED).filter_map(|glyph| Some((glyph, value(lookup, glyph)?)));
    all.collect()
}

/// What a lookup says of a glyph: nothing where its values can have any width, which HarfBuzz
/// reads only for some distances. It does count the glyphs of such a lookup as listed.
fn value(lookup: &LookupU16, glyph: u16) -> Option<u16> {
    let ends_list = |words: &[u16]| words.iter().all(|word| *word == DELETED);
    // The number of the deleted glyph also ends lists, and then has no value.
    let is_end = glyph == DELETED
        && match &lookup.lookup {
            Lookup::Format2(l) => {
                let last = l.segments::<u16>().ok().and_then(|all| all.last());
                last.is_some_and(|s| ends_list(&[s.first_glyph.get(), s.last_glyph.get()]))
            }
            Lookup::Format4(l) => {
                let last = l.segments().last();
                last.is_some_and(|s| ends_list(&[s.first_glyph(), s.last_glyph()]))
            }
            Lookup::Format6(l) => {
                let last = l.entries::<u16>().ok().and_then(|all| all.last());
                last.is_some_and(|entry| ends_list(&[entry.glyph.get()]))
            }
            _ => false,
        };
    let is_known = !matches!(lookup.lookup, Lookup::Format10(_));
    (is_known && !is_end).then(|| lookup.value(glyph).ok())?
}

fn numbers<K: Eq + Hash + Clone>(keys: impl Iterator<Item = K>) -> (Vec<usize>, Vec<K>) {
    let mut known: HashMap<K, usize> = HashMap::new();
    let mut order = Vec::new();
    let numbers = keys.map(|key| {
        *known.entry(key.clone()).or_insert_with(|| {
            order.push(key);
            order.len() - 1
        })
    });
    (numbers.collect(), order)
}

fn machine<T, L: Lower<T>>(table: &impl States<T>, glyphs: u32, lower: &mut L) -> Result<Machine> {
    let mut class_of = table.classes();
    class_of.insert(DELETED, GONE);
    // Classes in use, by column. The end of the text and glyphs without a class come first; a
    // glyph can be given their classes too, and then differs in whether it can start.
    let entry = |state: usize, class: u16| table.entry(u16::try_from(state).ok()?, class);
    let begins = |class: u16| {
        (class as usize) < table.count()
            && entry(0, class).is_some_and(|entry| {
                entry.new_state != 0 || entry.flags & MARKS != 0 || L::acts(&entry)
            })
    };
    let is_sorted = table.count() <= MOST_SORTED;
    let mut starts = if is_sorted {
        table.listed(glyphs, &begins)
    } else {
        table.all_listed(glyphs)
    };
    if is_sorted && begins(GONE) {
        starts.insert(DELETED);
    }
    for glyph in &starts {
        class_of.entry(*glyph).or_insert(OUTSIDE);
    }
    // A glyph can have the class of the end, whose actions then differ.
    let kinds = class_of
        .iter()
        .map(|(glyph, class)| (*class, starts.contains(glyph), false));
    let first = [(0, false, true), (OUTSIDE, false, false)];
    let (columns, classes) = numbers(first.into_iter().chain(kinds));
    for (class, column) in class_of.values_mut().zip(&columns[2..]) {
        *class = *column as u16;
    }
    let can_idle = can_idle::<T, L, _>(table);
    let mut numbered: HashMap<u16, usize> = HashMap::from([(0, 0)]);
    let mut states = vec![0u16];
    let mut cells: Vec<Vec<Edge>> = Vec::new();
    while let Some(&state) = states.get(cells.len()) {
        if states.len() * classes.len() > MOST_CELLS {
            return refuse("a state machine too large to compile");
        }
        let state_at = state as usize;
        // The reference reads the end of the first states ahead, and takes a missing entry for
        // one that does nothing; not so later.
        let end_is_safe = entry(state_at, 0).map_or(state < 64, |end| !L::acts(&end));
        let mut row = Vec::with_capacity(classes.len());
        for column in 0..classes.len() {
            let (class, _, at_end) = classes[column];
            let Some(found) = entry(state_at, class) else {
                row.push(Edge {
                    halts: true,
                    ..Edge::default()
                });
                continue;
            };
            let stays = found.flags & STAYS != 0;
            let as_from_start = || {
                entry(0, class).is_some_and(|start| {
                    !L::acts(&start)
                        && start.new_state == found.new_state
                        && (start.flags & STAYS != 0) == stays
                })
            };
            let is_safe = !L::acts(&found)
                && (state == 0 || stays && found.new_state == 0 || as_from_start())
                && end_is_safe;
            let actions = lower.actions(&found, at_end)?;
            // At the end there is nothing left to go on with, unless something was put there.
            let goes_on = !at_end || actions.iter().any(|a| matches!(a, Action::Insert(..)));
            let next = if goes_on {
                *numbered.entry(found.new_state).or_insert_with(|| {
                    states.push(found.new_state);
                    states.len() - 1
                })
            } else {
                0
            };
            row.push(Edge {
                next,
                halts: false,
                stays: stays && goes_on,
                cuts: !is_safe && !at_end,
                acts: can_idle && L::acts(&found),
                actions,
            });
        }
        cells.push(row);
    }
    let starts: Vec<bool> = classes.iter().map(|class| class.1).collect();
    Ok(Machine {
        can_idle,
        ..merge(class_of, &starts, cells)
    })
}

/// Whether the glyphs a machine does something at can be listed: not where it can at the end of the
/// text or at glyphs without a class, nor for tables of very many classes.
fn can_idle<T, L: Lower<T>, S: States<T>>(table: &S) -> bool {
    if !S::CAN_IDLE || !(4..=MOST_SORTED).contains(&table.count()) {
        return false;
    }
    let (mut seen, mut to_do) = (BTreeSet::from([0]), vec![0]);
    while let Some(state) = to_do.pop() {
        for class in 0..table.count() as u16 {
            let Some(entry) = table.entry(state, class) else {
                return false;
            };
            if class <= OUTSIDE && L::acts(&entry) {
                return false;
            }
            if seen.insert(entry.new_state) {
                to_do.push(entry.new_state);
            }
        }
    }
    true
}

/// Joins states that nothing tells apart, then columns.
fn merge(mut class_of: Map, starts: &[bool], cells: Vec<Vec<Edge>>) -> Machine {
    let count = cells.len() * starts.len();
    // An edge but for where it goes.
    let bare = |edge: &Edge| Edge {
        next: 0,
        ..edge.clone()
    };
    let (bare_of, _) = numbers(cells.iter().flatten().map(bare));
    let width = starts.len();
    let mut state_of = vec![0; cells.len()];
    let mut parts = 0;
    loop {
        let keys = cells.iter().enumerate().map(|(state, row)| {
            let row = row.iter().zip(&bare_of[state * width..]);
            let row: Vec<_> = row
                .map(|(edge, bare)| (*bare, state_of[edge.next]))
                .collect();
            (state_of[state], row)
        });
        let (new, order) = numbers(keys);
        state_of = new;
        if order.len() == parts {
            break;
        }
        parts = order.len();
    }
    // The first state of each part stands for it, and the state machines start in stays first.
    let mut kept = vec![None; parts];
    for (state, part) in state_of.iter().enumerate() {
        kept[*part].get_or_insert(state);
    }
    let kept: Vec<usize> = kept.into_iter().flatten().collect();
    let rows = kept
        .iter()
        .flat_map(|state| &cells[*state])
        .map(|edge| Edge {
            next: state_of[edge.next],
            ..edge.clone()
        });
    let (cells, edges) = numbers(rows);
    let column = |column: usize| -> Vec<usize> {
        cells.iter().skip(column).step_by(width).copied().collect()
    };
    // The end stays a column of its own, and the first.
    let keys = (0..width).map(|c| (c == END, starts[c], column(c)));
    let (column_of, columns) = numbers(keys);
    let outside = column_of[OUTSIDE as usize] as u16;
    class_of
        .values_mut()
        .for_each(|class| *class = column_of[*class as usize] as u16);
    let table = (0..kept.len()).map(|state| columns.iter().map(|c| c.2[state]).collect());
    Machine {
        table: table.collect(),
        starts: columns.iter().map(|c| c.1).collect(),
        class_of,
        outside,
        edges,
        cells: count,
        ..Machine::default()
    }
}

struct Rearrangement;

impl<T> Lower<T> for Rearrangement {
    fn acts(entry: &StateEntry<T>) -> bool {
        entry.flags & 15 != 0
    }
    fn actions(&mut self, entry: &StateEntry<T>, _: bool) -> Result<Vec<Action>> {
        // How many glyphs go to the other end, from the start and from the end; three stands for
        // two that are flipped.
        const VERBS: [[u8; 2]; 16] = [
            [0, 0],
            [1, 0],
            [0, 1],
            [1, 1],
            [2, 0],
            [3, 0],
            [0, 2],
            [0, 3],
            [1, 2],
            [1, 3],
            [2, 1],
            [3, 1],
            [2, 2],
            [3, 2],
            [2, 3],
            [3, 3],
        ];
        let mut actions = Vec::new();
        if entry.flags & MARKS != 0 {
            actions.push(Action::Mark);
        }
        if entry.flags & 0x2000 != 0 {
            actions.push(Action::Close);
        }
        if entry.flags & 15 != 0 {
            let verb = VERBS[(entry.flags & 15) as usize];
            actions.push(Action::Swap(verb.map(|n| n.min(2)), verb.map(|n| n == 3)));
        }
        Ok(actions)
    }
}

struct Contextual<'a> {
    table: &'a morx::ContextualSubtable<'a>,
    /// The lookups in use.
    maps: Vec<u16>,
}

impl Lower<morx::ContextualEntryData> for Contextual<'_> {
    fn acts(entry: &StateEntry<morx::ContextualEntryData>) -> bool {
        entry.payload.mark_index.get() != 0xFFFF || entry.payload.current_index.get() != 0xFFFF
    }
    fn actions(
        &mut self,
        entry: &StateEntry<morx::ContextualEntryData>,
        at_end: bool,
    ) -> Result<Vec<Action>> {
        let mut actions = Vec::new();
        let payload = &entry.payload;
        for (at, index) in [
            (At::Mark, payload.mark_index),
            (At::Here, payload.current_index),
        ] {
            let index = index.get();
            if index == 0xFFFF {
                continue;
            }
            if self.table.lookups.get(index as usize).is_err() {
                // The reference gives the rest of the entry up.
                return Ok(guard(actions, at_end));
            }
            actions.push(Action::Replace(at, position(&mut self.maps, index)));
        }
        if entry.flags & MARKS != 0 {
            actions.push(Action::Mark);
        }
        Ok(guard(actions, at_end))
    }
}

/// At the end of the text nothing happens unless a place was marked.
fn guard(mut actions: Vec<Action>, at_end: bool) -> Vec<Action> {
    if at_end {
        // Marking there has no effect.
        actions.retain(|a| *a != Action::Mark);
        if !actions.is_empty() {
            actions.insert(0, Action::NeedsMark);
        }
    }
    actions
}

fn position<K: PartialEq>(known: &mut Vec<K>, key: K) -> usize {
    known.iter().position(|k| *k == key).unwrap_or_else(|| {
        known.push(key);
        known.len() - 1
    })
}

/// Terms of the longest list of ligature actions that is taken for one.
const LONGEST_FOLD: usize = 1024;

/// A list of ligature actions, and whether it ends without its last one: when it runs out of the
/// table, or outlasts the places that can be remembered.
fn terms<K: PartialEq>(
    word: impl Fn(usize) -> Option<u32>,
    maps: &mut Vec<K>,
    key: impl Fn(i32, bool) -> K,
) -> Result<(Vec<Term>, bool)> {
    const LAST: u32 = 1 << 31;
    const STORE: u32 = 1 << 30;
    let mut terms = Vec::new();
    while let Some(word) = word(terms.len()) {
        let offset = (word << 2) as i32 >> 2;
        let ends_sum = word & (STORE | LAST) != 0;
        terms.push(Term {
            map: position(maps, key(offset, ends_sum)),
            ends_sum,
        });
        if word & LAST != 0 {
            return Ok((terms, false));
        }
        if terms.len() > LONGEST_FOLD {
            return refuse("an endless list of ligature actions");
        }
    }
    Ok((terms, true))
}

struct Ligature<'a> {
    table: &'a morx::LigatureSubtable<'a>,
    /// Where the components of each map start, less the glyph.
    maps: Vec<i32>,
}

impl Lower<BigEndian<u16>> for Ligature<'_> {
    fn acts(entry: &StateEntry<BigEndian<u16>>) -> bool {
        entry.flags & 0x2000 != 0
    }
    fn actions(&mut self, entry: &StateEntry<BigEndian<u16>>, at_end: bool) -> Result<Vec<Action>> {
        let mut actions = Vec::new();
        if entry.flags & MARKS != 0 && !at_end {
            actions.push(Action::Push(Push::Once));
        }
        if entry.flags & 0x2000 != 0 && !at_end {
            let from = entry.payload.get() as usize;
            let word = |at: usize| Some(self.table.ligature_actions.get(from + at)?.get());
            let (terms, falls_short) = terms(word, &mut self.maps, |offset, _| offset)?;
            actions.push(Action::Fold(terms, falls_short));
        }
        Ok(actions)
    }
}

struct Insertion<'a>(&'a [BigEndian<read_fonts::types::GlyphId16>]);

impl Lower<morx::InsertionEntryData> for Insertion<'_> {
    fn acts(entry: &StateEntry<morx::InsertionEntryData>) -> bool {
        let payload = &entry.payload;
        entry.flags & 0x3FF != 0
            && (payload.current_insert_index.get() != 0xFFFF
                || payload.marked_insert_index.get() != 0xFFFF)
    }
    fn actions(
        &mut self,
        entry: &StateEntry<morx::InsertionEntryData>,
        _: bool,
    ) -> Result<Vec<Action>> {
        let insert = |at: At, index: u16, count: u16, before: bool| {
            let glyphs = (0..count).map_while(|i| self.0.get(index as usize + i as usize));
            let glyphs: Vec<u16> = glyphs.map(|g| g.get().to_u16()).collect();
            // All of them or none.
            let is_whole = glyphs.len() == count as usize;
            Action::Insert(at, before, if is_whole { glyphs } else { Vec::new() })
        };
        let (flags, payload) = (entry.flags, &entry.payload);
        let mut actions = Vec::new();
        let index = payload.marked_insert_index.get();
        if index != 0xFFFF {
            actions.push(insert(At::Mark, index, flags & 31, flags & 0x400 != 0));
        }
        if flags & MARKS != 0 {
            actions.push(Action::Mark);
        }
        let index = payload.current_insert_index.get();
        if index != 0xFFFF {
            let count = flags >> 5 & 31;
            actions.push(insert(At::Here, index, count, flags & 0x800 != 0));
        }
        Ok(actions)
    }
}

struct Stack<'a> {
    values: &'a [BigEndian<i16>],
    stride: usize,
}

/// Distances of the longest list that is taken for one.
const LONGEST_LIST: usize = 1024;

impl Lower<BigEndian<u16>> for Stack<'_> {
    fn acts(entry: &StateEntry<BigEndian<u16>>) -> bool {
        entry.payload.get() != 0xFFFF
    }
    fn actions(&mut self, entry: &StateEntry<BigEndian<u16>>, _: bool) -> Result<Vec<Action>> {
        const END: i16 = -1;
        let mut actions = Vec::new();
        if entry.flags & MARKS != 0 {
            actions.push(Action::Push(Push::Always));
        }
        if Self::acts(entry) {
            let from = entry.payload.get() as usize;
            let values = self.values.get(from..).unwrap_or(&[]);
            // A distance that is not all there ends the list.
            let whole = values
                .chunks_exact(self.stride)
                .map(|values| values[0].get());
            let list: Vec<i16> = whole.take_while(|value| *value != END).collect();
            if list.len() > LONGEST_LIST {
                return refuse("an endless list of kerning distances");
            }
            if !list.is_empty() {
                actions.push(Action::Retrace(list));
            }
        }
        Ok(actions)
    }
}

struct Anchors<'a> {
    table: &'a kerx::Subtable4<'a>,
    has_points: bool,
    /// Numbers of the points in use.
    points: Vec<u16>,
}

impl Lower<BigEndian<u16>> for Anchors<'_> {
    fn acts(entry: &StateEntry<BigEndian<u16>>) -> bool {
        entry.payload.get() != 0xFFFF
    }
    fn actions(&mut self, entry: &StateEntry<BigEndian<u16>>, at_end: bool) -> Result<Vec<Action>> {
        use kerx::Subtable4Actions::*;
        let mut actions = Vec::new();
        if at_end {
            return Ok(actions);
        }
        if Self::acts(entry) {
            let index = entry.payload.get() as usize;
            let hang = match &self.table.actions {
                AnchorPoints(list) if self.has_points => {
                    let mut point = |i: usize| {
                        let number = list.get(index * 2 + i)?.get();
                        Some(position(&mut self.points, number))
                    };
                    point(0).and_then(|a| Some(Hang::Points(a, point(1)?)))
                }
                ControlPointCoords(list) => {
                    let number = |i: usize| Some(list.get(index * 4 + i)?.get() as i32);
                    (0..4)
                        .map(number)
                        .collect::<Option<Vec<_>>>()
                        .map(|n| Hang::By(n[0] - n[2], n[1] - n[3]))
                }
                // Points of the outlines, which the reference does not find.
                ControlPoints(_) => None,
                AnchorPoints(_) => Some(Hang::By(0, 0)),
            };
            match (hang, &self.table.actions) {
                (Some(hang), _) => actions.push(Action::Hang(hang)),
                (None, ControlPoints(_)) => {}
                (None, _) => actions.push(Action::Hang(Hang::Missing)),
            }
        }
        if entry.flags & MARKS != 0 {
            actions.push(Action::Mark);
        }
        Ok(actions)
    }
}

fn starts_of(machine: &Machine) -> BTreeSet<u16> {
    let all = machine.class_of.keys().copied();
    all.filter(|glyph| machine.starts_at(*glyph)).collect()
}

/// The chains of the table that substitutes glyphs, or nothing without one.
pub fn substitutions(font: &FontRef) -> Result<Vec<Chain>> {
    let glyphs = font.maxp().or_refuse("a font without maxp")?.num_glyphs() as u32;
    let bytes = match table_of(font) {
        None => return Ok(Vec::new()),
        Some((bytes, true)) => return mort::substitutions(bytes.as_bytes(), glyphs),
        Some((bytes, false)) => bytes,
    };
    let table = font.morx().or_refuse("a morx table that cannot be read")?;
    let mut chains = Vec::new();
    let mut end = 8;
    for chain in table.chains().iter().take(table.n_chains() as usize) {
        let chain = chain.or_refuse("a morx chain that cannot be read")?;
        let mut start = end + 16 + chain.features().len() * 12;
        end += chain.chain_length() as usize;
        let switches = chain.features().iter().map(|f| Switch {
            kind: f.feature_type(),
            setting: f.feature_settings(),
            keep: f.disable_flags(),
            add: f.enable_flags(),
        });
        let mut substitutions = Vec::new();
        for subtable in chain.subtables().iter().take(chain.n_subtables() as usize) {
            let subtable = subtable.or_refuse("a morx subtable that cannot be read")?;
            // Fonts read past the ends of their subtables, up to that of the table.
            let data = bytes.split_off(start + 12).unwrap_or_default();
            start += subtable.length() as usize;
            let number = subtable.coverage() & 0xFF;
            if !matches!(number, 0..=2 | 4 | 5) {
                continue;
            }
            let kind = morx::SubtableKind::read_with_args(data, &number);
            let kind = kind.or_refuse("a morx subtable that cannot be read")?;
            let (rewrite, starts) = rewrite(&kind, glyphs)?;
            let (along, backward) = ways(subtable.coverage() >> 24);
            substitutions.push(Substitution {
                flags: subtable.sub_feature_flags(),
                along,
                backward,
                rewrite,
                starts,
            });
        }
        chains.push(Chain {
            default: chain.default_flags(),
            switches: switches.collect(),
            substitutions,
            looks_again: false,
        });
    }
    Ok(chains)
}

fn each(lookup: &LookupU16, glyphs: u32) -> (Machine, BTreeSet<u16>) {
    let starts = all_listed::<u16>(&lookup.lookup, glyphs);
    let replace = Edge {
        actions: vec![Action::Replace(At::Here, 0)],
        ..Edge::default()
    };
    let machine = Machine {
        // One column is for the end of the text, and one for all glyphs.
        outside: 1,
        starts: vec![false, true],
        table: vec![vec![0, 1]],
        edges: vec![Edge::default(), replace],
        maps: vec![values(lookup)],
        cells: 2,
        ..Machine::default()
    };
    (machine, starts)
}

/// Whether a subtable is for lines across and down, and whether it runs from the end of text that
/// runs to the right and to the left, by the first byte of its coverage.
fn ways(coverage: u32) -> ([bool; 2], [bool; 2]) {
    let is = |bit: u32| coverage & bit != 0;
    let everywhere = is(0x20);
    let backward = [false, true].map(|to_the_left| is(0x40) != (to_the_left && !is(0x10)));
    ([everywhere || !is(0x80), everywhere || is(0x80)], backward)
}

fn rewrite<'a>(kind: &'a morx::SubtableKind<'a>, glyphs: u32) -> Result<(Machine, BTreeSet<u16>)> {
    use morx::SubtableKind::*;
    let machine = match kind {
        NonContextual(lookup) => {
            return Ok(each(lookup, glyphs));
        }
        Rearrangement(table) => machine(table, glyphs, &mut self::Rearrangement)?,
        Contextual(table) => {
            let mut lower = self::Contextual {
                table,
                maps: Vec::new(),
            };
            let mut machine = machine(&table.state_table, glyphs, &mut lower)?;
            let maps = lower.maps.iter().map(|index| {
                let lookup = table.lookups.get(*index as usize);
                lookup.map(|lookup| values(&lookup)).unwrap_or_default()
            });
            machine.maps = maps.collect();
            machine
        }
        Ligature(table) => {
            let mut lower = self::Ligature {
                table,
                maps: Vec::new(),
            };
            let mut machine = machine(&table.state_table, glyphs, &mut lower)?;
            let component = |offset: &i32, glyph: u16| {
                let at = usize::try_from(glyph as i32 + offset).ok()?;
                Some(table.components.get(at)?.get())
            };
            let ligature = |sum: usize| Some(table.ligatures.get(sum)?.get().to_u16());
            components(&lower.maps, component, ligature, 0, &mut machine);
            machine
        }
        Insertion(table) => {
            let mut lower = self::Insertion(table.glyphs);
            machine(&table.state_table, glyphs, &mut lower)?
        }
    };
    let starts = starts_of(&machine);
    Ok((machine, starts))
}

/// Fills in what a ligature machine adds up, for the glyphs that can be remembered.
/// `component` is what a glyph adds in a map, and `ligature` what a sum less `base` stands for.
fn components<K>(
    keys: &[K],
    component: impl Fn(&K, u16) -> Option<u16>,
    ligature: impl Fn(usize) -> Option<u16>,
    base: usize,
    machine: &mut Machine,
) {
    // Remembered glyphs are of a column that some edge remembers, or came from a sum.
    let edges = || {
        machine
            .table
            .iter()
            .flatten()
            .map(|edge| &machine.edges[*edge])
    };
    let pushes = |column: usize| {
        let mut rows = machine.table.iter();
        rows.any(|row| {
            machine.edges[row[column]]
                .actions
                .contains(&Action::Push(Push::Once))
        })
    };
    let pushes: Vec<bool> = (0..machine.starts.len()).map(pushes).collect();
    let mut can_be: Vec<bool> = if pushes[machine.outside as usize] {
        (0..=DELETED)
            .map(|glyph| pushes[machine.column(glyph)])
            .collect()
    } else {
        let mut can_be = vec![false; 0x10000];
        for (glyph, column) in &machine.class_of {
            can_be[*glyph as usize] = pushes[*column as usize];
        }
        can_be
    };
    can_be[DELETED as usize] = true;
    let lists: BTreeSet<Vec<(usize, bool)>> = edges()
        .flat_map(|edge| &edge.actions)
        .filter_map(|action| match action {
            Action::Fold(terms, _) => Some(terms.iter().map(|t| (t.map, t.ends_sum)).collect()),
            _ => None,
        })
        .collect();
    let mut most = 0;
    loop {
        machine.maps = keys
            .iter()
            .map(|key| {
                let glyphs = (0..=DELETED).filter(|glyph| can_be[*glyph as usize]);
                let value = |glyph: u16| Some((glyph, component(key, glyph)?));
                glyphs.filter_map(value).collect()
            })
            .collect();
        let peaks: Vec<usize> = machine
            .maps
            .iter()
            .map(|map| map.values().copied().max().unwrap_or(0) as usize)
            .collect();
        // Sums go on after a store. They are numbers of sixteen bits, which wrap.
        let reach = lists.iter().map(|list| {
            let ends = list
                .iter()
                .rposition(|term| term.1)
                .map_or(0, |last| last + 1);
            list[..ends].iter().map(|term| peaks[term.0]).sum::<usize>()
        });
        let reach = reach.max().unwrap_or(0).min(0xFFFF);
        most = most.max(reach.saturating_sub(base));
        machine.sums = (0..=most).map_while(&ligature).collect();
        let new: Vec<u16> = machine
            .sums
            .iter()
            .copied()
            .filter(|glyph| !can_be[*glyph as usize])
            .collect();
        if new.is_empty() {
            break;
        }
        new.iter().for_each(|glyph| can_be[*glyph as usize] = true);
    }
}

/// The subtables of a `kerx` table, or nothing without one.
pub fn placements(font: &FontRef) -> Result<Vec<Placement>> {
    let bytes = sound::table(font, b"kerx", sound::has_kerx);
    let (Some(bytes), Ok(table)) = (bytes, font.kerx()) else {
        return Ok(Vec::new());
    };
    let glyphs = font.maxp().or_refuse("a font without maxp")?.num_glyphs() as u32;
    let ankr = sound::table(font, b"ankr", sound::has_ankr).and(font.ankr().ok());
    let (mut start, mut left) = (8, table.n_tables());
    let mut all = Vec::new();
    for subtable in table.subtables().iter().take(left as usize) {
        let Ok(subtable) = subtable else {
            continue;
        };
        let size = subtable.length() as usize;
        // Only the last one may read past its end, up to that of the table.
        left -= 1;
        let whole = bytes.split_off(start).unwrap_or_default();
        let whole = if left == 0 {
            whole
        } else {
            whole.slice(..size).unwrap_or_default()
        };
        start += size;
        let tuples = subtable.tuple_count();
        let data = whole.split_off(12).unwrap_or_default();
        let kind = kerx::SubtableKind::read_with_args(data, &(subtable.coverage(), tuples));
        let is_unasked = matches!(kind, Ok(kerx::SubtableKind::Format4(_)));
        let mut kerning = match &kind {
            // An unreadable subtable lists no glyphs, so it is never reached.
            Err(_) => continue,
            Ok(kind) => kerning(kind, whole, tuples, ankr.as_ref(), glyphs)?,
        };
        // Pairs are for text read forward; a list for the other way is there and does nothing.
        if let Kerning::Pairs(pairs) = &mut kerning {
            if subtable.process_direction() {
                pairs.cells.iter_mut().flatten().for_each(|cell| *cell = 0);
            }
        }
        let starts = match &kerning {
            Kerning::Pairs(pairs) => pairs.rows.keys().copied().collect(),
            Kerning::Machine(machine) => starts_of(machine),
        };
        all.push(Placement {
            horizontal: subtable.is_horizontal(),
            crosses: subtable.is_cross_stream(),
            is_unasked,
            backward: [false, true].map(|backward| subtable.process_direction() != backward),
            kerning,
            starts,
        });
    }
    Ok(all)
}

fn kerning(
    kind: &kerx::SubtableKind,
    whole: FontData,
    tuples: u32,
    ankr: Option<&Ankr>,
    glyphs: u32,
) -> Result<Kerning> {
    use kerx::SubtableKind::*;
    // With tuples a distance says where in the subtable its own are, of which the first is that of
    // the font as it is.
    let settled = |list: usize, value: i32| {
        let end = |at: usize| at.checked_add((tuples as usize).checked_mul(2)?);
        let is_there = |at: &usize| end(*at).is_some_and(|end| end <= whole.len());
        let at = list.checked_add_signed(value as isize);
        match at.filter(is_there) {
            _ if tuples == 0 => value,
            Some(at) => whole.read_at::<i16>(at).unwrap_or(0) as i32,
            None => 0,
        }
    };
    Ok(match kind {
        Format0(table) => {
            let side =
                |of: &dyn Fn(&kerx::Subtable0Pair) -> u16| table.pairs().iter().map(of).collect();
            // A row for each glyph that starts a pair, and a column for each that ends one.
            let key = |glyph: u16| glyph as u32;
            let mut pairs = pairs(
                side(&|p| p.left().to_u16()),
                side(&|p| p.right().to_u16()),
                [&key, &key],
                &|_, _| None,
            );
            for pair in table.pairs() {
                let (left, right) = (pair.left(), pair.right());
                let value = table.kerning(left.into(), right.into());
                let value = settled(0, value.unwrap_or(0));
                let row = pairs.rows[&left.to_u16()] as usize;
                pairs.cells[row][pairs.columns[&right.to_u16()] as usize] = value;
            }
            Kerning::Pairs(pairs)
        }
        Format2(table) => {
            let [rows, columns] = [&table.left_offset_table, &table.right_offset_table];
            let row = |glyph: u16| value(rows, glyph).unwrap_or(0) as u32;
            let column = |glyph: u16| value(columns, glyph).unwrap_or(0) as u32;
            Kerning::Pairs(pairs(
                all_listed::<u16>(&rows.lookup, glyphs),
                all_listed::<u16>(&columns.lookup, glyphs),
                [&row, &column],
                // The two add up to where the distance is, in bytes. `Subtable2::kerning` takes
                // that for its number.
                &|a, b| {
                    let at = (row(a) + column(b)) as usize / 2;
                    Some(settled(0, table.array.get(at)?.get() as i32))
                },
            ))
        }
        Format6(table) => {
            // Where the distances of several masters are goes by a list of its own.
            let list = whole.read_at::<u32>(32).unwrap_or(0) as usize;
            let array = whole.read_at::<u32>(28).unwrap_or(0) as usize;
            let grid = |[rows, columns]: [&dyn Fn(u16) -> u32; 2], size: usize| {
                let value = |left: u16, right: u16| {
                    let cell = rows(left).checked_add(columns(right))? as usize;
                    let at = cell.checked_mul(size)?.checked_add(array)?;
                    let value = if size == 4 {
                        whole.read_at::<i32>(at).ok()?
                    } else {
                        whole.read_at::<i16>(at).ok()? as i32
                    };
                    Some(settled(list, value))
                };
                let [starts, seconds] = match table {
                    kerx::Subtable6::ShortValues(rows, columns, ..) => {
                        [rows, columns].map(|side| all_listed::<u16>(&side.lookup, glyphs))
                    }
                    kerx::Subtable6::LongValues(rows, columns, ..) => {
                        [rows, columns].map(|side| all_listed::<u32>(&side.lookup, glyphs))
                    }
                };
                pairs(starts, seconds, [rows, columns], &value)
            };
            Kerning::Pairs(match table {
                kerx::Subtable6::ShortValues(rows, columns, ..) => {
                    let [row, column] =
                        [rows, columns].map(|side| |g| any_value::<u16>(&side.lookup, 2, g));
                    grid([&row, &column], 2)
                }
                kerx::Subtable6::LongValues(rows, columns, ..) => {
                    let [row, column] =
                        [rows, columns].map(|side| |g| any_value::<u32>(&side.lookup, 4, g));
                    grid([&row, &column], 4)
                }
            })
        }
        Format1(table) => {
            let mut lower = Stack {
                values: table.values,
                stride: tuples.max(1) as usize,
            };
            Kerning::Machine(machine(&table.state_table, glyphs, &mut lower)?)
        }
        Format4(table) => {
            let mut lower = Anchors {
                table,
                has_points: ankr.is_some(),
                points: Vec::new(),
            };
            let mut machine = machine(&table.state_table, glyphs, &mut lower)?;
            let points = lower.points.iter().map(|number| {
                let point = |glyph: u16| {
                    value(&ankr?.lookup_table().ok()?, glyph)?;
                    let list = ankr?.anchor_points(GlyphId::new(glyph as u32)).ok()?;
                    let point = list.get(*number as usize)?;
                    Some((glyph, (point.x(), point.y())))
                };
                (0..=DELETED).filter_map(point).collect()
            });
            machine.points = points.collect();
            Kerning::Machine(machine)
        }
    })
}

/// Values of all pairs, where glyphs with the same key kern alike.
fn pairs(
    starts: BTreeSet<u16>,
    seconds: BTreeSet<u16>,
    keys: [&dyn Fn(u16) -> u32; 2],
    value: &dyn Fn(u16, u16) -> Option<i32>,
) -> Pairs {
    let side = |glyphs: &BTreeSet<u16>, key: &dyn Fn(u16) -> u32| -> (Map, Vec<u16>) {
        let (of, order) = numbers(glyphs.iter().map(|glyph| key(*glyph)));
        let mut first = vec![0; order.len()];
        for (glyph, number) in glyphs.iter().zip(&of).rev() {
            first[*number] = *glyph;
        }
        let of = glyphs
            .iter()
            .zip(&of)
            .map(|(glyph, number)| (*glyph, *number as u16));
        (of.collect(), first)
    };
    let (rows, lefts) = side(&starts, keys[0]);
    let (columns, rights) = side(&seconds, keys[1]);
    let row = |left: &u16| {
        rights
            .iter()
            .map(|right| value(*left, *right).unwrap_or(0))
            .collect()
    };
    Pairs {
        cells: lefts.iter().map(row).collect(),
        rows,
        columns,
    }
}

/// What the value of a feature asks for, by the number of a kind of setting above that of the
/// setting: at values from `least` on.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Choice {
    pub tag: [u8; 4],
    pub least: u32,
    pub kind: u16,
    pub setting: u16,
    /// The value is the setting.
    pub is_value: bool,
    /// Whether only one setting of the kind can be on, rather than one of each pair.
    pub is_exclusive: bool,
}

/// Features and the settings that turn each on and off, as Apple maps them.
#[rustfmt::skip]
const MAPPING: [(&[u8; 4], u16, u16, u16); 78] = [
    (b"afrc", 11, 1, 0), (b"c2pc", 38, 2, 0), (b"c2sc", 38, 1, 0), (b"calt", 36, 0, 1), (b"case", 33, 0, 1), (b"clig", 1, 18, 19), (b"cpsp", 33, 2, 3), (b"cswh", 36, 4, 5), (b"dlig", 1, 4, 5), (b"expt", 20, 10, 16), (b"frac", 11, 2, 0), (b"fwid", 22, 1, 7), (b"halt", 22, 6, 7), (b"hist", 40, 0, 1), (b"hkna", 34, 0, 1), (b"hlig", 1, 20, 21), (b"hngl", 23, 1, 0), (b"hojo", 20, 12, 16), (b"hwid", 22, 2, 7), (b"ital", 32, 2, 3), (b"jp04", 20, 11, 16), (b"jp78", 20, 2, 16), (b"jp83", 20, 3, 16), (b"jp90", 20, 4, 16), (b"liga", 1, 2, 3), (b"lnum", 21, 1, 2), (b"mgrk", 15, 10, 11), (b"nlck", 20, 13, 16), (b"onum", 21, 0, 2), (b"ordn", 10, 3, 0), (b"palt", 22, 5, 7), (b"pcap", 37, 2, 0), (b"pkna", 22, 0, 7), (b"pnum", 6, 1, 4), (b"pwid", 22, 0, 7), (b"qwid", 22, 4, 7), (b"rlig", 1, 0, 1), (b"ruby", 28, 2, 3), (b"sinf", 10, 4, 0), (b"smcp", 37, 1, 0), (b"smpl", 20, 1, 16), (b"ss01", 35, 2, 3), (b"ss02", 35, 4, 5), (b"ss03", 35, 6, 7), (b"ss04", 35, 8, 9), (b"ss05", 35, 10, 11), (b"ss06", 35, 12, 13), (b"ss07", 35, 14, 15), (b"ss08", 35, 16, 17), (b"ss09", 35, 18, 19), (b"ss10", 35, 20, 21), (b"ss11", 35, 22, 23), (b"ss12", 35, 24, 25), (b"ss13", 35, 26, 27), (b"ss14", 35, 28, 29), (b"ss15", 35, 30, 31), (b"ss16", 35, 32, 33), (b"ss17", 35, 34, 35), (b"ss18", 35, 36, 37), (b"ss19", 35, 38, 39), (b"ss20", 35, 40, 41), (b"subs", 10, 2, 0), (b"sups", 10, 1, 0), (b"swsh", 36, 2, 3), (b"titl", 19, 4, 0), (b"tnam", 20, 14, 16), (b"tnum", 6, 0, 4), (b"trad", 20, 0, 16), (b"twid", 22, 3, 7), (b"unic", 3, 14, 15), (b"valt", 22, 5, 7), (b"vert", 4, 0, 1), (b"vhal", 22, 6, 7), (b"vkna", 34, 2, 3), (b"vpal", 22, 5, 7), (b"vrt2", 4, 0, 1), (b"vrtr", 4, 2, 3), (b"zero", 14, 4, 5),
];
const CHARACTER_ALTERNATIVES: u16 = 17;
const LETTER_CASE: u16 = 3;
const LOWER_CASE: u16 = 37;
const SMALL_CAPS: u16 = 1;
const OLD_SMALL_CAPS: u16 = 3;

/// What features ask a font for, by the settings its `feat` table lists.
pub fn choices(font: &FontRef) -> Vec<Choice> {
    let Ok(feat) = font.feat() else {
        return Vec::new();
    };
    // A table that says it lists settings beyond its end counts for nothing.
    let length = feat.offset_data().len() as u64;
    let is_whole = |name: &FeatureName| {
        let settings = name.n_settings() as u64 * 4;
        name.setting_table_offset().to_u32() as u64 + settings <= length
    };
    if !feat.names().iter().all(is_whole) {
        return Vec::new();
    }
    let find = |kind: u16| {
        let found = feat.find(kind).filter(|name| name.n_settings() != 0);
        found.map(|name| name.is_exclusive())
    };
    let mut all = Vec::new();
    if find(CHARACTER_ALTERNATIVES).is_some() {
        all.push(Choice {
            tag: *b"aalt",
            least: 0,
            kind: CHARACTER_ALTERNATIVES,
            setting: 0,
            is_value: true,
            is_exclusive: true,
        });
    }
    for (tag, kind, on, off) in MAPPING {
        let is_small_caps = (kind, on) == (LOWER_CASE, SMALL_CAPS);
        // Small capitals were once a letter case.
        let old = || find(LETTER_CASE).filter(|_| is_small_caps);
        let Some(is_exclusive) = find(kind).or_else(old) else {
            continue;
        };
        all.extend([(0, off), (1, on)].map(|(least, setting)| Choice {
            tag: *tag,
            least,
            kind,
            setting,
            is_value: false,
            is_exclusive,
        }));
    }
    all
}

/// The kind of feature whose settings stand for languages, by one more than their numbers.
pub const LANGUAGES: u16 = 39;

/// Settings by the language that turns them on, as an OpenType tag: zero for text without one.
pub fn languages(font: &FontRef, chains: &[Chain]) -> Result<Vec<(u32, u16)>> {
    let bytes = sound::table(font, b"ltag", sound::has_ltag);
    let bytes = bytes.as_ref().map_or(&[][..], |bytes| bytes.as_bytes());
    let word = |at: usize| {
        Some(u16::from_be_bytes(
            bytes.get(at..at + 2)?.try_into().unwrap(),
        ))
    };
    let name = |number: u16| {
        let at = 12 + number as usize * 4;
        let is_listed = bytes.len() >= 12 && {
            let count = u32::from_be_bytes(bytes[8..12].try_into().unwrap());
            (number as u32) < count
        };
        let start = word(at).filter(|_| is_listed)? as usize;
        let name = bytes.get(start..start + word(at + 2)? as usize)?;
        if name.first().is_none_or(|first| *first == 0) {
            return None;
        }
        // Anything else ends it.
        let is_part = |c: &&u8| c.is_ascii_alphanumeric() || matches!(**c, b'-' | b'_');
        let name = name.iter().take_while(is_part).map(|c| *c as char);
        Some(name.collect::<String>())
    };
    let switches = chains.iter().flat_map(|chain| &chain.switches);
    let settings = switches.filter(|s| s.kind == LANGUAGES && s.setting != 0);
    let settings: BTreeSet<u16> = settings.map(|s| s.setting).collect();
    let mut all = Vec::new();
    for setting in settings {
        let Some(name) = name(setting - 1) else {
            // The reference takes the lack of a name for the lack of a language.
            all.push((0, setting));
            continue;
        };
        let tags = languages::within(&name);
        if tags.is_empty() {
            return refuse("forms for a language without an OpenType tag");
        }
        all.extend(
            tags.into_iter()
                .map(|tag| (u32::from_be_bytes(tag), setting)),
        );
    }
    Ok(all)
}

/// Settings that turn a switch: its own, and the one it was replaced by.
pub fn turned_by(switch: &Switch) -> impl Iterator<Item = (u16, u16)> {
    let own = (switch.kind, switch.setting);
    let is_old = own == (LETTER_CASE, OLD_SMALL_CAPS);
    [own]
        .into_iter()
        .chain(is_old.then_some((LOWER_CASE, SMALL_CAPS)))
}

/// Whether text is shaped by a table that substitutes glyphs where it can be.
pub fn substitutes(font: &FontRef) -> bool {
    table_of(font).is_some()
}

/// That table, and whether it is the older `mort`, which counts only without a `morx`. One font has
/// a broken one.
fn table_of<'a>(font: &FontRef<'a>) -> Option<(FontData<'a>, bool)> {
    let length = |tag| {
        font.table_data(tag)
            .map_or(0, |table| table.as_bytes().len())
    };
    let tags = [*b"morx", *b"GSUB", *b"GDEF"];
    let is_broken = tags.map(|t| length(Tag::new(&t))) == [19892, 2794, 340];
    let new = sound::table(font, b"morx", sound::has_morx).filter(|_| !is_broken);
    let old = || sound::table(font, b"mort", sound::has_mort);
    new.map(|t| (t, false)).or_else(|| Some((old()?, true)))
}

/// How much every grapheme's advance grows in horizontal and in vertical text. The font says it
/// by size; without one it is that of twelve points.
pub fn tracking(font: &FontRef) -> [i32; 2] {
    const SIZE: f32 = 12.0;
    let (Ok(trak), Ok(_)) = (font.trak(), font.stat()) else {
        return [0; 2];
    };
    let bytes = trak.offset_data().as_bytes();
    let sides = [
        (trak.horiz_offset(), trak.horiz()),
        (trak.vert_offset(), trak.vert()),
    ];
    let [across, down] = sides.map(|(offset, data)| {
        let is_sound = sound::has_tracks(bytes, offset.offset().to_u32() as usize);
        let data = data.transpose().ok().flatten().filter(|_| is_sound);
        let data = data.and_then(|data| track(&data, trak.offset_data(), SIZE));
        data.unwrap_or(0.0).round() as i32
    });
    // Advances down are negative.
    [across, -down]
}

/// The value of the normal track, number zero, at a size: between the two tracks and the two sizes
/// around it, computed as the reference does.
fn track(data: &TrackData, offsets: FontData, size: f32) -> Option<f32> {
    let sizes = data.size_table(offsets).ok()?;
    let tracks = data.track_table();
    if sizes.is_empty() {
        return None;
    }
    let value = |at: usize| {
        let values = tracks[at].per_size_values(offsets, sizes.len() as u16);
        let values = values.unwrap_or(&[]);
        let count = sizes.len().min(values.len());
        let [size_of, value_of] = [
            &|at: usize| sizes[at].get().to_f32() as f32,
            &|at: usize| values[at].get() as f32,
        ] as [&dyn Fn(usize) -> f32; 2];
        let Some(last) = count.checked_sub(1) else {
            return 0.0;
        };
        let Some(after) = (0..count).find(|at| size_of(*at) >= size) else {
            return value_of(last);
        };
        let Some(before) = after.checked_sub(1) else {
            return value_of(0);
        };
        let (from, to) = (value_of(before), value_of(after));
        let (start, end) = (size_of(before), size_of(after));
        if (end - start).abs() < f32::EPSILON {
            return (from + to) * 0.5;
        }
        from + (size - start) / (end - start) * (to - from)
    };
    let number = |at: usize| tracks[at].track().to_f32();
    let last = tracks.len().checked_sub(1)?;
    let before = (1..=last).take_while(|at| number(*at) <= 0.0).last();
    let after = (0..last).rev().take_while(|at| number(*at) >= 0.0).last();
    let (before, after) = (before.unwrap_or(0), after.unwrap_or(last));
    if last == 0 || before == after {
        return Some(value(before));
    }
    let (start, end) = (number(before), number(after));
    let part = if (end - start).abs() < f32::EPSILON {
        0.0
    } else {
        (0.0 - start) / (end - start)
    };
    let (from, to) = (value(before), value(after));
    Some(from + part * (to - from))
}
