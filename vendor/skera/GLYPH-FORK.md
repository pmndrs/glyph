# skera carried by pmndrs/glyph

This directory is the published `skera` 0.5.1 crate with nine faults fixed. It is wired into
`packages/glyph/rust/font-baker` with `[patch.crates-io]`, so the baker manifest still asks for `skera = "=0.5.1"`.

## Base

- crate: `skera` 0.5.1 from crates.io, checksum `3a07f3ab79d1b30fdfc72a4637ec055f1013040f8791e4a521d6f3e364ee6eb4`
- upstream commit: `734d3e01b1b5ad2e8e5a6fc3226ba8dbe4861830`, path `skera/` in
  <https://github.com/googlefonts/fontations>
- kept verbatim: both licenses, `README.md`, and every file under `src/` except the nine below
- left out: `Cargo.toml.orig`, `.cargo_vcs_info.json`, `Cargo.lock`, `benches/`, `tests/` (their fonts are not in the
  published crate) and, from the normalized `Cargo.toml`, their targets and the dev-dependencies

## What the fork changes

`src/gsub/single_subst.rs`, in `SingleSubstFormat1::subset`: the substitute is
`g.to_u32().wrapping_add_signed(delta) & 0xffff`. OpenType adds `deltaGlyphID` modulo 65,536; the release leaves out
the `& 0xffff`, looks the substitute up under a number no glyph has, and drops the rule. Noto Sans CJK's `calt` widens
the space between Korean words this way (glyph 2429 to 63108), so a subset lost it.

`a_prepared_font_keeps_a_substitution_whose_glyph_delta_wraps` in `packages/glyph/rust/font-baker/src/source_font.rs`
covers the change.

`src/graph.rs`, in `Graph::update_distances`: the weight of a link is computed in `u64`, as in
<https://github.com/googlefonts/fontations/pull/2467>. The release computes `1 << (link_width * 8)` in `usize`, which on
wasm32 turns the weight of a 32-bit offset into 1. The packer then found no order for Noto Sans CJK's `GSUB`, and a bake
of the whole font kept its source; native builds are not affected.
`a default bake prepares a face whose GSUB needs 32-bit offsets` in
`packages/glyph/tests/integration/layout-features.test.mjs` runs the baker's Wasm and covers the change.

`src/lib.rs`, in `try_subset`: the ceiling for a table's buffer, 256 times the source table, is computed in `u64`. The
release computes it in `usize`, which on wasm32 wraps from a table of 16 MiB, so the buffer could not grow and the
subset failed. skera 0.10.0 bounds the buffer another way, without this product.
`a subset grows its buffer for a source table of 16 MiB` in
`packages/glyph/tests/font-baker/integration/wasm-package.test.mjs` covers the change.

`src/lib.rs`, in `subset`: an error in GSUB or GPOS is returned. The release takes every error its serializer did
not record for a table that became empty, and leaves the table out without a word; these two stay when they are empty.
`src/gpos/cursive_pos.rs`, in `CursivePosFormat1::subset`: the coverage lists the glyphs whose records were written. The
release also lists those without anchors, so every later glyph gets the anchors of another.
`src/gsubgpos.rs`, in the class formats of contexts and chains: the loop ends with the last rule set. The release goes one
further when a glyph's class is past it, reads a rule set that is not there and loses the table.
`src/layout.rs`, in `VariationIndex::subset`: an index the font has no variation for is written as the one that means none.
The release loses the table.
`a_rule_is_kept_or_the_font_refused` in `packages/glyph/rust/font-baker/tests/source_against_prepared.rs` covers these four.

`src/lib.rs`, `src/gsub.rs` and `src/gpos.rs`: `closure_glyphs_lookups_features` returns a read error, and the plan keeps
the tag so that `subset` refuses the table. The release goes on and writes the table without lookups.
`src/gdef.rs`, in `Gdef::subset_with_state`: an error other than an empty table is recorded, so `subset` returns it.
`a_font_with_a_table_that_cannot_be_read_is_refused` in the same file covers both.

## Dropping the fork

skera 0.10.0 has the same `& 0xffff`, the other bound for buffers and the cursive coverage, but not the `u64` weight, which
is merged upstream and unreleased, and it still takes errors for empty tables and goes on after a read error while planning. It also brings a CFF subsetter that cannot be left out, which adds 199,780 raw / 80,388 Brotli bytes to
`font-baker.wasm` (measured 2026-12-23). Delete this directory and its `[patch.crates-io]` line when the baker moves to
a release with all of them.
