//! One Wasm harness over either shaper. Both decode UTF-16, set context, shape with a warm plan
//! and copy the result to the same lanes; `run` returns a checksum that has to agree.
#![no_std]

extern crate alloc;
use alloc::{boxed::Box, vec, vec::Vec};

#[global_allocator]
static ALLOCATOR: talc::wasm::WasmDynamicTalc = talc::wasm::new_wasm_dynamic_allocator();

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const FLAGS: u32 = 0x40 | 0x100;

#[derive(Default)]
struct Out {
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
    fn checksum(&self, n: usize, mut sum: u32) -> u32 {
        for i in 0..n {
            for v in [
                self.glyphs[i] as u32,
                self.clusters[i],
                self.flags[i] as u32,
                self.x_advances[i] as u32,
                self.x_offsets[i] as u32,
                self.y_offsets[i] as u32,
            ] {
                sum = (sum ^ v).wrapping_mul(0x0100_0193);
            }
        }
        sum
    }
}

#[cfg(feature = "core")]
mod shaper {
    use super::*;
    use pmndrs_glyph_shaper_vm as vm;

    pub struct State {
        font: vm::Font<'static>,
        plan: vm::Plan,
        buffer: vm::Buffer,
    }
    impl State {
        pub fn new(font: &'static [u8], script: u32, rtl: bool) -> Option<Self> {
            let words = font
                .chunks_exact(2)
                .map(|b| u16::from_le_bytes([b[0], b[1]]));
            let words: &'static [u16] = Vec::leak(words.collect());
            let font = vm::Font::new(words)?;
            let script =
                vm::Script::from_iso15924_tag(vm::Tag::from_be_bytes(script.to_be_bytes()));
            let direction = if rtl {
                vm::Direction::RightToLeft
            } else {
                vm::Direction::LeftToRight
            };
            let plan = vm::Plan::new(&font, direction, script, None, &[], &[])?;
            Some(Self {
                font,
                plan,
                buffer: vm::Buffer::default(),
            })
        }
        #[inline(never)]
        pub fn shape(&mut self, text: &[u16], start: usize, end: usize, out: &mut Out) -> usize {
            let b = &mut self.buffer;
            b.set_text(&text[start..end], &[], start as u32);
            b.set_pre_context(&text[..start], &[]);
            b.set_post_context(&text[end..], &[]);
            b.set_flags(vm::BufferFlags::from_bits_retain(FLAGS));
            b.set_cluster_level(vm::BufferClusterLevel::MonotoneCharacters);
            let Some(shaped) = vm::shape(&self.font, &self.plan, &[], b) else {
                return 0;
            };
            shaped
                .write(&mut vm::Lanes {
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

#[cfg(feature = "program")]
mod shaper {
    use super::*;
    use pmndrs_glyph_shaper_vm::program;

    pub struct State {
        program: program::Program,
        plan: program::Plan,
        run: program::Run,
    }
    impl State {
        pub fn new(font: &'static [u8], script: u32, rtl: bool) -> Option<Self> {
            let program = program::Program::new(font).ok()?;
            let direction = if rtl {
                program::Direction::RightToLeft
            } else {
                program::Direction::LeftToRight
            };
            let plan = program::Plan::new(&program, direction, script, &[], &[])?;
            Some(Self {
                program,
                plan,
                run: program::Run::default(),
            })
        }
        #[inline(never)]
        pub fn shape(&mut self, text: &[u16], start: usize, end: usize, out: &mut Out) -> usize {
            let text = program::Text {
                units: [&text[start..end], &[]],
                first_cluster: start as u32,
                starts: &[],
                around: [&text[..start], &text[end..]],
                ranges: &[],
                flags: FLAGS,
                level: 1,
            };
            program::shape(&self.program, &self.plan, &text, &mut self.run).unwrap();
            self.run
                .write(&mut program::Lanes {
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

#[cfg(feature = "harfrust")]
mod shaper {
    use super::*;
    use harfrust as hr;

    pub struct State {
        sfnt: &'static [u8],
        data: hr::ShaperData,
        plan: hr::ShapePlan,
        #[cfg(feature = "simple")]
        simple: Option<hr::SimpleTextPlan>,
        direction: hr::Direction,
        script: hr::Script,
        buffer: Option<hr::UnicodeBuffer>,
        context: Vec<u32>,
    }
    impl State {
        pub fn new(sfnt: &'static [u8], script: u32, rtl: bool) -> Option<Self> {
            let font = read_fonts::FontRef::new(sfnt).ok()?;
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
            #[cfg(feature = "simple")]
            let simple = hr::SimpleTextPlan::new(&shaper, &plan);
            drop(shaper);
            Some(Self {
                sfnt,
                data,
                plan,
                #[cfg(feature = "simple")]
                simple,
                direction,
                script,
                buffer: Some(hr::UnicodeBuffer::new()),
                context: Vec::with_capacity(5),
            })
        }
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
            // The benchmark's context is in the basic plane.
            self.context.clear();
            let before = text[..start].iter().rev().take(5);
            self.context.extend(before.map(|u| *u as u32));
            b.set_pre_context_codepoints(&self.context);
            self.context.clear();
            self.context
                .extend(text[end..].iter().take(5).map(|u| *u as u32));
            b.set_post_context_codepoints(&self.context);
            b.set_direction(self.direction);
            b.set_script(self.script);
            b.set_cluster_level(hr::BufferClusterLevel::MonotoneCharacters);
            b.set_flags(hr::BufferFlags::from_bits_retain(FLAGS));
            let Ok(font) = read_fonts::FontRef::new(self.sfnt) else {
                return 0;
            };
            let shaper = self.data.shaper(&font).build();
            #[cfg(feature = "simple")]
            if let Some(simple) = self.simple.as_mut() {
                match simple.shape(&shaper, &self.plan, b) {
                    Ok(shaped) => return self.finish(shaped, out),
                    Err(unshaped) => b = unshaped,
                }
            }
            let shaped = shaper.shape(b, hr::ShapeOptions::new().plan(Some(&self.plan)));
            self.finish(shaped, out)
        }
        fn finish(&mut self, shaped: hr::GlyphBuffer, out: &mut Out) -> usize {
            let n = shaped.len();
            let glyphs = &mut out.glyphs[..n];
            let clusters = &mut out.clusters[..n];
            let flags = &mut out.flags[..n];
            let x_advances = &mut out.x_advances[..n];
            let x_offsets = &mut out.x_offsets[..n];
            let y_offsets = &mut out.y_offsets[..n];
            let rows = shaped.glyph_infos().iter().zip(shaped.glyph_positions());
            for (i, (info, pos)) in rows.enumerate() {
                glyphs[i] = info.glyph_id as u16;
                clusters[i] = info.cluster;
                flags[i] = info.flags().to_bits() as u8;
                x_advances[i] = pos.x_advance;
                x_offsets[i] = pos.x_offset;
                y_offsets[i] = pos.y_offset;
            }
            self.buffer = Some(shaped.clear());
            n
        }
    }
}

#[cfg(feature = "upstream")]
mod shaper {
    use super::*;
    use upstream as hr;

    pub struct State {
        font: hr::ShaperFont<'static, 'static>,
        plan: hr::ShapePlan,
        buffer: hr::Buffer,
        context: Vec<u32>,
    }
    impl State {
        pub fn new(sfnt: &'static [u8], script: u32, rtl: bool) -> Option<Self> {
            let font: &'static hr::Font = Box::leak(Box::new(hr::Font::new(sfnt.to_vec(), 0)?));
            let direction = if rtl {
                hr::Direction::RightToLeft
            } else {
                hr::Direction::LeftToRight
            };
            let script =
                hr::Script::from_iso15924_tag(hr::Tag::from_be_bytes(script.to_be_bytes()));
            let plan = hr::ShapePlan::new(font, direction, script, None, &[]);
            let mut buffer = hr::Buffer::new();
            buffer.set_direction(direction);
            buffer.set_script(script);
            Some(Self {
                font: hr::ShaperFont::new(font),
                plan,
                buffer,
                context: Vec::with_capacity(5),
            })
        }
        #[inline(never)]
        pub fn shape(&mut self, text: &[u16], start: usize, end: usize, out: &mut Out) -> usize {
            let (direction, script) = (self.plan.direction(), self.plan.script());
            let b = &mut self.buffer;
            b.reset();
            b.push_utf16(&text[start..end], start as u32);
            self.context.clear();
            let before = text[..start].iter().rev().take(5);
            self.context.extend(before.map(|u| *u as u32));
            b.set_pre_context_codepoints(&self.context);
            self.context.clear();
            self.context
                .extend(text[end..].iter().take(5).map(|u| *u as u32));
            b.set_post_context_codepoints(&self.context);
            b.set_direction(direction);
            b.set_script(script);
            b.set_cluster_level(hr::ClusterLevel::MonotoneCharacters);
            b.set_flags(hr::BufferFlags::from_bits_retain(FLAGS));
            let options = hr::ShapeOptions::new().plan(Some(&self.plan));
            if hr::shape(&self.font, b, options).is_err() {
                return 0;
            }
            let n = b.len();
            let rows = b.glyph_infos().iter().zip(b.glyph_positions());
            for (i, (info, pos)) in rows.enumerate() {
                out.glyphs[i] = info.glyph_id as u16;
                out.clusters[i] = info.cluster;
                out.flags[i] = info.flags().to_bits() as u8;
                out.x_advances[i] = pos.x_advance;
                out.x_offsets[i] = pos.x_offset;
                out.y_offsets[i] = pos.y_offset;
            }
            n
        }
    }
}

struct Bench {
    state: shaper::State,
    text: &'static [u16],
    out: Out,
}

#[no_mangle]
pub extern "C" fn reserve(bytes: usize) -> *mut u8 {
    Vec::leak(vec![0u32; bytes.div_ceil(4)]).as_mut_ptr().cast()
}

/// # Safety
/// Both ranges come from `reserve` and are filled.
#[no_mangle]
pub unsafe extern "C" fn open(
    font: *const u8,
    font_len: usize,
    text: *const u16,
    text_len: usize,
    script: u32,
    rtl: u32,
) -> *mut u8 {
    let font = core::slice::from_raw_parts(font, font_len);
    let text = core::slice::from_raw_parts(text, text_len);
    match shaper::State::new(font, script, rtl != 0) {
        Some(state) => Box::into_raw(Box::new(Bench {
            state,
            text,
            out: Out::new(text_len * 4 + 64),
        }))
        .cast(),
        None => core::ptr::null_mut(),
    }
}

/// Shapes the text in windows of `window` units, `repeat` times.
///
/// # Safety
/// `bench` comes from `open`.
#[no_mangle]
pub unsafe extern "C" fn run(bench: *mut u8, window: usize, repeat: u32) -> u32 {
    let bench = &mut *bench.cast::<Bench>();
    let mut glyphs = 0;
    for _ in 0..repeat {
        let mut start = 0;
        while start < bench.text.len() {
            let end = (start + window).min(bench.text.len());
            glyphs += bench.state.shape(bench.text, start, end, &mut bench.out) as u32;
            start = end;
        }
    }
    glyphs
}

/// # Safety
/// `bench` comes from `open`.
#[no_mangle]
pub unsafe extern "C" fn checksum(bench: *mut u8, window: usize) -> u32 {
    let bench = &mut *bench.cast::<Bench>();
    let (mut start, mut sum) = (0, 0x811C_9DC5);
    while start < bench.text.len() {
        let end = (start + window).min(bench.text.len());
        let n = bench.state.shape(bench.text, start, end, &mut bench.out);
        sum = bench.out.checksum(n, sum ^ n as u32);
        start = end;
    }
    sum
}
