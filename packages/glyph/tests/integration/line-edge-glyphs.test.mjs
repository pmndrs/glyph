// Where a line wraps, the words beside the break are shaped again on their own. A glyph of such a word can start inside a
// grapheme, as the second half of a conjunct does, and it has to be drawn like the others.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { bitmap, glyph } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';

import { loadFont } from '../../dist/loader.js';
import { runCli } from '../../dist/node/cli.js';

async function bake(t, input) {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-line-edge-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'font.glb');
  let errors = '';
  const io = {
    stdout: { write: () => true },
    stderr: { write: (chunk) => ((errors += chunk), true) },
  };
  assert.equal(await runCli(['bake', '--input', input, '--output', output, '--bitmap', '16'], io), 0, errors);
  return new Uint8Array(await readFile(output));
}

// The glyphs of each word are what `hb-shape --no-glyph-names` 15.2.0 gives for it.
for (const [script, source, word, expected] of [
  ['Bengali', '../../rust/shaper/tests/fonts/NotoSansBengali-Conjuncts.ttf', 'স্তবক', [45, 70, 7, 2]],
  [
    'Devanagari',
    '../../../../benches/fixtures/fonts/noto-sans-devanagari/NotoSansDevanagari.ttf',
    'स्तर',
    [215, 40, 52],
  ],
]) {
  test(`a wrapped line that starts with a ${script} conjunct draws all of its glyphs`, async (t) => {
    await glyph.init();
    const bytes = await bake(t, fileURLToPath(new URL(source, import.meta.url)));
    const font = await loadFont({ baked: { bytes } }, bitmap({ strikes: [16] }));
    const handle = glyph.handle(`three:integration:line-edge:${script}`, ThreeConfig);
    t.after(() => {
      handle.dispose();
      font.dispose();
    });
    const glyphs = handle
      .createText({
        font,
        text: `${word} ${word}`,
        style: { fontSize: 16 },
        layout: { wrap: 'word' },
        constraints: { width: { mode: 'exact', size: 40 } },
      })
      .glyphs();
    assert.deepEqual([...glyphs.lineTextStarts], [0, word.length + 1]);
    const second = [...glyphs.glyphIds].filter((_, index) => glyphs.clusters[index] > word.length);
    assert.deepEqual(second, expected);
  });
}
