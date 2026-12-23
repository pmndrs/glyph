/** What every renderer's shapes owe their caller, one row per contract and renderer. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { GlyphInputError } from '@pmndrs/glyph';
import { path } from '@pmndrs/glyph/shape';
import { createHitResult3D, Ray, Vector3 } from '@pixi/3d';
import { Pixi3DShape, Pixi3DSvg } from '@pmndrs/glyph/pixi3d/shape';
import { createTypeGpuShapes } from '@pmndrs/glyph/typegpu/shape';
import { Shape, ShapeGroup } from '@pmndrs/glyph/three/shape';
import * as THREE from 'three/webgpu';

import { recordingDevice } from '../support/typegpu-recording-device.mjs';

const square = path('M0 0H10V10H0Z');

/**
 * Each driver makes one shape of `square` with a red stroke and says what a caller can see of it: whether a write
 * asked the GPU for anything, and the state a refused write must leave alone. `check(shape)` of `created` covers
 * what only that renderer draws.
 */
const renderers = [
  {
    name: 'three',
    create() {
      const group = new ShapeGroup();
      const shape = new Shape({ path: square, stroke: '#f00', strokeEnd: 1 });
      group.add(shape);
      group.updateMatrixWorld();
      const texture = Object.getOwnPropertyDescriptor(THREE.Texture.prototype, 'needsUpdate');
      return {
        targets: [
          {
            same: { path: shape.path },
            update: (change) => shape.set(change),
            uploads(change) {
              let count = 0;
              Object.defineProperty(THREE.Texture.prototype, 'needsUpdate', {
                ...texture,
                set(value) {
                  count += 1;
                  texture.set.call(this, value);
                },
              });
              try {
                shape.set(change);
                group.updateMatrixWorld();
              } finally {
                Object.defineProperty(THREE.Texture.prototype, 'needsUpdate', texture);
              }
              return count;
            },
          },
        ],
        state: () => ({ ...shape.properties }),
        dispose: () => group.dispose(),
        disposeShape: () => shape.dispose(),
      };
    },
    colour() {
      const fill = new THREE.Color(1, 0, 0);
      return { fill, toGreen: () => fill.set(0, 1, 0) };
    },
    wrong: [{ colour: 'red' }, { strokeWidth: -1 }, { strokeEnd: NaN }, { strokeDash: [1] }],
    construct: (options) => new Shape(options),
    disposed: /disposed/,
    // One texture write per change.
    once: 1,
    defaults: true,
  },
  {
    name: 'pixi3d',
    create() {
      const shape = new Pixi3DShape({ path: square, stroke: '#f00', strokeEnd: 1 });
      const drawing = new Pixi3DSvg('<svg viewBox="0 0 10 10"><path d="M0 0H10V10Z" stroke="#f00"/></svg>');
      let count = 0;
      // What a material and a buffer call to ask for an upload.
      shape.material.update = () => void (count += 1);
      drawing.geometry.attributes.aShapeFill.buffer.on('update', () => void (count += 1));
      const target = (mesh, fill) => ({
        update: (change) => mesh.update(change),
        uploads(change) {
          count = 0;
          mesh.update(change);
          return count;
        },
        fill,
      });
      /** Whether a ray at a point only the square's ink covers still hits. */
      const inked = (mesh) =>
        mesh.hitVolume.raycast(new Ray(new Vector3(8, -2, 5), new Vector3(0, 0, -1)), createHitResult3D());
      return {
        alsoRefuses() {
          assert.throws(() => drawing.shapes[0].update({ transform: [1, 0] }), GlyphInputError);
          assert.equal(inked(drawing), 5);
        },
        targets: [
          target(shape, () => [...shape.material.data.shapeFill]),
          // A shape of a drawing writes the drawing's own vertex buffer.
          target(drawing.shapes[0], () => [...drawing.geometry.attributes.aShapeFill.buffer.data.subarray(8, 12)]),
        ],
        state: () => [...shape.material.data.shapeFill, inked(shape)],
        dispose() {
          shape.destroy();
          drawing.destroy();
        },
        disposeShape: () => shape.destroy(),
      };
    },
    colour() {
      const fill = [1, 0, 0];
      return { fill, toGreen: () => (fill[1] = 1) };
    },
    wrong: [
      { colour: '#fff' },
      { strokeWidth: -1 },
      { transform: [1, 0, 0, 1, 0, 0] },
      { fill: 'no colour', path: path('M0 0H5V5Z') },
    ],
    construct: (options) => new Pixi3DShape(options),
    disposed: /destroyed/,
  },
  {
    name: 'typegpu',
    create() {
      const { root, pass } = recordingDevice();
      const writes = [];
      root.device.queue.writeBuffer = (_buffer, _offset, data, start = 0, length = data.length) =>
        writes.push(data.subarray?.(start, start + length) ?? data);
      const shapes = createTypeGpuShapes({ root, format: 'rgba8unorm-srgb' });
      const shape = shapes.createShape({ path: square, stroke: '#f00', strokeEnd: 1 });
      let written = [];
      const frame = () => {
        writes.length = 0;
        shapes.draw(pass, { width: 100, height: 100 });
        written = writes.filter((words) => words instanceof Float32Array);
        return written.length;
      };
      frame();
      return {
        targets: [
          {
            same: { path: square },
            update: (change) => shape.update(change),
            uploads(change) {
              shape.update(change);
              return frame();
            },
            fill: () => [...written[0].subarray(12, 16)],
          },
        ],
        state: () => ({ ...shape.properties }),
        dispose: () => shapes.dispose(),
        disposeShape: () => shape.dispose(),
      };
    },
    colour() {
      const fill = [1, 0, 0, 1];
      return { fill, toGreen: () => (fill[1] = 1) };
    },
    wrong: [{ transform: [1, 0] }, { fill: 'rebeccapurple' }, { colour: '#fff' }, { strokeWidth: -1 }],
    construct(options) {
      const { root } = recordingDevice();
      return createTypeGpuShapes({ root, format: 'rgba8unorm-srgb' }).createShape(options);
    },
    disposed: /disposed/,
    // One instance buffer write per change.
    once: 1,
    defaults: true,
  },
];

for (const renderer of renderers) {
  test(`${renderer.name}: setting a shape to what it already is uploads nothing`, (t) => {
    const made = renderer.create();
    t.after(() => made.dispose());
    for (const target of made.targets) {
      assert.equal(target.uploads({ strokeEnd: 1, opacity: 1, stroke: '#f00', ...target.same }), 0);
      const wrote = (change) => {
        const count = target.uploads(change);
        assert.ok(renderer.once === undefined ? count > 0 : count === renderer.once, `${String(count)} uploads`);
      };
      wrote({ strokeEnd: 0.5 });
      const { fill, toGreen } = renderer.colour();
      wrote({ fill });
      // The same value, changed in place.
      toGreen();
      wrote({ fill });
      if (target.fill !== undefined) assert.deepEqual(target.fill(), [1, 1, 0, 1]);
    }
  });

  test(`${renderer.name}: wrong options throw where they are written and leave the shape as it was`, (t) => {
    const made = renderer.create();
    t.after(() => made.dispose());
    const [target] = made.targets;
    const before = made.state();
    for (const wrong of renderer.wrong) {
      // A colour that no parser reads is refused by the host's own parser, so only the throw is owed.
      const expected = wrong.fill === 'no colour' ? Error : GlyphInputError;
      assert.throws(() => target.update(wrong), expected, JSON.stringify(wrong));
    }
    assert.throws(() => renderer.construct({}), GlyphInputError);
    assert.deepEqual(made.state(), before);
    made.alsoRefuses?.();
    target.update({ opacity: 0.5 });
    made.disposeShape();
    assert.throws(() => target.update({ opacity: 1 }), renderer.disposed);
  });
}

for (const renderer of renderers.filter(({ defaults }) => defaults)) {
  test(`${renderer.name}: an option written as undefined returns to its default`, (t) => {
    const made = renderer.create();
    t.after(() => made.dispose());
    const [target] = made.targets;
    target.update({ strokeWidth: 3 });
    assert.equal(made.state().strokeWidth, 3);
    target.update({ strokeWidth: undefined });
    assert.equal(made.state().strokeWidth, 1);
  });
}
