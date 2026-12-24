---
type: Workspace Package
title: '@pmndrs/glyph-docs'
description: The documentation site, one page drawn by Glyph that holds every feature as a place with code that runs.
resource: ../../../apps/docs
workspace_package: '@pmndrs/glyph-docs'
documentation_type: reference
tags: [package, docs, three, react, vite]
sources:
  - id: manifest
    resource: ../../../apps/docs/package.json
    title: Site manifest
  - id: islands
    resource: ../../../apps/docs/src/islands/index.ts
    title: Sections and their exhibits
  - id: stage
    resource: ../../../apps/docs/src/stage.ts
    title: What draws an exhibit from its own code
  - id: knowledge
    resource: ../../../apps/docs/scripts/knowledge.mts
    title: Facts, pictures in words and links, and the check over them
generated:
  by: process:docs-new
  at: '2026-12-22T16:01:33Z'
---

# Package reference: `@pmndrs/glyph-docs`

One single-page application is the whole documentation site. It is served under `/docs/`; `SITE_BASE` moves it. Every
address below that opens on its place: `/docs/type/tracking?tracking=0.5`. A host answers an unknown path with
`index.html`.

- `src/islands/` holds the sections. An exhibit is a title, three sentences, its values, and the code that draws its
  board. `src/snippet.ts` runs that code in an interpreter of its own, so a reader or an agent may edit it, and
  `src/stage.ts` draws what it makes with Glyph, `/three/shape` and React Three Fiber.
- `src/samples.json` has the code for each framework, written by `pnpm samples` from the one an exhibit is written in and
  from `samples/` where that cannot be derived. `src/api.json` lists the exports, written by `pnpm inventory`.
- `knowledge/` holds what a board does not show: facts and links for each exhibit, a picture in words for each place, and
  `pages.json`, the longer pages linked to at a commit. `pnpm knowledge` fails on anything that points at nothing.
- `src/spoken.tsx` puts each place on the page as HTML that is read aloud and used by keyboard, and is not seen.
  `src/motion.ts` holds the page still for those who ask for less motion.
- `/docs/fonts/worker` bakes a font of the visitor's in the page, to download and ship, and shows the `glyph bake` command for the same
  file. `src/baker.tsx` is its panel, the one part of the spoken
  article that everyone sees; `src/bake.ts` asks the library's worker, and is sent for with the baker's Wasm when a bake
  starts; `src/baked.ts` holds what came of it for the drawing. `scripts/bake-worker.mts` has Vite bundle the worker. The
  font stays in the page: an agent is told how far the bake is, never the file's name, though a picture it takes of the
  page shows the text drawn there.
- The build also writes `skill.md`, `llms.txt` and `agent/`, which agents read, and the phone page behind the QR code. A
  live session goes through the [relay](page-relay.md) at `VITE_RELAY`, by default `/glyph` on the site's own host.
- The section on Glyph micro is drawn by Glyph. Its links lead to pages that are not published yet.

## Commands

```sh
mise exec -- pnpm --filter @pmndrs/glyph-docs dev
mise exec -- pnpm --filter @pmndrs/glyph-docs check
mise exec -- pnpm --filter @pmndrs/glyph-docs live
mise exec -- pnpm --filter @pmndrs/glyph-docs check:boards http://127.0.0.1:4860/docs
mise exec -- pnpm --filter @pmndrs/glyph-docs check:bake http://127.0.0.1:4860/docs
```

`live` builds on every save and passes the relay's addresses on to it. `check:boards` runs every exhibit in Chrome,
`check:bake` bakes fonts of three scripts there and loads the downloads again, and `fuzz` clicks about at random; all
need a GPU, so CI does not run them.
