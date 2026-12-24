use core::cell::Cell;

use super::{
    EngineError,
    cluster_state::{
        CHUNK_NEGATIVE_ADVANCE, CLUSTER_ALLOWED_BREAK, CLUSTER_BREAK_CORRECTION, CLUSTER_HANGS,
        CLUSTER_HARD_BREAK, CLUSTER_SAFE_BEFORE, CLUSTER_SPACE, ClusterArena, WordBreakRecord,
        starts_line,
    },
    frame::{WRAP_CHARACTER, WRAP_NONE, WRAP_WORD},
    layout_units::{apply_ratio, scaled_from_layout_units},
};

/// The integer fitter's exact input lanes. General borrows its ClusterArena; Inline borrows its
/// bounded cluster facts. No copied General arena or second line-break algorithm is required.
pub(crate) struct ClusterLineFacts<'a> {
    pub starts: &'a [u32],
    pub ends: &'a [u32],
    pub advance_units: &'a [i64],
    pub flags: &'a [u8],
    pub chunk_advance_sums: &'a [i64],
    pub chunk_auxiliary_sums: &'a [i64],
    pub chunk_flags_or: &'a [u8],
    pub word_breaks: &'a [WordBreakRecord],
}

impl<'a> From<&'a ClusterArena> for ClusterLineFacts<'a> {
    fn from(clusters: &'a ClusterArena) -> Self {
        Self {
            starts: &clusters.starts,
            ends: &clusters.ends,
            advance_units: &clusters.advance_units,
            flags: &clusters.flags,
            chunk_advance_sums: &clusters.chunk_advance_sums,
            chunk_auxiliary_sums: &clusters.chunk_auxiliary_sums,
            chunk_flags_or: &clusters.chunk_flags_or,
            word_breaks: &clusters.word_breaks,
        }
    }
}

/// What breaking a line at a shaping-unsafe legal boundary changes about that line (#216),
/// in layout units: its advance, its shrinkable space sum, and its hung terminating run.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Correction {
    pub advance: i32,
    pub space: i32,
    pub trailing: i32,
}

impl Correction {
    pub(crate) const ZERO: Self = Self {
        advance: 0,
        space: 0,
        trailing: 0,
    };
}

/// Corrections for boundaries flagged [`CLUSTER_ALLOWED_BREAK`] and [`CLUSTER_BREAK_CORRECTION`].
pub(crate) trait BreakCorrections {
    /// `L(boundary)`: the change to a line that ENDS at cluster boundary `boundary`.
    fn left(&mut self, boundary: usize) -> Result<Correction, EngineError>;
    /// `R(boundary)`: the change to a line that STARTS at cluster boundary `boundary`.
    fn right(&mut self, boundary: usize) -> Result<Correction, EngineError>;
    /// The total for the line `[start, end)` when its head and tail islands overlap, so
    /// `R(start) + L(end)` is not additive (rule 6); `None` when they are independent.
    fn whole_line(&mut self, start: usize, end: usize) -> Result<Option<Correction>, EngineError>;
    /// Whether the corrected `boundary`, already priced by `left`, is no break opportunity: the font shapes it as
    /// one unit, so a line ended there would draw other glyphs than the paragraph (Glyph does not split a ligature).
    fn refused(&self, _boundary: usize) -> bool {
        false
    }
}

/// Every boundary keeps its base width, as on main.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct NoCorrections;

impl BreakCorrections for NoCorrections {
    fn left(&mut self, _: usize) -> Result<Correction, EngineError> {
        Ok(Correction::ZERO)
    }
    fn right(&mut self, _: usize) -> Result<Correction, EngineError> {
        Ok(Correction::ZERO)
    }
    fn whole_line(&mut self, _: usize, _: usize) -> Result<Option<Correction>, EngineError> {
        Ok(None)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct LineCursor {
    cluster: usize,
    trailing_empty: bool,
    /// `R(cluster)` for the line about to compose (rule 1); zero after an uncorrected end.
    pub(crate) start_correction: Correction,
}

impl LineCursor {
    pub(crate) const fn at_cluster(cluster: usize) -> Self {
        Self {
            cluster,
            trailing_empty: false,
            start_correction: Correction::ZERO,
        }
    }

    /// The cursor of a text with no cluster. It is still one paragraph, and an empty
    /// paragraph is one empty line: the same line that follows a final hard break.
    pub(crate) const fn empty_paragraph() -> Self {
        Self {
            cluster: 0,
            trailing_empty: true,
            start_correction: Correction::ZERO,
        }
    }

    pub(crate) const fn cluster(self) -> usize {
        self.cluster
    }

    pub(crate) const fn is_complete(self, cluster_count: usize) -> bool {
        self.cluster == cluster_count && !self.trailing_empty
    }

    /// Moves past a line ending at cluster boundary `end`, seeding the next line with
    /// `R(end)` (rule 1).
    fn advance(
        &mut self,
        clusters: &ClusterLineFacts<'_>,
        word_wrap: bool,
        corrections: &mut impl BreakCorrections,
        end: usize,
        hard_break: bool,
    ) -> Result<(), EngineError> {
        self.cluster = end;
        self.trailing_empty = end == clusters.starts.len() && hard_break;
        self.start_correction = if is_corrected(clusters, word_wrap, end) {
            corrections.right(end)?
        } else {
            Correction::ZERO
        };
        Ok(())
    }
}

/// What one fit read beyond the cluster lanes, and the measures over which every width test
/// it made keeps its outcome. The fit is a deterministic walk whose only reads of the measure
/// are those tests, so a fit from the same cursor at any measure in that range takes the same
/// branches and composes the same line: a width change reuses the line instead of fitting.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct FitWitness {
    seed: Correction,
    wrap: u8,
    word_space_shrink: f64,
    /// The widest width a test admitted.
    admitted: i64,
    /// The narrowest width a test refused.
    refused: i64,
    /// One past the last cluster it read: the end of the line, or of the word that no longer fitted.
    pub(crate) read_end: u32,
}

impl FitWitness {
    /// Whether a fit from `cursor` under these inputs repeats the fit this witness records.
    pub(crate) fn repeats(
        &self,
        cursor: LineCursor,
        max_width_units: Option<i64>,
        wrap: u8,
        word_space_shrink: f64,
    ) -> bool {
        max_width_units.is_some_and(|units| self.admitted <= units && units < self.refused)
            && !cursor.trailing_empty
            && cursor.start_correction == self.seed
            && wrap == self.wrap
            && word_space_shrink.to_bits() == self.word_space_shrink.to_bits()
    }
}

/// Moves `cursor` past `line` as the fit that composed it did. `line` is a witnessed fit's
/// answer from this cursor over the same clusters.
pub(crate) fn repeat_line(
    clusters: &ClusterArena,
    cursor: &mut LineCursor,
    line: &ComposedLine,
    wrap: u8,
    corrections: &mut impl BreakCorrections,
) -> Result<(), EngineError> {
    cursor.advance(
        &ClusterLineFacts::from(clusters),
        wrap == WRAP_WORD,
        corrections,
        usize::try_from(line.cluster_end).map_err(|_| EngineError::InvalidRequest)?,
        line.hard_break,
    )
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct ComposedLine {
    pub cluster_start: u32,
    pub cluster_end: u32,
    pub text_start: u32,
    pub text_end: u32,
    /// Visible width including any start and end corrections and excluding `hung_advance`.
    pub advance: f64,
    /// Width of the terminating spaces this line still owns but does not charge to
    /// `advance`. Positioning lays them, and in RTL they sit visually first, so the pen
    /// has to discount them or every glyph shifts by their width.
    pub hung_advance: f64,
    pub hard_break: bool,
    /// `R(cluster_start)` charged to this line; zero when a whole-line total replaced it.
    pub start_correction: Correction,
    /// `L(cluster_end)` on top of `start_correction`, or the whole-line total (rule 6).
    pub end_correction: Correction,
}

/// A corrected end's charge: `L(end)` over the seed, or the whole-line total replacing both (rule 6).
#[derive(Clone, Copy)]
enum EndCharge {
    Left(Correction),
    Whole(Correction),
}

impl EndCharge {
    const NONE: Self = Self::Left(Correction::ZERO);
}

/// Running base sums at a candidate end, as main accumulates them; corrections go on top.
#[derive(Clone, Copy, Default)]
struct Base {
    advance: i64,
    space: i64,
}

impl Base {
    const fn new(advance: i64, space: i64) -> Self {
        Self { advance, space }
    }
}

/// The terms charged beyond base widths, applied in one saturation order wherever a width
/// is tested or reported.
#[derive(Clone, Copy)]
struct Charged {
    start: Correction,
    end: Correction,
    seed_trailing: i32,
    end_trailing: i32,
}

impl Charged {
    fn advance(&self, base: i64) -> i64 {
        add(add(base, self.start.advance), self.end.advance)
    }
    fn hung(&self, base: i64) -> i64 {
        add(add(base, self.seed_trailing), self.end_trailing)
    }
    fn visible(&self, trimmed: i64) -> i64 {
        self.advance(trimmed)
            .saturating_sub(i64::from(self.seed_trailing))
            .saturating_sub(i64::from(self.end_trailing))
    }
}

fn add(sum: i64, term: i32) -> i64 {
    sum.saturating_add(i64::from(term))
}

/// A boundary the fitter may break at only by charging its correction.
fn is_corrected(clusters: &ClusterLineFacts<'_>, word_wrap: bool, boundary: usize) -> bool {
    const CORRECTED: u8 = CLUSTER_ALLOWED_BREAK | CLUSTER_BREAK_CORRECTION;
    word_wrap && boundary > 0 && clusters.flags[boundary - 1] & CORRECTED == CORRECTED
}

/// The charge for a line `[start, end)` ending at a corrected boundary: its whole-line total
/// when the head and tail islands overlap, else `L(end)`; none when the font refuses the break.
fn end_charge(
    clusters: &ClusterLineFacts<'_>,
    word_wrap: bool,
    corrections: &mut impl BreakCorrections,
    start: usize,
    end: usize,
) -> Result<Option<EndCharge>, EngineError> {
    let left = corrections.left(end)?;
    if corrections.refused(end) {
        return Ok(None);
    }
    if is_corrected(clusters, word_wrap, start)
        && let Some(whole) = corrections.whole_line(start, end)?
    {
        return Ok(Some(EndCharge::Whole(whole)));
    }
    Ok(Some(EndCharge::Left(left)))
}

/// One line's fit, shared by the scalar, chunk-64, and indexed kernels, which differ only
/// in how they accumulate base sums. Corrections (#216) enter at the seed (rule 1), the
/// first overflow (rule 2), and the settled end (rule 3); without any, it fits as on main.
struct LineFit<'a, C> {
    clusters: &'a ClusterLineFacts<'a>,
    corrections: &'a mut C,
    line_start: usize,
    /// `R(line_start)`: a constant offset added at every test, never folded into the sums.
    seed: Correction,
    max_width_units: Option<i64>,
    word_space_shrink: f64,
    /// Character wrap never charges a correction.
    word_wrap: bool,
    /// Rule 2 is spent once a corrected candidate has been admitted on this line.
    rescued: bool,
    /// The widest width a test admitted and the narrowest one refused: see [`FitWitness`].
    admitted: Cell<i64>,
    refused: Cell<i64>,
    /// The end of the last candidate that overflowed.
    overflowed: usize,
}

impl<C: BreakCorrections> LineFit<'_, C> {
    fn corrected(&self, boundary: usize) -> bool {
        is_corrected(self.clusters, self.word_wrap, boundary)
    }

    /// Whether `width` is inside the measure. Every read of the measure goes through here,
    /// which is what makes the recorded range a proof.
    fn within(&self, width: i64) -> bool {
        let fits = self.max_width_units.is_none_or(|units| width <= units);
        if fits {
            self.admitted.set(self.admitted.get().max(width));
        } else {
            self.refused.set(self.refused.get().min(width));
        }
        fits
    }

    /// The end of `[line_start, end)` with a trailing hard break skipped.
    fn visible_end(&self, end: usize) -> usize {
        let hard = end > self.line_start && self.clusters.flags[end - 1] & CLUSTER_HARD_BREAK != 0;
        end - usize::from(hard)
    }

    fn charged(&self, end: usize, charge: EndCharge) -> Charged {
        let flags = &self.clusters.flags;
        let visible_end = self.visible_end(end);
        let hangs = |index: usize| flags[index] & CLUSTER_HANGS != 0;
        // The seed's delta hangs only while the line is just its terminating run; a
        // whole-line total's only after a hung space.
        match charge {
            EndCharge::Left(left) => Charged {
                start: self.seed,
                end: left,
                seed_trailing: if self.seed.trailing != 0
                    && (self.line_start..visible_end).all(hangs)
                {
                    self.seed.trailing
                } else {
                    0
                },
                end_trailing: left.trailing,
            },
            EndCharge::Whole(whole) => Charged {
                start: Correction::ZERO,
                end: whole,
                seed_trailing: 0,
                end_trailing: if visible_end > self.line_start && hangs(visible_end - 1) {
                    whole.trailing
                } else {
                    0
                },
            },
        }
    }

    /// The chunk-64 and shaping-safe tests: base sums under the seed alone, nothing hung.
    fn fits_seeded(&self, advance: i64, space: i64) -> bool {
        let credit = apply_ratio(add(space, self.seed.space), self.word_space_shrink);
        let width = add(advance, self.seed.advance).saturating_sub(credit);
        self.within(width)
    }

    /// Whether `[line_start, end)` fits: base sums (`hanging` the base terminating space
    /// run) with the seed and `charge` on top; with none, exactly main's test.
    #[inline(never)]
    fn fits(&self, end: usize, base: Base, hanging: i64, charge: EndCharge) -> bool {
        let charged = self.charged(end, charge);
        let hung = charged.hung(hanging);
        let space = add(add(base.space, charged.start.space), charged.end.space);
        // An ideographic space hangs but does not shrink, so what hangs may be wider than the spaces.
        let credit = apply_ratio(space.saturating_sub(hung).max(0), self.word_space_shrink);
        let width = charged
            .advance(base.advance)
            .saturating_sub(hung)
            .saturating_sub(credit);
        self.within(width)
    }

    fn end_charge(&mut self, end: usize) -> Result<Option<EndCharge>, EngineError> {
        end_charge(
            self.clusters,
            self.word_wrap,
            self.corrections,
            self.line_start,
            end,
        )
    }

    /// Rule 2: whether `end` overflows. Only the FIRST overflowing candidate of a line, at
    /// a corrected boundary, is re-tested with its correction charged (greedy, as CSS wraps).
    fn overflows(&mut self, end: usize, base: Base, hanging: i64) -> Result<bool, EngineError> {
        // With no charge and no hung seed the test is main's own plus the seed, through the seeded twin.
        let fits = if self.seed.trailing == 0 {
            self.fits_seeded(
                base.advance.saturating_sub(hanging),
                base.space.saturating_sub(hanging).max(0),
            )
        } else {
            self.fits(end, base, hanging, EndCharge::NONE)
        };
        if fits {
            return Ok(false);
        }
        // Once rescued, the line ends at the rescued candidate whichever later one overflows.
        if self.rescued || !self.corrected(end) {
            return Ok(true);
        }
        // A refused break is no candidate, so it neither overflows nor spends the rescue.
        let Some(charge) = self.end_charge(end)? else {
            return Ok(false);
        };
        self.rescued = self.fits(end, base, hanging, charge);
        Ok(!self.rescued)
    }

    /// Rule 3: the selected candidate must fit with its end charged, else it steps back
    /// through the accepted candidates via `step_back` (an uncorrected one fits as it
    /// stands; a refused one never does). Yields the end, base advance, charge, and fit; when none fit, the
    /// earliest, and nothing when that is refused.
    fn settle(
        &mut self,
        first: (usize, Base),
        mut step_back: impl FnMut((usize, Base)) -> Option<(usize, Base)>,
    ) -> Result<Option<(usize, i64, EndCharge, bool)>, EngineError> {
        let (mut end, mut base) = first;
        loop {
            let corrected = self.corrected(end);
            let charge = if corrected {
                self.end_charge(end)?
            } else {
                Some(EndCharge::NONE)
            };
            let fits = charge.is_some_and(|charge| {
                !corrected
                    || self.fits(
                        end,
                        base,
                        trailing_space_units(self.clusters, self.line_start, end),
                        charge,
                    )
            });
            match (!fits).then(|| step_back((end, base))).flatten() {
                Some(previous) => (end, base) = previous,
                None => return Ok(charge.map(|charge| (end, base.advance, charge, fits))),
            }
        }
    }

    /// Reports the selected line `[line_start, end)` from its base `advance` and seeds the
    /// cursor with `R(end)` (rule 1). The line still CONTAINS its terminating spaces, as
    /// `justifiable_span` assumes, but they contribute no width: they are trimmed one at a
    /// time from the end (main's order, which saturation forbids reordering), then charged.
    fn compose(
        &mut self,
        cursor: &mut LineCursor,
        end: usize,
        advance: i64,
        charge: EndCharge,
    ) -> Result<Option<ComposedLine>, EngineError> {
        let clusters = self.clusters;
        let count = clusters.starts.len();
        if end <= self.line_start || end > count {
            return Err(EngineError::InvalidRequest);
        }
        let mut visible_end = self.visible_end(end);
        let mut visible = advance;
        let mut hung = 0_i64;
        while visible_end > self.line_start && clusters.flags[visible_end - 1] & CLUSTER_HANGS != 0
        {
            let trimmed = clusters.advance_units[visible_end - 1];
            visible = visible.saturating_sub(trimmed);
            hung = hung.saturating_add(trimmed);
            visible_end -= 1;
        }
        let charged = self.charged(end, charge);
        let last = end - 1;
        let hard_break = clusters.flags[last] & CLUSTER_HARD_BREAK != 0;
        let text_end = if hard_break {
            clusters.starts[last]
        } else {
            clusters.ends[last]
        };
        cursor.advance(clusters, self.word_wrap, self.corrections, end, hard_break)?;
        Ok(Some(ComposedLine {
            cluster_start: u32::try_from(self.line_start)
                .map_err(|_| EngineError::ResultTooLarge)?,
            cluster_end: u32::try_from(end).map_err(|_| EngineError::ResultTooLarge)?,
            text_start: clusters.starts[self.line_start],
            text_end,
            advance: scaled_from_layout_units(charged.visible(visible)),
            hung_advance: scaled_from_layout_units(charged.hung(hung)),
            hard_break,
            start_correction: charged.start,
            end_correction: charged.end,
        }))
    }
}

// Counts the chunk-64 skips the scalar fit takes on this thread; the skip tests prove
// a corrected start still consumes whole chunks.
#[cfg(test)]
extern crate std;
#[cfg(test)]
std::thread_local! {
    static CHUNK_SKIPS: core::cell::Cell<usize> = const { core::cell::Cell::new(0) };
    // Counts the fits run on this thread; the reuse tests prove a repeated line runs none.
    static FITS: core::cell::Cell<usize> = const { core::cell::Cell::new(0) };
}

/// The fits run on this thread so far.
#[cfg(test)]
pub(crate) fn fits_run() -> usize {
    FITS.with(core::cell::Cell::get)
}

/// The f64 parity reference for [`layout_next_line_integer`]. The integer fit
/// is authoritative (D-254); this twin exists only so the parity property
/// tests can assert the sub-unit tolerance against an independent
/// formulation, and it is compiled out of the shipped module.
#[cfg(test)]
pub(crate) fn layout_next_line(
    clusters: &ClusterArena,
    cursor: &mut LineCursor,
    max_width: f64,
    wrap: u8,
    word_space_shrink: f64,
) -> Result<Option<ComposedLine>, EngineError> {
    if max_width.is_nan()
        || max_width < 0.0
        || !(0.0..1.0).contains(&word_space_shrink)
        || !matches!(wrap, WRAP_NONE | WRAP_WORD | WRAP_CHARACTER)
    {
        return Err(EngineError::InvalidRequest);
    }
    let count = clusters.starts.len();
    if cursor.cluster > count {
        return Err(EngineError::InvalidRequest);
    }
    if cursor.trailing_empty {
        cursor.trailing_empty = false;
        cursor.cluster = count;
        let text_end = clusters.ends.last().copied().unwrap_or(0);
        let count = u32::try_from(count).map_err(|_| EngineError::ResultTooLarge)?;
        return Ok(Some(ComposedLine {
            cluster_start: count,
            cluster_end: count,
            text_start: text_end,
            text_end,
            advance: 0.0,
            hung_advance: 0.0,
            hard_break: false,
            start_correction: Correction::ZERO,
            end_correction: Correction::ZERO,
        }));
    }
    if cursor.cluster == count {
        return Ok(None);
    }

    let line_start = cursor.cluster;
    let mut advance = 0.0;
    // The parity twin shares the integer fit's single rounding site: the
    // shrink credit is the exactly-applied ratio over the accumulated space
    // sum, rounded half-up once in unit space. Over quantized (dyadic) inputs
    // the sum-in-units conversion below is exact.
    let mut space_pixels = 0.0_f64;
    let mut last_allowed = None;
    let mut last_allowed_advance = 0.0;
    let mut trailing_space_pixels = 0.0_f64;
    let mut last_safe = None;
    let mut last_safe_advance = 0.0;
    let mut selected_end = count;
    let mut selected_advance = 0.0;

    for index in line_start..count {
        let flags = clusters.flags[index];
        if index > line_start && starts_line(flags) {
            last_safe = Some(index);
            last_safe_advance = advance;
        }
        let hard_break = flags & CLUSTER_HARD_BREAK != 0;
        let next_advance = advance + clusters.advances[index];
        // Declared word-space shrink lends back a fraction of the consumed
        // space sum, admitting the word that would otherwise just overflow;
        // the justification pass compresses those spaces to the same bound.
        let next_space_pixels = if flags & CLUSTER_SPACE != 0 {
            space_pixels + clusters.advances[index]
        } else {
            space_pixels
        };
        let shrink_credit =
            super::layout_units::scaled_from_layout_units(super::layout_units::apply_ratio(
                (next_space_pixels * super::layout_units::LAYOUT_UNITS_PER_PIXEL) as i64,
                word_space_shrink,
            ));
        // The f64 parity twin mirrors the integer path exactly, hanging spaces on the
        // same predicate; see the integer loop for why a space cannot overflow.
        let hangs = flags & CLUSTER_HANGS != 0;
        let hanging = if hard_break {
            trailing_space_pixels
        } else {
            0.0
        };
        if wrap != WRAP_NONE
            && !hangs
            && max_width.is_finite()
            && next_advance - hanging - shrink_credit > max_width
            && index > line_start
        {
            if let Some(end) = last_allowed.filter(|end| *end > line_start) {
                selected_end = end;
                selected_advance = last_allowed_advance;
            } else if let Some(end) = last_safe.filter(|end| *end > line_start) {
                selected_end = end;
                selected_advance = last_safe_advance;
            } else {
                advance = next_advance;
                if hard_break || index + 1 == count {
                    selected_end = index + 1;
                    selected_advance = advance;
                    break;
                }
                continue;
            }
            break;
        }
        advance = next_advance;
        space_pixels = next_space_pixels;
        trailing_space_pixels = if hangs {
            trailing_space_pixels + clusters.advances[index]
        } else {
            0.0
        };
        if hard_break {
            selected_end = index + 1;
            selected_advance = advance;
            break;
        }
        let allowed = match wrap {
            WRAP_WORD => flags & CLUSTER_ALLOWED_BREAK != 0,
            WRAP_CHARACTER => index + 1 == count || starts_line(clusters.flags[index + 1]),
            WRAP_NONE => false,
            _ => unreachable!(),
        };
        if allowed {
            last_allowed = Some(index + 1);
            last_allowed_advance = advance;
        }
        if index + 1 == count {
            selected_advance = advance;
        }
    }

    if selected_end <= line_start {
        selected_end = line_start + 1;
        selected_advance = clusters.advances[line_start];
    }
    let mut visible_end = selected_end;
    if visible_end > line_start && clusters.flags[visible_end - 1] & CLUSTER_HARD_BREAK != 0 {
        visible_end -= 1;
    }
    let mut hung_advance = 0.0;
    while visible_end > line_start && clusters.flags[visible_end - 1] & CLUSTER_HANGS != 0 {
        let trimmed = clusters.advances[visible_end - 1];
        selected_advance -= trimmed;
        hung_advance += trimmed;
        visible_end -= 1;
    }
    let last = selected_end - 1;
    let hard_break = clusters.flags[last] & CLUSTER_HARD_BREAK != 0;
    let text_start = clusters.starts[line_start];
    let text_end = if hard_break {
        clusters.starts[last]
    } else {
        clusters.ends[last]
    };
    cursor.cluster = selected_end;
    cursor.trailing_empty = selected_end == count && hard_break;
    Ok(Some(ComposedLine {
        cluster_start: u32::try_from(line_start).map_err(|_| EngineError::ResultTooLarge)?,
        cluster_end: u32::try_from(selected_end).map_err(|_| EngineError::ResultTooLarge)?,
        text_start,
        text_end,
        advance: selected_advance,
        hung_advance,
        hard_break,
        start_correction: Correction::ZERO,
        end_correction: Correction::ZERO,
    }))
}

/// Integer twin of [`layout_next_line`] over the F16.16 advance stream (slice 2a of
/// the integer-layout-units plan). Widths arrive in layout units; advance and
/// space-sum accumulation is exact `i64` arithmetic, which is what admits the
/// chunk-64 kernels in slice 2b. The declared shrink fraction applies to the
/// accumulated space sum exactly — one IEEE f64 multiply and one round-half-up
/// per comparison through [`super::layout_units::apply_ratio`] — replacing the
/// Q16 budget whose 2^-17 relative ratio error grew past the one-unit tolerance
/// for space sums above ~2^16 units and whose `<<16` comparison overflowed i64
/// inside the admitted magnitude range. The parity harness below proves the
/// selection agrees with the f64 fit over quantized inputs, where f64 sums of
/// dyadic F16.16 values are themselves exact; slice 2b inverts authority and this
/// twin replaces the f64 body rather than living beside it.
pub(crate) fn layout_next_line_integer(
    clusters: &ClusterArena,
    cursor: &mut LineCursor,
    max_width_units: Option<i64>,
    wrap: u8,
    word_space_shrink: f64,
    corrections: &mut impl BreakCorrections,
) -> Result<Option<ComposedLine>, EngineError> {
    layout_next_line_integer_facts(
        &ClusterLineFacts::from(clusters),
        cursor,
        max_width_units,
        wrap,
        word_space_shrink,
        corrections,
    )
}

pub(crate) fn layout_next_line_integer_facts(
    clusters: &ClusterLineFacts<'_>,
    cursor: &mut LineCursor,
    max_width_units: Option<i64>,
    wrap: u8,
    word_space_shrink: f64,
    corrections: &mut impl BreakCorrections,
) -> Result<Option<ComposedLine>, EngineError> {
    Ok(layout_next_line_witnessed(
        clusters,
        cursor,
        max_width_units,
        wrap,
        word_space_shrink,
        corrections,
    )?
    .map(|(line, _)| line))
}

/// [`layout_next_line_integer_facts`] with the witness of the fit it ran. The empty line a
/// final hard break owes is not a fit; its witness admits no measure.
pub(crate) fn layout_next_line_witnessed(
    clusters: &ClusterLineFacts<'_>,
    cursor: &mut LineCursor,
    max_width_units: Option<i64>,
    wrap: u8,
    word_space_shrink: f64,
    corrections: &mut impl BreakCorrections,
) -> Result<Option<(ComposedLine, FitWitness)>, EngineError> {
    if max_width_units.is_some_and(|units| units < 0)
        || !(0.0..1.0).contains(&word_space_shrink)
        || !matches!(wrap, WRAP_NONE | WRAP_WORD | WRAP_CHARACTER)
    {
        return Err(EngineError::InvalidRequest);
    }
    let count = clusters.starts.len();
    if cursor.cluster > count || clusters.advance_units.len() != count {
        return Err(EngineError::InvalidRequest);
    }
    if cursor.trailing_empty {
        cursor.trailing_empty = false;
        cursor.cluster = count;
        cursor.start_correction = Correction::ZERO;
        let text_end = clusters.ends.last().copied().unwrap_or(0);
        let count = u32::try_from(count).map_err(|_| EngineError::ResultTooLarge)?;
        return Ok(Some((
            ComposedLine {
                cluster_start: count,
                cluster_end: count,
                text_start: text_end,
                text_end,
                advance: 0.0,
                hung_advance: 0.0,
                hard_break: false,
                start_correction: Correction::ZERO,
                end_correction: Correction::ZERO,
            },
            FitWitness {
                seed: Correction::ZERO,
                wrap,
                word_space_shrink,
                admitted: i64::MAX,
                refused: i64::MIN,
                read_end: count,
            },
        )));
    }
    if cursor.cluster == count {
        return Ok(None);
    }
    #[cfg(test)]
    FITS.with(|fits| fits.set(fits.get() + 1));
    let mut fit = LineFit {
        clusters,
        corrections,
        line_start: cursor.cluster,
        seed: cursor.start_correction,
        max_width_units,
        word_space_shrink,
        word_wrap: wrap == WRAP_WORD,
        rescued: false,
        admitted: Cell::new(0),
        refused: Cell::new(i64::MAX),
        overflowed: 0,
    };
    let indexed = if fit.word_wrap {
        layout_next_word_line_indexed(&mut fit, cursor)?
    } else {
        None
    };
    let line = match indexed {
        Some(line) => Some(line),
        None => {
            // The scalar fit owns the safe and emergency chains and starts rule 2 afresh.
            fit.rescued = false;
            layout_next_line_integer_scalar(&mut fit, cursor, wrap)?
        }
    };
    Ok(line.map(|line| {
        (
            line,
            FitWitness {
                seed: fit.seed,
                wrap,
                word_space_shrink,
                admitted: fit.admitted.get(),
                refused: fit.refused.get(),
                read_end: line.cluster_end.max(fit.overflowed as u32),
            },
        )
    }))
}

fn layout_next_line_integer_scalar<C: BreakCorrections>(
    fit: &mut LineFit<'_, C>,
    cursor: &mut LineCursor,
    wrap: u8,
) -> Result<Option<ComposedLine>, EngineError> {
    let clusters = fit.clusters;
    let count = clusters.starts.len();
    let line_start = fit.line_start;
    let mut scan = ScalarScan::default();
    let mut selected_end = count;
    let mut selected_advance = 0_i64;
    let mut charge = EndCharge::NONE;
    // Chunk-64 fast path (D-245, word wrap only): a chunk whose summary fits in
    // full is consumed with three loads instead of sixty-four iterations. The last
    // break candidate inside a skipped chunk is deferred — resolved only if a break
    // is actually needed and no later scalar candidate superseded it, which the
    // monotonic scan guarantees by clearing the pending entry on any later scalar
    // candidate. Exactness holds because integer chunk sums equal the per-cluster
    // sums.
    let chunk_summaries = wrap == WRAP_WORD
        && clusters.chunk_flags_or.len() == count.div_ceil(super::cluster_state::LAYOUT_CHUNK)
        && clusters.chunk_auxiliary_sums.len() == clusters.chunk_flags_or.len();

    let mut index = line_start;
    while index < count {
        if chunk_summaries && scan.skip_chunk(fit, index) {
            index += super::cluster_state::LAYOUT_CHUNK;
            continue;
        }
        match scan.cluster(fit, index, wrap)? {
            ClusterOutcome::Next => index += 1,
            ClusterOutcome::Break(end, break_advance, break_charge) => {
                selected_end = end;
                selected_advance = break_advance;
                charge = break_charge;
                break;
            }
        }
    }
    // A line that runs off the end of the text — including through a final chunk
    // skip, which never executes the per-cluster tail — selects the full advance.
    if index >= count && selected_end == count {
        selected_advance = scan.advance;
    }

    if selected_end <= line_start {
        selected_end = line_start + 1;
        selected_advance = clusters.advance_units[line_start];
    }
    fit.compose(cursor, selected_end, selected_advance, charge)
}

/// The running sums and break candidates of one scalar line fit.
#[derive(Default)]
struct ScalarScan {
    advance: i64,
    /// The shrinkable space sum accumulates in raw layout units WITHOUT
    /// per-space rounding — a review counterexample showed per-space truncation
    /// selecting earlier breaks than the f64 semantics — and the ratio applies
    /// to the cumulative sum once per overfull test.
    space_units: i64,
    /// The advance of the space run currently sitting at the end of the accumulated line.
    trailing_space_units: i64,
    last_allowed: Option<usize>,
    last_allowed_base: Base,
    last_safe: Option<usize>,
    last_safe_advance: i64,
    first_safe: Option<usize>,
    first_safe_advance: i64,
    /// The last candidate inside a skipped chunk, resolved only if a break is needed.
    pending_allowed: Option<(usize, Base)>,
    pending_safe: Option<(usize, Base)>,
}

/// One cluster's contribution to the scan, before the scan adopts it.
struct ClusterStep {
    hard_break: bool,
    next_advance: i64,
    next_space_units: i64,
    next_trailing_space_units: i64,
    word_segment_end: bool,
    tests_overflow: bool,
    base: Base,
}

/// What one cluster does to the scan.
enum ClusterOutcome {
    /// The line continues past the cluster (an overflowing first word keeps only its advance).
    Next,
    /// The line ends here.
    Break(usize, i64, EndCharge),
}

/// What an overflowing cluster decides.
enum OverflowBreak {
    /// Break at this end, with this advance and end charge.
    At(usize, i64, EndCharge),
    /// No legal break yet: keep the first word intact and move to the next cluster.
    Continue,
}

impl ScalarScan {
    /// Consumes the whole chunk starting at `index` when its summary fits, deferring the last
    /// break candidates inside it. Returns whether it did.
    #[inline(always)]
    fn skip_chunk<C: BreakCorrections>(&mut self, fit: &LineFit<'_, C>, index: usize) -> bool {
        let clusters = fit.clusters;
        if !index.is_multiple_of(super::cluster_state::LAYOUT_CHUNK)
            || index + super::cluster_state::LAYOUT_CHUNK > clusters.starts.len()
        {
            return false;
        }
        let chunk = index / super::cluster_state::LAYOUT_CHUNK;
        let flags_or = clusters.chunk_flags_or[chunk];
        if flags_or & CLUSTER_HARD_BREAK != 0 {
            return false;
        }
        let next_advance = self
            .advance
            .saturating_add(clusters.chunk_advance_sums[chunk]);
        let has_spaces = flags_or & CLUSTER_SPACE != 0;
        let next_space_units = if has_spaces {
            self.space_units
                .saturating_add(clusters.chunk_auxiliary_sums[chunk])
        } else {
            self.space_units
        };
        let fits = if flags_or & CHUNK_NEGATIVE_ADVANCE == 0 {
            fit.fits_seeded(next_advance, next_space_units)
        } else if !has_spaces {
            // The tagged auxiliary is this chunk's maximum advance prefix; preceding
            // spaces contribute constant shrink credit across every local prefix.
            fit.fits_seeded(
                self.advance
                    .saturating_add(clusters.chunk_auxiliary_sums[chunk]),
                self.space_units,
            )
        } else {
            // Spaces plus a negative advance make hanging-space shrink non-monotonic,
            // so this rare mixed chunk uses the exact scalar path.
            false
        };
        if !fits {
            return false;
        }
        #[cfg(test)]
        CHUNK_SKIPS.with(|skips| skips.set(skips.get() + 1));
        let entry = Base::new(self.advance, self.space_units);
        if flags_or & CLUSTER_ALLOWED_BREAK != 0 {
            self.pending_allowed = Some((chunk, entry));
        }
        if flags_or & CLUSTER_SAFE_BEFORE != 0 {
            self.pending_safe = Some((chunk, entry));
        }
        self.trailing_space_units = trailing_space_units_after_chunk(
            clusters,
            index,
            index + super::cluster_state::LAYOUT_CHUNK,
            self.trailing_space_units,
        );
        self.advance = next_advance;
        self.space_units = next_space_units;
        true
    }

    /// Records a shaping-safe boundary before `index`: the first one, and the last that fits.
    #[inline(always)]
    fn record_safe_before<C: BreakCorrections>(
        &mut self,
        fit: &LineFit<'_, C>,
        index: usize,
        wrap: u8,
    ) {
        if self.first_safe.is_none() {
            self.first_safe = Some(index);
            self.first_safe_advance = self.advance;
        }
        let hanging = self.trailing_space_units;
        let fits = wrap != WRAP_WORD
            || fit.fits_seeded(
                self.advance.saturating_sub(hanging),
                self.space_units.saturating_sub(hanging).max(0),
            );
        if fits {
            self.last_safe = Some(index);
            self.last_safe_advance = self.advance;
            self.pending_safe = None;
        }
    }

    #[inline(always)]
    fn step(&self, clusters: &ClusterLineFacts<'_>, index: usize, wrap: u8) -> ClusterStep {
        let count = clusters.starts.len();
        let flags = clusters.flags[index];
        let hard_break = flags & CLUSTER_HARD_BREAK != 0;
        let cluster_advance = clusters.advance_units[index];
        let next_advance = self.advance.saturating_add(cluster_advance);
        let next_space_units = if flags & CLUSTER_SPACE != 0 {
            self.space_units.saturating_add(cluster_advance)
        } else {
            self.space_units
        };
        // A word space at a soft wrap hangs: CSS Text 3 removes it from the line it
        // terminates, and this engine's justification pass already trims it before
        // counting (`justifiable_span`). So a space can never overflow the measure --
        // either the line ends here and the space hangs, or the line continues and the
        // space becomes interior, charged by the next non-space cluster's own test.
        // Testing it would refuse words the line has room for, and did.
        let hangs = flags & CLUSTER_HANGS != 0;
        let next_trailing_space_units = if hangs {
            self.trailing_space_units.saturating_add(cluster_advance)
        } else if hard_break {
            // A hard-break control does not make the spaces immediately before it
            // interior. They still terminate this line and hang from its measure.
            self.trailing_space_units
        } else {
            0
        };
        let word_segment_end = wrap == WRAP_WORD
            && (flags & CLUSTER_ALLOWED_BREAK != 0 || hard_break || index + 1 == count);
        // Word wrap fits completed shaped segments after hanging terminal spaces;
        // character wrap retains its per-cluster overflow test.
        let tests_overflow = match wrap {
            WRAP_WORD => word_segment_end,
            WRAP_CHARACTER => !hangs,
            WRAP_NONE => false,
            _ => unreachable!(),
        };
        ClusterStep {
            hard_break,
            next_advance,
            next_space_units,
            next_trailing_space_units,
            word_segment_end,
            tests_overflow,
            base: Base::new(next_advance, next_space_units),
        }
    }

    /// Scans the cluster at `index`: its safe boundary, its overflow test and its break.
    #[inline(always)]
    fn cluster<C: BreakCorrections>(
        &mut self,
        fit: &mut LineFit<'_, C>,
        index: usize,
        wrap: u8,
    ) -> Result<ClusterOutcome, EngineError> {
        let clusters = fit.clusters;
        let line_start = fit.line_start;
        if index > line_start && starts_line(clusters.flags[index]) {
            self.record_safe_before(fit, index, wrap);
        }
        let step = self.step(clusters, index, wrap);
        if step.tests_overflow && index > line_start && step.overflows(fit, index, wrap)? {
            fit.overflowed = index + 1;
            return match self.overflow_break(fit, index, &step)? {
                OverflowBreak::At(end, advance, charge) => {
                    Ok(ClusterOutcome::Break(end, advance, charge))
                }
                OverflowBreak::Continue => {
                    self.advance = step.next_advance;
                    Ok(ClusterOutcome::Next)
                }
            };
        }
        self.adopt(&step);
        if step.hard_break {
            return Ok(ClusterOutcome::Break(
                index + 1,
                self.advance,
                EndCharge::NONE,
            ));
        }
        if break_allowed_after(clusters, index, wrap) {
            self.record_allowed_after(index);
        }
        Ok(ClusterOutcome::Next)
    }

    /// Takes a cluster that did not overflow into the line.
    #[inline(always)]
    fn adopt(&mut self, step: &ClusterStep) {
        self.advance = step.next_advance;
        self.space_units = step.next_space_units;
        self.trailing_space_units = step.next_trailing_space_units;
    }

    /// Records the allowed break after `index`, superseding any deferred chunk candidate.
    #[inline(always)]
    fn record_allowed_after(&mut self, index: usize) {
        self.last_allowed = Some(index + 1);
        self.last_allowed_base = Base::new(self.advance, self.space_units);
        self.pending_allowed = None;
    }

    /// Chooses the break for a line that overflows at `index`: the last allowed break that
    /// settles, then the safe chain, then the first complete word.
    #[inline(always)]
    fn overflow_break<C: BreakCorrections>(
        &self,
        fit: &mut LineFit<'_, C>,
        index: usize,
        step: &ClusterStep,
    ) -> Result<OverflowBreak, EngineError> {
        let clusters = fit.clusters;
        let line_start = fit.line_start;
        // Rule 3 retracts a selection cluster by cluster to the previous allowed boundary.
        let step_back = |(mut end, mut base): (usize, Base)| {
            while end > line_start + 1 {
                end -= 1;
                let cluster_advance = clusters.advance_units[end];
                base.advance = base.advance.saturating_sub(cluster_advance);
                if clusters.flags[end] & CLUSTER_SPACE != 0 {
                    base.space = base.space.saturating_sub(cluster_advance);
                }
                if clusters.flags[end - 1] & CLUSTER_ALLOWED_BREAK != 0 {
                    return Some((end, base));
                }
            }
            None
        };
        // A pending chunk candidate is always later than any recorded scalar
        // candidate, so it resolves first; the safe chain answers when nothing settles.
        let settled = self
            .pending_allowed
            .and_then(|(chunk, entry)| {
                resolve_last_flagged(clusters, chunk, entry, CLUSTER_ALLOWED_BREAK, line_start)
            })
            .or(self
                .last_allowed
                .filter(|end| *end > line_start)
                .map(|end| (end, self.last_allowed_base)))
            .map(|first| fit.settle(first, step_back))
            .transpose()?
            .flatten();
        if let Some((end, break_advance, break_charge, true)) = settled {
            return Ok(OverflowBreak::At(end, break_advance, break_charge));
        }
        if let Some((end, entry)) = self.pending_safe.and_then(|(chunk, entry)| {
            resolve_last_flagged(clusters, chunk, entry, CLUSTER_SAFE_BEFORE, line_start)
        }) {
            return Ok(OverflowBreak::At(end, entry.advance, EndCharge::NONE));
        }
        if let Some(end) = self.last_safe.filter(|end| *end > line_start) {
            return Ok(OverflowBreak::At(
                end,
                self.last_safe_advance,
                EndCharge::NONE,
            ));
        }
        if let Some(end) = self.first_safe.filter(|end| *end > line_start) {
            // If no shaping-safe boundary fits, break at the first one to minimize overflow.
            return Ok(OverflowBreak::At(
                end,
                self.first_safe_advance,
                EndCharge::NONE,
            ));
        }
        if let Some((end, break_advance, break_charge, false)) = settled {
            return Ok(OverflowBreak::At(end, break_advance, break_charge));
        }
        if !(step.word_segment_end || step.hard_break || index + 1 == clusters.starts.len()) {
            return Ok(OverflowBreak::Continue);
        }
        // With no earlier legal fallback, keep the first complete word intact.
        let (end, break_advance, break_charge, _) = fit
            .settle((index + 1, step.base), |_| None)?
            .ok_or(EngineError::InvalidRequest)?;
        Ok(OverflowBreak::At(end, break_advance, break_charge))
    }
}

impl ClusterStep {
    /// Whether the line through this cluster overflows the measure.
    #[inline(always)]
    fn overflows<C: BreakCorrections>(
        &self,
        fit: &mut LineFit<'_, C>,
        index: usize,
        wrap: u8,
    ) -> Result<bool, EngineError> {
        if wrap == WRAP_WORD {
            return fit.overflows(index + 1, self.base, self.next_trailing_space_units);
        }
        Ok(!fit.within(
            self.next_advance
                .saturating_sub(self.next_trailing_space_units)
                .saturating_sub(apply_ratio(self.next_space_units, fit.word_space_shrink)),
        ))
    }
}

/// Whether a line may break after the cluster at `index` under `wrap`.
#[inline(always)]
fn break_allowed_after(clusters: &ClusterLineFacts<'_>, index: usize, wrap: u8) -> bool {
    match wrap {
        WRAP_WORD => clusters.flags[index] & CLUSTER_ALLOWED_BREAK != 0,
        WRAP_CHARACTER => {
            index + 1 == clusters.starts.len() || starts_line(clusters.flags[index + 1])
        }
        WRAP_NONE => false,
        _ => unreachable!(),
    }
}

/// The sparse word-index twin of the scalar word fit. `None` hands the line to the scalar
/// fit: no index, a line off a record boundary, a first record that overflows even
/// corrected, or a selection whose corrected candidates are all exhausted.
fn layout_next_word_line_indexed<C: BreakCorrections>(
    fit: &mut LineFit<'_, C>,
    cursor: &mut LineCursor,
) -> Result<Option<ComposedLine>, EngineError> {
    let clusters = fit.clusters;
    let line_start = fit.line_start;
    let first_break = clusters
        .word_breaks
        .partition_point(|record| record.cluster_end as usize <= line_start);
    let aligned = first_break
        .checked_sub(1)
        .map_or(line_start == 0, |previous| {
            clusters.word_breaks[previous].cluster_end as usize == line_start
        });
    if clusters.word_breaks.is_empty() || !aligned {
        return Ok(None);
    }
    let mut selected: Option<(usize, usize)> = None;
    let mut base = Base::default();
    for index in first_break..clusters.word_breaks.len() {
        let record = clusters.word_breaks[index];
        let end = usize::try_from(record.cluster_end).map_err(|_| EngineError::InvalidRequest)?;
        let next = Base::new(
            base.advance.saturating_add(i64::from(record.advance_units)),
            base.space.saturating_add(i64::from(record.space_units)),
        );
        if fit.overflows(end, next, trailing_space_units(clusters, line_start, end))? {
            fit.overflowed = end;
            let Some((mut index, end)) = selected else {
                return Ok(None);
            };
            // Rule 3 retracts a selection one record at a time.
            let Some((end, advance, charge, true)) = fit.settle((end, base), |(_, base)| {
                (index > first_break).then(|| {
                    let record = clusters.word_breaks[index];
                    index -= 1;
                    let base = Base::new(
                        base.advance.saturating_sub(i64::from(record.advance_units)),
                        base.space.saturating_sub(i64::from(record.space_units)),
                    );
                    (clusters.word_breaks[index].cluster_end as usize, base)
                })
            })?
            else {
                return Ok(None);
            };
            return fit.compose(cursor, end, advance, charge);
        }
        base = next;
        selected = Some((index, end));
        if clusters.flags[end - 1] & CLUSTER_HARD_BREAK != 0 || end == clusters.starts.len() {
            break;
        }
    }
    let (_, selected_end) = selected.ok_or(EngineError::InvalidRequest)?;
    fit.compose(cursor, selected_end, base.advance, EndCharge::NONE)
}

fn trailing_space_units(clusters: &ClusterLineFacts<'_>, start: usize, mut end: usize) -> i64 {
    if end > start && clusters.flags[end - 1] & CLUSTER_HARD_BREAK != 0 {
        end -= 1;
    }
    let mut trailing = 0_i64;
    while end > start && clusters.flags[end - 1] & CLUSTER_HANGS != 0 {
        trailing = trailing.saturating_add(clusters.advance_units[end - 1]);
        end -= 1;
    }
    trailing
}

/// Returns the exact trailing-space run after a chunk; incoming space carries only through an all-space chunk.
/// No-space chunks clear without reading per-cluster lanes, while other chunks read only their trailing suffix.
fn trailing_space_units_after_chunk(
    clusters: &ClusterLineFacts<'_>,
    start: usize,
    mut end: usize,
    incoming: i64,
) -> i64 {
    if clusters.flags[end - 1] & CLUSTER_HANGS == 0 {
        return 0;
    }
    let mut trailing = 0_i64;
    while end > start && clusters.flags[end - 1] & CLUSTER_HANGS != 0 {
        trailing = trailing.saturating_add(clusters.advance_units[end - 1]);
        end -= 1;
    }
    if end == start {
        incoming.saturating_add(trailing)
    } else {
        trailing
    }
}

/// Resolves the deferred break candidate inside a fully consumed chunk: the LAST
/// cluster carrying `flag`, with the exact prefix sums the scalar loop would have
/// recorded there. Allowed breaks break after their cluster; safe breaks break
/// before theirs, so their prefix excludes the flagged cluster.
fn resolve_last_flagged(
    clusters: &ClusterLineFacts<'_>,
    chunk: usize,
    mut base: Base,
    flag: u8,
    line_start: usize,
) -> Option<(usize, Base)> {
    let start = chunk * super::cluster_state::LAYOUT_CHUNK;
    let end = start + super::cluster_state::LAYOUT_CHUNK;
    let position = (start..end).rev().find(|&index| {
        clusters.flags[index] & flag != 0
            && (flag != CLUSTER_SAFE_BEFORE
                || index > line_start && starts_line(clusters.flags[index]))
    })?;
    let prefix_end = if flag == CLUSTER_SAFE_BEFORE {
        position
    } else {
        position + 1
    };
    for index in start..prefix_end {
        let cluster_advance = clusters.advance_units[index];
        base.advance = base.advance.saturating_add(cluster_advance);
        if clusters.flags[index] & CLUSTER_SPACE != 0 {
            base.space = base.space.saturating_add(cluster_advance);
        }
    }
    let break_at = if flag == CLUSTER_SAFE_BEFORE {
        position
    } else {
        position + 1
    };
    Some((break_at, base))
}

#[cfg(test)]
mod tests {

    use super::*;
    use alloc::vec;

    const SPACE: u8 = CLUSTER_SPACE | CLUSTER_HANGS;

    fn make_clusters(advances: &[f64], flags: &[u8]) -> ClusterArena {
        let count = advances.len();
        let mut clusters = ClusterArena {
            starts: (0..count as u32).collect(),
            ends: (1..=count as u32).collect(),
            advances: advances.to_vec(),
            flags: flags.to_vec(),
            style_indexes: vec![0; count],
            source_runs: vec![0; count],
            font_handles: vec![1; count],
            index_at: (0..=count as u32).collect(),
            ..ClusterArena::default()
        };
        clusters.refresh_layout_units().unwrap();
        clusters
    }

    /// Clusters whose f64 advances are exactly the dyadic values their F16.16
    /// quantization names, so both fits sum identical quantities and f64 addition
    /// itself is exact: the parity obligation of the integer-layout-units plan.
    fn make_quantized_clusters(advances: &[f64], flags: &[u8]) -> ClusterArena {
        let mut clusters = make_clusters(advances, flags);
        for (index, advance) in clusters.advances.iter_mut().enumerate() {
            *advance = scaled_from_layout_units(clusters.advance_units[index]);
        }
        clusters.refresh_layout_units().unwrap();
        clusters.ensure_word_breaks().unwrap();
        clusters
    }

    fn fit_all(
        clusters: &ClusterArena,
        max_width: f64,
        wrap: u8,
        shrink: f64,
    ) -> alloc::vec::Vec<ComposedLine> {
        let mut cursor = LineCursor::default();
        let mut lines = alloc::vec::Vec::new();
        while let Some(line) =
            layout_next_line(clusters, &mut cursor, max_width, wrap, shrink).unwrap()
        {
            lines.push(line);
        }
        lines
    }

    fn fit_all_integer(
        clusters: &ClusterArena,
        max_width_units: Option<i64>,
        wrap: u8,
        shrink: f64,
    ) -> alloc::vec::Vec<ComposedLine> {
        let mut cursor = LineCursor::default();
        let mut lines = alloc::vec::Vec::new();
        while let Some(line) = layout_next_line_integer(
            clusters,
            &mut cursor,
            max_width_units,
            wrap,
            shrink,
            &mut NoCorrections,
        )
        .unwrap()
        {
            lines.push(line);
        }
        lines
    }

    #[test]
    fn integer_fit_matches_the_f64_fit_exactly_across_a_fractional_width_sweep() {
        use super::super::layout_units::layout_units_from_scaled;
        // Word-shaped advances with spaces, an allowed break per word, one hard
        // break, and deliberately non-dyadic raw values that quantization snaps.
        let mut advances = alloc::vec::Vec::new();
        let mut flags = alloc::vec::Vec::new();
        for word in 0..40 {
            let letters = 2 + (word * 7) % 5;
            for letter in 0..letters {
                advances.push(7.31 + f64::from((word * 13 + letter * 3) % 17) * 0.373);
                flags.push(CLUSTER_SAFE_BEFORE);
            }
            advances.push(3.17);
            flags.push(CLUSTER_ALLOWED_BREAK | SPACE);
            if word == 19 {
                advances.push(0.0);
                flags.push(CLUSTER_HARD_BREAK);
            }
        }
        let clusters = make_quantized_clusters(&advances, &flags);
        for wrap in [WRAP_WORD, WRAP_CHARACTER, WRAP_NONE] {
            let mut width = 11.0_f64;
            while width < 260.0 {
                // The constraint quantizes once at the boundary; both fits then
                // consume identical dyadic quantities and must agree bit for bit.
                let width_units = layout_units_from_scaled(width);
                let scalar = fit_all(&clusters, scaled_from_layout_units(width_units), wrap, 0.0);
                let integer = fit_all_integer(&clusters, Some(width_units), wrap, 0.0);
                assert_eq!(integer, scalar, "wrap {wrap} width {width}");
                width += 0.107;
            }
        }
        // Unconstrained width agrees as well.
        assert_eq!(
            fit_all_integer(&clusters, None, WRAP_WORD, 0.0),
            fit_all(&clusters, f64::INFINITY, WRAP_WORD, 0.0),
        );
    }

    #[test]
    fn a_space_before_the_last_cluster_does_not_hang_from_a_line_that_holds_both() {
        // The last cluster of a text is a required break, but it is visible: "a b" is 25 wide
        // and does not fit in 24.
        use super::super::layout_units::layout_units_from_scaled;

        let clusters = || {
            make_quantized_clusters(
                &[10.0, 5.0, 10.0],
                &[
                    CLUSTER_SAFE_BEFORE,
                    CLUSTER_ALLOWED_BREAK | SPACE,
                    CLUSTER_SAFE_BEFORE,
                ],
            )
        };
        let (indexed, mut scalar) = (clusters(), clusters());
        scalar.word_breaks.clear();
        scalar.chunk_flags_or.clear();
        for clusters in [&indexed, &scalar] {
            for (width, ends) in [(24.0, vec![2, 3]), (25.0, vec![3])] {
                let lines = fit_all_integer(
                    clusters,
                    Some(layout_units_from_scaled(width)),
                    WRAP_WORD,
                    0.0,
                );
                let drawn: alloc::vec::Vec<_> = lines.iter().map(|line| line.cluster_end).collect();
                assert_eq!(drawn, ends, "width {width}");
            }
        }
    }

    #[test]
    fn exact_integer_fit_edge_is_inclusive_and_stable() {
        let full_width_units = 39_000_001_i64;
        let first_word_units = 6_553_600_i64;
        let mut advances = vec![0.0; 65];
        advances[0] = scaled_from_layout_units(first_word_units);
        advances[64] = scaled_from_layout_units(full_width_units - first_word_units);
        let mut flags = vec![0; 65];
        flags[0] = CLUSTER_ALLOWED_BREAK;
        let indexed = make_quantized_clusters(&advances, &flags);
        assert!(!indexed.word_breaks.is_empty());
        let mut scalar = make_quantized_clusters(&advances, &flags);
        scalar.word_breaks.clear();
        scalar.chunk_flags_or.clear();

        for (width_units, expected_end) in [
            (full_width_units - 1, 1),
            (full_width_units, 65),
            (full_width_units + 1, 65),
        ] {
            for clusters in [&indexed, &scalar] {
                let line = layout_next_line_integer(
                    clusters,
                    &mut LineCursor::default(),
                    Some(width_units),
                    WRAP_WORD,
                    0.0,
                    &mut NoCorrections,
                )
                .unwrap()
                .unwrap();
                assert_eq!(line.cluster_end, expected_end, "width {width_units}");
            }
        }
    }

    #[test]
    fn a_break_without_an_opportunity_does_not_count_the_space_that_hangs() {
        let clusters = make_clusters(
            &[1.0; 5],
            &[
                CLUSTER_SAFE_BEFORE,
                CLUSTER_SAFE_BEFORE,
                CLUSTER_SAFE_BEFORE | SPACE,
                CLUSTER_SAFE_BEFORE,
                CLUSTER_SAFE_BEFORE,
            ],
        );
        let line = layout_next_line_integer(
            &clusters,
            &mut LineCursor::default(),
            Some(2 * 65_536),
            WRAP_WORD,
            0.0,
            &mut NoCorrections,
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            (line.cluster_end, line.advance, line.hung_advance),
            (3, 2.0, 1.0)
        );
    }

    #[test]
    fn an_all_space_chunk_carries_the_incoming_trailing_run() {
        use super::super::cluster_state::LAYOUT_CHUNK;

        let mut advances = vec![0.0; LAYOUT_CHUNK];
        let flags = vec![SPACE; LAYOUT_CHUNK];
        advances[LAYOUT_CHUNK - 1] = 1.0;
        let clusters = make_clusters(&advances, &flags);

        assert_eq!(
            trailing_space_units_after_chunk(
                &ClusterLineFacts::from(&clusters),
                0,
                LAYOUT_CHUNK,
                -2 * 65_536,
            ),
            -65_536,
        );
    }

    #[test]
    fn dense_negative_chunks_match_scalar_and_f64_without_a_word_sidecar() {
        use super::super::{cluster_state::LAYOUT_CHUNK, layout_units::layout_units_from_scaled};

        let count = LAYOUT_CHUNK * 5;
        let mut advances = vec![1.0; count];
        let mut flags = vec![CLUSTER_SAFE_BEFORE | CLUSTER_ALLOWED_BREAK; count];
        flags[20] |= SPACE;
        advances[80] = -3.0;
        advances[150] = 0.0;
        flags[150] = CLUSTER_SAFE_BEFORE | CLUSTER_HARD_BREAK;
        advances[200] = -0.25;
        flags[200] |= SPACE;

        let dense = make_quantized_clusters(&advances, &flags);
        assert!(dense.word_breaks.is_empty());
        assert_eq!(dense.word_breaks.capacity(), 0);
        assert_eq!(
            dense.word_sidecar_mode,
            crate::engine::cluster_state::WordSidecarMode::Dense
        );
        assert!(dense.chunk_flags_or[1] & CHUNK_NEGATIVE_ADVANCE != 0);
        assert_eq!(dense.chunk_flags_or[1] & SPACE, 0);
        assert_eq!(dense.chunk_auxiliary_sums[1], 60 * 65_536);
        assert_eq!(
            dense.chunk_flags_or[3] & (CHUNK_NEGATIVE_ADVANCE | SPACE),
            CHUNK_NEGATIVE_ADVANCE | SPACE,
        );
        assert_eq!(dense.chunk_auxiliary_sums[3], -16_384);

        let mut scalar = make_quantized_clusters(&advances, &flags);
        scalar.chunk_flags_or.clear();
        for width in [1.0_f64, 7.0, 31.0, 63.0, 127.0, 511.0] {
            let width_units = layout_units_from_scaled(width);
            for shrink in [0.0_f64, 0.25, 0.61] {
                let reference = fit_all(
                    &dense,
                    scaled_from_layout_units(width_units),
                    WRAP_WORD,
                    shrink,
                );
                assert_eq!(
                    fit_all_integer(&dense, Some(width_units), WRAP_WORD, shrink),
                    reference,
                    "chunk width {width} shrink {shrink}",
                );
                assert_eq!(
                    fit_all_integer(&scalar, Some(width_units), WRAP_WORD, shrink),
                    reference,
                    "scalar width {width} shrink {shrink}",
                );
            }
        }

        let word_pointer = dense.word_breaks.as_ptr();
        let word_capacity = dense.word_breaks.capacity();
        let chunk_pointer = dense.chunk_auxiliary_sums.as_ptr();
        let chunk_capacity = dense.chunk_auxiliary_sums.capacity();
        for width in 1..=256 {
            let mut cursor = LineCursor::default();
            let mut line_count = 0;
            while let Some(line) = layout_next_line_integer(
                &dense,
                &mut cursor,
                Some(i64::from(width) * 65_536),
                WRAP_WORD,
                0.37,
                &mut NoCorrections,
            )
            .unwrap()
            {
                assert!(line.cluster_end > line.cluster_start);
                line_count += 1;
            }
            assert!(line_count > 0);
        }
        assert_eq!(dense.word_breaks.as_ptr(), word_pointer);
        assert_eq!(dense.word_breaks.capacity(), word_capacity);
        assert_eq!(dense.chunk_auxiliary_sums.as_ptr(), chunk_pointer);
        assert_eq!(dense.chunk_auxiliary_sums.capacity(), chunk_capacity);
    }

    #[test]
    fn a_space_before_a_hard_break_hangs_like_any_other_terminating_space() {
        // "ab\n": four units of ink, a one-unit space, then the hard break. At width 4 the
        // visible ink is exactly the measure, so the paragraph is one hard-broken line
        // plus the trailing empty line the hard break implies. Charging the space would
        // overflow at the hard-break cluster and split the line in two.
        let clusters = make_clusters(
            &[4.0, 1.0, 0.0],
            &[
                0,
                CLUSTER_ALLOWED_BREAK | SPACE,
                CLUSTER_HARD_BREAK | CLUSTER_SAFE_BEFORE,
            ],
        );
        let lines = fit_all(&clusters, 4.0, WRAP_WORD, 0.0);
        assert_eq!(
            lines.len(),
            2,
            "one hard-broken line and its trailing empty line"
        );
        assert_eq!(
            lines[0].cluster_end, 3,
            "the hard break belongs to the line it ends"
        );
        assert_eq!(
            lines[0].advance, 4.0,
            "the space before the hard break hangs"
        );
        assert!(lines[0].hard_break);

        // The integer fit is authoritative and must agree exactly.
        let integer = fit_all_integer(
            &clusters,
            Some(super::super::layout_units::layout_units_from_scaled(4.0)),
            WRAP_WORD,
            0.0,
        );
        assert_eq!(integer, lines);
    }

    #[test]
    fn composes_word_character_and_unwrapped_lines_without_allocating() {
        let clusters = make_clusters(
            &[4.0, 4.0, 4.0, 4.0],
            &[
                CLUSTER_SAFE_BEFORE,
                CLUSTER_SAFE_BEFORE | CLUSTER_ALLOWED_BREAK,
                CLUSTER_SAFE_BEFORE,
                CLUSTER_SAFE_BEFORE,
            ],
        );
        let mut cursor = LineCursor::default();
        assert_eq!(
            layout_next_line(&clusters, &mut cursor, 10.0, WRAP_WORD, 0.0).unwrap(),
            Some(ComposedLine {
                cluster_start: 0,
                cluster_end: 2,
                text_start: 0,
                text_end: 2,
                advance: 8.0,
                hung_advance: 0.0,
                hard_break: false,
                start_correction: Correction::ZERO,
                end_correction: Correction::ZERO,
            })
        );
        assert_eq!(
            layout_next_line(&clusters, &mut cursor, 10.0, WRAP_WORD, 0.0)
                .unwrap()
                .unwrap()
                .cluster_end,
            4
        );
        assert_eq!(
            layout_next_line(&clusters, &mut cursor, 10.0, WRAP_WORD, 0.0).unwrap(),
            None
        );

        let mut character = LineCursor::default();
        assert_eq!(
            layout_next_line(&clusters, &mut character, 5.0, WRAP_CHARACTER, 0.0)
                .unwrap()
                .unwrap()
                .cluster_end,
            1
        );
        let mut unwrapped = LineCursor::default();
        assert_eq!(
            layout_next_line(&clusters, &mut unwrapped, 1.0, WRAP_NONE, 0.0)
                .unwrap()
                .unwrap()
                .advance,
            16.0
        );

        let unsafe_boundary = make_clusters(
            &[4.0, 4.0, 4.0],
            &[CLUSTER_SAFE_BEFORE, 0, CLUSTER_SAFE_BEFORE],
        );
        let mut unsafe_cursor = LineCursor::default();
        let line = layout_next_line(&unsafe_boundary, &mut unsafe_cursor, 5.0, WRAP_WORD, 0.0)
            .unwrap()
            .unwrap();
        assert_eq!((line.cluster_end, line.advance), (2, 8.0));

        let oversized = make_clusters(&[7.0, 3.0], &[CLUSTER_SAFE_BEFORE, CLUSTER_SAFE_BEFORE]);
        let mut oversized_cursor = LineCursor::default();
        let line = layout_next_line(&oversized, &mut oversized_cursor, 5.0, WRAP_WORD, 0.0)
            .unwrap()
            .unwrap();
        assert_eq!((line.cluster_end, line.advance), (1, 7.0));
    }

    // ---- Break corrections (#216) ------------------------------------------------------

    use alloc::collections::BTreeMap;

    const UNIT: f64 = 1.0 / 65_536.0;

    /// A fixed correction table: `L`/`R` per corrected boundary and optional whole-line
    /// totals per `(start, end)` pair. Counts every fetch so tests can prove the fitter
    /// only asks where a corrected break is evaluated.
    #[derive(Default)]
    struct TableCorrections {
        left: BTreeMap<usize, Correction>,
        right: BTreeMap<usize, Correction>,
        whole: BTreeMap<(usize, usize), Correction>,
        fetches: usize,
    }

    impl BreakCorrections for TableCorrections {
        fn left(&mut self, boundary: usize) -> Result<Correction, EngineError> {
            self.fetches += 1;
            Ok(self.left.get(&boundary).copied().unwrap_or_default())
        }

        fn right(&mut self, boundary: usize) -> Result<Correction, EngineError> {
            self.fetches += 1;
            Ok(self.right.get(&boundary).copied().unwrap_or_default())
        }

        fn whole_line(
            &mut self,
            start: usize,
            end: usize,
        ) -> Result<Option<Correction>, EngineError> {
            Ok(self.whole.get(&(start, end)).copied())
        }
    }

    const fn units(advance: i32, space: i32, trailing: i32) -> Correction {
        Correction {
            advance,
            space,
            trailing,
        }
    }

    fn fit_all_corrected(
        clusters: &ClusterArena,
        max_width_units: Option<i64>,
        shrink: f64,
        corrections: &mut impl BreakCorrections,
    ) -> alloc::vec::Vec<ComposedLine> {
        let mut cursor = LineCursor::default();
        let mut lines = alloc::vec::Vec::new();
        while let Some(line) = layout_next_line_integer(
            clusters,
            &mut cursor,
            max_width_units,
            WRAP_WORD,
            shrink,
            corrections,
        )
        .unwrap()
        {
            lines.push(line);
        }
        lines
    }

    fn is_corrected(clusters: &ClusterArena, end: usize) -> bool {
        const BOTH: u8 = CLUSTER_ALLOWED_BREAK | CLUSTER_BREAK_CORRECTION;
        end > 0 && clusters.flags[end - 1] & BOTH == BOTH
    }

    #[derive(Debug, Default, PartialEq, Eq)]
    struct ReferenceStats {
        /// Rule 2: first-overflowing candidates admitted by their own correction.
        rescues: usize,
        /// Rule 3: selections that stepped back at least once.
        step_backs: usize,
        /// Rule 3 exhausted: no candidate fit; the earliest was charged.
        exhausted: usize,
        /// Lines priced from a whole-line total (rule 6).
        whole_lines: usize,
    }

    /// Which correction a candidate's width was computed with.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Charge {
        Plain,
        Left(Correction),
        Whole(Correction),
    }

    /// One candidate line `[start, end)` priced from first principles: base cluster
    /// sums plus the seed `R(start)` plus `L(end)`, or base plus the whole-line total
    /// when both islands overlap (the total REPLACES seed and `L`). The hung width is
    /// the terminating space run; the seed's trailing delta counts only while the line
    /// is nothing but that run, the whole-line trailing delta only when the line ends
    /// in hung space. All sums saturate in `i64`: base sums first, in cluster order,
    /// then each correction term. The reported visible width trims the terminating
    /// spaces off the base advance one cluster at a time from the end — main's order,
    /// which saturating arithmetic does not let us reorder — before the corrections.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    struct CandidateWidth {
        /// Hung terminating width including corrections.
        hung: i64,
        /// Width charged against the measure.
        effective: i64,
        /// Reported visible width.
        visible: i64,
        start_correction: Correction,
        end_correction: Correction,
    }

    /// The brute-force word fit the three kernels must reproduce. It shares no helper
    /// with the fitter: every candidate is priced from scratch, and the plan's greedy
    /// rules are applied literally — seed with `R(start)`; test on base widths; at the
    /// FIRST overflowing candidate, and at most once per line, re-test a corrected
    /// boundary with its correction and accept it if that fits; the selected candidate
    /// must fit with its correction or the selection steps back through the accepted
    /// candidates; when none fits, the earliest is charged. The corpus must carry no
    /// shaping-safe flags, so main's safe chain never engages.
    fn reference_word_lines(
        clusters: &ClusterArena,
        max_width_units: Option<i64>,
        shrink: f64,
        table: &TableCorrections,
    ) -> (alloc::vec::Vec<ComposedLine>, ReferenceStats) {
        assert!(
            clusters
                .flags
                .iter()
                .all(|flags| flags & CLUSTER_SAFE_BEFORE == 0),
            "the reference models no safe chain"
        );
        let count = clusters.starts.len();
        let flagged = |index: usize, flag: u8| clusters.flags[index] & flag != 0;
        let corrected = |end: usize| {
            end > 0
                && flagged(end - 1, CLUSTER_ALLOWED_BREAK)
                && flagged(end - 1, CLUSTER_BREAK_CORRECTION)
        };
        let overflows = |width: i64| max_width_units.is_some_and(|units| width > units);

        // Price `[start, end)` under one charge.
        let price = |start: usize, end: usize, seed: Correction, charge: Charge| {
            let mut base_advance = 0_i64;
            let mut base_space = 0_i64;
            for index in start..end {
                base_advance = base_advance.saturating_add(clusters.advance_units[index]);
                if flagged(index, SPACE) {
                    base_space = base_space.saturating_add(clusters.advance_units[index]);
                }
            }
            let mut visible_end = end;
            if visible_end > start && flagged(visible_end - 1, CLUSTER_HARD_BREAK) {
                visible_end -= 1;
            }
            let ends_in_space = visible_end > start && flagged(visible_end - 1, SPACE);
            let mut base_trailing = 0_i64;
            let mut base_visible = base_advance;
            while visible_end > start && flagged(visible_end - 1, SPACE) {
                let trimmed = clusters.advance_units[visible_end - 1];
                base_trailing = base_trailing.saturating_add(trimmed);
                base_visible = base_visible.saturating_sub(trimmed);
                visible_end -= 1;
            }
            let only_spaces = visible_end == start;
            let seed_trailing = if only_spaces {
                i64::from(seed.trailing)
            } else {
                0
            };
            let add = |sum: i64, term: i32| sum.saturating_add(i64::from(term));
            let (total, space, hung, visible, start_correction, end_correction) = match charge {
                Charge::Plain => (
                    add(base_advance, seed.advance),
                    add(base_space, seed.space),
                    base_trailing.saturating_add(seed_trailing),
                    add(base_visible, seed.advance).saturating_sub(seed_trailing),
                    seed,
                    Correction::ZERO,
                ),
                Charge::Left(left) => (
                    add(add(base_advance, seed.advance), left.advance),
                    add(add(base_space, seed.space), left.space),
                    add(base_trailing.saturating_add(seed_trailing), left.trailing),
                    add(add(base_visible, seed.advance), left.advance)
                        .saturating_sub(seed_trailing)
                        .saturating_sub(i64::from(left.trailing)),
                    seed,
                    left,
                ),
                Charge::Whole(whole) => {
                    let whole_trailing = if ends_in_space {
                        i64::from(whole.trailing)
                    } else {
                        0
                    };
                    (
                        add(base_advance, whole.advance),
                        add(base_space, whole.space),
                        base_trailing.saturating_add(whole_trailing),
                        add(base_visible, whole.advance).saturating_sub(whole_trailing),
                        Correction::ZERO,
                        whole,
                    )
                }
            };
            CandidateWidth {
                hung,
                effective: total
                    .saturating_sub(hung)
                    .saturating_sub(apply_ratio(space.saturating_sub(hung), shrink)),
                visible,
                start_correction,
                end_correction,
            }
        };
        // The charge a corrected end owes on a line from `start`.
        let charge_of = |start: usize, end: usize| {
            if corrected(start)
                && let Some(whole) = table.whole.get(&(start, end))
            {
                Charge::Whole(*whole)
            } else {
                Charge::Left(table.left.get(&end).copied().unwrap_or_default())
            }
        };

        let mut lines = alloc::vec::Vec::new();
        let mut stats = ReferenceStats::default();
        let mut start = 0_usize;
        let mut seed = Correction::ZERO;
        while start < count {
            let mut accepted: alloc::vec::Vec<usize> = alloc::vec::Vec::new();
            let mut rescued = false;
            let mut selection = None;
            let mut settle = false;
            for index in start..count {
                let end = index + 1;
                let required = flagged(index, CLUSTER_HARD_BREAK);
                let allowed = flagged(index, CLUSTER_ALLOWED_BREAK);
                if (allowed || required || end == count)
                    && index > start
                    && overflows(price(start, end, seed, Charge::Plain).effective)
                {
                    let rescue = !rescued
                        && corrected(end)
                        && !overflows(price(start, end, seed, charge_of(start, end)).effective);
                    if rescue {
                        rescued = true;
                        stats.rescues += 1;
                    } else {
                        selection = Some(accepted.last().copied().unwrap_or(end));
                        settle = true;
                        break;
                    }
                }
                if required {
                    selection = Some(end);
                    break;
                }
                if allowed {
                    accepted.push(end);
                }
                if end == count {
                    selection = Some(end);
                }
            }
            let mut end = selection.expect("every line selects an end");
            let mut charge = Charge::Plain;
            if settle {
                let mut remaining = accepted
                    .iter()
                    .position(|candidate| *candidate == end)
                    .map_or(0, |at| at + 1);
                let first = end;
                while corrected(end) {
                    charge = charge_of(start, end);
                    if !overflows(price(start, end, seed, charge).effective) {
                        break;
                    }
                    if remaining <= 1 {
                        stats.exhausted += 1;
                        break;
                    }
                    stats.step_backs += usize::from(end == first);
                    remaining -= 1;
                    end = accepted[remaining - 1];
                    charge = Charge::Plain;
                }
            }
            stats.whole_lines += usize::from(matches!(charge, Charge::Whole(_)));

            let width = price(start, end, seed, charge);
            let last = end - 1;
            let hard_break = flagged(last, CLUSTER_HARD_BREAK);
            lines.push(ComposedLine {
                cluster_start: start as u32,
                cluster_end: end as u32,
                text_start: clusters.starts[start],
                text_end: if hard_break {
                    clusters.starts[last]
                } else {
                    clusters.ends[last]
                },
                advance: scaled_from_layout_units(width.visible),
                hung_advance: scaled_from_layout_units(width.hung),
                hard_break,
                start_correction: width.start_correction,
                end_correction: width.end_correction,
            });
            seed = if corrected(end) {
                table.right.get(&end).copied().unwrap_or_default()
            } else {
                Correction::ZERO
            };
            start = end;
            if start == count && hard_break {
                let text_end = clusters.ends.last().copied().unwrap_or(0);
                lines.push(ComposedLine {
                    cluster_start: count as u32,
                    cluster_end: count as u32,
                    text_start: text_end,
                    text_end,
                    advance: 0.0,
                    hung_advance: 0.0,
                    hard_break: false,
                    start_correction: Correction::ZERO,
                    end_correction: Correction::ZERO,
                });
            }
        }
        (lines, stats)
    }

    /// Deterministic 64-bit LCG; `next_below(n)` is uniform enough for a fixture.
    struct Lcg(u64);

    impl Lcg {
        fn next(&mut self) -> u64 {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            self.0 >> 33
        }

        fn below(&mut self, bound: u64) -> u64 {
            self.next() % bound
        }

        fn signed(&mut self, magnitude: i64) -> i32 {
            (self.below(2 * magnitude as u64 + 1) as i64 - magnitude) as i32
        }
    }

    /// A prose-shaped corpus without safe flags: words of one to six clusters, a hung
    /// space at most word ends, some space-free word ends, a hard break now and then, and
    /// `CLUSTER_BREAK_CORRECTION` on about a third of the allowed boundaries. Advances are
    /// whole layout units so quantization is exact.
    fn corrected_corpus(seed: u64, target: usize) -> (alloc::vec::Vec<f64>, alloc::vec::Vec<u8>) {
        let mut random = Lcg(seed);
        let mut advances = alloc::vec::Vec::new();
        let mut flags = alloc::vec::Vec::new();
        while advances.len() < target {
            let letters = 1 + random.below(6) as usize;
            for _ in 0..letters {
                advances.push((4 * 65_536 + random.below(6 * 65_536) as i64) as f64 * UNIT);
                flags.push(0);
            }
            let corrected = if random.below(3) == 0 {
                CLUSTER_BREAK_CORRECTION
            } else {
                0
            };
            if random.below(5) == 0 {
                *flags.last_mut().unwrap() |= CLUSTER_ALLOWED_BREAK | corrected;
            } else {
                advances.push((2 * 65_536 + random.below(2 * 65_536) as i64) as f64 * UNIT);
                flags.push(CLUSTER_ALLOWED_BREAK | SPACE | corrected);
            }
            if random.below(40) == 0 {
                advances.push(0.0);
                flags.push(CLUSTER_HARD_BREAK);
            }
        }
        (advances, flags)
    }

    /// Corrections for every corrected boundary of `clusters`: mostly a fraction of a
    /// word either way, occasionally far too wide to ever fit (exhaustion), plus whole-line
    /// totals for a sample of `(start, end)` pairs.
    fn random_table(seed: u64, clusters: &ClusterArena) -> TableCorrections {
        let mut random = Lcg(seed);
        let mut table = TableCorrections::default();
        let corrected: alloc::vec::Vec<usize> = (1..=clusters.starts.len())
            .filter(|end| is_corrected(clusters, *end))
            .collect();
        for &end in &corrected {
            let wide = random.below(12) == 0;
            let left = if wide {
                units(20 * 65_536, 0, 0)
            } else {
                units(
                    random.signed(3 * 65_536),
                    random.signed(65_536),
                    random.signed(65_536 / 2),
                )
            };
            table.left.insert(end, left);
            table.right.insert(
                end,
                units(
                    random.signed(2 * 65_536),
                    random.signed(65_536 / 2),
                    random.signed(65_536 / 4),
                ),
            );
        }
        for (position, &start) in corrected.iter().enumerate() {
            for &end in corrected.iter().skip(position + 1).take(3) {
                if random.below(2) == 0 {
                    table.whole.insert(
                        (start, end),
                        units(
                            random.signed(4 * 65_536),
                            random.signed(65_536),
                            random.signed(65_536 / 2),
                        ),
                    );
                }
            }
        }
        table
    }

    fn three_kernels(advances: &[f64], flags: &[u8]) -> [(ClusterArena, &'static str); 3] {
        let indexed = make_quantized_clusters(advances, flags);
        assert!(
            !indexed.word_breaks.is_empty(),
            "the corpus must be sparse enough to index"
        );
        let mut chunked = make_quantized_clusters(advances, flags);
        chunked.word_breaks.clear();
        assert!(
            chunked.chunk_flags_or.len() >= 8,
            "the corpus must span chunks"
        );
        let mut scalar = make_quantized_clusters(advances, flags);
        scalar.word_breaks.clear();
        scalar.chunk_flags_or.clear();
        [
            (indexed, "indexed"),
            (chunked, "chunked"),
            (scalar, "scalar"),
        ]
    }

    fn chunk_skips() -> usize {
        CHUNK_SKIPS.with(|skips| skips.get())
    }

    #[test]
    fn a_zero_table_leaves_every_kernel_bit_identical_to_the_uncorrected_fit() {
        let (advances, flags) = corrected_corpus(7, 12 * super::super::cluster_state::LAYOUT_CHUNK);
        for (clusters, name) in three_kernels(&advances, &flags) {
            assert!((1..=clusters.starts.len()).any(|end| is_corrected(&clusters, end)));
            for width in [40.0_f64, 97.3, 233.0, 610.5, 1_597.0] {
                let width_units = super::super::layout_units::layout_units_from_scaled(width);
                for shrink in [0.0_f64, 0.31] {
                    let mut empty = TableCorrections::default();
                    let uncorrected =
                        fit_all_integer(&clusters, Some(width_units), WRAP_WORD, shrink);
                    let zeroed =
                        fit_all_corrected(&clusters, Some(width_units), shrink, &mut empty);
                    assert_eq!(zeroed, uncorrected, "{name} width {width} shrink {shrink}");
                    assert!(zeroed.iter().all(|line| {
                        line.start_correction == Correction::ZERO
                            && line.end_correction == Correction::ZERO
                    }));
                    let reference =
                        reference_word_lines(&clusters, Some(width_units), shrink, &empty).0;
                    assert_eq!(
                        zeroed, reference,
                        "{name} width {width} shrink {shrink} against the reference"
                    );
                }
            }
        }
    }

    #[test]
    fn a_random_table_keeps_scalar_chunked_and_indexed_fits_on_the_reference() {
        let chunk = super::super::cluster_state::LAYOUT_CHUNK;
        let mut total = ReferenceStats::default();
        for seed in [1_u64, 2, 3, 5, 8] {
            let (advances, flags) = corrected_corpus(seed, 14 * chunk);
            for (clusters, name) in three_kernels(&advances, &flags) {
                for width in [37.0_f64, 91.7, 150.0, 333.3, 800.0, 2_500.0] {
                    let width_units = super::super::layout_units::layout_units_from_scaled(width);
                    for shrink in [0.0_f64, 0.27] {
                        let mut table = random_table(seed * 31 + 11, &clusters);
                        let (expected, stats) =
                            reference_word_lines(&clusters, Some(width_units), shrink, &table);
                        let skips_before = chunk_skips();
                        let lines =
                            fit_all_corrected(&clusters, Some(width_units), shrink, &mut table);
                        assert_eq!(
                            lines, expected,
                            "{name} seed {seed} width {width} shrink {shrink}"
                        );
                        if name == "chunked" && width >= 800.0 {
                            assert!(chunk_skips() > skips_before, "{name} must skip chunks");
                        }
                        total.rescues += stats.rescues;
                        total.step_backs += stats.step_backs;
                        total.exhausted += stats.exhausted;
                        total.whole_lines += stats.whole_lines;
                    }
                }
            }
        }
        assert!(
            total.rescues > 0,
            "rule 2 never admitted a candidate: {total:?}"
        );
        assert!(total.step_backs > 0, "rule 3 never stepped back: {total:?}");
        assert!(
            total.exhausted > 0,
            "rule 3 never exhausted a line: {total:?}"
        );
        assert!(
            total.whole_lines > 0,
            "rule 6 never priced a line: {total:?}"
        );
        // Unconstrained width composes one line per paragraph, uncorrected.
        let (advances, flags) = corrected_corpus(13, 8 * chunk);
        for (clusters, name) in three_kernels(&advances, &flags) {
            let mut table = random_table(99, &clusters);
            assert_eq!(
                fit_all_corrected(&clusters, None, 0.0, &mut table),
                reference_word_lines(&clusters, None, 0.0, &table).0,
                "{name} unconstrained"
            );
        }
    }

    /// A witness is a claim about every measure in its range, so each fit is re-run at the
    /// range's edges, just outside them and at measures near the fitted one. Wherever the
    /// witness says the fit repeats, the refit must compose the same line and leave the
    /// same cursor, across the corrected rules, both wraps, shrink and all three kernels.
    #[test]
    fn a_witnessed_fit_repeats_at_every_measure_its_witness_admits() {
        let chunk = super::super::cluster_state::LAYOUT_CHUNK;
        let (mut repeated, mut changed) = (0_usize, 0_usize);
        for seed in [1_u64, 2, 3, 5, 8] {
            let (advances, flags) = corrected_corpus(seed, 14 * chunk);
            for (clusters, name) in three_kernels(&advances, &flags) {
                let facts = ClusterLineFacts::from(&clusters);
                for (wrap, shrink) in [(WRAP_WORD, 0.0), (WRAP_WORD, 0.27), (WRAP_CHARACTER, 0.0)] {
                    let mut table = random_table(seed * 31 + 11, &clusters);
                    let mut random = Lcg(seed ^ 0x51ed);
                    for width in [37.0_f64, 91.7, 150.0, 333.3, 800.0] {
                        let units = super::super::layout_units::layout_units_from_scaled(width);
                        let mut cursor = LineCursor::default();
                        loop {
                            let start = cursor;
                            let Some((line, witness)) = layout_next_line_witnessed(
                                &facts,
                                &mut cursor,
                                Some(units),
                                wrap,
                                shrink,
                                &mut table,
                            )
                            .unwrap() else {
                                break;
                            };
                            if start.trailing_empty {
                                assert!(!witness.repeats(start, Some(units), wrap, shrink));
                                continue;
                            }
                            assert!(witness.repeats(start, Some(units), wrap, shrink));
                            let probes = [
                                witness.admitted,
                                witness.admitted - 1,
                                witness.refused.saturating_sub(1),
                                witness.refused,
                                units + i64::from(random.signed(12 * 65_536)),
                                units + i64::from(random.signed(65_536)),
                            ];
                            for probe in probes.into_iter().filter(|probe| *probe >= 0) {
                                let mut refit_cursor = start;
                                let refit = layout_next_line_witnessed(
                                    &facts,
                                    &mut refit_cursor,
                                    Some(probe),
                                    wrap,
                                    shrink,
                                    &mut table,
                                )
                                .unwrap()
                                .map(|(line, _)| line);
                                if !witness.repeats(start, Some(probe), wrap, shrink) {
                                    changed += usize::from(refit != Some(line));
                                    continue;
                                }
                                assert_eq!(
                                    refit,
                                    Some(line),
                                    "{name} seed {seed} wrap {wrap} shrink {shrink} width \
                                     {width} probe {probe} from {start:?}"
                                );
                                let mut moved = start;
                                repeat_line(&clusters, &mut moved, &line, wrap, &mut table)
                                    .unwrap();
                                assert_eq!(moved, refit_cursor, "{name} seed {seed}");
                                repeated += 1;
                            }
                        }
                    }
                }
            }
        }
        assert!(repeated > 10_000, "few fits repeated: {repeated}");
        assert!(changed > 1_000, "few probes changed a line: {changed}");
    }

    /// A seeded line whose base advance saturates: 1,024 clusters of 2^53 units (the
    /// sum reaches 2^63 and saturates to `i64::MAX`) after a one-unit word, the cursor
    /// seeded with `R = (1, 0, 0)` from a corrected break, the final boundary corrected
    /// with a zero whole-line total, and a measure of `i64::MAX - 1`. The saturated
    /// base cannot be recovered by subtracting the seed from a seeded running sum: the
    /// whole-line total is priced from the base itself, overflows, and the line breaks
    /// at the one-unit word.
    #[test]
    fn a_saturated_base_prices_a_whole_line_total_from_the_base_itself() {
        let count = 2 + 1_024;
        let mut advances = alloc::vec![(1_u64 << 53) as f64 * UNIT; count];
        advances[0] = UNIT;
        advances[1] = UNIT;
        let mut flags = alloc::vec![0_u8; count];
        flags[0] = CLUSTER_ALLOWED_BREAK | CLUSTER_BREAK_CORRECTION;
        flags[1] = CLUSTER_ALLOWED_BREAK;
        flags[count - 1] = CLUSTER_ALLOWED_BREAK | CLUSTER_BREAK_CORRECTION;
        let chunked = make_quantized_clusters(&advances, &flags);
        assert!(
            chunked.word_breaks.is_empty(),
            "the i32 sidecar cannot hold 2^53"
        );
        let mut scalar = make_quantized_clusters(&advances, &flags);
        scalar.chunk_flags_or.clear();
        for (clusters, name) in [(&chunked, "chunked"), (&scalar, "scalar")] {
            let mut table = TableCorrections::default();
            table.whole.insert((1, count), Correction::ZERO);
            let mut cursor = LineCursor {
                cluster: 1,
                trailing_empty: false,
                start_correction: units(1, 0, 0),
            };
            let line = layout_next_line_integer(
                clusters,
                &mut cursor,
                Some(i64::MAX - 1),
                WRAP_WORD,
                0.0,
                &mut table,
            )
            .unwrap()
            .unwrap();
            assert_eq!(line.cluster_end, 2, "{name}: {line:?}");
            assert_eq!(line.advance, scaled_from_layout_units(2), "{name}");
            assert_eq!(line.start_correction, units(1, 0, 0), "{name}");
            assert_eq!(line.end_correction, Correction::ZERO, "{name}");
        }
    }
}
