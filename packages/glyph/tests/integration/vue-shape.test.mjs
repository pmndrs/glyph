/** Vue owns shapes through Tres: props become the shape's state and unmounting releases it. */
import { mountTres, nextTick } from '../support/vue-tres-host.mjs';

import assert from 'node:assert/strict';
import test from 'node:test';
import { h, shallowRef } from 'vue';

import { path } from '@pmndrs/glyph/shape';
import { Shape, ShapeGroup, Svg } from '@pmndrs/glyph/vue/shape';

const square = path('M0 0H10V10H0Z');

test('props drive a shape in place and unmounting disposes it', async () => {
  const properties = shallowRef({ stroke: 'red', strokeWidth: 3, fill: null });
  let shape;
  let group;
  const host = await mountTres(() =>
    h(ShapeGroup, { ref: (component) => void (group = component ?? group) }, () =>
      h(Shape, { ref: (component) => void (shape = component ?? shape), path: square, ...properties.value }),
    ),
  );
  const mounted = shape.instance;
  assert.equal(mounted.properties.strokeWidth, 3);
  assert.equal(mounted.properties.fill, null);
  assert.equal(mounted.parent, group.instance);
  properties.value = { stroke: 'blue' };
  await nextTick();
  assert.equal(shape.instance, mounted);
  assert.equal(mounted.properties.stroke, 'blue');
  assert.equal(mounted.properties.strokeWidth, 1);
  assert.equal(mounted.properties.fill, 0xffffff);
  await host.unmount();
  assert.equal(mounted.disposed, true);
});

test('an Svg is made again when its source changes', async () => {
  const color = shallowRef('red');
  let drawing;
  const source = '<svg><rect id="a" width="4" height="4" fill="currentColor"/></svg>';
  const host = await mountTres(() =>
    h(Svg, { ref: (component) => void (drawing = component ?? drawing), source, currentColor: color.value }),
  );
  const first = drawing.instance;
  assert.equal(first.byId('a')[0].properties.fill, 'red');
  color.value = 'blue';
  await nextTick();
  assert.notEqual(drawing.instance, first);
  assert.equal(drawing.instance.byId('a')[0].properties.fill, 'blue');
  assert.equal(first.shapes[0].disposed, true);
  await host.unmount();
});
