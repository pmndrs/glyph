//! A variable font's position in its design space.

use super::face::hb_font_t;
use super::ot_layout::TableIndex;
use crate::format::*;
use crate::types::Tag;
use alloc::vec::Vec;

/// Normalized coordinates and everything they select, computed once.
#[derive(Clone, Debug, Default)]
pub struct Instance {
    /// How much each region applies: 16.16 for advances, `f32` for positions.
    fixed: Vec<i32>,
    float: Vec<f32>,
    pub(crate) feature_variations: [Option<u32>; 2],
}

fn mul_div(a: i32, b: i32, c: i32) -> i32 {
    let product = a.unsigned_abs() as u64 * b.unsigned_abs() as u64;
    let c_abs = c.unsigned_abs() as u64;
    let value = match c_abs {
        0 => i32::MAX,
        _ => ((product + (c_abs >> 1)) / c_abs) as i32,
    };
    if (a < 0) ^ (b < 0) ^ (c < 0) {
        value.wrapping_neg()
    } else {
        value
    }
}

const ONE: i32 = 0x10000;

impl<'a> hb_font_t<'a> {
    /// Normalizes `(axis tag, 16.16 value)` settings to 2.14 coordinates in axis order.
    pub fn normalize(&self, settings: &[(Tag, i32)]) -> Vec<i16> {
        let axes = self.d(self.section(S_VAR));
        if self.section(S_VAR) == 0 {
            return Vec::new();
        }
        let axis = |i: usize| axes + 1 + i * 11;
        let mut coords: Vec<i32> = (0..self.w(axes) as usize)
            .map(|i| {
                let d = |field: usize| self.d(axis(i) + field) as u32 as i32;
                let setting = settings
                    .iter()
                    .rev()
                    .find(|(tag, _)| i32::from_be_bytes(tag.to_be_bytes()) == d(0));
                let (min, default, max) = (d(2), d(4), d(6).max(d(2)));
                let value = setting.map_or(default, |(_, value)| (*value).clamp(min, max));
                let coord = if setting.is_none() || value == default {
                    0
                } else {
                    let limit = if value < default { min } else { max };
                    let scale = limit.saturating_sub(default);
                    mul_div(value.saturating_sub(default), ONE, scale.saturating_abs())
                };
                self.segment(self.d(axis(i) + 8), coord.clamp(-ONE, ONE))
            })
            .collect();
        let round = |coords: &[i32]| -> Vec<i16> {
            let coords = coords.iter();
            coords.map(|c| (c.wrapping_add(2) >> 2) as i16).collect()
        };
        let rows = (0..coords.len()).map(|i| self.w(axis(i) + 10));
        if rows.clone().any(|row| row != 0) {
            let instance = self.scalars(&round(&coords));
            for (row, coord) in rows.zip(&mut coords) {
                if row != 0 {
                    let delta = self.sum(row, |region| instance.float[region] as f64) * 4.0;
                    let delta = (delta + if delta >= 0.0 { 0.5 } else { -0.5 }) as i32;
                    *coord = coord.wrapping_add(delta).clamp(-ONE, ONE);
                }
            }
        }
        round(&coords)
    }

    /// The avar mapping of one axis.
    fn segment(&self, at: usize, coord: i32) -> i32 {
        if at == 0 {
            return coord;
        }
        let count = self.w(at) as usize;
        let from = |i: usize| (self.w(at + 1 + i * 2) as i16 as i32) << 2;
        let to = |i: usize| (self.w(at + 2 + i * 2) as i16 as i32) << 2;
        if let Some(i) = (0..count).find(|i| from(*i) == coord) {
            let j = (i..count)
                .take_while(|j| from(*j) == coord)
                .last()
                .unwrap_or(i);
            return match j - i {
                0 => to(i),
                2 => to(i + 1),
                _ if coord < 0 => to(j),
                _ if coord > 0 => to(i),
                _ if to(i).abs() < to(j).abs() => to(i),
                _ => to(j),
            };
        }
        let next = (0..count).find(|i| coord < from(*i)).unwrap_or(count);
        if next == 0 || next == count {
            let near = next.saturating_sub(1);
            return coord - from(near) + to(near);
        }
        let last = next - 1;
        let span = from(next) - from(last);
        to(last) + mul_div(to(next) - to(last), coord - from(last), span)
    }

    fn scalars(&self, coords: &[i16]) -> Instance {
        let section = self.section(S_VAR);
        let regions = self.d(section + 3);
        let mut instance = Instance::default();
        for i in 0..self.w(section + 2) as usize {
            let at = self.d(regions + i * 2);
            let (mut fixed, mut float) = (ONE, 1f32);
            for axis in self.words(at + 1, self.w(at) as usize * 4).chunks_exact(4) {
                let coord = coords.get(axis[0] as usize).copied().unwrap_or(0) as i32;
                let [start, peak, end] = [axis[1], axis[2], axis[3]].map(|v| v as i16 as i32);
                if coord < start || coord > end {
                    (fixed, float) = (0, 0.0);
                    break;
                }
                let (part, whole) = match coord.cmp(&peak) {
                    core::cmp::Ordering::Equal => continue,
                    core::cmp::Ordering::Less => (coord - start, peak - start),
                    core::cmp::Ordering::Greater => (end - coord, end - peak),
                };
                fixed = mul_div(fixed, part << 2, whole << 2);
                let real = |v: i32| v as f32 / 16384.0;
                float = (float * real(part)) / real(whole);
            }
            instance.fixed.push(fixed);
            instance.float.push(float);
        }
        instance
    }

    /// Evaluates normalized coordinates. `None` when the font was compiled without variations or
    /// does not vary.
    pub fn instance(&self, coords: &[i16]) -> Option<Instance> {
        if self.section(S_VAR) == 0 {
            return None;
        }
        let mut instance = self.scalars(coords);
        if coords.iter().any(|c| *c != 0) {
            instance.feature_variations = [TableIndex::GSUB, TableIndex::GPOS]
                .map(|table| self.feature_variation(table, coords));
        } else {
            // The default instance is the font as compiled.
            instance.fixed.clear();
        }
        Some(instance)
    }

    /// The font at an instance of it.
    pub fn at(&self, instance: &'a Instance) -> hb_font_t<'a> {
        let mut font = self.clone();
        if !instance.fixed.is_empty() || instance.feature_variations != [None; 2] {
            font.instance = Some(instance);
        }
        font
    }

    /// Sums a delta row over its regions in file order.
    #[inline]
    fn sum<T: core::iter::Sum<T> + Term>(&self, row: u16, scalar: impl Fn(usize) -> T) -> T {
        let at = self.d(self.d(self.section(S_VAR) + 5) + row as usize * 2);
        let head = self.w(at);
        let wide = (head & ROW_WIDE != 0) as usize;
        let count = (head & !ROW_WIDE) as usize;
        self.words(at + 1, count * (2 + wide))
            .chunks_exact(2 + wide)
            .map(|term| {
                let delta = match term.get(2) {
                    Some(high) => ((*high as u32) << 16 | term[1] as u32) as i32,
                    None => term[1] as i16 as i32,
                };
                T::times(delta, scalar(term[0] as usize))
            })
            .sum()
    }

    /// Variation delta for a compiled delta index; zero is no delta.
    pub(crate) fn delta(&self, row: u16) -> f32 {
        match self.instance {
            Some(instance) if row != 0 => {
                self.sum(row, |r| instance.float.get(r).map_or(0.0, |s| *s as f64)) as f32
            }
            _ => 0.0,
        }
    }

    pub(crate) fn advance_delta(&self, glyph: u32) -> i32 {
        let map = self.section(S_HVAR);
        let Some(instance) = self.instance.filter(|_| map != 0) else {
            return 0;
        };
        match self.map(map, glyph) {
            MISS => 0,
            row => {
                let scalar = |r: usize| instance.fixed.get(r).map_or(0, |s| *s as i64);
                ((self.sum(row, scalar) + 0x8000) >> 16) as i32
            }
        }
    }
}

trait Term {
    fn times(delta: i32, scalar: Self) -> Self;
}
impl Term for f64 {
    #[inline]
    fn times(delta: i32, scalar: f64) -> f64 {
        delta as f64 * scalar
    }
}
impl Term for i64 {
    #[inline]
    fn times(delta: i32, scalar: i64) -> i64 {
        delta as i64 * scalar
    }
}
