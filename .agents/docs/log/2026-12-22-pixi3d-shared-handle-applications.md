---
type: Log Entry
title: 'PixiJS 3D: texts of one handle survive a destroyed Application, and Bitmap pages upload as R8'
generated:
  by: process:docs-new
  at: '2026-12-22T02:00:29Z'
---

**Destroyed Applications.** The [glyph package](../packages/glyph.md) PixiJS 3D renderer shares materials between the
texts of one handle. `@pixi/3d` 0.2.1 fails the next render of an Application that draws a material another, destroyed,
Application also drew. The React entry's default handle lasts as long as the page, so two `<Application>`s met this
with default settings. The earlier advice, a handle per Application, was a setup rule, and is withdrawn. Instead, when
any renderer is destroyed, every pooled text material is made again and set on its meshes. This happens before the next
render of any renderer, or at the end of the task. With no text, nothing is renewed.

The [benchmarks](../packages/benchmarks.md) parity page proves it on WebGPU and WebGL2:

- The `applications` check now draws through the page's own handle. It covers seven scenes with a shared and a per-mesh
  custom material, Applications created in either order, a destroyed Application's texts moved to a new one, and an
  Application destroyed with its texts. All 56 cases have 0 differing pixels.
- A new `react` check runs two `@pixi/react` `<Application>`s with a default-handle `<Text>` per format, unmounts one,
  then mounts a third. Every frame has 0 differing pixels.

Both checks fail without the renewal:

- WebGL2 throws reading a destroyed buffer.
- WebGPU loses the text, for example all 69,264 lit pixels of bitmap-labels, with a `MaterialStore` validation error.

**Bitmap upload.** The widening of Bitmap pages to RGBA rested on a claim that does not reproduce: that a mixed WebGL
batch drops R8. The real limit is that pixi.js 8.24 uploads at WebGL's default `UNPACK_ALIGNMENT` of 4. As a result,
WebGL2 refuses an R8 page whose width is not a multiple of 4. Pages now upload as R8, with each row padded to 4 texels
and the U coordinates scaled to match. That is a quarter of the GPU memory, and pages 1024 texels wide are unchanged.

A probe compared this against the RGBA upload, at page widths of 1021, 1002, 1023 and 1024 and with 3 and 9 layers. It
mixed in MSDF, Slug and an RGBA-textured mesh, and drew with linear, nearest and snapped sampling, and after a lost
context or device. All 24 frames match on both backends. The new `bitmap-narrow-page` scene, a 1021-texel page, has
0 pixels over Three. Without the padding, WebGL2 loses 63,553 of its 72,496 lit pixels.
