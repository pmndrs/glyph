//! Lines under, over and through the text.
//!
//! A decoration is a rectangle in the paragraph's own coordinates, drawn before the glyphs or
//! after them. Its line knows its place along the inline axis and how far it is from the
//! baseline, so moving a line moves only what a renderer reads. The rows are few: every update
//! writes the ones that differ where they are.

use super::*;
use crate::engine::{
    codec::BATCH_MATERIAL, codec_gather::DECORATION_STABLE_ID_BASE,
    positioning::same_decoration_group,
};

const ROW_F32S: usize = 7;
const ROW_U32S: usize = 4;

/// Consecutive glyphs of one line, one font and one look, that lines run along.
#[derive(Clone, Copy)]
struct Stretch {
    style: ResolvedStyle,
    font: u16,
    start: f64,
    end: f64,
    /// Its glyphs, counted in drawing order from the line's first.
    glyph_start: u32,
    glyph_end: u32,
}

/// One rectangle of a line.
#[derive(Clone, Copy, Debug, Default)]
struct Decoration {
    kind: u32,
    style: u8,
    color: u32,
    material: u32,
    inline_start: f32,
    inline_extent: f32,
    /// From the baseline up, before the offset down that the style asks for.
    above: f64,
    offset: f32,
    block_extent: f32,
    glyph_start: u32,
    glyph_end: u32,
}

/// What the decoration program reads of one rectangle, by the place of its lanes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DecorationRow {
    /// Bits of the inline start, the block start, the inline extent, the block extent, the
    /// baseline, and the layout indices of the first and the last glyph.
    pub f32s: [u32; ROW_F32S],
    /// Transform index, stable id, colour, and the kind with the style eight bits up.
    pub u32s: [u32; ROW_U32S],
    pub material: u32,
}

impl DecorationRow {
    pub(super) fn ink(&self) -> [f32; 4] {
        let [inline, block, width, height] =
            [0, 1, 2, 3].map(|lane| f32::from_bits(self.f32s[lane]));
        [inline, block, inline + width, block + height]
    }
}

#[derive(Default)]
pub(super) struct Decorations {
    /// In line order; a line has `FlatLine::decorations` of them.
    kept: Vec<Decoration>,
    /// Of the lines being placed.
    placed: Vec<Decoration>,
    /// How many of them the lines before the one being placed have.
    line_start: usize,
    open: Option<Stretch>,
    /// Glyphs laid out so far on the line being placed.
    glyphs: u32,
    rows: Vec<DecorationRow>,
    pub table: Option<FlatTable>,
    /// Before the glyphs and after them. Their records are rows.
    draws: [Vec<FlatDraw>; 2],
}

fn finite(value: f64) -> Flat<f32> {
    let value = value as f32;
    value
        .is_finite()
        .then_some(value)
        .ok_or(EngineError::InvalidRequest.into())
}

impl Decorations {
    /// Drops the rectangles. The rows and draws stay, for the next ones to take over.
    pub fn clear(&mut self) {
        self.kept.clear();
    }

    /// Leaves nothing drawn, and nothing known of what the table holds.
    pub fn forget(&mut self) {
        self.kept.clear();
        self.rows.clear();
        self.draws = Default::default();
    }

    pub fn is_empty(&self) -> bool {
        self.kept.is_empty() && self.rows.is_empty()
    }

    /// Starts to place lines.
    pub fn begin(&mut self) {
        self.placed.clear();
        self.line_start = 0;
        self.glyphs = 0;
        self.open = None;
    }

    /// Ends the line being placed. Returns how many rectangles it has.
    pub fn end_line(&mut self, fonts: &Fonts) -> Flat<u32> {
        self.close(fonts)?;
        self.glyphs = 0;
        let end = self.placed.len();
        Ok((end - core::mem::replace(&mut self.line_start, end)) as u32)
    }

    /// Puts the rectangles of the placed ones of `all` lines where the ones were that they replace.
    pub fn keep(&mut self, all: &[FlatLine], placed: Range<usize>) -> Flat<()> {
        if self.kept.is_empty() && self.placed.is_empty() {
            return Ok(());
        }
        let count = |lines: &[FlatLine]| -> usize {
            lines.iter().map(|line| line.decorations as usize).sum()
        };
        let old = count(&all[..placed.start])..self.kept.len() - count(&all[placed.end..]);
        splice(&mut self.kept, old, &self.placed)
    }

    /// The rectangles of a stretch, in the order that they are drawn.
    fn close(&mut self, fonts: &Fonts) -> Flat<()> {
        let Some(open) = self.open.take() else {
            return Ok(());
        };
        let style = open.style;
        let metrics = fonts
            .metrics(open.font.into())
            .ok_or(EngineError::InvalidRequest)?;
        let inline_start = finite(open.start)?;
        let inline_extent = finite((open.end - open.start).max(0.0))?;
        if inline_extent == 0.0 {
            return Ok(());
        }
        let size = if style.decoration_font_size > 0.0 {
            style.decoration_font_size
        } else {
            style.font_size
        };
        let scale = f64::from(size) / f64::from(metrics.units_per_em);
        let (line, through) = (metrics.underline_thickness, metrics.strikeout_size);
        for (kind, position, thickness) in [
            (DECORATION_UNDERLINE, metrics.underline_position, line),
            (DECORATION_OVERLINE, metrics.ascender, line),
            (DECORATION_LINE_THROUGH, metrics.strikeout_position, through),
        ] {
            if style.decoration_flags & kind == 0 {
                continue;
            }
            let thickness = if style.decoration_thickness > 0.0 {
                f64::from(style.decoration_thickness)
            } else {
                f64::from(thickness) * scale
            };
            grow(&mut self.placed, 1)?;
            self.placed.push(Decoration {
                kind,
                style: style.decoration_style,
                color: style.decoration_rgba,
                material: style.material_id,
                inline_start,
                inline_extent,
                above: f64::from(position) * scale,
                offset: style.decoration_offset,
                block_extent: finite(thickness.max(0.0))?,
                glyph_start: open.glyph_start,
                // Without a glyph of its own it names the one laid out next.
                glyph_end: open.glyph_end.saturating_sub(1).max(open.glyph_start),
            });
        }
        Ok(())
    }

    /// Goes on along the line by a cluster of `glyphs` glyphs between two pen positions.
    fn extend(
        &mut self,
        fonts: &Fonts,
        style: &ResolvedStyle,
        font: u16,
        glyphs: u32,
        (start, end): (f64, f64),
    ) -> Flat<()> {
        let glyph_start = self.glyphs;
        self.glyphs += glyphs;
        if let Some(open) = &mut self.open
            && style.decoration_flags != 0
            && fonts.get(open.font).shaping == fonts.get(font).shaping
            && same_decoration_group(&open.style, style)
        {
            (open.end, open.glyph_end) = (end, self.glyphs);
            return Ok(());
        }
        self.close(fonts)?;
        if style.decoration_flags != 0 {
            self.open = Some(Stretch {
                style: *style,
                font,
                start,
                end,
                glyph_start,
                glyph_end: self.glyphs,
            });
        }
        Ok(())
    }
}

/// What to decorate of a line.
pub(super) enum Part {
    /// Clusters whose own glyphs are drawn, and their level.
    Clusters(Range<usize>, u8),
    Island(usize),
}

impl FlatParagraph {
    /// The rows of the decoration table that are drawn. The first ones go under the glyphs.
    pub fn decoration_rows(&self) -> &[DecorationRow] {
        &self.decorations.rows
    }
    pub fn decoration_table(&self) -> Option<&FlatTable> {
        self.decorations.table.as_ref()
    }
    /// The draws under the glyphs and over them.
    pub fn decoration_draws(&self) -> &[Vec<FlatDraw>; 2] {
        &self.decorations.draws
    }

    /// Whether there are decorations, or were before this edit.
    pub(super) fn has_decorations(&self) -> bool {
        self.styles.decorated || !self.decorations.is_empty()
    }

    /// Runs the lines of the text along `part` of the line being placed, which starts at `pen`.
    pub(super) fn decorate(&mut self, part: Part, mut pen: f64) -> Flat<()> {
        if !self.has_decorations() {
            return Ok(());
        }
        let (decorations, fonts) = (&mut self.decorations, &self.fonts);
        match part {
            Part::Clusters(clusters, level) => {
                for offset in 0..clusters.len() {
                    let cluster = if level & 1 != 0 {
                        clusters.end - 1 - offset
                    } else {
                        clusters.start + offset
                    };
                    if self.flags[cluster] & CLUSTER_HARD_BREAK != 0 {
                        continue;
                    }
                    let text = self.bounds[cluster];
                    let start = pen;
                    pen += self.advances[cluster];
                    decorations.extend(
                        fonts,
                        &self.styles.at(text).style,
                        font_at(&self.runs, text),
                        self.glyph_counts[cluster],
                        (start, pen),
                    )?;
                }
                Ok(())
            }
            Part::Island(island) => {
                self.islands
                    .walk(lanes!(self), island, |cluster, glyphs, span| {
                        let text = self.bounds[cluster];
                        decorations.extend(
                            fonts,
                            &self.styles.at(text).style,
                            font_at(&self.runs, text),
                            glyphs,
                            (pen + span.0, pen + span.1),
                        )
                    })
            }
        }
    }

    /// Writes the rows that differ from what the table holds, and works the draws out again.
    pub(super) fn write_decorations(&mut self, context: &FlatContext<'_>) -> Flat<()> {
        let Some(program) = context.codec.decoration_program(context.capability_set) else {
            return Ok(());
        };
        if self.decorations.is_empty() {
            return Ok(());
        }
        let indexed = usize::from(program.f32_input_count) > ROW_F32S - 2;
        let mut row = 0;
        let mut changed: Option<Range<usize>> = None;
        let mut under = 0;
        for over in [false, true] {
            let (mut at, mut glyphs) = (0, 0);
            for line in &self.lines {
                let count = line.decorations as usize;
                for own in &self.decorations.kept[at..at + count] {
                    if (own.kind == DECORATION_LINE_THROUGH) != over {
                        continue;
                    }
                    let baseline = line.top + line.above;
                    let index = |glyph: u32| {
                        if indexed {
                            (glyphs + glyph) as f32
                        } else {
                            0.0
                        }
                    };
                    let next = DecorationRow {
                        f32s: [
                            own.inline_start,
                            finite(baseline - own.above + f64::from(own.offset))?,
                            own.inline_extent,
                            own.block_extent,
                            finite(baseline)?,
                            index(own.glyph_start),
                            index(own.glyph_end),
                        ]
                        .map(f32::to_bits),
                        u32s: [
                            self.owner.transform_index,
                            DECORATION_STABLE_ID_BASE | row as u32,
                            own.color,
                            own.kind | u32::from(own.style) << 8,
                        ],
                        material: own.material,
                    };
                    let rows = &mut self.decorations.rows;
                    if rows.get(row) != Some(&next) {
                        if row == rows.len() {
                            grow(rows, 1)?;
                            rows.push(next);
                        }
                        rows[row] = next;
                        changed = Some(changed.map_or(row, |changed| changed.start)..row + 1);
                    }
                    row += 1;
                }
                at += count;
                if indexed {
                    let segments = &self.segments[line.segments()];
                    glyphs += segments.iter().map(|own| own.glyph_count).sum::<u32>();
                }
            }
            if !over {
                under = row;
            }
        }
        self.decorations.rows.truncate(row);
        if let Some(changed) = changed {
            self.encode_decorations(context, program, changed)?;
        }
        let by_material = program.draw_key_mask & BATCH_MATERIAL != 0;
        for (pass, rows) in [0..under, under..row].into_iter().enumerate() {
            let mut fresh = Vec::new();
            for at in rows {
                let next = FlatDraw {
                    id: 0,
                    technique: program.technique.0,
                    program_variant: program.variant,
                    resource: NOTHING_READ,
                    material: if by_material {
                        self.decorations.rows[at].material
                    } else {
                        0
                    },
                    record_start: at as u32,
                    record_count: 1,
                };
                draws::push(&mut fresh, next)?;
            }
            draws::name(context, &self.decorations.draws[pass], &mut fresh)?;
            self.decorations.draws[pass] = fresh;
        }
        Ok(())
    }

    fn encode_decorations(
        &mut self,
        context: &FlatContext<'_>,
        program: &ProgramDescriptor,
        changed: Range<usize>,
    ) -> Flat<()> {
        let table = match &mut self.decorations.table {
            Some(table) => table,
            none => none.insert(FlatTable::new(context, program)?),
        };
        table.reach(changed.end)?;
        self.dirty
            .decorations
            .mark(changed.start as u32..changed.end as u32);
        let rows = &self.decorations.rows[changed.clone()];
        // A lane past the ones a rectangle has is zero.
        let f32s: Vec<Vec<f32>> = (0..usize::from(program.f32_input_count))
            .map(|lane| {
                let lane = |row: &DecorationRow| row.f32s.get(lane).copied().unwrap_or(0);
                rows.iter().map(|row| f32::from_bits(lane(row))).collect()
            })
            .collect();
        let u32s: Vec<Vec<u32>> = (0..usize::from(program.u32_input_count))
            .map(|lane| {
                let lane = |row: &DecorationRow| row.u32s.get(lane).copied().unwrap_or(0);
                rows.iter().map(lane).collect()
            })
            .collect();
        let f32_fields: Vec<&[f32]> = f32s.iter().map(Vec::as_slice).collect();
        let u32_fields: Vec<&[u32]> = u32s.iter().map(Vec::as_slice).collect();
        table.execute(
            context,
            program,
            SemanticInputBatch {
                f32_fields: &f32_fields,
                u32_fields: &u32_fields,
                record_count: rows.len(),
            },
            changed.start,
        )
    }
}

/// A decoration is drawn without a raster.
const NOTHING_READ: FontResource = FontResource {
    id: 0,
    generation: 0,
    kind: 0,
    reference: 0,
};
