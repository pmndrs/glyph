//! Variation axes, regions and deltas.

use super::out::{push_d, Map, Out};
use super::{refuse, Result};
use crate::format::*;
use read_fonts::tables::variations::{DeltaSetIndex, DeltaSetIndexMap, ItemVariationStore};
use read_fonts::types::MajorMinor;
use read_fonts::{FontRef, TableProvider};
use std::collections::HashMap;

/// Delta rows used by values, positions and advances, and the regions they refer to. Row zero is no
/// delta.
pub(super) struct Deltas<'a> {
    enabled: bool,
    store: Option<ItemVariationStore<'a>>,
    regions: Pool,
    rows: Pool,
}

#[derive(Default)]
struct Pool {
    ids: HashMap<Vec<u16>, u16>,
    items: Vec<Vec<u16>>,
}

impl Pool {
    fn add(&mut self, item: Vec<u16>) -> Result<u16> {
        if let Some(id) = self.ids.get(&item) {
            return Ok(*id);
        }
        let id = self.items.len() as u16;
        if id == MISS - 1 {
            return refuse("too many variation deltas");
        }
        self.items.push(item.clone());
        self.ids.insert(item, id);
        Ok(id)
    }
}

impl<'a> Deltas<'a> {
    pub fn new(store: Option<ItemVariationStore<'a>>, enabled: bool) -> Self {
        let mut rows = Pool::default();
        rows.add(vec![0]).expect("an empty pool has room");
        Self {
            enabled,
            store: store.filter(|_| enabled),
            regions: Pool::default(),
            rows,
        }
    }
    pub fn enabled(&self) -> bool {
        self.enabled
    }

    /// The row of a GDEF variation index.
    pub fn add(&mut self, outer: u16, inner: u16) -> Result<u16> {
        match self.store.clone() {
            Some(store) => self.row(&store, DeltaSetIndex { outer, inner }),
            None => Ok(0),
        }
    }

    /// A row that adds nothing and yet is there, which tells where text can be broken.
    pub fn nothing(&mut self) -> Result<u16> {
        self.rows.add(vec![0, 0])
    }

    /// A row that evaluates as the parser would: an unreadable delta set is no delta.
    fn row(&mut self, store: &ItemVariationStore, index: DeltaSetIndex) -> Result<u16> {
        Ok(self.read_row(store, index)?.unwrap_or(0))
    }

    fn read_row(
        &mut self,
        store: &ItemVariationStore,
        index: DeltaSetIndex,
    ) -> Result<Option<u16>> {
        let Some(Ok(data)) = store.item_variation_data().get(index.outer as usize) else {
            return Ok(None);
        };
        let Ok(regions) = store.variation_region_list() else {
            return Ok(None);
        };
        let regions = regions.variation_regions();
        let mut terms = Vec::new();
        for (i, delta) in data.delta_set(index.inner).enumerate() {
            let Some(region) = data.region_indexes().get(i) else {
                return Ok(None);
            };
            let Ok(region) = regions.get(region.get() as usize) else {
                return Ok(None);
            };
            if delta == 0 {
                continue;
            }
            let mut words = vec![0];
            for (axis, coordinates) in region.region_axes().iter().enumerate() {
                let [start, peak, end] = [
                    coordinates.start_coord(),
                    coordinates.peak_coord(),
                    coordinates.end_coord(),
                ]
                .map(|c| c.to_bits());
                if let Some(tent) = tent(axis, [start, peak, end]) {
                    words[0] += 1;
                    words.extend(tent.map(|side| side as u16));
                }
            }
            terms.push((self.regions.add(words)?, delta));
        }
        let wide = terms
            .iter()
            .any(|(_, delta)| i16::try_from(*delta).is_err());
        let mut words = vec![terms.len() as u16 | if wide { ROW_WIDE } else { 0 }];
        for (region, delta) in terms {
            words.extend([region, delta as u16]);
            if wide {
                words.push((delta >> 16) as u16);
            }
        }
        self.rows.add(words).map(Some)
    }

    /// Delta rows of advance widths, by glyph.
    pub fn advances(&mut self, out: &mut Out, font: &FontRef, num_glyphs: u32) -> Result<u32> {
        let Ok(hvar) = font.hvar() else {
            if font.gvar().is_ok() {
                return refuse("advances that vary through gvar alone, without HVAR");
            }
            return Ok(0);
        };
        let Ok(store) = hvar.item_variation_store() else {
            return Ok(0);
        };
        let mapping = hvar.advance_width_mapping().and_then(|m| m.ok());
        let mut rows = Map::new();
        for glyph in 0..num_glyphs {
            if let Some(index) = delta_index(mapping.as_ref(), glyph) {
                let row = self.row(&store, index)?;
                if row != 0 {
                    rows.insert(glyph as u16, row);
                }
            }
        }
        out.map(&rows)
    }

    /// `axes d, regions n, regions d, rows d, rows n`: axes are `n (tag d, min d, default d, max d,
    /// segments d, delta row)…`, segments `n (from, to)…`, regions and rows offsets `d…`. A region
    /// is `n (axis, start, peak, end)…` and a row `n (region, delta)…`, deltas being `d` when `n`
    /// has `ROW_WIDE`.
    pub fn write(&mut self, out: &mut Out, font: &FontRef) -> Result<u32> {
        let Ok(fvar) = font.fvar() else {
            return Ok(0);
        };
        // The reference shapes a font whose axes it cannot read as one without any.
        let Ok(axes) = fvar.axes() else {
            return Ok(0);
        };
        let avar = font.avar().ok();
        let mut words = vec![axes.len() as u16];
        for (i, axis) in axes.iter().enumerate() {
            let tag = u32::from_be_bytes(axis.axis_tag().to_be_bytes());
            let range = [axis.min_value(), axis.default_value(), axis.max_value()];
            push_d(&mut words, tag);
            range
                .iter()
                .for_each(|v| push_d(&mut words, v.to_bits() as u32));
            let segments = avar.as_ref().map(|avar| avar.axis_segment_maps());
            let segments = segments.and_then(|maps| maps.get(i)?.ok());
            let segments: Vec<[i16; 2]> = segments.map_or(Vec::new(), |map| {
                let pairs = map.axis_value_maps().iter();
                pairs
                    .map(|m| [m.from_coordinate().to_bits(), m.to_coordinate().to_bits()])
                    .collect()
            });
            let at = match trimmed(&segments) {
                [] => 0,
                pairs => {
                    let mut blob = vec![pairs.len() as u16];
                    blob.extend(pairs.iter().flatten().map(|v| *v as u16));
                    out.blob(blob)
                }
            };
            push_d(&mut words, at);
            let mut row = 0;
            if let Some(avar) = avar
                .as_ref()
                .filter(|a| a.version() != MajorMinor::VERSION_1_0)
            {
                let mapping = avar.axis_index_map().and_then(|m| m.ok());
                if let Some(Ok(store)) = avar.var_store() {
                    if let Some(index) = delta_index(mapping.as_ref(), i as u32) {
                        row = self.row(&store, index)?;
                    }
                }
            }
            words.push(row);
        }
        let axes = out.blob(words);
        let mut section = Vec::new();
        push_d(&mut section, axes);
        section.push(self.regions.items.len() as u16);
        for pool in [&self.regions, &self.rows] {
            let offsets: Vec<u32> = pool.items.iter().map(|i| out.blob(i.clone())).collect();
            push_d(&mut section, out.offsets(&offsets));
        }
        section.push(self.rows.items.len() as u16);
        Ok(out.blob(section))
    }
}

fn delta_index(mapping: Option<&DeltaSetIndexMap>, item: u32) -> Option<DeltaSetIndex> {
    match mapping {
        Some(mapping) => mapping.get(item).ok(),
        None => Some(DeltaSetIndex {
            outer: 0,
            inner: item as u16,
        }),
    }
}

/// Leaves out the repeated caps at -1 and 1 that the segment lookup skips.
pub(super) fn trimmed(mut pairs: &[[i16; 2]]) -> &[[i16; 2]] {
    const ONE: i16 = 0x4000;
    if let [[from, to], next, ..] = pairs {
        if [*from, *to, next[0]] == [-ONE; 3] {
            pairs = &pairs[1..];
        }
    }
    if let [.., previous, [from, to]] = pairs {
        if [*from, *to, previous[0]] == [ONE; 3] {
            pairs = &pairs[..pairs.len() - 1];
        }
    }
    pairs
}

/// How a region narrows along an axis, by the axis, start, peak and end, `None` for one that does
/// not. A shape that makes no sense leaves out the middle, which is written as a peak there.
pub fn tent(axis: usize, [start, peak, end]: [i16; 3]) -> Option<[i16; 4]> {
    let axis = axis as i16;
    if peak == 0 {
        None
    } else if start > peak || peak > end || start < 0 && end > 0 {
        Some([axis, 0, 0, 0])
    } else {
        Some([axis, start, peak, end])
    }
}
