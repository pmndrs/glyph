// Starts with Glyph uninitialized. An application with its own error boundary retries a failed initialization by
// awaiting `glyph.init()` itself, then remounting.
import { controlShaperRequests } from '../support/controlled-shaper-request.mjs';

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Component, createElement, Suspense } from 'react';
import { create, act } from '@react-three/test-renderer/webgpu';
import { bitmap, glyph } from '@pmndrs/glyph';
import { Text as ThreeText } from '@pmndrs/glyph/three';
import { Text, useFont } from '@pmndrs/glyph/react';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.self ??= globalThis;
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => undefined;

const fontBytes = await readFile(
  new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url),
);

class AppBoundary extends Component {
  state = { error: undefined };
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error) {
    this.props.onError(error);
  }
  render() {
    return this.state.error === undefined ? this.props.children : null;
  }
}

test('React: an application boundary retries a failed initialization with glyph.init() and a remount', async (t) => {
  assert.equal(glyph.initialized, false, 'this file must start before Glyph is initialized');
  const shaper = controlShaperRequests();
  t.after(() => shaper.restore());
  const face = glyph.fontFace(new Blob([fontBytes]), { format: bitmap({ strikes: [16] }) });
  t.after(() => face.dispose());
  const caught = [];
  let mounted;
  const tree = (key) =>
    createElement(
      AppBoundary,
      { key, onError: (error) => caught.push(error.message) },
      createElement(
        Suspense,
        { fallback: null },
        createElement(Text, { font: face, ref: (value) => value && (mounted = value) }, 'retried'),
      ),
    );

  shaper.fail(true);
  const release = shaper.hold();
  const renderer = await create(tree('first'));
  t.after(() => renderer.unmount());
  const attempt = glyph.init();
  await act(async () => {
    release();
    await attempt.catch(() => undefined);
  });
  assert.deepEqual(caught, ['simulated text shaper request failure']);
  assert.equal(shaper.requests, 1);

  const preloadSource = new Blob([fontBytes]);
  const preloadConfig = { format: bitmap({ strikes: [16] }) };
  await assert.rejects(useFont.preload(preloadSource, preloadConfig), /simulated text shaper request failure/);
  assert.equal(shaper.requests, 1, 'a preload after the failure rethrows it without a new attempt');

  shaper.fail(false);
  await glyph.init();
  assert.equal(shaper.requests, 2, "the application's glyph.init() is the one new attempt");
  await useFont.preload(preloadSource, preloadConfig);
  useFont.clear(preloadSource, preloadConfig);

  await face.load();
  await act(async () => renderer.update(tree('second')));
  assert.ok(mounted instanceof ThreeText && mounted.text === 'retried', 'the remounted Text renders');
  assert.equal(shaper.requests, 2);
  assert.equal(caught.length, 1);
});
