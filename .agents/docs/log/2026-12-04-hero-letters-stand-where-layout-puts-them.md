---
type: Log Entry
title: "Hero letters stand where each frame's layout puts them"
generated:
  by: process:docs-new
  at: '2026-12-04T19:05:29Z'
---

The reader reported that where text is pushed around, letters mix and jumble and the motion is not smooth. On the
[hero](../packages/hero.md) that was the letters, not the layout.

- **What was wrong.** Every body letter rode an underdamped spring of its own random rate (`520 + 460 * jitter`,
  damping 0.7) to wherever the layout moved it. With the stone moving, the layout moves most letters on every frame,
  so the lines beside it were never at rest: in a stepped capture of the stone beat, ten or more lines beside the
  stone read as scattered letters (frame 879 at 30 frames a second).
- **What changed.** A letter on the page is set exactly where the layout has it, in the frame the layout changed.
  The spring remains for letters coming back to the page, at one shared rate (`LETTER_STIFFNESS`) and without
  overshoot. In the same capture every line beside the stone is readable; only letters the stone has taken are away.
- **A second fault this exposed.** The column count and page width rode springs that overshot. With letters now
  following the layout exactly, the turn at the top of the overshoot broke a paragraph one way for one frame and then
  the other; `hero:verify` reported it in WebKit at 19.6 s, three runs in three. Both springs are now critically
  damped, and the 62-second loop has no such frame in Chromium or WebKit.
- **The engine was checked first.** Retained flow equalled a cold layout at each of 3,000 steps along the stone’s
  path, in one region and in two columns.
- **Fonts.** The seven bakes were stale against the baker on `main` and are rebaked: 1,367,000 to 782,180 bytes.
- **Left for the owner.** The essay still says that on letting go of a gutter “the letters that had to travel arrive
  a moment late and settle”. They no longer do; the sentence or the behaviour should change. GPU time on the full
  tier is 9 to 11 ms a frame at 1600×900 on an M4 and was not worked on.
- **Checked.** `hero` check; `hero:verify` on the built site, 74 of 74 in Chromium and Playwright WebKit 2370. Not
  checked: desktop Safari 27 and Firefox.
