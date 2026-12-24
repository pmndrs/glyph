// "ة⇥كة⇥كة" from right to left in Amiri: the line that ends behind the second tab stands 6.71 px away from its start edge,
// and says it is as much wider than its letters. That is the difference between the two forms that the next "ك" can have
// there. New with 3f886e524. Expected, as in Chromium 149: the first letter touches the edge.
import { test } from 'node:test';
import { ok } from 'node:assert/strict';

import { bitmap, createFontStack } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

const font = createFontStack(await face('amiri-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] })));

for (const [text, width] of [
  ['ة\tكة\tكة', 60],
  ['كة\tكبة\tكة', 90],
  // Without a tab the line stands right.
  ['كة كبة كة', 90],
]) {
  test(`the first line of ${JSON.stringify(text)} starts at its start edge`, () => {
    const scene = createScene();
    const added = scene.add({
      font,
      text,
      style: { fontSize: 27.5, direction: 'rtl' },
      constraints: { width: { mode: 'exact', size: width } },
    });
    scene.render();
    const { clusters, x, glyphAdvances, lineAdvances, lineTextEnds } = added.glyphs();
    const letters = Array.from(clusters.keys()).filter(
      (one) => clusters[one] < lineTextEnds[0] && /\S/u.test(text[clusters[one]]),
    );
    const left = Math.min(...letters.map((one) => x[one]));
    const right = Math.max(...letters.map((one) => x[one] + glyphAdvances[one]));
    ok(Math.abs(width - right) < 0.05, `it ends at ${right.toFixed(2)} of ${width}`);
    ok(
      Math.abs(lineAdvances[0] - (right - left)) < 0.05,
      `${lineAdvances[0].toFixed(2)}, not ${(right - left).toFixed(2)}`,
    );
    scene.dispose();
  });
}
