//! The library on this machine.

use crate::request::{
    compare, mark_disputes, safe_places, unwrapped, Extra, Glyph, Request, Tag, BTT, RTL,
};
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{c_char, c_int, c_uint, c_void, CStr, CString};
use std::marker::PhantomData;
use std::ops::Range;
use std::ptr::{null, null_mut};
use std::sync::{Mutex, OnceLock};

/// The only version accepted.
pub const VERSION: &str = "15.2.0";
/// Where Homebrew puts it. `HARFBUZZ_LIBRARY` names another file.
const PATH: &str = "/opt/homebrew/Cellar/harfbuzz/15.2.0/lib/libharfbuzz.0.dylib";

extern "C" {
    fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
    fn dlsym(library: *mut c_void, name: *const c_char) -> *mut c_void;
}

type Ptr = *mut c_void;

macro_rules! library {
    ($($name:ident: fn($($arg:ty),*) $(-> $out:ty)?;)*) => {
        pub struct Library { $($name: unsafe extern "C" fn($($arg),*) $(-> $out)?,)* }

        fn open(path: &str) -> Result<Library, String> {
            let name = CString::new(path).map_err(|e| e.to_string())?;
            // SAFETY: a valid string; 2 is RTLD_NOW everywhere.
            let library = unsafe { dlopen(name.as_ptr(), 2) };
            if library.is_null() {
                return Err(format!("no HarfBuzz at {path}; HARFBUZZ_LIBRARY names another place"));
            }
            Ok(Library { $($name: {
                let name = CString::new(stringify!($name)).unwrap();
                // SAFETY: the library is open and stays so.
                let symbol = unsafe { dlsym(library, name.as_ptr()) };
                if symbol.is_null() {
                    return Err(format!("{path} has no {}", stringify!($name)));
                }
                // SAFETY: the types are those of HarfBuzz's headers.
                unsafe { std::mem::transmute::<Ptr, unsafe extern "C" fn($($arg),*) $(-> $out)?>(symbol) }
            },)* })
        }
    };
}

library! {
    hb_version_string: fn() -> *const c_char;
    hb_blob_create: fn(*const u8, c_uint, c_int, Ptr, Ptr) -> Ptr;
    hb_blob_destroy: fn(Ptr);
    hb_face_create: fn(Ptr, c_uint) -> Ptr;
    hb_face_destroy: fn(Ptr);
    hb_face_count: fn(Ptr) -> c_uint;
    hb_font_create: fn(Ptr) -> Ptr;
    hb_font_destroy: fn(Ptr);
    hb_ot_font_set_funcs: fn(Ptr);
    hb_font_set_variations: fn(Ptr, *const Variation, c_uint);
    hb_font_set_var_coords_normalized: fn(Ptr, *const c_int, c_uint);
    hb_buffer_create: fn() -> Ptr;
    hb_buffer_destroy: fn(Ptr);
    hb_buffer_reset: fn(Ptr);
    hb_buffer_add_utf16: fn(Ptr, *const u16, c_int, c_uint, c_int);
    hb_buffer_add: fn(Ptr, u32, c_uint);
    hb_unicode_funcs_get_default: fn() -> Ptr;
    hb_unicode_general_category: fn(Ptr, u32) -> c_int;
    hb_font_get_nominal_glyph: fn(Ptr, u32, *mut u32) -> c_int;
    hb_script_get_horizontal_direction: fn(u32) -> c_int;
    hb_buffer_set_direction: fn(Ptr, c_int);
    hb_buffer_set_script: fn(Ptr, u32);
    hb_buffer_set_language: fn(Ptr, Ptr);
    hb_buffer_set_flags: fn(Ptr, c_uint);
    hb_buffer_set_cluster_level: fn(Ptr, c_uint);
    hb_buffer_get_glyph_infos: fn(Ptr, *mut c_uint) -> *const Info;
    hb_buffer_get_glyph_positions: fn(Ptr, *mut c_uint) -> *const Position;
    hb_language_from_string: fn(*const c_char, c_int) -> Ptr;
    hb_font_get_face: fn(Ptr) -> Ptr;
    hb_ot_layout_has_substitution: fn(Ptr) -> c_int;
    hb_ot_layout_has_positioning: fn(Ptr) -> c_int;
    hb_ot_layout_has_glyph_classes: fn(Ptr) -> c_int;
    hb_font_get_var_coords_normalized: fn(Ptr, *mut c_uint) -> *const c_int;
    hb_font_get_glyph_h_advance: fn(Ptr, u32) -> i32;
    hb_font_get_glyph_v_advance: fn(Ptr, u32) -> i32;
    hb_font_get_glyph_v_origin: fn(Ptr, u32, *mut i32, *mut i32) -> c_int;
    hb_font_get_glyph_extents: fn(Ptr, u32, *mut [i32; 4]) -> c_int;
    hb_ot_metrics_get_position: fn(Ptr, u32, *mut i32) -> c_int;
    hb_ot_layout_get_ligature_carets: fn(Ptr, c_int, u32, c_uint, *mut c_uint, *mut i32) -> c_uint;
    hb_buffer_get_segment_properties: fn(Ptr, *mut Properties);
    hb_shape_plan_create2: fn(Ptr, *const Properties, *const Setting, c_uint, *const c_int, c_uint, *const *const c_char) -> Ptr;
    hb_shape_plan_reference: fn(Ptr) -> Ptr;
    hb_shape_plan_destroy: fn(Ptr);
    hb_shape_plan_execute: fn(Ptr, Ptr, Ptr, *const Setting, c_uint) -> c_int;
    hb_buffer_allocation_successful: fn(Ptr) -> c_int;
}

#[repr(C)]
struct Info {
    codepoint: u32,
    mask: u32,
    cluster: u32,
    var: [u32; 2],
}
#[repr(C)]
struct Position {
    x_advance: i32,
    y_advance: i32,
    x_offset: i32,
    y_offset: i32,
    var: u32,
}
#[repr(C)]
struct Setting {
    tag: u32,
    value: u32,
    start: c_uint,
    end: c_uint,
}
#[repr(C)]
struct Properties {
    direction: c_int,
    script: u32,
    language: Ptr,
    reserved: [Ptr; 2],
}
#[repr(C)]
struct Variation {
    tag: u32,
    value: f32,
}

/// The file the results come from. Record it with them: safety flags depend on how HarfBuzz was
/// built, and those of Homebrew's build are the ones expected.
pub fn library_path() -> String {
    std::env::var("HARFBUZZ_LIBRARY").unwrap_or(PATH.into())
}

/// Whether that is Homebrew's build.
pub fn is_expected_build() -> bool {
    library_path() == PATH
}

/// The library, or why it cannot be used. Another version than `VERSION` is refused.
pub fn library() -> Result<&'static Library, String> {
    static LIBRARY: OnceLock<Result<Library, String>> = OnceLock::new();
    LIBRARY
        .get_or_init(|| load(library_path()))
        .as_ref()
        .map_err(String::clone)
}

/// The same release built for speed, when `HARFBUZZ_FAST` names one.
fn fast() -> Option<&'static Library> {
    static LIBRARY: OnceLock<Option<Library>> = OnceLock::new();
    let open = || {
        std::env::var("HARFBUZZ_FAST")
            .ok()
            .map(|path| load(path).unwrap())
    };
    LIBRARY.get_or_init(open).as_ref()
}

fn load(path: String) -> Result<Library, String> {
    let hb = open(&path)?;
    // SAFETY: a string that lives as long as the library.
    let version = unsafe { CStr::from_ptr((hb.hb_version_string)()) }.to_string_lossy();
    if version != VERSION {
        return Err(format!(
            "{path} is HarfBuzz {version}, and the tests expect {VERSION}"
        ));
    }
    Ok(hb)
}

/// A buffer for each thread and library.
struct Buffer(Ptr, &'static Library);
impl Drop for Buffer {
    fn drop(&mut self) {
        // SAFETY: created below, and dropped once.
        unsafe { (self.1.hb_buffer_destroy)(self.0) }
    }
}
thread_local!(static BUFFERS: RefCell<Vec<Buffer>> = const { RefCell::new(Vec::new()) });

/// All a plan depends on besides the font: a feature's range counts only as whole or not.
#[derive(PartialEq, Eq, Hash)]
struct Key {
    direction: u8,
    script: [u8; 4],
    language: Option<String>,
    features: Vec<(u32, u32, bool)>,
}
/// Plans kept for a font.
const PLANS: usize = 4096;

/// A face at one axis position, in font units, with OpenType's font functions and shaper only:
/// neither Graphite nor Core Text, which HarfBuzz would otherwise prefer for some fonts.
pub struct Font<'a> {
    hb: &'static Library,
    font: Ptr,
    /// `hb_shape` keeps all plans in a list and searches it from the start, which takes longer than
    /// shaping after some thousand combinations of features.
    plans: Mutex<HashMap<Key, Ptr>>,
    /// The font again in the build for speed, to mark the flags it does not set.
    fast: Option<Box<Font<'a>>>,
    _data: PhantomData<&'a [u8]>,
}

// SAFETY: HarfBuzz's faces and fonts can be used by many threads while nothing changes them, and
// only `at` and `at_normalized` do, which own the font.
unsafe impl Send for Font<'_> {}
unsafe impl Sync for Font<'_> {}

impl<'a> Font<'a> {
    pub fn new(data: &'a [u8], index: u32) -> Result<Self, String> {
        let mut font = Self::with(library()?, data, index)?;
        if let Some(hb) = fast() {
            font.fast = Some(Box::new(Self::with(hb, data, index)?));
        }
        Ok(font)
    }

    fn with(hb: &'static Library, data: &'a [u8], index: u32) -> Result<Self, String> {
        let size = c_uint::try_from(data.len()).map_err(|e| e.to_string())?;
        // SAFETY: the data is borrowed for as long as the font lives, and only read; each object
        // keeps what it is made of.
        unsafe {
            let blob = (hb.hb_blob_create)(data.as_ptr(), size, 1, null_mut(), null_mut());
            let faces = (hb.hb_face_count)(blob);
            let face = (hb.hb_face_create)(blob, index);
            (hb.hb_blob_destroy)(blob);
            let font = (hb.hb_font_create)(face);
            (hb.hb_face_destroy)(face);
            (hb.hb_ot_font_set_funcs)(font);
            let font = Self {
                hb,
                font,
                plans: Default::default(),
                fast: None,
                _data: PhantomData,
            };
            if index >= faces {
                return Err(format!("no face {index}: the file has {faces}"));
            }
            Ok(font)
        }
    }

    /// Axis values as people write them, such as `(*b"wght", 650.0)`; others stay at the default.
    pub fn at(mut self, axes: &[([u8; 4], f32)]) -> Self {
        self.fast = self.fast.take().map(|f| Box::new(f.at(axes)));
        let of = |(tag, value): &([u8; 4], f32)| Variation {
            tag: u32::from_be_bytes(*tag),
            value: *value,
        };
        let axes: Vec<_> = axes.iter().map(of).collect();
        // SAFETY: the array has the length given, and is copied.
        unsafe { (self.hb.hb_font_set_variations)(self.font, axes.as_ptr(), axes.len() as c_uint) };
        self.without_plans()
    }

    /// Normalized positions in 2.14, one for each axis in the font's order, after `avar`.
    pub fn at_normalized(mut self, coords: &[i16]) -> Self {
        self.fast = self.fast.take().map(|f| Box::new(f.at_normalized(coords)));
        let coords: Vec<_> = coords.iter().map(|c| *c as c_int).collect();
        // SAFETY: as above.
        unsafe {
            (self.hb.hb_font_set_var_coords_normalized)(
                self.font,
                coords.as_ptr(),
                coords.len() as c_uint,
            )
        };
        self.without_plans()
    }

    /// Where the font is, as `at_normalized` takes it. Empty for a font never moved.
    pub fn coordinates(&self) -> Vec<i16> {
        let mut n = 0;
        // SAFETY: the array has the length written, and is copied.
        unsafe {
            let coords = (self.hb.hb_font_get_var_coords_normalized)(self.font, &mut n);
            (0..n as usize).map(|i| *coords.add(i) as i16).collect()
        }
    }

    /// How far down a glyph moves the pen, and how far above the baseline it hangs from.
    pub fn vertical_metrics(&self, glyph: u32) -> [i32; 2] {
        let (mut x, mut y) = (0, 0);
        // SAFETY: the numbers outlive the call.
        unsafe {
            (self.hb.hb_font_get_glyph_v_origin)(self.font, glyph, &mut x, &mut y);
            let down = (self.hb.hb_font_get_glyph_v_advance)(self.font, glyph);
            [down.wrapping_neg(), y]
        }
    }

    /// Advance, height, and how far the vertical origin is above the line.
    pub fn metrics(&self, glyph: u32) -> [i32; 3] {
        // SAFETY: a call with numbers alone.
        let advance = unsafe { (self.hb.hb_font_get_glyph_h_advance)(self.font, glyph) };
        let [height, origin] = self.vertical_metrics(glyph);
        [advance, height, origin]
    }

    /// Left, top, width and height, which is negative.
    pub fn extents(&self, glyph: u32) -> Option<[i32; 4]> {
        let mut extents = [0; 4];
        // SAFETY: the structure is these four numbers.
        let found = unsafe { (self.hb.hb_font_get_glyph_extents)(self.font, glyph, &mut extents) };
        (found != 0).then_some(extents)
    }

    /// One of the metrics named by the tags of `MVAR`.
    pub fn metric(&self, tag: Tag) -> Option<i32> {
        let mut value = 0;
        let tag = u32::from_be_bytes(tag);
        // SAFETY: the number outlives the call.
        let found = unsafe { (self.hb.hb_ot_metrics_get_position)(self.font, tag, &mut value) };
        (found != 0).then_some(value)
    }

    /// Where carets go in a ligature, up to 64 of them.
    pub fn carets(&self, glyph: u32) -> Vec<i32> {
        let mut carets = [0; 64];
        let mut n = carets.len() as c_uint;
        // SAFETY: the array has the length given; 4 is left to right.
        unsafe {
            (self.hb.hb_ot_layout_get_ligature_carets)(
                self.font,
                4,
                glyph,
                0,
                &mut n,
                carets.as_mut_ptr(),
            )
        };
        carets[..n as usize].to_vec()
    }

    /// Whether HarfBuzz reads the font's GSUB, its GPOS, and classes from its GDEF.
    pub fn layout_tables(&self) -> [bool; 3] {
        // SAFETY: the face lives as long as the font.
        unsafe {
            let face = (self.hb.hb_font_get_face)(self.font);
            [
                self.hb.hb_ot_layout_has_substitution,
                self.hb.hb_ot_layout_has_positioning,
                self.hb.hb_ot_layout_has_glyph_classes,
            ]
            .map(|has| has(face) != 0)
        }
    }

    /// Plans depend on the position.
    fn without_plans(self) -> Self {
        // SAFETY: each was created in `plan`, and is no longer in the map.
        self.plans
            .lock()
            .unwrap()
            .drain()
            .for_each(|(_, plan)| unsafe { (self.hb.hb_shape_plan_destroy)(plan) });
        self
    }

    /// With `HARFBUZZ_FAST`, unsafe-to-concat flags the build for speed does not set are marked.
    pub fn shape(&self, r: &Request) -> Vec<Glyph> {
        let glyphs = self.try_shape(r);
        glyphs.unwrap_or_else(|| panic!("HarfBuzz could not shape {}", r.to_json()))
    }

    /// `None` where HarfBuzz fails, which it does when a text takes more work than it allows.
    pub fn try_shape(&self, r: &Request) -> Option<Vec<Glyph>> {
        let mut glyphs = self.shape_once(r)?;
        if let Some(fast) = &self.fast {
            mark_disputes(&mut glyphs, &fast.shape_once(r)?);
        }
        Some(glyphs)
    }

    fn shape_once(&self, r: &Request) -> Option<Vec<Glyph>> {
        assert!(
            r.item.start <= r.item.end && r.item.end <= r.text.len(),
            "the run is outside the text"
        );
        assert!(r.direction < 4, "no such direction");
        let hb = self.hb;
        let features: Vec<_> = r
            .features
            .iter()
            .map(|f| Setting {
                tag: u32::from_be_bytes(f.tag),
                value: f.value,
                start: f.start,
                end: f.end,
            })
            .collect();
        let language = r
            .language
            .as_ref()
            .map(|l| CString::new(&l[..]).expect("a language"));
        let key = Key {
            direction: r.direction,
            script: r.script,
            language: r.language.clone(),
            features: features
                .iter()
                .map(|f| (f.tag, f.value, (f.start, f.end) == (0, c_uint::MAX)))
                .collect(),
        };
        BUFFERS.with_borrow_mut(|buffers| {
            let known = buffers.iter().position(|b| std::ptr::eq(b.1, hb));
            let at = known.unwrap_or_else(|| {
                // SAFETY: creates a buffer that this thread alone uses.
                buffers.push(Buffer(unsafe { (hb.hb_buffer_create)() }, hb));
                buffers.len() - 1
            });
            let buffer = buffers[at].0;
            // SAFETY: lengths are those of the slices, which outlive the calls. What is read back
            // belongs to the buffer and is copied before the buffer changes.
            unsafe {
                (hb.hb_buffer_reset)(buffer);
                (hb.hb_buffer_set_flags)(buffer, r.flags & Request::HARFBUZZ_FLAGS);
                (hb.hb_buffer_set_cluster_level)(buffer, r.level as c_uint);
                let add = |text: &[u16], item: Range<usize>| {
                    let (start, length) = (item.start as c_uint, item.len() as c_int);
                    let whole = text.len() as c_int;
                    (hb.hb_buffer_add_utf16)(buffer, text.as_ptr(), whole, start, length);
                };
                let native = (hb.hb_script_get_horizontal_direction)(u32::from_be_bytes(r.script));
                if r.direction == 3
                    || r.direction < 2 && ![0, 4 + r.direction as c_int].contains(&native)
                {
                    // HarfBuzz turns such text around but not what is before and after it, so that
                    // the last letter joins what is before the first. Here it goes with the text.
                    let text = |part: Range<usize>| {
                        char::decode_utf16(r.text[part].iter().copied())
                            .map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER))
                    };
                    let turned = |part: Range<usize>| -> Vec<u16> {
                        text(part)
                            .collect::<Vec<_>>()
                            .iter()
                            .rev()
                            .flat_map(|c| c.encode_utf16(&mut [0; 2]).to_vec())
                            .collect()
                    };
                    let after = turned(r.item.end..r.text.len());
                    add(&after, after.len()..after.len());
                    let mut cluster = r.item.start;
                    // Whether a mark gets a circle still goes by what is before the text.
                    let first = text(r.item.clone()).next().map_or(0, |c| c as u32);
                    let category = (hb.hb_unicode_general_category)(
                        (hb.hb_unicode_funcs_get_default)(),
                        first,
                    );
                    let has_circle = (hb.hb_font_get_nominal_glyph)(self.font, 0x25CC, &mut 0) != 0;
                    (hb.hb_buffer_set_flags)(buffer, r.flags & Request::HARFBUZZ_FLAGS & !1);
                    if cluster == 0
                        && r.flags & 0x11 == 1
                        && (10..=12).contains(&category)
                        && has_circle
                    {
                        (hb.hb_buffer_add)(buffer, 0x25CC, 0);
                    }
                    for c in text(r.item.clone()) {
                        (hb.hb_buffer_add)(buffer, c as u32, cluster as c_uint);
                        cluster += c.len_utf16();
                    }
                    add(&turned(0..r.item.start), 0..0);
                } else {
                    add(&r.text, r.item.clone());
                }
                let mut count = 0;
                let infos = (hb.hb_buffer_get_glyph_infos)(buffer, &mut count).cast_mut();
                for i in 0..count as usize * !r.starts.is_empty() as usize {
                    let cluster = &mut (*infos.add(i)).cluster;
                    let last = r.starts.iter().rfind(|start| **start <= *cluster);
                    *cluster = last.map_or(0, |last| *last).max(r.item.start as u32);
                }
                (hb.hb_buffer_set_direction)(buffer, 4 + r.direction as c_int);
                (hb.hb_buffer_set_script)(buffer, u32::from_be_bytes(r.script));
                if let Some(language) = &language {
                    (hb.hb_buffer_set_language)(
                        buffer,
                        (hb.hb_language_from_string)(language.as_ptr(), -1),
                    );
                }
                let n = features.len() as c_uint;
                let plan = self.plan(key, buffer, &features);
                let shaped =
                    (hb.hb_shape_plan_execute)(plan, self.font, buffer, features.as_ptr(), n);
                (hb.hb_shape_plan_destroy)(plan);
                // It says so there too when its allowance of work is used up.
                if shaped == 0 || (hb.hb_buffer_allocation_successful)(buffer) == 0 {
                    return None;
                }
                let mut n = 0;
                let infos = (hb.hb_buffer_get_glyph_infos)(buffer, &mut n);
                let positions = (hb.hb_buffer_get_glyph_positions)(buffer, &mut n);
                let glyphs = (0..n as usize).map(|i| {
                    let (info, position) = (&*infos.add(i), &*positions.add(i));
                    Glyph {
                        id: info.codepoint,
                        cluster: info.cluster,
                        // All flags HarfBuzz defines: the third is for stretching.
                        flags: info.mask & 7,
                        advance: (position.x_advance, position.y_advance),
                        offset: (position.x_offset, position.y_offset),
                    }
                });
                Some(glyphs.collect())
            }
        })
    }

    /// Whether a result is what it should be: `compare`, but for the circles of `unwrapped`.
    pub fn check(&self, r: &Request, actual: &[Glyph]) -> Result<Extra, String> {
        let expected = self.shape(r);
        compare(&expected, actual).or_else(|e| {
            let better = unwrapped(r, &expected, actual, |r| self.shape(r));
            let (expected, circles) = better.ok_or(e)?;
            let extra = compare(&expected, actual)?;
            Ok(Extra { circles, ..extra })
        })
    }

    /// The result with the circles of `unwrapped`, if HarfBuzz leaves any out here.
    pub fn mended(&self, r: &Request) -> Option<Vec<Glyph>> {
        let whole = self.shape(r);
        let is_back = r.direction == RTL || r.direction == BTT;
        let mut in_order = whole.clone();
        if is_back {
            in_order.reverse();
        }
        let mut cuts = safe_places(r, &in_order);
        if is_back {
            cuts.reverse();
        }
        let mut joined = Vec::new();
        for ends in cuts.windows(2) {
            let mut part = r.clone();
            part.item = ends[0].min(ends[1]) as usize..ends[0].max(ends[1]) as usize;
            joined.extend(self.shape(&part));
        }
        unwrapped(r, &whole, &joined, |r| self.shape(r)).map(|m| m.0)
    }

    /// A reference to the plan, which the caller gives back.
    ///
    /// # Safety
    /// `buffer` is a buffer with its direction, script and language set.
    unsafe fn plan(&self, key: Key, buffer: Ptr, features: &[Setting]) -> Ptr {
        let hb = self.hb;
        let mut plans = self.plans.lock().unwrap();
        if plans.len() >= PLANS && !plans.contains_key(&key) {
            plans
                .drain()
                .for_each(|(_, plan)| unsafe { (hb.hb_shape_plan_destroy)(plan) });
        }
        let plan = plans.entry(key).or_insert_with(|| {
            let mut properties = Properties {
                direction: 0,
                script: 0,
                language: null_mut(),
                reserved: [null_mut(); 2],
            };
            let mut axes = 0;
            let shapers = [c"ot".as_ptr(), null()];
            // SAFETY: the arrays have the lengths given, and the plan copies what it keeps.
            unsafe {
                (hb.hb_buffer_get_segment_properties)(buffer, &mut properties);
                let coords = (hb.hb_font_get_var_coords_normalized)(self.font, &mut axes);
                let (face, n) = ((hb.hb_font_get_face)(self.font), features.len() as c_uint);
                (hb.hb_shape_plan_create2)(
                    face,
                    &properties,
                    features.as_ptr(),
                    n,
                    coords,
                    axes,
                    shapers.as_ptr(),
                )
            }
        });
        unsafe { (hb.hb_shape_plan_reference)(*plan) }
    }
}

impl Drop for Font<'_> {
    fn drop(&mut self) {
        // SAFETY: created here, and dropped once.
        unsafe {
            self.plans
                .get_mut()
                .unwrap()
                .drain()
                .for_each(|(_, plan)| (self.hb.hb_shape_plan_destroy)(plan));
            (self.hb.hb_font_destroy)(self.font)
        }
    }
}
