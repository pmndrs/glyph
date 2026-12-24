//! The styles of the text, and what a change of them reaches.
//!
//! Nested spans are resolved by the same arena the frame wire fills. What comes out covers the
//! text with stretches of one style each. One more property that cuts the text, beside script
//! and level: a run has one layout style, and a paint-only change cuts none.

use super::*;
use crate::{
    bidi,
    engine::{
        semantic_wire::StyleMutationBatch,
        shaping_state::forced_level,
        style_state::{ResolvedStyleArena, StyleArena, StyleSegment},
    },
};

/// One style, for a text that has no other.
#[derive(Clone, Copy, Debug)]
pub struct FlatStyle {
    pub font_stack: u32,
    pub font_size: f32,
    pub line_height: f32,
    pub letter_spacing: f32,
    pub word_spacing: f32,
    pub raster_pixel_ratio: f32,
    pub foreground_rgba: u32,
    /// Of the paragraph: 0 takes it from the text, 1 is left to right and 2 right to left.
    pub direction: u8,
    /// Bits of the lines along the text, in the text's colour.
    pub decorations: u32,
}

impl FlatStyle {
    /// For a text of `units` UTF-16 units.
    pub fn over(self, units: usize) -> FlatStyles {
        let mut style = ResolvedStyle::default();
        style.font_size = self.font_size;
        style.line_height = self.line_height;
        style.has_line_height = true;
        style.letter_spacing = self.letter_spacing;
        style.word_spacing = self.word_spacing;
        style.raster_pixel_ratio = self.raster_pixel_ratio;
        style.foreground_rgba = self.foreground_rgba;
        style.font_stack_handle = self.font_stack;
        style.direction = self.direction;
        style.decoration_flags = self.decorations;
        style.decoration_rgba = self.foreground_rgba;
        FlatStyles::one(style, units as u32)
    }
}

/// The styles of a whole text.
#[derive(Clone, Default)]
pub struct FlatStyles {
    arena: StyleArena,
    segments: Vec<StyleSegment>,
}

impl FlatStyles {
    pub(crate) fn new(arena: &StyleArena, segments: &[StyleSegment]) -> Self {
        Self {
            arena: arena.clone(),
            segments: segments.to_vec(),
        }
    }

    /// The styles `held` after `changes`, over a text of `units` UTF-16 units.
    pub(super) fn after(
        held: &StyleArena,
        changes: StyleMutationBatch<'_>,
        units: u32,
        is_boundary: impl FnMut(u32) -> bool,
        stacks: &[RegisteredFontStack],
    ) -> Flat<Self> {
        let mut arena = StyleArena::default();
        let (mut order, mut resolved) = (Vec::new(), ResolvedStyleArena::default());
        let (mut pairs, mut pass) = (Vec::new(), Vec::new());
        // Their ends move to graphemes when the paragraph adopts them.
        arena.prepare_from(held, changes, &[], &mut Vec::new(), &mut pairs)?;
        arena.validate_text(units, is_boundary, |handle| {
            find_font_stack(stacks, handle).is_ok()
        })?;
        arena.validate_nesting(&mut order, &mut Vec::new(), &mut pairs, &mut pass)?;
        arena.resolve(&order, &mut resolved, &mut Vec::new())?;
        let segments = resolved.segments().to_vec();
        Ok(Self { arena, segments })
    }

    fn one(style: ResolvedStyle, text_end: u32) -> Self {
        Self {
            arena: StyleArena::default(),
            segments: alloc::vec![StyleSegment {
                text_start: 0,
                text_end,
                style,
            }],
        }
    }

    pub(super) fn font_stacks(&self) -> impl Iterator<Item = u32> + '_ {
        self.segments
            .iter()
            .map(|segment| segment.style.font_stack_handle)
    }

    /// Of the paragraph, which the retained engine also takes from the first style.
    pub(super) fn direction(&self) -> u8 {
        self.segments
            .first()
            .map_or(bidi::DIRECTION_AUTO, |segment| segment.style.direction)
    }
}

/// Text whose style changed.
#[derive(Clone, Default)]
pub(super) struct Restyle {
    /// Its shape, size or place can differ.
    pub layout: Range<u32>,
    /// Only what its records say of colour and effects differs.
    pub paint: Range<u32>,
}

/// The smallest range that holds both.
pub(super) fn join(a: Range<u32>, b: Range<u32>) -> Range<u32> {
    if a.is_empty() {
        b
    } else if b.is_empty() {
        a
    } else {
        a.start.min(b.start)..a.end.max(b.end)
    }
}

pub(super) struct Styles {
    pub arena: StyleArena,
    /// They cover the text; an empty text has one.
    segments: Vec<StyleSegment>,
    /// Whether a span sets its direction, which its levels then follow.
    pub forced: bool,
    /// Whether a span draws a line along its text.
    pub decorated: bool,
}

impl Default for Styles {
    fn default() -> Self {
        let FlatStyles { arena, segments } = FlatStyles::one(ResolvedStyle::default(), 0);
        Self {
            arena,
            segments,
            forced: false,
            decorated: false,
        }
    }
}

impl Styles {
    pub fn is_uniform(&self) -> bool {
        self.segments.len() == 1
    }

    pub fn first(&self) -> &ResolvedStyle {
        &self.segments[0].style
    }

    pub fn index(&self, text: u32) -> usize {
        if self.is_uniform() {
            return 0;
        }
        self.segments
            .partition_point(|segment| segment.text_end <= text)
            .min(self.segments.len() - 1)
    }

    pub fn at(&self, text: u32) -> &StyleSegment {
        &self.segments[self.index(text)]
    }

    /// The level a unit is shaped and drawn at, from the one its paragraph resolved.
    pub fn level(&self, text: u32, level: u8) -> u8 {
        if !self.forced {
            return level;
        }
        forced_level(self.at(text).style, level)
    }

    /// Goes back to one style, the first, for a text that is still to come.
    pub fn reset(&mut self) {
        self.segments.truncate(1);
        let first = &mut self.segments[0];
        (first.text_start, first.text_end) = (0, 0);
        self.note();
    }

    fn note(&mut self) {
        self.forced = self
            .segments
            .iter()
            .any(|segment| segment.style.bidi_override);
        self.decorated = self
            .segments
            .iter()
            .any(|segment| segment.style.decoration_flags != 0);
    }

    /// Follows an edit of the text. What replaces text takes the style of the first unit it
    /// replaces, and an insertion between two styles takes the one before it.
    pub fn edit(&mut self, start: u32, removed: u32, inserted: u32) {
        let moved = |text: u32| {
            if text < start || (text == start && (removed > 0 || start == 0)) {
                text
            } else if text <= start + removed {
                start + inserted
            } else {
                text - removed + inserted
            }
        };
        self.arena.move_features(moved);
        let last = self.segments.len() - 1;
        let mut cursor = 0;
        for (index, segment) in self.segments.iter_mut().enumerate() {
            let end = if index == last {
                segment.text_end - removed + inserted
            } else {
                moved(segment.text_end)
            };
            (segment.text_start, segment.text_end) = (cursor, end.max(cursor));
            cursor = segment.text_end;
        }
        self.merge();
    }

    /// Moves the ends that an edit left inside a grapheme to its end. Returns the text between.
    pub fn align(&mut self, bounds: &[u32]) -> Range<u32> {
        let mut moved = 0..0;
        for index in 1..self.segments.len() {
            let at = self.segments[index].text_start;
            let bound = bounds[bounds.partition_point(|bound| *bound < at)];
            if bound != at {
                self.segments[index - 1].text_end = bound;
                self.segments[index].text_start = bound;
                self.segments[index].text_end = self.segments[index].text_end.max(bound);
                moved = join(moved, at..bound);
            }
        }
        if !moved.is_empty() {
            self.merge();
        }
        moved
    }

    /// Drops the empty stretches and joins the equal ones.
    fn merge(&mut self) {
        if self.is_uniform() {
            return;
        }
        let first = self.segments[0];
        self.segments
            .retain(|segment| segment.text_start < segment.text_end);
        if self.segments.is_empty() {
            self.segments.push(first);
        }
        let arena = &self.arena;
        self.segments.dedup_by(|next, kept| {
            let same = arena.same_resolved(next.style, kept.style);
            if same {
                kept.text_end = next.text_end;
            }
            same
        });
        self.note();
    }

    /// Takes the styles of the same text over, their ends at graphemes. Returns what differs.
    pub fn adopt(&mut self, next: FlatStyles, bounds: &[u32]) -> Flat<Restyle> {
        let end = |segments: &[StyleSegment]| segments.last().map(|segment| segment.text_end);
        if end(&self.segments) != end(&next.segments) {
            return Err(EngineError::InvalidRequest);
        }
        let mut next = Self {
            arena: next.arena,
            segments: next.segments,
            ..Self::default()
        };
        next.align(bounds);
        let mut restyle = Restyle::default();
        let (mut old, mut new, mut cursor) = (0, 0, 0);
        while let (Some(before), Some(after)) = (self.segments.get(old), next.segments.get(new)) {
            let end = before.text_end.min(after.text_end);
            let (a, b) = (before.style, after.style);
            if !(a.same_layout_scalars(b)
                && a.raster_pixel_ratio.to_bits() == b.raster_pixel_ratio.to_bits()
                && self.arena.resolved_language(a) == next.arena.resolved_language(b)
                && self.arena.resolved_features(a) == next.arena.resolved_features(b))
            {
                restyle.layout = join(restyle.layout, cursor..end);
            } else if !a.same_scalars(b) {
                restyle.paint = join(restyle.paint, cursor..end);
            }
            cursor = end;
            old += usize::from(before.text_end == end);
            new += usize::from(after.text_end == end);
        }
        (self.arena, self.segments) = (next.arena, next.segments);
        self.note();
        Ok(restyle)
    }
}
