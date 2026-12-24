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
    /// Where clusters start, ascending. Without any, every character is one.
    pub starts: Vec<u32>,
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
            starts: Vec::new(),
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
    /// Beside `UNSAFE_TO_CONCAT` in what is expected: only the build for size sets it, so it is not
    /// required.
    pub const IN_DISPUTE: u32 = 8;
}

/// Marks the unsafe-to-concat flags that the same text has not in the build for speed. The two
/// builds agree on everything else, or this panics.
pub fn mark_disputes(glyphs: &mut [Glyph], fast: &[Glyph]) {
    let plain = |g: &Glyph| Glyph {
        flags: g.flags & Glyph::UNSAFE_TO_BREAK,
        ..*g
    };
    assert!(
        glyphs.iter().map(plain).eq(fast.iter().map(plain)),
        "two builds of HarfBuzz differ in more than unsafe-to-concat"
    );
    for (g, f) in glyphs.iter_mut().zip(fast) {
        if g.flags & !f.flags & Glyph::UNSAFE_TO_CONCAT != 0 {
            g.flags |= Glyph::IN_DISPUTE;
        }
    }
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
    /// Glyphs without an unsafe-to-concat flag that only the build for size sets.
    pub in_dispute: usize,
    /// Dotted circles that HarfBuzz leaves out by mistake: see `unwrapped`.
    pub circles: usize,
}

/// `Err` says where a result first falls short of HarfBuzz's, with both in full. Every flag that
/// HarfBuzz sets has to be there, but for those marked `IN_DISPUTE`. More of them are allowed and counted, because HarfBuzz calls some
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
                e.flags & !a.flags & Glyph::UNSAFE_TO_CONCAT != 0
                    && e.flags & Glyph::IN_DISPUTE == 0,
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
        let less = e.flags & !a.flags;
        extra.in_dispute += (less & Glyph::UNSAFE_TO_CONCAT != 0) as usize;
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

/// The ends of the run and each place between that is safe to break. The glyphs are in the order of
/// the text.
pub(crate) fn safe_places(r: &Request, glyphs: &[Glyph]) -> Vec<u32> {
    let mut cuts = vec![r.item.start as u32];
    let mut at = 0;
    while at < glyphs.len() {
        let cluster = glyphs[at].cluster;
        let size = glyphs[at..]
            .iter()
            .take_while(|g| g.cluster == cluster)
            .count();
        let is_safe = |g: &Glyph| g.flags & Glyph::UNSAFE_TO_BREAK == 0;
        if cluster > cuts[cuts.len() - 1] && glyphs[at..at + size].iter().all(is_safe) {
            cuts.push(cluster);
        }
        at += size;
    }
    cuts.push(r.item.end as u32);
    cuts
}

/// What HarfBuzz means where it leaves out a dotted circle by mistake: the one difference from it
/// that is wanted.
///
/// A broken syllable gets a dotted circle, but not when the broken one before it is 15 syllables
/// back, because the number that tells syllables apart wraps. The shortest text is U+093E, 14 full
/// stops and U+093E, in the script Deva. A text would then change when it is cut and joined again.
///
/// `None` unless that is all that is different. Between places HarfBuzz calls safe to break, each
/// stretch of `actual` has to be what HarfBuzz gives in `whole`; or else
///
/// - `actual` is there exactly what HarfBuzz gives for the stretch alone, places and clusters too,
/// - `whole` has fewer dotted circles there, or is what HarfBuzz gives when told to insert none, for
///   fonts that join a circle with what follows, and
/// - the run is at least 16 characters long up to the end of the stretch, or from its start on, as
///   the number needs to wrap.
///
/// So nothing passes that HarfBuzz does not give itself. The flags of the result are HarfBuzz's own
/// everywhere, in a mended stretch those for the stretch alone. The number is that of such stretches.
pub fn unwrapped(
    r: &Request,
    whole: &[Glyph],
    actual: &[Glyph],
    mut shape: impl FnMut(&Request) -> Vec<Glyph>,
) -> Option<(Vec<Glyph>, usize)> {
    /// `HB_BUFFER_FLAG_DO_NOT_INSERT_DOTTED_CIRCLE`.
    const NO_CIRCLES: u32 = 0x10;
    let is_back = r.direction == RTL || r.direction == BTT;
    let in_order = |glyphs: &[Glyph]| {
        let mut glyphs = glyphs.to_vec();
        if is_back {
            glyphs.reverse();
        }
        glyphs
    };
    let (whole, actual) = (in_order(whole), in_order(actual));
    let cuts = safe_places(r, &whole);
    let part = |glyphs: &[Glyph], from: u32, to: u32| -> Vec<Glyph> {
        let of = glyphs.iter().filter(|g| (from..to).contains(&g.cluster));
        of.copied().collect()
    };
    let drawn = |a: &[Glyph], b: &[Glyph]| {
        let plain = |g: &Glyph| Glyph { flags: 0, ..*g };
        a.iter().map(plain).eq(b.iter().map(plain))
    };
    let (mut expected, mut circles, mut circle) = (Vec::new(), 0, None);
    for ends in cuts.windows(2) {
        let (was, is) = (
            part(&whole, ends[0], ends[1]),
            part(&actual, ends[0], ends[1]),
        );
        if drawn(&was, &is) {
            expected.extend(was);
            continue;
        }
        let mut one = r.clone();
        one.item = ends[0] as usize..ends[1] as usize;
        let with = in_order(&shape(&one));
        let circle = *circle.get_or_insert_with(|| {
            (one.text, one.item) = (vec![0x25CC], 0..1);
            shape(&one).first().map(|g| g.id)
        });
        let count = |glyphs: &[Glyph]| glyphs.iter().filter(|g| Some(g.id) == circle).count();
        // HarfBuzz reads text that runs against its script from the end.
        let before = r.item.start..ends[1] as usize;
        let after = ends[0] as usize..r.item.end;
        let is_long = [before, after].into_iter().any(|range| {
            let units = r.text[range].iter().copied();
            char::decode_utf16(units).count() >= 16
        });
        if !drawn(&with, &is) || !is_long {
            return None;
        }
        if count(&was) >= count(&with) {
            let mut one = r.clone();
            one.item = ends[0] as usize..ends[1] as usize;
            one.flags |= NO_CIRCLES;
            if !drawn(&in_order(&shape(&one)), &was) {
                return None;
            }
        }
        expected.extend(with);
        circles += 1;
    }
    (circles > 0 && expected.len() == actual.len()).then(|| (in_order(&expected), circles))
}
