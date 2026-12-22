---
type: Log Entry
title: 'Vector shapes after review'
generated:
  by: process:docs-new
  at: '2026-12-22T16:36:22Z'
---

Three reviews of [vector shapes](2026-12-22-vector-shapes.md) against the source of Three, React Three Fiber, TresJS,
TypeGPU and PixiJS 3D found what one-shape pictures had not. Each has a test that failed before.

- Three sorts transparent draws by the center of their geometry's bounding sphere. All draws of a `ShapeGroup` now share
  one sphere there and keep their own on the mesh, which is what culling reads, so a tilted group stays in scene order.
- `renderOrder`, `frustumCulled` and `layers` are read on every write, so they work after the first frame. A group's own
  `renderOrder` places all its draws; a shape's orders it within the group.
- Pixel strokes measure the viewport being drawn to, so they are right in a render target. Normals follow the visible side.
- React and Vue pass on only the props that changed, and a drawing made again keeps its place among its siblings.
- A contour that returns to within a rounding error of its start is closed there. The line it used to add had no usable
  direction and could make the stroke's records not finite.
- The atlas compacts when any of its grids runs out, refuses what no texture can hold before anything has changed, and a
  TypeGPU buffer that is outgrown between two draws of a pass outlives the pass.
- `parseSvg` reads a source in linear time and limits nesting and `use`. It fits view boxes, takes percentages, keeps a
  malformed path up to its mistake, and paints nothing where it does not know the color.
