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
    resource: ../../../packages/glyph/src/typegpu/internal/renderer.ts
    title: TypeGPU renderer, the first to move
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
- Breaking custom engines, and custom Three rasters (`read(instance)`), is accepted for 0.3.0.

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
    transform, // move without shaping (today's `syncTransforms`)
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

To be written by the renderer agent as a short table of records and fields once step 2 works, then agreed with the
flat engine agent before either builds on it. Start from what the device parts actually read; a field no part reads is
left out.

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
8. **Docs:** rewrite `guides/renderer-integration.md` around overriding one part.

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
