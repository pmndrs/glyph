---
type: Log Entry
title: 'Docs site works when navigated in-app and in WebKit: sections on demand, stills from first paint, no prefetch storm'
generated:
  by: process:docs-new
  at: '2026-12-01T20:53:44Z'
---

A reader in Safari reported the built docs as laggy, with black boxes where scenes belong and
`Unknown docs explainer page: start | styling | layout` in the console. Every browser check until now ran in Chromium
and loaded each route as a new document. Nothing under `packages/` changed; the site's own description is in
[`site/examples/README.md`](../../../site/examples/README.md).

- **Sections on demand.** `load-explainers.ts` registered sections once, on window load, for the roots present
  then. The docs are a hydrated app, so a root reached by client navigation that named another section threw from
  `createScene`. `explainer/page-registry.ts` now fetches each named section once, when a root connects or is given
  other names, and the root leaves its proxies on their stills until its sections are here. The per-section split
  is kept: a walk fetches the sections the visited pages name and no others.
- **The script after a client navigation.** React runs a script it renders on the client only when it is `async`.
  A reader who arrived on a page with no scenes and navigated to one with scenes got no elements at all. The pages'
  script tag is `async`, and their stylesheet has a `precedence`.
- **Stills from the first paint.** A proxy's poster came from the element, so it was a dark box until the script had
  run. `explainer.css` now carries one background rule per checked-in still (`scripts/posters.ts`), sizes the box
  from `aspect` or `height` before the element is upgraded, and colours it as its scenes' ground. The three
  introduction scenes had no still; the capture script takes them from their proxies into
  `docs/assets/posters/introduction/`. `scripts/posters.test.ts` fails a proxy or an example with no still.
- **Stills at the scale of the scene.** Every still was 16:9 whatever the shape of its box. Stills are captured at
  the entry's aspect, the four pixel-camera scenes at the width of a docs column, and a covering proxy lays its still
  out at full width as it does its frame. 18 examples were recaptured.
- **Prefetch.** Next prefetched every sidebar link in view, 1.2 MB each because the search index is in the layout.
  A page load in WebKit made 44 to 53 of them, 18 to 23 MB; it now makes two small ones, and the three pages
  measured went from 26 to 29 MB to 3.5 to 10 MB. `scripts/docs-generator.mts` tells the generator's sidebar and
  pager links not to prefetch.
- **Landing density.** The landing frame is bound by pixels and WebKit shades fewer per frame than Chromium. On a 2x
  display in Playwright WebKit it held 60 frames a second or fell to 30, 20 and 12 at 2160x1350, 2880x1800 and
  3840x2160, depending on the session; Chromium held about 80 at every size. The canvas now lowers its density, to no
  less than 0.75, when two windows of frames in a row run over budget. Measured in one session: 20 to 60 frames a
  second at 3840x2160, with the smaller sizes at 60 before and after.
- **Verification.** `site:verify-navigation` walks the docs in-app in Chromium and WebKit across every kind of page
  pair; against the build before these changes it fails 52 checks. `site:verify-browser` and `site:verify-pages` run
  in both engines (`SITE_BROWSERS` narrows them), and `verify-browser` also holds the idle time to live. On the final
  build: navigation 211 checks per engine, browser 32 per engine, pages 56 plain routes and 44 scene pages with 75
  scenes per engine, 0 failures.

Not done, and seen while verifying:

- Playwright's WebKit is the engine, not Safari. Nothing here was run in Safari.
- In WebKit, presenting a frame to a proxy (`transferToImageBitmap`) took about 5 ms of main thread per frame at
  1038x779 on one scroll of the custom-materials page; in Chromium 0.1 ms. With two live proxies that is a large share
  of a 60 Hz frame.
- React Three Fiber's `state.gl` deprecation warning is logged once per page in WebKit and never in Chromium: it tells
  its own reads from the caller's by V8's stack format. The landing check ignores that one message in WebKit.
- Six pages draw a Mermaid diagram on the client; the page below it moves when it arrives.
- A page's HTML is 1.5 MB and a client navigation fetches 1.3 MB, because the generator puts the search index in
  every layout.
- Each client navigation builds a new renderer and GPU device for the new page's root; the old one is destroyed.
