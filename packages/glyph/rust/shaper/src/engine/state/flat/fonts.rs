//! The fonts a text is set in, and which of them draws what.
//!
//! A stretch of one script, level and layout style is shaped in the first font of its stack. The
//! graphemes that font lacks go to the next one, and so on. Each piece that comes out is a run,
//! shaped without the text around it.

use super::*;

/// Text shaped at once: a stretch, or the piece of one that one font draws.
#[derive(Clone, Copy, Debug)]
pub(super) struct Run {
    pub text_start: u32,
    pub text_end: u32,
    pub script: u32,
    pub direction: u8,
    pub bidi_level: u8,
    pub style: ResolvedStyle,
    /// Index into the paragraph's fonts.
    pub font: u16,
    /// Whether it belongs to the stretch of the run before it.
    pub continues: bool,
}

impl Run {
    /// It as text that is still to be shaped.
    pub fn stretch(&self) -> ShapingRun {
        ShapingRun {
            text_start: self.text_start,
            text_end: self.text_end,
            script: self.script,
            direction: self.direction,
            bidi_level: self.bidi_level,
            style: self.style,
        }
    }
}

/// The runs after the stretch that starts with run `first`.
pub(super) fn stretch_end(runs: &[Run], first: usize) -> usize {
    let pieces = runs[first + 1..].iter().take_while(|run| run.continues);
    first + 1 + pieces.count()
}

/// The first run of the stretch that run `run` belongs to.
pub(super) fn stretch_start(runs: &[Run], mut run: usize) -> usize {
    while runs[run].continues {
        run -= 1;
    }
    run
}

/// The stretch of `pieces`. It is stale if one of them is.
pub(super) fn stretch_of(pieces: &[Run]) -> ShapingRun {
    let mut stretch = pieces[0].stretch();
    stretch.text_end = pieces[pieces.len() - 1].text_end;
    if pieces.iter().any(|piece| piece.bidi_level == STALE) {
        stretch.bidi_level = STALE;
    }
    stretch
}

/// The font of the run that holds `text`.
pub(super) fn font_at(runs: &[Run], text: u32) -> u16 {
    let run = runs.partition_point(|run| run.text_end <= text);
    runs.get(run).map_or(0, |run| run.font)
}

pub(super) struct Font {
    /// Handles of its raster and of its shaping tables.
    pub binding: u32,
    pub shaping: u32,
    pub units_per_em: f64,
    metrics: crate::FontMetrics,
    /// The glyph shaping puts before a syllable that a syllabic script does not allow, or 0.
    /// Found when it is first asked for.
    dotted_circle: Option<u16>,
}

/// The fonts of every stack a style has named. Handles are never given to another font or stack,
/// so what is known stays true.
#[derive(Default)]
pub(super) struct Fonts {
    fonts: Vec<Font>,
    /// By handle, each with its fonts in the order they are tried.
    stacks: Vec<(u32, Vec<u16>)>,
}

impl Fonts {
    /// Learns the fonts of a stack.
    pub fn learn(&mut self, context: &FlatContext<'_>, handle: u32) -> Flat<()> {
        if self.stacks.iter().any(|(known, _)| *known == handle) {
            return Ok(());
        }
        let mut ranks = Vec::new();
        for binding in &find_font_stack(context.stacks, handle)?.fonts {
            let known = self.fonts.iter().position(|font| font.binding == *binding);
            let index = match known {
                Some(index) => index,
                None => {
                    let shaping = find_font_binding(context.bindings, *binding)?.shaping_handle;
                    let metrics = context
                        .shaper
                        .font_metrics(shaping)
                        .filter(|metrics| metrics.units_per_em != 0)
                        .ok_or(EngineError::FontMetricsMissing(FrameFault::default()))?;
                    grow(&mut self.fonts, 1)?;
                    self.fonts.push(Font {
                        binding: *binding,
                        shaping,
                        units_per_em: f64::from(metrics.units_per_em),
                        metrics,
                        dotted_circle: None,
                    });
                    self.fonts.len() - 1
                }
            };
            grow(&mut ranks, 1)?;
            ranks.push(u16::try_from(index).map_err(|_| EngineError::ResultTooLarge)?);
        }
        grow(&mut self.stacks, 1)?;
        self.stacks.push((handle, ranks));
        Ok(())
    }

    /// Whether a run's font has to be asked for.
    pub fn are_several(&self) -> bool {
        self.fonts.len() > 1
    }

    pub fn get(&self, font: u16) -> &Font {
        &self.fonts[usize::from(font)]
    }

    /// The fonts of a learnt stack.
    fn ranks(&self, stack: u32) -> &[u16] {
        self.stacks
            .iter()
            .find(|(handle, _)| *handle == stack)
            .map_or(&[], |(_, ranks)| ranks)
    }

    /// The font a stack's line boxes are measured by.
    pub fn first(&self, stack: u32) -> Option<u32> {
        self.ranks(stack).first().map(|font| u32::from(*font))
    }

    pub fn metrics(&self, font: u32) -> Option<crate::FontMetrics> {
        self.fonts.get(font as usize).map(|font| font.metrics)
    }
}

/// Consecutive texts and the place in the stack of the font each is shaped in.
type Pieces = Vec<(Range<u32>, usize)>;

impl FlatParagraph {
    /// Shapes a stretch into the probe, and adds its runs to `pieces`.
    pub(super) fn shape_stretch(
        &mut self,
        context: &mut FlatContext<'_>,
        stretch: ShapingRun,
        pieces: &mut Vec<Run>,
    ) -> Flat<()> {
        let stack = stretch.style.font_stack_handle;
        let (first_run, first_glyph) = (self.probe.runs.len(), self.probe.glyph_ids.len());
        // What each font of the stack draws, in text order.
        let mut parts = alloc::vec![(stretch.text_start..stretch.text_end, 0)];
        loop {
            let first = pieces.len();
            grow(pieces, parts.len())?;
            for (text, rank) in &parts {
                let font = *self
                    .fonts
                    .ranks(stack)
                    .get(*rank)
                    .ok_or(EngineError::FontStackMissing)?;
                let piece = Run {
                    text_start: text.start,
                    text_end: text.end,
                    script: stretch.script,
                    direction: stretch.direction,
                    bidi_level: stretch.bidi_level,
                    style: stretch.style,
                    font,
                    continues: pieces.len() > first,
                };
                self.shape_range(context, pieces.len(), piece, text.clone(), false)?;
                pieces.push(piece);
            }
            let depth = self.fonts.ranks(stack).len();
            if depth == 1 || !self.probe.glyph_ids[first_glyph..].contains(&0) {
                return Ok(());
            }
            let Some(next) = self.hand_on(&parts, first_run, depth)? else {
                return Ok(());
            };
            // A piece reads no text outside it, so new pieces are shaped anew.
            parts = next;
            pieces.truncate(first);
            self.probe.truncate(first_run, first_glyph);
        }
    }

    /// Gives the graphemes that the shaped `parts` lack to the next font. `None` when there is
    /// none to give, or no font to take it.
    fn hand_on(
        &self,
        parts: &[(Range<u32>, usize)],
        first_run: usize,
        depth: usize,
    ) -> Flat<Option<Pieces>> {
        let mut next: Pieces = Vec::new();
        let mut push = |text: Range<u32>, rank: usize| -> Flat<()> {
            match next.last_mut() {
                _ if text.is_empty() => {}
                Some((last, same)) if *same == rank && last.end == text.start => {
                    last.end = text.end;
                }
                _ => {
                    grow(&mut next, 1)?;
                    next.push((text, rank));
                }
            }
            Ok(())
        };
        let mut handed = false;
        for ((text, rank), shaped) in parts.iter().zip(&self.probe.runs[first_run..]) {
            let first = shaped.glyph_start as usize;
            let graphemes = self.lacking(first..first + shaped.glyph_count as usize)?;
            let start = graphemes.first().map_or(text.end, |(start, _)| *start);
            push(text.start..start, *rank)?;
            for (index, (start, lacks)) in graphemes.iter().enumerate() {
                let end = graphemes.get(index + 1).map_or(text.end, |(next, _)| *next);
                let moves = *lacks && rank + 1 < depth;
                handed |= moves;
                push(*start..end, rank + usize::from(moves))?;
            }
        }
        Ok(handed.then_some(next))
    }

    /// Where each grapheme that glyphs of the probe draw starts, and whether one of them is
    /// missing. A cluster of the shaper can end inside a grapheme and a grapheme be hidden in one,
    /// so the starts are the ones both have.
    fn lacking(&self, glyphs: Range<usize>) -> Flat<Vec<(u32, bool)>> {
        let mut graphemes: Vec<(u32, bool)> = Vec::new();
        for glyph in glyphs {
            let (text, lacks) = (self.probe.clusters[glyph], self.probe.glyph_ids[glyph] == 0);
            match graphemes.last_mut() {
                Some((start, lacked))
                    if *start == text || self.bounds.binary_search(&text).is_err() =>
                {
                    *lacked |= lacks;
                }
                _ => {
                    grow(&mut graphemes, 1)?;
                    graphemes.push((text, lacks));
                }
            }
        }
        Ok(graphemes)
    }

    /// Whether every font tried before the run's own lacks all of `text`, so that the run's font
    /// still draws it.
    pub(super) fn earlier_fonts_lack(
        &mut self,
        context: &mut FlatContext<'_>,
        run: Run,
        text: Range<u32>,
    ) -> Flat<bool> {
        let stack = run.style.font_stack_handle;
        let mut rank = 0;
        while let Some(font) = self.fonts.ranks(stack).get(rank).copied()
            && font != run.font
        {
            let earlier = Run { font, ..run };
            self.shape_range(context, 0, earlier, text.clone(), true)?;
            let graphemes = self.lacking(0..self.probe.glyph_ids.len())?;
            if !graphemes.iter().all(|(_, lacks)| *lacks) {
                return Ok(false);
            }
            rank += 1;
        }
        Ok(true)
    }

    /// The font's dotted circle.
    pub(super) fn dotted_circle(&mut self, context: &mut FlatContext<'_>, font: u16) -> Flat<u16> {
        let font = &mut self.fonts.fonts[usize::from(font)];
        if let Some(glyph) = font.dotted_circle {
            return Ok(glyph);
        }
        let glyph = context
            .shaper
            .with_shaped_range(
                font.shaping,
                &[0x25cc],
                ShapeRunRef {
                    text_start: 0,
                    text_end: 1,
                    script: u32::from_be_bytes(*b"Zyyy"),
                    language: None,
                    features: &[],
                    direction: 0,
                    cluster_level: 0,
                    flags: SHAPE_FLAGS,
                },
                ShapeRangeRef {
                    item_start: 0,
                    item_end: 1,
                    context_start: 0,
                    context_end: 1,
                    flags: SHAPE_FLAGS,
                },
                |shaped| Ok(shaped.glyphs.first().copied().unwrap_or(0)),
            )
            .map_err(shaper_error)?;
        font.dotted_circle = Some(glyph);
        Ok(glyph)
    }
}
