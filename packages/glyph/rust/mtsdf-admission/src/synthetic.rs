//! Outlines that hold, one each, a way of drawing a fill that the kernel has got wrong or that
//! reducing an outline to its boundary has to get right, framed as the baker frames a glyph
//! (64 texels per em, an 8-texel range) and held to the fill of their outline.
//!
//! Font files are not needed for these: the defect is a property of the outline, and an outline
//! written out here cannot drift with a font release.

use core::convert::Infallible;

use pmndrs_glyph_mtsdf_core::{Bounds, MtsdfGenerator, OutlineSink, OutlineSource};

use crate::{
    Agreement, EM_SIZE, GlyphFraming, OutlineCommand, OutlineCommand::*, PIXEL_RANGE,
    emit_commands, fill_outline_of, measure,
};

pub struct SyntheticOutline {
    pub id: &'static str,
    units_per_em: f32,
    commands: &'static [OutlineCommand],
}

/// A diagonal stroke on a bar, drawn as one contour that overshoots into the bar and doubles
/// back, crossing itself at (240, 115) inside the fill.
const SELF_CROSSING_JUNCTION: &[OutlineCommand] = &[
    Move(100.0, 0.0),
    Line(100.0, 110.0),
    Line(410.0, 640.0),
    Line(590.0, 640.0),
    Line(220.0, 85.0),
    Line(205.0, 115.0),
    Line(650.0, 115.0),
    Line(650.0, 0.0),
    Close,
];

/// A square with a counter whose contour crosses itself and sheds a loop that turns against it,
/// inside the surrounding fill.
const COUNTER_TURNING_LOOP: &[OutlineCommand] = &[
    Move(0.0, 0.0),
    Line(800.0, 0.0),
    Line(800.0, 800.0),
    Line(0.0, 800.0),
    Close,
    Move(240.0, 240.0),
    Line(240.0, 560.0),
    Line(560.0, 560.0),
    Line(560.0, 200.0),
    Line(600.0, 240.0),
    Close,
];

/// A bar through a ring of quadratics: lines crossing curves between two contours.
const BAR_THROUGH_RING: &[OutlineCommand] = &[
    Move(100.0, 400.0),
    Quad(100.0, 700.0, 400.0, 700.0),
    Quad(700.0, 700.0, 700.0, 400.0),
    Quad(700.0, 100.0, 400.0, 100.0),
    Quad(100.0, 100.0, 100.0, 400.0),
    Close,
    Move(220.0, 400.0),
    Quad(220.0, 220.0, 400.0, 220.0),
    Quad(580.0, 220.0, 580.0, 400.0),
    Quad(580.0, 580.0, 400.0, 580.0),
    Quad(220.0, 580.0, 220.0, 400.0),
    Close,
    Move(40.0, 360.0),
    Line(40.0, 440.0),
    Line(760.0, 440.0),
    Line(760.0, 360.0),
    Close,
];

/// Two cubic discs that overlap: cubics crossing cubics between two contours.
const OVERLAPPING_DISCS: &[OutlineCommand] = &[
    Move(100.0, 400.0),
    Cubic(100.0, 566.0, 234.0, 700.0, 400.0, 700.0),
    Cubic(566.0, 700.0, 700.0, 566.0, 700.0, 400.0),
    Cubic(700.0, 234.0, 566.0, 100.0, 400.0, 100.0),
    Cubic(234.0, 100.0, 100.0, 234.0, 100.0, 400.0),
    Close,
    Move(450.0, 430.0),
    Cubic(450.0, 568.0, 562.0, 680.0, 700.0, 680.0),
    Cubic(838.0, 680.0, 950.0, 568.0, 950.0, 430.0),
    Cubic(950.0, 292.0, 838.0, 180.0, 700.0, 180.0),
    Cubic(562.0, 180.0, 450.0, 292.0, 450.0, 430.0),
    Close,
];

/// Two boxes that share a stretch of one edge and overlap nowhere.
const ABUTTING_BOXES: &[OutlineCommand] = &[
    Move(100.0, 100.0),
    Line(100.0, 700.0),
    Line(500.0, 700.0),
    Line(500.0, 100.0),
    Close,
    Move(500.0, 220.0),
    Line(500.0, 580.0),
    Line(900.0, 580.0),
    Line(900.0, 220.0),
    Close,
];

/// Two overlapping boxes whose bottom edges lie on the same line.
const COLLINEAR_OVERLAP: &[OutlineCommand] = &[
    Move(100.0, 100.0),
    Line(100.0, 700.0),
    Line(600.0, 700.0),
    Line(600.0, 100.0),
    Close,
    Move(300.0, 100.0),
    Line(300.0, 500.0),
    Line(900.0, 500.0),
    Line(900.0, 100.0),
    Close,
];

/// One cubic that crosses itself, closed by a line: the loop and the body turn opposite ways.
const CUBIC_LOOP: &[OutlineCommand] = &[
    Move(100.0, 100.0),
    Cubic(1300.0, 900.0, -300.0, 900.0, 900.0, 100.0),
    Close,
];

/// The same cubic under a box that covers its crossing, so the crossing lies inside the fill.
const CUBIC_LOOP_IN_FILL: &[OutlineCommand] = &[
    Move(100.0, 100.0),
    Cubic(1300.0, 900.0, -300.0, 900.0, 900.0, 100.0),
    Close,
    Move(300.0, 50.0),
    Line(700.0, 50.0),
    Line(700.0, 450.0),
    Line(300.0, 450.0),
    Close,
];

/// Manrope Bold `2` (glyph 543, 2,000 units per em): the stroke crosses itself where the diagonal
/// meets the foot, at about (383, 229).
const MANROPE_BOLD_TWO: &[OutlineCommand] = &[
    Move(100.0, 2.0),
    Line(100.0, 212.0),
    Line(716.0, 761.0),
    Quad(788.0, 825.0, 816.0, 882.0),
    Quad(844.0, 939.0, 844.0, 992.0),
    Quad(844.0, 1064.0, 813.0, 1120.5),
    Quad(782.0, 1177.0, 727.5, 1210.0),
    Quad(673.0, 1243.0, 602.0, 1243.0),
    Quad(527.0, 1243.0, 469.5, 1208.5),
    Quad(412.0, 1174.0, 380.0, 1117.0),
    Quad(348.0, 1060.0, 350.0, 994.0),
    Line(102.0, 994.0),
    Quad(102.0, 1138.0, 166.5, 1245.0),
    Quad(231.0, 1352.0, 344.5, 1411.0),
    Quad(458.0, 1470.0, 607.0, 1470.0),
    Quad(745.0, 1470.0, 855.0, 1408.5),
    Quad(965.0, 1347.0, 1028.0, 1238.5),
    Quad(1091.0, 1130.0, 1091.0, 989.0),
    Quad(1091.0, 886.0, 1063.0, 816.0),
    Quad(1035.0, 746.0, 979.5, 687.0),
    Quad(924.0, 628.0, 842.0, 556.0),
    Line(405.0, 169.0),
    Line(383.0, 229.0),
    Line(1091.0, 229.0),
    Line(1091.0, 2.0),
    Close,
];

/// Manrope Bold `3` (glyph 544): the stroke crosses itself twice at the middle junction.
const MANROPE_BOLD_THREE: &[OutlineCommand] = &[
    Move(552.0, -27.0),
    Quad(444.0, -27.0, 348.0, 15.0),
    Quad(252.0, 57.0, 181.5, 134.0),
    Quad(111.0, 211.0, 80.0, 316.0),
    Line(313.0, 379.0),
    Quad(338.0, 293.0, 404.5, 246.5),
    Quad(471.0, 200.0, 551.0, 201.0),
    Quad(622.0, 201.0, 678.0, 234.0),
    Quad(734.0, 267.0, 766.0, 323.5),
    Quad(798.0, 380.0, 798.0, 450.0),
    Quad(798.0, 557.0, 729.0, 629.0),
    Quad(660.0, 701.0, 551.0, 701.0),
    Quad(518.0, 701.0, 486.5, 692.0),
    Quad(455.0, 683.0, 426.0, 667.0),
    Line(316.0, 857.0),
    Line(800.0, 1271.0),
    Line(821.0, 1213.0),
    Line(136.0, 1213.0),
    Line(136.0, 1440.0),
    Line(1019.0, 1440.0),
    Line(1019.0, 1212.0),
    Line(630.0, 838.0),
    Line(628.0, 909.0),
    Quad(759.0, 900.0, 851.5, 836.0),
    Quad(944.0, 772.0, 993.5, 671.0),
    Quad(1043.0, 570.0, 1043.0, 450.0),
    Quad(1043.0, 314.0, 976.5, 206.0),
    Quad(910.0, 98.0, 798.5, 35.5),
    Quad(687.0, -27.0, 552.0, -27.0),
    Close,
];

/// Two boxes apart, drawn opposite ways round: both are filled, with the fill on the left of one
/// and on the right of the other. Mirrored components come out this way.
const OPPOSITE_BOXES: &[OutlineCommand] = &[
    Move(100.0, 100.0),
    Line(100.0, 700.0),
    Line(400.0, 700.0),
    Line(400.0, 100.0),
    Close,
    Move(600.0, 100.0),
    Line(900.0, 100.0),
    Line(900.0, 700.0),
    Line(600.0, 700.0),
    Close,
];

/// A box inside a box, drawn the same way round: the inner one lies wholly inside the fill.
const BOX_IN_FILL: &[OutlineCommand] = &[
    Move(100.0, 100.0),
    Line(100.0, 700.0),
    Line(900.0, 700.0),
    Line(900.0, 100.0),
    Close,
    Move(300.0, 300.0),
    Line(300.0, 500.0),
    Line(700.0, 500.0),
    Line(700.0, 300.0),
    Close,
];

/// A box drawn twice.
const BOX_TWICE: &[OutlineCommand] = &[
    Move(100.0, 100.0),
    Line(100.0, 700.0),
    Line(900.0, 700.0),
    Line(900.0, 100.0),
    Close,
    Move(900.0, 700.0),
    Line(900.0, 100.0),
    Line(100.0, 100.0),
    Line(100.0, 700.0),
    Close,
];

/// A box whose outline holds edges that enclose nothing, as icon fonts export them: a line of
/// no length, a curve that runs out along its own line and back, and a hairline contour of two
/// lines over each other.
const BOX_WITH_SPIKES: &[OutlineCommand] = &[
    Move(100.0, 100.0),
    Line(100.0, 700.0),
    Line(100.0, 700.0),
    Quad(80.0, 700.0, 500.0, 700.0),
    Line(900.0, 700.0),
    Line(900.0, 100.0),
    Close,
    Move(300.0, 400.0),
    Line(700.0, 380.0),
    Close,
];

/// Two blades that share both tips and cross once just beside the lower one, which leaves a
/// lens between them a hundredth of a unit wide. Amiri's ligatures meet this way.
const CROSSING_BESIDE_A_SHARED_VERTEX: &[OutlineCommand] = &[
    Move(500.0, 100.0),
    Quad(100.0, 400.0, 500.0, 700.0),
    Quad(560.0, 400.0, 501.0, 100.5),
    Quad(500.5, 100.0, 500.0, 100.0),
    Close,
    Move(500.0, 100.0),
    Quad(500.5, 100.2, 501.0, 100.5),
    Quad(900.0, 400.0, 500.0, 700.0),
    Quad(440.0, 400.0, 500.0, 100.0),
    Close,
];

static SYNTHETIC_OUTLINES: &[SyntheticOutline] = &[
    outline("self-crossing-junction", 1_000.0, SELF_CROSSING_JUNCTION),
    outline("counter-turning-loop", 1_000.0, COUNTER_TURNING_LOOP),
    outline("bar-through-ring", 1_000.0, BAR_THROUGH_RING),
    outline("overlapping-discs", 1_000.0, OVERLAPPING_DISCS),
    outline("abutting-boxes", 1_000.0, ABUTTING_BOXES),
    outline("collinear-overlap", 1_000.0, COLLINEAR_OVERLAP),
    outline("cubic-loop", 1_000.0, CUBIC_LOOP),
    outline("cubic-loop-in-fill", 1_000.0, CUBIC_LOOP_IN_FILL),
    outline("opposite-boxes", 1_000.0, OPPOSITE_BOXES),
    outline("box-in-fill", 1_000.0, BOX_IN_FILL),
    outline("box-twice", 1_000.0, BOX_TWICE),
    outline("box-with-spikes", 1_000.0, BOX_WITH_SPIKES),
    outline(
        "crossing-beside-a-shared-vertex",
        1_000.0,
        CROSSING_BESIDE_A_SHARED_VERTEX,
    ),
    outline("manrope-bold-two", 2_000.0, MANROPE_BOLD_TWO),
    outline("manrope-bold-three", 2_000.0, MANROPE_BOLD_THREE),
];

const fn outline(
    id: &'static str,
    units_per_em: f32,
    commands: &'static [OutlineCommand],
) -> SyntheticOutline {
    SyntheticOutline {
        id,
        units_per_em,
        commands,
    }
}

pub fn synthetic_outlines() -> &'static [SyntheticOutline] {
    SYNTHETIC_OUTLINES
}

impl SyntheticOutline {
    /// Whether the generator followed the outline to the boundary of its fill.
    pub fn bounds_its_fill(&self) -> bool {
        MtsdfGenerator::default()
            .read_outline(self)
            .is_ok_and(|outline| outline.bounds_its_fill())
    }

    /// The field the baker's default framing generates, measured against the outline's fill.
    pub fn agreement(&self) -> Option<Agreement> {
        let framing = GlyphFraming::new(self.bounds(), self.units_per_em, EM_SIZE, PIXEL_RANGE)?;
        let frame = framing.frame();
        let mut generator = MtsdfGenerator::default();
        let mut outline = generator.read_outline(self).ok()?;
        let field = outline
            .generate_mtsdf_with_transform(framing.region, framing.transform)
            .ok()?;
        Some(measure(
            field,
            &frame,
            &fill_outline_of(self.commands, frame.units_per_texel_x),
        ))
    }
}

impl OutlineSource for SyntheticOutline {
    type Error = Infallible;

    fn units_per_em(&self) -> f32 {
        self.units_per_em
    }

    /// The box of every on-curve and control point, which contains the outline.
    fn bounds(&self) -> Bounds {
        let mut bounds = Bounds::new(f32::MAX, f32::MAX, f32::MIN, f32::MIN);
        let mut include = |x: f32, y: f32| {
            bounds = Bounds::new(
                bounds.min_x.min(x),
                bounds.min_y.min(y),
                bounds.max_x.max(x),
                bounds.max_y.max(y),
            );
        };
        for command in self.commands {
            match *command {
                Move(x, y) | Line(x, y) => include(x, y),
                Quad(cx, cy, x, y) => {
                    include(cx, cy);
                    include(x, y);
                }
                Cubic(cx0, cy0, cx1, cy1, x, y) => {
                    include(cx0, cy0);
                    include(cx1, cy1);
                    include(x, y);
                }
                Close => {}
            }
        }
        bounds
    }

    fn emit(&self, collector: &mut OutlineSink<'_>) -> Result<(), Self::Error> {
        emit_commands(self.commands, collector);
        Ok(())
    }
}
