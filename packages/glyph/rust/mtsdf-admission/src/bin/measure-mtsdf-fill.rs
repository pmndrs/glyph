//! Measure every glyph of a font against the fill of its outline, framed as the baker frames it.
//!
//! ```text
//! measure-mtsdf-fill [--threads N] [--glyphs] [--synthetic] <font>...
//! ```
//!
//! Prints one tab-separated row per font, and with `--synthetic` one for the package's synthetic
//! outlines, whose glyph numbers are their positions in `synthetic_outlines()`. With `--glyphs`,
//! each glyph that does not hold is listed after its font's row.

use std::{env, fs, process::ExitCode, thread};

use pmndrs_glyph_mtsdf_admission::{
    Agreement, EM_SIZE, FillOutline, FontationsOutlineSource, GlyphFraming, PIXEL_RANGE, TOLERANCE,
    font_outline_source, glyph_count, measure, synthetic_outlines,
};
use pmndrs_glyph_mtsdf_core::MtsdfGenerator;
use skrifa::{
    FontRef, GlyphId, MetadataProvider,
    prelude::{LocationRef, Size},
};

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), String> {
    let mut threads = 1_usize;
    let mut list_glyphs = false;
    let mut synthetic = false;
    let mut fonts = Vec::new();
    let mut arguments = env::args().skip(1);
    while let Some(argument) = arguments.next() {
        match argument.as_str() {
            "--threads" => {
                threads = arguments
                    .next()
                    .and_then(|value| value.parse().ok())
                    .filter(|count| *count > 0)
                    .ok_or("--threads expects a positive number")?;
            }
            "--glyphs" => list_glyphs = true,
            "--synthetic" => synthetic = true,
            _ => fonts.push(argument),
        }
    }
    if fonts.is_empty() && !synthetic {
        return Err(
            "usage: measure-mtsdf-fill [--threads N] [--glyphs] [--synthetic] <font>...".to_owned(),
        );
    }

    println!(
        "font\tglyphs\tdefectiveGlyphs\tareaTexels\tmaxExtentTexels\talphaDefectiveGlyphs\talphaAreaTexels\talphaMaxExtentTexels\tdistanceDefectiveGlyphs\tmaxDistanceErrorTexels\tclippedGlyphs\trejectedGlyphs\tlostGlyphs\tlostAreaTexels\tlostMaxExtentTexels\tthinGlyphs\tnarrowestTexels\tuntracedGlyphs"
    );
    if synthetic {
        report("synthetic", &measure_synthetic(), list_glyphs);
    }
    for path in &fonts {
        let bytes = fs::read(path).map_err(|error| format!("could not read {path}: {error}"))?;
        let measurement =
            measure_font(&bytes, threads).map_err(|error| format!("{path}: {error}"))?;
        report(path, &measurement, list_glyphs);
    }
    Ok(())
}

fn report(name: &str, FontMeasurement { glyphs, rejected }: &FontMeasurement, list_glyphs: bool) {
    let thin = || glyphs.iter().filter_map(|(_, measured)| measured.narrowest);
    let defective = |agreement: &&Agreement| agreement.median.regions > 0;
    let alpha_defective = |agreement: &&Agreement| agreement.alpha.regions > 0;
    let measured = || glyphs.iter().map(|(_, measured)| &measured.agreement);
    println!(
        "{name}\t{}\t{}\t{:.3}\t{:.3}\t{}\t{:.3}\t{:.3}\t{}\t{:.3}\t{}\t{rejected}\t{}\t{:.3}\t{:.3}\t{}\t{:.3}\t{}",
        glyphs.len(),
        measured().filter(defective).count(),
        measured()
            .map(|agreement| agreement.median.area)
            .sum::<f64>(),
        measured().fold(0.0_f64, |extent, agreement| extent
            .max(agreement.median.extent)),
        measured().filter(alpha_defective).count(),
        measured()
            .map(|agreement| agreement.alpha.area)
            .sum::<f64>(),
        measured().fold(0.0_f64, |extent, agreement| extent
            .max(agreement.alpha.extent)),
        measured()
            .filter(|agreement| agreement.distance_error > TOLERANCE.distance)
            .count(),
        measured().fold(0.0_f64, |error, agreement| error
            .max(agreement.distance_error)),
        measured()
            .filter(|agreement| agreement.outside > 0.0)
            .count(),
        measured()
            .filter(|agreement| agreement.lost.regions > 0)
            .count(),
        measured().map(|agreement| agreement.lost.area).sum::<f64>(),
        measured().fold(0.0_f64, |extent, agreement| extent
            .max(agreement.lost.extent)),
        thin().count(),
        thin().fold(1.0_f32, f32::min),
        glyphs
            .iter()
            .filter(|(_, measured)| !measured.traced)
            .count(),
    );
    if list_glyphs {
        for (glyph, measured) in glyphs.iter().filter(|(_, held)| {
            !held.agreement.holds(TOLERANCE)
                || held.agreement.lost.regions > 0
                || held.narrowest.is_some()
                || !held.traced
        }) {
            let agreement = &measured.agreement;
            println!(
                "\t{glyph}\t{}\t{:.3}\t{:.3}\t{}\t{:.3}\t{:.3}\t{:.3}\t{:.3}\t{}\t{:.3}\t{:.3}\t{:.3}\t{}",
                agreement.median.regions,
                agreement.median.area,
                agreement.median.extent,
                agreement.alpha.regions,
                agreement.alpha.area,
                agreement.alpha.extent,
                agreement.distance_error,
                agreement.outside,
                agreement.lost.regions,
                agreement.lost.area,
                agreement.lost.extent,
                measured.narrowest.unwrap_or(1.0),
                u8::from(!measured.traced),
            );
        }
    }
}

fn measure_synthetic() -> FontMeasurement {
    let mut measurement = FontMeasurement {
        glyphs: Vec::new(),
        rejected: 0,
    };
    for (index, outline) in synthetic_outlines().iter().enumerate() {
        match outline.agreement() {
            Some(agreement) => measurement.glyphs.push((
                index as u32,
                Measured {
                    agreement,
                    narrowest: None,
                    traced: outline.bounds_its_fill(),
                },
            )),
            None => measurement.rejected += 1,
        }
    }
    measurement
}

/// One glyph's field measured against its fill, and what the baker would warn about.
struct Measured {
    agreement: Agreement,
    /// What `unresolved_feature` returns: the width in texels, where it is widest, of the strokes
    /// and gaps under a texel that the field does not draw. The baker warns about the glyph.
    narrowest: Option<f32>,
    /// Whether the generator followed the outline to the boundary of its fill. The baker warns
    /// about a glyph it did not.
    traced: bool,
}

/// One font's glyphs measured against their fills.
struct FontMeasurement {
    /// Each generated glyph's agreement, in glyph order whatever the thread count.
    glyphs: Vec<(u32, Measured)>,
    /// Glyphs with an outline that the generator refused or that could not be framed.
    rejected: usize,
}

fn measure_font(bytes: &[u8], threads: usize) -> Result<FontMeasurement, String> {
    let font = FontRef::new(bytes).map_err(|error| format!("could not parse: {error}"))?;
    let count = u32::from(glyph_count(&font).map_err(|error| format!("missing maxp: {error}"))?);
    let units_per_em = f32::from(
        font.metrics(Size::unscaled(), LocationRef::default())
            .units_per_em,
    );
    let workers: Vec<(Vec<(u32, Measured)>, usize)> = thread::scope(|scope| {
        let handles: Vec<_> = (0..threads as u32)
            .map(|worker| {
                let font = font.clone();
                scope.spawn(move || {
                    let mut generator = MtsdfGenerator::default();
                    let mut measured = Vec::new();
                    let mut rejected = 0;
                    for glyph in (worker..count).step_by(threads) {
                        let Some(source) = font_outline_source(&font, GlyphId::new(glyph)) else {
                            continue;
                        };
                        match measure_glyph(&source, units_per_em, &mut generator) {
                            Some(agreement) => measured.push((glyph, agreement)),
                            None => rejected += 1,
                        }
                    }
                    (measured, rejected)
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().ok())
            .collect::<Option<Vec<_>>>()
    })
    .ok_or("a measuring thread panicked")?;
    let rejected = workers.iter().map(|(_, rejected)| rejected).sum();
    let mut glyphs: Vec<_> = workers
        .into_iter()
        .flat_map(|(measured, _)| measured)
        .collect();
    glyphs.sort_by_key(|(glyph, _)| *glyph);
    Ok(FontMeasurement { glyphs, rejected })
}

fn measure_glyph(
    source: &FontationsOutlineSource<'_>,
    units_per_em: f32,
    generator: &mut MtsdfGenerator,
) -> Option<Measured> {
    let framing = GlyphFraming::new(source.bounds(), units_per_em, EM_SIZE, PIXEL_RANGE)?;
    let frame = framing.frame();
    let mut fill = FillOutline::new(frame.units_per_texel_x);
    source.draw(&mut fill).ok()?;
    fill.close();
    let mut outline = generator.read_outline(source).ok()?;
    let field = outline
        .generate_mtsdf_with_transform(framing.region, framing.transform)
        .ok()?;
    let agreement = measure(field, &frame, &fill);
    Some(Measured {
        agreement,
        narrowest: outline.unresolved_feature(framing.region, framing.transform),
        traced: outline.bounds_its_fill(),
    })
}
