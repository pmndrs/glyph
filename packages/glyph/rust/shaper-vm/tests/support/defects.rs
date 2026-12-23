//! Where the program differs from the vendored HarfRust on purpose, because that has a defect
//! there. HarfBuzz is the judge of these texts, and of no others. Every case is listed with its
//! cause in `.agents/docs/planning/shaper-vm-reference-defects.md`.

use super::{decode, Glyph, Request, Shaped};
use read_fonts::tables::gsub::SubstitutionSubtables;
use read_fonts::tables::layout::SequenceContext;
use read_fonts::{FontRef, TableProvider};
use std::process::Command;

const NO_DOTTED_CIRCLE: u32 = 0x10;

pub struct Defects {
    glyphs: u32,
    /// Whether some substitution is a contextual one of the third format.
    has_covered_context: bool,
}

impl Defects {
    pub fn new(font: &FontRef) -> Self {
        let has_covered_context = || {
            let lookups = font.gsub().ok()?.lookup_list().ok()?;
            let found = lookups.lookups().iter().flatten().any(|lookup| {
                let Ok(SubstitutionSubtables::Contextual(tables)) = lookup.subtables() else {
                    return false;
                };
                let is_covered = |t| matches!(t, SequenceContext::Format3(_));
                tables.iter().flatten().any(is_covered)
            });
            Some(found)
        };
        Self {
            glyphs: font.maxp().map_or(0, |maxp| maxp.num_glyphs() as u32),
            has_covered_context: has_covered_context().unwrap_or(false),
        }
    }

    /// The defect that may show in a text, by what the reference made of it.
    pub fn of(&self, r: &Request, reference: &Shaped) -> Option<&'static str> {
        const INDIC: [&[u8; 4]; 9] = [
            b"Beng", b"Deva", b"Gujr", b"Guru", b"Knda", b"Mlym", b"Orya", b"Taml", b"Telu",
        ];
        let text = &r.text[r.item.clone()];
        let moves_marks = (2..text.len()).any(|i| {
            matches!(text[i], 0xE33 | 0xEB3) && text[i - 2..i].iter().all(|c| is_upper_mark(*c))
        });
        if moves_marks && matches!(&r.script, b"Thai" | b"Laoo") {
            return Some("sara am after several marks");
        }
        if reference.glyphs.iter().any(|g| g.id >= self.glyphs) {
            return Some("advance of a glyph the font lacks");
        }
        let is_indic = INDIC.contains(&&r.script);
        (is_indic && self.has_covered_context).then_some("contextual forms tested one glyph long")
    }
}

fn is_upper_mark(c: u16) -> bool {
    matches!(c & !0x80, 0xE31 | 0xE34..=0xE37 | 0xE3B | 0xE47..=0xE4E)
}

/// What HarfBuzz makes of a text, but for flags it does not have. `None` for what its command
/// line cannot be asked.
pub fn harfbuzz(path: &str, r: &Request) -> Option<Shaped> {
    let text = decode(&r.text[r.item.clone()], r.item.start);
    if r.flags & NO_DOTTED_CIRCLE != 0 || r.text.contains(&10) {
        return None;
    }
    let list = |chars: &[(char, u32)]| {
        let hex = chars.iter().map(|c| format!("{:04x}", c.0 as u32));
        hex.collect::<Vec<_>>().join(",")
    };
    let index = |cluster: u32| text.iter().filter(|c| c.1 < cluster).count();
    let features = r.features.iter().map(|(tag, value, start, end)| {
        let tag = std::str::from_utf8(tag).unwrap();
        let end = if *end == u32::MAX {
            String::new()
        } else {
            index(*end).to_string()
        };
        format!("{tag}[{}:{end}]={value}", index(*start))
    });
    let mut command = Command::new("hb-shape");
    command.args(["--shaper=ot", "--font-funcs=ot", "--output-format=json"]);
    command.args(["--no-glyph-names", "--show-flags"]);
    for (flag, name) in [
        (1, "--bot"),
        (2, "--eot"),
        (4, "--preserve-default-ignorables"),
        (8, "--remove-default-ignorables"),
        (0x40, "--unsafe-to-concat"),
        (0x80, "--safe-to-insert-tatweel"),
    ] {
        if r.flags & flag != 0 {
            command.arg(name);
        }
    }
    let direction = ["ltr", "rtl", "ttb", "btt"][r.direction as usize];
    command.arg(format!("--direction={direction}"));
    command.arg(format!("--script={}", String::from_utf8_lossy(&r.script)));
    let language = r.language.map_or(u32::from_be_bytes(*b"dflt"), |t| {
        u32::from_be_bytes(t.to_be_bytes())
    });
    command.arg(format!("--language=x-hbot-{language:08x}"));
    command.arg(format!("--cluster-level={}", r.level));
    let features: Vec<_> = features.collect();
    if !features.is_empty() {
        command.arg(format!("--features={}", features.join(",")));
    }
    let around = [
        ("before", decode(&r.text[..r.item.start], 0)),
        ("after", decode(&r.text[r.item.end..], 0)),
    ];
    for (side, chars) in &around {
        if !chars.is_empty() {
            command.arg(format!("--unicodes-{side}={}", list(chars)));
        }
    }
    command.arg(format!("--unicodes={}", list(&text)));
    let out = command.arg(path).output().expect("hb-shape is installed");
    assert!(out.status.success(), "{command:?}: {out:?}");
    let rows: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    let glyphs = rows.as_array().unwrap().iter().map(|row| {
        let number = |key: &str| row[key].as_i64().unwrap_or(0) as i32;
        Glyph {
            id: number("g") as u32,
            cluster: text[number("cl") as usize].1,
            flags: number("fl") as u32,
            advance: (number("ax"), number("ay")),
            offset: (number("dx"), number("dy")),
        }
    });
    Some(Shaped {
        skipped: None,
        glyphs: glyphs.collect(),
        kern_flagged: None,
    })
}

/// HarfBuzz's answer to a text the reference gets wrong, with what only the fork says of glyphs
/// taken from the program.
pub fn corrected(path: &str, r: &Request, actual: &Shaped) -> Option<Shaped> {
    const BEYOND: u32 = 4;
    let mut expected = harfbuzz(path, r)?;
    expected.kern_flagged = actual.kern_flagged;
    if r.flags & 0x100 != 0 {
        for (e, a) in expected.glyphs.iter_mut().zip(&actual.glyphs) {
            e.flags = e.flags & !BEYOND | a.flags & BEYOND;
        }
    }
    Some(expected)
}
