---
type: Log Entry
title: 'Docs scenes draw every frame under their own renderer settings'
generated:
  by: process:docs-new
  at: '2026-12-04T18:40:07Z'
---

The reader reported that examples still flash between states and that any lag in them is unacceptable. Two faults
were found on the pages and fixed; the swap between two scenes reported on desktop Safari 27 in
[the December 2 pass](2026-12-02-docs-site-zero-copy-presentation-restored.md) is still not reproduced.

- **A frame cap dropped frames on a 60 Hz display.** The root rendered only when `timestamp - lastFrame >= 1000 / 60 - 1`.
  Animation-frame timestamps on a steady 60 Hz display jitter by more than that millisecond, so a frame arriving a
  little early was skipped and the scene held a picture for two refreshes. Measured in headed Chromium with real
  vsync: 30 to 97 of 481 frames missed before; 0 of 481 in three runs after. The root now renders on every animation
  frame; the display sets the rate.
- **Tone mapping leaked between scenes.** Every scene of a root draws with the one shared renderer, and a lit example
  wrote `renderer.toneMapping` on it. An unlit example beside a lit one was then drawn through AgX until its own
  effect ran again: on the Examples page the kinetic card’s ground went from 13,16,26 to 3,7,19 when the lit split-flap
  card mounted. A scene now states its tone mapping on a `GlyphFrameSettings` it is handed, and the root applies that
  scene’s setting, or the renderer’s own, immediately before drawing that scene.
- **Checked and not at fault.** Retained flow equals a cold layout at every one of 3,000 steps of the exclusion demos’
  path (one region and two columns). Across 44 pages in Chromium and Playwright WebKit no proxy was given another
  scene’s frame, and a scene resumes where it paused.
- **The checks.** `site:verify-browser` gains a part that holds a lit and an unlit example live together, requires
  each to be drawn on at least 119 of 120 animation frames, and requires the unlit one’s ground to equal the theme’s.
  It passes in Chromium and Playwright WebKit 2370.
- **Not verified.** Desktop Safari 27 and Firefox. Safari could not be driven here (remote automation off, screen
  locked).
