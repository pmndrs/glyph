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
direct bake, `ProjectBakeOptions` has `layoutFeatures`, and `bakeProject()` checks the tokens before discovery and
passes them to every font it bakes. The `glyph bake --help` text shows the option on the discovery usage line, says
it works with both modes and that `--check` is for direct bakes. The design and the alternative not taken are in
[the decision](../planning/decisions/discovery-bakes-take-layout-features.md); the
[package concept](../packages/glyph.md) names the new option.

A review of the first version found seven defects, fixed on the same branch:

- A face the subsetter cannot prepare (Noto Sans CJK) failed the whole project with `SUBSETTING_FAILED` once features
  were named, after earlier fonts were written. A discovery bake now keeps such a face whole and reports
  `LAYOUT_FEATURES_KEPT` for it ([bake-source.ts](../../../packages/glyph/src/internal/bake-source.ts)); a direct
  bake still fails.
- A per-font failure named no file. `bakeProject()` restates one that carries no path with the source font, and the
  CLI prints the notices of fonts written before the failure, which it learns of through the package-private
  [project-bake-observer.ts](../../../packages/glyph/src/internal/project-bake-observer.ts).
- `-mark` was refused by the first font, so it exited 0 in a project without fonts. The baker checks a selection before
  it reads a font, so `bakeProject()` asks it to prepare no font with the tokens before discovery.
- The CLI path validated the tokens at the flag, in `bakeProject()` and for every font. `normalizeLayoutFeatures`
  ([font-selection.ts](../../../packages/glyph/src/internal/font-selection.ts)) freezes its result and recognizes it
  by identity.
- The malformed-token message ended with `JSON.stringify(token)`: a BigInt or circular token threw a raw `TypeError`
  and a string was echoed at any length. It now quotes a string cut to 32 characters and names any other value by its
  type, for every caller (`bakeFont`, `bakeProject`, runtime `loadFont`).
- A discovery bake that found no font exited 0 with nothing on stderr; it now says the option applied to no font.
- Per-font notices were printed before the report on stdout; they now follow it, as in a direct bake.

Checked with `tests/integration/layout-features.test.mjs` against a copy of the built `dist` with the six changed
sources (`node/bake.ts`, `node/cli.ts`, `internal/bake-source.ts`, `internal/font-bake-pipeline.ts`,
`internal/font-selection.ts`, `internal/project-bake-observer.ts`) transpiled over it: a discovery bake of Source
Serif 4 without the option refuses `smcp` text; with `--layout-features smcp,swsh` it shapes small capitals, still
refuses `onum`, and reports `swsh` as missing; `bakeProject({ layoutFeatures })` writes the same bytes; the direct
`--check` and `fontIsUpToDate()` pass for the same tokens and report stale for none or for others; a two-font project
names the right output on each font's line, after stdout; a malformed token exits 2 and `-mark` exits 1 with
`INVALID_SELECTION`, with and without fonts, and nothing is written; a project with Noto Sans CJK JP bakes, with that
face byte-identical to an unnamed direct bake of it; a project with an unparsable second font exits 1 naming that
font after the first font's line; a bare `--layout-features tnum` bakes the current project, and says so where there
is no font. Removing the up-front check from `bakeProject()` fails four of these tests. Not run here: the full build,
`pnpm check` and the packed-package tests.
