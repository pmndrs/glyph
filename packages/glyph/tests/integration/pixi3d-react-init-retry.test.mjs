// Starts with Glyph uninitialized: each attempt here is the default handle's own `glyph.init()`.
import { controlShaperRequests } from '../support/controlled-shaper-request.mjs';

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { StrictMode, Suspense, act, createElement } from 'react';

import { bitmap, glyph } from '@pmndrs/glyph';
import { Pixi3DText } from '@pmndrs/glyph/pixi3d';

import { mountPixi } from '../support/pixi-react-host.mjs';

const { GlyphErrorBoundary, GlyphProvider, Text } = await import('@pmndrs/glyph/pixi3d/react');

const fontUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);

test('a failed Glyph initialization reaches GlyphErrorBoundary once, and only reset retries it', async (t) => {
  assert.equal(glyph.initialized, false, 'this file must start before Glyph is initialized');
  // `@pixi/react` reports every error a boundary caught through `console.error`.
  t.mock.method(console, 'error', () => undefined);
  const shaper = controlShaperRequests();
  t.after(() => shaper.restore());
  const face = glyph.fontFace(new Blob([await readFile(fontUrl)]), { format: bitmap({ strikes: [16] }) });
  t.after(() => face.dispose());
  await face.load();
  const caught = [];
  const live = new Map();
  let reset;
  const text = (id, content) =>
    createElement(
      Text,
      { font: face, ref: (value) => void (value === null ? live.delete(id) : live.set(id, value)) },
      content,
    );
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
        // A text and a provider suspend on the same default-handle promise.
        text(`${name} one`, `${label} one`),
        createElement(GlyphProvider, null, text(`${name} two`, `${label} two`)),
      ),
    );
  const tree = (...boundaries) => createElement(StrictMode, null, ...boundaries);

  shaper.fail(true);
  let release = shaper.hold();
  const host = await mountPixi(tree(boundary('main', 'first')));
  t.after(() => host.unmount());
  assert.equal(shaper.requests, 1, 'two suspended components under StrictMode start one attempt');
  const attempt = glyph.init();
  assert.equal(shaper.requests, 1, 'a caller during the attempt shares it');
  release();
  await host.settle(attempt);
  assert.deepEqual(caught, [['main', 'simulated text shaper request failure']], 'the boundary sees the failure once');

  await host.render(tree(boundary('main', 'first'), boundary('late', 'late')));
  assert.equal(shaper.requests, 1, 're-rendering, and mounting more Text, starts no new attempt');
  assert.deepEqual(
    caught.map(([name]) => name),
    ['main', 'late'],
    'a later subtree receives the same failure',
  );
  assert.equal(live.size, 0);

  shaper.fail(false);
  release = shaper.hold();
  await host.render(tree(boundary('main', 'second')));
  await act(async () => reset());
  assert.equal(shaper.requests, 2, 'reset starts exactly one new attempt for both components');
  assert.equal(live.size, 0, 'the components wait for the attempt');
  release();
  await host.settle(glyph.init());
  assert.equal(glyph.initialized, true);
  assert.equal(shaper.requests, 2);
  assert.equal(caught.length, 2, 'the retry reached no boundary');
  assert.ok([...live.values()].every((value) => value instanceof Pixi3DText));
  assert.deepEqual([...live.values()].map((value) => value.text).sort(), ['second one', 'second two']);
});
