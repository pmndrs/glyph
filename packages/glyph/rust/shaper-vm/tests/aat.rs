//! Apple's layout tables: every font on this machine that has them, against HarfRust.
//!
//! The fonts belong to the system and are read where they are; on a machine without them the tests
//! that need them have nothing to do.

use pmndrs_glyph_shaper_vm::compiler::aat::{self, Action, Machine, Rewrite};
use read_fonts::tables::aat::{ExtendedStateTable, StateEntry};
use read_fonts::tables::{kerx, morx};
use read_fonts::types::{FixedSize, Tag};
use read_fonts::{FileRef, FontRef, TableProvider};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

fn collect(folder: &Path, files: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect(&path, files);
        } else if path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| ["ttf", "ttc", "otf", "dfont"].contains(&e.to_lowercase().as_str()))
        {
            files.push(path);
        }
    }
}

/// Font files of the system, or those listed in the file `AAT_FONTS` names.
fn files() -> Vec<PathBuf> {
    let mut files = Vec::new();
    if let Ok(list) = std::env::var("AAT_FONTS") {
        let list = std::fs::read_to_string(list).unwrap();
        files.extend(list.lines().map(PathBuf::from));
    } else {
        let folders = [
            "/System/Library/Fonts",
            "/Library/Fonts",
            "/System/Library/AssetsV2",
        ];
        folders
            .iter()
            .for_each(|f| collect(Path::new(f), &mut files));
    }
    files.sort();
    files
}

/// Runs a check on every font that `wants` picks, by its name and place in the file.
fn each_font(wants: impl Fn(&FontRef) -> bool, mut check: impl FnMut(&str, &FontRef)) -> usize {
    let mut count = 0;
    let mut seen = HashSet::new();
    for path in files() {
        let Ok(data) = std::fs::read(&path) else {
            continue;
        };
        let Ok(file) = FileRef::new(&data) else {
            continue;
        };
        for (at, font) in file.fonts().enumerate() {
            let Ok(font) = font else {
                continue;
            };
            if !wants(&font) {
                continue;
            }
            let file = path.file_name().unwrap().to_string_lossy();
            let head = font.head().map_or(0, |head| head.checksum_adjustment());
            if !seen.insert((file.to_string(), at, head)) {
                continue;
            }
            check(&format!("{file}#{at}"), &font);
            count += 1;
        }
    }
    count
}

fn has(font: &FontRef, tag: &[u8; 4]) -> bool {
    font.table_data(Tag::new(tag)).is_some()
}

/// Prints what the fonts here have, for the research log.
#[test]
#[ignore = "a report, not a check"]
fn survey() {
    let mut combos: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut kinds: BTreeMap<String, (usize, HashSet<String>)> = BTreeMap::new();
    let tables = [
        b"mort", b"morx", b"kerx", b"kern", b"GSUB", b"GPOS", b"trak", b"ankr", b"feat", b"STAT",
    ];
    let count = each_font(
        |_| true,
        |name, font| {
            let combo: Vec<_> = tables
                .iter()
                .filter(|tag| has(font, tag))
                .map(|tag| std::str::from_utf8(*tag).unwrap())
                .collect();
            combos
                .entry(combo.join(" "))
                .or_default()
                .push(name.to_string());
            let mut add = |what: String| {
                let entry = kinds.entry(what).or_default();
                entry.0 += 1;
                entry.1.insert(name.to_string());
            };
            for (c, chain) in font
                .morx()
                .iter()
                .flat_map(|t| t.chains().iter())
                .enumerate()
            {
                let Ok(chain) = chain else {
                    add("morx: bad chain".into());
                    continue;
                };
                if c > 0 {
                    add("morx: later chain".into());
                }
                for sub in chain.subtables().iter() {
                    match sub {
                        Ok(sub) => add(format!(
                            "morx type {} {}{}{}{}{}",
                            sub.coverage() & 255,
                            if sub.is_vertical() { "vertical " } else { "" },
                            if sub.is_all_directions() { "all " } else { "" },
                            if sub.is_backwards() { "backwards " } else { "" },
                            if sub.is_logical() { "logical " } else { "" },
                            if sub.kind().is_err() {
                                "UNREADABLE"
                            } else {
                                ""
                            },
                        )),
                        Err(_) => add("morx: bad subtable".into()),
                    }
                }
            }
            for sub in font.kerx().iter().flat_map(|t| t.subtables().iter()) {
                match sub {
                    Ok(sub) => add(format!(
                        "kerx format {} {}{}{}tuples {}{}",
                        sub.coverage() & 255,
                        if sub.is_vertical() { "vertical " } else { "" },
                        if sub.is_cross_stream() { "cross " } else { "" },
                        if sub.is_variable() { "variable " } else { "" },
                        sub.tuple_count(),
                        match sub.kind() {
                            Err(_) => " UNREADABLE".to_string(),
                            Ok(kerx::SubtableKind::Format4(t)) =>
                                format!(" actions {}", t.flags >> 30),
                            _ => String::new(),
                        }
                    )),
                    Err(_) => add("kerx: bad subtable".into()),
                }
            }
        },
    );
    println!("{count} fonts");
    for (combo, names) in combos {
        println!(
            "{:5} [{combo}] {}",
            names.len(),
            names[..names.len().min(4)].join(", ")
        );
    }
    for (kind, (subtables, fonts)) in kinds {
        let mut names: Vec<_> = fonts.iter().cloned().collect();
        names.sort();
        println!(
            "{subtables:6} in {:4} {kind}: {}",
            fonts.len(),
            names[..names.len().min(3)].join(", ")
        );
    }
}

/// HarfRust's test for whether text can be broken before the current glyph, clause by clause.
fn is_safe<T>(
    table: &ExtendedStateTable<T>,
    acts: &dyn Fn(&StateEntry<T>) -> bool,
    ends: u64,
    state: u16,
    class: u16,
    entry: &StateEntry<T>,
) -> bool
where
    T: FixedSize + bytemuck::AnyBitPattern,
{
    let advances = |entry: &StateEntry<T>| entry.flags & 0x4000 == 0;
    !acts(entry)
        && (state == 0
            || (!advances(entry) && entry.new_state == 0)
            || match table.entry(0, class) {
                Ok(start) => {
                    !acts(&start)
                        && (entry.new_state == start.new_state
                            && advances(entry) == advances(&start))
                }
                Err(_) => false,
            })
        && if state < 64 {
            ends & 1 << state != 0
        } else {
            match table.entry(state, 0) {
                Ok(end) => !acts(&end),
                Err(_) => false,
            }
        }
}

#[derive(Default, Debug)]
struct Walked {
    machines: usize,
    edges: usize,
    cuts: usize,
    /// Edges from the first state, and in the column of the end.
    from_start: usize,
    at_end: usize,
    late_states: usize,
    cells: usize,
    merged: usize,
}

/// Walks a table and the machine made of it side by side, over every state either can be in and
/// every glyph.
fn walk<T>(
    name: &str,
    table: &ExtendedStateTable<T>,
    acts: &dyn Fn(&StateEntry<T>) -> bool,
    machine: &Machine,
    walked: &mut Walked,
) where
    T: FixedSize + bytemuck::AnyBitPattern,
{
    let mut ends = 0u64;
    for state in 0..64 {
        if table.entry(state, 0).map_or(true, |entry| !acts(&entry)) {
            ends |= 1 << state;
        }
    }
    // One glyph for each pair of a class in the table and a column.
    let mut pairs = BTreeMap::new();
    for glyph in 0..=0xFFFFu16 {
        let class = table.class((glyph as u32).into()).unwrap_or(1);
        pairs.insert((class, machine.column(glyph)), glyph);
    }
    let mut met = HashSet::from([(0u16, 0usize)]);
    let mut queue = vec![(0u16, 0usize)];
    walked.machines += 1;
    walked.cells += machine.cells;
    walked.merged += machine.table.len() * machine.starts.len();
    while let Some((state, merged)) = queue.pop() {
        for (class, column) in std::iter::once((0, aat::END)).chain(pairs.keys().copied()) {
            let at_end = column == aat::END;
            let edge = machine.edge(merged, column);
            let Ok(entry) = table.entry(state, class) else {
                assert!(edge.halts, "{name}: state {state} class {class}");
                continue;
            };
            assert!(!edge.halts, "{name}: state {state} class {class}");
            walked.edges += 1;
            let inserts = edge.actions.iter().any(|a| matches!(a, Action::Insert(..)));
            if at_end {
                walked.at_end += 1;
                // The reference marks nothing there.
                assert!(!edge.cuts, "{name}: state {state} at the end");
            } else {
                let safe = is_safe(table, acts, ends, state, class, &entry);
                assert_eq!(edge.cuts, !safe, "{name}: state {state} class {class}");
                walked.cuts += edge.cuts as usize;
                walked.from_start += (state == 0) as usize;
                walked.late_states += (state >= 64) as usize;
            }
            if !at_end || inserts {
                assert_eq!(
                    edge.stays,
                    entry.flags & 0x4000 != 0,
                    "{name}: state {state}"
                );
                if met.insert((entry.new_state, edge.next)) {
                    queue.push((entry.new_state, edge.next));
                }
            }
        }
    }
}

/// The one bit an edge has for whether the text can be broken before its glyph says what the
/// reference works out from four entries, for every state that can be reached and every class, after
/// states and classes are merged as well.
#[test]
fn breaks_are_one_bit() {
    let mut walked = Walked::default();
    let fonts = each_font(
        |font| has(font, b"morx") || has(font, b"kerx"),
        |name, font| {
            let chains = aat::substitutions(font).unwrap_or_else(|e| panic!("{name}: {e}"));
            let made = chains.iter().flat_map(|c| &c.substitutions);
            let tables = font
                .morx()
                .into_iter()
                .flat_map(|t| t.chains().iter().flatten().collect::<Vec<_>>());
            let tables = tables.flat_map(|c| c.subtables().iter().flatten().collect::<Vec<_>>());
            let tables: Vec<_> = tables.filter_map(|s| s.kind().ok()).collect();
            assert_eq!(tables.len(), made.clone().count());
            for (kind, made) in tables.iter().zip(made) {
                let Rewrite::Machine(machine, _) = &made.rewrite else {
                    continue;
                };
                use morx::SubtableKind::*;
                match kind {
                    Rearrangement(t) => walk(name, t, &|e| e.flags & 15 != 0, machine, &mut walked),
                    Contextual(t) => {
                        let acts = |e: &StateEntry<morx::ContextualEntryData>| {
                            e.payload.mark_index.get() != 0xFFFF
                                || e.payload.current_index.get() != 0xFFFF
                        };
                        walk(name, &t.state_table, &acts, machine, &mut walked)
                    }
                    Ligature(t) => walk(
                        name,
                        &t.state_table,
                        &|e| e.flags & 0x2000 != 0,
                        machine,
                        &mut walked,
                    ),
                    Insertion(t) => {
                        let acts = |e: &StateEntry<morx::InsertionEntryData>| {
                            e.flags & (0x3E0 | 0x1F) != 0
                                && (e.payload.current_insert_index.get() != 0xFFFF
                                    || e.payload.marked_insert_index.get() != 0xFFFF)
                        };
                        walk(name, &t.state_table, &acts, machine, &mut walked)
                    }
                    NonContextual(_) => unreachable!(),
                }
            }
            let made = aat::placements(font).unwrap_or_else(|e| panic!("{name}: {e}"));
            let tables = font
                .kerx()
                .into_iter()
                .flat_map(|t| t.subtables().iter().flatten().collect::<Vec<_>>());
            let tables = tables
                .filter(|t| !t.is_variable())
                .filter_map(|t| t.kind().ok());
            let tables: Vec<_> = tables.collect();
            assert_eq!(tables.len(), made.len());
            for (kind, made) in tables.iter().zip(&made) {
                let aat::Kerning::Machine(machine) = &made.kerning else {
                    continue;
                };
                let table = match kind {
                    kerx::SubtableKind::Format1(t) => &t.state_table,
                    kerx::SubtableKind::Format4(t) => &t.state_table,
                    _ => unreachable!(),
                };
                walk(
                    name,
                    table,
                    &|e| e.payload.get() != 0xFFFF,
                    machine,
                    &mut walked,
                );
            }
        },
    );
    println!("{fonts} fonts: {walked:?}");
}
