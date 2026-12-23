//! Pair adjustments, resolved per first glyph: which seconds are exceptions, and which row of a
//! class matrix answers for the rest.

use super::ir::*;
use super::{partition, union, Out, Pool};
use crate::compiler::{refuse, Result};
use std::collections::BTreeMap;

/// Seconds with values of their own, and one more than the row for all others.
type Entry = (Vec<(u16, u32)>, u32);

pub struct Kerning {
    glyphs: u16,
    /// Value zero is no adjustment.
    pub values: Pool<Value>,
    entries: Pool<Entry>,
    /// A column map and a value for each of its columns.
    rows: Pool<(usize, Vec<u32>)>,
    columns: Pool<Vec<u16>>,
}

impl Kerning {
    pub fn new(glyphs: u16) -> Self {
        let mut values = Pool::new();
        values.add([0; 4]);
        Self {
            glyphs,
            values,
            entries: Pool::new(),
            rows: Pool::new(),
            columns: Pool::new(),
        }
    }

    /// Writes an operation's first glyphs. Returns them, and the second glyphs without which
    /// nothing happens.
    pub fn lower(
        &mut self,
        tables: &[(PairTable, bool)],
        out: &mut Out,
    ) -> Result<(Set, Option<Set>)> {
        let mut value = |v: &(Value, Value)| {
            if v.1 == [0; 4] {
                Ok(self.values.add(v.0) as u32)
            } else {
                refuse("a pair that adjusts its second glyph")
            }
        };
        let mut firsts: BTreeMap<u16, (BTreeMap<u16, u32>, u32)> = BTreeMap::new();
        for (table, moves_on) in tables {
            if *moves_on {
                return refuse("a pair that adjusts its second glyph");
            }
            match table {
                PairTable::Glyphs(sets) => {
                    for (first, seconds) in sets {
                        let entry = firsts.entry(*first).or_default();
                        if entry.1 != 0 {
                            continue;
                        }
                        for (second, v) in seconds {
                            let v = value(v)?;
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
                        let row = row.iter().map(&mut value).collect::<Result<_>>()?;
                        ids.push(self.rows.add((map, row)) as u32 + 1);
                    }
                    for (first, row) in rows {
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
        Ok((
            Set::of(firsts.keys().copied()),
            (!open).then(|| union(&seconds)),
        ))
    }

    pub fn write(&self, out: &mut Out) {
        // Glyphs that share a column everywhere are one class.
        let maps = &self.columns.items;
        let (classes, members) = partition(self.glyphs, |g| {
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
                    .map(|v| (v[side] << 1 ^ v[side] >> 15) as u16 as u32),
            );
        }
    }
}
