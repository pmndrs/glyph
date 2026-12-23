// A restarted engine counts its ids from the start, so what a root holds under an id may be another font's, buffer's
// or draw's. The publication that follows a restart must therefore leave nothing standing.
import { trapNextCall } from '../support/wasm-crossings.mjs';

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createFontStack, glyph, msdf } from '@pmndrs/glyph';
import { recordingHost } from '../support/typegpu-recording-host.mjs';

await glyph.init();
const LATIN = 'inter-mtsdf.font.glb.gz';
const OTHER = 'noto-sans-cjk-showcase-mtsdf.font.glb.gz';
const LETTER = '組';
/** The font pages seen, which compare by their place here. */
const pages = [];
let handles = 0;

function pageNumber(payload) {
  if (!pages.includes(payload)) pages.push(payload);
  return pages.indexOf(payload);
}

async function face(file) {
  const bytes = await readFile(new URL(`../../../../benches/fixtures/rendering/${file}`, import.meta.url));
  const loaded = glyph.fontFace(new Blob([file.endsWith('.gz') ? gunzipSync(bytes) : bytes]), { format: msdf });
  await loaded.load();
  return loaded;
}

function createRoot(t) {
  const host = recordingHost();
  const handle = glyph.handle(`typegpu:restart:${String((handles += 1))}`, host.config);
  t.after(() => {
    handle.dispose();
    assert.equal(host.owned.size, 0, 'every value a part made is disposed once');
    assert.equal(host.allocations.size, 0);
  });
  return {
    host,
    add: (options) => handle.createText({ position: [0, 0], ...options }),
    drawn() {
      glyph.shape();
      handle.draw({}, { width: 640, height: 240 });
      // Rows and placement slots are where each engine put them; what they draw is compared.
      return host.recorded.splice(0).map(({ buffers, resolvedPlacement, position, count, payload }) => ({
        buffers,
        resolvedPlacement,
        position,
        count,
        page: pageNumber(payload),
      }));
    },
  };
}

/** The engine traps while it takes `change`, and the next frame draws. */
function crashIn(root, change) {
  change();
  trapNextCall(/engine_update_batch/);
  assert.throws(() => glyph.shape(), /trapped and was restarted/u);
  return root.drawn();
}

async function fonts(t) {
  const loaded = [await face(LATIN), await face(OTHER)];
  t.after(() => loaded.forEach((font) => font.dispose()));
  return loaded;
}

for (const [inserted, what] of [
  ['a', 'a letter of the font in use'],
  [LETTER, 'the first letter of another font'],
]) {
  test(`TypeGPU draws every text again when the engine crashes on ${what}`, async (t) => {
    const [latin, other] = await fonts(t);
    const stack = createFontStack(latin, other);
    const root = createRoot(t);
    const edited = root.add({ font: stack, text: 'text' });
    root.add({ font: latin, text: 'second', position: [9, 9] });
    root.drawn();
    const after = crashIn(root, () => edited.update({ text: `${inserted}text` }));

    const cold = createRoot(t);
    cold.add({ font: stack, text: `${inserted}text` });
    cold.add({ font: latin, text: 'second', position: [9, 9] });
    assert.deepEqual(after, cold.drawn());
  });
}

test('TypeGPU draws with the right font when the engine crashes after another font was drawn first', async (t) => {
  const [latin, other] = await fonts(t);
  const root = createRoot(t);
  const first = root.add({ font: latin, text: 'first' });
  root.drawn();
  const text = root.add({ font: other, text: LETTER });
  root.drawn();
  first.dispose();
  root.drawn();
  const after = crashIn(root, () => text.update({ text: LETTER + LETTER }));

  const cold = createRoot(t);
  cold.add({ font: other, text: LETTER + LETTER });
  assert.deepEqual(after, cold.drawn());
});

test('TypeGPU draws the new colour after a crash', async (t) => {
  const [latin] = await fonts(t);
  const root = createRoot(t);
  const text = root.add({ font: latin, text: 'text', style: { color: '#ff0000' } });
  root.drawn();
  const after = crashIn(root, () => text.update({ style: { color: '#0000ff' } }));

  const cold = createRoot(t);
  cold.add({ font: latin, text: 'text', style: { color: '#0000ff' } });
  assert.deepEqual(after, cold.drawn());
});

test('TypeGPU draws in the right order after a crash that follows a reorder', async (t) => {
  const [latin, other] = await fonts(t);
  const root = createRoot(t);
  const back = root.add({ font: latin, text: 'back' });
  root.add({ font: other, text: LETTER });
  root.drawn();
  back.dispose();
  root.add({ font: latin, text: 'front', position: [3, 4] });
  root.drawn();
  const after = crashIn(root, () => root.add({ font: other, text: LETTER, position: [5, 6] }));

  const cold = createRoot(t);
  cold.add({ font: other, text: LETTER });
  cold.add({ font: latin, text: 'front', position: [3, 4] });
  cold.add({ font: other, text: LETTER, position: [5, 6] });
  assert.deepEqual(after, cold.drawn());
});
