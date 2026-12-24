// The engine keeps one placement per line in a buffer every draw binds. When that buffer grows, the renderer rebuilds
// its draws from the publication, which has to state them even though none of them changed.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap, createFontStack, glyph } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { loadFont } from '../../dist/loader.js';

const fixtures = new URL('../../../../benches/fixtures/rendering/', import.meta.url);

async function load(file) {
  const bytes = await readFile(new URL(file, fixtures));
  return loadFont({ baked: { bytes } }, bitmap({ strikes: file.includes('16-32') ? [16, 32] : [16] }));
}

async function createScene(t, name, { fonts = ['inter-bitmap-16.font.glb'], ...properties }) {
  await glyph.init();
  const handle = glyph.handle(name, ThreeConfig);
  t.after(() => handle.dispose());
  const faces = await Promise.all(fonts.map(load));
  const font = faces.length === 1 ? faces[0] : createFontStack(...faces);
  const text = handle.createText({ font, ...properties });
  const scene = new THREE.Scene();
  scene.add(text);
  return {
    text,
    drawnGlyphs() {
      scene.updateMatrixWorld();
      scene.onBeforeRender();
      scene.onAfterRender();
      let glyphs = 0;
      scene.traverseVisible((object) => object.isMesh && (glyphs += object.geometry.instanceCount));
      return glyphs;
    },
  };
}

// A line break typed at the end adds a placement and no glyph. The buffer grew, and the whole text vanished, at the 16th,
// 32nd, 64th and 128th break after "hello", at the 8th break and space, and at the 12th break after three lines.
for (const [name, start, typed] of [
  ['line breaks', 'hello', '\n'],
  ['line breaks and spaces', 'hello', '\n '],
  ['line breaks after three lines', 'one\ntwo\nthree', '\n'],
]) {
  test(`a text stays on screen while ${name} are typed at its end`, async (t) => {
    const { text, drawnGlyphs } = await createScene(t, `three:placement-growth:${name}`, { text: start });
    const drawn = start.replaceAll('\n', '').length;
    for (let count = 0, end = start.length; count <= 130; count += 1, end += typed.length) {
      assert.equal(drawnGlyphs(), drawn, `${String(count)} typed`);
      text.replace(end, end, typed);
    }
  });
}

test('a text stays on screen when 60 line breaks are added at once', async (t) => {
  const { text, drawnGlyphs } = await createScene(t, 'three:placement-growth:at-once', { text: 'hello' });
  assert.equal(drawnGlyphs(), 5);
  text.text = `hello${'\n'.repeat(60)}`;
  assert.equal(drawnGlyphs(), 5);
});

// The same through text that is cut off: past 64 glyphs from two fonts, or back below, the placements change and the few
// glyphs before the cut do not.
for (const [from, to] of [
  [63, 64],
  [64, 63],
  [40, 200],
]) {
  test(`a clipped text of two fonts stays on screen from ${String(from)} to ${String(to)} characters`, async (t) => {
    const sample = (length) => 'ab文字'.repeat(50).slice(0, length);
    for (let size = 40; size <= 400; size += 20) {
      const { text, drawnGlyphs } = await createScene(t, `three:placement-growth:${String(from)}:${String(size)}`, {
        fonts: ['inter-bitmap-16.font.glb', 'noto-sans-cjk-showcase-bitmap-16-32.font.glb'],
        text: sample(from),
        layout: { maxLines: 1 },
        constraints: { width: { mode: 'exact', size } },
      });
      const drawn = drawnGlyphs();
      assert.ok(drawn > 0);
      text.text = sample(to);
      assert.equal(drawnGlyphs(), drawn, `width ${String(size)}`);
    }
  });
}

// A change of direction can replace the buffer too, without a character typed, and leave every draw as it was.
test('a text that ends in line breaks stays on screen when its direction changes', async (t) => {
  const { text, drawnGlyphs } = await createScene(t, 'three:placement-growth:direction', {
    fonts: ['noto-sans-cjk-showcase-bitmap-16-32.font.glb', 'inter-bitmap-16.font.glb'],
    text: `文字組版では、空白なしでも自然に改行します。句読点の位置を保ちながら段落が伸びていきます。 1/2 (a)${' \n'.repeat(11)}`,
    style: { fontSize: 20 },
    layout: { align: 'center' },
    constraints: { width: { mode: 'exact', size: 260 } },
  });
  const drawn = drawnGlyphs();
  assert.ok(drawn > 0);
  text.style = { fontSize: 20, direction: 'rtl' };
  assert.equal(drawnGlyphs(), drawn);
});
