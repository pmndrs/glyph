import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import tgpu, { d } from 'typegpu';
import { bitmap, glyph, msdf, span, txt } from '@pmndrs/glyph';
import { decorationSchema, id } from '@pmndrs/glyph/core';
import { defineTypeGpuConfig } from '@pmndrs/glyph/typegpu';
import {
  codecDescriptor,
  TYPEGPU_PLACEMENT_SLOT_BUFFER_ID,
  TYPEGPU_TRANSFORM_INDEX_BUFFER_ID,
} from '../../dist/typegpu/internal/codec.js';
import { recordingDevice, vertexStage } from '../support/typegpu-recording-device.mjs';

const bitmapFont = await readFile(
  new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url),
);
const msdfFont = await readFile(
  new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url),
);
await glyph.init();

const viewport = { width: 640, height: 240 };
const isDecoration = (code) => /fn decorationPosition\(/.test(code);

test('the TypeGPU decoration program binds no raster resource and no placements', () => {
  const program = codecDescriptor(id).programs.find(({ primitiveKind }) => primitiveKind === 'decoration');
  assert.equal(program.resourceKindMask, 0);
  const buffers = program.buffers.map((buffer) => buffer.id);
  for (const { id: lane } of Object.values(decorationSchema.buffers)) assert.ok(buffers.includes(lane));
  assert.ok(buffers.includes(TYPEGPU_TRANSFORM_INDEX_BUFFER_ID), 'a move rewrites no rectangle');
  assert.ok(!buffers.includes(TYPEGPU_PLACEMENT_SLOT_BUFFER_ID), 'its rectangles are already in paragraph space');
});

test('decorations compile with the first decorated text and draw around its glyphs in paint order', async () => {
  const { root, modules, draws, pass } = recordingDevice();
  const handle = glyph.handle('typegpu:decoration', defineTypeGpuConfig({ root, format: 'rgba8unorm' }));
  const font = glyph.fontFace(new Blob([msdfFont]), { format: msdf });
  try {
    await font.load();
    const plain = handle.createText({ font, text: 'plain' });
    glyph.shape();
    handle.draw(pass, viewport);
    assert.ok(!modules.some(isDecoration), 'a root without decorations compiles no decoration program');
    plain.dispose();
    draws.length = 0;

    const text = handle.createText({
      font,
      text: 'one\ntwo',
      style: { decoration: { underline: true, lineThrough: true } },
    });
    glyph.shape();
    handle.draw(pass, viewport);
    // One underline per line under the six glyphs, then one line-through per line over them.
    assert.deepEqual(draws.splice(0), [2, 6, 2]);
    assert.equal(modules.filter(isDecoration).length, 1);

    text.update({ position: [12, 8] });
    handle.draw(pass, viewport);
    assert.deepEqual(draws.splice(0), [2, 6, 2], 'a move needs no shape');
    text.update({ style: { decoration: { underline: true } } });
    glyph.shape();
    handle.draw(pass, viewport);
    assert.deepEqual(draws.splice(0), [2, 6]);
    text.update({ style: {} });
    glyph.shape();
    handle.draw(pass, viewport);
    assert.deepEqual(draws.splice(0), [6]);
    assert.equal(modules.filter(isDecoration).length, 1, 'every later frame reuses the one program');
  } finally {
    handle.dispose();
    font.dispose();
  }
});

test('a span decorates only its own glyphs', async () => {
  const { root, draws, pass } = recordingDevice();
  const handle = glyph.handle('typegpu:decoration-span', defineTypeGpuConfig({ root, format: 'rgba8unorm' }));
  const font = glyph.fontFace(new Blob([msdfFont]), { format: msdf });
  try {
    await font.load();
    handle.createText({ font, text: txt`ab${span({ decoration: { underline: true } })`cd`}ef` });
    glyph.shape();
    handle.draw(pass, viewport);
    assert.equal(
      draws.reduce((total, count) => total + count, 0),
      7,
      'six glyphs and one rectangle',
    );
  } finally {
    handle.dispose();
    font.dispose();
  }
});

test('decorations of a pixel-snapped text draw with their own snapped program', async () => {
  const { root, modules, draws, pass } = recordingDevice();
  const handle = glyph.handle('typegpu:decoration-snap', defineTypeGpuConfig({ root, format: 'rgba8unorm' }));
  const font = glyph.fontFace(new Blob([bitmapFont]), { format: bitmap({ strikes: [16] }) });
  try {
    await font.load();
    const style = { fontSize: 16, decoration: { underline: true } };
    handle.createText({ font, text: 'Hi', style });
    glyph.shape();
    handle.draw(pass, viewport);
    const plain = modules.filter(isDecoration);
    assert.equal(plain.length, 1);
    assert.doesNotMatch(plain[0], /fn snap/);

    handle.createText({ font, text: 'Hi', style, position: [10.3, 20.6], pixelSnapping: true });
    glyph.shape();
    draws.length = 0;
    handle.draw(pass, viewport);
    // Each text's underline, then each text's glyphs: snapped and unsnapped draws never merge.
    assert.deepEqual(draws, [1, 1, 2, 2]);
    const programs = modules.filter(isDecoration);
    assert.equal(programs.length, 2);
    assert.match(vertexStage(programs[1]), /snappedCorner\(/);
    assert.match(programs[1], /fn snapDecorationClipAxis\(/);
  } finally {
    handle.dispose();
    font.dispose();
  }
});

test('the callbacks of a config place and paint its decorations, with the glyphs they run under', async () => {
  const { root, modules, pass } = recordingDevice();
  const handle = glyph.handle(
    'typegpu:decoration-info',
    defineTypeGpuConfig({
      root,
      format: 'rgba8unorm',
      glyphInfo: true,
      transformPosition: tgpu.fn(
        [d.vec3f, d.vec2f, d.u32, d.vec2f],
        d.vec4f,
      )`(position, size, index, origin) { return vec4f((position.xy - origin) / size, f32(index), 1); }`.$name(
        'placeByGlyph',
      ),
      transformColor: tgpu.fn(
        [d.vec4f, d.vec4f, d.u32, d.vec2f],
        d.vec4f,
      )`(color, position, index, origin) { return color * fract(f32(index) / 2); }`.$name('paintByGlyph'),
    }),
  );
  const font = glyph.fontFace(new Blob([msdfFont]), { format: msdf });
  try {
    await font.load();
    handle.createText({ font, text: 'wave', style: { decoration: { underline: true } } });
    glyph.shape();
    handle.draw(pass, viewport);
    const [program] = modules.filter(isDecoration);
    assert.match(vertexStage(program), /mix\(spanned\.z, spanned\.w, unit\.x\)/);
    assert.match(program, /fn placeByGlyph\(/);
    assert.match(program, /fn paintByGlyph\(/);
  } finally {
    handle.dispose();
    font.dispose();
  }
});
