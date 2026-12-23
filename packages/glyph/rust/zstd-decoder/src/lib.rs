//! Decodes one Zstandard frame (RFC 8878) whose decompressed size the caller already knows.
//!
//! The output is the match window, so nothing is allocated and no window size matters. A frame that needs a
//! dictionary, is malformed, holds another amount of data, or is followed by anything is refused.

#![cfg_attr(target_arch = "wasm32", no_std)]

mod entropy;
mod frame;
mod xxhash;

pub use frame::{Decoder, INPUT_PADDING};

#[cfg(target_arch = "wasm32")]
mod wasm {
    use crate::{Decoder, INPUT_PADDING};

    /// Decodes the frame at `input` into all of `output`, and returns 1 when it held exactly that much data.
    ///
    /// # Safety
    ///
    /// `input_length + INPUT_PADDING` bytes at `input` and `output_length` bytes at `output` must be initialized
    /// memory of this instance that nothing else uses, such as the pages a host has just grown, and must not
    /// overlap. An instance decodes one frame.
    #[unsafe(no_mangle)]
    unsafe extern "C" fn decode(
        input: *const u8,
        input_length: usize,
        output: *mut u8,
        output_length: usize,
    ) -> u32 {
        static mut DECODER: Decoder = Decoder::NEW;
        // SAFETY: the caller grants both ranges, and the one call an instance serves is the only user of `DECODER`.
        let (decoder, input, output) = unsafe {
            (
                &mut *core::ptr::addr_of_mut!(DECODER),
                core::slice::from_raw_parts(input, input_length + INPUT_PADDING),
                core::slice::from_raw_parts_mut(output, output_length),
            )
        };
        decoder.decode(input, output).is_some().into()
    }

    #[panic_handler]
    fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
        core::arch::wasm32::unreachable()
    }
}
