//! What the tables they replaced said of every code point.

extern crate std;

use alloc::{format, string::String, vec::Vec};
use std::io::Read;

use unicode_bidi::BidiDataSource;

use super::script;
use crate::bidi;
use pmndrs_glyph_unicode::unicode;

/// The results of earlier two-stage tables, as `start value` runs per lookup
/// over every code point (`-` where the lookup takes no surrogate). Frozen from the old lookup
/// functions before the re-encoding.
fn two_stage_runs() -> Vec<(String, Vec<(u32, String)>)> {
    let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../tests/fixtures/unicode-17.0.0/two-stage-lookups.txt.gz");
    let mut source = String::new();
    flate2::read::GzDecoder::new(std::fs::File::open(path).expect("open lookup fixture"))
        .read_to_string(&mut source)
        .expect("decode lookup fixture");
    let mut sections: Vec<(String, Vec<(u32, String)>)> = Vec::new();
    for line in source.lines() {
        if let Some(name) = line.strip_prefix("# ") {
            sections.push((name.into(), Vec::new()));
            continue;
        }
        let (start, value) = line.split_once(' ').expect("run line");
        let start = u32::from_str_radix(start, 16).expect("run start");
        sections
            .last_mut()
            .expect("section")
            .1
            .push((start, value.into()));
    }
    sections
}

fn render(lookup: &str, code_point: u32) -> String {
    match lookup {
        "script" => format!("{:x}", script(code_point)),
        "script_extensions" => unicode()
            .extensions(unicode().row(code_point))
            .iter()
            .map(|tag| format!("{tag:x}"))
            .collect::<Vec<_>>()
            .join(","),
        // The bits that came later have tests of their own.
        "line_break" => format!("{:x}", unicode().row(code_point).line & 0xfff),
        "bidi_class" => char::from_u32(code_point).map_or_else(
            || "-".into(),
            |character| {
                format!(
                    "{}",
                    bidi::class_code(bidi::Unicode17BidiData.bidi_class(character))
                )
            },
        ),
        _ => unreachable!("unknown lookup {lookup}"),
    }
}

/// Every lookup returns what the two-stage tables returned, for all 0x110000
/// code points.
#[test]
fn the_table_equals_the_two_stage_tables_for_every_code_point() {
    let sections = two_stage_runs();
    assert_eq!(sections.len(), 4);
    for (lookup, runs) in &sections {
        assert_eq!(runs[0].0, 0, "{lookup}");
        for (index, (start, expected)) in runs.iter().enumerate() {
            let end = runs.get(index + 1).map_or(0x11_0000, |run| run.0);
            for code_point in *start..end {
                assert_eq!(
                    &render(lookup, code_point),
                    expected,
                    "{lookup} of U+{code_point:04X}"
                );
            }
        }
    }
}
