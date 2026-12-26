//! F16.16 integer layout units (the integer-layout-units plan, slice 2).
//!
//! One layout unit is 1/65,536 of a caller-space unit. Glyph accepts layout in
//! renderer-local units, not only CSS pixels: Three.js routinely supplies font sizes
//! below one world unit. Six fractional bits made the quantization error of each tiny
//! cluster comparable to the cluster itself, so line fitting and justification could
//! disagree with the correctly scaled glyph geometry by roughly ten percent. The
//! wider i64 lane keeps the previous large-coordinate range while making sub-unit
//! layouts precise.
//!
//! The conversion below is THE rounding
//! contract that defines layout once integer fitting becomes authoritative:
//! round-half-up in units space, computed as `floor(value * 65,536 + 1/2)` with an
//! explicit no_std floor, so native and Wasm builds agree bit-for-bit and the
//! contract is trivially reproducible outside Rust. Integer sums are associative,
//! which is what admits the D-245 chunk kernels: lane-reordered accumulation equals
//! the scalar result exactly.

/// Fractional bits of one layout unit.
pub(crate) const LAYOUT_UNIT_BITS: u32 = 16;
/// Layout units per caller-space unit.
pub(crate) const LAYOUT_UNITS_PER_PIXEL: f64 = (1_i64 << LAYOUT_UNIT_BITS) as f64;

/// Converts a scaled caller-space value into F16.16 layout units under the rounding
/// contract. Values saturate at ±2^53 units so conversion to f64 remains exact for
/// ratio calculations; composing-stage additions saturate at the i64 accumulator boundary.
pub(crate) fn layout_units_from_scaled(value: f64) -> i64 {
    let scaled = value * LAYOUT_UNITS_PER_PIXEL + 0.5;
    saturating_floor_units(scaled)
}

/// Converts F16.16 layout units back to the caller-space value they quantized.
pub(crate) fn scaled_from_layout_units(units: i64) -> f64 {
    units as f64 / LAYOUT_UNITS_PER_PIXEL
}

/// How far apart an edge the caller sent and the line heights that add up to it may land, between
/// `start` and `end`: sizes, line heights, their product and the edges are each rounded to f32, at
/// most four such errors (2^-24) in one offset. It is under half a layout unit below 32 px.
pub(crate) fn offset_slack(start: f64, end: f64) -> f64 {
    start.abs().max(end.abs()) / 4_194_304.0
}

/// Applies a declared non-negative ratio to a non-negative layout-unit
/// quantity exactly: within the plan's 2^53-unit magnitude precondition the
/// `i64 -> f64` conversion is exact, the single IEEE multiply carries relative
/// error 2^-53 — far below one unit at any admitted magnitude — and one
/// round-half-up lands the contract's single quantization. This replaced the
/// Q16 mul/shift family after review: the Q16 ratio's 2^-17 relative error
/// scales past the one-unit tolerance once a span's space sum exceeds ~2^16
/// units, and the fit's `<<16` comparisons overflowed i64 inside the admitted
/// magnitude range. IEEE f64 multiplication is bit-identical across native and
/// Wasm builds, so the shared-contract argument is unchanged.
pub(crate) fn apply_ratio(units: i64, ratio: f64) -> i64 {
    saturating_floor_units(units as f64 * ratio + 0.5)
}

/// `saturating_floor` widened to the layout-unit accumulator domain: i64 with
/// non-finite inputs kept total. Products of admitted magnitudes stay far
/// inside the exact f64 integer range, so saturation is a totality guard, not
/// a rounding path.
fn saturating_floor_units(value: f64) -> i64 {
    if value.is_nan() {
        return 0;
    }
    const LIMIT: f64 = 9_007_199_254_740_992.0; // 2^53
    if value >= LIMIT {
        return LIMIT as i64;
    }
    if value <= -LIMIT {
        return -(LIMIT as i64);
    }
    let truncated = value as i64;
    if value < truncated as f64 {
        truncated - 1
    } else {
        truncated
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_rounding_contract_is_half_up_and_total() {
        assert_eq!(layout_units_from_scaled(0.0), 0);
        assert_eq!(layout_units_from_scaled(1.0), 65_536);
        // Exactly half a unit rounds up, in both signs.
        assert_eq!(layout_units_from_scaled(1.0 / 131_072.0), 1);
        assert_eq!(layout_units_from_scaled(-1.0 / 131_072.0), 0);
        assert_eq!(layout_units_from_scaled(-3.0 / 131_072.0), -1);
        // Just below half a unit rounds down.
        assert_eq!(layout_units_from_scaled(0.000_007_6), 0);
        assert_eq!(layout_units_from_scaled(-1.0), -65_536);
        // Non-finite inputs stay total.
        assert_eq!(layout_units_from_scaled(f64::NAN), 0);
        assert_eq!(
            layout_units_from_scaled(f64::INFINITY),
            9_007_199_254_740_992
        );
        assert_eq!(
            layout_units_from_scaled(f64::NEG_INFINITY),
            -9_007_199_254_740_992
        );
    }
}
