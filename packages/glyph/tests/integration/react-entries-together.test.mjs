/** `@pmndrs/glyph/react` and `@pmndrs/glyph/pixi3d/react` in one page share code, and must not share what they retain. */
import { mountPixi } from '../support/pixi-react-host.mjs';

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { act, createElement, useLayoutEffect, useState } from 'react';

import { bitmap, glyph } from '@pmndrs/glyph';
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

test('a fontFaces table handed from a Three canvas to a PixiJS one keeps its faces', async () => {
  const fontFaces = { Label: { src: new Blob([bytes]), format: bitmap({ strikes: [16] }) } };
  const errors = [];
  let removeOld;
  let showNew;
  let mounted;
  const mountedText = new Promise((resolve) => void (mounted = resolve));
  function Old() {
    const [shown, setShown] = useState(true);
    useLayoutEffect(() => void (removeOld = () => setShown(false)), []);
    return shown
      ? createElement(ThreeProvider, { fontFaces }, createElement(ThreeText, { font: 'Label' }, 'old'))
      : null;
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
        GlyphProvider,
        { fontFaces },
        createElement(Text, { font: 'Label', ref: (text) => text && mounted() }, 'new'),
      ),
      createElement(Handover),
    );
  }
  const three = await create(createElement(Old), { frameloop: 'never' });
  const pixi = await mountPixi(createElement(New));
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    showNew();
    await mountedText;
  } finally {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  }
  assert.deepEqual(errors, []);
  await act(async () => three.unmount());
  await pixi.unmount();
});
