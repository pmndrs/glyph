/** What a root of TypeGPU shapes records, up to the GPU: one draw, its instances, its uploads and its lifetime. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { GlyphInputError } from '@pmndrs/glyph';
import { path } from '@pmndrs/glyph/shape';
import { createTypeGpuShapes } from '@pmndrs/glyph/typegpu/shape';

import { recordingDevice } from '../support/typegpu-recording-device.mjs';

const square = path('M0 0H10V10H0Z');
const size = { width: 100, height: 100 };

/** A root of shapes on a device that keeps what is written to its buffers. */
function recorded(options = {}) {
  const { root, modules, draws, pass } = recordingDevice();
  const writes = [];
  root.device.queue.writeBuffer = (_buffer, offset, data, start = 0, length = data.length) =>
    writes.push({ offset, words: data.subarray?.(start, start + length) ?? data });
  const shapes = createTypeGpuShapes({ root, format: 'rgba8unorm-srgb', ...options });
  const frame = () => {
    writes.length = draws.length = 0;
    shapes.draw(pass, size);
    return { draws: [...draws], floats: writes.filter(({ words }) => words instanceof Float32Array) };
  };
  return { shapes, frame, modules, pass, root };
}

test('every shape is an instance or more of one draw', () => {
  const { shapes, frame, modules } = recorded();
  assert.deepEqual(frame().draws, []);
  shapes.createShape({ path: square });
  const line = shapes.createShape({ path: square, fill: null, stroke: '#f00' });
  assert.deepEqual(frame().draws, [5]);
  line.update({ fill: '#00f' });
  assert.deepEqual(frame().draws, [6]);
  line.dispose();
  assert.deepEqual(frame().draws, [1]);
  assert.equal(modules.length, 1);
});

test('a change of style writes its own state and nothing else', () => {
  const { shapes, frame } = recorded();
  const made = [0, 1, 2].map((x) => shapes.createShape({ path: square, transform: [1, 0, 0, 1, x * 20, 0] }));
  frame();
  assert.equal(frame().floats.length, 0);
  made[1].update({ fill: '#ffffff80', opacity: 0.5, transform: [2, 0, 0, 3, 7, 9] });
  const { floats } = frame();
  assert.equal(floats.length, 1);
  assert.equal(floats[0].offset, 128);
  assert.deepEqual([...floats[0].words.subarray(0, 12)], [2, 0, 0, 7, 0, 3, 0, 9, 0, 0, 1, 0]);
  assert.ok(Math.abs(floats[0].words[15] - 128 / 255 / 2) < 1e-6);
});

test('setting a shape to what it already is uploads nothing', () => {
  const { shapes, frame } = recorded();
  const shape = shapes.createShape({ path: square, stroke: '#f00', strokeEnd: 1 });
  frame();
  const uploadsAfter = (options) => {
    shape.update(options);
    return frame().floats.length;
  };
  assert.equal(uploadsAfter({ strokeEnd: 1, opacity: 1, stroke: '#f00', path: square }), 0);
  assert.equal(uploadsAfter({ strokeEnd: 0.5 }), 1);
  const fill = [1, 0, 0, 1];
  assert.equal(uploadsAfter({ fill }), 1);
  // The same array, changed in place.
  fill[1] = 1;
  shape.update({ fill });
  assert.deepEqual([...frame().floats[0].words.subarray(12, 16)], [1, 1, 0, 1]);
  shapes.dispose();
});

test('the first gradient compiles a second shader, and one that did not change is not uploaded', () => {
  const { shapes, frame, modules } = recorded();
  const shape = shapes.createShape({ path: square });
  frame();
  const plain = modules.length;
  const fill = (color) => ({
    type: 'linear',
    from: [0, 0],
    to: [10, 0],
    stops: [
      { offset: 0, color: '#ff0000' },
      { offset: 1, color },
    ],
  });
  shape.update({ fill: fill('#0000ff') });
  frame();
  assert.ok(modules.length > plain);
  const both = modules.length;
  shape.update({ fill: fill('#0000ff') });
  assert.equal(frame().floats.length, 1, 'its style');
  shape.update({ fill: fill('#00ff00') });
  assert.equal(frame().floats.length, 2, 'its style and its gradient');
  assert.equal(modules.length, both);
  shapes.dispose();
});

test('wrong options throw where they are written and leave the shape as it was', () => {
  const { shapes } = recorded();
  const shape = shapes.createShape({ path: square });
  for (const wrong of [{ transform: [1, 0] }, { fill: 'rebeccapurple' }, { colour: '#fff' }, { strokeWidth: -1 }]) {
    assert.throws(() => shape.update(wrong), GlyphInputError);
  }
  assert.throws(() => shapes.createShape({}), GlyphInputError);
  assert.throws(() => shapes.draw({}, { width: 0, height: 1 }), RangeError);
  shape.update({ opacity: 0.5 });
  shape.dispose();
  assert.throws(() => shape.update({ opacity: 1 }), /disposed/);
});

test('an SVG is placed by its view box and then by the caller', () => {
  const { shapes, frame } = recorded();
  const drawing = shapes.createSvg(
    '<svg viewBox="10 10 50 50"><rect width="5" height="5" fill="#fff" transform="translate(20 30)"/></svg>',
    { transform: [2, 0, 0, 2, 100, 0] },
  );
  const [state] = frame().floats;
  assert.deepEqual([...state.words.subarray(0, 8)], [2, 0, 0, 120, 0, 2, 0, 40]);
  drawing.dispose();
  assert.ok(drawing.shapes[0].disposed);
  assert.deepEqual(frame().draws, []);
});

test('disposing the root disposes its shapes and leaves the device', () => {
  const { shapes, root, pass } = recorded();
  const shape = shapes.createShape({ path: square });
  shapes.dispose();
  shapes.dispose();
  shape.dispose();
  assert.ok(shape.disposed);
  assert.throws(() => shapes.createShape({ path: square }), /disposed/);
  assert.throws(() => shapes.draw(pass, size), /disposed/);
  assert.doesNotThrow(() => root.device.createBuffer({ size: 4, usage: 8 }));
});

test('a drawing with a shape that cannot be made leaves none of the others', () => {
  const { shapes, frame } = recorded();
  const source = '<svg><rect width="4" height="4" fill="#f00"/><rect width="4" height="4" fill="nocolor"/></svg>';
  assert.throws(() => shapes.createSvg(source));
  assert.deepEqual(frame().draws, []);
});

test('a path that cannot be drawn is refused and the shape keeps the one it had', () => {
  const { shapes, frame } = recorded();
  const shape = shapes.createShape({ path: square });
  const dense = path((pen) => {
    for (let index = 0; index < 70_000; index += 1)
      pen
        .moveTo(0, 0)
        .lineTo(1, index % 7)
        .lineTo(2, 0)
        .close();
  });
  assert.throws(
    () => shape.update({ path: dense }),
    (error) => error.code === 'resource-limit',
  );
  assert.equal(shape.properties.path, square);
  assert.deepEqual(frame().draws, [1]);
});
