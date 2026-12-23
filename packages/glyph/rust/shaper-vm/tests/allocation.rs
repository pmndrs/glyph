//! A warm buffer shapes into caller-owned lanes without allocating.

mod support;

use pmndrs_glyph_shaper_vm as vm;
use read_fonts::FontRef;
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;
use support::*;

struct Counting;
thread_local!(static COUNT: Cell<usize> = const { Cell::new(0) });

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        COUNT.with(|c| c.set(c.get() + 1));
        System.alloc(layout)
    }
    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        System.dealloc(at, layout)
    }
    unsafe fn realloc(&self, at: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        COUNT.with(|c| c.set(c.get() + 1));
        System.realloc(at, layout, size)
    }
}
#[global_allocator]
static ALLOCATOR: Counting = Counting;

#[test]
fn warm_shaping_does_not_allocate() {
    let root = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../../benches/fixtures/fonts/"
    );
    for (path, script, direction, text) in [
        (
            "inter-v4.1/Inter-Regular.ttf",
            b"Latn",
            0,
            "office AVATAR cafe\u{301} -> x*y 1/2 ",
        ),
        ("amiri-1.002/Amiri-Regular.ttf", b"Arab", 1, "السَّلَامُ عَلَيْكُمْ "),
        (
            "noto-sans-devanagari/NotoSansDevanagari.ttf",
            b"Deva",
            0,
            "क्षत्रिय हिन्दी र्कि ",
        ),
    ] {
        let data = std::fs::read(format!("{root}{path}")).unwrap();
        let sfnt = FontRef::new(&data).unwrap();
        let options = vm::compiler::Options {
            extents: true,
            ..Default::default()
        };
        let words = vm::compiler::compile(&sfnt, options).unwrap();
        let font = vm::Font::new(&words).unwrap();
        let request = Request::new(&text.repeat(8), direction, script);
        let (plan, features) = vm_plan(&font, &request);
        let mut buffer = vm::Buffer::default();
        let n = request.text.len() * 4;
        let (mut glyphs, mut clusters, mut flags) = (vec![0; n], vec![0; n], vec![0; n]);
        let (mut advances, mut xs, mut ys) = (vec![0; n], vec![0; n], vec![0; n]);
        let mut shape = |gap: usize| {
            load(&mut buffer, &request, gap);
            let out = vm::shape(&font, &plan, &features, &mut buffer).unwrap();
            out.write(&mut vm::Lanes {
                glyphs: &mut glyphs,
                clusters: &mut clusters,
                flags: &mut flags,
                x_advances: &mut advances,
                x_offsets: &mut xs,
                y_offsets: &mut ys,
            })
            .unwrap()
        };
        let first = shape(0);
        let before = COUNT.with(Cell::get);
        for gap in 0..request.text.len() {
            assert_eq!(shape(gap), first);
        }
        assert_eq!(
            COUNT.with(Cell::get) - before,
            0,
            "{path} allocates when warm"
        );
        // Not every font and script has a program yet.
        let program = load_program(&sfnt).ok();
        let plan = program.as_ref().and_then(|p| program_plan(p, &request));
        let (Some(program), Some(plan)) = (program, plan) else {
            assert!(!path.starts_with("inter"));
            continue;
        };
        let mut run = vm::program::Run::default();
        let mut shape = |gap| {
            vm::program::shape(&program, &plan, &program_text(&request, &[], gap), &mut run)
                .expect("shapes");
            run.glyphs().len()
        };
        let first = shape(0);
        let before = COUNT.with(Cell::get);
        for gap in 0..request.text.len() {
            assert_eq!(shape(gap), first);
        }
        assert_eq!(
            COUNT.with(Cell::get) - before,
            0,
            "{path}: the program allocates"
        );
    }
}
