//! Pair adjustments, resolved per first glyph: which seconds are exceptions, and which row of a
//! class matrix answers for the rest.

use super::ir::*;
use super::{partition, union, Out, Pool};
use std::collections::BTreeMap;

/// Seconds with values of their own, and one more than the row for all others.
type Entry = (Vec<(u16, u32)>, u32);

pub struct Kerning {
    glyphs: u16,
    /// Value zero is no adjustment.
    pub values: Pool<Value>,
    /// What pairs that adjust both glyphs name instead: a value for either, and whether to move
    /// past the second glyph.
    both: Pool<(usize, usize, bool)>,
    entries: Pool<Entry>,
    /// A column map and a value for each of its columns.
    rows: Pool<(usize, Vec<u32>)>,
    columns: Pool<Vec<u16>>,
}

/// Whether some pair does more than adjust its first glyph.
pub fn adjusts_both(tables: &[(PairTable, bool)]) -> bool {
    tables.iter().any(|(table, moves_on)| {
        *moves_on
            || match table {
                PairTable::Glyphs(sets) => {
                    let mut values = sets.values().flat_map(|s| s.values());
                    values.any(|v| v.1 != Value::default())
                }
                PairTable::Classes { cells, .. } => {
                    cells.iter().flatten().any(|v| v.1 != Value::default())
                }
            }
    })
}

impl Kerning {
    pub fn new(glyphs: u16) -> Self {
        let mut values = Pool::new();
        values.add(Value::default());
        Self {
            glyphs,
            values,
            both: Pool::new(),
            entries: Pool::new(),
            rows: Pool::new(),
            columns: Pool::new(),
        }
    }

    /// Writes an operation's first glyphs. Returns them, and the second glyphs without which
    /// nothing happens.
    pub fn lower(&mut self, tables: &[(PairTable, bool)], out: &mut Out) -> (Set, Option<Set>) {
        let both = adjusts_both(tables);
        let mut value = |v: &(Value, Value), moves_on: bool| {
            let first = self.values.add(v.0);
            if !both {
                return first as u32;
            }
            let second = self.values.add(v.1);
            self.both.add((first, second, moves_on)) as u32
        };
        let mut firsts: BTreeMap<u16, (BTreeMap<u16, u32>, u32)> = BTreeMap::new();
        // Fonts also kern glyphs they do not have, which text never comes to.
        let glyphs = self.glyphs;
        for (table, moves_on) in tables {
            match table {
                PairTable::Glyphs(sets) => {
                    for (first, seconds) in sets.range(..glyphs) {
                        let entry = firsts.entry(*first).or_default();
                        if entry.1 != 0 {
                            continue;
                        }
                        for (second, v) in seconds.range(..glyphs) {
                            let v = value(v, *moves_on);
                            entry.0.entry(*second).or_insert(v);
                        }
                    }
                }
                PairTable::Classes {
                    rows,
                    columns,
                    cells,
                } => {
                    let of = |g| columns.get(&g).copied().unwrap_or(0);
                    let map = self.columns.add((0..self.glyphs).map(of).collect());
                    let mut ids = Vec::new();
                    for row in cells {
                        let row = row.iter().map(|v| value(v, *moves_on)).collect();
                        ids.push(self.rows.add((map, row)) as u32 + 1);
                    }
                    for (first, row) in rows.range(..glyphs) {
                        let entry = firsts.entry(*first).or_default();
                        if entry.1 == 0 {
                            entry.1 = ids[*row as usize];
                        }
                    }
                }
            }
        }
        let mut ids = Vec::new();
        let mut open = false;
        let mut seconds = Vec::new();
        for (exceptions, row) in firsts.values_mut() {
            if let Some(row) = row.checked_sub(1) {
                // An exception that says what its class says anyway is not one.
                let (map, cells) = &self.rows.items[row as usize];
                let columns = &self.columns.items[*map];
                exceptions.retain(|second, v| cells[columns[*second as usize] as usize] != *v);
                open = true;
            }
            seconds.push(Set::of(exceptions.keys().copied()));
            let exceptions = exceptions.iter().map(|(g, v)| (*g, *v)).collect();
            ids.push(self.entries.add((exceptions, *row)) as u32);
        }
        out.num(firsts.len() as u32);
        out.ascending(firsts.keys().map(|g| *g as u32));
        out.deltas(ids.iter().map(|i| *i as i32));
        (
            Set::of(firsts.keys().copied()),
            (!open).then(|| union(&seconds)),
        )
    }

    pub fn write(&self, out: &mut Out) {
        // Glyphs that share a column everywhere are one class.
        let maps = &self.columns.items;
        let (classes, members) = partition(self.glyphs as u32, |g| {
            maps.iter().map(|m| m[g as usize] as u64).collect()
        });
        out.num(members.len() as u32);
        out.all(classes.iter().map(|c| *c as u32));
        out.num(maps.len() as u32);
        for map in maps {
            out.all(members.iter().map(|g| map[*g as usize] as u32));
        }
        out.num(self.rows.items.len() as u32);
        for (map, cells) in &self.rows.items {
            out.num(*map as u32);
            out.num(cells.len() as u32);
            out.all(cells.iter().copied());
        }
        let entries = &self.entries.items;
        out.num(entries.len() as u32);
        out.all(entries.iter().map(|e| e.1));
        out.all(entries.iter().map(|e| e.0.len() as u32));
        for (exceptions, _) in entries {
            out.ascending(exceptions.iter().map(|e| e.0 as u32));
        }
        out.all(entries.iter().flat_map(|e| &e.0).map(|e| e.1));
        out.num(self.values.items.len() as u32);
        for side in 0..4 {
            out.all(
                self.values
                    .items
                    .iter()
                    .map(|v| (v.sides[side] << 1 ^ v.sides[side] >> 15) as u16 as u32),
            );
        }
        let both = &self.both.items;
        out.num(both.len() as u32);
        out.all(both.iter().map(|b| b.0 as u32));
        out.all(both.iter().map(|b| (b.1 << 1 | b.2 as usize) as u32));
    }
}
