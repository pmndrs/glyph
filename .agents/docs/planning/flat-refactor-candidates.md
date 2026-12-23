---
type: Plan
title: What the renderers and the plan hold only for rollback and comparison
description: A running list, with places, for the scope of the rendering refactor. Notes only; nothing here is agreed.
status: draft
sources:
  - id: publisher
    resource: ../../../packages/glyph/rust/shaper/src/engine/state/flat/publisher.rs
    title: The flat engine's publications in today's plan format
  - id: host-buffer
    resource: ../../../packages/glyph/src/three/internal/host-buffer.ts
    title: Three's buffer mutations
generated:
  by: process:flat-engine-lane
  at: '2026-12-23T00:00:00Z'
---

# What the renderers and the plan hold only for rollback and comparison

Notes made while other work goes on, so the list is not complete. Line numbers are of the commit that last changed a
row. Paths are below `packages/glyph`. The pictures of `benchmark:flat-draw` guard any change made from this list.

| Where                                                 | What it is for                                                                                                           | What flat could hand over                                                               |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `src/three/internal/host-buffer.ts:57-157`            | Buffer writes are staged as operations and uploads, then committed together, so that a refused plan changes no buffer    | The byte ranges written, and the lanes themselves to copy them from                     |
| `src/three/command-buffer-renderer.ts:451` and `:774` | A publication is prepared beside the live draws, then committed, or discarded after an error                             | One pass over the changes. After an error the root holds nothing and is built again     |
| `src/three/internal/draw-bounds.ts:329`               | Compares each placement with a copy to see whether the ink moved                                                         | The bounds of each draw. The engine works them out now (`part_ink`), for the primitives |
| `src/three/text.ts:2109-2132`                         | Every text holds staged, prepared and committed copies of its order, presentation and anchor                             | One current value. Most of these are state of the scene, not of the engine              |
| `src/three/text.ts:1009`                              | `rejectShape` goes back to the last accepted draws                                                                       | Nothing: a failed update leaves the text empty and throws                               |
| `rust/shaper/src/engine/state/flat/publisher.rs:99`   | `draws_like` compares the new draws and primitives with the last ones, to say that the renderer's draw objects still fit | A list of the draws added, changed and dropped. `redraw` already knows them             |
| `rust/shaper/src/engine/transport.rs:256-330`         | A plan is staged, then published with a commit                                                                           | One write into the frame                                                                |
| `rust/shaper/src/engine/staged.rs`                    | A committed and a pending copy of each stage's value                                                                     | Goes with the retained engine. Flat does not use it                                     |

## Not only for rollback

- `StagedBufferUpload.ranges` in `host-buffer.ts` also joins writes that lie close together and limits their number.
  Uploads need that whatever the format.
- `FlatPublisher.unsent` makes the next publication a full one when a renderer missed one. It holds no old state.
