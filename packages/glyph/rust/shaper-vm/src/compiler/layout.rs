//! Scripts, languages, features and the lookup list of GSUB and GPOS.

use super::lookups::{Anchors, LookupSource};
use super::out::{push_d, Out};
use super::program::cases::gained;
use super::variations::Deltas;
use super::{search, OrRefuse, Result};
use crate::format::NEVER;
use read_fonts::tables::gpos::Gpos;
use read_fonts::tables::gsub::Gsub;
use read_fonts::tables::layout::{
    Condition, Feature, FeatureList, FeatureVariations, LangSys, ScriptList,
};
use read_fonts::types::Tag;
use read_fonts::FontData;
use std::collections::BTreeSet;

pub(super) struct Table<'a> {
    data: FontData<'a>,
    is_subst: bool,
    scripts: Option<ScriptList<'a>>,
    features: Option<FeatureList<'a>>,
    variations: Option<FeatureVariations<'a>>,
    lookup_list: usize,
    lookup_offsets: Vec<usize>,
}

impl<'a> Table<'a> {
    pub fn gsub(t: &Gsub<'a>, variations: bool) -> Self {
        let lookups = t.lookup_list().ok();
        Self {
            data: t.offset_data(),
            is_subst: true,
            scripts: t.script_list().ok(),
            features: t.feature_list().ok(),
            variations: t
                .feature_variations()
                .and_then(|v| v.ok())
                .filter(|_| variations),
            lookup_list: t.lookup_list_offset().to_u32() as usize,
            lookup_offsets: lookups.map_or(Vec::new(), |l| {
                let offsets = l.lookup_offsets().iter();
                offsets.map(|o| o.get().to_u32() as usize).collect()
            }),
        }
    }

    pub fn gpos(t: &Gpos<'a>, variations: bool) -> Self {
        let lookups = t.lookup_list().ok();
        Self {
            data: t.offset_data(),
            is_subst: false,
            scripts: t.script_list().ok(),
            features: t.feature_list().ok(),
            variations: t
                .feature_variations()
                .and_then(|v| v.ok())
                .filter(|_| variations),
            lookup_list: t.lookup_list_offset().to_u32() as usize,
            lookup_offsets: lookups.map_or(Vec::new(), |l| {
                let offsets = l.lookup_offsets().iter();
                offsets.map(|o| o.get().to_u32() as usize).collect()
            }),
        }
    }

    /// `scripts d, features d, lookups d, variations d`
    pub fn write(&self, out: &mut Out, anchors: &mut Anchors, deltas: &mut Deltas) -> Result<u32> {
        let mut reachable = BTreeSet::new();
        let scripts = self.scripts(out)?;
        let features = self.features(out, &mut reachable)?;
        let variations = self.feature_variations(out, &mut reachable)?;
        let lookups = self.lookups(out, anchors, deltas, reachable)?;
        let mut section = Vec::new();
        for at in [scripts, features, lookups, variations] {
            push_d(&mut section, at);
        }
        Ok(out.blob(section))
    }

    /// `n (tag d, script d)…`; a script is `default language d, n (tag d, language d)…`.
    ///
    /// Only the records a search finds are written, at most one per tag.
    fn scripts(&self, out: &mut Out) -> Result<u32> {
        let mut scripts = Vec::new();
        if let Some(list) = &self.scripts {
            let mut tags: Vec<Tag> = list
                .script_records()
                .iter()
                .map(|r| r.script_tag())
                .collect();
            tags.sort();
            tags.dedup();
            for tag in tags {
                let records = list.script_records();
                let found = search(records.len(), |at| tag.cmp(&records[at].script_tag()));
                let Some(index) = found else {
                    continue;
                };
                let script = list
                    .get(index as u16)
                    .or_refuse("an unreadable script")?
                    .element;
                let default = match script.default_lang_sys() {
                    Some(Ok(language)) => out.blob(language_words(&language)),
                    _ => 0,
                };
                let mut tags: Vec<Tag> = script
                    .lang_sys_records()
                    .iter()
                    .map(|r| r.lang_sys_tag())
                    .collect();
                tags.sort();
                tags.dedup();
                let mut languages = Vec::new();
                for tag in tags {
                    let records = script.lang_sys_records();
                    let found = search(records.len(), |at| tag.cmp(&records[at].lang_sys_tag()));
                    if let Some(index) = found {
                        let language = script.lang_sys(index as u16).ok();
                        let at = language.map_or(0, |l| out.blob(language_words(&l.element)));
                        languages.push((tag, at));
                    }
                }
                let mut words = Vec::new();
                push_d(&mut words, default);
                words.extend(tagged(&languages));
                scripts.push((tag, out.blob(words)));
            }
        }
        Ok(out.blob(tagged(&scripts)))
    }

    fn features(&self, out: &mut Out, reachable: &mut BTreeSet<u16>) -> Result<u32> {
        let mut features = Vec::new();
        if let Some(list) = &self.features {
            for i in 0..list.feature_records().len() {
                let feature = list.get(i as u16).or_refuse("an unreadable feature")?;
                features.push((feature.tag, feature_words(out, &feature.element, reachable)));
            }
        }
        Ok(out.blob(tagged(&features)))
    }

    /// `n (conditions d, substitutions d)…`; conditions are `n (axis, min, max)…`, absent for an
    /// unconditional record; substitutions are `n (feature, lookups d)…`.
    fn feature_variations(&self, out: &mut Out, reachable: &mut BTreeSet<u16>) -> Result<u32> {
        let Some(table) = &self.variations else {
            return Ok(0);
        };
        let data = table.offset_data();
        let records = table.feature_variation_records();
        let mut words = vec![records.len() as u16];
        for record in records {
            let conditions = if record.condition_set_offset().is_null() {
                0
            } else if let Some(Ok(set)) = record.condition_set(data) {
                let conditions: Vec<_> = set.conditions().iter().collect();
                let mut blob = vec![conditions.len() as u16];
                for condition in conditions {
                    // Nor does one of a kind that is not known.
                    let Ok(Condition::Format1AxisRange(c)) = condition else {
                        blob = vec![NEVER];
                        break;
                    };
                    blob.push(c.axis_index());
                    blob.push(c.filter_range_min_value().to_bits() as u16);
                    blob.push(c.filter_range_max_value().to_bits() as u16);
                }
                out.blob(blob)
            } else {
                out.blob(vec![NEVER])
            };
            push_d(&mut words, conditions);
            let mut blob = vec![0];
            if let Some(Ok(table)) = record.feature_table_substitution(data) {
                // The first for a feature counts, and some fonts have them out of order.
                let mut seen = BTreeSet::new();
                for other in table.substitutions() {
                    let index = other.feature_index();
                    if !seen.insert(index) {
                        continue;
                    }
                    if let Ok(feature) = other.alternate_feature(table.offset_data()) {
                        blob[0] += 1;
                        blob.push(index);
                        let at = feature_words(out, &feature, reachable);
                        push_d(&mut blob, at);
                    }
                }
            }
            let at = out.blob(blob);
            push_d(&mut words, at);
        }
        reachable.extend(gained(self.data.as_bytes()));
        Ok(out.blob(words))
    }

    /// `n lookup d…`, absent for lookups nothing reaches.
    fn lookups(
        &self,
        out: &mut Out,
        anchors: &mut Anchors,
        deltas: &mut Deltas,
        reachable: BTreeSet<u16>,
    ) -> Result<u32> {
        let mut offsets = vec![0; self.lookup_offsets.len()];
        let mut seen = reachable.clone();
        let mut pending: Vec<u16> = reachable.into_iter().rev().collect();
        while let Some(index) = pending.pop() {
            let Some(offset) = self.lookup_offsets.get(index as usize) else {
                continue;
            };
            let source = LookupSource {
                table: self.data,
                offset: self.lookup_list + offset,
                is_subst: self.is_subst,
            };
            let Some((words, nested)) = source.compile(out, anchors, deltas)? else {
                continue;
            };
            offsets[index as usize] = out.blob(words);
            pending.extend(nested.into_iter().filter(|n| seen.insert(*n)));
        }
        let mut words = vec![offsets.len() as u16];
        offsets.iter().for_each(|d| push_d(&mut words, *d));
        Ok(out.blob(words))
    }
}

fn tagged(entries: &[(Tag, u32)]) -> Vec<u16> {
    let mut words = vec![entries.len() as u16];
    for (tag, at) in entries {
        push_d(&mut words, u32::from_be_bytes(tag.to_be_bytes()));
        push_d(&mut words, *at);
    }
    words
}

/// `required feature, n features[n]`
fn language_words(language: &LangSys) -> Vec<u16> {
    let mut words = vec![
        language.required_feature_index(),
        language.feature_indices().len() as u16,
    ];
    words.extend(language.feature_indices().iter().map(|i| i.get()));
    words
}

fn feature_words(out: &mut Out, feature: &Feature, reachable: &mut BTreeSet<u16>) -> u32 {
    let lookups = feature.lookup_list_indices();
    let mut words = vec![lookups.len() as u16];
    words.extend(lookups.iter().map(|i| i.get()));
    reachable.extend(&words[1..]);
    out.blob(words)
}
