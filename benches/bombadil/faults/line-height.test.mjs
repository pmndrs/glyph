// Fixed by "start an edited line from its own first cluster's height", and found by the suite when that commit is left
// out. A line that loses its largest word through an edit kept the height it had.
import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap, span, txt } from '@pmndrs/glyph';

import { createScene, face } from './support.mjs';

test('a line is as tall as what an edit leaves on it', async () => {
  const font = await face('inter-bitmap-16-32.font.glb', bitmap({ strikes: [16, 32] }));
  const scene = createScene();
  const add = (word) =>
    scene.add({
      font,
      text: txt`${span({ fontSize: 16 })`a `}iiii ${span({ fontSize: 48 })`WW `}${span({ fontSize: 24 })`word `}c ${span({ fontSize: 48 })`${word} `}${span({ fontSize: 32 })`c `}${span({ fontSize: 16 })`a `}iiii `,
      style: { fontSize: 16, lineHeight: 1.2 },
      constraints: { width: { mode: 'exact', size: 100 } },
    });
  const edited = add('WW');
  edited.replace(18, 19, 'i');
  const [is, fresh] = [edited.glyphs(), add('Wi').glyphs()];
  assert.deepEqual([...is.lineTextStarts], [...fresh.lineTextStarts]);
  assert.deepEqual([...is.lineBaselines], [...fresh.lineBaselines]);
  assert.equal(is.height, fresh.height);
  scene.dispose();
});
