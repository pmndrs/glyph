//! Where a font says a caret goes between the components of a ligature glyph.

use pmndrs_glyph_shaper_vm::program::Program;

/// The most interior stops a ligature takes from its font: a ligature of more components
/// divides evenly.
pub const MAX_LIGATURE_CARETS: usize = 7;

/// Writes the caret coordinates the font gives `glyph_id`, ascending, in font design units from the
/// glyph origin, and returns how many there are. `None` when it gives none, or more than
/// [`MAX_LIGATURE_CARETS`].
pub fn ligature_carets(
    program: &Program,
    glyph_id: u16,
    carets: &mut [i32; MAX_LIGATURE_CARETS],
) -> Option<usize> {
    let given = program.ligature_carets(glyph_id);
    let count = given.len();
    if count == 0 || count > MAX_LIGATURE_CARETS {
        return None;
    }
    for (slot, caret) in carets.iter_mut().zip(given) {
        *slot = caret;
    }
    Some(count)
}
