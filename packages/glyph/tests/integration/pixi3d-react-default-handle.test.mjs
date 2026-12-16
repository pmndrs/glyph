/** `@pmndrs/glyph/pixi3d/react` from an uninitialised Glyph: the default handle suspends on `glyph.init()`. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Suspense, createElement } from 'react';

import { bitmap, glyph } from '@pmndrs/glyph';
import { Pixi3DText } from '@pmndrs/glyph/pixi3d';

import { mountPixi } from '../support/pixi-react-host.mjs';

const { GlyphProvider, Text } = await import('@pmndrs/glyph/pixi3d/react');

const bitmapFixture = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);

test('Text, a named GlyphProvider and one without a handle suspend on glyph.init() and mount through the default handle', async (context) => {
  // React reports a thenable that changes between a suspended render and its replay through `console.error`.
  const errors = context.mock.method(console, 'error', () => undefined);
  const font = glyph.fontFace(new Blob([await readFile(bitmapFixture)]), { format: bitmap({ strikes: [16] }) });
  await font.load();
  assert.equal(glyph.initialized, false);
  const texts = [];
  const ref = (value) => void (value !== null && texts.push(value));
  const host = await mountPixi(
    createElement(
      Suspense,
      { fallback: null },
      createElement(Text, { font, ref }, 'default'),
      createElement(GlyphProvider, { handle: 'hud' }, createElement(Text, { font, ref }, 'named')),
      createElement(
        GlyphProvider,
        { fontFaces: { Inter: font } },
        createElement(Text, { font: 'Inter', ref }, 'aliased'),
      ),
    ),
  );
  try {
    await host.settle(glyph.init());
    assert.equal(glyph.initialized, true);
    assert.equal(texts.length, 3);
    assert.ok(texts.every((text) => text instanceof Pixi3DText));
    assert.equal(errors.mock.callCount(), 0);
  } finally {
    await host.unmount();
    font.dispose();
  }
});
