---
type: Log Entry
title: 'glyph migrate: a 0.1 to 0.2 migration command for npm users'
generated:
  by: process:docs-new
  at: '2026-12-06T15:55:21Z'
---

The published package gained `glyph migrate [directory] [--write] [--json]` (`packages/glyph/src/node/migrate.ts`),
described in [the glyph package concept](../packages/glyph.md). The two archived ts-morph recipes for the 0.1 to 0.2
renames run only inside a Glyph source checkout through `mise` and `pnpm scripts`, so a project that installed
0.1.0 from npm had no tool: `MIGRATION-0.2.md` told it to run commands it does not have.

The command parses with the package's existing `oxc-parser` dependency, so it adds no dependency and needs no
`tsconfig.json`. It applies four rewrites that carry no decision (`withGlyphs`, `breakApart`, the React `order`
prop, `glyph bake --yes`) and reports the rest as `review` findings with file, line, instruction and guide section,
for a person or a coding agent to resolve.

Checked with an outside project installed by npm: a file using `withGlyphs` and `breakApart` type-checks against
the published 0.1.0, fails against the packed 0.2.0 with `TS2339` on both members, and type-checks again after
`npx glyph migrate --write`. `tests/integration/migrate.test.mjs` fixes the report, the exact rewritten text, the
untouched unrelated file, and that every guide link names a heading of the shipped guide.
