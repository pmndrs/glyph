//! Broken fonts and broken programs either fail with an error or shape to something. None panics,
//! hangs, or takes memory out of proportion.

mod support;

use pmndrs_glyph_shaper_vm as vm;
use read_fonts::{FontRef, TableProvider};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::{env, fs};
use support::*;
use vm::program::{Program, Run};

/// Counts the bytes a thread holds, and the most it held.
struct Weighing;
thread_local!(static HELD: Cell<[isize; 2]> = const { Cell::new([0; 2]) });

fn weigh(bytes: isize) {
    let _ = HELD.try_with(|held| {
        let [now, most] = held.get();
        held.set([now + bytes, most.max(now + bytes)]);
    });
}

unsafe impl GlobalAlloc for Weighing {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        weigh(layout.size() as isize);
        System.alloc(layout)
    }
    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        weigh(-(layout.size() as isize));
        System.dealloc(at, layout)
    }
}
#[global_allocator]
static ALLOCATOR: Weighing = Weighing;

const FONTS: [&str; 4] = [
    "inter-v4.1/Inter-Regular.ttf",
    "amiri-1.002/Amiri-Regular.ttf",
    "fredoka-issue-216/Fredoka-Regular.ttf",
    "noto-sans-devanagari/NotoSansDevanagari.ttf",
];

const TEXTS: [(&str, u8, &[u8; 4]); 7] = [
    ("abcdefg\u{301}gfedcbaabc", 0, b"Latn"),
    ("Affix 1/2 r\u{301}\u{323}e\u{ad}q", 0, b"Latn"),
    ("نصّ لا \u{200d}ب", 1, b"Arab"),
    ("क्षि र्के अॅ", 0, b"Deva"),
    ("가\u{1100}\u{1161}\u{11a8}", 2, b"Hang"),
    ("ខ្មែរ", 0, b"Khmr"),
    ("\u{94d}\u{1f468}\u{200d}\u{1f469}\u{fe0f}", 3, b"Zyyy"),
];

fn shape_all(program: &Program) {
    let mut run = Run::default();
    for (text, direction, script) in TEXTS {
        let request = Request::new(text, direction, script);
        if let Some(plan) = program_plan(program, &request) {
            // Taking too long is an error of its own.
            let _ = vm::program::shape(program, &plan, &program_text(&request, &[], 0), &mut run);
        }
    }
}

/// Runs a case, and says what is wrong with how it went.
fn trouble(size: usize, case: impl FnOnce()) -> Option<String> {
    let before = HELD.get()[0];
    HELD.set([before; 2]);
    let went = catch_unwind(AssertUnwindSafe(case));
    let most = (HELD.get()[1] - before) as usize;
    if let Err(panic) = went {
        let text = panic.downcast_ref::<String>().cloned();
        return Some(text.unwrap_or_else(|| "a panic".into()));
    }
    (most > size * 1024 + (64 << 20)).then(|| format!("{} MB of memory", most >> 20))
}

/// Changes a few bytes, or cuts the data short.
fn broken(data: &[u8], rng: &mut Rng) -> Vec<u8> {
    let mut data = data.to_vec();
    if rng.next() % 16 == 0 {
        data.truncate(rng.next() as usize % data.len());
        return data;
    }
    for _ in 0..1 + rng.next() % 4 {
        // Half of them early, where what counts everything else is.
        let limit = if rng.next() % 2 == 0 {
            data.len()
        } else {
            data.len().min(2048)
        };
        let at = rng.next() as usize % limit;
        let what = rng.next() % 6;
        if what > 3 {
            // Another number, of any length, where one is that takes a byte. What is after it stays
            // what it was, so this reaches numbers that are looked at late.
            let number = match rng.next() % 4 {
                0 => 1 << 31 | rng.next() as u32 % 256,
                1 => u32::from(data[at]) + 1,
                _ => rng.next() as u32 >> (rng.next() % 32),
            };
            let more = |shift: u32| (shift..32).step_by(7).skip(1).any(|s| number >> s != 0);
            let bytes = (0..32)
                .step_by(7)
                .take_while(|s| *s == 0 || number >> s != 0);
            let bytes = bytes.map(|s| (number >> s) as u8 & 127 | (more(s) as u8) << 7);
            data.splice(at..=at, bytes.collect::<Vec<_>>());
            continue;
        }
        data[at] = match what {
            0 => 0,
            1 => 0xFF,
            2 => data[at] ^ 1 << (rng.next() % 8),
            _ => rng.next() as u8,
        };
    }
    data
}

fn check(kind: &str, cases: u64, sources: &[(String, Vec<u8>)], try_one: impl Fn(&[u8])) {
    let seed = number("GLYPH_VM_SEED", 1);
    let mut failed = 0;
    for (name, data) in sources {
        for case in 0..number("GLYPH_VM_CASES", cases) {
            let data = broken(data, &mut Rng(seed << 32 | case));
            if let Some(what) = trouble(data.len(), || try_one(&data)) {
                failed += 1;
                println!("{kind} {name} case {case}: {what}");
            }
        }
    }
    assert_eq!(failed, 0, "broken {kind} that did harm");
}

fn fonts() -> Vec<(String, Vec<u8>)> {
    let mut paths = FONTS
        .map(|path| repository(&format!("benches/fixtures/fonts/{path}")))
        .to_vec();
    if let Ok(more) = env::var("GLYPH_VM_FONTS") {
        paths.extend(more.split(':').map(String::from));
    }
    let read = |path: String| (path.clone(), fs::read(&path).expect(&path));
    let mut fonts: Vec<_> = paths.into_iter().map(read).collect();
    // And some with Apple's tables, made up.
    let made = (1..=6).map(|seed| (format!("made {seed}"), with_machines(&fonts[0].1, seed)));
    let made: Vec<_> = made.collect();
    fonts.extend(made);
    fonts
}

fn with_machines(data: &[u8], seed: u64) -> Vec<u8> {
    let font = FontRef::new(data).unwrap();
    let charmap = font.cmap().unwrap();
    let glyph = |c| charmap.map_codepoint(c).unwrap().to_u32() as u16;
    let mut glyphs: Vec<_> = "abcdefg\u{301}".chars().map(glyph).collect();
    glyphs.sort_unstable();
    let mut maker = apple::Maker {
        rng: &mut Rng(seed << 20),
        glyphs: &glyphs,
        count: font.maxp().unwrap().num_glyphs(),
        lists_all: false,
        inserts: false,
    };
    let made = [
        (*b"GSUB", Vec::new()),
        (*b"GPOS", Vec::new()),
        (*b"morx", maker.morx(false)),
        (*b"kerx", maker.kerx()),
        (*b"ankr", maker.ankr()),
    ];
    let changes = made.each_ref().map(|(tag, table)| (*tag, &table[..]));
    with_tables(&font, &changes)
}

fn lower(data: &[u8]) -> Option<Vec<u8>> {
    let font = FontRef::from_index(data, 0).ok()?;
    vm::compiler::program::compile(&font, PROGRAM_OPTIONS).ok()
}

#[test]
fn broken_programs() {
    let programs = fonts()
        .into_iter()
        .filter_map(|(name, data)| Some((name, lower(&data)?)));
    check("program", 1_000, &programs.collect::<Vec<_>>(), |bytes| {
        if let Ok(program) = Program::new(bytes) {
            shape_all(&program);
        }
    });
}

/// The last tables of a program, with one number at a time as large as it can be. Some of these say
/// where to look in tables that are read after them.
#[test]
fn numbers_past_every_table() {
    let mut failed = Vec::new();
    for (name, data) in fonts() {
        let Some(bytes) = lower(&data) else { continue };
        for at in bytes.len().saturating_sub(1500)..bytes.len() {
            let mut bytes = bytes.clone();
            bytes.splice(at..=at, [0xFF, 0xFF, 0xFF, 0xFF, 0x0F]);
            let shape = || {
                if let Ok(program) = Program::new(&bytes) {
                    shape_all(&program);
                }
            };
            let what = trouble(bytes.len(), shape);
            failed.extend(what.map(|what| format!("{name} byte {at}: {what}")));
        }
    }
    assert!(failed.is_empty(), "{failed:#?}");
}

#[test]
fn broken_fonts() {
    check("font", 20, &fonts(), |data| {
        if let Some(bytes) = lower(data) {
            // What the compiler accepts, the loader has to.
            shape_all(&Program::new(&bytes).expect("a sound program"));
        }
    });
}
