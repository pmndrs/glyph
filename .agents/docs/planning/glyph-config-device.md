---
type: Plan
title: GlyphConfig as the device, and one retained state
description: The agreed 0.3.0 renderer refactor. GlyphConfig stays the only place to customize; its renderer side becomes small overridable device parts fed by a list of changes, and display-list replacement, commit/discard and rollback go.
status: draft
sources:
  - id: glyph-config
    resource: ../../../packages/glyph/src/config/glyph.ts
    title: GlyphConfig, schema, command buffer and renderer contracts today
  - id: create-engine
    resource: ../../../packages/glyph/src/internal/create-engine.ts
    title: The binder that runs the schema callbacks
  - id: plan-target
    resource: ../../../packages/glyph/src/internal/glyph-plan-target.ts
    title: Where decode, commit and discard are called
  - id: typegpu-renderer
    resource: ../../../packages/glyph/src/typegpu/internal/host.ts
    title: TypeGPU host behind the device parts, the first to move
  - id: three-config
    resource: ../../../packages/glyph/src/three/internal/define-config.ts
    title: Three config
  - id: example-renderer
    resource: ../../../packages/glyph-example-renderer/src/config.ts
    title: The custom engine example
  - id: flat-record-contract
    resource: ./flat-record-contract.md
    title: What the flat engine publishes
generated:
  by: process:renderer-refactor-coordinator
  at: '2026-12-23T00:00:00Z'
---

# GlyphConfig as the device, and one retained state

## What the owner decided

- The codec stays. It binds shaper and layout output to the renderer's buffer formats, in Rust, with SIMD.
- Glyph emits a list of changes. It does not emit a replaced display list, and it does not become a full RHI: Three,
  PixiJS and TypeGPU already hide the graphics API.
- **`GlyphConfig` is the device.** There is no second object to implement. All customization goes through the config.
  A new engine reuses an existing config and overrides only the parts that differ.
- No rollback. State is changed in place; an error throws. Old state is never kept to go back to.
- Breaking custom engines, and custom Three rasters (`read(instance)`), is accepted for 0.3.0. **Codemod tools are
  provided** for both.

Everything below that list is the proposed design. Names and exact types are the implementer's to settle; record what
changes here, with the reason.

## What is wrong today

1. **The config is hard to reuse.** `config.renderer` in the Three and TypeGPU configs only returns `defaultRenderer`,
   which the root recipe built privately. Someone who spreads the config can wrap or replace the whole renderer, not
   one part of it, such as how a buffer is created or how a draw is made.
2. **An engine writes too much.** Seven `schema` callbacks, `resolve`, `decode`, `commit` and `discard`.
3. **Draws are all or nothing.** Buffers change by ranges, but a changed draw sends `displayList.kind === 'replace'`.
   `retainedTopology` and `preservesHostTopology` exist to undo that, and the engine compares old and new draws to set
   them (`draws_like` in the flat publisher).
4. **Glyph data is copied often:** the engine's lanes, the plan's payload, and the arrays Three and TypeGPU keep.
5. **Prepare, commit, discard** runs through the plan target, all three renderers and the text objects.
   See `flat-refactor-candidates.md` on `spike/flat-engine` for places; that list is not complete.

## Target

```text
text → font program (shaping VM) → flat engine → codec → changes → GlyphConfig device parts → host renderer
                                   the only retained        borrowed for
                                   layout and draw state    the length of the call
```

### The config

A sketch, not a signature to copy:

```ts
defineGlyphConfig({
  fonts, // formats and default, as now
  encode, // the codec descriptor, as now
  commands, // capacities, as now
  root, // the host's root and text objects, as now
  device: {
    resource, // create or update a host resource from a portable one; returns a lease (today's `resolve`)
    buffer, // create or grow a host buffer for a lane
    write, // copy borrowed bytes into a buffer
    draw, // create or change a host draw
    order, // put draws in order; called only when the order changes
    transform, // optional: place a text's transform, or move it without shaping (today's `syncTransforms`)
    finish, // optional: once, after a publication that changed something
  },
});
```

Requirements:

- **Override one part.** A config made from another one overrides a single part and keeps the rest. The override can
  call the part it replaces. Types follow: an override that returns a richer host value is seen by the later parts.
- **Shipped configs are built this way.** `defineTypeGpuConfig`, the Three config and the Pixi config are made of the
  same public parts, with no private `defaultRenderer` path. If a shipped renderer needs something private, the design
  is wrong.
- **Every part has a matching release** (buffer, resource, draw), called exactly once.
- **Raster authors keep their form:** `codecBody` with `p.compile({ rect: […], color: […] })` does not change.
- Hosts that batch (Three, TypeGPU) keep doing so. Parts get programs, materials, clips and order as typed values, never
  numeric engine ids.

### The changes

One publication is, in this order:

1. resources to create or update;
2. buffers to create or grow;
3. byte ranges to write, borrowed from the engine's memory and valid only during the call;
4. draws added, changed or dropped, each with a stable identity;
5. a new order, only if it changed;
6. buffers and resources to release, after nothing draws from them.

An idle publication calls nothing. A full resend is the same list with everything in it; it is not a second path.

Growing wasm memory detaches views, so no part may keep one. Whether Three can do without its own array is an open
question to measure, not to assume.

### Errors

If a part throws, core releases everything that root holds, marks it empty, and throws. The next publication for the root
is a full one from the engine, which still has its state. Other roots are untouched. There is no commit, no discard and
no last accepted draw list. A failed update draws nothing until its input changes.

## Who owns what

| Piece                                                                        | Owner                             |
| ---------------------------------------------------------------------------- | --------------------------------- |
| Shaping VM, font compiler (`glyph-shaper-vm*`)                               | the VM agents                     |
| Flat layout, codec writing, producing the changes (`rust/shaper/src/engine`) | the flat engine agent             |
| `GlyphConfig`, core's binder, the three renderers, the example engine, docs  | the renderer agent (this plan)    |
| **The change format between them**                                           | agreed here, in the section below |

They meet in the middle. The renderer agent first feeds the device parts from **today's plan**, through one adapter
in core that turns it into the changes above. The flat engine later produces the changes itself and the adapter is
deleted. Neither waits for the other. The adapter is scaffolding: no feature is added to it, and it is not shipped.

The shaping VM does not reach the renderer. A renderer must never learn which shaper or font program ran.

### Change format

Agreed with the flat engine agent on 2026-12-23; neither side builds the wire form before step 4 is seen. Ids are engine numbers; core turns them into the values the device parts
returned, so no part sees one. A field that no part reads is left out.

| Record      | Fields                                                                                                                                     | Sent when                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| publication | `full`: whether it names everything                                                                                                        | always                                                                    |
| resource    | id, reference to the portable resource                                                                                                     | a draw needs one the renderer does not hold                               |
| buffer      | id, program, lane (or "placements"), scalar, width, capacity in rows, byte length                                                          | new, or replaced by a larger one                                          |
| write       | buffer id, byte offset, borrowed bytes                                                                                                     | rows changed; a new or replaced buffer is written up to its last live row |
| paragraph   | id, index in the transform table, transform                                                                                                | added, or its transform or index changed                                  |
| draw        | id, paragraph (only for programs that draw per transform), program, variant, resource, first buffer, material, depth, first row, row count | added, or one of these fields changed                                     |
| order       | every live draw id in paint order                                                                                                          | a draw was added, or draws moved; not for a drop                          |
| drop        | ids of draws, paragraphs, buffers, resources                                                                                               | they are gone                                                             |

Rules:

1. **Bounds are not sent.** No device part of any of the three renderers reads the bounds, clip, semantic id, flags or
   logical order of a draw. Three works out its culling bounds from the buffers. If culling by the engine's bounds is
   added later, they come as a record of their own.
2. **Transform belongs to the paragraph,** not to each draw.
3. **A replaced buffer does not mention its draws.** Core knows which draws use it. Core makes the new
   buffer, calls `draw` again for those draws, and then releases the old values. The same holds for a replaced resource.
4. **Rows and row counts are 32 bits.** A draw is one contiguous range of rows; long draws are not split.
5. **One id is mentioned once per publication.** Edits between two publications are added up. A draw added and dropped in
   between is never named. "Changed" may include a draw where nothing changed; core does not compare.
6. **After a failed engine update** the paragraph's draws are dropped and later ones get new ids. That differs from a
   failed device part: there the engine still has its state, and core asks for a `full` publication.
7. **`full` is not another path.** What core holds and a full publication does not name is dropped.
8. **Rows can be blank.** A draw's range may hold unused rows, all zeros, kept as room for edits. A zero row draws
   nothing. The row count is not a glyph count, and culling must skip these rows.
9. **A draw may have no resource.** Decorations have none, nor will the missing-glyph box.
10. **A larger buffer keeps its id.** The record comes again with the new capacity, then every live row is written. The old
    buffer is not in `drop`: replacing it is its release.
11. **A program's buffers have consecutive ids** in the program's lane order, so the first id and the program name them all.
    Buffer ids are unique across the engine.
12. **One placement buffer for each root,** two floats a row, or four when a program reads the layout index. Every draw
    whose program has a placement column reads it, and no draw names it.
13. **Draw ids are never used again** and are unique across the engine. The engine sends `order` for the whole root, joined
    across its paragraphs.
14. **After an engine restart ids start again,** and the first publication is `full`. Core must keep nothing of what it
    held under the old ids that this publication does not state anew.

Open, without effect on the format: whether one draw may cover several paragraphs. The flat engine agent measures it when
several texts share a root.

## Steps

Each step ends committed, with its checks green.

1. **Baseline.** Record the pictures, package size (raw, gzip, Brotli) and publication times of the branch point: first
   publication, one-letter edit, idle, move only, direction change. Native and wasm wherever Rust is involved.
2. **Config and device parts**, with composition and its types, plus the adapter. Prove it on **TypeGPU** first.
3. **The example engine** (`glyph-example-renderer`) as an override of an existing config where it can be, and one small
   test engine that changes a single part. Count the lines a custom engine needs before and after.
4. **Stop and report** to the coordinator: pictures, size, speed, lines, and the change format. The coordinator shows the
   owner before the other renderers move.
5. **Three**, then **PixiJS 3D**, one at a time. Remove staged buffers, commit/discard, the three copies of text state,
   `rejectShape`, and the placement comparison.
6. **Delete** what nothing uses: schema callbacks, `CommandBufferView`, `DisplayList`, `retainedTopology`,
   `preservesHostTopology`, `PreparedRendererCommit`, `defaultRenderer`. No compatibility layer.
7. **Join the flat engine's own changes** when they exist, and delete the adapter.
8. **Codemod**, once the owner has seen the config shape (after step 4): a dated recipe in `codemods/`, following the
   `codemod` skill, for custom engines and for custom Three rasters. It changes only what is certain to be right. A
   hand-written `decode` body is left as it is and marked, with exact guidance in the instructions. It must never produce
   code that compiles and draws wrongly. Proof: run it on copies of the example renderer and example raster as released in
   0.2.0, type-check, and compare pictures. Users also need a way to run it outside this repository.
9. **Docs:** rewrite `guides/renderer-integration.md` around overriding one part.

### Migration table

Kept up to date while the parts are written; the codemod is made from it.

| 0.2.0                                                                                  | 0.3.0                                                                   | Automatic?                                         |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------- |
| `resolve(context)`                                                                     | `device.resource(boundary, input)`; a `resourceLease` is still accepted | yes; readers of the value then use `.value`        |
| `schema.program`, `material`, `transform`                                              | gone: parts get the program, material and transform themselves          | only when the callback returns its argument        |
| `schema.buffer(boundary, input)`                                                       | `device.buffer(boundary, input)`, which makes the host buffer           | no: marked                                         |
| `schema.batch`, `instance`, `instanceSpan`                                             | `device.draw(boundary, input)`                                          | no: marked                                         |
| `schema.preservesHostTopology`                                                         | gone                                                                    | yes: removed                                       |
| `defineGlyphSchema`                                                                    | gone                                                                    | yes when its config is converted, otherwise marked |
| `renderer().decode`, `commit`, `discard`                                               | `device.write`, `draw`, `order`, `finish`                               | no: marked                                         |
| `renderer().syncTransforms`                                                            | `device.transform`                                                      | an empty body is removed, otherwise marked         |
| `renderer().dispose`                                                                   | `dispose()` of each value, and `dispose` in the root's create options   | no: marked                                         |
| `defaultRenderer` in the root's create options                                         | gone; the root's host state is its `boundary`                           | no: marked                                         |
| `shape.accepted(result)`                                                               | `shape.accepted()`; read the result from the boundary                   | only when the hook takes no argument               |
| `GlyphConfigBindings`, `CommandBufferView`, `DisplayList` and other display-list types | gone                                                                    | no: marked                                         |
| a spread of `defineTypeGpuConfig(…)` that replaces `renderer`                          | the same spread, replacing one part of `device`                         | no: marked                                         |
| Three raster variant without `read(instance)`                                          | must add `read(instance)` (step 5)                                      | to be decided in step 5                            |

**How users run it (proposal, for the owner).** `@pmndrs/glyph` already ships `npx glyph migrate`, which did 0.1 to 0.2, with
`MIGRATION-0.2.md` beside it. Add the 0.3 rules to that command and a `MIGRATION-0.3.md`. Nothing new is published and users
know the command. The repository recipe and the command must share their test cases, so that they cannot disagree.

## Done means

- Pictures equal to the baseline in all three renderers, WebGPU and WebGL2; any difference is explained, not accepted
  silently.
- A test engine overrides one part of a shipped config, in tens of lines, using public API only.
- An error thrown in each part leaves the root empty, leaks nothing, and the next publication draws correctly.
- An edit that changes one draw makes, changes or drops that draw only.
- No slower than the baseline in any case of step 1, and the package is smaller. A miss is reported as a miss.
- Nothing left of prepare/commit/discard or of comparing old draws with new.

## Not in scope

Shaping, line breaking and layout behaviour; colour glyphs (`spike/color-glyphs`, joined later); codec operations
(merging the common rectangle steps comes after, in Rust); new features.

## Log

Add dated notes here: decisions, failures, measurements. Keep failed attempts.

- 2026-12-23: plan written from the code at `7d2829ad0`. The flat engine's publication is written but not committed.
- 2026-12-23: the change format was drafted from what the device parts of all three renderers read. Bounds, clip, semantic
  ids, flags and logical order are read by none, so they are left out rather than sent as small changes.
- 2026-12-23: design choices for the parts, where the sketch above left room:
  - A part returns a value with `dispose()`. That is the matching release, and it travels with the value, so an override
    that wraps a value wraps its release too. A `resourceLease` fits this, which lets `resolve` migrate unchanged.
  - Failed attempt: `buffer`, `resource` and `draw` took the previous value last, so that a part could keep it. A part that
    names its own return type among its inputs makes TypeScript give up inferring an override. Removed. A part always
    returns a new value, and core releases the old one after nothing draws from it. Whether Three needs to change a draw
    in place is decided in step 5, as a separate optional part.
  - Every part gets the root's `boundary` first, as the schema callbacks did. That is the public home of host state.
  - A seventh part, `finish`, is optional and runs once at the end of a publication that changed something. TypeGPU merges
    draws and loads newly seen glyphs there, once instead of per write.
- 2026-12-23: the flat engine agent agreed to the format and added rules 8 to 13.
- 2026-12-23, step 2, TypeGPU on device parts:
  - Three and PixiJS 3D keep working over `config/legacy-glyph.ts`. Its `defineGlyphConfig` adds `legacyHandle`, the old
    path, so only a bundle with such a config carries it. All of it is deleted in steps 5 and 6.
  - After a part failed, the root draws nothing until something invalidates it again, such as a text update. There is no
    automatic retry, as before.
  - An override by spreading infers its types. An engine written from nothing should name its draw input type or its whole
    config type, because TypeScript cannot infer the material from a destructured input.
  - A config that adds a raster format needs its handle to accept that format: `defineTypeGpuConfig<typeof myFormat>(…)`.
- 2026-12-23, step 3, the example engine is now an override of the TypeGPU config: its own fonts, codec program and
  `device.resource`, nothing else. This needed public pieces of a TypeGPU program (`createTypeGpuSceneGroup`,
  `typeGpuScene`, `typeGpuShaderRoot`, `typeGpuColorTarget`, `typeGpuLane`, `typeGpuPipelineInPass`,
  `createTypeGpuCodecProgram`). They are the functions the shipped programs use themselves.
  - A shape-only import briefly loaded the text codecs, because the scene group stood in `pipeline.ts`. The entry test
    found it; it is in `scene.ts` now.
- 2026-12-23, measurements of steps 2 and 3 against `7d2829ad0`:
  - **Pictures.** TypeGPU: 0 changed pixels in 31 scenes. Three (Bitmap, MTSDF, Slug; WebGPU and WebGL2) and PixiJS 3D
    pass their own picture checks over the bridge.
  - **Custom engine.** The example engine went from 1,678 lines to 190 as an override. The smallest engine that reuses
    nothing (plain WebGPU, one format, `/core` only) is 235 lines in
    `benches/src/benchmark/labs/standalone-glyph-engine.ts`. Both draw the same pixels as the old example.
  - **Size**, minified / gzip / Brotli. TypeGPU app 683,268 / 150,262 / 122,397 to 656,091 / 145,283 / 118,434. Three app
    645,732 / 163,049 / 133,725 to 654,531 / 166,661 / 136,490: a miss, caused by carrying both paths. In that bundle the
    old path is 7.0 kB gzip and the device parts with the adapter 3.2 kB. Estimate after step 6: about 3 kB gzip below the
    branch point, before any saving inside the renderer itself.
  - **Speed**, medians of 29 interleaved pairs, load average 39 to 73 on a machine shared with other agents; see the table.
    Uploads and bytes are identical in every case. The Wasm is the same file, so native timings cannot differ and were not
    run. The 5,000-letter edit runs at one of two speeds in each process, on both sides: near 390 or near 1,050
    microseconds. The fast tenth is equal (389 before, 384 after, in 12 more pairs). Over all 41 pairs the slow speed came
    19 times before and 23 times after, so the medians in the table do not show a difference. The cause is the processor core; see below.

| Case                   | Step      | Before, median (best) µs | After, median (best) µs | Median of pair ratios |
| ---------------------- | --------- | ------------------------ | ----------------------- | --------------------- |
| 1 text, 90 letters     | first     | 447 (237)                | 449 (192)               | 0.78                  |
| 1 text, 90 letters     | edit      | 80.1 (71.0)              | 67.6 (58.7)             | 0.87                  |
| 1 text, 90 letters     | idle      | 0.1 (0.1)                | 0.1 (0.1)               | 1.00                  |
| 1 text, 90 letters     | move      | 0.3 (0.3)                | 0.4 (0.3)               | 1.29                  |
| 1 text, 90 letters     | direction | 95.3 (72.4)              | 69.2 (62.1)             | 0.88                  |
| 1 text, 5,000 letters  | first     | 4,415 (1,831)            | 4,275 (1,679)           | 0.97                  |
| 1 text, 5,000 letters  | edit      | 438 (397)                | 1,037 (384)             | 1.21                  |
| 1 text, 5,000 letters  | idle      | 0.1 (0.1)                | 0.1 (0.1)               | 1.00                  |
| 1 text, 5,000 letters  | move      | 0.2 (0.2)                | 0.2 (0.2)               | 1.25                  |
| 1 text, 5,000 letters  | direction | 3,651 (1,512)            | 3,433 (1,515)           | 0.96                  |
| 200 labels, 12 letters | first     | 17,434 (7,201)           | 17,759 (7,536)          | 0.93                  |
| 200 labels, 12 letters | edit      | 213 (84.6)               | 73.4 (38.7)             | 0.40                  |
| 200 labels, 12 letters | idle      | 0.1 (0.1)                | 0.1 (0.1)               | 1.00                  |
| 200 labels, 12 letters | move      | 0.4 (0.2)                | 0.2 (0.2)               | 1.18                  |
| 200 labels, 12 letters | direction | 206 (78.3)               | 41.3 (36.4)             | 0.43                  |

- 2026-12-23, flat publication (`b8d9ee4af`) merged. The shipped shaper module built from the merged Rust is the same file,
  byte for byte, as at the branch point.
  - **Glyph count.** In a config with `glyphInfo: true` TypeGPU's shaders read placement rows of four floats and add the
    row's count to the index. Without it they read two floats, as before. The buffer part converts rows when the
    engine sends the other width, so the retained engine (two floats) works too.
  - **Pictures of both engines.** `benchmark:flat-draw` now draws with TypeGPU as well. On all three renderers every one of
    522 frames is equal or differs by one step of 255 in at most 0.2 % of the lit pixels. TypeGPU first showed up to 6 steps
    in single glyphs: GPUs round a corner to 1/256 pixel, the engines' sums differ by up to 1/16384, and some corners lay
    exactly halfway. The proof places the text off those points; its rule did not change.
- 2026-12-23, **the two speeds of the 5,000-letter edit** come from the processor, not from Glyph. The Apple M4 has 4 fast
  and 6 efficient cores, and on a loaded machine the process moves between them. A fixed loop without Glyph, timed before
  every edit, also runs at two speeds (14 and 65 microseconds), and the edit is fast when that loop is fast. Medians of
  three runs of each kind, load average 50 to 100, in microseconds:

| Change                                      | Before, fast / slow core | After, fast / slow core |
| ------------------------------------------- | ------------------------ | ----------------------- |
| none, letter in the middle                  | 480 / 1,462              | 417 / 1,334             |
| letter at the start                         | 420 / 1,371              | 397 / 1,301             |
| letter at the end                           | 635 / 1,879              | 592 / 1,792             |
| only optimised Wasm (no tier-up)            | 412 / 1,276              | 392 / 1,234             |
| 128 MiB young generation, so no collections | 473 / 1,354              | 412 / 1,341             |

Garbage collection, Wasm tier-up, memory growth (none happened) and the letter typed do not make the two speeds. Which
core a sample ran on is concluded from the loop; the system does not report it. Speed comparisons on a busy machine
should time such a loop too and compare only samples of one speed.

- 2026-12-23, faults found by the Bombadil suite:
  - TypeGPU uploaded the 8 bytes of its viewport in every idle frame, for text and for shapes. Fixed: only a new size is
    uploaded.
  - After an engine crash TypeGPU draws every text again, with the right font, colour and order
    (`typegpu-engine-restart.test.mjs`). That passed without a change: resource ids are made from the content, buffers
    are written whole, and a draw is made again when what it draws from is another value.
  - Three drew the last text of a root once more when it was disposed and rendered in one task, lost texts after a crash,
    and kept the storage textures of disposed roots on WebGL2. Fixed, with the viewport upload, in four commits for main
    (`fix/renderer-faults`), and here. The crash fix is in `typed-command-tree.ts`, which step 6 deletes. The other two
    must survive step 5; their tests are `three-last-text-disposed.test.mjs` and `three-storage-textures.test.mjs`.
- 2026-12-23, **GPU time of TypeGPU**, `benchmark:typegpu-parity --perf`, both builds in the same folder, five runs each in
  turn, medians in microseconds. No difference beyond the spread between runs. The WGSL of the picture scenes is
  the same, by digest. A first comparison in two folders showed up to 47 % more GPU time and 30 % less time for a batch;
  either build shows that when it runs in the other folder, so it does not come from the code.

| Latin subset, one draw     | GPU pass, before / after | Batch per frame, before / after | CPU per frame, before / after |
| -------------------------- | ------------------------ | ------------------------------- | ----------------------------- |
| 1 text                     | 20.5 / 20.3              | 46.6 / 47.0                     | 3.5 / 3.8                     |
| 200 labels, 1,690 glyphs   | 35.6 / 34.5              | 55.4 / 54.4                     | 3.6 / 3.6                     |
| 1,000 labels, 8,890 glyphs | 97.5 / 97.5              | 71.5 / 72.5                     | 3.6 / 3.7                     |

- 2026-12-23, **Bombadil** (`benchmark:bombadil`, merged from `spike/bombadil`): the short mode passes for Three on WebGPU
  and WebGL2, TypeGPU and PixiJS 3D, with engine crashes among its actions. The four faults fixed above left the list of
  known faults; `clipped-text-vanishes` and `invisible-caret` are the engine's and stay on it. The first run reported
  three leaks that were none: a resize had freed the renderer's own target before the count, and the geometry atlas
  of PixiJS 3D had opened a page that it keeps. Both are out of the count now; over 82 releases nothing grew.
- 2026-12-23, **Kimun 0.46.1** on the files of `packages/glyph/src` that changed since the branch point, before and after:
  74.3 (C+) and 76.0 (C+); cognitive complexity 56.6 and 60.4, Halstead effort 57.6 and 59.2, file size 72.9 and 74.4. The
  worst are `three/text.ts` (36.7), `create-engine.ts` (46.0) and `draw-realizer.ts` (53.6), which steps 5 to 7 change.
- 2026-12-23, **full checks** of this branch and of `fix/renderer-faults`: the node suites (1,353 and 1,397 tests), the
  picture and parity checks and the live checks pass. Bombadil finds all 15 planted faults. Its long mode passes for Three
  in three runs, and stops in the others:
  - A text vanished on every renderer, one edit after a crash. `fix/placement-growth-draws` repairs it: with the wasm of
    that branch the same 557 frames draw right on all three.
  - TypeGPU and PixiJS 3D on WebGPU stopped at a caret beside a mark without a letter, which newer versions of the suite
    list as the engine fault `joined-caret`.
  - The MSDF run did not start: its font artifact is larger than the limit of 64 MiB.
