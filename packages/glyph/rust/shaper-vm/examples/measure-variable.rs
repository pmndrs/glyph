//! What a font costs that varies: `measure-variable <font> <face> <script> <text> [<program>]`.
//!
//! Prints the bytes of the program with and without its variations, the memory each part of it
//! takes, and the time to move it and to shape a line. With a last path both programs are
//! written, the second as `<program>.fixed`.
use pmndrs_glyph_shaper_vm::compiler::{program::lower, Options};
use pmndrs_glyph_shaper_vm::program::{self, Direction, Plan, Program, Run, Text};
use read_fonts::FontRef;
use std::alloc::{GlobalAlloc, Layout, System};
use std::hint::black_box;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

/// Counts the bytes that are allocated.
struct Counting;
static LIVE: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        LIVE.fetch_add(layout.size(), Ordering::Relaxed);
        System.alloc(layout)
    }
    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
        System.dealloc(at, layout)
    }
}
#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn live<T>(make: impl FnOnce() -> T) -> (T, usize) {
    let before = LIVE.load(Ordering::Relaxed);
    let made = make();
    (made, LIVE.load(Ordering::Relaxed) - before)
}

/// The best and the middle of many batches, in microseconds for one call.
fn time(mut work: impl FnMut(usize)) -> [f64; 2] {
    let start = Instant::now();
    let mut calls = 0;
    while start.elapsed().as_millis() < 200 {
        work(calls);
        calls += 1;
    }
    let batch = (calls / 100).max(1);
    let mut times: Vec<f64> = (0..200)
        .map(|_| {
            let start = Instant::now();
            (0..batch).for_each(&mut work);
            start.elapsed().as_secs_f64() * 1e6 / batch as f64
        })
        .collect();
    times.sort_by(f64::total_cmp);
    [times[0], times[times.len() / 2]]
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let data = std::fs::read(&args[1]).expect("font");
    let font = FontRef::from_index(&data, args[2].parse().expect("face")).expect("SFNT");
    let options = |variations| Options {
        variations,
        extents: true,
        ..Options::default()
    };
    let bytes = lower(&font, options(true)).expect("supported font");
    let fixed = lower(&font, options(false)).expect("supported font");
    println!(
        "bytes: {} with variations, {} without",
        bytes.len(),
        fixed.len()
    );
    if let Some(path) = args.get(5) {
        std::fs::write(path, &bytes).expect("output");
        std::fs::write(format!("{path}.fixed"), &fixed).expect("output");
    }

    let load = |bytes: &[u8]| Program::new(bytes).expect("a program");
    let (mut program, whole) = live(|| load(&bytes));
    let (still, without) = live(|| load(&fixed));
    let (other, own) = live(|| program.clone());
    println!("memory: {whole} for a program, {own} for each more of it at another position, {without} when it cannot move");

    let axes = program.axes().to_vec();
    println!("axes: {}, glyphs: {}", axes.len(), program.glyph_count());
    let between = |i: usize| {
        let part = (i % 97) as i64 + 1;
        let at = |a: &program::Axis| a.min as i64 + (a.max as i64 - a.min as i64) * part / 100;
        axes.iter()
            .map(|a| (a.tag, at(a) as f32 / 65536.0))
            .collect::<Vec<_>>()
    };
    let one = |i: usize| between(i)[..1].to_vec();
    let report = |name: &str, times: [f64; 2]| {
        println!(
            "{name}: {:.2} us at best, {:.2} us in the middle",
            times[0], times[1]
        );
    };
    report(
        "normalize",
        time(|i| {
            black_box(program.normalize(&between(i)));
        }),
    );
    let places: Vec<_> = (0..97).map(|i| program.normalize(&one(i))).collect();
    report(
        "move along the first axis",
        time(|i| program.set_position(&places[i % 97])),
    );
    let places: Vec<_> = (0..97).map(|i| program.normalize(&between(i))).collect();
    report(
        "move along all axes",
        time(|i| program.set_position(&places[i % 97])),
    );

    let script = u32::from_be_bytes(args[3].as_bytes().try_into().expect("four letters"));
    let units: Vec<u16> = args[4].encode_utf16().collect();
    let text = Text {
        units: [&units, &[]],
        first_cluster: 0,
        starts: &[],
        around: [&[], &[]],
        ranges: &[],
        flags: 0x40,
        level: 0,
    };
    let mut run = Run::default();
    let plan = |program: &Program| {
        Plan::new(program, Direction::LeftToRight, script, &[], &[]).expect("a script it has")
    };
    let programs = [
        ("fixed", &still),
        ("at the default", &other),
        ("moved", &program),
    ];
    for (name, program) in programs {
        report(
            &format!("plan, {name}"),
            time(|_| {
                black_box(plan(program));
            }),
        );
        let plan = plan(program);
        report(
            &format!("line of {} units, {name}", units.len()),
            time(|_| {
                program::shape(program, &plan, &text, &mut run).expect("shapes");
            }),
        );
    }

    // Places next to each other along the first axis, in the same case of the design and not.
    let steps: Vec<_> = (0..96).map(|i| program.normalize(&one(i))).collect();
    let is_crossing = |pair: &[Vec<i16>]| {
        let [mut a, mut b] = [program.clone(), program.clone()];
        a.set_position(&pair[0]);
        b.set_position(&pair[1]);
        !plan(&a).serves(&b)
    };
    let crossings: Vec<bool> = steps.windows(2).map(is_crossing).collect();
    println!(
        "cases entered along the first axis: {}",
        crossings.iter().filter(|c| **c).count()
    );
    for (name, crosses) in [("a step in one case", false), ("a step into another", true)] {
        let Some(at) = crossings.iter().position(|c| *c == crosses) else {
            continue;
        };
        let pair = &steps[at..at + 2];
        let plans = [0, 1].map(|side| {
            program.set_position(&pair[side]);
            plan(&program)
        });
        report(
            &format!("{name}, moved"),
            time(|i| program.set_position(&pair[i % 2])),
        );
        report(
            &format!("{name}, moved and shaped with the plans kept"),
            time(|i| {
                program.set_position(&pair[i % 2]);
                program::shape(&program, &plans[i % 2], &text, &mut run).expect("shapes");
            }),
        );
        report(
            &format!("{name}, moved, planned and shaped"),
            time(|i| {
                program.set_position(&pair[i % 2]);
                let plan = plan(&program);
                program::shape(&program, &plan, &text, &mut run).expect("shapes");
            }),
        );
    }
}
