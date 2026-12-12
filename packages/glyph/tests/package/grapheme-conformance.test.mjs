import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { findNativeGraphemeBoundaries, hasNativeGraphemeSegmenter } from '../../dist/internal/native-graphemes.js';
import { GRAPHEME_BREAK_VECTOR_COUNT, graphemeBreakVectors } from '../support/grapheme-break-vectors.mjs';
import { findGraphemeBoundaries } from '../support/graphemes.mjs';

const distribution = new URL('../../dist/', import.meta.url);
const nativeImplementation = new URL('internal/native-graphemes.js', distribution);

test('the unicode-segmenter test oracle passes every official Unicode 17 extended-grapheme vector', async () => {
  const cases = await graphemeBreakVectors();
  assert.equal(cases.length, GRAPHEME_BREAK_VECTOR_COUNT);
  for (const entry of cases) {
    assert.deepEqual([...findGraphemeBoundaries(entry.text)], entry.boundaries, `GraphemeBreakTest line ${entry.line}`);
  }
  assert.throws(() => findGraphemeBoundaries('\ud800'), /well-formed UTF-16/);
});

// The engine's own agreement with these vectors is `rust/shaper/tests/unicode_grapheme_conformance.rs`;
// `tests/integration/native-grapheme-agreement.test.mjs` compares the two on a real Wasm build.
test('the native micro lane passes every Unicode 17 extended-grapheme vector on the pinned host', async () => {
  assert.equal(hasNativeGraphemeSegmenter(), true);
  assert.equal(process.versions.unicode, '17.0', 'the pinned Node.js carries Unicode 17 ICU data');
  const cases = await graphemeBreakVectors();
  assert.equal(cases.length, GRAPHEME_BREAK_VECTOR_COUNT);
  for (const entry of cases) {
    assert.deepEqual(
      [...findNativeGraphemeBoundaries(entry.text)],
      entry.boundaries,
      `GraphemeBreakTest line ${entry.line}`,
    );
  }
  assert.throws(() => findNativeGraphemeBoundaries('\ud800'), /well-formed UTF-16/);
});

test('the native micro lane rejects an unsupported host synchronously', () => {
  const source = `
    import assert from 'node:assert/strict';
    Intl.Segmenter = undefined;
    const { findNativeGraphemeBoundaries, hasNativeGraphemeSegmenter } = await import(${JSON.stringify(nativeImplementation.href)});
    assert.equal(hasNativeGraphemeSegmenter(), false);
    assert.throws(() => findNativeGraphemeBoundaries('Glyph'), /requires Intl\\.Segmenter/);
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', source], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('no built module reaches the native spike', async () => {
  const root = fileURLToPath(distribution);
  const modules = (await readdir(root, { recursive: true })).filter(
    (path) => path.endsWith('.js') && !path.startsWith('internal/native-graphemes.'),
  );
  assert.ok(modules.includes('index.js'));
  for (const path of modules) {
    const source = await readFile(new URL(path, distribution), 'utf8');
    assert.doesNotMatch(source, /native-graphemes|new Intl\.Segmenter/u, `dist/${path}`);
  }
});
