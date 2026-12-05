---
type: Log Entry
title: 'Docs site: the zero-copy, one-task presentation is restored; the in-scene Run click is watched'
generated:
  by: process:docs-new
  at: '2026-12-02T03:42:10Z'
---

The reader's report, on desktop Safari 27: on the introduction, after clicking "Run" inside the object showcase, a
box flickers rapidly between that scene and "Glyph Physics", the scene in the box below. It was not reproduced, and
the presentation path changed for it in [the previous pass](2026-12-01-docs-site-proxy-owns-its-frame.md) is put
back.

- **What the click does.** Read end to end: a pointer event on the proxy is sent to that proxy's own input stream
  (`{ proxyId }`, never `'root'`); the scene's camera rig matches it against its own panel and "Run" sets React state
  inside the scene (`object-showcase/scene.tsx`: `mode`, 360 generated objects). The host is not told. Observed in
  Playwright WebKit (WebKit 627.1.2) and Chromium: no scene mounted, no lease, state or ticket changed, both proxies
  were given frames of their own scene only.
- **Not reproduced.** With the second box live, held, and on its still; at 1440×1000, 1440×1700 and 1100×1400 at
  twice the density and 1280×900 at one; with the pointer resting on the scene's pill and with the pointer and the
  wheel moving for the whole run; on this build, on `cfb813bfa` and on `be0a862e4`: every sample of each proxy's
  canvas was its own scene's picture, on every animation frame for 300 to 400 frames, and 60 page screenshots of the
  showcase box taken without reading any canvas showed the showcase. A transfer from a shared WebGPU surface whose
  first scene costs 40 to 270 ms a frame, on the GPU or in command encoding, also reached the right canvas every
  time. Desktop Safari 27 is installed on this Mac but could not be driven: its screen was locked, which suspends the
  page, and remote automation is off.
- **The presentation is the one before the previous pass.** A frame is taken off the shared surface by transfer and
  becomes the contents of the proxy's `bitmaprenderer` canvas, and every live scene of a root is rendered in the one
  animation-frame task. Nothing found says the copy into a 2D canvas or the task per scene is needed for a frame to
  reach the right box, and the copy costs: handing over one frame, measured alone in WebKit, takes 0.80 to 1.04 ms
  of main thread at 1384×748 by transfer and 1.09 to 1.80 ms with the copy, and 2.15 to 2.37 ms against 3.28 to
  3.40 ms at 2076×1558. On whole pages the three builds could not be told apart: the two that present the same way
  differed from each other by as much as either did from the third.
- **Kept.** The ticket a proxy issues for its lease and scene, checked at delivery (three comparisons a frame), and
  the refusal of a surface of another size than the frame.
- **The checks.** The frame watch counts, on every frame, a proxy showing what another scene's proxy shows on that
  frame or the one before; before, it compared pictures only at the end of a run. `site:verify-browser` clicks an
  object in the showcase, presses "Run", confirms from the picture that the dense mode was entered, and watches both
  boxes for 300 frames. Its step that waits for two live scenes on the introduction now scrolls both into view
  itself; it had depended on where a click's own scrolling left the page, and timed out once in WebKit.
- **For Safari 27.** `/examples/diagnostics/scene-mode.html` frames the real introduction, presses "Run" on request
  and counts the frames on which either box held the other's picture, with a switch to stop reading the canvases. A
  box that flickers on screen while the counts stay 0 has the right canvas and is being composited wrongly.

Not verified: desktop Safari 27. The new per-frame rule has not been run against a build known to deliver a frame
to the wrong box. If Safari 27 shows the flicker with the counts at 0, the remedy to try is a WebGPU canvas of its
own per proxy (three.js `CanvasTarget`), which presents the way every WebGPU page does and needs no transfer.
