//! The one way into the shaping core, the bytecode machine of `pmndrs-glyph-shaper-vm`: a window of
//! UTF-16, a plan and output lanes go in, glyphs and their flags come out. A font is the program
//! the baker compiled it to; nothing here reads a font file.
//!
//! Clusters are graphemes, named by their UTF-16 offsets, and right-to-left glyphs come out in visual order. All text is
//! horizontal, so no lane holds a vertical advance.

use alloc::vec::Vec;
use core::ops::Range;

use pmndrs_glyph_shaper_vm::program::{self, Direction, Feature, Program, Run, Text};

use crate::cold_growth::ColdGrowth;
use crate::{FeatureRecord, FontMetrics, STATUS_INVALID_REQUEST, STATUS_RESULT_TOO_LARGE};

const MAX_CACHED_PLANS_PER_FONT: usize = 64;
/// Whether a glyph is unsafe to concatenate, and whether for more than a pair.
const REPORTED_FLAGS: u32 = 0x40 | 0x100;
/// The core joins no graphemes of its own: `Window::graphemes` are the clusters.
const MONOTONE_CHARACTERS: u8 = 1;

/// How to shape: what a cached plan is chosen by.
#[derive(Clone, Copy)]
pub(crate) struct Plan<'a> {
    /// 0 left to right, 1 right to left.
    pub direction: u8,
    /// ISO 15924 tag.
    pub script: u32,
    /// BCP 47, in small or capital letters.
    pub language: Option<&'a [u8]>,
    /// Their ranges are clusters.
    pub features: &'a [FeatureRecord],
}

/// What to shape.
#[derive(Clone, Copy)]
pub(crate) struct Window<'a> {
    /// An unpaired surrogate is read as U+FFFD.
    pub units: &'a [u16],
    /// The cluster of the first unit; the others count from it.
    pub first_cluster: u32,
    /// Where the text's graphemes start: each is one cluster.
    pub graphemes: &'a [u32],
    /// The text before and after, which letters can join; the core reads five characters of it.
    pub around: [&'a [u16]; 2],
    /// Whether it starts the text, 1, and ends it, 2.
    pub edges: u32,
}

/// One entry per glyph in each lane, in font units.
#[derive(Default)]
pub(crate) struct Lanes {
    pub glyphs: Vec<u16>,
    pub clusters: Vec<u32>,
    /// Unsafe to break 1, unsafe to concatenate 2, unsafe beyond pairs 4.
    pub flags: Vec<u8>,
    pub x_advances: Vec<i32>,
    pub x_offsets: Vec<i32>,
    pub y_offsets: Vec<i32>,
    /// `None` when no legacy kern table was consulted, else whether one of its subtables could
    /// match a glyph here, in which case every glyph is unsafe to concatenate.
    pub kern_table: Option<bool>,
    /// Whether the text runs right to left, if that is against its script. The core turns it by its
    /// own graphemes then, which can hold several of the text's.
    pub turned: Option<bool>,
}

impl Lanes {
    pub(crate) fn len(&self) -> usize {
        self.glyphs.len()
    }

    fn fill(&mut self, run: &Run) -> Result<(), u32> {
        self.glyphs.clear();
        self.clusters.clear();
        self.flags.clear();
        self.x_advances.clear();
        self.x_offsets.clear();
        self.y_offsets.clear();
        self.kern_table = run.kern_table();
        self.reserve(run.glyphs().len())
            .ok_or(STATUS_RESULT_TOO_LARGE)?;
        for (glyph, position) in run.glyphs().iter().zip(run.positions()) {
            debug_assert_eq!(position.y_advance, 0);
            self.glyphs.push(glyph.glyph());
            self.clusters.push(glyph.cluster);
            self.flags.push(glyph.flags());
            self.x_advances.push(position.x_advance);
            self.x_offsets.push(position.x_offset);
            self.y_offsets.push(position.y_offset);
        }
        Ok(())
    }

    fn reserve(&mut self, count: usize) -> Option<()> {
        self.glyphs.try_reserve_cold(count).ok()?;
        self.clusters.try_reserve_cold(count).ok()?;
        self.flags.try_reserve_cold(count).ok()?;
        self.x_advances.try_reserve_cold(count).ok()?;
        self.x_offsets.try_reserve_cold(count).ok()?;
        self.y_offsets.try_reserve_cold(count).ok()
    }
}

/// A font as the core holds it, with the plans made for it.
pub(crate) struct Font {
    program: Program,
    plans: Vec<CachedPlan>,
}

struct CachedPlan {
    direction: u8,
    script: u32,
    language: Option<Vec<u8>>,
    features: Vec<Feature>,
    plan: program::Plan,
}

impl Font {
    pub(crate) fn new(bytes: &[u8]) -> Option<Self> {
        Some(Self {
            program: load(bytes)?,
            plans: Vec::new(),
        })
    }

    pub(crate) fn program(&self) -> &Program {
        &self.program
    }

    /// Decoration metrics are zero; the host supplies them.
    pub(crate) fn metrics(&self) -> FontMetrics {
        let facts = self.program.facts();
        FontMetrics {
            units_per_em: facts.units_per_em,
            ascender: facts.ascender,
            cap_height: facts.cap_height,
            x_height: facts.x_height,
            height_fallbacks: facts.height_fallbacks,
            descender: facts.descender,
            line_gap: facts.line_gap,
            underline_position: 0,
            underline_thickness: 0,
            strikeout_position: 0,
            strikeout_size: 0,
        }
    }

    pub(crate) fn plan_count(&self) -> usize {
        self.plans.len()
    }
}

fn load(bytes: &[u8]) -> Option<Program> {
    #[cfg(feature = "compiler")]
    if read_fonts::FontRef::new(bytes).is_ok() {
        return compiled(bytes);
    }
    unpacked(bytes)
}

/// A program that shows a tab as a space: fonts have no glyph for it, or one that is not a gap.
fn unpacked(bytes: &[u8]) -> Option<Program> {
    Some(Program::new(bytes).ok()?.showing(b'\t', b' '))
}

/// Makes the program of a font file, as the baker does.
#[cfg(feature = "compiler")]
pub(crate) fn compile_font(bytes: &[u8]) -> Option<Vec<u8>> {
    use pmndrs_glyph_shaper_vm::compiler::{Options, program::compile};
    compile(&read_fonts::FontRef::new(bytes).ok()?, Options::default()).ok()
}

/// Native tools and tests register font files. Each is compiled once a process.
#[cfg(feature = "compiler")]
fn compiled(bytes: &[u8]) -> Option<Program> {
    use std::{collections::HashMap, sync::Mutex};
    static PROGRAMS: Mutex<Option<HashMap<Vec<u8>, Program>>> = Mutex::new(None);
    let mut programs = PROGRAMS.lock().ok()?;
    let programs = programs.get_or_insert_default();
    if let Some(program) = programs.get(bytes) {
        return Some(program.clone());
    }
    let program = unpacked(&compile_font(bytes)?)?;
    programs.insert(bytes.to_vec(), program.clone());
    Some(program)
}

/// The core's reusable buffers.
#[derive(Default)]
pub(crate) struct Core {
    run: Run,
    features: Vec<Feature>,
    ranges: Vec<Range<u32>>,
}

impl Core {
    /// Replaces the lanes' contents with the window's glyphs.
    pub(crate) fn shape(
        &mut self,
        font: &mut Font,
        plan: Plan<'_>,
        window: Window<'_>,
        lanes: &mut Lanes,
    ) -> Result<(), u32> {
        let start = window.first_cluster;
        let end = start + window.units.len() as u32;
        debug_assert!(
            window.graphemes.binary_search(&start).is_ok(),
            "a window starts inside a grapheme"
        );
        self.features.clear();
        self.ranges.clear();
        for feature in plan.features {
            let is_whole = feature.start <= start && feature.end >= end;
            if !is_whole {
                self.ranges.push(feature.start..feature.end);
            }
            self.features.push(Feature {
                tag: feature.tag,
                value: feature.value,
                is_whole,
            });
        }
        let Font { program, plans, .. } = font;
        let is_backward = plan.direction != 0;
        let plan = find_plan(program, plans, plan, &self.features)?;
        let text = Text {
            units: [window.units, &[]],
            first_cluster: start,
            starts: &window.graphemes[window.graphemes.partition_point(|at| *at < start)..],
            around: window.around,
            ranges: &self.ranges,
            flags: REPORTED_FLAGS | window.edges,
            level: MONOTONE_CHARACTERS,
        };
        #[cfg(test)]
        crate::engine::work_attribution::record(|work| {
            work.shape_calls += 1;
            work.shape_utf16_units += window.units.len();
        });
        program::shape(program, plan, &text, &mut self.run).map_err(|error| match error {
            program::Error::TooLong => STATUS_RESULT_TOO_LARGE,
            _ => STATUS_INVALID_REQUEST,
        })?;
        lanes.fill(&self.run)?;
        lanes.turned = (self.run.is_backward() != is_backward).then_some(is_backward);
        Ok(())
    }
}

/// The plan for these settings, made if the font has none, and then its most recent one.
fn find_plan<'a>(
    program: &Program,
    plans: &'a mut Vec<CachedPlan>,
    wanted: Plan<'_>,
    features: &[Feature],
) -> Result<&'a program::Plan, u32> {
    let found = plans.iter().position(|cached| {
        cached.direction == wanted.direction
            && cached.script == wanted.script
            && cached.language.as_deref() == wanted.language
            && cached.features == features
    });
    let cached = if let Some(at) = found {
        plans.remove(at)
    } else {
        let direction = match wanted.direction {
            0 => Direction::LeftToRight,
            1 => Direction::RightToLeft,
            _ => return Err(STATUS_INVALID_REQUEST),
        };
        let language = wanted.language;
        if language.is_some_and(|language| !crate::valid_language_bytes(language)) {
            return Err(STATUS_INVALID_REQUEST);
        }
        let plan = program::Plan::new(
            program,
            direction,
            wanted.script,
            &language.unwrap_or_default().to_ascii_lowercase(),
            features,
        );
        if plans.len() == MAX_CACHED_PLANS_PER_FONT {
            plans.remove(0);
        }
        CachedPlan {
            direction: wanted.direction,
            script: wanted.script,
            language: language.map(<[u8]>::to_vec),
            features: features.to_vec(),
            plan: plan.ok_or(STATUS_INVALID_REQUEST)?,
        }
    };
    plans.push(cached);
    plans
        .last()
        .map(|cached| &cached.plan)
        .ok_or(STATUS_INVALID_REQUEST)
}

#[cfg(all(test, feature = "compiler"))]
mod tests {
    use super::*;

    #[test]
    fn a_language_counts_in_capital_letters_too() {
        let path = "../../../../benches/fixtures/fonts/amiri-1.002/Amiri-Regular.ttf";
        let mut font = Font::new(&std::fs::read(path).unwrap()).unwrap();
        let mut glyph = |language: Option<&[u8]>| {
            let plan = Plan {
                direction: 0,
                script: u32::from_be_bytes(*b"Arab"),
                language,
                features: &[],
            };
            let window = Window {
                units: &[0x6F4],
                first_cluster: 0,
                graphemes: &[0, 1],
                around: [&[], &[]],
                edges: 3,
            };
            let mut lanes = Lanes::default();
            let shaped = Core::default().shape(&mut font, plan, window, &mut lanes);
            shaped.map(|()| lanes.glyphs[0])
        };
        let urdu = glyph(Some(b"ur"));
        assert_ne!(urdu, glyph(None));
        assert_eq!(urdu, glyph(Some(b"UR-Arab-PK")));
    }
}
