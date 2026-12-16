# Extrude a shaped label in Three.js

Use this for a static title that needs real side faces. Bake the font with `--outlines` and pass a
[Three.js label](../README.md) and a material to the helper below. This example uses Three.js r187.

Read the shaped glyphs in place. Recreating the line from individual characters can lose substitutions,
fallback fonts and positioning. Each outline is in em units relative to its pen. Flip the y axis for both
the outline and the pen to get a y-up group with its origin at the top left of the paragraph.

```js
import { ExtrudeGeometry, Group, Mesh, ShapePath } from 'three/webgpu';

function extrudeLabel(label, material) {
  const layout = label.glyphs();
  const group = new Group();
  const cache = new Map();

  for (let i = 0; i < layout.glyphCount; i++) {
    const key = `${layout.glyphFontSlots[i]}/${layout.glyphIds[i]}`;
    if (!cache.has(key)) {
      const path = new ShapePath();
      for (const contour of layout.outlineAt(i)) {
        if (!contour.length) continue;
        path.moveTo(contour[0][0], -contour[0][1]);
        for (const [, , cx, cy, x, y, line] of contour) {
          if (line) path.lineTo(x, -y);
          else path.quadraticCurveTo(cx, -cy, x, -y);
        }
      }
      const shapes = path.toShapes();
      cache.set(key, shapes.length ? new ExtrudeGeometry(shapes, { depth: 0.12, bevelEnabled: false }) : null);
    }

    const geometry = cache.get(key);
    if (!geometry) continue;
    const mesh = new Mesh(geometry, material);
    mesh.scale.setScalar(layout.glyphFontSizes[i]);
    mesh.position.set(layout.x[i], -layout.y[i], 0);
    group.add(mesh);
  }

  return {
    group,
    dispose() {
      group.removeFromParent();
      for (const geometry of cache.values()) geometry?.dispose();
      cache.clear();
      group.clear();
    },
  };
}
```

```js
const title = extrudeLabel(label, material);
scene.add(title.group);

// When replacing the title or leaving the scene
title.dispose();
```

The group is a snapshot in paragraph-local coordinates. Apply the desired scene transform to the group.
Rebuild after changing the text, font or layout. The caller owns the material. Repeated glyphs share geometry
within this layout, where a font slot identifies one face. Spaces leave gaps because each mesh uses its own
pen position.

Try `BOB i` to check the holes, repeated B and separate dot. Use simple closed outlines. Overlapping or
self-intersecting contours may need a boolean union before triangulation. The example omits color layers,
decorations and raster effects.
