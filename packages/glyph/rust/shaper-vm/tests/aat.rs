//! Apple's layout tables: every font on this machine that has them, against HarfBuzz.
//!
//! The fonts belong to the system and are read where they are; on a machine without them the tests
//! that need them have nothing to do.

mod support;

use pmndrs_glyph_harfbuzz_oracle as harfbuzz;
use pmndrs_glyph_shaper_vm::compiler::aat::{self, Action, Machine};
use pmndrs_glyph_shaper_vm::program;
use read_fonts::tables::aat::{ExtendedStateTable, StateEntry};
use read_fonts::tables::{kerx, morx};
use read_fonts::types::{FixedSize, GlyphId, Tag};
use read_fonts::{FileRef, FontRef, TableProvider};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use support::*;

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
fn each_font(
    wants: impl Fn(&FontRef) -> bool,
    mut check: impl FnMut(&str, &FontRef, &[u8], u32),
) -> usize {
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
            check(&format!("{file}#{at}"), &font, &data, at as u32);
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
        |name, font, _, _| {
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

/// HarfBuzz's test for whether text can be broken before the current glyph, clause by clause, except
/// that the parts have to remember the same too.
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
    // That it stays, that it marks a place, and that it marks the end or forgets.
    let does = |entry: &StateEntry<T>| entry.flags & 0xE000;
    !acts(entry)
        && (state == 0
            || (does(entry) == 0x4000 && entry.new_state == 0)
            || match table.entry(0, class) {
                Ok(start) => {
                    !acts(&start)
                        && (entry.new_state == start.new_state && does(entry) == does(&start))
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
                // Whether something is done there, for text cut where a feature's range ends.
                assert_eq!(edge.cuts, acts(&entry), "{name}: state {state} at the end");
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
        |name, font, _, _| {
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
                let machine = &made.rewrite;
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
                    NonContextual(_) => continue,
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

/// Prints how close fonts come to what the program does not express, for the research log.
#[test]
#[ignore = "a report, not a check"]
fn limits() {
    use aat::{At, Kerning};
    let mut found: BTreeMap<&str, (usize, usize, String)> = BTreeMap::new();
    each_font(
        |font| has(font, b"morx") || has(font, b"kerx"),
        |name, font, _, _| {
            let glyphs = font.maxp().unwrap().num_glyphs();
            let gdef = font.gdef().ok();
            let classes = gdef.as_ref().and_then(|t| t.glyph_class_def()?.ok());
            let class = |g: u16| {
                classes
                    .as_ref()
                    .map_or(0, |c| c.get(read_fonts::types::GlyphId::from(g)))
            };
            let mut say = |what: &'static str, size: usize| {
                let entry = found.entry(what).or_default();
                entry.0 += 1;
                if size >= entry.1 {
                    (entry.1, entry.2) = (size, name.to_string());
                }
            };
            let far = |g: &u16| *g >= glyphs && *g != aat::DELETED;
            let machine = |m: &Machine, say: &mut dyn FnMut(&'static str, usize)| {
                say("columns", m.starts.len());
                say("states", m.table.len());
                say("edges", m.edges.len());
                if m.class_of.keys().any(far) {
                    say("classes of glyphs that are not there", 0);
                }
                if m.maps.iter().flat_map(|m| m.values()).any(|g| far(g)) {
                    say("(maps to numbers that are no glyphs)", 0);
                }
                if m.sums.values().any(far) {
                    say("sums that are no glyphs", 0);
                }
                for (state, row) in m.table.iter().enumerate() {
                    for (column, edge) in row.iter().enumerate() {
                        for action in &m.edges[*edge].actions {
                            let Action::Insert(at, before, new) = action else {
                                continue;
                            };
                            if new.is_empty() {
                                continue;
                            }
                            let at_end = column == aat::END;
                            say(
                                if at_end {
                                    "insertions at the end"
                                } else {
                                    "insertions"
                                },
                                state,
                            );
                            if new.iter().any(far) {
                                say("inserts what is no glyph", 0);
                            }
                            if new.contains(&aat::DELETED) {
                                say("inserts a deleted glyph", 0);
                            }
                            if classes.is_none() {
                                continue;
                            }
                            if at_end {
                                say("insertions at the end with glyph classes", 0);
                            }
                            if *before || at_end {
                                let last = class(*new.last().unwrap());
                                let differs =
                                    (0..glyphs).any(|g| m.column(g) == column && class(g) != last);
                                if *at == At::Mark || differs {
                                    say("insertions before with another class", 0);
                                }
                            }
                        }
                    }
                }
            };
            for sub in aat::substitutions(font)
                .unwrap()
                .iter()
                .flat_map(|c| &c.substitutions)
            {
                machine(&sub.rewrite, &mut say);
            }
            for place in aat::placements(font).unwrap() {
                match &place.kerning {
                    Kerning::Machine(m) => machine(m, &mut say),
                    Kerning::Pairs(p) => {
                        say("kerning cells", p.cells.len() * p.columns.len());
                        if p.cells.iter().flatten().any(|v| i16::try_from(*v).is_err()) {
                            say("long kerning", 0);
                        }
                    }
                }
            }
        },
    );
    for (what, (count, most, name)) in found {
        println!("{count:7} {what}: at most {most}, {name}");
    }
}

/// Sentences by script and direction, of the first article of the Universal Declaration of Human
/// Rights and things people type.
#[rustfmt::skip]
const SENTENCES: &[(&[u8; 4], u8, &str)] = &[
    (b"Latn", 0, "All human beings are born free and equal in dignity and rights. They are endowed with reason and conscience and should act towards one another in a spirit of brotherhood."),
    (b"Latn", 0, "Office affluent fjord, 1/2 and 3/4 of 1234567890; \u{201C}AVATAR Wave To Type\u{201D} -- 10:30 (A) [b] {c}"),
    (b"Latn", 0, "Tất cả mọi người sinh ra đều được tự do và bình đẳng về nhân phẩm và quyền. e\u{301}a\u{308}\u{304}o\u{31B}\u{323}"),
    (b"Latn", 0, "Zażółć gęślą jaźń. Þórður Ægir. Straße, l·l, ĳ, ŉ. The quick brown fox jumps over the lazy dog."),
    (b"Grek", 0, "Όλοι οι άνθρωποι γεννιούνται ελεύθεροι και ίσοι στην αξιοπρέπεια και τα δικαιώματα. ᾅ ᾯ"),
    (b"Cyrl", 0, "Все люди рождаются свободными и равными в своем достоинстве и правах. Ђорђе, Їжак, и\u{306}"),
    (b"Arab", 1, "يولد جميع الناس أحرارًا متساوين في الكرامة والحقوق. وقد وهبوا عقلًا وضميرًا وعليهم أن يعامل بعضهم بعضًا بروح الإخاء."),
    (b"Arab", 1, "بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ ١٢٣٤ لا إله إلا الله محمد"),
    (b"Arab", 1, "تمام انسان آزاد اور حقوق و عزت کے اعتبار سے برابر پیدا ہوئے ہیں۔ پښتو ژبه ڳالھ"),
    (b"Hebr", 1, "כל בני האדם נולדו בני חורין ושווים בערכם ובזכויותיהם. בְּרֵאשִׁית בָּרָא אֱלֹהִים"),
    (b"Syrc", 1, "ܟܠ ܒܪܢܫܐ ܒܪܝܠܗ ܚܐܪܐ ܘܒܪܒܪ ܓܘ ܐܝܩܪܐ ܘܙܕܩܐ"),
    (b"Nkoo", 1, "ߡߐ߱ ߓߍ߯ ߘߏ߲߬ ߠߊ߫ ߟߊߝߎ߬ߣߍ߲߫ ߠߋ߬"),
    (b"Deva", 0, "सभी मनुष्यों को गौरव और अधिकारों के मामले में जन्मजात स्वतन्त्रता और समानता प्राप्त है। क्षत्रिय र्कि श्री द्ध्र्य"),
    (b"Beng", 0, "সমস্ত মানুষ স্বাধীনভাবে সমান মর্যাদা এবং অধিকার নিয়ে জন্মগ্রহণ করে। ক্ষ জ্ঞ র্কো ৎ"),
    (b"Guru", 0, "ਸਾਰਾ ਮਨੁੱਖੀ ਪਰਿਵਾਰ ਆਪਣੀ ਮਹਿਮਾ, ਸ਼ਾਨ ਅਤੇ ਹੱਕਾਂ ਦੇ ਪੱਖੋਂ ਜਨਮ ਤੋਂ ਹੀ ਆਜ਼ਾਦ ਹੈ। ਪ੍ਰ ਸ੍ਵ"),
    (b"Gujr", 0, "પ્રતિષ્ઠા અને અધિકારોની દૃષ્ટિએ સર્વ માનવો જન્મથી સ્વતંત્ર અને સમાન હોય છે. ક્ષ ર્કિ શ્રી"),
    (b"Orya", 0, "ସମସ୍ତ ମନୁଷ୍ୟ ଜନ୍ମକାଳରୁ ସ୍ୱାଧୀନ ଏବଂ ମର୍ଯ୍ୟାଦା ଓ ଅଧିକାରରେ ସମାନ। କ୍ଷ"),
    (b"Taml", 0, "மனிதப் பிறிவியினர் சகலரும் சுதந்திரமாகவே பிறக்கின்றனர்; அவர்கள் மதிப்பிலும் உரிமைகளிலும் சமமானவர்கள். ஸ்ரீ க்ஷ கொ"),
    (b"Telu", 0, "ప్రతిపత్తిస్వత్వముల విషయమున మానవులెల్లరును జన్మతః స్వతంత్రులును సమానులును నగుదురు. క్ష్మి"),
    (b"Knda", 0, "ಎಲ್ಲಾ ಮಾನವರೂ ಸ್ವತಂತ್ರರಾಗಿಯೇ ಜನಿಸಿದ್ದಾರೆ. ಹಾಗೂ ಘನತೆ ಮತ್ತು ಹಕ್ಕುಗಳಲ್ಲಿ ಸಮಾನರಾಗಿದ್ದಾರೆ. ರ್ಕ ಕ್ಷೋ"),
    (b"Mlym", 0, "മനുഷ്യരെല്ലാവരും തുല്യാവകാശങ്ങളോടും അന്തസ്സോടും സ്വാതന്ത്ര്യത്തോടുംകൂടി ജനിച്ചിട്ടുള്ളവരാണ്. ക്രൊ ൎ"),
    (b"Sinh", 0, "සියලු මනුෂ්‍යයෝ නිදහස්ව උපත ලබා ඇත. ගරුත්වයෙන් හා අයිතිවාසිකම්වලින් සමාන වෙති. ශ්‍රී ක්ෂ"),
    (b"Thai", 0, "มนุษย์ทั้งปวงเกิดมามีอิสระและเสมอภาคกันในเกียรติศักดิ์และสิทธิ น้ำ ปู่ ฐุ ญู"),
    (b"Laoo", 0, "ມະນຸດທຸກຄົນເກີດມາມີກຽດສັກສີ ສິດທິ ເສລີພາບ ແລະ ຄວາມສະເໝີພາບເທົ່າທຽມກັນ. ນ້ຳ"),
    (b"Khmr", 0, "មនុស្សទាំងអស់កើតមកមានសេរីភាព និងភាពស្មើៗគ្នាក្នុងសិទ្ធិ និងសេចក្ដីថ្លៃថ្នូរ។ ស្ត្រី ប៊ី"),
    (b"Mymr", 0, "လူတိုင်းသည် တူညီလွတ်လပ်သော ဂုဏ်သိက္ခာဖြင့်လည်းကောင်း၊ တူညီလွတ်လပ်သော အခွင့်အရေးများဖြင့်လည်းကောင်း မွေးဖွားလာသူများဖြစ်သည်။ ကြွေး"),
    (b"Tibt", 0, "འགྲོ་བ་མིའི་རིགས་རྒྱུད་ཡོངས་ལ་སྐྱེས་ཙམ་ཉིད་ནས་ཆེ་མཐོངས་དང༌། ཐོབ་ཐངགི་རང་དབང་འདྲ་མཉམ་དུ་ཡོད་ལ། ཧཱུྃ"),
    (b"Mong", 0, "ᠬᠦᠮᠦᠨ ᠪᠦᠷ ᠲᠥᠷᠥᠵᠦ ᠮᠡᠨᠳᠡᠯᠡᠬᠦ ᠡᠷᠬᠡ ᠴᠢᠯᠥᠭᠡ ᠲᠡᠢ᠂ ᠠᠳᠠᠯᠢᠬᠠᠨ"),
    (b"Ethi", 0, "የሰው ልጅ ሁሉ ሲወለድ ነጻና በክብርና በመብትም እኩልነት ያለው ነው።"),
    (b"Armn", 0, "Բոլոր մարդիկ ծնվում են ազատ ու հավասար իրենց արժանապատվությամբ ու իրավունքներով։ մն մե մի վն մխ"),
    (b"Geor", 0, "ყველა ადამიანი იბადება თავისუფალი და თანასწორი თავისი ღირსებითა და უფლებებით."),
    (b"Hani", 0, "人人生而自由，在尊严和权利上一律平等。他们赋有理性和良心，並應以兄弟關係的精神相對待。（一）「二」……"),
    (b"Hira", 0, "すべての人間は、生まれながらにして自由であり、かつ、尊厳と権利とについて平等である。「ー」ッ、が\u{3099}か\u{3099}"),
    (b"Kana", 0, "スベテノ人間ハ、生マレナガラニシテ自由デアリ、ヴ、㌔、１２３ＡＢＣ、ｱｲｳｶﾞ、ト\u{309A}"),
    (b"Hang", 0, "모든 인간은 태어날 때부터 자유로우며 그 존엄과 권리에 있어 동등하다. \u{1112}\u{1161}\u{11AB}\u{1100}\u{1173}\u{11AF}"),
    (b"Zyyy", 0, "👨\u{200D}👩\u{200D}👧\u{200D}👦 👍🏽 🇫🇷🇯🇵🇺 1\u{FE0F}\u{20E3} ❤\u{FE0F}\u{200D}🔥 🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F} 🧑🏿\u{200D}🤝\u{200D}🧑🏻 ☺\u{FE0E} 😀"),
    (b"Zyyy", 0, "\u{2211}(x\u{2081}+x\u{2082})=\u{222B}\u{221A}\u{3C0} \u{2192} \u{2264} \u{2260} 12\u{2044}345 \u{2460}\u{24EA} \u{A9}\u{2122}"),
];

/// The sentences a font has the letters of, in every direction and cluster level.
fn sentences(inventory: &Inventory) -> Vec<Request> {
    let mut all = Vec::new();
    for (script, direction, text) in SENTENCES {
        let has = inventory.scripts.iter().any(|s| s.0 == **script);
        if !has && *script != b"Zyyy" {
            continue;
        }
        for level in 0..4 {
            for direction in [*direction, 1 - *direction, 2, 3] {
                let mut request = Request::new(text, direction, script);
                request.level = level;
                all.push(request);
            }
        }
    }
    all
}

thread_local!(static RUN: std::cell::RefCell<program::Run> = Default::default());

/// What does not count as a difference, with how often each came up.
type Notes = Mutex<BTreeMap<&'static str, usize>>;

fn reference_request(r: &Request) -> harfbuzz::Request {
    let mut request = harfbuzz::Request::new("", r.direction, r.script);
    request.text = r.text.clone();
    request.item = r.item.clone();
    request.language = r.language.map(language_of);
    let features = r.features.iter();
    let features = features.map(|f| harfbuzz::Feature::ranged(f.0, f.1, f.2, f.3));
    request.features = features.collect();
    request.level = r.level;
    request.flags = r.flags;
    request
}

/// HarfBuzz's result, with those flags of ours that may differ from its own.
fn expected(font: &harfbuzz::Font, r: &Request, actual: &Shaped, notes: &Notes) -> Shaped {
    let request = &reference_request(r);
    let note = |what| {
        let mut notes = notes.lock().unwrap();
        let count = notes.entry(what).or_default();
        *count += 1;
        if *count <= number("NOTES", 0) as usize {
            let flags: Vec<_> = font.shape(request).iter().map(|g| g.flags).collect();
            println!("{what}: {r:?}\n{:#?}{flags:?}", Rows(&actual.glyphs));
        }
    };
    // It leaves out some dotted circles by mistake.
    let whole = font.shape(request);
    let ours = actual.glyphs.iter().map(|g| harfbuzz::Glyph {
        id: g.id,
        cluster: g.cluster,
        flags: g.flags,
        advance: g.advance,
        offset: g.offset,
    });
    let ours: Vec<_> = ours.collect();
    let circled = harfbuzz::unwrapped(request, &whole, &ours, |r| {
        font.try_shape(r).unwrap_or_default()
    });
    if circled.is_some() {
        note("circles left out");
    }
    let glyphs = circled.map_or(whole, |c| c.0);
    let glyphs = glyphs.into_iter().enumerate().map(|(i, g)| {
        let mut flags = g.flags;
        if let Some(ours) = actual.glyphs.get(i) {
            // It has no other flags.
            flags |= ours.flags & !3;
            for (bit, more) in [(1, "more unsafe to break"), (2, "more unsafe to concat")] {
                if ours.flags & !flags & bit != 0 {
                    note(more);
                    flags |= bit;
                }
            }
        }
        Glyph {
            id: g.id,
            cluster: g.cluster,
            flags,
            advance: g.advance,
            offset: g.offset,
        }
    });
    Shaped {
        glyphs: glyphs.collect(),
        kern_flagged: actual.kern_flagged,
        skipped: None,
    }
}

/// Compares the program with HarfBuzz on a font with Apple's tables: sentences, then seeded
/// requests.
fn compare(
    data: &[u8],
    index: u32,
    font: &FontRef,
    [seed, cases]: [u64; 2],
    notes: &Notes,
) -> Result<Tally, String> {
    let bytes = pmndrs_glyph_shaper_vm::compiler::program::compile(font, PROGRAM_OPTIONS);
    let bytes = bytes.map_err(|e| e.to_string())?;
    let compiled = program::Program::new(&bytes).map_err(|e| e.to_string())?;
    let reference = harfbuzz::Font::new(data, index)?;
    let mut inventory = Inventory::new(font).with_absent();
    inventory.vertical = true;
    let choices = aat::choices(font).into_iter().map(|choice| choice.tag);
    inventory.features.extend(choices.collect::<HashSet<_>>());
    inventory.features.sort();
    inventory.features.dedup();
    let chains = aat::substitutions(font).map_err(|e| e.to_string())?;
    let languages = aat::languages(font, &chains);
    let names: Vec<_> = languages.into_iter().filter_map(|l| l.0).collect();
    let known = language_names().filter(|known| names.iter().any(|name| known.0.starts_with(name)));
    let tags = known.flat_map(|known| known.1);
    let tags = tags.map(|tag| Tag::new_checked(tag.as_bytes()).unwrap());
    inventory.languages.extend(tags);
    let sentences = sentences(&inventory);
    let sides = Sides {
        font,
        compiled,
        reference,
        maps_end: font.cmap().unwrap().map_codepoint(0xFFFFu32) == Some(GlyphId::new(0xFFFF)),
    };
    let mut machines = chains.iter().flat_map(|chain| &chain.substitutions);
    let starts_anywhere = machines.any(|m| m.rewrite.starts[m.rewrite.outside as usize]);
    run(&inventory, seed, cases as usize, &sentences, |r, _, gap| {
        let (mut expected, actual) = sides.shape(r, gap, notes);
        if difference(&expected, &actual).is_some() {
            let why = if starts_anywhere {
                LEFT_OUT
            } else if sides.reference.is_turned(&reference_request(r))
                && is_same_but_for_the_first(&expected, &actual)
            {
                BEGINS
            } else if difference(&expected, &actual) == Some("unsafe to concat") {
                LACKING
            } else {
                return (expected, actual);
            };
            *notes.lock().unwrap().entry(why).or_default() += 1;
            expected.glyphs.clone_from(&actual.glyphs);
        }
        (expected, actual)
    })
}

/// HarfBuzz leaves a machine out when the text has none of the glyphs listed to start it, though
/// glyphs without a class can: https://github.com/harfbuzz/harfbuzz/issues/7031
const LEFT_OUT: &str = "machines left out that glyphs without a class start";
/// Text turned to its script's direction whose first character is a sign. HarfBuzz 15.2.0 takes it
/// for a part of what is before: https://github.com/harfbuzz/harfbuzz/pull/7022
const BEGINS: &str = "corrected after 15.2.0: a sign that begins turned text";

/// A known gap: SFIndia.ttc #3 has one such text, which `shaper-vm-reference-defects.md` names.
const LACKING: &str = "unsafe to concatenate is not said";

/// Whether only advances and flags differ, and those at the start of the text alone.
fn is_same_but_for_the_first(expected: &Shaped, actual: &Shaped) -> bool {
    let first = actual.glyphs.iter().map(|g| g.cluster).min();
    expected.glyphs.len() == actual.glyphs.len()
        && expected.glyphs.iter().zip(&actual.glyphs).all(|(e, a)| {
            (e.id, e.cluster, e.offset) == (a.id, a.cluster, a.offset)
                && (Some(a.cluster) == first || (e.advance, e.flags) == (a.advance, a.flags))
        })
}

/// Why a case with U+FFFF is left out, in a font that maps it to no glyph.
const LOST: &str = "maps to no glyph";
/// What begins the reason of a case that should have been shaped.
const WRONGLY: &str = "wrongly: ";

struct Sides<'a> {
    font: &'a FontRef<'a>,
    compiled: program::Program,
    reference: harfbuzz::Font<'a>,
    /// Whether the font maps what is no character to no glyph.
    maps_end: bool,
}

impl Sides<'_> {
    /// What HarfBuzz expects, and what the program makes.
    fn shape(&self, r: &Request, gap: usize, notes: &Notes) -> (Shaped, Shaped) {
        let Self {
            font,
            compiled,
            reference,
            maps_end,
        } = self;
        let plan = program_plan(compiled, r);
        // HarfBuzz gives such a glyph back. No font has it.
        let is_lost = *maps_end && r.text.contains(&0xFFFF);
        let Some(plan) = plan.filter(|_| !is_lost) else {
            let why = if is_lost {
                LOST.to_string()
            } else {
                refusal_of(font, r).unwrap_or_else(|why| format!("{WRONGLY}{why}"))
            };
            let nothing = || Shaped {
                glyphs: Vec::new(),
                kern_flagged: None,
                skipped: Some(why.clone()),
            };
            return (nothing(), nothing());
        };
        RUN.with_borrow_mut(|run| {
            let done = program::shape(compiled, &plan, &program_text(r, &ranges(r), gap), run);
            // What the reference has when it gives up is no answer. A machine that never goes on
            // ends without an error there once it has done enough, and never does here.
            let given_up = |is: bool| Shaped {
                glyphs: Vec::new(),
                kern_flagged: Some(is),
                skipped: None,
            };
            let whole = reference.try_shape(&reference_request(r));
            if done.is_err() || whole.is_none() {
                let why = match (whole.is_some(), done.is_ok()) {
                    (true, _) => GAVE_UP,
                    (_, true) => "only the reference gave up",
                    _ => "without end",
                };
                *notes.lock().unwrap().entry(why).or_default() += 1;
                return (given_up(false), given_up(whole.is_some()));
            }
            let actual = program_shaped(run);
            (expected(reference, r, &actual, notes), actual)
        })
    }
}

/// `AAT_ONLY` picks fonts by a part of their file's name.
#[test]
fn fonts_match() {
    let only = std::env::var("AAT_ONLY").unwrap_or_default();
    let seed = number("GLYPH_VM_SEED", 1);
    let cases = number("GLYPH_VM_CASES", 1000);
    let notes = Notes::default();
    let (mut total, mut wrong, mut refused) = (Tally::default(), 0, BTreeMap::new());
    let fonts = each_font(
        |font| {
            [b"mort", b"morx", b"kerx", b"trak"]
                .iter()
                .any(|tag| has(font, tag))
        },
        |name, font, data, index| {
            if !name.contains(&only) {
                return;
            }
            match compare(data, index, font, [seed, cases], &notes) {
                Ok(tally) => {
                    if let Some(first) = &tally.first {
                        wrong += 1;
                        println!(
                            "{name}: {} of {}, {:?}",
                            tally.mismatches(),
                            tally.cases,
                            tally.classes
                        );
                        if wrong <= number("GLYPH_VM_SHOW", 1) {
                            println!("{first}");
                        }
                    }
                    total.merge(tally);
                }
                Err(reason) => refused
                    .entry(reason)
                    .or_insert_with(Vec::new)
                    .push(name.to_string()),
            }
        },
    );
    for (reason, names) in &refused {
        println!(
            "REFUSED {reason}: {} fonts, {:?}",
            names.len(),
            &names[..names.len().min(4)]
        );
    }
    println!(
        "{fonts} fonts, {} cases, {} glyphs, {wrong} fonts differ: {:?}",
        total.cases, total.glyphs, total.classes
    );
    println!("{:?}", notes.lock().unwrap());
    let mut is_whole = true;
    for (name, side) in ["across", "down"].iter().zip(&total.sides) {
        let skipped: usize = side.skipped.values().sum();
        println!(
            "{name}: {} cases, differ {:?}, skipped {skipped} {:?}",
            side.cases, side.classes, side.skipped
        );
        let is_known = |why: &String| !why.starts_with(WRONGLY);
        is_whole &= side.cases > skipped
            && skipped * 100 <= side.cases
            && side.skipped.keys().all(is_known);
    }
    assert!(is_whole, "too much was not compared");
    let lacking = notes.lock().unwrap().get(LACKING).copied();
    assert!(lacking.unwrap_or(0) <= 1, "{LACKING}: {lacking:?}");
    assert!(wrong == 0 && refused.is_empty());
}

/// Every character between letters: what Unicode says of it is the program's own data. Any font
/// will do.
#[test]
fn characters_match() {
    let path = repository("benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
    let data = std::fs::read(path).unwrap();
    let font = FontRef::new(&data).unwrap();
    let compiled = load_program(&font).unwrap();
    let reference = harfbuzz::Font::new(&data, 0).unwrap();
    let notes = Notes::default();
    // Runs of characters that differ in one way.
    let mut wrong: Vec<(u32, u32, &str)> = Vec::new();
    for c in (0..=0x10FFFF).filter_map(char::from_u32) {
        let r = Request::new(&format!("a{c}b"), 0, b"Latn");
        let plan = program_plan(&compiled, &r).unwrap();
        let what = RUN.with_borrow_mut(|run| {
            program::shape(&compiled, &plan, &program_text(&r, &[], 0), run).unwrap();
            let actual = program_shaped(run);
            difference(&expected(&reference, &r, &actual, &notes), &actual)
        });
        let Some(what) = what else { continue };
        match wrong.last_mut() {
            Some(last) if last.1 + 1 == c as u32 && last.2 == what => last.1 += 1,
            _ => wrong.push((c as u32, c as u32, what)),
        }
    }
    for (first, last, what) in &wrong {
        println!("{first:X}..={last:X} {what}");
    }
    assert!(wrong.is_empty());
}

const GAVE_UP: &str = "only the program gave up";

/// Tables made up at random, `GLYPH_VM_CASES` fonts of them from `GLYPH_VM_SEED` on.
/// The glyphs of a font that are drawn and that no character stands for.
fn without_character(font: &FontRef) -> Vec<u16> {
    let charmap = font.cmap().unwrap();
    let of = |c: u32| Some(charmap.map_codepoint(c)?.to_u32());
    let mapped: HashSet<u32> = (0..0x110000).filter_map(of).collect();
    let (loca, glyf) = (font.loca(None).unwrap(), font.glyf().unwrap());
    let unmapped = (1..font.maxp().unwrap().num_glyphs() as u32).filter(|g| !mapped.contains(g));
    let drawn = unmapped.filter(|g| loca.get_glyf((*g).into(), &glyf).unwrap().is_some());
    drawn.map(|g| g as u16).collect()
}

/// Tables that make all glyphs 2000 units high, starting 100 units below the origin. Without any,
/// vertical text is centered by the boxes of glyphs, and a program has all of those.
fn upright(font: &FontRef) -> [([u8; 4], Vec<u8>); 2] {
    let mut head = vec![0; 36];
    (head[1], head[35]) = (1, 1);
    let mut heights = vec![7, 208];
    heights.extend([0, 100].repeat(font.maxp().unwrap().num_glyphs() as usize));
    [(*b"vhea", head), (*b"vmtx", heights)]
}

/// A letter is deleted and then stands for another glyph, until deleted glyphs go. Marks are placed
/// on that only where the text starts, since they look past hidden glyphs for another.
#[test]
fn a_mark_is_placed_on_what_a_deleted_glyph_became() {
    let path = repository("benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
    let data = std::fs::read(path).unwrap();
    let base = FontRef::new(&data).unwrap();
    // No character is this letter with an accent.
    let b = base.cmap().unwrap().map_codepoint('b').unwrap().to_u32() as u16;
    let two = |v: &[u16]| -> Vec<u8> { v.iter().flat_map(|v| v.to_be_bytes()).collect() };
    let four = |v: &[u32]| -> Vec<u8> { v.iter().flat_map(|v| v.to_be_bytes()).collect() };
    let subtable = |kind: u32, body: Vec<u8>| {
        assert_eq!(body.len() % 4, 0);
        [four(&[body.len() as u32 + 12, kind, 1]), body].concat()
    };
    let deletes = subtable(4, two(&[8, b, 1, 0xFFFF]));
    let upright = upright(&base);
    let mut heights = HashSet::new();
    for whole in without_character(&base) {
        let parts = [
            two(&[8, b, 1, 1]),
            // The class of deleted glyphs, 2, remembers them and adds them up.
            two(&[[0, 0, 1, 0], [0, 0, 1, 0]].concat()),
            two(&[[0, 0, 0], [0, 0xA000, 0]].concat()),
            // Only a deleted glyph has a number, the first.
            four(&[1 << 31 | 0xFFFF_u32.wrapping_neg() & 0x3FFF_FFFF]),
            two(&[0, 0]),
            two(&[whole, 0]),
        ];
        let mut place = 28;
        let mut body = four(&[4]);
        for part in &parts {
            body.extend(four(&[place]));
            place += part.len() as u32;
        }
        let machine = subtable(2, [body, parts.concat()].concat());
        let length = 16 + deletes.len() + machine.len();
        let head = four(&[2 << 16, 1, 1, length as u32, 0, 2]);
        let table = [&head, &deletes[..], &machine].concat();
        let changes = [
            (*b"GSUB", &[][..]),
            (*b"GPOS", &[]),
            (*b"kern", &[]),
            (*b"morx", &table),
            (*b"vhea", &upright[0].1),
            (*b"vmtx", &upright[1].1),
        ];
        let made = with_tables(&base, &changes);
        let font = FontRef::new(&made).unwrap();
        let bytes = pmndrs_glyph_shaper_vm::compiler::program::compile(&font, PROGRAM_OPTIONS);
        let sides = Sides {
            font: &base,
            compiled: program::Program::new(&bytes.unwrap()).unwrap(),
            reference: harfbuzz::Font::new(&made, 0).unwrap(),
            maps_end: false,
        };
        let r = Request::new("b\u{301}", 0, b"Latn");
        let (expected, actual) = sides.shape(&r, 0, &Notes::default());
        assert_eq!(expected.glyphs.len(), 1);
        assert_eq!(difference(&expected, &actual), None, "glyph {whole}");
        // Along the line it is the advance that counts, and not the box.
        heights.insert(actual.glyphs[0].offset.1);
        if heights.len() == 4 {
            return;
        }
    }
    panic!("the mark does not follow the glyph: {heights:?}");
}

/// A ligature of as many letters as a machine remembers, and of one more, which has no meaning: the
/// place of the last is where that of the first was.
#[test]
fn a_ligature_is_no_longer_than_what_is_remembered() {
    let path = repository("benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
    let data = std::fs::read(path).unwrap();
    let base = FontRef::new(&data).unwrap();
    let [a, b] = ['a', 'b'].map(|c| base.cmap().unwrap().map_codepoint(c).unwrap().to_u32() as u16);
    let two = |v: &[u16]| -> Vec<u8> { v.iter().flat_map(|v| v.to_be_bytes()).collect() };
    let four = |v: &[u32]| -> Vec<u8> { v.iter().flat_map(|v| v.to_be_bytes()).collect() };
    let mut lists = 0;
    for count in [64, 65] {
        let mut terms = vec![(a as u32).wrapping_neg() & 0x3FFF_FFFF; count];
        terms[count - 1] |= 1 << 31;
        let parts = [
            // Both letters are remembered, and the second adds all up.
            two(&[&[6, 4, 2, 0, 0, 0, a, 4, b, 5][..], &[0xFFFF; 2]].concat()),
            two(&[[0, 0, 0, 0, 1, 2], [0, 0, 0, 0, 1, 2]].concat()),
            two(&[&[0, 0, 0, 0, 0x8000, 0, 0, 0xA000, 0][..], &[0]].concat()),
            four(&terms),
            vec![0; (b - a + 1) as usize * 2 + (b - a + 1) as usize % 2 * 2],
            two(&[b + 1, 0]),
        ];
        let mut place = 28;
        let mut body = four(&[6]);
        for part in &parts {
            body.extend(four(&[place]));
            place += part.len() as u32;
        }
        body.extend(parts.concat());
        let head = [2 << 16, 1, 1, body.len() as u32 + 28, 0, 1];
        let table = [four(&head), four(&[body.len() as u32 + 12, 2, 1]), body];
        let table = table.concat();
        let changes = [
            (*b"GSUB", &[][..]),
            (*b"GPOS", &[]),
            (*b"kern", &[]),
            (*b"morx", &table),
        ];
        let made = with_tables(&base, &changes);
        let font = FontRef::new(&made).unwrap();
        let bytes = pmndrs_glyph_shaper_vm::compiler::program::compile(&font, PROGRAM_OPTIONS);
        if count > 64 {
            assert!(bytes.is_err());
            continue;
        }
        let bytes = bytes.unwrap();
        // The program with one more term, by its bytes.
        for at in 0..bytes.len() - 65 {
            let is_list =
                bytes[at] == 64 && bytes[at + 1..at + 64].iter().all(|b| *b == bytes[at + 1]);
            if is_list && bytes[at + 64] != bytes[at + 1] {
                let mut longer = bytes.clone();
                longer[at] = 65;
                longer.insert(at + 1, bytes[at + 1]);
                assert!(program::Program::new(&longer).is_err(), "byte {at}");
                lists += 1;
            }
        }
        let sides = Sides {
            font: &base,
            compiled: program::Program::new(&bytes).unwrap(),
            reference: harfbuzz::Font::new(&made, 0).unwrap(),
            maps_end: false,
        };
        let r = Request::new(&("a".repeat(count - 1) + "b"), 0, b"Latn");
        let (expected, actual) = sides.shape(&r, 0, &Notes::default());
        assert_eq!(expected.glyphs.len(), 1);
        assert_eq!(difference(&expected, &actual), None);
    }
    assert_eq!(lists, 1);
}

/// The first place a text can be cut, by what its glyphs say, where the parts are not the whole.
/// Clusters have to be in order.
fn wrong_break(font: &program::Program, r: &Request, whole: &Shaped) -> Option<(u32, Vec<Glyph>)> {
    if r.level > 1 {
        return None;
    }
    let plan = program_plan(font, r)?;
    let part = |item: std::ops::Range<usize>| {
        let mut r = r.clone();
        r.item = item;
        let mut run = program::Run::default();
        program::shape(font, &plan, &program_text(&r, &ranges(&r), 0), &mut run).ok()?;
        Some(program_shaped(&run).glyphs)
    };
    let mut places: Vec<_> = whole.glyphs.iter().map(|g| g.cluster).collect();
    places.sort_unstable();
    places.dedup();
    let is_free = |at: &u32| {
        let mut there = whole.glyphs.iter().filter(|g| g.cluster == *at);
        *at as usize > r.item.start && there.all(|g| g.flags & 1 == 0)
    };
    places.into_iter().filter(is_free).find_map(|at| {
        let parts = [r.item.start..at as usize, at as usize..r.item.end].map(part);
        let [Some(mut first), Some(mut last)] = parts else {
            return None;
        };
        if r.direction & 1 != 0 {
            std::mem::swap(&mut first, &mut last);
        }
        first.extend(last);
        let what = |g: &Glyph| (g.id, g.cluster, g.advance, g.offset);
        let is_same = first.iter().map(what).eq(whole.glyphs.iter().map(what));
        (!is_same).then_some((at, first))
    })
}

/// What a machine of the older kerning remembers reaches past the glyph an action is at. Entries are
/// the next state and flags by state and class: the end, none, deleted, a line's end, and `letters`.
#[test]
fn older_kerning_says_where_its_places_reach() {
    const PUSH: u16 = 0x8000;
    const ALONG: (u16, i16) = (1, -200);
    let path = repository("benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
    let data = std::fs::read(path).unwrap();
    let base = FontRef::new(&data).unwrap();
    // How it moves glyphs, and by how much.
    let machine = |way: (u16, i16), letters: &[(char, u16)], states: &[&[(u16, u16)]]| {
        let glyph = |c: char| base.cmap().unwrap().map_codepoint(c).unwrap().to_u32() as u16;
        let of: BTreeMap<u16, u16> = letters.iter().map(|(c, of)| (glyph(*c), *of)).collect();
        let (first, last) = (*of.keys().next().unwrap(), *of.keys().last().unwrap());
        let width = states[0].len() as u16;
        let count = last - first + 1;
        let array_at = (14 + count).next_multiple_of(2);
        let entries_at = (array_at + width * states.len() as u16).next_multiple_of(2);
        let cells = states.concat();
        let distances = entries_at + 4 * cells.len() as u16;
        let two = |v: &[u16]| -> Vec<u8> { v.iter().flat_map(|v| v.to_be_bytes()).collect() };
        let mut body = two(&[width, 10, array_at, entries_at, distances, first, count]);
        body.extend((first..=last).map(|g| of.get(&g).copied().unwrap_or(1) as u8));
        body.resize(array_at as usize, 0);
        body.extend((0..cells.len()).map(|cell| cell as u8));
        body.resize(entries_at as usize, 0);
        for (next, flags) in cells {
            let list = if flags & 1 != 0 { distances } else { 0 };
            body.extend(two(&[array_at + next * width, flags & 0xC000 | list]));
        }
        body.extend(two(&[way.1 as u16 | 1]));
        body.resize(body.len().next_multiple_of(4), 0);
        [two(&[0, body.len() as u16 + 8, way.0, 0]), body].concat()
    };
    let font_placing = |gpos: &[u8], machines: &[Vec<u8>]| {
        let head = [0, 1, 0, 0, 0, 0, 0, machines.len() as u8];
        let table = [&head[..], &machines.concat()].concat();
        let made = with_tables(
            &base,
            &[(*b"GPOS", gpos), (*b"GSUB", &[]), (*b"kern", &table)],
        );
        let font = FontRef::new(&made).unwrap();
        let bytes = pmndrs_glyph_shaper_vm::compiler::program::compile(&font, PROGRAM_OPTIONS);
        (made, bytes.unwrap())
    };
    let font_with = |machines: &[Vec<u8>]| font_placing(&[], machines);
    let holds_in = |direction, what: &str, (made, bytes): (Vec<u8>, Vec<u8>), text: &str| {
        let font = FontRef::new(&made).unwrap();
        let sides = Sides {
            font: &font,
            compiled: program::Program::new(&bytes).unwrap(),
            reference: harfbuzz::Font::new(&made, 0).unwrap(),
            maps_end: false,
        };
        let alone = Request::new("ab", direction, b"Latn");
        let alone = sides.shape(&alone, 0, &Notes::default());
        assert_eq!(difference(&alone.0, &alone.1), None, "{what}");
        let r = Request::new(text, direction, b"Latn");
        let (expected, actual) = sides.shape(&r, 0, &Notes::default());
        assert_eq!(difference(&expected, &actual), None, "{what}");
        if let Some((at, _)) = wrong_break(&sides.compiled, &r, &actual) {
            println!(
                "{what}: a break before {at} is wrong, {:#?}",
                Rows(&actual.glyphs)
            );
            return false;
        }
        true
    };
    let holds = |what: &str, made, text: &str| holds_in(0, what, made, text);
    let nothing = (0, 0);
    // The ninth place it remembers makes it forget all of them.
    let forgets = machine(
        ALONG,
        &[('a', 4), ('b', 5)],
        &[&[nothing, nothing, nothing, nothing, (0, PUSH), (0, 1)]],
    );
    // A letter with the class of the end leads on, and without it the last does nothing.
    let leads = machine(
        ALONG,
        &[('a', 4), ('b', 5), ('c', 0), ('d', 6)],
        &[
            &[nothing, nothing, nothing, nothing, (1, 0), nothing, nothing],
            &[(2, 0), nothing, nothing, nothing, nothing, nothing, nothing],
            &[
                nothing,
                nothing,
                nothing,
                nothing,
                nothing,
                (3, PUSH),
                nothing,
            ],
            &[nothing, nothing, nothing, nothing, nothing, nothing, (0, 1)],
        ],
    );
    let both = [
        holds("forgets", font_with(&[forgets]), "aaaaaaaaab"),
        holds("leads", font_with(&[leads]), "acbd"),
    ];
    assert_eq!(both, [true; 2]);

    // Any glyph leads on, but only this one is moved. Without it each break is right.
    let counts = machine(
        ALONG,
        &[('b', 4)],
        &[
            &[nothing, (1, PUSH), nothing, nothing, nothing],
            &[nothing, (2, PUSH), nothing, nothing, nothing],
            &[nothing, (0, 0), nothing, nothing, (0, 1)],
        ],
    );
    let compiled = program::Program::new(&font_with(&[counts]).1).unwrap();
    let breaks = |text: &str| {
        let r = Request::new(text, 0, b"Latn");
        let plan = program_plan(&compiled, &r).unwrap();
        let mut run = program::Run::default();
        program::shape(&compiled, &plan, &program_text(&r, &[], 0), &mut run).unwrap();
        let glyphs = program_shaped(&run).glyphs;
        glyphs.iter().filter(|g| g.flags & 1 != 0).count()
    };
    assert_eq!([breaks("xyzxyz"), breaks("xyb")], [0, 2]);

    // A glyph put back on the line stays there, whatever a later machine moves across it.
    const ACROSS: u16 = 0x4001;
    const UPRIGHT: u16 = 0x8000;
    let after_any = |way: u16, by: i16| {
        let states: [&[(u16, u16)]; 2] = [
            &[nothing, (1, 0), nothing, nothing, nothing],
            &[nothing, (1, PUSH), nothing, nothing, (0, 1)],
        ];
        machine((way, by), &[('c', 4), ('e', 4)], &states)
    };
    let puts_back = |way: u16| after_any(way, i16::MIN);
    let moves = machine(
        (ACROSS, -200),
        &[('a', 4)],
        &[&[nothing, nothing, nothing, nothing, (0, PUSH | 1)]],
    );
    assert!(holds(
        "stays",
        font_with(&[puts_back(ACROSS), moves]),
        "dac"
    ));
    // In vertical text glyphs are beside the line from the start, and one machine is enough.
    let upright = font_with(&[puts_back(ACROSS | UPRIGHT)]);
    assert!(holds_in(2, "is put back", upright, "dac"));

    // Marks hang on their letters without a table that places them, and with one this table is only
    // asked for pairs along the line, so nothing here depends on where that one puts marks. A shift by
    // nothing hangs glyphs on each other all the same.
    let gpos = base.table_data(Tag::new(b"GPOS")).unwrap();
    let mut gpos = gpos.as_bytes().to_vec();
    while let Some(at) = gpos.windows(4).position(|tag| tag == b"kern") {
        gpos[at + 3] = b'm';
    }
    for (direction, way) in [(0, ACROSS), (2, ACROSS | UPRIGHT)] {
        let shifts = |by: i16| {
            let states: [&[(u16, u16)]; 1] = [&[nothing, nothing, nothing, nothing, (0, PUSH | 1)]];
            machine((way, by), &[('a', 4)], &states)
        };
        let cases = [
            ("a mark is put back", vec![puts_back(way)]),
            ("marks hang on what moves", vec![shifts(-200)]),
            ("a shift by nothing", vec![shifts(0)]),
            ("a later one", vec![after_any(way, 0)]),
            ("nothing, then a shift", vec![shifts(0), shifts(-200)]),
            ("nothing, then back", vec![shifts(0), puts_back(way)]),
        ];
        for (what, machines) in cases {
            for text in ["dac", "da\u{301}c", "a\u{301}\u{302}cad\u{301}"] {
                for gpos in [&gpos[..], &[]] {
                    let font = font_placing(gpos, &machines);
                    assert!(holds_in(direction, what, font, text), "{direction} {text}");
                }
            }
        }
    }
}

#[test]
fn made_tables_match() {
    let path = repository("benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf");
    let data = std::fs::read(path).unwrap();
    let base = FontRef::new(&data).unwrap();
    let letters = ['a', 'b', 'c', 'd', 'e', 'f', 'g', '\u{301}'];
    let charmap = base.cmap().unwrap();
    let glyph = |c: char| charmap.map_codepoint(c).unwrap().to_u32() as u16;
    let mut glyphs = letters.map(glyph).to_vec();
    // Without tables that place glyphs, marks are placed by their boxes. Glyphs no character stands
    // for have to come up then: a program keeps the boxes of all others anyway.
    let boxed = number("MADE_BOXED", 0) != 0;
    if boxed {
        let from = glyphs[0];
        let others = without_character(&base).into_iter().filter(|g| *g > from);
        glyphs.extend(others.step_by(9).take(6));
        assert_eq!(glyphs.len(), letters.len() + 6);
    }
    glyphs.sort_unstable();
    let upright = upright(&base);
    let notes = Notes::default();
    let (mut wrong, mut breaks, mut refused) = (0, 0, BTreeMap::<String, usize>::new());
    let first = number("GLYPH_VM_SEED", 1);
    let count = number("GLYPH_VM_CASES", 300);
    let mut classes = BTreeMap::<&str, usize>::new();
    for seed in first..first + count {
        let make = |rng: &mut Rng, lists_all: bool| {
            let mut maker = apple::Maker {
                rng: &mut *rng,
                glyphs: &glyphs,
                count: base.maxp().unwrap().num_glyphs(),
                lists_all,
                inserts: false,
            };
            let made = maker.tables();
            let inserts = maker.inserts;
            let mut changes: Vec<([u8; 4], &[u8])> = [*b"GSUB", *b"GPOS", *b"kern"]
                .map(|tag| (tag, &[][..]))
                .into();
            // HarfBuzz gives a glyph the class of one put in before it, by mistake.
            if inserts || rng.chance(50) {
                changes.push((*b"GDEF", &[]));
            }
            changes.extend(upright.iter().map(|(tag, table)| (*tag, &table[..])));
            let kept = made.iter().filter(|(tag, _)| !boxed || tag != b"kerx");
            changes.extend(kept.map(|(tag, table)| (*tag, &table[..])));
            with_tables(&base, &changes)
        };
        let listed_font = make(&mut Rng(seed << 20), true);
        let rng = &mut Rng(seed << 20);
        let made_font = make(rng, false);
        if let Ok(path) = std::env::var("MADE_FILE") {
            std::fs::write(path, &made_font).unwrap();
        }
        let font = FontRef::new(&made_font).unwrap();
        let bytes = pmndrs_glyph_shaper_vm::compiler::program::compile(&font, PROGRAM_OPTIONS);
        let bytes = match bytes {
            Ok(bytes) => bytes,
            Err(e) => {
                *refused.entry(e.to_string()).or_default() += 1;
                continue;
            }
        };
        let sides = Sides {
            font: &base,
            compiled: program::Program::new(&bytes).unwrap(),
            reference: harfbuzz::Font::new(&listed_font, 0).unwrap(),
            maps_end: false,
        };
        let plain = harfbuzz::Font::new(&made_font, 0).unwrap();
        for _ in 0..40 {
            let length = 1 + rng.below(number("MADE_LONG", 9) as usize);
            let mut text = String::new();
            for _ in 0..length {
                text.push(if rng.chance(92) {
                    *rng.pick(&letters)
                } else {
                    *rng.pick(&['z', ' ', '\u{200D}'])
                });
            }
            let mut r = Request::new(&text, rng.below(4) as u8, b"Latn");
            r.level = rng.below(4) as u8;
            r.flags = 0x143;
            if rng.chance(30) {
                let length = r.text.len();
                let from = rng.below(length);
                let to = from + rng.below(length - from + 1);
                r.features.push((*b"liga", 0, from as u32, to as u32));
            }
            if r.direction > 1 && rng.chance(50) {
                r.features.push((*b"vkrn", 1, 0, u32::MAX));
            }
            if rng.chance(40) {
                let tag = *rng.pick(&[b"FAR ", b"SRB ", b"ZHT ", b"DAN "]);
                r.language = Some(Tag::new(tag));
            }
            let (expected, actual) = sides.shape(&r, 0, &notes);
            let gave_up = expected.glyphs.is_empty() && !r.text.is_empty();
            if let Some((at, parts)) = wrong_break(&sides.compiled, &r, &actual) {
                breaks += 1;
                if breaks <= number("GLYPH_VM_SHOW", 1) {
                    println!("seed {seed}: a break before {at} is wrong, {text:?} {r:?}");
                    println!("{:#?}\n{:#?}", Rows(&actual.glyphs), Rows(&parts));
                }
            }
            // The other font forbids breaks for machines that do nothing in this text. HarfBuzz leaves
            // them out for the font as it is, and then all of its answer must be the same.
            let is_idle = |class: &&str| {
                let of = |font| crate::expected(font, &r, &actual, &notes);
                *class == "unsafe to break" && difference(&of(&plain), &actual).is_none()
            };
            let class = difference(&expected, &actual).filter(|_| !gave_up);
            if let Some(class) = class.filter(|class| !is_idle(class)) {
                *classes.entry(class).or_default() += 1;
                wrong += 1;
                if wrong <= number("GLYPH_VM_SHOW", 1) {
                    std::fs::write(std::env::temp_dir().join("made.ttf"), &made_font).unwrap();
                    println!(
                        "seed {seed}: {class} {:?}\n{r:?} {text:?}\nexpected {:#?}\nactual {:#?}",
                        ["mort", "morx", "kern", "kerx"]
                            .into_iter()
                            .filter(|tag| made_font[..512].windows(4).any(|w| w == tag.as_bytes()))
                            .collect::<Vec<_>>(),
                        Rows(&expected.glyphs),
                        Rows(&actual.glyphs)
                    );
                }
                break;
            }
        }
    }
    println!(
        "{count} fonts, {wrong} differ {classes:?}, {breaks} break wrongly, refused {refused:?}"
    );
    println!("{:?}", notes.lock().unwrap());
    let is_known = |why: &String| why.ends_with("kerning of deleted glyphs");
    assert!(wrong + breaks == 0 && refused.keys().all(is_known));
}
