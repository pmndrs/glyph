//! Tables of layout rules that are broken in one place, or not at all: HarfBuzz and the compiler
//! must agree on which of them hold together. `GLYPH_VM_FACES` names a file of faces to try, one
//! `path#index` on each line, in place of the fonts of the repository.

#[allow(dead_code)]
mod support;

use pmndrs_glyph_harfbuzz_oracle as oracle;
use pmndrs_glyph_shaper_vm::compiler::sound;
use read_fonts::{types::Tag, FontRef};
use std::{env, fs};
use support::*;

/// A font of HarfBuzz's own tests with such a format.
const WIDE: &str = "/context-format6.ttf";

type IsSound = fn(&[u8], usize) -> bool;

const TABLES: [(&[u8; 4], IsSound); 3] = [
    (b"GSUB", sound::has_gsub),
    (b"GPOS", sound::has_gpos),
    (b"GDEF", sound::has_gdef),
];

/// A font of one table, and how many glyphs it says it has.
fn font_of(tag: &[u8; 4], table: &[u8], maxp: &[u8]) -> Vec<u8> {
    let mut head = 0x0001_0000u32.to_be_bytes().to_vec();
    head.extend([0, 2, 0, 0, 0, 0, 0, 0]);
    let mut at = 12 + 2 * 16;
    for (tag, data) in [(tag, table), (b"maxp", maxp)] {
        head.extend(tag);
        for number in [0, at, data.len()] {
            head.extend((number as u32).to_be_bytes());
        }
        at += data.len().next_multiple_of(4);
    }
    for data in [table, maxp] {
        head.extend(data);
        head.resize(head.len().next_multiple_of(4), 0);
    }
    head
}

#[test]
fn broken_tables_are_those_harfbuzz_does_not_read() {
    let faces = match env::var("GLYPH_VM_FACES") {
        Ok(list) => fs::read_to_string(list).unwrap(),
        Err(_) => listed_fonts().0.join("\n"),
    };
    let changes = number("GLYPH_VM_CASES", 400);
    let mut rng = Rng(number("GLYPH_VM_SEED", 1));
    let (mut wrong, mut wide, mut tried, mut broken) = (0, 0, 0, 0);
    for face in faces.lines() {
        let (path, index) = face.rsplit_once('#').unwrap_or((face, "0"));
        let data = fs::read(path).unwrap();
        let Ok(font) = FontRef::from_index(&data, index.parse().unwrap()) else {
            continue;
        };
        let Some(maxp) = font.table_data(Tag::new(b"maxp")) else {
            continue;
        };
        for (which, (tag, is_sound)) in TABLES.iter().enumerate() {
            let Some(table) = font.table_data(Tag::new(tag)) else {
                continue;
            };
            for change in 0..=changes {
                let mut table = table.as_bytes().to_vec();
                let mut what = String::new();
                if change > 0 {
                    // Heads are where most offsets are.
                    let reach = *rng.pick(&[64, 1024, usize::MAX]);
                    let at = rng.below(table.len().min(reach) / 2) * 2;
                    if rng.chance(20) {
                        what = format!("cut at {at}");
                        table.truncate(at);
                    } else if at + 2 <= table.len() {
                        let old = u16::from_be_bytes([table[at], table[at + 1]]);
                        let new = match rng.below(5) {
                            0 => rng.next() as u16,
                            1 => rng.below(12) as u16,
                            2 => old.wrapping_add(rng.below(5) as u16 * 2).wrapping_sub(4),
                            3 => table.len() as u16,
                            _ => 0xFFFF,
                        };
                        what = format!("{old} to {new} at {at}");
                        table[at..at + 2].copy_from_slice(&new.to_be_bytes());
                    }
                }
                let changed = font_of(tag, &table, maxp.as_bytes());
                let reads = oracle::Font::new(&changed, 0).unwrap().layout_tables()[which];
                // Classes are what HarfBuzz tells of this table.
                let has_any = which < 2 || table.get(4..6).is_some_and(|offset| offset != [0; 2]);
                let glyphs = maxp.as_bytes().get(4..6);
                let glyphs = glyphs.map_or(0, |n| u16::from_be_bytes([n[0], n[1]]));
                let is_read = is_sound(&table, glyphs as usize) && has_any;
                tried += 1;
                broken += !is_read as usize;
                // A changed number may stand for a format with glyphs of 24 bits, which only
                // HarfBuzz reads. It leaves out the table if that is broken, not that part alone.
                if is_read != reads && (change > 0 || path.ends_with(WIDE)) {
                    wide += 1;
                } else if is_read != reads {
                    wrong += 1;
                    if wrong <= 40 {
                        let name = face.rsplit('/').next().unwrap();
                        println!("{name} {which}, {what}: HarfBuzz {reads}, not {is_read}");
                    }
                }
            }
        }
    }
    println!("{tried} tables, {broken} broken, {wide} perhaps wide, {wrong} wrong");
    assert_eq!(wrong, 0);
    assert!(
        wide * 1000 <= tried,
        "{wide} of {tried} tables are read otherwise"
    );
}
