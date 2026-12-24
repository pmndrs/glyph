---
type: Log Entry
title: 'Failed initialization and fonts recover the same way everywhere'
generated:
  by: process:docs-new
  at: '2026-12-22T18:10:59Z'
---

Recovery from a failed `glyph.init()`, a stopped engine or a failed font now follows
[one rule](../planning/decisions/one-explicit-retry-rule.md) in the core, `/react`, `/pixi3d/react` and `/vue`
([`@pmndrs/glyph`](../packages/glyph.md)). `glyph.init()` restarts an engine whose own restart failed. One `reset` or
`dismiss` retries every failed font once. Mounted Vue text appears when `glyph.init()` succeeds, with no remount. The three
copies of the default-handle state are one module, and both React entries share one error boundary.
