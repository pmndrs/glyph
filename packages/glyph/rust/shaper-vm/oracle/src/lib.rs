//! What HarfBuzz 15.2.0 makes of a text: the target of the shaping tests.
//!
//! `Font` asks the library on this machine, opened when it is first needed, so nothing here is
//! linked and machines without it still build. `frozen` reads results made earlier, for those.
//!
//! ```ignore
//! let font = Font::new(&data, 0)?;                      // or .at(&[(*b"wght", 650.0)])
//! let mut request = Request::new("ffi", LTR, *b"Latn");
//! request.features.push(Feature::ranged(*b"liga", 0, 1, 3));
//! let extra = font.check(&request, &mine)?;
//! ```

pub mod frozen;
mod library;
mod request;

pub use library::{is_expected_build, language_systems, library, library_path, Font, VERSION};
pub use request::*;
