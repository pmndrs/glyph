/** Vue owns shapes through Tres: props become the shape's state and unmounting releases it. */
import { mountTres, nextTick } from '../support/vue-tres-host.mjs';
import { assertVueFirstMountError, assertVueUpdateError, Guard } from '../support/vue-first-mount-errors.mjs';
import { heldOutlines } from '../support/held-outlines.mjs';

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

test('an invalid prop of the first mount reaches an onErrorCaptured that mounts with it', async (context) => {
  const outlines = heldOutlines(context);
  const shape = (props) => h(Shape, { path: square, ...props });
  const svg = (props) => h(Svg, { source: '<svg><path d="M0 0H4V4Z"/></svg>', ...props });
  const dense = `<svg><path d="M0 0H4V4Z"/><path d="M0 0${'L9 9L0 0'.repeat(3000)}"/></svg>`;
  await assertVueFirstMountError(shape, { path: 'M0 0H10V10H0Z' }, /^a Shape needs a path made by path\(\)$/);
  await assertVueFirstMountError(shape, { strokeWidth: -1 }, /^strokeWidth must not be negative$/);
  await assertVueFirstMountError(svg, { source: '<div/>' }, /^the source has no <svg> element$/);
  await assertVueFirstMountError(svg, { source: dense }, /too dense to draw as one shape/);
  assert.equal(outlines.held, 0);
});

test('an invalid value throws once, however often a shape renders with it', async () => {
  const svg = { source: '<svg><path d="M0 0H4V4Z"/></svg>' };
  await assertVueUpdateError((props) => h(Shape, { path: square, ...props }), { strokeWidth: -1 }, /^strokeWidth must/);
  await assertVueUpdateError(
    (props) => h(Shape, { path: square, ...props }),
    { strokeWidth: Number.NaN },
    /^strokeWidth/,
  );
  await assertVueUpdateError(
    (props) => h(Shape, { path: square, ...props }),
    { strokeDash: [-1, 2] },
    /^strokeDash takes/,
  );
  await assertVueUpdateError((props) => h(Svg, { ...svg, ...props }), { source: '<div/>' }, /^the source has no <svg>/);
});

test('a valid value that arrived with an invalid one is applied when that one is corrected', async () => {
  const props = shallowRef({ strokeWidth: 1, fill: 'blue' });
  let component;
  const host = await mountTres(() =>
    h(Guard, () => h(Shape, { path: square, ...props.value, ref: (value) => void (component = value) })),
  );
  props.value = { strokeWidth: -1, fill: 'red' };
  await nextTick();
  props.value = { strokeWidth: 2, fill: 'red' };
  await nextTick();
  const { strokeWidth, fill } = component.instance.properties;
  assert.deepEqual([strokeWidth, fill], [2, 'red']);
  await host.unmount();
});

test('an Svg keeps its drawing when its next source cannot be drawn, and parses each once', async (context) => {
  const outlines = heldOutlines(context);
  const source = shallowRef('<svg><rect id="a" width="4" height="4"/></svg>');
  let component;
  const host = await mountTres(() => h(Svg, { source: source.value, ref: (value) => void (component = value) }));
  const first = component.instance;
  source.value = '<div/>';
  await nextTick();
  assert.deepEqual(
    host.errors.map(({ message }) => message),
    ['the source has no <svg> element'],
  );
  assert.ok(component.instance === first);
  assert.ok(first.parent === host.scene);
  source.value = '<svg><rect id="b" width="4" height="4"/></svg>';
  await nextTick();
  assert.equal(component.instance.byId('b').length, 1);
  assert.equal(outlines.paths.size, 2);
  await host.unmount();
  assert.equal(outlines.held, 0);
});

test('a shape refused when it mounted takes its place once its properties are corrected', async () => {
  const strokeWidth = shallowRef();
  let group;
  const host = await mountTres(() =>
    h('TresGroup', null, [
      h(ShapeGroup, { ref: (component) => void (group = component ?? group) }, () => [
        strokeWidth.value === undefined
          ? null
          : h(Guard, null, () => h(Shape, { name: 'back', path: square, strokeWidth: strokeWidth.value })),
        h(Shape, { name: 'front', path: square }),
      ]),
    ]),
  );
  const names = () => group.instance.children.map(({ name }) => name).filter((name) => /back|front/.test(name));
  strokeWidth.value = -1;
  await nextTick();
  assert.deepEqual(host.errors, []);
  assert.deepEqual(names(), ['front']);
  strokeWidth.value = 1;
  await nextTick();
  await nextTick();
  assert.deepEqual(names(), ['back', 'front']);
  await host.unmount();
});
