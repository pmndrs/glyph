//! Outlines of cubic curves as sums over the regions of a design.
//!
//! Every coordinate is a number and a multiple of how far each region reaches. So a glyph is drawn
//! where no region does, and once for each region where that one alone does in full.

use super::outline::{tents_of, Form, Order, Place, Term};
use read_fonts::ps::cff::blend::BlendState;
use read_fonts::ps::cff::index::Index;
use read_fonts::ps::cff::CffFontRef;
use read_fonts::ps::cs::{self, CommandSink};
use read_fonts::tables::variations::ItemVariationStore;
use read_fonts::types::{F2Dot14, Fixed, GlyphId};
use read_fonts::{FontData, FontRead, FontRef, TableProvider};

/// With more regions the store made here would not fit its offsets.
const MOST_REGIONS: usize = 1 << 12;

pub struct Curves<'a> {
    font: CffFontRef<'a>,
    /// Where each region is.
    pub regions: Vec<Term>,
    /// The font's store, but with an axis for each region, along which that alone is reached.
    apart: Vec<u8>,
}

impl<'a> Curves<'a> {
    pub fn new(font: &FontRef<'a>) -> Option<Self> {
        let data = font.cff2().ok()?.offset_data().as_bytes();
        let font = CffFontRef::new_cff2(data, None).ok()?;
        let (regions, apart) = match font.var_store() {
            Some(store) => (regions(store)?, apart(store)?),
            None => Default::default(),
        };
        Some(Self {
            font,
            regions,
            apart,
        })
    }

    /// The points of a glyph's curves, those that only pull at them among them.
    pub fn points(&self, glyph: GlyphId) -> Option<Vec<Place>> {
        let mut at = vec![F2Dot14::ZERO; self.regions.len()];
        let from = self.draw(glyph, &at)?;
        let base = |point: &[Fixed; 2]| {
            point.map(|v| Form {
                base: v.to_f32(),
                by: Vec::new(),
            })
        };
        let mut points: Vec<[Form; 2]> = from.iter().map(base).collect();
        for region in 0..at.len() {
            at[region] = F2Dot14::ONE;
            let moved = self.draw(glyph, &at)?;
            at[region] = F2Dot14::ZERO;
            for ((point, to), from) in points.iter_mut().zip(moved).zip(&from) {
                for side in 0..2 {
                    point[side].add(region, (to[side] - from[side]).to_f32());
                }
            }
        }
        Some(points.into_iter().map(|p| p.map(Into::into)).collect())
    }

    fn draw(&self, glyph: GlyphId, at: &[F2Dot14]) -> Option<Vec<[Fixed; 2]>> {
        let font = &self.font;
        let subfont = font.subfont(font.subfont_index(glyph)?, &[]).ok()?;
        let own = match subfont.subrs_offset() as usize {
            0 => Index::Empty,
            offset => Index::new(font.data().get(offset..)?, true).ok()?,
        };
        let blend = match self.apart.is_empty() {
            true => None,
            false => {
                let store = ItemVariationStore::read(FontData::new(&self.apart)).ok()?;
                BlendState::new(store, at, subfont.vs_index()).ok()
            }
        };
        let charstring = font.charstrings().get(glyph.to_u32() as usize).ok()?;
        let context = (font.data(), font.charstrings(), font.global_subrs(), &own);
        let mut points = Points::default();
        cs::evaluate(&context, blend, charstring, &mut points).ok()?;
        Some(points.all)
    }
}

fn regions(store: &ItemVariationStore) -> Option<Vec<Term>> {
    let regions = store.variation_region_list().ok()?.variation_regions();
    let regions = regions
        .iter()
        .map(|region| {
            let tents = tents_of(&region.ok()?);
            let order = Order::default();
            // All glyphs share these.
            let glyph = GlyphId::NOTDEF;
            Some(Term {
                glyph,
                tents,
                order,
            })
        })
        .collect::<Option<Vec<_>>>()?;
    (regions.len() <= MOST_REGIONS).then_some(regions)
}

/// Writes a store like another, but for where its regions are, and without any rows.
fn apart(store: &ItemVariationStore) -> Option<Vec<u8>> {
    let count = store.variation_region_list().ok()?.region_count();
    let parts = store.item_variation_data();
    let mut out = 1u16.to_be_bytes().to_vec();
    let head = 8 + parts.len() * 4;
    out.extend((head as u32).to_be_bytes());
    out.extend((parts.len() as u16).to_be_bytes());
    let mut list = [count, count].map(u16::to_be_bytes).concat();
    for region in 0..count {
        for axis in 0..count {
            let peak = if axis == region {
                F2Dot14::ONE
            } else {
                F2Dot14::ZERO
            };
            list.extend(
                [F2Dot14::ZERO, peak, peak]
                    .map(F2Dot14::to_be_bytes)
                    .concat(),
            );
        }
    }
    for part in parts.iter() {
        let at = match part {
            None => 0,
            Some(part) => {
                let at = head + list.len();
                let which = part.ok()?.region_indexes();
                list.extend([0, 0, which.len() as u16].map(u16::to_be_bytes).concat());
                list.extend(which.iter().flat_map(|region| region.get().to_be_bytes()));
                at
            }
        };
        out.extend((at as u32).to_be_bytes());
    }
    out.extend(list);
    Some(out)
}

/// Every point that lines and curves go through or are pulled by.
#[derive(Default)]
struct Points {
    at: [Fixed; 2],
    all: Vec<[Fixed; 2]>,
}

impl Points {
    fn draw(&mut self, points: &[[Fixed; 2]]) {
        self.all.push(self.at);
        self.all.extend(points);
        self.at = points[points.len() - 1];
    }
}

impl CommandSink for Points {
    fn move_to(&mut self, x: Fixed, y: Fixed) {
        self.at = [x, y];
    }
    fn line_to(&mut self, x: Fixed, y: Fixed) {
        self.draw(&[[x, y]]);
    }
    fn curve_to(&mut self, ax: Fixed, ay: Fixed, bx: Fixed, by: Fixed, x: Fixed, y: Fixed) {
        self.draw(&[[ax, ay], [bx, by], [x, y]]);
    }
    fn close(&mut self) {}
}
