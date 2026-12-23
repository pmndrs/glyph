//! Results of HarfBuzz 15.2.0 for the repository's own fonts, for machines that do not have it.
//!
//! `frozen/*.jsonl`, one file for each font: a line on the font, then one for each request with
//! its glyphs as `write` puts them. `checks/scripts/freeze.sh` makes them.

use crate::request::{read, write, Glyph, Request};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub struct Frozen {
    /// From the root of the repository.
    pub font: String,
    pub data: Vec<u8>,
    /// What is expected of each request.
    pub cases: Vec<(Request, Vec<Glyph>)>,
    /// What HarfBuzz gives where that is something else: see `unwrapped`. By the number of the case.
    pub mistakes: HashMap<usize, Vec<Glyph>>,
}

pub fn directory() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("frozen")
}

fn repository() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../..")
}

/// FNV-1a.
fn hash(data: &[u8]) -> String {
    let step = |h: u64, b: &u8| (h ^ *b as u64).wrapping_mul(0x100_0000_01B3);
    format!("{:016x}", data.iter().fold(0xCBF2_9CE4_8422_2325, step))
}

/// Everything frozen, in the order of the file names. An error when a font is not the one the
/// results are of, such as a Git LFS pointer in its place.
pub fn all() -> Result<Vec<Frozen>, String> {
    let list = std::fs::read_dir(directory()).map_err(|e| e.to_string())?;
    let mut files: Vec<_> = list
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
        .collect();
    files.sort();
    files
        .iter()
        .map(|p| one(p).map_err(|e| format!("{}: {e}", p.display())))
        .collect()
}

fn one(path: &Path) -> Result<Frozen, String> {
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let mut lines = text
        .lines()
        .map(|l| serde_json::from_str::<Value>(l).map_err(|e| e.to_string()));
    let head = lines.next().ok_or("empty")??;
    if head["harfbuzz"] != crate::VERSION {
        return Err(format!("made with HarfBuzz {}", head["harfbuzz"]));
    }
    let font = head["font"].as_str().ok_or("names no font")?.to_string();
    let data = std::fs::read(repository().join(&font)).map_err(|e| format!("{font}: {e}"))?;
    if head["hash"] != hash(&data) {
        return Err(format!(
            "{font} is another file than the results are of, of {} bytes",
            data.len()
        ));
    }
    let mut mistakes = HashMap::new();
    let mut case = |i: usize, v: Value| {
        if let Some(glyphs) = v["harfbuzz"].as_str() {
            mistakes.insert(i, read(glyphs)?);
        }
        Some((Request::from_json(&v)?, read(v["glyphs"].as_str()?)?))
    };
    let cases = lines
        .enumerate()
        .map(|(i, v)| case(i, v?).ok_or("an unreadable line".to_string()))
        .collect::<Result<_, _>>()?;
    Ok(Frozen {
        font,
        data,
        cases,
        mistakes,
    })
}

/// Writes one file. `font` is from the root of the repository. Refuses another build than Homebrew's.
pub fn save(
    font: &str,
    data: &[u8],
    cases: &[(Request, Vec<Glyph>, Option<Vec<Glyph>>)],
) -> std::io::Result<()> {
    assert!(
        crate::is_expected_build(),
        "flags of {} are not the ones expected",
        crate::library_path()
    );
    assert!(
        std::env::var("HARFBUZZ_FAST").is_ok(),
        "HARFBUZZ_FAST names no build to mark flags with"
    );
    let name = Path::new(font).file_stem().unwrap().to_string_lossy();
    let mut text =
        json!({ "harfbuzz": crate::VERSION, "library": crate::library_path(), "font": font, "hash": hash(data) }).to_string() + "\n";
    for (request, glyphs, mended) in cases {
        let mut line = request.to_json();
        line["glyphs"] = write(mended.as_ref().unwrap_or(glyphs)).into();
        if mended.is_some() {
            line["harfbuzz"] = write(glyphs).into();
        }
        text += &format!("{line}\n");
    }
    std::fs::write(directory().join(format!("{name}.jsonl")), text)
}
