//! What the vendored reference gets wrong at the default position.
//!
//! It heeds conditions on features only once a position is set. HarfBuzz and later releases of
//! the reference also do where nothing has moved, and so do programs. For fonts with a condition
//! that holds there, the reference is given a font whose features are the ones that stand in.

use super::with_tables;
use read_fonts::tables::layout::{Condition, FeatureList, FeatureVariations};
use read_fonts::types::Tag;
use read_fonts::{FontRef, TableProvider};

/// The font without conditions, if any of them hold at the default position.
pub fn at_rest(font: &FontRef) -> Option<Vec<u8>> {
    let gsub = font.gsub().ok().and_then(|table| {
        let changes = table.feature_variations()?.ok()?;
        resolved(font, b"GSUB", &table.feature_list().ok()?, &changes)
    });
    let gpos = font.gpos().ok().and_then(|table| {
        let changes = table.feature_variations()?.ok()?;
        resolved(font, b"GPOS", &table.feature_list().ok()?, &changes)
    });
    let tables = [(*b"GSUB", gsub), (*b"GPOS", gpos)];
    let changed = tables
        .iter()
        .filter_map(|(tag, table)| Some((*tag, table.as_deref()?)));
    let changed: Vec<_> = changed.collect();
    (!changed.is_empty()).then(|| with_tables(font, &changed))
}

/// A table of version 1.0 with another list of features before all it had.
fn resolved(
    font: &FontRef,
    tag: &[u8; 4],
    features: &FeatureList,
    changes: &FeatureVariations,
) -> Option<Vec<u8>> {
    let data = changes.offset_data();
    let record = changes.feature_variation_records().iter().find(|record| {
        record.condition_set_offset().is_null()
            || record.condition_set(data).is_some_and(|set| {
                let holds = |condition| match condition {
                    Condition::Format1AxisRange(range) => {
                        range.filter_range_min_value().to_bits() <= 0
                            && range.filter_range_max_value().to_bits() >= 0
                    }
                    _ => false,
                };
                set.is_ok_and(|set| set.conditions().iter().flatten().all(holds))
            })
    })?;
    let others = record.feature_table_substitution(data)?.ok()?;
    let mut head = (features.feature_records().len() as u16)
        .to_be_bytes()
        .to_vec();
    let mut body = Vec::new();
    let start = 2 + features.feature_records().len() * 6;
    for (i, record) in features.feature_records().iter().enumerate() {
        let other = others
            .substitutions()
            .iter()
            .find(|s| s.feature_index() as usize == i);
        let other = other.and_then(|s| s.alternate_feature(others.offset_data()).ok());
        let feature = other.or_else(|| record.feature(features.offset_data()).ok())?;
        head.extend(record.feature_tag().to_be_bytes());
        head.extend(u16::try_from(start + body.len()).ok()?.to_be_bytes());
        let lookups = feature.lookup_list_indices();
        let words = [0, lookups.len() as u16]
            .into_iter()
            .chain(lookups.iter().map(|i| i.get()));
        body.extend(words.flat_map(u16::to_be_bytes));
    }
    head.extend(body);
    let old = font.table_data(Tag::new(tag))?;
    let old = old.as_bytes();
    let offset = |at: usize| {
        let offset = u16::from_be_bytes([old[at], old[at + 1]]) as usize;
        let moved = u16::try_from(offset + 10 + head.len());
        moved
            .expect("a table with room for another list")
            .to_be_bytes()
    };
    let list = 10u16.to_be_bytes();
    let mut table = [[0, 1], [0, 0], offset(4), list, offset(8)].concat();
    table.extend(&head);
    table.extend(old);
    Some(table)
}
