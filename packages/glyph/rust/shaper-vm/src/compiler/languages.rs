//! Which OpenType language systems a BCP 47 language leads to, as HarfBuzz 15.2.0 says. A font takes
//! along the rules for the systems it has.

use super::program::Column;
use std::collections::BTreeSet;

/// A rule on each line, of which the first that fits counts: what a language starts with, after `*`
/// what it has further on, and tags, best first. Those with neither `*` nor `-` are for the closest
/// language, `yue` in `zh-yue`, and each has only one. A language of three letters that has no rule
/// is a tag itself. `scripts/generate-language-tag-data.mjs` writes them.
const RULES: &str = include_str!("languages.txt");

struct Rule<'a> {
    start: &'a str,
    part: &'a str,
    tags: Vec<u32>,
}

impl Rule<'_> {
    /// Whether it says what systems the closest language has.
    fn is_plain(&self) -> bool {
        self.part.is_empty() && !self.start.contains('-')
    }

    /// Whether a language can fit both. It can have a closer one that the other rule is for.
    fn meets(&self, other: &Self) -> bool {
        let first = |rule: &Self| rule.start.split('-').next().map(str::to_owned);
        let closer = self.start.split('-').nth(1);
        self.start.is_empty()
            || other.start.is_empty()
            || first(self) == first(other)
            || other.is_plain() && closer == Some(other.start)
            // Only languages of two letters have closer ones.
            || other.is_plain() && closer == Some("") && self.start.len() == 3 && other.start.len() == 3
    }
}

fn number(tag: &str) -> u32 {
    let mut all = [b' '; 4];
    all[..tag.len()].copy_from_slice(tag.as_bytes());
    u32::from_be_bytes(all)
}

/// Leaves out systems that do as the default one, but those that keep a language from another system.
pub fn settle(systems: &mut Vec<(u32, usize)>, default: usize) {
    let differ: Vec<_> = systems
        .iter()
        .filter(|s| s.1 != default)
        .map(|s| s.0)
        .collect();
    let keeps = |system: u32| {
        RULES.lines().any(|line| {
            let mut tags = line
                .split(' ')
                .skip(1)
                .map(number)
                .skip_while(|tag| *tag != system);
            tags.any(|tag| differ.contains(&tag))
        })
    };
    systems.retain(|(system, does)| *does != default || keeps(*system));
}

/// The section `LANGUAGES` for a font with these systems, and names its Apple tables go by.
pub fn rules(systems: &BTreeSet<u32>, names: &[String]) -> Vec<Column> {
    let known: Vec<_> = RULES
        .lines()
        .map(|line| {
            let mut words = line.split(' ');
            let pattern = words.next().unwrap_or_default();
            let (start, part) = pattern.split_once('*').unwrap_or((pattern, ""));
            let tags = words
                .map(number)
                .filter(|tag| systems.contains(tag))
                .collect();
            Rule { start, part, tags }
        })
        .collect();
    let own: Vec<_> = systems
        .iter()
        .filter_map(|tag| {
            let name = String::from_utf8(tag.to_be_bytes().to_vec()).ok()?;
            let name = name.strip_suffix(' ')?.to_ascii_lowercase();
            (number(&name.to_ascii_uppercase()) == *tag && name.len() == 3 && !name.contains(' '))
                .then_some((name, *tag))
        })
        .collect();
    let mut kept: Vec<Rule> = own
        .iter()
        .filter(|(name, _)| known.iter().all(|rule| rule.start != name))
        .map(|(name, tag)| Rule {
            start: name,
            part: "",
            tags: vec![*tag],
        })
        .collect();
    for rule in known.into_iter().rev() {
        // One without systems keeps the language from those after it.
        if !rule.tags.is_empty() || !rule.is_plain() && kept.iter().any(|other| rule.meets(other)) {
            kept.push(rule);
        }
    }
    let names = names.iter().map(|start| Rule {
        start,
        part: "",
        tags: Vec::new(),
    });
    let rules: Vec<_> = names.chain(kept).collect();
    let column = |of: fn(&Rule) -> Vec<u32>| {
        Column::Tables(rules.iter().map(|rule| vec![of(rule).into()]).collect())
    };
    vec![
        column(|rule| rule.start.bytes().map(u32::from).collect()),
        column(|rule| rule.part.bytes().map(u32::from).collect()),
        column(|rule| rule.tags.clone()),
    ]
}
