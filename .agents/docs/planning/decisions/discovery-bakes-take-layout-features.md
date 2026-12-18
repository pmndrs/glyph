---
type: Decision
title: 'A discovery bake takes --layout-features for every font it bakes'
description: 'A discovery bake accepts --layout-features (layoutFeatures on bakeProject()) and applies the tokens to every font it bakes; glyph.fontFace() declarations name no features.'
decision_status: Proposed
decided: '2026-12-07'
generated:
  by: process:docs-new
  at: '2026-12-07T16:08:00Z'
---

# A discovery bake takes --layout-features for every font it bakes

## Decision

- `glyph bake --layout-features <tokens>` is accepted with or without the discovery options, and
  `bakeProject({ layoutFeatures })` takes the same tokens. The grammar, default and shaping floor are those of
  [the feature-selection decision](bake-layout-feature-selection.md).
- The tokens apply to every font the discovery bakes. A project whose fonts need different sets bakes those fonts
  directly.
- `bakeProject()` checks the tokens before discovery, so what it refuses does not depend on what the project
  declares: a malformed token is a `TypeError` that names its position and the token, and removing a shaping-floor
  feature is a `FontBakeError` with reason `INVALID_SELECTION`. Neither writes a font. The floor is the baker's rule;
  the baker checks a selection before it reads a font, so the check is a preparation of no font with the tokens, not
  a second copy of the list in TypeScript.
- A tag a font lacks is not an error. It is listed in that font's `preparation.missingLayoutFeatures`, and the CLI
  prints `--layout-features the font does not have, ignored: <tags> (<output>)` on stderr for each such font.
- A face that cannot be subset (Noto Sans CJK, whose whole BMP overflows Skera 0.5.1's GSUB) is kept whole, as a
  discovery bake that names no features already keeps it. Its report has a `LAYOUT_FEATURES_KEPT` warning and no
  `preparation`, and the CLI prints the warning with the output. The file is the one an unnamed direct bake writes.
  A direct bake that names features for such a face still fails with `SUBSETTING_FAILED`.
- A per-font failure names the source font: an error that carries no path is restated with it (a `FontBakeError`
  stays one). Fonts baked before the failure stay written, and the CLI still prints their lines, before the failure.
- The CLI prints per-font lines after the report on stdout, as a direct bake does. With features named and no font to
  bake, it prints `--layout-features applied to no font: ...` on stderr and still exits 0.
- `--layout-features` remains the only font option discovery accepts. `--unicodes`, `--check` and the raster and
  packaging options still select a direct bake and are refused beside a discovery option.
- `FontFaceConfig` gains no field; a `glyph.fontFace()` declaration does not name features.

## Why

0.2 drops discretionary features unless a bake names them, and text that enables a dropped one throws. A direct bake
could name them; a discovery bake could not (`--layout-features` beside `--project-root` was refused, `bakeProject()`
passed none), so a discovery project had no supported bake that satisfied the error it was shown. That error and
`glyph migrate` both tell the user to pass `--layout-features`, so accepting the flag makes the existing instruction
true without adding a name.

A per-font `layoutFeatures` on the `glyph.fontFace()` config was the alternative. It was not taken for 0.2.0 because:

- it adds a field to a root type that the runtime also reads. `createFontFace()` rejects every key but `family` and
  `format`, so the field needs a runtime meaning for a `.font.glb` source (none), for the runtime-bake fallback, and
  in the serialized `FontFace` transfer contract;
- discovery groups declarations by source file into one output, so two declarations of one font with different sets
  need a merge or conflict rule;
- the tokens would have to be statically visible to discovery, which adds a diagnostic for the dynamic case.

Nothing in discovery is keyed or cached by request: `bakeProject()` has no manifest and no up-to-date check and bakes
every discovered font on every run, so a changed feature set cannot be mistaken for a fresh output. A discovered font
is byte-identical to a direct bake of the same source, rasters and tokens
(`tests/integration/layout-features.test.mjs`), so the direct `--check` and `fontIsUpToDate()` already report a
discovered font baked with other features as stale. The exception is a face kept whole: it equals an unnamed direct
bake, so it is verified without `--layout-features`, and with the flag the direct check fails as the direct bake does.

Keeping an unsubsettable face whole was chosen over failing because the tokens are the project's, not that font's.
One such face would otherwise deny the flag to every other font of the project, with no per-font way to leave it
out, while the same project bakes without the flag. The whole face carries every feature, so each tag the bake added
is present; a tag it removed is present too, which costs size and never breaks text. A direct bake keeps failing: it
names one font, so the failure says exactly what cannot be had, and running it without the flag is the way to get
the whole face.

## Consequences

- `ProjectBakeOptions.layoutFeatures` is new; no exported name is added. `glyph bake --layout-features tnum` with no
  other option is now a discovery bake of the current project; it was an argument error.
- A discovery bake of a face kept whole now prints its `LAYOUT_FEATURES_KEPT` warning whether or not features were
  named; the CLI printed no warning for discovered fonts. `bakeProject()` rejects with the source font as `path` for a
  per-font failure that carried none.
- The CLI learns of each written font through a package-private map keyed by the options object it passes
  (`internal/project-bake-observer.ts`); `bakeProject()` gains no callback or partial-report parameter.
- Extends [the feature-selection decision](bake-layout-feature-selection.md); supersedes nothing.
- Open: discovery still has no `--check` and no up-to-date check of its own. A per-font set on `glyph.fontFace()`
  stays possible later as an addition. A `glyph.fontFace()` over a source font that falls back to a runtime bake
  still bakes the common set, because the declaration carries no features; only a `loadFont` runtime-bake request
  does. So `smcp` text works against the discovery-baked file and throws against the fallback
  (`MIGRATION-0.2.md` says so). The direct bake's failure on an unsubsettable face that names only features is
  unchanged and could take the same fallback later.
