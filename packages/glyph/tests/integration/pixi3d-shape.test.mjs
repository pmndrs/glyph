/** PixiJS 3D shapes up to the GPU: what they share, what a change writes, picking, and their lifetime. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { GlyphInputError } from '@pmndrs/glyph';
import { Pixi3DShape, Pixi3DSvg } from '@pmndrs/glyph/pixi3d/shape';
import { path } from '@pmndrs/glyph/shape';
import { createHitResult3D, Material3D, Ray, Vector3 } from '@pixi/3d';

const square = path('M0 0H10V10H0Z');
const quads = (mesh) => mesh.geometry.indexBuffer.data.length / 6;

/** The nearest hit of a ray straight down on a point of the node's own plane, y up. */
function hit(mesh, x, y) {
  return mesh.hitVolume.raycast(new Ray(new Vector3(x, y, 5), new Vector3(0, 0, -1)), createHitResult3D());
}

test('shapes of one path share its geometry and own their material', () => {
  const left = new Pixi3DShape({ path: square, fill: 'red', stroke: '#fff' });
  const right = new Pixi3DShape({ path: square, fill: [0, 1, 0, 0.5], stroke: 0x0000ff });
  assert.equal(left.geometry, right.geometry);
  assert.equal(quads(left), 5);
  assert.notEqual(left.material, right.material);
  assert.deepEqual([...left.material.data.shapeFill], [1, 0, 0, 1]);
  assert.deepEqual([...right.material.data.shapeFill], [0, 1, 0, 0.5]);
  assert.deepEqual([...right.material.data.shapeStroke], [0, 0, 1, 1]);
  right.update({ opacity: 0.5, stroke: null });
  assert.notEqual(left.geometry, right.geometry);
  assert.equal(quads(right), 1);
  assert.equal(right.material.data.shapeFill[3], 0.25);
  right.update({ stroke: 'white', fill: undefined });
  assert.equal(left.geometry, right.geometry);
  assert.deepEqual([...right.material.data.shapeFill], [1, 1, 1, 0.5]);
  const { geometry } = left;
  left.destroy();
  assert.equal(geometry._destroyed, false);
  right.destroy(true);
  assert.equal(geometry._destroyed, true);
});

test('destroying a shape leaves the textures every shape draws from', () => {
  const shape = new Pixi3DShape({ path: square });
  const stays = new Pixi3DShape({ path: square });
  shape.destroy({ texture: true, textureSource: true, geometry: true });
  for (const name of ['glyphShapeHeaders', 'glyphShapeCurves']) assert.ok(!stays.material.textures[name].destroyed);
  assert.throws(() => shape.update({ fill: 'red' }), /destroyed/);
  shape.destroy();
  stays.destroy();
});

test('a shape is picked by its ink and bounded by it', () => {
  const ring = new Pixi3DShape({
    path: path((pen) => pen.ellipse(0, 0, 10)),
    fill: null,
    stroke: '#fff',
    strokeWidth: 2,
    strokeJoin: 'bevel',
  });
  assert.equal(hit(ring, 10.5, 0), 5);
  assert.equal(hit(ring, 0, 0), -1);
  ring.update({ fill: '#fff' });
  assert.equal(hit(ring, 0, 0), 5);
  const { min, max } = ring.getLocalBounds();
  assert.ok(min.x <= -11 && max.x >= 11 && max.y < 12);
  ring.destroy();
});

test('a caller makes the material, with the bits that draw the shape', () => {
  const shape = new Pixi3DShape({
    path: square,
    material: (options) => new Material3D({ ...options, roughness: 0.2 }),
  });
  assert.ok(shape.material instanceof Material3D);
  assert.equal(shape.material.alphaMode, 'blend');
  assert.ok(shape.material.extraBits.some(({ name }) => name.startsWith('pmndrsGlyphShape')));
  shape.destroy();
});

test('a drawing is one mesh whose shapes change by themselves', () => {
  const drawing = new Pixi3DSvg(
    `<svg viewBox="10 0 100 100"><path d="M10 0H30V20H10Z" fill="currentColor"/>
    <g transform="translate(40 40)"><path d="M0 0H20V20H0Z" fill="none" stroke="#00f"/></g></svg>`,
    { currentColor: '#f00' },
  );
  assert.equal(drawing.shapes.length, 2);
  assert.equal(quads(drawing), 5);
  assert.equal(hit(drawing, 5, -5), 5);
  assert.equal(hit(drawing, 40, -50), -1);
  assert.equal(hit(drawing, 30, -50), 5);
  const { data } = drawing.geometry.attributes.aShapeFill.buffer;
  assert.deepEqual([...data.subarray(0, 12)], [1, 0, 0, 1, -10, 0, 0, 0, 1, 0, 0, 1]);

  const before = data.slice();
  const updates = [];
  drawing.geometry.attributes.aShapeFill.buffer.on('update', ({ _updateOffset, _updateSize }) =>
    updates.push([_updateOffset, _updateSize]),
  );
  drawing.shapes[0].update({ fill: '#0f0' });
  assert.deepEqual(updates, [[0, 4 * 24 * 4]]);
  assert.deepEqual([...data.subarray(8, 12)], [0, 1, 0, 1]);
  assert.deepEqual([...data.subarray(4 * 24)], [...before.subarray(4 * 24)]);
  drawing.shapes[0].update({ visible: false });
  assert.equal(hit(drawing, 5, -5), -1);
  drawing.shapes[1].update({ fill: '#fff', transform: [1, 0, 0, 1, 0, 0] });
  assert.equal(quads(drawing), 6);
  assert.equal(hit(drawing, 10, -10), 5);
  drawing.destroy();
});

test('setting a shape to what it already is uploads nothing', () => {
  const shape = new Pixi3DShape({ path: square, stroke: 'red', strokeEnd: 1 });
  const drawing = new Pixi3DSvg('<svg viewBox="0 0 10 10"><path d="M0 0H10V10Z" stroke="red"/></svg>');
  let count = 0;
  // What a material and a buffer call to ask for an upload.
  shape.material.update = () => void (count += 1);
  drawing.geometry.attributes.aShapeFill.buffer.on('update', () => void (count += 1));
  for (const target of [shape, drawing.shapes[0]]) {
    const write = (options) => {
      count = 0;
      target.update(options);
      return count > 0;
    };
    assert.equal(write({ strokeEnd: 1, opacity: 1, stroke: 'red' }), false);
    assert.equal(write({ strokeEnd: 0.5 }), true);
    const fill = [1, 0, 0];
    assert.equal(write({ fill }), true);
    // The same array, changed in place.
    fill[1] = 1;
    assert.equal(write({ fill }), true);
  }
  assert.deepEqual([...shape.material.data.shapeFill], [1, 1, 0, 1]);
  assert.deepEqual([...drawing.geometry.attributes.aShapeFill.buffer.data.subarray(8, 12)], [1, 1, 0, 1]);
  shape.destroy();
  drawing.destroy();
});

test('a fill keeps its curves when others make the atlas move', () => {
  const drawing = new Pixi3DSvg('<svg viewBox="0 0 10 10"><path d="M0 0H10V10Z"/><path d="M0 0H5V5Z"/></svg>');
  const shape = new Pixi3DShape({ path: path('M0 0Q10 0 10 10T20 20Z') });
  const bases = (mesh) => {
    const { buffer, stride, offset } = mesh.geometry.attributes.aShapeThird;
    return buffer.data.slice(offset / 4, offset / 4 + stride / 4)[2];
  };
  const churn = new Pixi3DShape({ path: square });
  const { source } = shape.material.textures.glyphShapeCurves;
  /** The first curve a mesh's fill draws, from the texture the shader reads. */
  const curve = (mesh) => {
    const word = bases(mesh) * 16;
    return [...source.resource.slice(word, word + 16)];
  };
  const before = [curve(shape), curve(drawing)];
  let moved = false;
  for (let index = 0; index < 3000; index += 1) {
    const at = bases(shape);
    churn.update({ path: path((pen) => pen.ellipse(0, 0, 5 + index)) });
    moved ||= at !== bases(shape);
  }
  assert.ok(moved);
  assert.deepEqual([curve(shape), curve(drawing)], before);
  assert.deepEqual([...shape.material.data.shapeLines][1], source.height);
  for (const mesh of [drawing, shape, churn]) mesh.destroy();
});

test('wrong options throw where they are written and leave the shape as it was', () => {
  const shape = new Pixi3DShape({ path: square });
  for (const wrong of [{ colour: '#fff' }, { strokeWidth: -1 }, { transform: [1, 0, 0, 1, 0, 0] }]) {
    assert.throws(() => shape.update(wrong), GlyphInputError);
  }
  assert.throws(() => new Pixi3DShape({}), GlyphInputError);
  assert.throws(() => shape.update({ fill: 'no colour', path: path('M0 0H5V5Z') }));
  shape.update({ opacity: 1 });
  assert.equal(hit(shape, 8, -2), 5);
  assert.deepEqual([...shape.material.data.shapeFill], [1, 1, 1, 1]);
  const drawing = new Pixi3DSvg('<svg viewBox="0 0 10 10"><path d="M0 0H10V10Z"/></svg>');
  assert.throws(() => drawing.shapes[0].update({ transform: [1, 0] }), GlyphInputError);
  assert.equal(hit(drawing, 8, -2), 5);
  shape.destroy();
  drawing.destroy();
});

test('a mesh is given another material with its first gradient', () => {
  const fill = {
    type: 'linear',
    from: [0, 0],
    to: [10, 0],
    stops: [
      { offset: 0, color: 'red' },
      { offset: 1, color: '#0000ff' },
    ],
  };
  let made = 0;
  const material = (options) => {
    made += 1;
    return new Material3D(options);
  };
  const shape = new Pixi3DShape({ path: square, opacity: 0.5, material });
  const plain = shape.material;
  assert.ok(!('glyphShapePaints' in plain.textures));
  shape.update({ fill });
  assert.notEqual(shape.material, plain);
  assert.ok('glyphShapePaints' in shape.material.textures);
  assert.equal(shape.material.data.shapeFill[3], 0.5);
  const address = shape.material.data.shapeFill[0];
  const kept = shape.material;
  shape.update({ fill: '#ff0000' });
  shape.update({ fill, stroke: fill });
  assert.equal(shape.material, kept);
  assert.equal(made, 2);
  const drawing = new Pixi3DSvg(
    '<svg viewBox="0 0 10 10"><linearGradient id="a"><stop/><stop offset="1" stop-color="red"/></linearGradient><path d="M0 0H10V10Z" fill="url(#a)"/></svg>',
  );
  assert.ok('glyphShapePaints' in drawing.material.textures);
  shape.destroy();
  const next = new Pixi3DShape({ path: square, fill });
  assert.ok(next.material.data.shapeFill[0] <= address + 8, 'a place given up is used again');
  next.destroy();
  drawing.destroy();
});

test('a path that encloses nothing draws nothing', () => {
  const shape = new Pixi3DShape({ path: path('M0 0H10') });
  assert.deepEqual([...new Set(shape.geometry.attributes.aPosition.buffer.data)], [0]);
  shape.destroy();
});
