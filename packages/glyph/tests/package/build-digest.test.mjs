import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { buildDigest } from '../../scripts/support/build-digest.mjs';

test('a build is named by its scripts and modules, not by where or when it was made', async (t) => {
  let builds = 0;
  const digest = async (files) => {
    const directory = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-build-digest-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    builds += 1;
    for (const [name, content] of Object.entries(files)) {
      const file = join(directory, name);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
      await utimes(file, builds, builds);
    }
    return buildDigest(directory);
  };
  const files = { 'bakers/msdf.js': 'export const a = 1;', 'font-baker.wasm': 'wasm', 'index.js': 'export {};' };
  const expected = await digest(files);
  assert.match(expected, /^[0-9a-f]{32}$/);

  assert.equal(await digest(Object.fromEntries(Object.entries(files).reverse())), expected);
  assert.equal(await digest({ ...files, 'index.js.map': '{}', 'index.d.ts': 'export {};' }), expected);
  assert.notEqual(await digest({ ...files, 'bakers/msdf.js': 'export const a = 2;' }), expected);
  assert.notEqual(await digest({ ...files, 'font-baker.wasm': 'other' }), expected);
  assert.notEqual(await digest({ ...files, 'font-baker.wasm': 'wasme', 'index.js': 'xport {};' }), expected);
});
