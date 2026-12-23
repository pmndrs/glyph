/** React owns shapes through R3F: props become the shape's state, unmounting releases it, and StrictMode balances. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, StrictMode } from 'react';

import { path } from '@pmndrs/glyph/shape';
import { Shape, ShapeGroup, Svg } from '@pmndrs/glyph/react/shape';

import { act, create } from '../support/r3f-test-renderer.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.self ??= globalThis;
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => undefined;

const square = path('M0 0H10V10H0Z');

test('props drive a shape in place, a dropped prop is its default, and unmounting disposes it', async () => {
  let shape;
  let group;
  const scene = (properties) =>
    createElement(
      StrictMode,
      null,
      createElement(
        ShapeGroup,
        { ref: (object) => void (group = object ?? group) },
        createElement(Shape, { ref: (object) => void (shape = object ?? shape), path: square, ...properties }),
      ),
    );
  const renderer = await create(scene({ stroke: 'red', strokeWidth: 3, position: [1, 2, 3], strokeDash: [4, 2] }));
  const mounted = shape;
  assert.equal(shape.properties.strokeWidth, 3);
  assert.deepEqual(shape.position.toArray(), [1, 2, 3]);
  assert.equal(shape.parent, group);
  await act(async () => renderer.update(scene({ stroke: 'red', fill: null })));
  assert.equal(shape, mounted);
  assert.equal(shape.properties.strokeWidth, 1);
  assert.equal(shape.properties.strokeDash, null);
  assert.equal(shape.properties.fill, null);
  group.updateMatrixWorld();
  assert.equal(group.draws, 1);
  await renderer.unmount();
  assert.equal(mounted.disposed, true);
});

test('an Svg is made again when its source changes and not when its place does', async () => {
  let drawing;
  const scene = (properties) =>
    createElement(Svg, { ref: (object) => void (drawing = object ?? drawing), ...properties });
  const source = '<svg><rect id="a" width="4" height="4" fill="currentColor"/></svg>';
  const renderer = await create(scene({ source, currentColor: 'red' }));
  const first = drawing;
  assert.equal(first.byId('a')[0].properties.fill, 'red');
  await act(async () => renderer.update(scene({ source, currentColor: 'red', position: [5, 0, 0] })));
  assert.equal(drawing, first);
  assert.equal(first.position.x, 5);
  await act(async () => renderer.update(scene({ source, currentColor: 'blue' })));
  assert.notEqual(drawing, first);
  assert.equal(drawing.byId('a')[0].properties.fill, 'blue');
  assert.equal(first.shapes[0].disposed, true);
  await renderer.unmount();
});

test('a prop that did not change leaves what was set by hand', async () => {
  let shape;
  const scene = (fill) =>
    createElement(Shape, { ref: (object) => void (shape = object ?? shape), path: square, stroke: 'white', fill });
  const renderer = await create(scene('red'));
  shape.set({ strokeEnd: 0.4 });
  await act(async () => renderer.update(scene('blue')));
  assert.deepEqual([shape.properties.fill, shape.properties.strokeEnd], ['blue', 0.4]);
  await renderer.unmount();
});

test('a gradient written anew with every render is the same prop until it changes', async () => {
  let shape;
  const scene = (color) =>
    createElement(Shape, {
      ref: (object) => void (shape = object ?? shape),
      path: square,
      fill: {
        type: 'linear',
        from: [0, 0],
        to: [10, 0],
        stops: [
          { offset: 0, color: 'red' },
          { offset: 1, color },
        ],
      },
    });
  const renderer = await create(scene('blue'));
  shape.set({ fill: 'black' });
  await act(async () => renderer.update(scene('blue')));
  assert.equal(shape.properties.fill, 'black', 'an animation keeps what it set');
  await act(async () => renderer.update(scene('lime')));
  assert.equal(shape.properties.fill.stops[1].color, 'lime');
  await renderer.unmount();
});

test('a drawing made again stays where it was among its siblings', async () => {
  let group;
  const source = '<svg><rect width="4" height="4" fill="currentColor"/></svg>';
  const scene = (currentColor) =>
    createElement(
      ShapeGroup,
      { ref: (object) => void (group = object ?? group) },
      createElement(Svg, { source, currentColor, name: 'back' }),
      createElement(Shape, { path: square, name: 'front' }),
    );
  const names = () => group.children.map(({ name }) => name).filter((name) => /back|front/.test(name));
  const renderer = await create(scene('red'));
  assert.deepEqual(names(), ['back', 'front']);
  await act(async () => renderer.update(scene('blue')));
  assert.deepEqual(names(), ['back', 'front']);
  await renderer.unmount();
});
