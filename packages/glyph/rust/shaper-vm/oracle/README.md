# The oracle

HarfBuzz 15.2.0 is what every shaping test expects. This crate is a development dependency of the shaper, and nothing
that ships uses it.

```rust
use pmndrs_glyph_harfbuzz_oracle::*;

let font = Font::new(&data, 0)?;                          // default position
let font = Font::new(&data, 0)?.at(&[(*b"wght", 650.0)]); // as people write positions
let font = Font::new(&data, 0)?.at_normalized(&coords);   // 2.14, after avar

let mut request = Request::new("لا كتاب", RTL, *b"Arab");
request.item = 3..7;                                      // the rest is context
request.language = Some(language_of(*b"URD "));           // or a BCP 47 language
request.features.push(Feature::ranged(*b"liga", 0, 3, 5));
let extra_flags = compare(&font.shape(&request), &mine)?;
```

`Request::new` asks for cluster level 0, the start and end of a paragraph, and both safety flags. HarfBuzz runs with
OpenType's font functions and shaper only, in font units. A `Font` can be used by many threads.

`compare` fails when a glyph, cluster, advance or offset differs, or when a flag HarfBuzz sets is missing. It counts
flags HarfBuzz does not set, because some places HarfBuzz calls safe are not.

## The library

`library()` opens Homebrew's 15.2.0 when it is first needed, and refuses any other version. `HARFBUZZ_LIBRARY` names
another file. Without the library, `Font::new` returns an error that says so.

## Frozen results

`frozen::all()` gives 6,300 requests for the repository's 17 test fonts, with their results. It needs no library. The
texts are made up from each font's characters and rules; none comes from the machine they were made on. No test font in
the repository is variable or has Apple's tables, so only the library covers those.

`checks/scripts/freeze.sh` makes them again.
