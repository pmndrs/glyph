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
- `bakeProject()` validates the tokens before discovery, so a malformed token is a `TypeError` that names it even when
  the project declares no font. Removing a shaping-floor feature fails with `INVALID_SELECTION` at the first font.
- A tag a font lacks is not an error. It is listed in that font's `preparation.missingLayoutFeatures`, and the CLI
  prints `--layout-features the font does not have, ignored: <tags> (<output>)` on stderr for each such font.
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
discovered font baked with other features as stale.

## Consequences

- `ProjectBakeOptions.layoutFeatures` is new; no exported name is added. `glyph bake --layout-features tnum` with no
  other option is now a discovery bake of the current project; it was an argument error.
- Extends [the feature-selection decision](bake-layout-feature-selection.md); supersedes nothing.
- Open: discovery still has no `--check` and no up-to-date check of its own. A per-font set on `glyph.fontFace()`
  stays possible later as an addition. A `glyph.fontFace()` over a source font that falls back to a runtime bake
  still bakes the common set, because the declaration carries no features; only a `loadFont` runtime-bake request
  does.
