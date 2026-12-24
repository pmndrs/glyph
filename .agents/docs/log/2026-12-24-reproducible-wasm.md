---
type: Log Entry
title: 'Shipped Wasm modules are byte-identical on every machine'
generated:
  by: process:docs-new
  at: '2026-12-24T19:16:28Z'
---

One commit built on macOS and on CI's Linux gave different bytes for five of the six Wasm modules of
[`@pmndrs/glyph`](../packages/glyph.md); only the Zstandard decoder matched. rustc orders a module's code by crate ID, which
it derives from Cargo's `-C metadata`. Cargo hashes into that value the absolute path of a path dependency outside the
crate's own folder, and the host triple of every procedural macro, which each crate that uses one inherits. Neither has a
Cargo setting, so the release builds now run rustc through `scripts/support/stable-crate-id-rustc.sh`, which identifies a
Wasm crate by package, version and features.

The four bakers also held panic messages and source locations, so moving a line of Rust, even in a test, changed their
bytes. Their handlers discard both. They now build like the shaper, with `-Cpanic=immediate-abort` and a rebuilt standard
library. The font baker, optimized for size, still passed locations around, which `-Zlocation-detail=none` empties.

A package test rejects a shipped module that names a source file. Windows cannot run the script, so modules built there
work but differ.
