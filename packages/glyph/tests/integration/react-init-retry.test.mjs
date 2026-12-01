// Starts with Glyph uninitialized: each attempt here is the default handle's own `glyph.init()`.
import { controlShaperRequests } from '../support/controlled-shaper-request.mjs';

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createElement, StrictMode, Suspense } from 'react';
import { create, act } from '@react-three/test-renderer/webgpu';
import { bitmap, glyph } from '@pmndrs/glyph';
import { Text as ThreeText } from '@pmndrs/glyph/three';
import { GlyphErrorBoundary, Text } from '@pmndrs/glyph/react';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.self ??= globalThis;
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => undefined;

const fontUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);

test('React: a failed Glyph initialization reaches GlyphErrorBoundary once, and only reset retries it', async (t) => {
  assert.equal(glyph.initialized, false, 'this file must start before Glyph is initialized');
  const shaper = controlShaperRequests();
  t.after(() => shaper.restore());
  const face = glyph.fontFace(new Blob([await readFile(fontUrl)]), { format: bitmap({ strikes: [16] }) });
  t.after(() => face.dispose());
  const caught = [];
  const mounted = new Set();
  let reset;
  const boundary = (name, label) =>
    createElement(
      GlyphErrorBoundary,
      {
        key: name,
        onError: (error) => caught.push([name, error.message]),
        fallback: (_error, retry) => {
          if (name === 'main') reset = retry;
          return null;
        },
      },
      createElement(
        Suspense,
        { fallback: null },
        // Two components suspend on the same default-handle promise.
        createElement(Text, { font: face, ref: (value) => value && mounted.add(value) }, `${label} one`),
        createElement(Text, { font: face, ref: (value) => value && mounted.add(value) }, `${label} two`),
      ),
    );
  const tree = (...boundaries) => createElement(StrictMode, null, ...boundaries);

  shaper.fail(true);
  let release = shaper.hold();
  const renderer = await create(tree(boundary('main', 'first')));
  t.after(() => renderer.unmount());
  assert.equal(shaper.requests, 1, 'two suspended components under StrictMode start one attempt');
  const attempt = glyph.init();
  assert.equal(shaper.requests, 1, 'a caller during the attempt shares it');
  await act(async () => {
    release();
    await attempt.catch(() => undefined);
  });
  assert.deepEqual(caught, [['main', 'simulated text shaper request failure']], 'the boundary sees the failure once');

  await act(async () => renderer.update(tree(boundary('main', 'first'), boundary('late', 'late'))));
  assert.equal(shaper.requests, 1, 're-rendering, and mounting more Text, starts no new attempt');
  assert.deepEqual(
    caught.map(([name]) => name),
    ['main', 'late'],
    'a later subtree receives the same failure',
  );
  assert.equal(mounted.size, 0);

  shaper.fail(false);
  release = shaper.hold();
  await act(async () => renderer.update(tree(boundary('main', 'second'))));
  await act(async () => reset());
  assert.equal(shaper.requests, 2, 'reset starts exactly one new attempt for both components');
  assert.equal(mounted.size, 0, 'the components wait for the attempt');
  await act(async () => {
    release();
    await glyph.init();
    await face.load();
  });
  assert.equal(glyph.initialized, true);
  assert.equal(shaper.requests, 2);
  assert.equal(caught.length, 2, 'the retry reached no boundary');
  assert.ok(mounted.size >= 2 && [...mounted].every((value) => value instanceof ThreeText), 'both Text mounted');
  assert.deepEqual([...new Set([...mounted].filter((value) => !value.disposed).map((value) => value.text))].sort(), [
    'second one',
    'second two',
  ]);
});
