// "AVAV...AlA" in Inter, 33 letters under `character` wrap. "V" for the "l" joins all 33 by kerning, one more than the
// engine shapes anew, so a fresh text is not broken any more. The edited one keeps its lines above the edit, though they
// too were broken inside the chain.
import { deepStrictEqual } from 'node:assert/strict';
import { test } from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

for (const [letters, width] of [
  [32, 92],
  [33, 92],
  [33, 140],
]) {
  test(`a chain of ${letters} kerned letters has the lines of a fresh text after an edit, ${width} px`, async () => {
    const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
    const at = letters - 2;
    const text = 'AV'.repeat(17).slice(33 - letters, 33);
    const scene = createScene();
    const add = (content) =>
      scene.add({
        font,
        text: content,
        style: { fontSize: 16 },
        layout: { wrap: 'character' },
        constraints: { width: { mode: 'exact', size: width } },
      });
    const edited = add(`${text.slice(0, at)}l${text.slice(at + 1)}`);
    scene.render();
    edited.replace(at, at + 1, text[at]);
    const fresh = add(text);
    scene.render();
    const starts = (added) => added.glyphs().lines.map(({ textStart }) => textStart);
    const [left, right] = [starts(edited), starts(fresh)];
    scene.dispose();
    deepStrictEqual(left, right);
  });
}
