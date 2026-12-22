// A text's blended meshes all sit at its origin, where PixiJS 3D's back-to-front sort ties them; its tie follows add
// order only until a mesh leaves the view. Each text therefore numbers its meshes' `renderOrder` in paint order. The
// pixels this keeps, on WebGPU and WebGL2, are the `ordering` check of `benchmark:pixi3d-parity`.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { Mesh3D } from '@pixi/3d';
import { glyph, msdf } from '@pmndrs/glyph';
import { definePixi3DConfig } from '@pmndrs/glyph/pixi3d';

const fixture = '../../../../apps/typegpu-hello-world/assets/inter-latin.font.glb';

/** Each mesh of a text in child order: its renderOrder and what it draws. */
const layers = (text) =>
  text.children
    .filter((child) => child instanceof Mesh3D)
    .map((mesh) => {
      const decoration = mesh.geometry.getAttribute('aGlyphDecoration');
      return [
        mesh.renderOrder,
        decoration === undefined ? 'glyphs' : `${String(decoration.buffer.data.length / 8)} lines`,
      ];
    })
    .sort(([left], [right]) => left - right);

async function scene(t, name) {
  await glyph.init({ wasm: await readFile(new URL('../../dist/text-shaper.wasm', import.meta.url)) });
  const handle = glyph.handle(name, definePixi3DConfig());
  const font = glyph.fontFace(new Blob([await readFile(new URL(fixture, import.meta.url))]), { format: msdf });
  await font.load();
  t.after(() => {
    handle.dispose();
    font.dispose();
  });
  return { handle, font };
}

const decorated = {
  text: 'Under over struck',
  spans: [
    { start: 0, end: 5, style: { decoration: { underline: true } } },
    { start: 6, end: 10, style: { decoration: { overline: true } } },
    { start: 11, end: 17, style: { decoration: { lineThrough: true } } },
  ],
};

test('a text draws its underline and overline, then its glyphs, then its line-through, in renderOrder from 0', async (t) => {
  const { handle, font } = await scene(t, 'pixi3d:render-order:layers');
  const text = handle.createText({ font, text: decorated, style: { fontSize: 32 } });
  t.after(() => text.dispose());
  glyph.shape();
  // One decoration mesh holds the underline and the overline (four corners each), the last one the line-through.
  assert.deepEqual(layers(text), [
    [0, '2 lines'],
    [1, 'glyphs'],
    [2, '1 lines'],
  ]);
});

test('every text numbers its own meshes from 0, before and after another text of the root changes', async (t) => {
  const { handle, font } = await scene(t, 'pixi3d:render-order:texts');
  const first = handle.createText({ font, text: decorated });
  const second = handle.createText({ font, text: 'Plain', style: { decoration: { lineThrough: true } } });
  t.after(() => {
    first.dispose();
    second.dispose();
  });
  glyph.shape();
  assert.deepEqual(layers(second), [
    [0, 'glyphs'],
    [1, '1 lines'],
  ]);

  // Dropping the underline and overline moves the glyphs and the line-through down; the other text keeps its order.
  first.text = { text: decorated.text, spans: [decorated.spans[2]] };
  glyph.shape();
  assert.deepEqual(layers(first), [
    [0, 'glyphs'],
    [1, '1 lines'],
  ]);
  assert.deepEqual(layers(second), [
    [0, 'glyphs'],
    [1, '1 lines'],
  ]);
});
