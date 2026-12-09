---
type: Log Entry
title: 'Docs site: a lease no longer trades hands every frame; every scene is watched frame by frame'
generated:
  by: process:docs-new
  at: '2026-12-01T22:00:59Z'
---

A reader in Safari reported one demo "flashing", "toggling between two frames rapidly". It was not reproduced in
Safari: this Mac's screen was locked, and Safari 27 in the iOS 27 simulator showed no alternation at rest, recorded at
60 frames a second, on 66 standalone examples and 36 docs scene pages. One way a box flashes between two pictures was
found and reproduced in Playwright WebKit and Chromium, and is fixed; whether it is what the reader saw is not known.
Follows [the in-app navigation pass](2026-12-01-docs-site-in-app-navigation-and-webkit.md).

- **Lease thrash.** A root has two logical roots and may have three proxies in view. Leases went to the proxies
  nearest the viewport centre with no margin, so where two were equally far, a page moving four pixels either way
  traded the lease every frame: 118 to 120 scene mounts in 120 frames, each restarting a scene in a box that had been
  holding another moment of it, and `R3F cannot retain a disposed default Glyph root` thrown throughout. A holder now
  keeps its lease until another proxy is nearer by a fifth of the viewport (`explainer/lease-policy.ts`).
- **Reader priority.** Input to a proxy with no lease gave it one, and gave it up as soon as the input was delivered,
  so the next scroll took the lease away and the next pointer move took it back. The proxy the reader last acted on
  now keeps its place while it is in view.
- **Frames are tagged.** A proxy records how many frames it was given and which scene the last one came from, and a
  slot presents only to the proxy that asked for the scene it holds.
- **Landing density.** The governor added in the previous pass lowered the density whenever frames ran long. Held
  to 30 frames a second, as a low power mode holds a page, it resized the canvas three or four times on its way to
  the floor for no gain. It now puts the density back and stops when lowering did not shorten the frames.
- **Verification.** `site:verify-pages` watches every proxy for 90 animation frames after it goes live: one scene,
  one size, no change of state, no blank or transparent frame, no two pictures taking turns, no frame for a proxy
  without a lease. `site:verify-browser` adds the contention case above, which the previous build fails in both
  engines, and watches the gallery and the standalone example.

Not verified: desktop Safari 27; a page restored from the back-forward cache; a 120 Hz display.
