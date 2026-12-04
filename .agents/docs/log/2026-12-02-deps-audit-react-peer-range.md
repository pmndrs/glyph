---
type: Log Entry
title: 'Dependency security audit and wider React peer range'
generated:
  by: process:docs-new
  at: '2026-12-02T14:25:13Z'
---

`pnpm audit` on `main` (`0ea9451e1`) reported 67 advisories (4 critical, 18 high), all in development tooling and
none in `@pmndrs/glyph`'s runtime dependencies. Vite 8.4.0, happy-dom 21.0.4, Vitest 4.1.12, shadcn 4.23.1 and
Tailwind 4.3.5 clear the direct ones; nine `overrides` in `pnpm-workspace.yaml` (cross-spawn, fast-uri, ip-address,
minimatch, source-map-js, systeminformation, tinypool, undici, ws) clear the transitive ones. The audit now reports
none, with no peer warnings. Vue 3.5.46 and Tres 5.12.0 moved with them.

The optional `react` peer range of [`@pmndrs/glyph`](../packages/glyph.md) is now `>=19.0.0 <20` (was `<19.3`), which
fixes `npm install @pmndrs/glyph three` failing with `ERESOLVE` under npm 11. The workspace stays on React 19.2.8:
Fiber 9.7.0 (the declared floor) and the published 0.1.0 Labs baseline both require React below 19.3. CI's `Check` job
gained two `glyph:peer-check` steps at React 19.3.1, under Fiber 9.8.2 and 10.0.0-alpha.6.

Tried and left out: Three 0.187.0 fails 38 package tests (issue 335), and `unplugin-typegpu` 0.12.9 requires TypeGPU
0.12.11, above the declared 0.12.5 floor. Not attempted before the release: binaryen, the Unicode data packages,
tsdown, oxfmt, `oxc-parser` and other major versions.

Checked: `pnpm build`, `pnpm test` (1,537 package tests) and `pnpm check` pass; `glyph:peer-check` passes at Fiber
9.7.0 with React 19.0.0, Fiber 9.8.2 with React 19.3.1, and Fiber 10.0.0-alpha.6 with React 19.0.0 and 19.3.1; the
packed build installs with `npm@11 install <tarball> three` and no React pin (React 19.3.1, Three 0.187.0) and
imports.
