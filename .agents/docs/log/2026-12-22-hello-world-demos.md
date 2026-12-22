---
type: Log Entry
title: 'Hello-world demos match, and TypeGPU demos show authored colours'
generated:
  by: process:docs-new
  at: '2026-12-22T03:05:02Z'
---

- The Three.js hello world drew one plain greeting. It now draws the React Three Fiber page: three raster formats, the
  globe `span`, and pill buttons under a `TextGroup`'s labels ([examples](../packages/examples.md)).
- The TresJS hello world's HTML format switcher and message field covered its canvas labels. The labels now sit on
  pills that take the pointer, and the field is at the bottom
  ([tres-hello-world](../packages/tres-hello-world.md)).
- Both TypeGPU demos stored Glyph's linear colours in a plain canvas, so every mid-tone was too dark. The hello world
  draws through an sRGB view; the feature tour encodes in `transformColor`, because the tours blend in display space.
  The `format` option's documentation now says so ([glyph](../packages/glyph.md)).

Checked with each app's live check, and in the system WebKit through a `WKWebView`.
