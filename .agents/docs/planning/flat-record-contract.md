---
type: Data Contract
title: Flat record contract for renderers
description: What the flat paragraph engine publishes to Three, TypeGPU, PixiJS 3D and custom rasters, how each reads records that keep empty rows between them, and how WebGL2 uploads only what changed.
status: draft
sources:
  - id: flat-engine
    resource: ../../../packages/glyph/rust/shaper/src/engine/state/flat.rs
    title: Record placement, slack and dirty rows
  - id: three-host-buffer
    resource: ../../../packages/glyph/src/three/internal/host-buffer.ts
    title: Three retained buffers and upload ranges
  - id: three-materials
    resource: ../../../packages/glyph/src/three/internal/material-realizer.ts
    title: Lane reads in the Three materials
  - id: typegpu-renderer
    resource: ../../../packages/glyph/src/typegpu/internal/renderer.ts
    title: TypeGPU publication and draws
  - id: pixi3d-mesh
    resource: ../../../packages/glyph/src/pixi3d/internal/mesh.ts
    title: PixiJS 3D mesh realization
  - id: slack-proof
    resource: ../../../benches/src/record-slack-proof.ts
    title: Zero rows draw nothing, per raster and backend
  - id: upload-proof
    resource: ../../../benches/src/lane-upload-proof.ts
    title: Array textures upload only the edited layers on WebGL2
generated:
  by: process:flat-engine-lane
  at: '2026-12-22T00:00:00Z'
---

# Flat record contract for renderers

Status: draft for 0.3.0. "Must change" marks what the renderers do not do yet.

## What is published

A **lane** is one Codec buffer: one row per record. A paragraph's records are in drawing order, with empty rows
between them so that an edit can write in place. A **segment** is a word, or part of one, of at most 64 clusters.

1. **Position.** A record holds its offset from its segment's origin, and a placement slot. The placement lane holds
   one `f32x2` origin per slot. A drawn position is `placement[slot] + offset`. Moving a word writes one placement row
   and no record.
   If a program reads the glyph's index, the lane is `f32x4`: the origin, how many glyphs come before the segment, and 0.
   The glyph's index is that count plus the index in the record.
2. **Empty rows.** A row no record uses is zero in every lane, `stableGlyphId` and `placementSlot` included. Stable ids
   start at 1, so `stableGlyphId == 0` says that a row is empty. An empty row's slot 0 is a real slot and means nothing.
3. **Spans.** A draw names `recordIndex` and `recordCount`; the range may contain empty rows. `recordCount` is
   therefore not a glyph count, and a row's index is not the glyph's index.
4. **Order.** Of two drawn records, the one with the lower row is drawn first. An edit may move a record to another
   row; its stable id stays.
   A paragraph whose fonts need several Codec programs has one set of lanes per program. All sets have the same
   rows, and a row another program draws is empty.
5. **Changes.** A publication names written row ranges per lane. Rows outside them are unchanged, including rows an edit
   emptied: those are written as zeros and named. There are no `copy` patches for records.
6. **Topology.** An edit that keeps every span's start and count keeps the display list. Growth inside the slack at the
   end of a span changes `recordCount` only.

The slack is bounded. Pages of 128 rows start with 112 used, and the engine lays everything out again when the rows
exceed twice the live records plus 1,024.

### What starts a span

A span reads one resource through one program, so it ends where the font, the bitmap strike or the program changes. An
atlas page does not end it: pages are layers of one array texture and the record names its layer.

### Colour glyphs and font instances

Proposed, not built. Layout does not know how a glyph is drawn. A renderer that routes glyphs needs the font, its
instance (axis position), the glyph, the palette if a style sets one, and whether the glyph is a plain outline, layered
or an image. Only the glyph differs from record to record, and records already name it. The rest belongs to the **span**,
which already names one resource: an instance and a palette make a different resource, and a glyph of another kind starts
another span. No record grows. The cost is more spans in text that alternates between kinds, which is rare.

## What every renderer must do

- Draw nothing for an empty row. Instancing it is allowed: a quad scaled by a zero extent covers no pixel.
- Leave empty rows out of anything computed on the CPU: bounds, glyph counts, ordinals, effect seeds and resource
  admission. An empty Slug or MSDF row names
  glyph 0, so a scan that does not skip it makes glyph 0 resident.
- Take a glyph's index from `glyphInfo`, never from the instance index.
- Key per-glyph state by stable id, and look its row up again after a publication that wrote the `stableGlyphId` lane.

`benchmark:record-slack` compares the pixels of packed and spread records for Bitmap, MSDF and Slug on Three's WebGPU
and WebGL2 backends. They are identical.

## Three on WebGPU

Lanes are storage buffers and `updateRanges` become one `writeBuffer` each, so the upload is already partial. The
culling bound already skips empty rows.

Must change:

- The Slug and MSDF admission scans read a draw's whole span for each publication that writes the lane naming its
  glyphs. They must read the written ranges only, and skip empty rows.
- The culling bound is measured again from every record when one of them is written. For a 22,000-glyph draw that is
  the cost of an edit. The engine must publish each span's bounds, since it holds the line boxes and the font's ink
  extents. The renderer keeps its own scan for detached glyph matrices only.

## Three on WebGL2

WebGL2 has no storage buffers. Three's fallback copies a storage attribute into one 2D texture, and
`WebGLTextureUtils.updateTexture` uploads that texture whole: one typed letter sends every lane it wrote in full.
Update ranges are ignored on this path.

| Alternative                                 | Result                                                                                                                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `renderer.copyTextureToTexture`             | Uploads the source texture first, whole, then copies on the GPU.                                                                                                                |
| Instanced vertex attributes                 | Uploads ranges, but WebGL2 has no first instance, so each span needs its own attribute offsets and vertex array. The placement lane is read by slot and cannot be an attribute. |
| `gl.texSubImage2D` on Three's texture       | Uploads rows, but through private backend state.                                                                                                                                |
| **`DataArrayTexture` and `addLayerUpdate`** | Public API. Three uploads the named layers and no others.                                                                                                                       |

**Decision:** on WebGL2 a lane is a `DataArrayTexture`. A layer is 128 x 8 texels, 1,024 rows, and row `i` is texel
`(i % 128, (i / 128) % 8)` of layer `i / 1024`. The texture's data is the retained lane itself, whose capacity is a
multiple of 1,024 rows, so there is no second copy. The placement lane uses the same layout.

`benchmark:lane-upload` draws 32,768 records from a `f32x4` and a `u32x2` lane through both layouts, then edits 128
rows. On Chromium 149 the frames are identical between the layouts, and to WebGPU's. The edit hands WebGL 786,432 bytes with Three's
layout and 24,576 with this one. The proof covers one browser and counts bytes; it does not time the upload.

- WebGL2 guarantees 256 layers, so this layer holds 262,144 rows. A larger lane doubles the layer's height until it
  fits; the shader reads the height from the texture size.
- It uses as many texture units as today: one per lane.
- Growing a lane replaces its texture, as it replaces the attribute today. Capacity doubles, so growth is rare.
- `addLayerUpdate` stays pending while a draw is not rendered. The set is bounded by the layer count.
- The first upload must name no layer, because an empty set is what makes Three upload all of them.

Must change: `storageLane` and `transformStorage` are the only two places that build a lane read. They must choose the
layout while the shader is built (`builder.isAvailable('storageBuffer')`), because a root can exist before its renderer.
The proof does this with one material on both backends. `markStorageAttributeUpdated` must mark layers instead of a whole
texture.

## TypeGPU

WebGPU only. Lanes are read as vertex attributes with a first instance; placement slots and placements are storage
buffers. Uploads are already ranges, and an empty row draws nothing because its quad has no extent. `binding.variant`
scans a span to choose a shader variant; an empty row adds no effect bits, so the result is right.

Must change: the Slug and MSDF admission scans skip empty rows and read written ranges only, as in Three.

## PixiJS 3D

`@pixi/3d` 0.2.1 exposes no instanced draw or per-instance storage to a `Mesh3D`. The renderer therefore builds
vertices from records on the CPU, on both backends. It places every corner itself.

Must change, all in `mesh.ts` unless named:

1. **Empty rows are skipped in `groupByDraw`**, before a record is read, for all three rasters. That one place keeps them
   out of the geometry, `bounds`, `cullBounds` and picking. Today an empty row adds the point `placement[0]` to the
   box, which makes bounds too large and picking wrong.
2. **`ordinal` counts drawn records.** It feeds `aGlyphEffect` and its seed, so slack would shift every later glyph's
   effect. A record needs its row as well: `appendGlyphInfo` computes the row as `recordIndex + ordinal`, which is wrong
   once the two differ.
3. **The one-record path tests the drawn count.** `realizePage` uses a native material row when a span has one record; a
   one-glyph span with slack must still take it.
4. **`SlugBandResidency.use` skips empty rows.**
5. **A span with no drawn record makes no mesh.**
6. **`reusable` compares placements by slot for drawn rows only.** Otherwise a change to slot 0 rebuilds every span
   that has slack.
7. **`stageBuffers` copies every lane a publication touches** so that it can discard the frame. In-place lanes are
   written once and not rolled back, so it must write into the retained bytes.

An edit still rebuilds the whole mesh of its span. To keep the cost to the edit, a mesh must cover a bounded run of rows:
split spans at multiples of 1,024 rows, and rebuild only the meshes whose rows or placements were written. The
split changes neither draw order nor ordinals, which continue across the meshes of a span.

## Custom rasters

A custom raster owns its record and its shader, so the engine can promise less.

- **Rule for authors:** a record whose lanes are all zero must have no extent. A quad placed as
  `origin + corner * size` satisfies it. A program that adds a constant margin in its vertex stage does not, and must
  multiply the margin by whether the size is zero.
- `transformPosition` stays the only way to place a vertex. It adds the placement, and hides the slot from the author.
- **Must change:** `ThreeRasterMaterialContext.namedBuffers` hands authors the storage `attribute`, so each program builds its own
  read and would keep the full upload on WebGL2. It must hand out `read(instance)` instead, which returns the lane's node
  for the current backend. This breaks custom Three programs, which 0.3.0 may do.
- A raster program is never culled, so its bounds need no rule.
- The check belongs in the raster conformance tests: draw a span with slack, compare it with the packed span, for
  every registered program on every backend it supports.

## Order of work

1. PixiJS 3D items 1 to 6, and the admission scans. They are correct for today's packed records too, so they can
   land before the flat engine publishes anything.
2. Array textures for Three on WebGL2, with `read(instance)` for custom programs.
3. Span bounds from the engine.
4. Bounded meshes and in-place buffers in PixiJS 3D.
