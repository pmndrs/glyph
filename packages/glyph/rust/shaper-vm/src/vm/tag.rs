use smallvec::SmallVec;

use super::common::TagExt;
use super::{hb_tag_t, script, Language, Script};
type ThreeTags = SmallVec<[hb_tag_t; 3]>;

trait SmallVecExt {
    fn left(&self) -> usize;
    fn is_full(&self) -> bool;
}

impl<A: smallvec::Array> SmallVecExt for SmallVec<A> {
    fn left(&self) -> usize {
        self.inline_size() - self.len()
    }

    fn is_full(&self) -> bool {
        self.len() == self.inline_size()
    }
}

/// `tags_from_script_and_language`, with the language-system tags supplied by the caller when
/// `language_tags` is `Some`. The script tags still honour an `-x-hbsc` subtag in `language`.
pub(crate) fn tags_from_script_and_language_with(
    script: Option<Script>,
    language: Option<&Language>,
    language_tags: Option<&[hb_tag_t]>,
) -> (ThreeTags, ThreeTags) {
    let mut needs_script = true;
    let mut scripts = SmallVec::new();
    let mut languages = SmallVec::new();
    if let Some(language_tags) = language_tags {
        languages.extend_from_slice(language_tags);
    }

    let mut private_use_subtag = None;
    let mut prefix = b"" as &[u8];
    if let Some(language) = language {
        let language = language.as_bytes();
        if language.starts_with(b"x-") {
            private_use_subtag = Some(language);
        } else {
            let mut i = 1;
            while i < language.len() {
                if language.get(i - 1) == Some(&b'-') && language.get(i + 1) == Some(&b'-') {
                    if language[i] == b'x' {
                        private_use_subtag = Some(&language[i..]);
                        if prefix.is_empty() {
                            prefix = &language[..i - 1];
                        }

                        break;
                    } else {
                        prefix = &language[..i - 1];
                    }
                }

                i += 1;
            }

            if prefix.is_empty() {
                prefix = &language[..i];
            }
        }

        needs_script = !parse_private_use_subtag(
            private_use_subtag,
            b"-hbsc",
            u8::to_ascii_lowercase,
            &mut scripts,
        );

        let needs_language = language_tags.is_none()
            && !parse_private_use_subtag(
                private_use_subtag,
                b"-hbot",
                u8::to_ascii_uppercase,
                &mut languages,
            );

        let _ = (needs_language, prefix);
    }

    if needs_script {
        all_tags_from_script(script, &mut scripts);
    }

    (scripts, languages)
}

fn parse_private_use_subtag(
    private_use_subtag: Option<&[u8]>,
    prefix: &[u8],
    normalize: fn(&u8) -> u8,
    tags: &mut ThreeTags,
) -> bool {
    let Some(private_use_subtag) = private_use_subtag else {
        return false;
    };

    let private_use_subtag = match private_use_subtag
        .windows(prefix.len())
        .position(|window| window == prefix)
    {
        Some(idx) => &private_use_subtag[idx + prefix.len()..],
        None => return false,
    };

    let mut tag = SmallVec::<[u8; 4]>::new();
    for c in private_use_subtag.iter().take(4) {
        if c.is_ascii_alphanumeric() {
            tag.push((normalize)(c));
        } else {
            break;
        }
    }

    if tag.is_empty() {
        return false;
    }

    let mut tag = hb_tag_t::from_bytes_lossy(tag.as_slice());

    // Some bits magic from HarfBuzz...
    if tag.as_u32() & 0xDFDF_DFDF == hb_tag_t::default_script().as_u32() {
        tag = hb_tag_t::from_u32(tag.as_u32() ^ !0xDFDF_DFDF);
    }

    tags.push(tag);

    true
}

fn all_tags_from_script(script: Option<Script>, tags: &mut ThreeTags) {
    if let Some(script) = script {
        if let Some(tag) = new_tag_from_script(script) {
            // Script::Myanmar maps to 'mym2', but there is no 'mym3'.
            if tag != hb_tag_t::new(b"mym2") {
                let mut tag3 = tag.to_be_bytes();
                tag3[3] = b'3';
                tags.push(hb_tag_t::new(&tag3));
            }

            if !tags.is_full() {
                tags.push(tag);
            }
        }

        if !tags.is_full() {
            tags.push(old_tag_from_script(script));
        }
    }
}

fn new_tag_from_script(script: Script) -> Option<hb_tag_t> {
    match script {
        script::BENGALI => Some(hb_tag_t::new(b"bng2")),
        script::DEVANAGARI => Some(hb_tag_t::new(b"dev2")),
        script::GUJARATI => Some(hb_tag_t::new(b"gjr2")),
        script::GURMUKHI => Some(hb_tag_t::new(b"gur2")),
        script::KANNADA => Some(hb_tag_t::new(b"knd2")),
        script::MALAYALAM => Some(hb_tag_t::new(b"mlm2")),
        script::ORIYA => Some(hb_tag_t::new(b"ory2")),
        script::TAMIL => Some(hb_tag_t::new(b"tml2")),
        script::TELUGU => Some(hb_tag_t::new(b"tel2")),
        script::MYANMAR => Some(hb_tag_t::new(b"mym2")),
        _ => None,
    }
}

fn old_tag_from_script(script: Script) -> hb_tag_t {
    // This seems to be accurate as of end of 2012.
    match script {
        script::MATH => hb_tag_t::new(b"math"),

        // Katakana and Hiragana both map to 'kana'.
        script::HIRAGANA => hb_tag_t::new(b"kana"),

        // Spaces at the end are preserved, unlike ISO 15924.
        script::LAO => hb_tag_t::new(b"lao "),
        script::YI => hb_tag_t::new(b"yi  "),
        // Unicode-5.0 additions.
        script::NKO => hb_tag_t::new(b"nko "),
        // Unicode-5.1 additions.
        script::VAI => hb_tag_t::new(b"vai "),

        // Else, just change first char to lowercase and return.
        _ => hb_tag_t::from_u32(script.tag().as_u32() | 0x2000_0000),
    }
}
