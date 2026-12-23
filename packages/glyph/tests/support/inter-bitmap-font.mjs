import { readFile } from 'node:fs/promises';

import { bitmap } from '@pmndrs/glyph';
import { loadFont } from '../../dist/loader.js';

const url = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);

/** Inter baked as a 16px bitmap strike, disposed when the test `t` ends. */
export async function loadInterBitmap(t) {
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16] }));
  t.after(() => font.dispose());
  return font;
}
