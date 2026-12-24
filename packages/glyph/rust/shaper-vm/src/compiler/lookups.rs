//! GSUB and GPOS lookups.

use super::out::{push_d, Map, Out};
use super::variations::Deltas;
use super::{classes, coverage, found, OrRefuse, Refused, Result};
use crate::format::*;
use crate::vm::set_digest::hb_set_digest_t;
use read_fonts::tables::gpos::{
    AnchorTable, CursivePosFormat1, DeviceOrVariationIndex, MarkArray, MarkBasePosFormat1,
    MarkLigPosFormat1, MarkMarkPosFormat1, PairPos, PairPosFormat1, PairPosFormat2, SinglePos,
    ValueFormat,
};
use read_fonts::tables::gsub::{
    AlternateSubstFormat1, ExtensionSubstFormat1, LigatureSubstFormat1, MultipleSubstFormat1,
    ReverseChainSingleSubstFormat1, SingleSubst,
};
use read_fonts::tables::layout::{
    ChainedSequenceContext, ClassDef, CoverageTable, Lookup, LookupFlag, SequenceContext,
    SequenceLookupRecord,
};
use read_fonts::types::Scalar;
use read_fonts::{ArrayOfOffsets, FontData, FontRead, ReadError};
use std::collections::{BTreeMap, BTreeSet, HashMap};

/// Attachment points shared by all lookups. Identifiers count from one; zero is no anchor.
#[derive(Default)]
pub(super) struct Anchors {
    ids: HashMap<[u16; 4], u16>,
    records: Vec<[u16; 4]>,
}

impl Anchors {
    /// A point of a format there is not lies at zero, as HarfBuzz has it. One that is missing or
    /// outside of the table is none.
    fn point(&mut self, anchor: Anchor, deltas: &mut Deltas) -> Result<u16> {
        match anchor {
            Some(Ok(anchor)) => self.add(&anchor, deltas),
            Some(Err(ReadError::InvalidFormat(_))) => self.record([0; 4]),
            _ => Ok(0),
        }
    }

    fn add(&mut self, anchor: &AnchorTable, deltas: &mut Deltas) -> Result<u16> {
        let mut delta =
            |device: Option<std::result::Result<DeviceOrVariationIndex, ReadError>>| match device {
                Some(Ok(DeviceOrVariationIndex::VariationIndex(v))) => {
                    deltas.add(v.delta_set_outer_index(), v.delta_set_inner_index())
                }
                _ => Ok(0),
            };
        self.record([
            anchor.x_coordinate() as u16,
            anchor.y_coordinate() as u16,
            delta(anchor.x_device())?,
            delta(anchor.y_device())?,
        ])
    }

    fn record(&mut self, record: [u16; 4]) -> Result<u16> {
        if let Some(id) = self.ids.get(&record) {
            return Ok(*id);
        }
        self.records.push(record);
        let id = self
            .records
            .len()
            .try_into()
            .or_refuse("too many anchors")?;
        self.ids.insert(record, id);
        Ok(id)
    }

    /// `size, (x, y, x delta, y delta)…`, without the delta columns when every one is zero.
    pub fn write(&self, out: &mut Out) -> u32 {
        let varies = self.records.iter().any(|r| r[2] != 0 || r[3] != 0);
        let size = if varies { 4 } else { 2 };
        let mut words = vec![size as u16];
        self.records.iter().for_each(|r| words.extend(&r[..size]));
        out.blob(words)
    }
}

pub(super) struct LookupSource<'a> {
    pub table: FontData<'a>,
    pub offset: usize,
    pub is_subst: bool,
}

/// A compiled subtable and the glyphs it applies to.
struct Subtable {
    glyphs: Vec<u16>,
    words: Vec<u16>,
}

struct Compiler<'c, 'd> {
    out: &'c mut Out,
    anchors: &'c mut Anchors,
    deltas: &'c mut Deltas<'d>,
    nested: BTreeSet<u16>,
}

impl<'a> LookupSource<'a> {
    /// The lookup record and the lookups its rules call, or `None` when HarfRust ignores it.
    pub fn compile(
        &self,
        out: &mut Out,
        anchors: &mut Anchors,
        deltas: &mut Deltas,
    ) -> Result<Option<(Vec<u16>, BTreeSet<u16>)>> {
        let Some(data) = self.table.split_off(self.offset) else {
            return Ok(None);
        };
        let Ok(lookup) = Lookup::<()>::read(data) else {
            return Ok(None);
        };
        let flag = lookup.lookup_flag().to_bits();
        let mut props = flag as u32;
        if flag & LookupFlag::USE_MARK_FILTERING_SET.to_bits() != 0 {
            props |= (lookup.mark_filtering_set().unwrap_or_default() as u32) << 16;
        }
        let kind = lookup.lookup_type();
        let offsets = lookup.subtable_offsets().iter();
        let offsets: Vec<usize> = offsets
            .map(|o| self.offset + o.get().to_u32() as usize)
            .collect();

        let mut compiler = Compiler {
            out,
            anchors,
            deltas,
            nested: BTreeSet::new(),
        };
        let mut lists: BTreeMap<u16, Vec<u32>> = BTreeMap::new();
        for offset in &offsets {
            let subtable = match self.subtable(&mut compiler, *offset, kind, false) {
                Ok(subtable) => subtable,
                // What HarfBuzz reads and this does not: fonts of more than 65,535 glyphs. Others it
                // passes over too.
                Err(Refused::Unreadable(ReadError::InvalidFormat(format @ 1..=6))) => {
                    let table = if self.is_subst { "GSUB" } else { "GPOS" };
                    return super::refuse(format!(
                        "format {format} in a lookup of type {kind} in {table}"
                    ));
                }
                Err(Refused::Unreadable(_)) => continue,
                Err(limit) => return Err(limit),
            };
            let at = compiler.out.blob(subtable.words);
            for g in subtable.glyphs {
                lists.entry(g).or_default().push(at);
            }
        }

        let nested = compiler.nested;

        // Each glyph dispatches straight to the subtables that cover it, in order.
        let mut digest = hb_set_digest_t::new();
        let mut dispatch = Map::new();
        let mut words = Vec::new();
        let mut starts = Vec::new();
        let mut seen: HashMap<Vec<u32>, u16> = HashMap::new();
        for (glyph, list) in lists {
            digest.add(glyph as u32);
            let index = *seen.entry(list).or_insert_with_key(|list| {
                starts.push(words.len());
                words.push(list.len() as u16);
                list.iter().for_each(|d| push_d(&mut words, *d));
                // No more lists than glyphs, the first of which is glyph 0.
                (starts.len() - 1) as u16
            });
            dispatch.insert(glyph, index);
        }
        // Where each list starts, then the lists.
        let mut listed = Vec::with_capacity(starts.len() * 2 + words.len());
        for start in &starts {
            push_d(&mut listed, (starts.len() * 2 + start) as u32);
        }
        listed.extend(words);
        let words = listed;
        let reverse = self.is_subst && self.is_reverse(kind, offsets.first());
        let mut record = Vec::with_capacity(LOOKUP_WORDS);
        push_d(&mut record, props);
        record.push(reverse as u16);
        record.extend(digest.to_words());
        push_d(&mut record, out.map(&dispatch)?);
        push_d(&mut record, out.blob(words));
        debug_assert_eq!(record.len(), LOOKUP_WORDS);
        Ok(Some((record, nested)))
    }

    fn is_reverse(&self, kind: u16, first: Option<&usize>) -> bool {
        let extension = || {
            let data = self.table.split_off(*first?)?;
            let extension = ExtensionSubstFormat1::<()>::read(data).ok()?;
            Some(extension.extension_lookup_type() == 8)
        };
        kind == 8 || (kind == 7 && extension().unwrap_or(false))
    }

    fn subtable(
        &self,
        c: &mut Compiler,
        offset: usize,
        kind: u16,
        extended: bool,
    ) -> Result<Subtable> {
        let data = self.table.split_off(offset);
        let data = data.ok_or(ReadError::OutOfBounds)?;
        // Kinds of one format are read without a look at it.
        let format = data.read_at::<u16>(0)?;
        let has_one = matches!((self.is_subst, kind), (true, 2..=4 | 8) | (false, 3..=6));
        if has_one && format != 1 {
            return Err(ReadError::InvalidFormat(format.into()).into());
        }
        let glyphs = c.out.glyphs;
        let nameable = |glyph: u16| nameable(glyph.into(), glyphs);
        let table = match (self.is_subst, kind) {
            (true, 1) => match SingleSubst::read(data)? {
                SingleSubst::Format1(t) => {
                    let delta = t.delta_glyph_id() as u16;
                    let to = |glyph: u16, _| Some(glyph.wrapping_add(delta));
                    c.single(coverage(&t.coverage()?), to)?
                }
                SingleSubst::Format2(t) => {
                    let to = t.substitute_glyph_ids();
                    let to = |_, i: u16| Some(to.get(i as usize)?.get().to_u16());
                    c.single(coverage(&t.coverage()?), to)?
                }
            },
            (true, 2) => {
                let t = MultipleSubstFormat1::read(data)?;
                let covered = coverage(&t.coverage()?);
                c.sets(vec![OP_MULTIPLE], covered, |i| {
                    let sequence = t.sequences().get(i as usize).ok()?;
                    let glyphs = sequence.substitute_glyph_ids();
                    Some(counted(glyphs.iter().map(|g| nameable(g.get().to_u16()))))
                })?
            }
            (true, 3) => {
                let t = AlternateSubstFormat1::read(data)?;
                let covered = coverage(&t.coverage()?);
                c.sets(vec![OP_ALTERNATE], covered, |i| {
                    let set = t.alternate_sets().get(i as usize).ok()?;
                    let glyphs = set.alternate_glyph_ids();
                    Some(counted(glyphs.iter().map(|g| nameable(g.get().to_u16()))))
                })?
            }
            (true, 4) => {
                let t = LigatureSubstFormat1::read(data)?;
                let covered = coverage(&t.coverage()?);
                c.ligatures(&t, covered)?
            }
            (true, 5) | (false, 7) => {
                let t = SequenceContext::read(data)?;
                c.context(&t)?
            }
            (true, 6) | (false, 8) => {
                let t = ChainedSequenceContext::read(data)?;
                c.chain(&t)?
            }
            (true, 8) => {
                let t = ReverseChainSingleSubstFormat1::read(data)?;
                let covered = coverage(&t.coverage()?);
                let map: Map = covered
                    .iter()
                    .filter_map(|(g, i)| {
                        let subst = t.substitute_glyph_ids().get(*i as usize)?;
                        Some((*g, nameable(subst.get().to_u16())))
                    })
                    .collect();
                let mut words = c.with_map(vec![OP_REVERSE], &map)?;
                let (back, ahead) = (t.backtrack_coverages(), t.lookahead_coverages());
                words.extend([back.len() as u16, ahead.len() as u16]);
                for table in back.iter().chain(ahead.iter()) {
                    let at = c.membership(table)?;
                    push_d(&mut words, at);
                }
                Subtable {
                    glyphs: covered.into_keys().collect(),
                    words,
                }
            }
            (false, 1) => {
                let t = SinglePos::read(data)?;
                let covered = coverage(&match &t {
                    SinglePos::Format1(t) => t.coverage(),
                    SinglePos::Format2(t) => t.coverage(),
                }?);
                c.single_position(&t, covered)?
            }
            (false, 2) => match PairPos::read(data)? {
                PairPos::Format1(t) => {
                    let covered = coverage(&t.coverage()?);
                    c.glyph_pairs(&t, covered)?
                }
                PairPos::Format2(t) => {
                    let covered = coverage(&t.coverage()?);
                    c.class_pairs(&t, covered)?
                }
            },
            (false, 3) => {
                let t = CursivePosFormat1::read(data)?;
                let covered = coverage(&t.coverage()?);
                c.cursive(&t, covered)?
            }
            (false, 4) => {
                let t = MarkBasePosFormat1::read(data)?;
                let marks = coverage(&t.mark_coverage()?);
                let classes = t.mark_class_count();
                let bases = coverage(&t.base_coverage()?);
                let array = t.base_array().ok();
                c.marks(
                    OP_MARK_BASE,
                    marks,
                    t.mark_array().ok(),
                    classes,
                    bases,
                    |c, i| {
                        let Some(array) = &array else { return Ok(None) };
                        let Ok(record) = array.base_records().get(i as usize) else {
                            return Ok(None);
                        };
                        c.anchor_row(record.base_anchors(array.offset_data()).iter())
                            .map(Some)
                    },
                )?
            }
            (false, 5) => {
                let t = MarkLigPosFormat1::read(data)?;
                let marks = coverage(&t.mark_coverage()?);
                let classes = t.mark_class_count();
                let bases = coverage(&t.ligature_coverage()?);
                let array = t.ligature_array().ok();
                c.mark_ligatures(marks, t.mark_array().ok(), classes, bases, |c, i| {
                    let Some(array) = &array else { return Ok(None) };
                    let Ok(ligature) = array.ligature_attaches().get(i as usize) else {
                        return Ok(None);
                    };
                    let mut words = vec![ligature.component_records().len() as u16];
                    for component in ligature.component_records().iter() {
                        let component = component?;
                        let anchors = component.ligature_anchors(ligature.offset_data());
                        words.extend(c.anchor_row(anchors.iter())?);
                    }
                    Ok(Some(words))
                })?
            }
            (false, 6) => {
                let t = MarkMarkPosFormat1::read(data)?;
                let marks = coverage(&t.mark1_coverage()?);
                let classes = t.mark_class_count();
                let bases = coverage(&t.mark2_coverage()?);
                let array = t.mark2_array().ok();
                c.marks(
                    OP_MARK_MARK,
                    marks,
                    t.mark1_array().ok(),
                    classes,
                    bases,
                    |c, i| {
                        let Some(array) = &array else { return Ok(None) };
                        let Ok(record) = array.mark2_records().get(i as usize) else {
                            return Ok(None);
                        };
                        c.anchor_row(record.mark2_anchors(array.offset_data()).iter())
                            .map(Some)
                    },
                )?
            }
            (true, 7) | (false, 9) if !extended => {
                let t = ExtensionSubstFormat1::<()>::read(data)?;
                let kind = t.extension_lookup_type();
                let offset = offset + t.extension_offset().to_u32() as usize;
                return self.subtable(c, offset, kind, true);
            }
            _ => return Err(ReadError::OutOfBounds.into()),
        };
        Ok(table)
    }
}

/// A glyph text can lead to. The last number is for deleted glyphs, and the one before it stands for
/// it, unless the font has that too. Then the last stays, and whatever writes it refuses it.
pub fn nameable(glyph: u32, glyphs: u32) -> u16 {
    let last = MISS as u32 - (glyphs < MISS as u32) as u32;
    glyph.min(last) as u16
}

/// `n values[n]`
fn counted(values: impl ExactSizeIterator<Item = u16>) -> Vec<u16> {
    let mut words = vec![values.len() as u16];
    words.extend(values);
    words
}

/// The parts of a context rule, in the values its mode compares.
#[derive(Default)]
struct Rule {
    back: Vec<u16>,
    input: Vec<u16>,
    ahead: Vec<u16>,
    records: Vec<(u16, u16)>,
}

fn records(records: &[SequenceLookupRecord]) -> Vec<(u16, u16)> {
    let pair = |r: &SequenceLookupRecord| (r.sequence_index(), r.lookup_list_index());
    records.iter().map(pair).collect()
}

fn word(value: impl Scalar<Raw = [u8; 2]>) -> u16 {
    u16::from_be_bytes(value.to_raw())
}
macro_rules! values {
    ($values:expr) => {
        $values.iter().map(|v| word(v.get())).collect()
    };
}
/// All glyphs are of class zero where there is no table, or one of a form there is not.
fn given_classes(table: std::result::Result<ClassDef, ReadError>) -> Result<Map> {
    match table {
        Err(ReadError::NullOffset | ReadError::InvalidFormat(0 | 5..)) => Ok(Map::new()),
        table => Ok(classes(&table?)),
    }
}

/// A rule, if there is one at its place. A place without one applies to every glyph and does nothing.
fn given<T>(rule: std::result::Result<T, ReadError>) -> Result<Option<T>> {
    match rule {
        Err(ReadError::NullOffset) => Ok(None),
        rule => Ok(Some(rule?)),
    }
}

macro_rules! rules {
    ($set:expr) => {{
        let mut rules = Vec::new();
        for rule in $set.iter() {
            let Some(r) = given(rule)? else {
                rules.push(Rule::default());
                continue;
            };
            rules.push(Rule {
                input: values!(r.input_sequence()),
                records: records(r.seq_lookup_records()),
                ..Rule::default()
            });
        }
        rules
    }};
}
macro_rules! chain_rules {
    ($set:expr) => {{
        let mut rules = Vec::new();
        for rule in $set.iter() {
            let Some(r) = given(rule)? else {
                rules.push(Rule::default());
                continue;
            };
            rules.push(Rule {
                back: values!(r.backtrack_sequence()),
                input: values!(r.input_sequence()),
                ahead: values!(r.lookahead_sequence()),
                records: records(r.seq_lookup_records()),
            });
        }
        rules
    }};
}

type Coverages<'a> = ArrayOfOffsets<'a, CoverageTable<'a>>;
type Anchor<'a> = Option<std::result::Result<AnchorTable<'a>, ReadError>>;

impl Compiler<'_, '_> {
    fn with_map(&mut self, mut words: Vec<u16>, map: &Map) -> Result<Vec<u16>> {
        push_d(&mut words, self.out.map(map)?);
        Ok(words)
    }

    /// A map that only tells whether a glyph is covered; an unreadable table covers nothing.
    fn membership(&mut self, table: std::result::Result<CoverageTable, ReadError>) -> Result<u32> {
        let map = table.map(|t| coverage(&t)).unwrap_or_default();
        self.out.map(&map.into_keys().map(|g| (g, 0)).collect())
    }

    /// Appends `map d, set offsets d…`, equal sets sharing an index.
    fn indexed_sets(
        &mut self,
        covered: &Map,
        mut set: impl FnMut(u16) -> Option<Vec<u16>>,
    ) -> Result<(u32, Vec<u32>)> {
        let mut sets: Vec<u32> = Vec::new();
        let mut map = Map::new();
        for (g, i) in covered {
            let Some(words) = set(*i) else { continue };
            let at = self.out.blob(words);
            let index = sets.iter().position(|s| *s == at).unwrap_or_else(|| {
                sets.push(at);
                sets.len() - 1
            });
            map.insert(*g, index as u16);
        }
        Ok((self.out.map(&map)?, sets))
    }

    fn sets(
        &mut self,
        mut words: Vec<u16>,
        covered: Map,
        set: impl FnMut(u16) -> Option<Vec<u16>>,
    ) -> Result<Subtable> {
        let (map, sets) = self.indexed_sets(&covered, set)?;
        push_d(&mut words, map);
        sets.iter().for_each(|d| push_d(&mut words, *d));
        Ok(Subtable {
            glyphs: covered.into_keys().collect(),
            words,
        })
    }

    /// Glyphs that stand for others, by glyph and its place in the coverage.
    fn single(&mut self, covered: Map, to: impl Fn(u16, u16) -> Option<u16>) -> Result<Subtable> {
        let named = |glyph: u16| nameable(glyph.into(), self.out.glyphs);
        let to = covered
            .iter()
            .filter_map(|(g, i)| Some((*g, named(to(*g, *i)?))));
        let map: Map = to.collect();
        // One delta for every glyph needs no map.
        let mut found = map.iter().map(|(g, s)| s.wrapping_sub(*g));
        let delta = found.next();
        let words = match delta {
            Some(delta) if map.len() == covered.len() && found.all(|d| d == delta) => {
                vec![OP_SINGLE_DELTA, delta]
            }
            _ => self.with_map(vec![OP_SINGLE_MAP], &map)?,
        };
        Ok(Subtable {
            glyphs: covered.into_keys().collect(),
            words,
        })
    }

    fn ligatures(&mut self, t: &LigatureSubstFormat1, covered: Map) -> Result<Subtable> {
        const MAX_WORK: usize = 16_384;
        let table = t.ligature_sets();
        let mut compiled = Vec::new();
        for set in table.iter() {
            let Ok(set) = set else {
                compiled.push(None);
                continue;
            };
            // One without any parts cannot be read, and is never made.
            let ligatures: Vec<_> = set.ligatures().iter().flatten().collect();
            let mut words = vec![ligatures.len() as u16];
            for ligature in ligatures {
                words.push(nameable(ligature.ligature_glyph().into(), self.out.glyphs));
                let components = ligature.component_glyph_ids().iter();
                words.extend(counted(components.map(|g| g.get().to_u16())));
            }
            compiled.push(Some(words));
        }

        // HarfRust's digest of second glyphs decides which failed matches mark glyphs unsafe, so
        // the font carries it, including the cases where it gives up.
        let mut digest = hb_set_digest_t::new();
        let mut work = table.len();
        let mut full = work > MAX_WORK;
        for set in table.iter().filter_map(|s| s.ok()) {
            work += set.ligatures().len();
            full |= work > MAX_WORK;
            for ligature in set.ligatures().iter().filter_map(|l| l.ok()) {
                match ligature.component_glyph_ids().first() {
                    Some(g) => digest.add(g.get().into()),
                    None => full = true,
                }
            }
        }
        if full {
            digest = hb_set_digest_t::full();
        }
        let set = |i: u16| compiled.get(i as usize).cloned().flatten();
        let (map, sets) = self.indexed_sets(&covered, set)?;
        let mut words = vec![OP_LIGATURE];
        push_d(&mut words, map);
        words.extend(digest.to_words());
        sets.iter().for_each(|d| push_d(&mut words, *d));
        Ok(Subtable {
            glyphs: covered.into_keys().collect(),
            words,
        })
    }

    /// `n rules…`, see `format`.
    fn rule_set(&mut self, rules: Vec<Rule>) -> Result<Vec<u16>> {
        let mut words = vec![rules.len() as u16];
        for rule in rules {
            let counts = [
                rule.back.len(),
                rule.input.len(),
                rule.ahead.len(),
                rule.records.len(),
            ];
            let packed = counts.iter().rev().fold(0, |word, n| word << 4 | n);
            if counts.iter().all(|n| *n < 16) && packed != 0xFFFF {
                words.push(packed as u16);
            } else {
                words.push(0xFFFF);
                words.extend(counts.map(|n| n as u16));
            }
            words.extend(rule.back);
            words.extend(rule.input);
            words.extend(rule.ahead);
            for (sequence, lookup) in rule.records {
                words.extend([sequence, lookup]);
                self.nested.insert(lookup);
            }
        }
        Ok(words)
    }

    /// A context whose rules are chosen by the first glyph; `glyphs` maps it to a rule set.
    fn rule_sets(
        &mut self,
        op: u16,
        mode: u16,
        matchers: [u32; 3],
        glyphs: Map,
        mut set: impl FnMut(&mut Self, u16) -> Result<Option<Vec<Rule>>>,
    ) -> Result<Subtable> {
        let mut compiled = BTreeMap::new();
        for index in glyphs.values().copied().collect::<BTreeSet<u16>>() {
            // A set without rules does nothing.
            if let Some(rules) = set(self, index)?.filter(|r| !r.is_empty()) {
                compiled.insert(index, self.rule_set(rules)?);
            }
        }
        let (map, sets) = self.indexed_sets(&glyphs, |i| compiled.get(&i).cloned())?;
        let mut words = vec![op, mode];
        push_d(&mut words, map);
        matchers.iter().for_each(|d| push_d(&mut words, *d));
        sets.iter().for_each(|d| push_d(&mut words, *d));
        let glyphs = glyphs.into_iter();
        Ok(Subtable {
            glyphs: glyphs
                .filter(|(_, i)| compiled.contains_key(i))
                .map(|(g, _)| g)
                .collect(),
            words,
        })
    }

    fn class_map(&mut self, table: std::result::Result<ClassDef, ReadError>) -> Result<(Map, u32)> {
        let map = given_classes(table)?;
        let at = self.out.map(&map)?;
        Ok((map, at))
    }

    fn coverage_list(&mut self, tables: Option<Coverages>) -> Result<u32> {
        let mut maps = Vec::new();
        for table in tables.iter().flat_map(|t| t.iter()) {
            maps.push(self.membership(table)?);
        }
        Ok(self.out.offsets(&maps))
    }

    /// A format 3 context: one rule whose values index the coverage lists.
    fn coverage_rule(
        &mut self,
        op: u16,
        glyphs: Map,
        [back, input, ahead]: [Option<Coverages>; 3],
        records: Vec<(u16, u16)>,
    ) -> Result<Subtable> {
        let len = |list: &Option<Coverages>| list.as_ref().map_or(0, |l| l.len() as u16);
        let rule = Rule {
            back: (0..len(&back)).collect(),
            input: (1..len(&input)).collect(),
            ahead: (0..len(&ahead)).collect(),
            records,
        };
        let mut words = vec![op, MODE_COVERAGE];
        push_d(&mut words, 0);
        for list in [input, back, ahead] {
            let at = self.coverage_list(list)?;
            push_d(&mut words, at);
        }
        let set = self.rule_set(vec![rule])?;
        push_d(&mut words, self.out.blob(set));
        Ok(Subtable {
            glyphs: glyphs.into_keys().collect(),
            words,
        })
    }

    fn context(&mut self, t: &SequenceContext) -> Result<Subtable> {
        Ok(match t {
            SequenceContext::Format1(t) => {
                let covered = t.coverage()?;
                let sets = t.seq_rule_sets();
                let covered = coverage(&covered);
                self.rule_sets(OP_CONTEXT, MODE_GLYPH, [0; 3], covered, |_, i| {
                    Ok(match sets.get(i as usize) {
                        Some(Ok(set)) => Some(rules!(set.seq_rules())),
                        _ => None,
                    })
                })?
            }
            SequenceContext::Format2(t) => {
                let covered = t.coverage()?;
                let (classes, at) = self.class_map(t.class_def())?;
                let sets = t.class_seq_rule_sets();
                let glyphs = by_class(&coverage(&covered), &classes);
                self.rule_sets(OP_CONTEXT, MODE_CLASS, [at, 0, 0], glyphs, |_, i| {
                    Ok(match sets.get(i as usize) {
                        Some(Ok(set)) => Some(rules!(set.class_seq_rules())),
                        _ => None,
                    })
                })?
            }
            SequenceContext::Format3(t) => {
                let covered = t.coverages().get(0)?;
                self.coverage_rule(
                    OP_CONTEXT,
                    coverage(&covered),
                    [None, Some(t.coverages()), None],
                    records(t.seq_lookup_records()),
                )?
            }
        })
    }

    fn chain(&mut self, t: &ChainedSequenceContext) -> Result<Subtable> {
        Ok(match t {
            ChainedSequenceContext::Format1(t) => {
                let covered = t.coverage()?;
                let sets = t.chained_seq_rule_sets();
                let covered = coverage(&covered);
                self.rule_sets(OP_CHAIN, MODE_GLYPH, [0; 3], covered, |_, i| {
                    Ok(match sets.get(i as usize) {
                        Some(Ok(set)) => Some(chain_rules!(set.chained_seq_rules())),
                        _ => None,
                    })
                })?
            }
            ChainedSequenceContext::Format2(t) => {
                let covered = t.coverage()?;
                let (classes, input) = self.class_map(t.input_class_def())?;
                let (_, back) = self.class_map(t.backtrack_class_def())?;
                let (_, ahead) = self.class_map(t.lookahead_class_def())?;
                let sets = t.chained_class_seq_rule_sets();
                let glyphs = by_class(&coverage(&covered), &classes);
                let matchers = [input, back, ahead];
                self.rule_sets(OP_CHAIN, MODE_CLASS, matchers, glyphs, |_, i| {
                    Ok(match sets.get(i as usize) {
                        Some(Ok(set)) => Some(chain_rules!(set.chained_class_seq_rules())),
                        _ => None,
                    })
                })?
            }
            ChainedSequenceContext::Format3(t) => {
                let covered = t.input_coverages().get(0)?;
                self.coverage_rule(
                    OP_CHAIN,
                    coverage(&covered),
                    [
                        Some(t.backtrack_coverages()),
                        Some(t.input_coverages()),
                        Some(t.lookahead_coverages()),
                    ],
                    records(t.seq_lookup_records()),
                )?
            }
        })
    }

    /// Reads value records and keeps the columns that are ever nonzero.
    fn values(
        &mut self,
        records: &[(FontData, usize)],
        format: ValueFormat,
    ) -> Result<(u16, Vec<Vec<u16>>)> {
        let format = format.bits();
        let mut rows = Vec::with_capacity(records.len());
        for (data, at) in records {
            let mut at = *at;
            let mut row = [0; 8];
            for (bit, column) in row.iter_mut().enumerate() {
                if format >> bit & 1 == 0 {
                    continue;
                }
                let word: u16 = data.read_at(at)?;
                at += 2;
                *column = if bit < 4 {
                    word
                } else if word == 0 {
                    0
                } else {
                    self.device_delta(data, word as usize)?
                };
            }
            rows.push(row);
        }
        let mut columns = 0;
        for bit in 0..8 {
            if rows.iter().any(|r| r[bit] != 0) {
                columns |= 1 << bit;
            }
        }
        let keep = |row: [u16; 8]| {
            let kept = (0..8).filter(|bit| columns >> bit & 1 != 0);
            kept.map(|bit| row[bit]).collect()
        };
        Ok((columns, rows.into_iter().map(keep).collect()))
    }

    fn device_delta(&mut self, data: &FontData, at: usize) -> Result<u16> {
        let read = |i: usize| data.read_at::<u16>(at + i).ok();
        let row = match (read(0), read(2), read(4)) {
            (Some(outer), Some(inner), Some(0x8000)) => self.deltas.add(outer, inner)?,
            _ => 0,
        };
        // A device counts as an adjustment whatever it says.
        if row == 0 && self.deltas.enabled() {
            return self.deltas.nothing();
        }
        Ok(row)
    }

    fn single_position(&mut self, t: &SinglePos, covered: Map) -> Result<Subtable> {
        let (format, start, count) = match t {
            SinglePos::Format1(t) => (t.value_format(), t.value_record_byte_range().start, None),
            SinglePos::Format2(t) => (
                t.value_format(),
                t.value_records_byte_range().start,
                Some(t.value_count()),
            ),
        };
        let data = t.offset_data();
        let size = format.record_byte_len();
        let used = covered
            .values()
            .copied()
            .max()
            .map_or(0, |m| m as usize + 1);
        let used = count.map_or(1, |count| used.min(count as usize));
        let records: Vec<_> = (0..used).map(|i| (data, start + i * size)).collect();
        let (format, rows) = self.values(&records, format)?;
        let mut kept: Vec<Vec<u16>> = Vec::new();
        let mut map = Map::new();
        for (g, i) in &covered {
            let row = if count.is_some() { *i as usize } else { 0 };
            let Some(row) = rows.get(row) else { continue };
            let index = kept.iter().position(|k| k == row).unwrap_or_else(|| {
                kept.push(row.clone());
                kept.len() - 1
            });
            map.insert(*g, index as u16);
        }
        let mut words = self.with_map(vec![OP_SINGLE_POS, format], &map)?;
        words.extend(kept.concat());
        Ok(Subtable {
            glyphs: map.into_keys().collect(),
            words,
        })
    }

    fn glyph_pairs(&mut self, t: &PairPosFormat1, covered: Map) -> Result<Subtable> {
        let (format1, format2) = (t.value_format1(), t.value_format2());
        let size1 = format1.record_byte_len();
        let size = 2 + size1 + format2.record_byte_len();
        let offsets = t.pair_set_offsets();
        let mut firsts = Vec::new();
        let mut seconds = Vec::new();
        let mut sets: BTreeMap<u16, (Vec<u16>, usize)> = BTreeMap::new();
        for index in covered.values().copied().collect::<BTreeSet<u16>>() {
            let Some(offset) = offsets.get(index as usize) else {
                continue;
            };
            let data = t.offset_data().split_off(offset.get().to_u32() as usize);
            let data = data.ok_or(ReadError::OutOfBounds)?;
            let count: u16 = data.read_at(0)?;
            let mut glyphs = Vec::new();
            for i in 0..count as usize {
                let glyph: u16 = data.read_at(2 + i * size)?;
                glyphs.push(glyph);
            }
            let first_record = firsts.len();
            let places = found(glyphs.iter().copied());
            for at in places.values() {
                firsts.push((data, 4 + at * size));
                seconds.push((data, 4 + at * size + size1));
            }
            sets.insert(index, (places.into_keys().collect(), first_record));
        }
        let has2 = !format2.is_empty();
        let (format1, rows1) = self.values(&firsts, format1)?;
        let (format2, rows2) = self.values(&seconds, format2)?;
        let set = |i: u16| {
            let (glyphs, first) = sets.get(&i)?;
            let mut words = counted(glyphs.iter().copied());
            for record in *first..first + glyphs.len() {
                words.extend(&rows1[record]);
                words.extend(&rows2[record]);
            }
            Some(words)
        };
        self.sets(
            vec![OP_PAIR_GLYPH, format1, format2, has2 as u16],
            covered,
            set,
        )
    }

    fn class_pairs(&mut self, t: &PairPosFormat2, covered: Map) -> Result<Subtable> {
        let data = t.offset_data();
        let (format1, format2) = (t.value_format1(), t.value_format2());
        let size1 = format1.record_byte_len();
        let size = size1 + format2.record_byte_len();
        let start = t.class1_records_byte_range().start;
        let stride = t.class2_count() as usize;
        let first = given_classes(t.class_def1())?;
        let second = given_classes(t.class_def2())?;

        // Column zero is class zero, the class of every glyph the map misses.
        let mut columns: Vec<u16> = second.values().copied().chain([0]).collect();
        columns.sort_unstable();
        columns.dedup();
        let rows = by_class(&covered, &first);
        let row_classes: BTreeSet<u16> = rows.values().copied().collect();
        let mut firsts = Vec::new();
        let mut seconds = Vec::new();
        for row in &row_classes {
            for column in &columns {
                let at = start + (*row as usize * stride + *column as usize) * size;
                firsts.push((data, at));
                seconds.push((data, at + size1));
            }
        }
        let has2 = !format2.is_empty();
        let (format1, values1) = self.values(&firsts, format1)?;
        let (format2, values2) = self.values(&seconds, format2)?;
        let cell = |row: usize, column: usize| {
            let i = row * columns.len() + column;
            [&values1[i][..], &values2[i][..]].concat()
        };

        // Classes with equal records share a column or row.
        let mut kept_columns: Vec<usize> = Vec::new();
        let mut column_of = BTreeMap::new();
        let mut seen = HashMap::new();
        for (i, class) in columns.iter().enumerate() {
            let cells: Vec<_> = (0..row_classes.len()).map(|r| cell(r, i)).collect();
            let index = *seen.entry(cells).or_insert_with(|| {
                kept_columns.push(i);
                kept_columns.len() - 1
            });
            column_of.insert(*class, index as u16);
        }
        let mut records: Vec<u16> = Vec::new();
        let mut row_of = BTreeMap::new();
        let mut seen = HashMap::new();
        for (i, class) in row_classes.iter().enumerate() {
            let cells: Vec<u16> = kept_columns.iter().flat_map(|c| cell(i, *c)).collect();
            let next = seen.len();
            let index = *seen.entry(cells).or_insert_with_key(|cells| {
                records.extend(cells);
                next
            });
            row_of.insert(*class, index as u16);
        }
        let rows: Map = rows.into_iter().map(|(g, c)| (g, row_of[&c])).collect();
        let second: Map = second
            .into_iter()
            .map(|(g, c)| (g, column_of[&c]))
            .filter(|(_, c)| *c != 0)
            .collect();
        let mut words = self.with_map(vec![OP_PAIR_CLASS, format1, format2, has2 as u16], &rows)?;
        push_d(&mut words, self.out.map(&second)?);
        words.push(kept_columns.len() as u16);
        words.extend(records);
        Ok(Subtable {
            glyphs: covered.into_keys().collect(),
            words,
        })
    }

    fn cursive(&mut self, t: &CursivePosFormat1, covered: Map) -> Result<Subtable> {
        let data = t.offset_data();
        let mut points = Vec::new();
        let mut map = Map::new();
        for (g, i) in &covered {
            let record = t.entry_exit_record().get(*i as usize);
            let mut pair = [0; 2];
            if let Some(record) = record {
                let anchors = [record.entry_anchor(data), record.exit_anchor(data)];
                for (id, anchor) in pair.iter_mut().zip(anchors) {
                    *id = self.anchors.point(anchor, self.deltas)?;
                }
            }
            let index = points.iter().position(|p| *p == pair).unwrap_or_else(|| {
                points.push(pair);
                points.len() - 1
            });
            map.insert(*g, index as u16);
        }
        let mut words = self.with_map(vec![OP_CURSIVE], &map)?;
        words.extend(points.concat());
        Ok(Subtable {
            glyphs: covered.into_keys().collect(),
            words,
        })
    }

    fn anchor_row<'a>(&mut self, anchors: impl Iterator<Item = Anchor<'a>>) -> Result<Vec<u16>> {
        anchors
            .map(|anchor| self.anchors.point(anchor, self.deltas))
            .collect()
    }

    /// `op, mark map d, base map d, classes, marks d, bases d`
    fn mark_words(
        &mut self,
        op: u16,
        marks: &Map,
        array: Option<MarkArray>,
        classes: u16,
        base_map: u32,
        bases: u32,
    ) -> Result<Vec<u16>> {
        let mut kept: Vec<[u16; 2]> = Vec::new();
        let mut map = Map::new();
        for (g, i) in marks {
            // Where a mark has no record it is of the first class, and without a point of its own
            // it hangs by zero.
            let record = array.as_ref().and_then(|array| {
                let record = array.mark_records().get(*i as usize)?;
                Some((record.mark_class(), record.mark_anchor(array.offset_data())))
            });
            let (class, anchor) = record.unwrap_or((0, Err(ReadError::NullOffset)));
            let id = match anchor {
                Ok(anchor) => self.anchors.add(&anchor, self.deltas)?,
                Err(_) => self.anchors.record([0; 4])?,
            };
            let pair = [class, id];
            let index = kept.iter().position(|k| *k == pair).unwrap_or_else(|| {
                kept.push(pair);
                kept.len() - 1
            });
            map.insert(*g, index as u16);
        }
        let mut words = self.with_map(vec![op], &map)?;
        push_d(&mut words, base_map);
        words.push(classes);
        push_d(&mut words, self.out.blob(kept.concat()));
        push_d(&mut words, bases);
        Ok(words)
    }

    fn marks(
        &mut self,
        op: u16,
        marks: Map,
        array: Option<MarkArray>,
        classes: u16,
        bases: Map,
        mut row: impl FnMut(&mut Self, u16) -> Result<Option<Vec<u16>>>,
    ) -> Result<Subtable> {
        let mut rows: Vec<Vec<u16>> = Vec::new();
        let mut map = Map::new();
        for (g, i) in &bases {
            let row = row(self, *i)?.unwrap_or_else(|| vec![0; classes as usize]);
            let index = rows.iter().position(|r| *r == row).unwrap_or_else(|| {
                rows.push(row);
                rows.len() - 1
            });
            map.insert(*g, index as u16);
        }
        let map = self.out.map(&map)?;
        let bases = self.out.blob(rows.concat());
        let words = self.mark_words(op, &marks, array, classes, map, bases)?;
        Ok(Subtable {
            glyphs: marks.into_keys().collect(),
            words,
        })
    }

    fn mark_ligatures(
        &mut self,
        marks: Map,
        array: Option<MarkArray>,
        classes: u16,
        ligatures: Map,
        mut attach: impl FnMut(&mut Self, u16) -> Result<Option<Vec<u16>>>,
    ) -> Result<Subtable> {
        let mut offsets: Vec<u32> = Vec::new();
        let mut map = Map::new();
        for (g, i) in &ligatures {
            let at = attach(self, *i)?.map_or(0, |words| self.out.blob(words));
            let index = offsets.iter().position(|o| *o == at).unwrap_or_else(|| {
                offsets.push(at);
                offsets.len() - 1
            });
            map.insert(*g, index as u16);
        }
        let map = self.out.map(&map)?;
        let bases = self.out.offsets(&offsets);
        let words = self.mark_words(OP_MARK_LIG, &marks, array, classes, map, bases)?;
        Ok(Subtable {
            glyphs: marks.into_keys().collect(),
            words,
        })
    }
}

/// The class of every covered glyph.
fn by_class(covered: &Map, classes: &Map) -> Map {
    let class = |g: &u16| classes.get(g).copied().unwrap_or(0);
    covered.keys().map(|g| (*g, class(g))).collect()
}
