//! Glyphs that are painted by a font's color table, and so have the boxes of what is painted.

use read_fonts::tables::colr::{ClipBox, Colr, CompositeMode, Paint};
use read_fonts::types::GlyphId;
use read_fonts::{FontRef, ReadError, TableProvider};

/// Paint nested deeper, or in more parts, is not followed.
const MOST_DEPTH: usize = 64;
const MOST_LAYERS: usize = 1 << 12;

/// What the box of a painted glyph comes from.
pub enum Cover {
    /// Other glyphs, one on top of another.
    Glyphs(Vec<u32>),
    /// Left, bottom, right and top, and the first of four variations of them.
    Box([i32; 4], Option<u32>),
}

/// Finds what is painted for a glyph. Without an answer the glyph is as large as its outline,
/// which is only right for those that are not painted: paint that is moved, turned or cut by
/// other paint is not followed.
pub fn cover(font: &FontRef, glyph: u32) -> Option<Cover> {
    let colr = font.colr().ok()?;
    let id = GlyphId::new(glyph);
    if let Ok(Some(clip)) = colr.v1_clip_box(id) {
        return Some(match clip {
            ClipBox::Format1(clip) => Cover::Box(
                [clip.x_min(), clip.y_min(), clip.x_max(), clip.y_max()].map(|v| v.to_i16() as i32),
                None,
            ),
            ClipBox::Format2(clip) => Cover::Box(
                [clip.x_min(), clip.y_min(), clip.x_max(), clip.y_max()].map(|v| v.to_i16() as i32),
                Some(clip.var_index_base()),
            ),
        });
    }
    let mut glyphs = Vec::new();
    if let Ok(Some((paint, _))) = colr.v1_base_glyph(id) {
        painted(&colr, &paint, MOST_DEPTH, &mut glyphs)?;
    } else {
        for layer in colr.v0_base_glyph(id).ok()?? {
            glyphs.push(colr.v0_layer(layer).ok()?.0.to_u32());
        }
    }
    Some(Cover::Glyphs(glyphs))
}

fn painted(colr: &Colr, paint: &Paint, depth: usize, glyphs: &mut Vec<u32>) -> Option<()> {
    if depth == 0 || glyphs.len() > MOST_LAYERS {
        return None;
    }
    match paint {
        Paint::ColrLayers(layers) => {
            let first = layers.first_layer_index() as usize;
            for layer in first..first + layers.num_layers() as usize {
                painted(colr, &colr.v1_layer(layer).ok()?.0, depth - 1, glyphs)?;
            }
        }
        Paint::Glyph(shape) => {
            if !fills(&shape.paint().ok()?, depth - 1) {
                return None;
            }
            glyphs.push(shape.glyph_id().to_u32());
        }
        _ => return None,
    }
    Some(())
}

/// Whether paint covers everything it may.
fn fills(paint: &Paint, depth: usize) -> bool {
    match paint {
        Paint::Solid(_)
        | Paint::VarSolid(_)
        | Paint::LinearGradient(_)
        | Paint::VarLinearGradient(_)
        | Paint::RadialGradient(_)
        | Paint::VarRadialGradient(_)
        | Paint::SweepGradient(_)
        | Paint::VarSweepGradient(_) => true,
        Paint::Composite(both) => {
            let part =
                |paint: Result<Paint, ReadError>| paint.is_ok_and(|paint| fills(&paint, depth - 1));
            depth > 0
                && both.composite_mode() != CompositeMode::Clear
                && part(both.source_paint())
                && part(both.backdrop_paint())
        }
        _ => false,
    }
}
