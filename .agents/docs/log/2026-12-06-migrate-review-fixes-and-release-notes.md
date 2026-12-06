---
type: Log Entry
title: 'glyph migrate review fixes, changelog pass and 0.2.0 release notes'
generated:
  by: process:docs-new
  at: '2026-12-06T16:50:53Z'
---

Three evaluations and one adversarial review of `glyph migrate` ([the glyph package concept](../packages/glyph.md))
found defects, all fixed in `packages/glyph/src/node/migrate.ts`:

- Run on the v0.1.0 apps and examples, it crashed on a member named `constructor`: the rule tables were plain objects,
  so inherited keys matched. They are Maps now.
- `--write` wrote file by file, edited `package.json` by searching for a script's decoded text (wrong offsets with
  escapes, wrong script when two share a command), removed `--yes` from other commands of a chain, and rewrote a
  Latin-1 file as UTF-8. It now scans every file before it writes, edits each script where it stands in the manifest
  source, removes `--yes` only after `glyph bake` in the same command, and never writes a file that is not UTF-8.
- It renamed calls on `this` and members the file declares itself; those are reviews now. A file that reaches Glyph
  only through relative imports is treated as a Glyph file, so its renames are fixes.
- It missed namespace imports, re-exports, dynamic imports, `order` and `onError` in `createText`/`set` objects,
  `switch` cases on `failed`, Wasm URLs outside imports, JSX in `.js`, and Vue aliases, kebab-case tags and long-form
  bindings. A bad directory printed a stack; it prints the message and usage and exits 2.
- Two agents (Fable and Sonnet) migrated a 0.1.0 project with only the command and the installed guide. Both reached a
  clean `tsc --noEmit`; all three rewrites were right. Both had to search the declarations for where
  `GlyphInputError` is exported, and one reported the still-valid `ThreeTextMaterial` type as a false positive. The
  instructions and the guide now name the import paths, and only an object literal with `create` is reported.

A coverage audit of `CHANGELOG.md` against `v0.1.0..main` added the entries it lacked (AAT shaping and `rand`
compiled out of the shaper, single-pass double-sided Three text, the `process.env` and duplicate-TypeGPU import
fixes, three `InvalidRequest` refusals, two Slug antialiasing fixes, the codec buffer limit). The GitHub release notes
are drafted at `.github/release-notes/0.2.0.md`, and the [release runbook](../planning/release-0.2.0-runbook.md) names
that file.
