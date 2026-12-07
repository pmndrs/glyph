use core::convert::Infallible;
#[cfg(not(target_arch = "wasm32"))]
use core::fmt::Write;

#[cfg(test)]
use pmndrs_glyph_mtsdf_core::ReadOutlineError;
use pmndrs_glyph_mtsdf_core::{AtlasRegion, Bounds, MtsdfGenerator, OutlineSink, OutlineSource};

#[cfg(feature = "full-font-evidence")]
mod fontations;

#[cfg(feature = "full-font-evidence")]
pub use fontations::{
    FontPassEvidence, FontationsOutlineSource, font_outline_source, glyph_count, measure_font_pass,
};

#[cfg(feature = "full-font-evidence")]
mod quality;

/// The hand-assembled font `mtsdf-fontations` tests its bounds with.
#[cfg(all(test, feature = "full-font-evidence"))]
#[path = "../../mtsdf-fontations/src/test_font.rs"]
mod test_font;

#[cfg(feature = "full-font-evidence")]
pub use quality::{
    Channel, FlatteningPen, QualityMeasurement, ReferenceOutline, ShapePen, compare,
    reconstruct_coverage, write_triptych,
};

/// Reference rasterizer subsample rows per output pixel row.
///
/// Coverage is exact in x, so only the y axis is sampled. Sixteen rows put the reference's own
/// quantization at 1/16 of a pixel edge, an order of magnitude below the artifacts being measured.
#[cfg(feature = "full-font-evidence")]
pub const REFERENCE_SUBSAMPLES_PER_ROW: usize = 16;

/// Chords per curve when flattening an outline for the reference rasterizer.
#[cfg(feature = "full-font-evidence")]
pub const REFERENCE_CHORDS_PER_CURVE: usize = 64;

#[cfg(not(target_arch = "wasm32"))]
mod framing;
#[cfg(not(target_arch = "wasm32"))]
mod ground_truth;
#[cfg(not(target_arch = "wasm32"))]
mod synthetic;

#[cfg(not(target_arch = "wasm32"))]
pub use framing::{EM_SIZE, GlyphFraming, PIXEL_RANGE};
#[cfg(not(target_arch = "wasm32"))]
pub use ground_truth::{
    Agreement, FieldFrame, FillOutline, SignDefects, TOLERANCE, Tolerance, measure,
};
#[cfg(not(target_arch = "wasm32"))]
pub use synthetic::{SyntheticOutline, synthetic_outlines};

#[cfg(feature = "fuzzing")]
mod fuzzing;

#[cfg(feature = "fuzzing")]
pub use fuzzing::exercise_outline_bytes;

pub const UNITS_PER_EM: f32 = 1_000.0;
pub const REGION: AtlasRegion = AtlasRegion {
    inner_width: 32,
    inner_height: 32,
    padding_x: 4,
    padding_y: 4,
};

#[cfg(not(target_arch = "wasm32"))]
#[derive(Clone, Copy)]
pub(crate) enum OutlineCommand {
    Move(f32, f32),
    Line(f32, f32),
    Quad(f32, f32, f32, f32),
    Cubic(f32, f32, f32, f32, f32, f32),
    Close,
}

/// One package-owned shape used to compare the candidate with the native quality oracle.
#[cfg(not(target_arch = "wasm32"))]
pub struct OracleCase {
    pub id: &'static str,
    /// Whether the outline crosses itself or its contours overlap. msdfgen measures distance to
    /// the strands inside such a fill, so it is not compared on these cases.
    pub overlaps: bool,
    bounds: [f32; 4],
    commands: &'static [OutlineCommand],
}

#[cfg(not(target_arch = "wasm32"))]
const SQUARE: &[OutlineCommand] = &[
    OutlineCommand::Move(100.0, 100.0),
    OutlineCommand::Line(100.0, 900.0),
    OutlineCommand::Line(900.0, 900.0),
    OutlineCommand::Line(900.0, 100.0),
    OutlineCommand::Close,
];
#[cfg(not(target_arch = "wasm32"))]
const ACUTE: &[OutlineCommand] = &[
    OutlineCommand::Move(100.0, 100.0),
    OutlineCommand::Line(500.0, 950.0),
    OutlineCommand::Line(565.0, 100.0),
    OutlineCommand::Close,
];
#[cfg(not(target_arch = "wasm32"))]
const OVERLAP: &[OutlineCommand] = &[
    OutlineCommand::Move(100.0, 200.0),
    OutlineCommand::Line(100.0, 800.0),
    OutlineCommand::Line(600.0, 800.0),
    OutlineCommand::Line(600.0, 200.0),
    OutlineCommand::Close,
    OutlineCommand::Move(400.0, 100.0),
    OutlineCommand::Line(400.0, 700.0),
    OutlineCommand::Line(900.0, 700.0),
    OutlineCommand::Line(900.0, 100.0),
    OutlineCommand::Close,
];
#[cfg(not(target_arch = "wasm32"))]
const SELF_INTERSECTION: &[OutlineCommand] = &[
    OutlineCommand::Move(100.0, 100.0),
    OutlineCommand::Line(900.0, 900.0),
    OutlineCommand::Line(100.0, 900.0),
    OutlineCommand::Line(900.0, 100.0),
    OutlineCommand::Close,
];
#[cfg(not(target_arch = "wasm32"))]
const QUADRATIC: &[OutlineCommand] = &[
    OutlineCommand::Move(100.0, 500.0),
    OutlineCommand::Quad(100.0, 900.0, 500.0, 900.0),
    OutlineCommand::Quad(900.0, 900.0, 900.0, 500.0),
    OutlineCommand::Quad(900.0, 100.0, 500.0, 100.0),
    OutlineCommand::Quad(100.0, 100.0, 100.0, 500.0),
    OutlineCommand::Close,
];
#[cfg(not(target_arch = "wasm32"))]
const CUBIC: &[OutlineCommand] = &[
    OutlineCommand::Move(500.0, 950.0),
    OutlineCommand::Cubic(920.0, 740.0, 900.0, 210.0, 500.0, 100.0),
    OutlineCommand::Cubic(100.0, 210.0, 80.0, 740.0, 500.0, 950.0),
    OutlineCommand::Close,
];
#[cfg(not(target_arch = "wasm32"))]
const COMPLEX: &[OutlineCommand] = &[
    OutlineCommand::Move(80.0, 100.0),
    OutlineCommand::Line(380.0, 920.0),
    OutlineCommand::Line(620.0, 920.0),
    OutlineCommand::Line(920.0, 100.0),
    OutlineCommand::Line(720.0, 100.0),
    OutlineCommand::Line(650.0, 310.0),
    OutlineCommand::Line(350.0, 310.0),
    OutlineCommand::Line(280.0, 100.0),
    OutlineCommand::Close,
    OutlineCommand::Move(410.0, 480.0),
    OutlineCommand::Line(590.0, 480.0),
    OutlineCommand::Line(500.0, 760.0),
    OutlineCommand::Close,
];

#[cfg(not(target_arch = "wasm32"))]
static ORACLE_CASES: &[OracleCase] = &[
    OracleCase {
        id: "ordinary-square",
        overlaps: false,
        bounds: [100.0, 100.0, 900.0, 900.0],
        commands: SQUARE,
    },
    OracleCase {
        id: "acute-corner",
        overlaps: false,
        bounds: [100.0, 100.0, 565.0, 950.0],
        commands: ACUTE,
    },
    OracleCase {
        id: "overlapping-contours",
        overlaps: true,
        bounds: [100.0, 100.0, 900.0, 800.0],
        commands: OVERLAP,
    },
    OracleCase {
        id: "self-intersection",
        overlaps: true,
        bounds: [100.0, 100.0, 900.0, 900.0],
        commands: SELF_INTERSECTION,
    },
    OracleCase {
        id: "quadratic-oval",
        overlaps: false,
        bounds: [100.0, 100.0, 900.0, 900.0],
        commands: QUADRATIC,
    },
    OracleCase {
        id: "cubic-teardrop",
        overlaps: false,
        bounds: [80.0, 100.0, 920.0, 950.0],
        commands: CUBIC,
    },
    OracleCase {
        id: "complex-counter",
        overlaps: false,
        bounds: [80.0, 100.0, 920.0, 920.0],
        commands: COMPLEX,
    },
];

#[cfg(not(target_arch = "wasm32"))]
pub fn oracle_cases() -> &'static [OracleCase] {
    ORACLE_CASES
}

#[cfg(not(target_arch = "wasm32"))]
impl OracleCase {
    pub fn shape_description(&self) -> String {
        let mut output = String::new();
        for command in self.commands {
            match *command {
                OutlineCommand::Move(x, y) => {
                    let _ = write!(output, "{{ {x:.0}, {y:.0};");
                }
                OutlineCommand::Line(x, y) => {
                    let _ = write!(output, " {x:.0}, {y:.0};");
                }
                OutlineCommand::Quad(cx, cy, x, y) => {
                    let _ = write!(output, " ({cx:.0}, {cy:.0}); {x:.0}, {y:.0};");
                }
                OutlineCommand::Cubic(cx0, cy0, cx1, cy1, x, y) => {
                    let _ = write!(
                        output,
                        " ({cx0:.0}, {cy0:.0}; {cx1:.0}, {cy1:.0}); {x:.0}, {y:.0};"
                    );
                }
                OutlineCommand::Close => output.push_str(" # } "),
            }
        }
        output
    }

    pub fn native_scale(&self) -> (f32, f32) {
        (
            REGION.inner_width as f32 / (self.bounds[2] - self.bounds[0]),
            REGION.inner_height as f32 / (self.bounds[3] - self.bounds[1]),
        )
    }

    pub fn native_translate(&self) -> (f32, f32) {
        let (scale_x, scale_y) = self.native_scale();
        (
            -self.bounds[0] + REGION.padding_x as f32 / scale_x,
            -self.bounds[1] + REGION.padding_y as f32 / scale_y,
        )
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl OracleCase {
    /// Where [`generate_case`] places this case's texels.
    pub fn frame(&self) -> FieldFrame {
        let units_per_texel_x =
            f64::from(self.bounds[2] - self.bounds[0]) / REGION.inner_width as f64;
        let units_per_texel_y =
            f64::from(self.bounds[3] - self.bounds[1]) / REGION.inner_height as f64;
        FieldFrame {
            width: REGION.inner_width + REGION.padding_x * 2,
            height: REGION.inner_height + REGION.padding_y * 2,
            left: f64::from(self.bounds[0]) - REGION.padding_x as f64 * units_per_texel_x,
            top: f64::from(self.bounds[3]) + REGION.padding_y as f64 * units_per_texel_y,
            units_per_texel_x,
            units_per_texel_y,
            distance_range: f64::from(UNITS_PER_EM),
        }
    }

    /// The case's outline for the ground-truth fill, flattened independently of the kernel.
    pub fn fill_outline(&self) -> FillOutline {
        let frame = self.frame();
        fill_outline_of(
            self.commands,
            frame.units_per_texel_x.min(frame.units_per_texel_y),
        )
    }

    /// The generated field measured against the fill of the case's outline.
    pub fn agreement(&self) -> Option<Agreement> {
        Some(measure(
            &generate_case(self)?,
            &self.frame(),
            &self.fill_outline(),
        ))
    }
}

#[cfg(not(target_arch = "wasm32"))]
impl OutlineSource for OracleCase {
    type Error = Infallible;

    fn units_per_em(&self) -> f32 {
        UNITS_PER_EM
    }

    fn bounds(&self) -> Bounds {
        Bounds::new(
            self.bounds[0],
            self.bounds[1],
            self.bounds[2],
            self.bounds[3],
        )
    }

    fn emit(&self, collector: &mut OutlineSink<'_>) -> Result<(), Self::Error> {
        emit_commands(self.commands, collector);
        Ok(())
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn emit_commands(commands: &[OutlineCommand], collector: &mut OutlineSink<'_>) {
    for command in commands {
        match *command {
            OutlineCommand::Move(x, y) => collector.move_to(x, y),
            OutlineCommand::Line(x, y) => collector.line_to(x, y),
            OutlineCommand::Quad(cx, cy, x, y) => collector.quad_to(cx, cy, x, y),
            OutlineCommand::Cubic(cx0, cy0, cx1, cy1, x, y) => {
                collector.cubic_to(cx0, cy0, cx1, cy1, x, y);
            }
            OutlineCommand::Close => collector.close(),
        }
    }
}

/// Flatten commands for the ground-truth fill, without going through the kernel's outline reader.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn fill_outline_of(commands: &[OutlineCommand], units_per_texel: f64) -> FillOutline {
    let mut outline = FillOutline::new(units_per_texel);
    let point = |x: f32, y: f32| [f64::from(x), f64::from(y)];
    for command in commands {
        match *command {
            OutlineCommand::Move(x, y) => outline.move_to(f64::from(x), f64::from(y)),
            OutlineCommand::Line(x, y) => outline.line_to(f64::from(x), f64::from(y)),
            OutlineCommand::Quad(cx, cy, x, y) => outline.quad_to(point(cx, cy), point(x, y)),
            OutlineCommand::Cubic(cx0, cy0, cx1, cy1, x, y) => {
                outline.cubic_to(point(cx0, cy0), point(cx1, cy1), point(x, y));
            }
            OutlineCommand::Close => outline.close(),
        }
    }
    outline.close();
    outline
}

#[cfg(not(target_arch = "wasm32"))]
pub fn generate_case(case: &OracleCase) -> Option<Vec<u8>> {
    let mut generator = MtsdfGenerator::default();
    let Ok(mut outline) = generator.read_outline(case) else {
        return None;
    };
    Some(outline.generate_mtsdf(REGION).ok()?.to_vec())
}

fn fnv1a(bytes: &[u8]) -> u32 {
    bytes.iter().fold(2_166_136_261_u32, |hash, byte| {
        (hash ^ u32::from(*byte)).wrapping_mul(16_777_619)
    })
}

struct AdmissionSquare;

impl OutlineSource for AdmissionSquare {
    type Error = Infallible;

    fn units_per_em(&self) -> f32 {
        UNITS_PER_EM
    }

    fn bounds(&self) -> Bounds {
        Bounds::new(100.0, 100.0, 900.0, 900.0)
    }

    fn emit(&self, collector: &mut OutlineSink<'_>) -> Result<(), Self::Error> {
        collector.move_to(100.0, 100.0);
        collector.line_to(100.0, 900.0);
        collector.line_to(900.0, 900.0);
        collector.line_to(900.0, 100.0);
        collector.close();
        Ok(())
    }
}

fn square_mtsdf_checksum() -> u32 {
    let mut generator = MtsdfGenerator::default();
    let Ok(mut outline) = generator.read_outline(&AdmissionSquare) else {
        return 0;
    };
    let Ok(bytes) = outline.generate_mtsdf(REGION) else {
        return 0;
    };
    fnv1a(bytes)
}

/// Retains the complete CPU generator in the admission Wasm size measurement.
#[unsafe(no_mangle)]
pub extern "C" fn pmndrs_mtsdf_admission_checksum() -> u32 {
    square_mtsdf_checksum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug)]
    struct InvalidOutline;

    impl core::fmt::Display for InvalidOutline {
        fn fmt(&self, formatter: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
            formatter.write_str("invalid synthetic outline")
        }
    }

    impl std::error::Error for InvalidOutline {}

    struct EmptyOutline;

    impl OutlineSource for EmptyOutline {
        type Error = Infallible;

        fn units_per_em(&self) -> f32 {
            UNITS_PER_EM
        }

        fn bounds(&self) -> Bounds {
            Bounds::new(0.0, 0.0, 1.0, 1.0)
        }

        fn emit(&self, _collector: &mut OutlineSink<'_>) -> Result<(), Self::Error> {
            Ok(())
        }
    }

    struct MalformedOutline;

    impl OutlineSource for MalformedOutline {
        type Error = InvalidOutline;

        fn units_per_em(&self) -> f32 {
            UNITS_PER_EM
        }

        fn bounds(&self) -> Bounds {
            Bounds::new(0.0, 0.0, 1.0, 1.0)
        }

        fn emit(&self, _collector: &mut OutlineSink<'_>) -> Result<(), Self::Error> {
            Err(InvalidOutline)
        }
    }

    #[test]
    fn synthetic_mtsdf_is_byte_deterministic() {
        let first = square_mtsdf_checksum();
        let second = square_mtsdf_checksum();
        assert_eq!(first, second);
        assert_eq!(first, 0xe2a5_a9a1);
    }

    #[test]
    fn oracle_corpus_is_deterministic_and_nonempty() {
        for case in oracle_cases() {
            let first = generate_case(case).expect("valid oracle case");
            let second = generate_case(case).expect("valid oracle case");
            assert_eq!(first, second, "{} changed between runs", case.id);
            assert_eq!(
                first.len(),
                REGION.total_width().expect("width") * REGION.total_height().expect("height") * 4
            );
            assert!(first.iter().any(|byte| *byte != 0), "{} is empty", case.id);
        }
        assert_eq!(
            fnv1a(&generate_case(&oracle_cases()[0]).expect("ordinary square")),
            square_mtsdf_checksum(),
        );
    }

    #[test]
    fn every_oracle_case_reconstructs_the_fill_of_its_outline() {
        for case in oracle_cases() {
            let agreement = case.agreement().expect("valid oracle case");
            assert!(agreement.holds(TOLERANCE), "{}: {agreement:?}", case.id);
        }
    }

    /// Synthetic outlines the kernel does not reconstruct yet. An outline leaves this list in
    /// the change that fixes it; none may join it.
    const KNOWN_DEFECTS: &[&str] = &["abutting-boxes", "collinear-overlap", "cubic-loop-in-fill"];

    #[test]
    fn every_synthetic_outline_reconstructs_the_fill_of_its_outline() {
        for outline in synthetic_outlines() {
            let agreement = outline.agreement().expect("valid synthetic outline");
            assert_eq!(
                agreement.holds(TOLERANCE),
                !KNOWN_DEFECTS.contains(&outline.id),
                "{}: {agreement:?}",
                outline.id
            );
        }
    }

    #[test]
    fn a_hole_in_the_fill_is_a_defect_in_sign_and_in_distance() {
        let square = &oracle_cases()[0];
        let mut field = generate_case(square).expect("ordinary square");
        let width = square.frame().width;
        // Three by three texels at the centre of the square read as far outside.
        for row in 19..22 {
            for column in 19..22 {
                field[(row * width + column) * 4..][..4].fill(0);
            }
        }
        let agreement = measure(&field, &square.frame(), &square.fill_outline());
        assert_eq!(agreement.median.regions, 1);
        assert_eq!(agreement.alpha.regions, 1);
        // Bilinear filtering carries the hole a little past the texels that were changed.
        assert!(
            (9.0..11.0).contains(&agreement.median.area),
            "{agreement:?}"
        );
        assert!(
            (3.0..3.5).contains(&agreement.median.extent),
            "{agreement:?}"
        );
        assert!(agreement.distance_error > 10.0, "{agreement:?}");
        assert!(!agreement.holds(TOLERANCE));
    }

    #[test]
    fn candidate_rejects_empty_and_malformed_outlines() {
        let mut generator = MtsdfGenerator::default();
        assert!(matches!(
            generator.read_outline(&EmptyOutline),
            Err(ReadOutlineError::EmptyOutline)
        ));
        assert!(matches!(
            generator.read_outline(&MalformedOutline),
            Err(ReadOutlineError::Source(InvalidOutline))
        ));
    }

    #[test]
    fn owned_core_has_no_threshold_panic_surface() {
        let generator = MtsdfGenerator::default();
        assert!(generator.limits().max_edges > 0);
    }
}
