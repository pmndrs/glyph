//! Legacy `kern` subtables, as HarfRust's `kerning.rs` evaluates them.

use super::out::{push_d, Map, Out};
use super::{refuse, OrRefuse, Result};
use crate::format::*;
use read_fonts::tables::aat::StateTable;
use read_fonts::tables::kern::{Kern, SubtableKind};
use read_fonts::types::{GlyphId, GlyphId16};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

/// `n subtable d…`. Where the font `deletes` glyphs, some can be left when it kerns.
pub(super) fn write(
    out: &mut Out,
    kern: &Kern,
    glyphs: u32,
    deletes: bool,
    flags: &mut u16,
) -> Result<u32> {
    let mut subtables = Vec::new();
    let (whole, listed) = match kern {
        Kern::Ot(table) => (table.offset_data(), table.n_tables() as usize),
        Kern::Aat(table) => (table.offset_data(), table.n_tables() as usize),
    };
    for (i, subtable) in kern.subtables().take(listed).enumerate() {
        let Ok(subtable) = subtable else {
            continue;
        };
        if subtable.is_state_machine() {
            *flags |= F_KERN_MACHINE;
        }
        if subtable.is_cross_stream() {
            *flags |= F_KERN_CROSS;
        }
        let Ok(kind) = subtable.kind() else {
            continue;
        };
        if subtable.is_variable() {
            continue;
        }
        let mut head = 0;
        if subtable.is_horizontal() {
            head |= KERN_HORIZONTAL;
        }
        if subtable.is_cross_stream() {
            head |= KERN_CROSS_STREAM;
        }
        let words = match kind {
            SubtableKind::Format0(t) => {
                let mut rows: BTreeMap<u16, BTreeSet<u16>> = BTreeMap::new();
                for pair in t.pairs() {
                    let seconds = rows.entry(pair.left.get().to_u16()).or_default();
                    seconds.insert(pair.right.get().to_u16());
                }
                // A pair can be there more than once, and lists can be out of order. Which one
                // counts, or none, is up to where the search goes.
                let search = |left: GlyphId, right: GlyphId| {
                    let key = (left.to_u32(), right.to_u32());
                    let (mut low, mut high) = (0, t.pairs().len());
                    while low < high {
                        let at = (low + high - 1) / 2;
                        let pair = &t.pairs()[at];
                        let found = (pair.left.get().to_u32(), pair.right.get().to_u32());
                        match key.cmp(&found) {
                            Ordering::Less => high = at,
                            Ordering::Greater => low = at + 1,
                            Ordering::Equal => return Some(pair.value.get() as i32),
                        }
                    }
                    None
                };
                pairs(out, head, &rows, search)?
            }
            SubtableKind::Format1(t) => {
                let own = t.header.offset_data().as_bytes();
                // The last one reaches to the end of the table, whatever its length says.
                let bytes = if i + 1 == listed {
                    let start = own.as_ptr() as usize - whole.as_bytes().as_ptr() as usize;
                    &whole.as_bytes()[start..]
                } else {
                    own
                };
                machine(out, head, &t, bytes)?
            }
            SubtableKind::Format2(t) => {
                let side = |first: GlyphId16, count: u16| -> BTreeMap<u32, Vec<u32>> {
                    let first = first.to_u32();
                    let glyphs = first..first + (count as u32).max(1);
                    glyphs.map(|glyph| (glyph, vec![glyph])).collect()
                };
                let (l, r) = (&t.left_offset_table, &t.right_offset_table);
                let left = side(l.first_glyph(), l.n_glyphs());
                let right = side(r.first_glyph(), r.n_glyphs());
                matrix(out, head, &left, &right, |l, r| {
                    t.kerning((*l).into(), (*r).into())
                })?
            }
            SubtableKind::Format3(t) => {
                // Glyphs the subtable has no class for are in the first.
                let alike = |classes: &[u8]| {
                    let mut groups: BTreeMap<u8, Vec<u32>> = BTreeMap::new();
                    for glyph in 0..glyphs {
                        let class = classes.get(glyph as usize).copied().unwrap_or(0);
                        groups.entry(class).or_default().push(glyph);
                    }
                    groups
                };
                let (left, right) = (alike(t.left_class()), alike(t.right_class()));
                let (rows, columns) = (t.left_class_count(), t.right_class_count());
                let distance = |left: &u8, right: &u8| {
                    if *left >= rows || *right >= columns {
                        return None;
                    }
                    let at = *left as usize * columns as usize + *right as usize;
                    let index = *t.kern_index().get(at)? as usize;
                    Some(t.kern_value().get(index)?.get() as i32)
                };
                // A deleted glyph is one of these.
                let moves = |left: u8, right: u8| distance(&left, &right).is_some_and(|d| d != 0);
                if deletes && (0..=u8::MAX).any(|class| moves(0, class) || moves(class, 0)) {
                    return refuse("kerning of deleted glyphs");
                }
                matrix(out, head, &left, &right, distance)?
            }
        };
        subtables.push(out.blob(words));
    }
    let mut words = vec![subtables.len() as u16];
    subtables.iter().for_each(|d| push_d(&mut words, *d));
    Ok(out.blob(words))
}

fn value(v: Option<i32>) -> Result<u16> {
    Ok(i16::try_from(v.unwrap_or(0)).or_refuse("a kern value outside 16 bits")? as u16)
}

fn pairs(
    out: &mut Out,
    head: u16,
    rows: &BTreeMap<u16, BTreeSet<u16>>,
    kerning: impl Fn(GlyphId, GlyphId) -> Option<i32>,
) -> Result<Vec<u16>> {
    let mut first = Map::new();
    let mut sets: Vec<u32> = Vec::new();
    for (left, rights) in rows {
        let mut seconds = Vec::new();
        let mut values = Vec::new();
        for right in rights {
            let v = value(kerning((*left).into(), (*right).into()))?;
            if v != 0 {
                seconds.push(*right);
                values.push(v);
            }
        }
        let mut set = vec![seconds.len() as u16];
        set.extend(seconds);
        set.extend(values);
        let at = out.blob(set);
        let index = sets.iter().position(|s| *s == at).unwrap_or_else(|| {
            sets.push(at);
            sets.len() - 1
        });
        first.insert(*left, index as u16);
    }
    let mut words = vec![head, KERN_PAIRS];
    push_d(&mut words, out.map(&first)?);
    push_d(&mut words, 0);
    sets.iter().for_each(|d| push_d(&mut words, *d));
    Ok(words)
}

/// Distances between groups of glyphs that are alike on the left and on the right.
fn matrix<G>(
    out: &mut Out,
    head: u16,
    left: &BTreeMap<G, Vec<u32>>,
    right: &BTreeMap<G, Vec<u32>>,
    kerning: impl Fn(&G, &G) -> Option<i32>,
) -> Result<Vec<u16>> {
    let place = |map: &mut Map, glyphs: &[u32], index: usize| -> Result<()> {
        for glyph in glyphs {
            let glyph = (*glyph).try_into().or_refuse("a kern glyph above 0xFFFF")?;
            map.insert(glyph, index as u16);
        }
        Ok(())
    };
    // Those with equal rows (columns) share one.
    let mut columns: Vec<Vec<u16>> = Vec::new();
    let mut seen = BTreeMap::new();
    let mut second = Map::new();
    for (r, glyphs) in right {
        let values = left.keys().map(|l| value(kerning(l, r)));
        let values: Vec<u16> = values.collect::<Result<_>>()?;
        if values.iter().all(|v| *v == 0) {
            continue;
        }
        let index = *seen.entry(values).or_insert_with_key(|values| {
            columns.push(values.clone());
            columns.len() - 1
        });
        place(&mut second, glyphs, index)?;
    }
    let mut rows: Vec<u16> = Vec::new();
    let mut seen = BTreeMap::new();
    let mut first = Map::new();
    for (i, glyphs) in left.values().enumerate() {
        let row: Vec<u16> = columns.iter().map(|c| c[i]).collect();
        let count = seen.len();
        let index = *seen.entry(row).or_insert_with_key(|row| {
            rows.extend(row);
            count
        });
        place(&mut first, glyphs, index)?;
    }
    let mut words = vec![head, KERN_MATRIX];
    push_d(&mut words, out.map(&first)?);
    push_d(&mut words, out.map(&second)?);
    words.push(columns.len() as u16);
    words.extend(rows);
    Ok(words)
}

const END_OF_TEXT: u8 = 0;
const OUT_OF_BOUNDS: u8 = 1;

/// Runs the subtable's state graph from the start state and writes every reachable entry.
fn machine(out: &mut Out, head: u16, table: &StateTable, bytes: &[u8]) -> Result<Vec<u16>> {
    const PUSH: u16 = 0x8000;
    const STAY: u16 = 0x4000;
    const OFFSET: u16 = 0x3FFF;
    /// How many places a machine remembers.
    const PLACES: usize = 8;
    // States are numbered from the one a machine starts in, and there can be some before it, which
    // `StateTable::entry` does not read.
    let width = table.header.state_size() as i32;
    let [states_at, entries_at] = [
        table.header.state_array_offset().to_u32() as i32,
        table.header.entry_table_offset().to_u32() as i32,
    ];
    let entry = |state: i32, class: u8| -> Option<(i32, u16)> {
        let class = if (class as i32) < width {
            class
        } else {
            OUT_OF_BOUNDS
        };
        let byte = |at: i32| bytes.get(usize::try_from(at).ok()?).copied();
        let number = byte(states_at + state * width + class as i32)?;
        let word = |at: i32| Some(u16::from_be_bytes([byte(at)?, byte(at + 1)?]));
        let at = entries_at + number as i32 * 4;
        Some(((word(at)? as i32 - states_at) / width, word(at + 2)?))
    };

    let mut class_of = Map::new();
    let class_table = table.header.class_table().or_refuse("a kern class table")?;
    let first = class_table.first_glyph();
    for i in 0..class_table.class_array().len() {
        let Ok(g) = u16::try_from(first as usize + i) else {
            break;
        };
        class_of.insert(g, 0);
    }
    class_of.insert(0xFFFF, 0);
    let mut used = BTreeSet::from([END_OF_TEXT, OUT_OF_BOUNDS]);
    for (g, class) in &mut class_of {
        let c = table.class(GlyphId16::new(*g)).unwrap_or(OUT_OF_BOUNDS);
        used.insert(c);
        *class = c as u16;
    }
    let raw = class_of.clone();
    class_of.retain(|_, c| *c != OUT_OF_BOUNDS as u16);
    let class_count = *used.last().unwrap() as u16 + 1;

    // Glyphs whose class can leave the start state or act from it.
    let initial: BTreeSet<u8> = (0..table.header.state_size())
        .filter(|c| {
            entry(0, *c as u8)
                .is_some_and(|(next, flags)| next != 0 || flags & (PUSH | OFFSET) != 0)
        })
        .map(|c| c as u8)
        .collect();
    let first: Map = raw
        .iter()
        .filter(|(_, c)| initial.contains(&(**c as u8)))
        .map(|(g, _)| (*g, 0))
        .collect();

    let mut states = vec![0];
    let mut entries = Vec::new();
    let mut at = 0;
    while at < states.len() {
        let state = states[at];
        at += 1;
        if states.len() > 0x4000 {
            return refuse("a kern state machine with too many states");
        }
        for class in (0..class_count).map(|c| c as u8) {
            let found = used.contains(&class).then(|| entry(state, class)).flatten();
            let Some((next, flags)) = found else {
                entries.extend([0, KERN_ENTRY_INVALID, 0, 0]);
                continue;
            };
            let actionable = flags & OFFSET != 0;
            let advances = flags & STAY == 0;
            let safe = !actionable
                && (state == 0
                    || (flags & (PUSH | STAY) == STAY && next == 0)
                    || entry(0, class).is_some_and(|(n, f)| {
                        f & OFFSET == 0 && next == n && (f ^ flags) & (PUSH | STAY) == 0
                    }))
                && match entry(state, END_OF_TEXT) {
                    Some((_, flags)) => flags & OFFSET == 0,
                    None => state < 64,
                };
            let index = states.iter().position(|s| *s == next).unwrap_or_else(|| {
                states.push(next);
                states.len() - 1
            });
            let mut word = 0;
            for (set, bit) in [
                (safe, KERN_ENTRY_SAFE),
                (flags & PUSH != 0, KERN_ENTRY_PUSH),
                (!advances, KERN_ENTRY_STAY),
                (actionable, KERN_ENTRY_VALUES),
            ] {
                word |= if set { bit } else { 0 };
            }
            let mut values = 0;
            if actionable {
                let list = bytes.get((flags & OFFSET) as usize..).unwrap_or(&[]);
                let list = list.chunks_exact(2).take(PLACES);
                let mut list: Vec<_> = list.map(|v| u16::from_be_bytes([v[0], v[1]])).collect();
                if !list.is_empty() {
                    // Where the table ends too early for all places, how many it has room for.
                    let room = list.len() as u16;
                    list.resize(PLACES, 0);
                    list.push(room);
                    values = out.blob(list);
                }
            }
            entries.extend([index as u16, word]);
            push_d(&mut entries, values);
        }
    }
    let mut words = vec![head, KERN_MACHINE];
    push_d(&mut words, out.map(&first)?);
    push_d(&mut words, 0);
    push_d(&mut words, out.map(&class_of)?);
    words.push(class_count);
    words.extend(entries);
    Ok(words)
}
