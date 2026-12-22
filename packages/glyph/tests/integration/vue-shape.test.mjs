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

test('a prop that did not change leaves what was set by hand', async () => {
  const fill = shallowRef('red');
  let shape;
  const host = await mountTres(() =>
    h(Shape, {
      ref: (component) => void (shape = component ?? shape),
      path: square,
      stroke: 'white',
      fill: fill.value,
    }),
  );
  shape.instance.set({ strokeEnd: 0.4 });
  fill.value = 'blue';
  await nextTick();
  assert.deepEqual([shape.instance.properties.fill, shape.instance.properties.strokeEnd], ['blue', 0.4]);
  await host.unmount();
});

test('shapes are in the order of the template however they come and go', async () => {
  const back = shallowRef(false);
  const order = shallowRef(['a', 'b', 'c']);
  const color = shallowRef('red');
  const source = '<svg><rect width="4" height="4" fill="currentColor"/></svg>';
  let group;
  const host = await mountTres(() =>
    h(ShapeGroup, { ref: (component) => void (group = component ?? group) }, () => [
      back.value ? h(Shape, { key: 'back', path: square, name: 'back' }) : null,
      h(Svg, { key: 'svg', source, currentColor: color.value, name: 'svg' }),
      ...order.value.map((name) => h(Shape, { key: name, path: square, name })),
    ]),
  );
  const names = async () => {
    await nextTick();
    await nextTick();
    return group.instance.children.map(({ name }) => name).filter((name) => /^(?:back|svg|[abc])$/.test(name));
  };
  back.value = true;
  assert.deepEqual(await names(), ['back', 'svg', 'a', 'b', 'c']);
  order.value = ['c', 'a', 'b'];
  assert.deepEqual(await names(), ['back', 'svg', 'c', 'a', 'b']);
  color.value = 'blue';
  assert.deepEqual(await names(), ['back', 'svg', 'c', 'a', 'b']);
  await host.unmount();
});
