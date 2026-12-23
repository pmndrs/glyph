/** `@pmndrs/glyph/react` and `@pmndrs/glyph/pixi3d/react` in one page share code, and must not share what they retain. */
import { mountPixi } from '../support/pixi-react-host.mjs';

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';
import { Suspense, act, createElement, use, useLayoutEffect, useState } from 'react';

import { bitmap, glyph } from '@pmndrs/glyph';
import { definePixi3DConfig } from '@pmndrs/glyph/pixi3d';
import { GlyphProvider as ThreeProvider, Text as ThreeText } from '@pmndrs/glyph/react';

globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => undefined;
const { create } = await import('@react-three/test-renderer/webgpu');
const { flushSync } = await import('@react-three/fiber/webgpu');
const { GlyphErrorBoundary, GlyphProvider, Text } = await import('@pmndrs/glyph/pixi3d/react');

const bytes = await readFile(
  new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url),
);
await glyph.init();
// Explicit, so no provider waits for a default handle.
const handle = glyph.handle('pixi3d:react-entries-together', definePixi3DConfig());
after(() => handle.dispose());

test('a fontFaces table handed from a Three canvas to a PixiJS one keeps its faces', () =>
  handOver((fontFaces) =>
    createElement(ThreeProvider, { fontFaces }, createElement(ThreeText, { font: 'Label' }, 'old')),
  ));

test('a PixiJS provider keeps the faces its last other user leaves before its passive effects run', () =>
  handOver((fontFaces) => createElement(GlyphProvider, { handle, fontFaces })));

/** Mounts a PixiJS text on the table of `oldUser`, which another React renderer removes within that commit. */
async function handOver(oldUser) {
  const fontFaces = { Label: { src: new Blob([bytes]), format: bitmap({ strikes: [16] }) } };
  const errors = [];
  let removeOld;
  let showNew;
  let mounted;
  const mountedText = new Promise((resolve) => void (mounted = resolve));
  function Old() {
    const [shown, setShown] = useState(true);
    useLayoutEffect(() => void (removeOld = () => setShown(false)), []);
    return shown ? oldUser(fontFaces) : null;
  }
  // A suspended tree is mounted by a retry, whose passive effects run in a later task than its layout effects.
  let ready;
  const pending = new Promise((resolve) => void (ready = resolve));
  function Suspended() {
    use(pending);
    return null;
  }
  // The Three canvas leaves after the PixiJS commit, before its passive effects.
  function Handover() {
    useLayoutEffect(() => void flushSync(() => removeOld()), []);
    return null;
  }
  function New() {
    const [shown, setShown] = useState(false);
    useLayoutEffect(() => void (showNew = () => setShown(true)), []);
    if (!shown) return null;
    return createElement(
      GlyphErrorBoundary,
      { onError: (error) => mounted(errors.push(error.message)), fallback: null },
      createElement(
        Suspense,
        { fallback: null },
        createElement(Suspended),
        createElement(
          GlyphProvider,
          { handle, fontFaces },
          createElement(Text, { font: 'Label', ref: (text) => text && mounted() }, 'new'),
        ),
        createElement(Handover),
      ),
    );
  }
  const three = await create(createElement(Old), { frameloop: 'never' });
  const pixi = await mountPixi(createElement(New));
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    showNew();
    await new Promise((resolve) => setImmediate(resolve));
    ready();
    await mountedText;
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  }
  // The text's ref is set before the provider's passive effects run.
  await pixi.settle();
  assert.deepEqual(errors, []);
  await act(async () => three.unmount());
  await pixi.unmount();
}
