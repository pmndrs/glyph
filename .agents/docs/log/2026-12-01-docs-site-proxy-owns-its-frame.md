---
type: Log Entry
title: 'Docs site: a proxy copies its frame and accepts it only under its own ticket'
generated:
  by: process:docs-new
  at: '2026-12-01T22:43:11Z'
---

The reader, on desktop Safari 27, saw the first scene of a page alternate with the second scene's picture: the
introduction's cubes showing the physics scene. That is one proxy showing a frame rendered for another. It was not
reproduced. This Mac's screen could not be captured. Safari 27 in the iOS 27 simulator showed both scenes steady, but
it has no WebGPU adapter and draws with WebGL2, so it says nothing about Safari's WebGPU. Follows
[the lease pass](2026-12-01-docs-site-lease-thrash-and-frame-watch.md).

Every proxy of a root is presented from one shared surface, and the host renders the next scene into that surface
straight after, in the same task. `/examples/diagnostics/shared-surface.html` does exactly that with two colours and
three ways of presenting, on three schedules, and reads both canvases back. In Chromium every way is right. In
WebKit 26.5 reading the surface with `drawImage` gives the second canvas the first colour on 60 frames of 60 when
both are drawn in one task, and is right when they are drawn in separate tasks; both ways that take the frame by
`transferToImageBitmap` are right. What Safari 27 does is not known: the page is there to be opened in it.

- **A proxy owns its pixels.** `presentSurface` in `explainer/root.tsx` takes the frame off the surface by transfer,
  draws it into the proxy's own 2D canvas and closes it. Before, the transferred image was kept as the canvas's
  contents, which leaves the box showing whatever storage the browser handed over. This is a guess at Safari 27's
  fault, not a finding.
- **A frame is delivered under a ticket.** A proxy issues a ticket (proxy, scene, lease number) when it takes a lease;
  the slot carries it through render to delivery, and the proxy draws a frame only while that ticket is the one it
  holds (`explainer/frame-ticket.ts`). A frame for another proxy, another scene or an earlier lease is dropped at
  delivery, in whatever order frames arrive. A surface of another size than the frame is not drawn.
- **One scene per task.** The host rendered every live scene of a root in one animation-frame task. It now renders
  the first there and each further one in a task of its own, ahead of the next frame
  (`explainer/frame-scheduler.ts`). On the diagnostic page every way of presenting is right on that schedule in both
  engines tested, including the one WebKit gets wrong in one task. Also a guess at Safari 27, for the same reason.
- **The checks compare pictures.** The frame watch had tags, states and alternation, and passed a build in which two
  boxes showed one scene in WebKit (the `drawImage` way above). It now fails two proxies of different scenes that end
  a run showing the same picture, and `site:verify-browser` watches the introduction's two scenes live together.

Not verified: that desktop Safari 27 no longer alternates. If the diagnostic page shows a wrong canvas there for the
transfer-and-copy row on the two-tasks schedule, the remedy is a surface per proxy (three.js `CanvasTarget`), which
would also remove the per-frame copy.
