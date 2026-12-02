# Docs examples

One React Three Fiber scene per feature, run inline in the docs pages, in the gallery at `/examples/`, and one at a
time at `/examples/?example=<slug>` — all through the explainer element in `site/docs/components/explainer`: one
renderer and one WebGPU device per page, a bounded pool of logical roots, and a `<glyph-proxy>` per scene that keeps
its last frame when its lease ends.

```
examples/
  index.html                     the one page: the gallery, or one scene with ?example=
  public/diagrams/               the docs' SVG figures, served at /examples/diagrams/
  src/main.tsx                   installs the examples explainer page, then renders the gallery or the preview
  src/catalog.ts                 every section merged; slug → title, docs page, stage options, aspect, scene loader
  src/catalog/<section>.ts       one explainer section's scenes; a docs page loads the sections its root names
  src/theme.ts                   ground, paper, accent, and the world width every scene assumes
  src/fonts.ts                   the checked-in fonts every scene draws from
  src/custom-elements.d.ts       JSX typings for glyph-explainer-root, glyph-proxy, glyph-scene-control
  src/components/
    gallery/                     Gallery, Card — a masonry of proxies under pointer activation
    preview/                     Preview — one proxy filling the page, for a docs iframe
    text/                        shared text building blocks: Caption, Billboard, LabeledRow, TextOnPath
  src/lib/                       paths (torus knot, circle, any three curve, placeOnPath), typewriter, flap wheel, colour, planned-draws
  src/scenes/<slug>/
    scene.tsx                    the R3F scene that runs — a composition, a few dozen lines
    three.ts                     the three.js twin: the same thing imperatively, typechecked, never executed here
    components/                  the scene's own pieces when it has more than one (Ring, Glow, Knot, StripTile, …)
    materials.ts, config.ts      when a scene owns materials or shared constants

../docs/components/
  explainer/                     the element: root (pool, leases, presenter), proxy (poster, live, held frame), controls
  pages/examples/                the catalog as an explainer page; stage.tsx is what every scene stands on
  load-explainers.ts             the docs bundle entry, built to docs/assets/explainer.{js,css}
```

## How a docs page gets its scenes

The docs are a hydrated app: a reader arrives on a page either as a new document or by a navigation the app makes
inside the one they have. Both have to work, so nothing is registered once at load.

- **The script.** Every page with scenes renders `<script async type="module" src="/docs/assets/explainer.js">`.
  It is `async` because React runs a script it renders on the client only when it is; without it a reader who came
  from a page with no scenes would get no elements at all.
- **Sections.** A root names its sections in `data-explainer-page`. `explainer/page-registry.ts` fetches each named
  section once, when a root connects or is given other names. Until its sections are here the root leaves every
  proxy on its still; it never throws for a section that is still loading.
- **Stills.** A proxy shows a still of its scene until the scene's first frame. `explainer.css` carries one
  background rule per checked-in still (`scripts/posters.ts` writes them into the build), and sizes the box from the
  proxy's `aspect` or `height`, so the still is there from the first paint, before the script has run. A covering
  proxy shows its frame at full width, and its still is laid out the same way.
- **Leases.** A root has a few logical roots (`max-slots`) and may have more proxies in view than that. The ones
  nearest the viewport centre hold the leases, and a holder keeps its lease until another proxy is nearer by a fifth
  of the viewport: without that margin a page resting where two are equally far trades the lease on every pixel of
  movement and mounts a scene each time. The proxy the reader last acted on keeps a lease while it is in view.
- **Frames.** The host renders every live scene of a root into one shared surface, one after another in one
  animation-frame task. Each frame is taken off the surface by transfer and becomes the contents of its proxy's
  `bitmaprenderer` canvas, so no pixel is copied on the way to the page. A proxy takes a frame only under the
  ticket it issued for its current lease and scene, so a frame rendered for another proxy, another scene or an
  earlier lease is never shown. Two pages test this in the browser that opens them:
  `/examples/diagnostics/shared-surface.html` puts two colours through one shared WebGPU surface, three ways on
  three schedules, and reads both canvases back; `/examples/diagnostics/scene-mode.html` frames the introduction,
  presses the object showcase's own "Run" pill and counts the frames on which either box held the other's picture.
- **Where stills live.** An example's is `examples/public/thumbnails/<slug>.webp`, captured at the entry's aspect.
  A scene a docs page owns, such as the introduction's, is in `docs/assets/posters/<set>/`, and its root names that
  base in `posters`. `scripts/posters.test.ts` fails when a proxy or an example has none.

A scene is one feature and a few dozen lines; the showcase scenes (kinetic, split-flap, relief, slug-anatomy, ribbon) are the exception, each built from a few components and a material file. Art is generated — gradients, lit materials, simple geometry — never
loaded, so the bundle stays small and every byte a reader downloads is text.

## The twin

Each `three.ts` exports `mount(scene)` and states what the R3F scene states, imperatively: `glyph.init()`, a handle, a
`FontFace` and its `load()`, `createText`, and `glyph.shape()` before the host renders. The docs show it beside the
component so a plain three.js reader sees the parallel. It is part of the typecheck, not of the page.

## Running

```sh
mise exec -- pnpm --filter @pmndrs/glyph-site dev:examples      # http://localhost:5173/examples/?example=hello
mise exec -- pnpm --filter @pmndrs/glyph-site build:examples    # → dist/examples
mise exec -- pnpm --filter @pmndrs/glyph-site build:docs-components  # → docs/assets/explainer.{js,css}, for the pages
mise exec -- pnpm --filter @pmndrs/glyph-site check:examples    # typecheck + both builds
mise exec -- pnpm --filter @pmndrs/glyph-site test              # the explainer's unit tests
mise exec -- pnpm --filter @pmndrs/glyph-site verify:browser    # the built site: one device, poster, live, held, input
mise exec -- pnpm --filter @pmndrs/glyph-site verify:navigation # in-app navigation across every kind of page pair
mise exec -- pnpm --filter @pmndrs/glyph-site verify:pages      # every route loaded fresh, every proxy driven live
mise exec -- pnpm --filter @pmndrs/glyph-site capture:thumbnails [slug… | <set>/<scene>…]  # retake stills from the built site
mise exec -- pnpm --filter @pmndrs/glyph-site check:snippets    # every ts/tsx block in the docs typechecks against the package
```

The three `verify:*` checks run in a GPU-enabled Chromium and in Playwright's WebKit, the engine Safari is built on;
`SITE_BROWSERS=webkit` (or `chromium`) narrows a run, and `SITE_WEBKIT_EXECUTABLE` names a WebKit build's `pw_run.sh`
when the installed revision is not the one this Playwright expects. Playwright's WebKit is not Safari, so a pass
there is evidence about the engine, not a test of the browser.

## Adding one

1. Add a folder under `src/scenes/` with `scene.tsx` (default-export a component) and `three.ts` (export `mount`).
2. Register it in its section's file under `src/catalog/` (`layout.ts`, `styling.ts`, …) with its docs page and
   stage options; `src/catalog.ts` merges the sections.
3. Embed it from the page with `<glyph-proxy root="scenes" data-scene="<slug>" aria-label="…" aspect="16 / 9" />`
   under the page's `<glyph-explainer-root id="scenes" data-explainer-page="<section>" posters="/examples/thumbnails/" …/>`. The gallery lists the
   catalog, so it has the card already.
4. Build the site and capture its still: `capture:thumbnails <slug>`. Commit the `.webp`.

## Attribution

- The kinetic typography showcase is after [Kinetic Typography with Three.js](https://tympanus.net/codrops/2020/06/02/kinetic-typography-with-three-js/) by Mario Carrillo for
  Codrops (2020): text rendered to a render target and wrapped around a torus knot with a scrolling `uv * repeat`.
  The engine replaces the bitmap font; the passages are Emily Dickinson (1861) and Walt Whitman (1855), public
  domain.
