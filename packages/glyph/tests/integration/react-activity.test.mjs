/**
 * React `Activity` around texts of `@pmndrs/glyph/react`. It ends every layout and passive effect of the tree it hides and
 * keeps the tree, so a text must keep what those effects would release.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';
import { Activity, Fragment, StrictMode, Suspense, createElement } from 'react';

import { bitmap, glyph } from '@pmndrs/glyph';
import { GlyphErrorBoundary, GlyphProvider, Text, TextGroup, useBitmap } from '@pmndrs/glyph/react';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.self ??= globalThis;
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => undefined;
const { act, create } = await import('../support/r3f-test-renderer.mjs');

const bytes = await readFile(
  new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url),
);
const strikes = { strikes: [16] };
await glyph.init();
const loaded = glyph.fontFace(new Blob([bytes]), { format: bitmap(strikes) });
await loaded.load();
after(() => loaded.dispose());

function HookText({ src, onText }) {
  return createElement(Text, { font: useBitmap(src, strikes), ref: onText }, 'Ag');
}
const content = {
  'a provider with fontFaces': ({ fontFaces, ref }) =>
    createElement(GlyphProvider, { fontFaces }, createElement(Text, { font: 'Label', ref }, 'Ag')),
  'a group in a provider with fontFaces': ({ fontFaces, ref }) =>
    createElement(
      GlyphProvider,
      { fontFaces },
      createElement(TextGroup, null, createElement(Text, { font: 'Label', ref }, 'Ag')),
    ),
  'the default root': ({ ref }) => createElement(Text, { font: loaded, ref }, 'Ag'),
  'a font hook': ({ src, ref }) => createElement(HookText, { src, onText: ref }),
};

for (const [name, element] of Object.entries(content)) {
  for (const wrapper of [Fragment, StrictMode]) {
    test(`Activity keeps ${name}${wrapper === StrictMode ? ' in StrictMode' : ''} until it is removed`, async (context) => {
      const declare = glyph.fontFace;
      const faces = [];
      context.mock.method(glyph, 'fontFace', (...input) => {
        const face = Reflect.apply(declare, glyph, input);
        faces.push(face);
        return face;
      });
      for (const modes of [
        ['visible', 'hidden', 'visible', 'hidden', 'visible'],
        ['hidden', 'visible'],
        ['visible', 'hidden'],
        ['hidden'],
      ]) {
        const src = new Blob([bytes]);
        const errors = [];
        const texts = new Set();
        const props = {
          src,
          fontFaces: { Label: { src, format: bitmap(strikes) } },
          ref: (text) => void (text !== null && texts.add(text)),
        };
        const tree = (mode) =>
          createElement(
            wrapper,
            null,
            createElement(
              GlyphErrorBoundary,
              { onError: (error) => errors.push(error.message), fallback: null },
              createElement(
                Suspense,
                { fallback: null },
                mode === undefined ? null : createElement(Activity, { mode }, element(props)),
              ),
            ),
          );
        const renderer = await create(tree(), { frameloop: 'never' });
        const show = async (mode) => {
          await renderer.update(tree(mode));
          await act(async () => Promise.all(faces.map((face) => face.load())));
        };
        for (const [step, mode] of modes.entries()) {
          await show(mode);
          const where = `${modes.slice(0, step + 1).join(', ')}`;
          assert.deepEqual(errors, [], where);
          if (mode !== 'visible') continue;
          assert.equal(texts.size, 1, `${where}: one text for as long as it is mounted`);
          const [text] = texts;
          assert.equal(text.disposed, false, where);
          // The application's own edit outlives hiding, because no prop has changed.
          assert.equal(text.measure().glyphCount, step === modes.indexOf('visible') ? 2 : 6, where);
          text.text = 'Edited';
        }
        await renderer.update(tree());
        await act(async () => undefined);
        for (const text of texts) assert.equal(text.disposed, true, `${modes.join(', ')}, removed`);
        for (const face of faces.splice(0)) assert.equal(face.disposed, true, `${modes.join(', ')}, removed`);
        await renderer.unmount();
      }
    });
  }
}
