//! What a ligature machine adds up: glyphs it remembers are followed through its states, so that a
//! program has numbers only for those a list can come to, and only sums that can come of them.

use super::{Action, Edge, Machine, Map, Push, Term, DELETED};
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

/// Remembered places that are followed one by one, from the last. Any glyph is taken to be at those
/// before.
const FOLLOWED: usize = 32;

/// Stands for any glyph. The columns of a machine are after it, and then glyphs by themselves.
const ANY: usize = 0;

/// A set of small numbers.
#[derive(Clone, Default, PartialEq)]
struct Bits(Vec<u64>);

impl Bits {
    fn insert(&mut self, i: usize) {
        if self.0.len() <= i / 64 {
            self.0.resize(i / 64 + 1, 0);
        }
        self.0[i / 64] |= 1 << (i % 64);
    }
    fn has(&self, i: usize) -> bool {
        self.0
            .get(i / 64)
            .is_some_and(|word| word >> (i % 64) & 1 != 0)
    }
    /// Whether anything is new.
    fn add(&mut self, other: &Self) -> bool {
        if self.0.len() < other.0.len() {
            self.0.resize(other.0.len(), 0);
        }
        let mut is_new = false;
        for (word, other) in self.0.iter_mut().zip(&other.0) {
            is_new |= other & !*word != 0;
            *word |= other;
        }
        is_new
    }
    fn iter(&self) -> impl Iterator<Item = usize> + '_ {
        let words = self.0.iter().enumerate();
        words.flat_map(|(i, word)| {
            let mut left = *word;
            std::iter::from_fn(move || {
                let bit = left.trailing_zeros() as usize;
                left &= left.checked_sub(1)?;
                Some(i * 64 + bit)
            })
        })
    }
}

/// What can be at each remembered place, from the last: columns of the machine, and after them
/// glyphs that sums stood for.
type Places = Vec<Bits>;

struct Remembered<'a, C, L> {
    component: C,
    ligature: L,
    base: usize,
    glyphs: Vec<Vec<u16>>,
    /// What the glyphs of a column, or one glyph, add in a map.
    numbers: HashMap<(usize, usize), Rc<Vec<u16>>>,
    /// Every column that is remembered and every glyph that a sum stood for, and whether some list
    /// goes back to where any of them can be.
    any: Bits,
    needs_any: bool,
    maps: &'a mut Vec<Map>,
    /// Sums that lists come to, less the base.
    reached: Bits,
    /// By edge and term: what can be where a sum is written, and the glyphs it can stand for.
    wholes: BTreeMap<(usize, usize), (Bits, Bits)>,
}

/// Fills in what a ligature machine adds up. `component` is what a glyph adds in a map, by the
/// number of the map, and `ligature` what a sum less `base` stands for.
pub(super) fn fill(
    maps: usize,
    component: impl Fn(usize, u16) -> Option<u16>,
    ligature: impl Fn(usize) -> Option<u16>,
    base: usize,
    machine: &mut Machine,
) {
    let mut glyphs = vec![Vec::new(); machine.starts.len() + 1];
    for glyph in 0..=DELETED {
        glyphs[machine.column(glyph) + 1].push(glyph);
    }
    let mut all_maps = vec![Map::new(); maps];
    let mut remembered = Remembered {
        component,
        ligature,
        base,
        glyphs,
        numbers: HashMap::new(),
        any: Bits::default(),
        needs_any: false,
        maps: &mut all_maps,
        reached: Bits::default(),
        wholes: BTreeMap::new(),
    };
    remembered.follow(machine);
    let wholes = std::mem::take(&mut remembered.wholes).into_values();
    let mut wholes: Vec<_> = wholes
        .map(|(places, wholes)| {
            let places = places
                .iter()
                .flat_map(|symbol| remembered.glyphs_of(symbol));
            let wholes = wholes.iter().map(|glyph| glyph as u16);
            (places.collect(), wholes.collect())
        })
        .collect();
    let sum = |sum: usize| Some((sum as u16, (remembered.ligature)(sum)?));
    let sums = remembered.reached.iter().filter_map(sum).collect();
    wholes.sort_unstable();
    wholes.dedup();
    (machine.maps, machine.sums, machine.wholes) = (all_maps, sums, wholes);
}

fn add(to: &mut Places, from: &Places) -> bool {
    let mut is_new = false;
    for (to, from) in to.iter_mut().zip(from) {
        is_new |= to.add(from);
    }
    is_new
}

impl<C, L> Remembered<'_, C, L>
where
    C: Fn(usize, u16) -> Option<u16>,
    L: Fn(usize) -> Option<u16>,
{
    fn follow(&mut self, machine: &Machine) {
        let lists = machine.edges.iter().flat_map(|edge| &edge.actions);
        let lengths = lists.map(|action| match action {
            Action::Fold(terms, _) => terms.len(),
            _ => 0,
        });
        let count = lengths.max().unwrap_or(0).min(FOLLOWED);
        // Columns with the same edge are taken together.
        let rows: Vec<Vec<(usize, &Edge, Bits)>> = machine
            .table
            .iter()
            .map(|row| {
                let mut edges: HashMap<usize, Bits> = HashMap::new();
                for (column, edge) in row.iter().enumerate() {
                    edges.entry(*edge).or_default().insert(column + 1);
                }
                let mut edges: Vec<_> = edges.into_iter().collect();
                edges.sort_unstable_by_key(|edge| edge.0);
                let edges = edges
                    .into_iter()
                    .map(|(i, bits)| (i, &machine.edges[i], bits));
                edges.filter(|(_, edge, _)| !edge.halts).collect()
            })
            .collect();
        for (_, edge, columns) in rows.iter().flatten() {
            if edge.actions.contains(&Action::Push(Push::Once)) {
                self.any.add(columns);
            }
        }
        // By state, and whether the last place can be that of the glyph it reads.
        let mut states = vec![(vec![Bits::default(); count], false); rows.len()];
        let mut is_waiting = vec![true; rows.len()];
        while let Some(state) = is_waiting.iter().position(|is| *is) {
            is_waiting[state] = false;
            // What is remembered stays where the machine starts anew, as it does at a glyph that
            // the pass is not for.
            let (places, is_here) = states[state].clone();
            if add(&mut states[0].0, &places) {
                is_waiting[0] = true;
            }
            let any = self.any.clone();
            for (number, edge, columns) in &rows[state] {
                let pushes = edge.actions.contains(&Action::Push(Push::Once));
                let mut now = places.clone();
                if pushes && count != 0 {
                    now.insert(0, columns.clone());
                    now.truncate(count);
                    if is_here {
                        let mut same = places.clone();
                        same[0] = columns.clone();
                        add(&mut now, &same);
                    }
                }
                let mut after = now.clone();
                for action in &edge.actions {
                    if let Action::Fold(terms, _) = action {
                        self.fold(*number, terms, &now, &mut after);
                    }
                }
                let next = &mut states[edge.next];
                let stays_here = edge.stays && (pushes || is_here);
                if add(&mut next.0, &after) | (stays_here && !next.1) {
                    next.1 |= stays_here;
                    is_waiting[edge.next] = true;
                }
            }
            if self.needs_any && self.any != any {
                is_waiting.fill(true);
            }
        }
    }

    /// Adds up all that a list can, and adds what can be remembered after it.
    fn fold(&mut self, edge: usize, terms: &[Term], places: &Places, after: &mut Places) {
        let (mut sums, mut beyond) = (Bits::default(), Bits::default());
        sums.insert(0);
        beyond.insert(ANY);
        for (i, term) in terms.iter().enumerate() {
            let mut place = places.get(i).unwrap_or(&beyond).clone();
            if place.has(ANY) {
                self.needs_any = true;
                place.add(&self.any);
            }
            let mut numbers = Bits::default();
            for symbol in place.iter() {
                let listed = self.numbers(term.map, symbol);
                listed.iter().for_each(|n| numbers.insert(*n as usize));
            }
            sums = plus(&sums, &numbers);
            if !term.ends_sum {
                continue;
            }
            let of = self.wholes.entry((edge, i)).or_default();
            of.0.add(&place);
            let mut whole = Bits::default();
            for sum in sums.iter().filter_map(|sum| sum.checked_sub(self.base)) {
                if let Some(glyph) = (self.ligature)(sum) {
                    self.reached.insert(sum);
                    of.1.insert(glyph as usize);
                    whole.insert(self.glyphs.len() + glyph as usize);
                }
            }
            self.any.add(&whole);
            let mut left = vec![whole];
            left.extend(places.iter().skip(i + 1).cloned());
            left.resize(places.len(), beyond.clone());
            add(after, &left);
        }
    }

    /// The glyphs of a column, or one; none for the place of any.
    fn glyphs_of(&self, symbol: usize) -> impl Iterator<Item = u16> + '_ {
        let column = self.glyphs.get(symbol).into_iter().flatten().copied();
        let one = symbol.checked_sub(self.glyphs.len());
        column.chain(one.and_then(|glyph| u16::try_from(glyph).ok()))
    }

    fn numbers(&mut self, map: usize, symbol: usize) -> Rc<Vec<u16>> {
        if let Some(numbers) = self.numbers.get(&(map, symbol)) {
            return numbers.clone();
        }
        let number = |glyph: u16| Some((glyph, (self.component)(map, glyph)?));
        let of: Vec<_> = self.glyphs_of(symbol).filter_map(number).collect();
        let mut all: Vec<_> = of.iter().map(|of| of.1).collect();
        self.maps[map].extend(of);
        all.sort_unstable();
        all.dedup();
        let all = Rc::new(all);
        self.numbers.insert((map, symbol), all.clone());
        all
    }
}

/// Every sum of one of each. Sums are numbers of sixteen bits, which wrap.
fn plus(some: &Bits, others: &Bits) -> Bits {
    let count = |set: &Bits| set.0.iter().map(|word| word.count_ones()).sum::<u32>();
    let is_fewer = count(some) < count(others);
    let (few, many) = if is_fewer {
        (some, others)
    } else {
        (others, some)
    };
    let mut all = Bits(vec![0; 1024]);
    for number in few.iter() {
        for (i, word) in many.0.iter().enumerate() {
            let moved = (*word as u128) << (number % 64);
            let to = i + number / 64;
            all.0[to % 1024] |= moved as u64;
            all.0[(to + 1) % 1024] |= (moved >> 64) as u64;
        }
        if all.0.iter().all(|word| *word == u64::MAX) {
            break;
        }
    }
    all
}
