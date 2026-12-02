---
type: Log Entry
title: 'Document the 0.2 custom Wasm migration and print every bake failure as one line'
generated:
  by: process:docs-new
  at: '2026-12-01T19:46:54Z'
---

Issue #321: the [0.2 migration guide](../../../packages/glyph/MIGRATION-0.2.md#deploy-custom-wasm-with-the-matching-javascript)
and changelog now tell applications that pass `glyph.init({ wasm })` or host the package's `.wasm` files to deploy all
five binaries with the matching JavaScript. The text shaper ABI is 2 on this branch (`ABI_VERSION` in
`rust/shaper/src/abi_contract.rs`), 1 on `main` and its canaries, and absent (unversioned) in 0.1.0; the
[exact-match rule](../planning/decisions/shaper-abi-1.md) rejects both older forms before initialization.
The font-baker ABI (revision 0, unchecked) gained outline exports and an optional selection field; the raster bakers'
contracts are unchanged; `PMNDRS_font.layoutFeatures` is additive. The [version contract](../planning/version-contract.md),
[architecture](../planning/architecture.md) and [package concept](../packages/glyph.md) no longer state ABI 1 as current.
The existing `shaper-compatibility.test.mjs` already covers the unversioned and future-version rejections.

`glyph bake` printed a raw stack for a `FontBakeError` (an unparsable font, or `--layout-features -mark`) because the CLI
formatted only `NodeBakeError`. It now prints every `bake-failed` error carrying a reason as `REASON: message (path)`,
exiting 1; argument errors still exit 2 with the message and usage.
