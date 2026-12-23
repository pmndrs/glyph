//! What to shape and how it came out, in memory and as text.

use serde_json::{json, Value};
use std::fmt::Write;
use std::ops::Range;

pub type Tag = [u8; 4];

pub const LTR: u8 = 0;
pub const RTL: u8 = 1;
pub const TTB: u8 = 2;
pub const BTT: u8 = 3;
const DIRECTIONS: [&str; 4] = ["ltr", "rtl", "ttb", "btt"];

#[derive(Clone, Debug, PartialEq)]
pub struct Feature {
    pub tag: Tag,
    pub value: u32,
    /// UTF-16 units of the whole text it covers, up to `end`.
    pub start: u32,
    pub end: u32,
}

impl Feature {
    pub fn whole(tag: Tag, value: u32) -> Self {
        Self::ranged(tag, value, 0, u32::MAX)
    }
    pub fn ranged(tag: Tag, value: u32, start: u32, end: u32) -> Self {
        Self {
            tag,
            value,
            start,
            end,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Request {
    pub text: Vec<u16>,
    /// UTF-16 units of the run; the rest is context. Clusters count from the start of `text`.
    pub item: Range<usize>,
    pub direction: u8,
    /// ISO 15924.
    pub script: Tag,
    /// BCP 47. `language_of` makes one that names an OpenType language system.
    pub language: Option<String>,
    pub features: Vec<Feature>,
    /// HarfBuzz's cluster level.
    pub level: u8,
    /// HarfBuzz's buffer flags.
    pub flags: u32,
}

/// The language that selects an OpenType language system outright.
pub fn language_of(tag: Tag) -> String {
    format!("x-hbot-{:08x}", u32::from_be_bytes(tag))
}

impl Request {
    /// The start and the end of a paragraph, and unsafe-to-concat.
    pub const ENGINE_FLAGS: u32 = 0x1 | 0x2 | 0x40;
    /// All that HarfBuzz defines, so that a flag of our own can stay in `flags`.
    pub(crate) const HARFBUZZ_FLAGS: u32 = 0xFF;

    pub fn new(text: &str, direction: u8, script: Tag) -> Self {
        let text: Vec<u16> = text.encode_utf16().collect();
        Self {
            item: 0..text.len(),
            text,
            direction,
            script,
            language: None,
            features: Vec::new(),
            level: 0,
            flags: Self::ENGINE_FLAGS,
        }
    }

    /// Only what differs from `new` is written.
    pub fn to_json(&self) -> Value {
        let mut v =
            json!({ "dir": DIRECTIONS[self.direction as usize], "script": tag_text(self.script) });
        match String::from_utf16(&self.text) {
            Ok(text) => v["text"] = text.into(),
            Err(_) => v["units"] = self.text.clone().into(),
        }
        if self.item != (0..self.text.len()) {
            v["item"] = json!([self.item.start, self.item.end]);
        }
        if let Some(language) = &self.language {
            v["language"] = language.clone().into();
        }
        if !self.features.is_empty() {
            let of = |f: &Feature| match (f.start, f.end) {
                (0, u32::MAX) => json!([tag_text(f.tag), f.value]),
                (start, end) => json!([tag_text(f.tag), f.value, start, end]),
            };
            v["features"] = self.features.iter().map(of).collect();
        }
        if self.level != 0 {
            v["level"] = self.level.into();
        }
        if self.flags != Self::ENGINE_FLAGS {
            v["flags"] = self.flags.into();
        }
        v
    }

    pub fn from_json(v: &Value) -> Option<Self> {
        let number = |v: &Value| u32::try_from(v.as_u64()?).ok();
        let direction = DIRECTIONS.iter().position(|d| v["dir"] == *d)?;
        let mut r = Self::new(
            v["text"].as_str().unwrap_or_default(),
            direction as u8,
            tag(v["script"].as_str()?),
        );
        if let Some(units) = v["units"].as_array() {
            r.text = units
                .iter()
                .map(|u| Some(number(u)? as u16))
                .collect::<Option<_>>()?;
            r.item = 0..r.text.len();
        }
        if let Some(item) = v["item"].as_array() {
            r.item = number(item.first()?)? as usize..number(item.get(1)?)? as usize;
        }
        r.language = v["language"].as_str().map(String::from);
        for f in v["features"].as_array().into_iter().flatten() {
            let (start, end) = match f.get(2) {
                Some(start) => (number(start)?, number(&f[3])?),
                None => (0, u32::MAX),
            };
            r.features.push(Feature::ranged(
                tag(f[0].as_str()?),
                number(&f[1])?,
                start,
                end,
            ));
        }
        if let Some(level) = v.get("level") {
            r.level = number(level)? as u8;
        }
        if let Some(flags) = v.get("flags") {
            r.flags = number(flags)?;
        }
        Some(r)
    }
}

pub fn tag(text: &str) -> Tag {
    let mut tag = [b' '; 4];
    tag.iter_mut().zip(text.bytes()).for_each(|(t, b)| *t = b);
    tag
}

fn tag_text(tag: Tag) -> String {
    String::from_utf8_lossy(&tag).trim_end().into()
}

/// In font units, in the order HarfBuzz gives glyphs: from left to right, or from top to bottom.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Glyph {
    pub id: u32,
    pub cluster: u32,
    pub flags: u32,
    pub advance: (i32, i32),
    pub offset: (i32, i32),
}

impl Glyph {
    pub const UNSAFE_TO_BREAK: u32 = 1;
    pub const UNSAFE_TO_CONCAT: u32 = 2;
}

/// `glyph=cluster@x,y+advance#flags`, an offset or a vertical advance only when it is not 0.
pub fn write(glyphs: &[Glyph]) -> String {
    let mut s = String::new();
    for g in glyphs {
        let bar = if s.is_empty() { "" } else { "|" };
        write!(s, "{bar}{}={}", g.id, g.cluster).unwrap();
        if g.offset != (0, 0) {
            write!(s, "@{},{}", g.offset.0, g.offset.1).unwrap();
        }
        write!(s, "+{}", g.advance.0).unwrap();
        if g.advance.1 != 0 {
            write!(s, ",{}", g.advance.1).unwrap();
        }
        write!(s, "#{}", g.flags).unwrap();
    }
    s
}

/// The reverse of `write`.
pub fn read(text: &str) -> Option<Vec<Glyph>> {
    let pair = |s: &str| {
        let (x, y) = s.split_once(',').unwrap_or((s, "0"));
        Some((x.parse().ok()?, y.parse().ok()?))
    };
    let glyph = |s: &str| {
        let (id, rest) = s.split_once('=')?;
        let (rest, flags) = rest.split_once('#')?;
        let (rest, advance) = rest.split_once('+')?;
        let (cluster, offset) = rest.split_once('@').unwrap_or((rest, "0"));
        Some(Glyph {
            id: id.parse().ok()?,
            cluster: cluster.parse().ok()?,
            flags: flags.parse().ok()?,
            advance: pair(advance)?,
            offset: pair(offset)?,
        })
    };
    text.split('|')
        .filter(|s| !s.is_empty())
        .map(glyph)
        .collect()
}

/// How a result compares with HarfBuzz's.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Extra {
    /// Glyphs called unsafe to break before, or to concatenate, that HarfBuzz does not call so.
    pub to_break: usize,
    pub to_concat: usize,
}

/// `Err` says where a result first falls short of HarfBuzz's, with both in full. Every flag that
/// HarfBuzz sets has to be there. More of them are allowed and counted, because HarfBuzz calls some
/// places safe that are not: whether pieces joined there equal the whole decides, not this.
/// Flags HarfBuzz does not have are ignored.
pub fn compare(expected: &[Glyph], actual: &[Glyph]) -> Result<Extra, String> {
    let mut extra = Extra::default();
    let mut wrong = None;
    for (i, (e, a)) in expected.iter().zip(actual).enumerate() {
        let what = [
            (e.id != a.id, "glyph"),
            (e.cluster != a.cluster, "cluster"),
            (e.advance != a.advance, "advance"),
            (e.offset != a.offset, "offset"),
            (
                e.flags & !a.flags & Glyph::UNSAFE_TO_BREAK != 0,
                "missing unsafe-to-break",
            ),
            (
                e.flags & !a.flags & Glyph::UNSAFE_TO_CONCAT != 0,
                "missing unsafe-to-concat",
            ),
        ];
        if let Some((_, what)) = what.iter().find(|w| w.0) {
            wrong = Some((*what, i));
            break;
        }
        let more = a.flags & !e.flags;
        extra.to_break += (more & Glyph::UNSAFE_TO_BREAK != 0) as usize;
        extra.to_concat += (more & Glyph::UNSAFE_TO_CONCAT != 0) as usize;
    }
    if wrong.is_none() && expected.len() != actual.len() {
        wrong = Some(("number of glyphs", expected.len().min(actual.len())));
    }
    match wrong {
        None => Ok(extra),
        Some((what, at)) => {
            let (expected, actual) = (write(expected), write(actual));
            Err(format!(
                "{what} at {at}\n  HarfBuzz [{expected}]\n  actual   [{actual}]"
            ))
        }
    }
}
