---
type: Log Entry
title: 'Discovery bakes keep named layout features'
generated:
  by: process:docs-new
  at: '2026-12-07T16:08:01Z'
---

A discovery bake (`glyph bake --project-root .`, `bakeProject()`) could not name OpenType layout features, so a
project whose text enables a discretionary feature (`smcp`, `tnum`, `zero`, ...) had no discovery bake that kept it:
`--layout-features` beside a discovery option was refused with "direct font options cannot be mixed with project
discovery", and `bakeProject()` passed no features to the bake.

Change, in [packages/glyph/src/node/cli.ts](../../../packages/glyph/src/node/cli.ts) and
[packages/glyph/src/node/bake.ts](../../../packages/glyph/src/node/bake.ts): `--layout-features` no longer selects a
direct bake, `ProjectBakeOptions` has `layoutFeatures`, and `bakeProject()` validates the tokens before discovery and
passes them to every font it bakes. The CLI prints, for each font that lacks an added tag,
`--layout-features the font does not have, ignored: <tags> (<output>)`. The `glyph bake --help` text says the option
works with both modes and that `--check` is for direct bakes. `normalizeLayoutFeatures`
([font-selection.ts](../../../packages/glyph/src/internal/font-selection.ts)) now ends its malformed-token message
with the token as written (`; got "tnumx"`), for every caller. The design and the alternative not taken are in
[the decision](../planning/decisions/discovery-bakes-take-layout-features.md); the
[package concept](../packages/glyph.md) names the new option.

Checked with `tests/integration/layout-features.test.mjs` against the main checkout's built `dist` with the three
changed sources transpiled over it: a discovery bake of Source Serif 4 without the option refuses `smcp` text; with
`--layout-features smcp,swsh` it shapes small capitals, still refuses `onum`, and reports `swsh` as missing;
`bakeProject({ layoutFeatures })` writes the same bytes; the direct `--check` passes for the same tokens and reports
`STALE_OUTPUT` for none or for others; a malformed token exits 2 naming it, `-mark` exits 1 with `INVALID_SELECTION`,
and no font is written in either case. Not run here: the full build, `pnpm check` and the packed-package tests.
