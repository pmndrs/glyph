---
type: Decision
title: 'One explicit retry rule for failed initialization and fonts'
description: 'A failed glyph.init() or font load is attempted again only when a caller asks, by glyph.init(), a boundary or a font load; never by rendering.'
decision_status: Accepted
decided: '2026-12-22'
generated:
  by: process:docs-new
  at: '2026-12-22T18:10:59Z'
---

# One explicit retry rule for failed initialization and fonts

## Decision

A failed `glyph.init()` or font load is attempted again only when someone asks for it. Rendering, mounting and effects
report the failure again and start nothing.

- **Core.** `glyph.init()` may succeed after any number of failures in one page. A rejected attempt is forgotten, so the
  next call starts one with its own options; calls during an attempt share it. It also restarts an engine that stopped
  and could not restart itself. That call rejects or resolves with the restart, and handles, fonts and texts stay valid.
- **An engine that traps** restarts itself, since a trap is usually one text's input. A text whose own request traps again
  on the fresh engine is withheld until its input changes, so one trapping text costs two restarts. After 16 traps in a
  row with nothing published and nothing that trapped settled, the engine stays stopped until `glyph.init()`. A restart
  that fails with nobody awaiting it is reported as an uncaught error. An application that calls `glyph.init()` for every
  reported failure retries for ever: that is its own explicit request.
- **React** (`/react` and `/pixi3d/react`, one implementation). Components keep throwing the same rejected promise.
  `GlyphErrorBoundary`'s `reset` and a provider's `dismiss` request one retry of everything that failed, wherever it is
  cached, and mount the children again. An application with its own boundary awaits `glyph.init()` or `font.load()` and
  remounts.
- **Vue.** A mounted component reports the failure of the attempt it started once, to `onErrorCaptured`, and stays
  mounted. It draws when a later `glyph.init()` succeeds. There is no `reset`. A failed font is loaded by a remount.
- **Joining is not retrying.** A component may wait for an attempt someone else started.

## Why

- Each attempt allocates a Wasm memory, so a retry from a render could loop allocations. An explicit one cannot. Before
  #320 a failed request was fatal until the page was reloaded, which a dropped connection does not justify.
- React's `use` needs one promise identity per attempt, and a boundary remounts its children, so React needs a signal
  that says "try again". Vue runs setup once per mount and an error does not unmount, so the component can wait instead.
- The state was written three times, for React, `@pixi/react` and Vue, and the copies had drifted: a font that failed
  under `/react` took two presses of `reset`, and four ways of giving a font never recovered under `/pixi3d/react`.
- `glyph.init()` resolved on an engine whose restart had failed, while every text kept throwing.

`tests/integration/init-recovery.test.mjs` holds both React entries to one table of expected requests, texts and errors.

## Consequences

- Supersedes D-334's rule that a failed initialization is fatal for the module's lifetime, and D-305's clause that
  `glyph.init()` returns one promise forever. #320 replaced both without a record. Promise identity after success, and
  D-305's rules for font loads, stand.
- A retry is a page-wide request, so a boundary's `reset` also lets a failure elsewhere be attempted once more when its
  component next renders. That is one attempt for each request.
- Vue has no counterpart of `reset` for a failed font.
