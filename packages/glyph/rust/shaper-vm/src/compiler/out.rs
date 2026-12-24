//! The word stream and the encodings shared by every section.

use super::{refuse, Result};
use crate::format::*;
use std::collections::{BTreeMap, HashMap};

/// Glyph to value, the compiler's form of a glyph map.
pub(super) type Map = BTreeMap<u16, u16>;

/// Append-only words. Equal blobs are stored once.
pub(super) struct Out {
    pub words: Vec<u16>,
    /// How many glyphs the font has.
    pub glyphs: u32,
    interned: HashMap<Vec<u16>, u32>,
}

pub(super) fn push_d(words: &mut Vec<u16>, value: u32) {
    words.extend([value as u16, (value >> 16) as u16]);
}

impl Out {
    pub fn new(glyphs: u32) -> Self {
        Self {
            words: vec![0; HEADER_WORDS],
            glyphs,
            interned: HashMap::new(),
        }
    }

    pub fn set_d(&mut self, at: usize, value: u32) {
        self.words[at] = value as u16;
        self.words[at + 1] = (value >> 16) as u16;
    }

    /// Stores a blob and returns its offset.
    pub fn blob(&mut self, blob: Vec<u16>) -> u32 {
        if let Some(at) = self.interned.get(&blob) {
            return *at;
        }
        let at = self.words.len() as u32;
        self.words.extend(&blob);
        self.interned.insert(blob, at);
        at
    }

    pub fn map(&mut self, map: &Map) -> Result<u32> {
        let blob = encode_map(map)?;
        Ok(self.blob(blob))
    }

    /// A list of offsets: `d…`
    pub fn offsets(&mut self, offsets: &[u32]) -> u32 {
        let mut words = Vec::new();
        offsets.iter().for_each(|d| push_d(&mut words, *d));
        self.blob(words)
    }
}

/// Picks the smallest encoding of a map, preferring direct indexing while it stays cheap. A kilobyte
/// of direct indexing compresses to little and saves a search per glyph.
fn encode_map(map: &Map) -> Result<Vec<u16>> {
    let Some((&first, _)) = map.first_key_value() else {
        return Ok(vec![M_EMPTY, 0]);
    };
    let last = *map.last_key_value().unwrap().0;
    if map.values().any(|v| *v == MISS) {
        return refuse("a glyph map value of 0xFFFF");
    }
    let span = last as usize - first as usize + 1;
    let mut options: Vec<(bool, Vec<u16>)> = Vec::new();

    if span <= u16::MAX as usize {
        if map.values().all(|v| *v == 0) {
            let mut words = vec![0; span.div_ceil(16)];
            for g in map.keys() {
                let i = (g - first) as usize;
                words[i / 16] |= 1 << (i % 16);
            }
            options.push((true, [vec![M_BITS, first, span as u16], words].concat()));
        }
        if map.values().all(|v| *v < 0xFF) {
            let mut bytes = vec![0xFFu8; span + span % 2];
            for (g, v) in map {
                bytes[(g - first) as usize] = *v as u8;
            }
            let words = bytes.chunks(2).map(|b| u16::from_le_bytes([b[0], b[1]]));
            let mut blob = vec![M_DENSE8, first, span as u16];
            blob.extend(words);
            options.push((true, blob));
        }
        let mut blob = vec![M_DENSE16, first, span as u16];
        blob.extend((first..=last).map(|g| map.get(&g).copied().unwrap_or(MISS)));
        options.push((true, blob));
    }
    for (kind, step) in [(M_CONST, 0), (M_STEP, 1)] {
        let mut runs: Vec<(u16, u16, u16)> = Vec::new();
        for (&g, &v) in map {
            match runs.last_mut() {
                Some((start, end, value))
                    if *end as u32 + 1 == g as u32
                        && value.wrapping_add(step * (g - *start)) == v =>
                {
                    *end = g;
                }
                _ => runs.push((g, g, v)),
            }
        }
        let mut blob = vec![kind, runs.len() as u16];
        blob.extend(runs.iter().map(|r| r.0));
        blob.extend(runs.iter().map(|r| r.1));
        blob.extend(runs.iter().map(|r| r.2));
        options.push((false, blob));
    }
    if map.values().enumerate().all(|(i, v)| i == *v as usize) {
        let mut blob = vec![M_LIST, map.len() as u16];
        blob.extend(map.keys());
        options.push((false, blob));
    }
    let smallest = options.iter().map(|(_, b)| b.len()).min().unwrap();
    let direct = options
        .iter()
        .filter(|(direct, b)| *direct && b.len() <= (smallest * 2).max(512))
        .min_by_key(|(_, b)| b.len());
    Ok(direct
        .or_else(|| options.iter().min_by_key(|(_, b)| b.len()))
        .unwrap()
        .1
        .clone())
}
