//! Compiles a font to the words the VM executes.
//!
//! Every table is read with the parser and the selection rules HarfRust uses, and written with the
//! same meaning. Whatever cannot be written exactly is refused, never approximated.

pub mod aat;
mod arabic_symbols;
mod base;
mod blocklist;
mod charmap;
mod kern;
pub mod languages;
mod layout;
mod lookups;
mod macroman;
mod metrics;
mod out;
pub mod program;
pub mod sound;
mod variations;

use crate::format::*;
use out::{Map, Out};
use read_fonts::tables::gdef::Gdef;
use read_fonts::tables::layout::{ClassDef, CoverageTable};
use read_fonts::types::Tag;
pub use read_fonts::FontRef;
use read_fonts::{ReadError, TableProvider};
use std::borrow::Cow;
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// Why a font was refused.
#[derive(Debug, Clone)]
pub enum Refused {
    /// A part that cannot be read, where nothing can be left out for it.
    Unreadable(ReadError),
    Limit(Cow<'static, str>),
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("font cannot be compiled: ")?;
        match self {
            Self::Unreadable(error) => error.fmt(f),
            Self::Limit(limit) => limit.fmt(f),
        }
    }
}
impl std::error::Error for Refused {}
impl From<ReadError> for Refused {
    fn from(error: ReadError) -> Self {
        Self::Unreadable(error)
    }
}

type Result<T> = std::result::Result<T, Refused>;

fn refuse<T>(reason: impl Into<Cow<'static, str>>) -> Result<T> {
    Err(Refused::Limit(reason.into()))
}

trait OrRefuse<T> {
    fn or_refuse(self, reason: &'static str) -> Result<T>;
}
impl<T> OrRefuse<T> for Option<T> {
    fn or_refuse(self, reason: &'static str) -> Result<T> {
        self.ok_or(Refused::Limit(Cow::Borrowed(reason)))
    }
}
impl<T, E> OrRefuse<T> for std::result::Result<T, E> {
    fn or_refuse(self, reason: &'static str) -> Result<T> {
        self.ok().or_refuse(reason)
    }
}

/// Optional sections. A font compiled without one is refused by the VM where it would be needed,
/// except `variations`, without which the font is compiled at its default instance.
#[derive(Clone, Copy, Debug, Default)]
pub struct Options {
    /// Glyph boxes, for hosts that do not supply them.
    pub extents: bool,
    /// Vertical advances and origins.
    pub vertical: bool,
    /// Variation regions, deltas and feature variations.
    pub variations: bool,
    /// What the library says of all scripts, and not only of those the font has characters of or
    /// lists. Text of others is shaped as common characters are. For programs only.
    pub every_script: bool,
}

/// Word counts of a compiled font's sections, in section order.
pub type Sizes = Vec<(&'static str, usize)>;

/// Compiles one font face.
pub fn compile(font: &FontRef, options: Options) -> Result<Vec<u16>> {
    compile_with_sizes(font, options).map(|(words, _)| words)
}

/// Compiles one font face and reports how many words each step added.
pub fn compile_with_sizes(font: &FontRef, options: Options) -> Result<(Vec<u16>, Sizes)> {
    front(font, options, true)
}

/// What a font says of its glyphs, unless the table is broken or known to be wrong.
fn definitions<'a>(font: &FontRef<'a>) -> Option<Gdef<'a>> {
    sound::table(font, b"GDEF", sound::has_gdef)?;
    let len = |tag: &[u8; 4]| {
        font.table_data(Tag::new(tag))
            .map_or(0, |data| data.len() as u32)
    };
    let is_wrong = blocklist::is_gdef_blocklisted(len(b"GDEF"), len(b"GSUB"), len(b"GPOS"));
    font.gdef().ok().filter(|_| !is_wrong)
}

/// Reads a font. `program` reads metrics that vary, and vertical ones, on its own.
fn front(font: &FontRef, options: Options, with_metrics: bool) -> Result<(Vec<u16>, Sizes)> {
    // What fonts of more than 65,535 glyphs have in place of tables this knows.
    let large = [b"MAXP", b"GLYF", b"HMTX", b"VMTX", b"GVAR"];
    if let Some(tag) = large
        .iter()
        .find(|tag| font.data_for_tag(Tag::new(tag)).is_some())
    {
        return refuse(format!("the table {}", Tag::new(tag)));
    }
    let mut out = Out::new(base::glyph_count(font));
    let mut sizes = Sizes::new();
    let mut sections = [0; SECTION_COUNT];
    let mut at = out.words.len();
    let mut measure = |out: &Out, name| {
        sizes.push((name, out.words.len() - at));
        at = out.words.len();
    };

    let has_gsub = sound::table(font, b"GSUB", sound::has_gsub).is_some();
    let gsub = font.gsub().ok().filter(|_| has_gsub);
    let has_gpos = sound::table(font, b"GPOS", sound::has_gpos).is_some();
    let gpos = font.gpos().ok().filter(|_| has_gpos);
    let gdef = definitions(font);

    let store = gdef.as_ref().and_then(|gdef| gdef.item_var_store()?.ok());
    let mut deltas = variations::Deltas::new(store, options.variations);
    let mut flags = 0;

    let metrics = metrics::Basics::new(font);
    sections[S_ADVANCES] = metrics.advances(&mut out)?;
    measure(&out, "advances");
    (sections[S_CMAP], sections[S_UVS]) = charmap::write(&mut out, font)?;
    measure(&out, "cmap");
    let (section, has_classes) = glyph_definitions(&mut out, gdef.as_ref())?;
    sections[S_GDEF] = section;
    flags |= if has_classes { F_GLYPH_CLASSES } else { 0 };
    measure(&out, "gdef");

    // Conditions can hold at the default position too, which a program heeds.
    let has_cases = options.variations || !with_metrics;
    let mut anchors = lookups::Anchors::default();
    if let Some(gsub) = &gsub {
        flags |= F_GSUB;
        let table = layout::Table::gsub(gsub, has_cases);
        sections[S_GSUB] = table.write(&mut out, &mut anchors, &mut deltas)?;
    }
    measure(&out, "gsub");
    if let Some(gpos) = &gpos {
        flags |= F_GPOS;
        let table = layout::Table::gpos(gpos, has_cases);
        sections[S_GPOS] = table.write(&mut out, &mut anchors, &mut deltas)?;
    }
    sections[S_ANCHORS] = anchors.write(&mut out);
    measure(&out, "gpos");
    let has_kern = sound::table(font, b"kern", sound::has_kern).is_some();
    if let (true, Ok(kern)) = (has_kern, font.kern()) {
        flags |= F_KERN;
        let deletes = aat::substitutes(font);
        let glyphs = metrics.num_glyphs as u32;
        sections[S_KERN] = kern::write(&mut out, &kern, glyphs, deletes, &mut flags)?;
    }
    measure(&out, "kern");
    if options.extents {
        sections[S_EXTENTS] = metrics.extents(&mut out);
    }
    if options.vertical && with_metrics {
        sections[S_VERTICAL] = metrics.vertical(&mut out)?;
    }
    measure(&out, "extents and vertical");
    if options.variations {
        if with_metrics {
            sections[S_HVAR] = deltas.advances(&mut out, font, metrics.num_glyphs)?;
        }
        sections[S_VAR] = deltas.write(&mut out, font)?;
    }
    measure(&out, "variations");

    out.words[0] = MAGIC;
    out.words[1] = VERSION;
    out.words[H_FLAGS] = flags;
    out.words[H_UPEM] = metrics.units_per_em;
    out.words[H_NUM_GLYPHS] = metrics
        .num_glyphs
        .try_into()
        .or_refuse("more than 65535 glyphs")?;
    out.words[H_ASCENT] = metrics.ascent as u16;
    out.words[H_DESCENT] = metrics.descent as u16;
    out.set_d(H_LEN, out.words.len() as u32);
    for (i, section) in sections.into_iter().enumerate() {
        out.set_d(H_SECTIONS + i * 2, section);
    }
    Ok((out.words, sizes))
}

/// Where HarfBuzz's search of a list lands, which counts where a font repeats an entry or has them
/// out of order. `order` tells on which side of an entry the search goes on.
fn search(count: usize, order: impl Fn(usize) -> Ordering) -> Option<usize> {
    let (mut from, mut to) = (0, count);
    while from < to {
        let at = (from + to - 1) / 2;
        match order(at) {
            Ordering::Less => to = at,
            Ordering::Greater => from = at + 1,
            Ordering::Equal => return Some(at),
        }
    }
    None
}

/// The keys of a list that a search finds, with their places.
fn found<K: Ord + Copy>(keys: impl Iterator<Item = K>) -> BTreeMap<K, usize> {
    let keys: Vec<K> = keys.collect();
    let place = |key: &K| Some((*key, search(keys.len(), |at| key.cmp(&keys[at]))?));
    keys.iter().filter_map(place).collect()
}

/// On which side of a range, given with its last, a key is.
fn side<T: Ord>(key: T, [first, last]: [T; 2]) -> Ordering {
    match key < first {
        true => Ordering::Less,
        false => key.cmp(&last).max(Ordering::Equal),
    }
}

/// What ranges of glyphs, each with its last and a number, say of all they hold. From one glyph of a
/// range to the next the number grows by `step`.
fn numbered(ranges: impl Iterator<Item = [u16; 3]>, step: u16) -> Map {
    let all: Vec<_> = ranges.collect();
    let find = |g| {
        let at = search(all.len(), |at| side(g, [all[at][0], all[at][1]]))?;
        all[at][2].checked_add((g - all[at][0]) * step)
    };
    let glyphs = all.iter().flat_map(|[first, last, _]| *first..=*last);
    glyphs.filter_map(|g| Some((g, find(g)?))).collect()
}

/// Glyphs of a coverage table with the index its lookup returns.
fn coverage(table: &CoverageTable) -> Map {
    match table {
        CoverageTable::Format1(t) => {
            let all = t.glyph_array().iter().map(|g| g.get().to_u16());
            numbered(all.zip(0..).map(|(g, i)| [g, g, i]), 0)
        }
        CoverageTable::Format2(t) => {
            let all = t.range_records().iter().map(|r| {
                let [first, last] = [r.start_glyph_id(), r.end_glyph_id()].map(|g| g.to_u16());
                [first, last, r.start_coverage_index()]
            });
            numbered(all, 1)
        }
    }
}

/// Glyphs of a class definition whose lookup returns a class other than zero.
fn classes(table: &ClassDef) -> Map {
    let mut classes: Map = match table {
        ClassDef::Format1(t) => t.iter().map(|(g, class)| (g.to_u16(), class)).collect(),
        ClassDef::Format2(t) => {
            let all = t.class_range_records().iter().map(|r| {
                let [first, last] = [r.start_glyph_id(), r.end_glyph_id()].map(|g| g.to_u16());
                [first, last, r.class()]
            });
            numbered(all, 0)
        }
    };
    classes.retain(|_, class| *class != 0);
    classes
}

/// `glyph properties map d, mark sets d, property values…`
fn glyph_definitions(out: &mut Out, gdef: Option<&Gdef>) -> Result<(u32, bool)> {
    let class_def = gdef.and_then(|g| g.glyph_class_def()?.ok());
    let attach = gdef.and_then(|g| g.mark_attach_class_def()?.ok());
    let attach = attach.as_ref().map(classes).unwrap_or_default();
    let mut palette = Vec::new();
    let mut props = Map::new();
    for (g, class) in class_def.as_ref().map(classes).unwrap_or_default() {
        let value = match class {
            1 => 2,
            2 => 4,
            3 => attach.get(&g).map_or(0, |class| class << 8) | 8,
            _ => continue,
        };
        let index = palette.iter().position(|p| *p == value).unwrap_or_else(|| {
            palette.push(value);
            palette.len() - 1
        });
        props.insert(g, index as u16);
    }
    let mut sets = 0;
    if let Some(Ok(table)) = gdef.and_then(|g| g.mark_glyph_sets_def()) {
        let mut words = vec![table.coverages().len() as u16];
        for set in table.coverages().iter() {
            let set = set.map(|c| coverage(&c)).unwrap_or_default();
            let set: Map = set.into_keys().map(|g| (g, 0)).collect();
            let at = out.map(&set)?;
            out::push_d(&mut words, at);
        }
        sets = out.blob(words);
    }
    let mut section = Vec::new();
    let map = out.map(&props)?;
    out::push_d(&mut section, map);
    out::push_d(&mut section, sets);
    section.extend(palette);
    Ok((out.blob(section), class_def.is_some()))
}
