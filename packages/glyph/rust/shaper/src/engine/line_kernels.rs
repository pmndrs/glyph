//! Production and laboratory kernels for segmentation and line planning.
//!
//! Production probes four scalar bidi levels before its transition SIMD scan.
//! Production scans bidi transitions one `v128` block at a time and visits
//! justification flags four `v128` blocks at a time. The four-block limit is a
//! measured, deterministic unroll choice. Scalar tails preserve identical
//! native and Wasm results at every slice length.

/// The first index after `start` whose level differs from `levels[start]`,
/// or `levels.len()` when the run extends to the end.
pub(crate) fn next_transition(levels: &[u8], start: usize) -> usize {
    let level = levels[start];
    #[allow(unused_mut)]
    let mut index = start + 1;
    #[cfg(all(target_arch = "wasm32", feature = "simd128"))]
    {
        let prefix_end = (index + 4).min(levels.len());
        while index < prefix_end && levels[index] == level {
            index += 1;
        }
        if index < prefix_end {
            return index;
        }
        index = next_transition_simd::<1>(levels, index, level);
    }
    while index < levels.len() && levels[index] == level {
        index += 1;
    }
    index
}

#[cfg(all(target_arch = "wasm32", feature = "simd128"))]
fn next_transition_simd<const GROUPS: usize>(levels: &[u8], mut index: usize, level: u8) -> usize {
    use core::arch::wasm32::{i8x16_bitmask, i8x16_ne, u8x16_splat, v128, v128_load};

    let expected = u8x16_splat(level);
    let bytes_per_group = GROUPS * 16;
    while index + bytes_per_group <= levels.len() {
        let mut blocks = [u8x16_splat(0); GROUPS];
        for (group, block) in blocks.iter_mut().enumerate() {
            // SAFETY: the loop bound keeps every grouped load inside `levels`.
            *block = unsafe { v128_load(levels.as_ptr().add(index + group * 16).cast::<v128>()) };
        }
        for (group, block) in blocks.into_iter().enumerate() {
            let mask = i8x16_bitmask(i8x16_ne(block, expected));
            if mask != 0 {
                return index + group * 16 + mask.trailing_zeros() as usize;
            }
        }
        index += bytes_per_group;
    }
    index
}

/// Invoke `visit` for every index in `[start, end)` whose flags carry `flag`.
pub(crate) fn for_each_flagged(
    flags: &[u8],
    start: usize,
    end: usize,
    flag: u8,
    visit: impl FnMut(usize),
) {
    for_each_flagged_grouped::<4>(flags, start, end, flag, visit);
}

fn for_each_flagged_grouped<const GROUPS: usize>(
    flags: &[u8],
    start: usize,
    end: usize,
    flag: u8,
    mut visit: impl FnMut(usize),
) {
    #[allow(unused_mut)]
    let mut index = start;
    #[cfg(all(target_arch = "wasm32", feature = "simd128"))]
    {
        use core::arch::wasm32::{i8x16_bitmask, i8x16_ne, u8x16_splat, v128, v128_and, v128_load};

        let selected = u8x16_splat(flag);
        let zero = u8x16_splat(0);
        let bytes_per_group = GROUPS * 16;
        while index + bytes_per_group <= end {
            let mut blocks = [zero; GROUPS];
            for (group, block) in blocks.iter_mut().enumerate() {
                // SAFETY: the loop bound keeps every grouped load inside `flags`.
                *block =
                    unsafe { v128_load(flags.as_ptr().add(index + group * 16).cast::<v128>()) };
            }
            for (group, block) in blocks.into_iter().enumerate() {
                let mut mask = i8x16_bitmask(i8x16_ne(v128_and(block, selected), zero));
                while mask != 0 {
                    let lane = mask.trailing_zeros() as usize;
                    visit(index + group * 16 + lane);
                    mask &= mask - 1;
                }
            }
            index += bytes_per_group;
        }
    }
    while index < end {
        if flags[index] & flag != 0 {
            visit(index);
        }
        index += 1;
    }
}
