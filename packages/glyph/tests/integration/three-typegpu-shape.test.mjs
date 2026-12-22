/** The shapes of the TypeGPU entry: the scene they share with the TSL entry, and the shader that is their own. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { path } from '@pmndrs/glyph/shape';
import * as tsl from '@pmndrs/glyph/three/shape';
import { defineShapeMaterial, Shape, ShapeGroup, Svg } from '@pmndrs/glyph/three/typegpu/shape';

import { compileNodeMaterialBackends } from '../support/node-material-shaders.mjs';

const square = path('M0 0H10V10H0Z');
const drawOf = (object) => object.getObjectByName('@pmndrs/glyph:shape-draw');

test('groups, copies and drawings keep the entry they were made from', () => {
  const group = new ShapeGroup();
  group.add(new Shape({ path: square }), new Shape({ path: square, fill: null, stroke: 'red' }));
  group.updateMatrixWorld();
  assert.equal(group.draws, 1);
  const copy = group.clone();
  assert.ok(copy instanceof ShapeGroup);
  assert.equal(copy.children.filter((child) => child instanceof Shape).length, 2);
  const drawing = new Svg('<svg><rect id="box" width="4" height="4"/></svg>');
  assert.ok(drawing.byId('box')[0] instanceof Shape);
  assert.ok(drawing.clone() instanceof Svg);
  assert.ok(!(drawing.byId('box')[0] instanceof tsl.Shape));
  for (const object of [group, copy, drawing]) object.dispose();
});

test('a draw compiles the TypeGPU maths for both backends', () => {
  const shape = new Shape({ path: square });
  shape.updateMatrixWorld();
  const { webgpu, webgl2 } = compileNodeMaterialBackends(drawOf(shape));
  assert.match(webgpu.fragment, /shapeCoverage/);
  assert.match(webgpu.vertex, /shapeCorner/);
  assert.doesNotMatch(webgl2.fragment, /\bfloat half\b|unpack2x16|dpdx/);
  shape.dispose();
});

test('a shape material receives the same nodes as with the TSL entry', () => {
  const inputs = [];
  for (const entry of [{ Shape, defineShapeMaterial }, tsl]) {
    const material = entry.defineShapeMaterial(({ shader, createDefaultMaterial }) => {
      inputs.push(Object.keys(shader).sort());
      return createDefaultMaterial();
    });
    const shape = new entry.Shape({ path: square, material });
    shape.updateMatrixWorld();
    shape.dispose();
  }
  assert.equal(inputs.length, 2);
  assert.deepEqual(inputs[0], inputs[1]);
});
