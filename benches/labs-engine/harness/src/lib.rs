//! One C interface over each shaper, the same for this machine and for Wasm. Every arm decodes
//! UTF-16, sets the context, shapes with a warm plan and copies the result to the same lanes.
#![cfg_attr(target_arch = "wasm32", no_std)]

extern crate alloc;
use alloc::{boxed::Box, vec, vec::Vec};

#[cfg(target_arch = "wasm32")]
#[global_allocator]
static ALLOCATOR: talc::wasm::WasmDynamicTalc = talc::wasm::new_wasm_dynamic_allocator();

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

/// Mark where a text may not be joined, as the engine asks for.
const UNSAFE_TO_CONCAT: u32 = 0x40;

pub struct Out {
    glyphs: Vec<u16>,
    clusters: Vec<u32>,
    flags: Vec<u8>,
    x_advances: Vec<i32>,
    x_offsets: Vec<i32>,
    y_offsets: Vec<i32>,
}

impl Out {
    fn new(n: usize) -> Self {
        Self {
            glyphs: vec![0; n],
            clusters: vec![0; n],
            flags: vec![0; n],
            x_advances: vec![0; n],
            x_offsets: vec![0; n],
            y_offsets: vec![0; n],
        }
    }

    /// Flags are left out: shapers may mark more places than they have to.
    fn checksum(&self, n: usize, mut sum: u32) -> u32 {
        for i in 0..n {
            for value in [
                u32::from(self.glyphs[i]),
                self.clusters[i],
                self.x_advances[i] as u32,
                self.x_offsets[i] as u32,
                self.y_offsets[i] as u32,
            ] {
                sum = (sum ^ value).wrapping_mul(0x0100_0193);
            }
        }
        sum
    }
}

#[cfg(feature = "vm")]
mod shaper {
    use super::*;
    use vm::program::{shape, Direction, Lanes, Plan, Program, Run, Text};

    pub struct State {
        program: Program,
        plan: Plan,
        run: Run,
        direction: Direction,
        script: u32,
    }

    impl State {
        pub fn new(font: &'static [u8], script: u32, rtl: bool) -> Option<Self> {
            let program = Program::new(font).ok()?;
            let direction = if rtl {
                Direction::RightToLeft
            } else {
                Direction::LeftToRight
            };
            let plan = Plan::new(&program, direction, script, &[], &[])?;
            Some(Self {
                program,
                plan,
                run: Run::default(),
                direction,
                script,
            })
        }

        pub fn place(&mut self, axis: u32, value: f32) {
            let at = self.program.normalize(&[(axis, value)]);
            self.program.set_position(&at);
            if !self.plan.serves(&self.program) {
                let plan = Plan::new(&self.program, self.direction, self.script, &[], &[]);
                self.plan = plan.expect("the script had a plan before");
            }
        }

        #[inline(never)]
        pub fn shape(&mut self, text: &[u16], start: usize, end: usize, out: &mut Out) -> usize {
            let text = Text {
                units: [&text[start..end], &[]],
                first_cluster: start as u32,
                around: [&text[..start], &text[end..]],
                ranges: &[],
                flags: UNSAFE_TO_CONCAT,
                level: 1,
            };
            if shape(&self.program, &self.plan, &text, &mut self.run).is_err() {
                return 0;
            }
            self.run
                .write(&mut Lanes {
                    glyphs: &mut out.glyphs,
                    clusters: &mut out.clusters,
                    flags: &mut out.flags,
                    x_advances: &mut out.x_advances,
                    x_offsets: &mut out.x_offsets,
                    y_offsets: &mut out.y_offsets,
                })
                .unwrap_or(0)
        }
    }
}

#[cfg(feature = "shipped")]
mod shaper {
    use super::*;
    use shipped as hr;
    use shipped_fonts::FontRef;

    pub struct State {
        font: FontRef<'static>,
        data: hr::ShaperData,
        plan: hr::ShapePlan,
        simple: Option<hr::SimpleTextPlan>,
        direction: hr::Direction,
        script: hr::Script,
        buffer: Option<hr::UnicodeBuffer>,
        context: Vec<u32>,
    }

    impl State {
        pub fn new(font: &'static [u8], script: u32, rtl: bool) -> Option<Self> {
            let font = FontRef::new(font).ok()?;
            let data = hr::ShaperData::new(&font);
            let direction = if rtl {
                hr::Direction::RightToLeft
            } else {
                hr::Direction::LeftToRight
            };
            let script =
                hr::Script::from_iso15924_tag(hr::Tag::from_be_bytes(script.to_be_bytes()))?;
            let shaper = data.shaper(&font).build();
            let plan = hr::ShapePlan::new_with_language_tags(
                &shaper,
                direction,
                Some(script),
                None,
                &[],
                &[],
            );
            let simple = hr::SimpleTextPlan::new(&shaper, &plan);
            drop(shaper);
            Some(Self {
                font,
                data,
                plan,
                simple,
                direction,
                script,
                buffer: Some(hr::UnicodeBuffer::new()),
                context: Vec::with_capacity(5),
            })
        }

        /// The shipped shaper is built without variations.
        pub fn place(&mut self, _axis: u32, _value: f32) {}

        #[inline(never)]
        pub fn shape(&mut self, text: &[u16], start: usize, end: usize, out: &mut Out) -> usize {
            let Some(mut b) = self.buffer.take() else {
                return 0;
            };
            b.clear();
            let mut at = start as u32;
            for c in char::decode_utf16(text[start..end].iter().copied()) {
                let c = c.unwrap_or(char::REPLACEMENT_CHARACTER);
                b.add(c, at);
                at += c.len_utf16() as u32;
            }
            // Every text of the benchmark is in the basic plane.
            self.context.clear();
            self.context
                .extend(text[..start].iter().rev().take(5).map(|u| u32::from(*u)));
            b.set_pre_context_codepoints(&self.context);
            self.context.clear();
            self.context
                .extend(text[end..].iter().take(5).map(|u| u32::from(*u)));
            b.set_post_context_codepoints(&self.context);
            b.set_direction(self.direction);
            b.set_script(self.script);
            b.set_cluster_level(hr::BufferClusterLevel::MonotoneCharacters);
            b.set_flags(hr::BufferFlags::from_bits_retain(UNSAFE_TO_CONCAT));
            let shaper = self.data.shaper(&self.font).build();
            let shaped = match self.simple.as_mut() {
                Some(simple) => simple.shape(&shaper, &self.plan, b),
                None => Err(b),
            };
            let shaped = shaped.unwrap_or_else(|b| {
                shaper.shape(b, hr::ShapeOptions::new().plan(Some(&self.plan)))
            });
            let n = shaped.len();
            let rows = shaped.glyph_infos().iter().zip(shaped.glyph_positions());
            for (i, (info, at)) in rows.enumerate() {
                out.glyphs[i] = info.glyph_id as u16;
                out.clusters[i] = info.cluster;
                out.flags[i] = info.flags().to_bits() as u8;
                out.x_advances[i] = at.x_advance;
                out.x_offsets[i] = at.x_offset;
                out.y_offsets[i] = at.y_offset;
            }
            self.buffer = Some(shaped.clear());
            n
        }
    }
}

#[cfg(feature = "harfrust")]
mod shaper {
    use super::*;
    use core::mem::ManuallyDrop;
    use harfrust as hr;

    pub struct State {
        /// Borrows from `loaded`, and so goes first.
        font: ManuallyDrop<hr::ShaperFont<'static, 'static>>,
        loaded: *mut hr::Font,
        plan: hr::ShapePlan,
        buffer: hr::Buffer,
        context: Vec<u32>,
    }

    impl State {
        pub fn new(font: &'static [u8], script: u32, rtl: bool) -> Option<Self> {
            let loaded = Box::into_raw(Box::new(hr::Font::new(font.to_vec(), 0)?));
            // SAFETY: `drop` frees it after everything that borrows from it.
            let font: &'static hr::Font = unsafe { &*loaded };
            let direction = if rtl {
                hr::Direction::RightToLeft
            } else {
                hr::Direction::LeftToRight
            };
            let script =
                hr::Script::from_iso15924_tag(hr::Tag::from_be_bytes(script.to_be_bytes()));
            Some(Self {
                font: ManuallyDrop::new(hr::ShaperFont::new(font)),
                loaded,
                plan: hr::ShapePlan::new(font, direction, script, None, &[]),
                buffer: hr::Buffer::new(),
                context: Vec::with_capacity(5),
            })
        }

        pub fn place(&mut self, _axis: u32, _value: f32) {}

        #[inline(never)]
        pub fn shape(&mut self, text: &[u16], start: usize, end: usize, out: &mut Out) -> usize {
            let (direction, script) = (self.plan.direction(), self.plan.script());
            let b = &mut self.buffer;
            b.reset();
            b.push_utf16(&text[start..end], start as u32);
            self.context.clear();
            self.context
                .extend(text[..start].iter().rev().take(5).map(|u| u32::from(*u)));
            b.set_pre_context_codepoints(&self.context);
            self.context.clear();
            self.context
                .extend(text[end..].iter().take(5).map(|u| u32::from(*u)));
            b.set_post_context_codepoints(&self.context);
            b.set_direction(direction);
            b.set_script(script);
            b.set_cluster_level(hr::ClusterLevel::MonotoneCharacters);
            b.set_flags(hr::BufferFlags::from_bits_retain(UNSAFE_TO_CONCAT));
            let options = hr::ShapeOptions::new().plan(Some(&self.plan));
            if hr::shape(&self.font, b, options).is_err() {
                return 0;
            }
            let n = b.len();
            let rows = b.glyph_infos().iter().zip(b.glyph_positions());
            for (i, (info, at)) in rows.enumerate() {
                out.glyphs[i] = info.glyph_id as u16;
                out.clusters[i] = info.cluster;
                out.flags[i] = info.flags().to_bits() as u8;
                out.x_advances[i] = at.x_advance;
                out.x_offsets[i] = at.x_offset;
                out.y_offsets[i] = at.y_offset;
            }
            n
        }
    }

    impl Drop for State {
        fn drop(&mut self) {
            // SAFETY: neither is used again, and nothing else borrows from the font.
            unsafe {
                ManuallyDrop::drop(&mut self.font);
                drop(Box::from_raw(self.loaded));
            }
        }
    }
}

pub struct Bench {
    state: shaper::State,
    out: Out,
}

/// Memory for a font or a text, never freed.
#[no_mangle]
pub extern "C" fn reserve(bytes: usize) -> *mut u8 {
    Vec::leak(vec![0u32; bytes.div_ceil(4)]).as_mut_ptr().cast()
}

/// Loads a font and makes the plan of one script. Null when the shaper refuses it.
///
/// # Safety
/// The font is `length` bytes and outlives the bench.
#[no_mangle]
pub unsafe extern "C" fn create(
    font: *const u8,
    length: usize,
    script: u32,
    rtl: u32,
    units: usize,
) -> *mut Bench {
    let font = core::slice::from_raw_parts(font, length);
    match shaper::State::new(font, script, rtl != 0) {
        Some(state) => Box::into_raw(Box::new(Bench {
            state,
            out: Out::new(units * 4 + 64),
        })),
        None => core::ptr::null_mut(),
    }
}

/// # Safety
/// `bench` comes from `create`, and is not used again.
#[no_mangle]
pub unsafe extern "C" fn destroy(bench: *mut Bench) {
    drop(Box::from_raw(bench));
}

/// Moves one axis.
///
/// # Safety
/// `bench` comes from `create`.
#[no_mangle]
pub unsafe extern "C" fn place(bench: *mut Bench, axis: u32, value: f32) {
    (*bench).state.place(axis, value);
}

/// Shapes a text in pieces of `window` units and returns how many glyphs came out.
///
/// # Safety
/// `bench` comes from `create` with at least `units`, and the text is that long.
#[no_mangle]
pub unsafe extern "C" fn run(
    bench: *mut Bench,
    text: *const u16,
    units: usize,
    window: usize,
) -> u32 {
    let Bench { state, out } = &mut *bench;
    let text = core::slice::from_raw_parts(text, units);
    let (mut start, mut glyphs) = (0, 0);
    while start < units {
        let end = (start + window).min(units);
        glyphs += state.shape(text, start, end, out) as u32;
        start = end;
    }
    glyphs
}

/// The same work as `run`, reduced to a number that differs when any glyph or position does.
///
/// # Safety
/// As for `run`.
#[no_mangle]
pub unsafe extern "C" fn checksum(
    bench: *mut Bench,
    text: *const u16,
    units: usize,
    window: usize,
) -> u32 {
    let Bench { state, out } = &mut *bench;
    let text = core::slice::from_raw_parts(text, units);
    let (mut start, mut sum) = (0, 0x811C_9DC5);
    while start < units {
        let end = (start + window).min(units);
        let n = state.shape(text, start, end, out);
        sum = out.checksum(n, sum ^ n as u32);
        start = end;
    }
    sum
}
