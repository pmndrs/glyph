//! Which language systems of a font a language leads to, by the font's own rules.

use super::load::Program;
use super::wire::LANGUAGES;
use alloc::vec::Vec;

/// OpenType tags for a BCP 47 language in small letters, best first.
pub(super) fn tags(program: &Program, language: &[u8]) -> Vec<u32> {
    let rules = program.table(LANGUAGES);
    let text = |rule, column| program.table_at(rules.at(rule, column)).column(0);
    let (language, private) = split(language);
    if let Some(tag) = private_tag(private) {
        return Vec::from([tag]);
    }
    // After the language there can be a closer one, of three letters.
    let first = language.iter().position(|c| *c == b'-');
    let closer = first.map_or(&[][..], |first| &language[first + 1..]);
    let length = closer.iter().position(|c| *c == b'-');
    let is_closer = length.unwrap_or(closer.len()) == 3 && closer[0].is_ascii_alphabetic();
    let closest = if is_closer && language.len() >= 6 {
        closer
    } else {
        language
    };
    let is_for = |rule: &usize| {
        let [start, part] = [0, 1].map(|column| text(*rule, column));
        if !part.is_empty() {
            let mut rests = (0..language.len()).map(|at| &language[at..]);
            return rest(start, language).is_some()
                && rests.any(|rest| begins(part, rest, u8::is_ascii_alphanumeric));
        }
        let is_one = !start.contains(&u32::from(b'-'));
        begins(start, if is_one { closest } else { language }, |c| {
            *c != b'-'
        })
    };
    let rule = (0..rules.len()).rfind(is_for);
    rule.map(|rule| text(rule, 2).to_vec()).unwrap_or_default()
}

/// What follows `start` in a text.
fn rest<'a>(start: &[u32], text: &'a [u8]) -> Option<&'a [u8]> {
    let (own, rest) = text.split_at_checked(start.len())?;
    let is_same = own.iter().zip(start).all(|(a, b)| u32::from(*a) == *b);
    is_same.then_some(rest)
}

/// Whether a text starts so, and does not go on with what `goes_on` says.
pub(super) fn begins(start: &[u32], text: &[u8], goes_on: fn(&u8) -> bool) -> bool {
    rest(start, text).is_some_and(|rest| !rest.first().is_some_and(goes_on))
}

/// A language without what single letters begin, and its private part, which `x` begins.
fn split(language: &[u8]) -> (&[u8], &[u8]) {
    if language.starts_with(b"x-") {
        return (&[], language);
    }
    let mut end = None;
    for (at, part) in language.windows(3).enumerate() {
        if part[0] == b'-' && part[2] == b'-' {
            end = end.or(Some(at));
            if part[1] == b'x' {
                return (&language[..end.unwrap_or(at)], &language[at..]);
            }
        }
    }
    (&language[..end.unwrap_or(language.len())], &[])
}

/// The tag that a private part gives outright: `-hbot` and up to four letters or digits, or a
/// hyphen and eight hexadecimal digits.
fn private_tag(private: &[u8]) -> Option<u32> {
    let name = private.windows(5).position(|part| part == b"-hbot")?;
    let name = &private[name + 5..];
    let tag = if let Some(digits) = name.strip_prefix(b"-") {
        let digits = digits.get(..8)?.iter();
        let mut digits = digits.map(|c| char::from(*c).to_digit(16));
        digits.try_fold(0, |tag, digit| Some(tag << 4 | digit?))?
    } else {
        let mut tag = [b' '; 4];
        let letters = name.iter().take_while(|c| c.is_ascii_alphanumeric());
        let letters = tag.iter_mut().zip(letters);
        letters.for_each(|(to, letter)| *to = letter.to_ascii_uppercase());
        if tag[0] == b' ' {
            return None;
        }
        u32::from_be_bytes(tag)
    };
    // The default system is the only one in small letters.
    let is_default = tag & 0xDFDF_DFDF == u32::from_be_bytes(*b"DFLT");
    Some(if is_default { tag ^ 0x2020_2020 } else { tag })
}
