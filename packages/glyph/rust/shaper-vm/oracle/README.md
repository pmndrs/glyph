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
let extra = font.check(&request, &mine)?;
```

`Request::new` asks for cluster level 0, the start and end of a paragraph, and both safety flags. HarfBuzz runs with
OpenType's font functions and shaper only, in font units. A `Font` can be used by many threads.

`compare` fails when a glyph, cluster, advance or offset differs, or when a flag HarfBuzz sets is missing. It counts
flags HarfBuzz does not set, because some places HarfBuzz calls safe are not. `Font::check` shapes, compares, and allows
the one difference below.

## The difference that is wanted

A broken syllable gets a dotted circle, but HarfBuzz leaves it out when the broken syllable before it is exactly 15
syllables back: the number that tells syllables apart wraps. The shortest text is U+093E, 14 full stops and U+093E, in the
script Deva, inside a paragraph (`fonts/circle.ttf`, made for this). Text would change when it is cut and joined again, so
the program does not do this. `unwrapped` accepts exactly that. Each stretch between places safe to break has to be what
HarfBuzz gives in the whole; or else what it gives for that stretch alone, where the whole has fewer dotted circles, or is
what HarfBuzz gives with circles turned off, and the run is at least 16 characters long up to there. Flags are HarfBuzz's own in both cases, so all of them can be compared. A frozen result has the circles, and HarfBuzz's own beside it, so `compare` is enough there.

## The library

`library()` opens Homebrew's 15.2.0 when it is first needed, and refuses any other version. `HARFBUZZ_LIBRARY` names
another file. Without the library, `Font::new` returns an error that says so.

Unsafe-to-concat flags depend on how HarfBuzz was built, not only on its version. Homebrew builds it for size, and then
every rule of a set runs and marks what it looked at; a build for speed can pass over rules first and mark less. All else
is equal. The results are those of Homebrew's build, with the flags that a build for speed does not set marked
`Glyph::IN_DISPUTE`. `compare` counts those and does not require them. For the library to mark them too, `HARFBUZZ_FAST`
has to name such a build; without it every flag is required.

Being in dispute does not make a flag needless: a few such places in fonts' own rules did go wrong when joined. Joining
pieces at every place called safe (`checks concat`, `checks contexts`) has the last word. Results made with another
library must say so: `library_path()` names the file, and only Homebrew's build can freeze results.

## Frozen results

`frozen::all()` gives 6,300 requests for the repository's 17 test fonts, with their results. It needs no library. The
texts are made up from each font's characters and rules; none comes from the machine they were made on. No test font in
the repository is variable or has Apple's tables, so only the library covers those.

`checks/scripts/freeze.sh` makes them again.
