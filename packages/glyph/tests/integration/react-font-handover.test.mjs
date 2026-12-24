/**
 * A canvas renders a text whose font is on screen in another canvas only, and React holds the commit back because it showed
 * the Suspense fallback a moment ago. The other canvas removes its text during that wait.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Fragment, StrictMode, Suspense, createElement, use, useLayoutEffect, useState } from 'react';

// React reads both when its renderer loads: the clock never leaves the wait, and the held commit is ours to run.
const setTimeoutOfHost = globalThis.setTimeout;
let heldCommit;
globalThis.setTimeout = (callback, delay, ...input) => {
  if (heldCommit === undefined) return setTimeoutOfHost(callback, delay, ...input);
  heldCommit.resolve(callback);
  return 0;
};
performance.now = () => 1000;

globalThis.self ??= globalThis;
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => undefined;
const { bitmap, glyph } = await import('@pmndrs/glyph');
const { GlyphErrorBoundary, GlyphProvider, Text, useBitmap } = await import('@pmndrs/glyph/react');
const { act, create } = await import('../support/r3f-test-renderer.mjs');

const bytes = await readFile(
  new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url),
);
const strikes = { strikes: [16] };
await glyph.init();

function HookText({ src, onText }) {
  return createElement(Text, { font: useBitmap(src, strikes), ref: onText }, 'Ag');
}
/** Shows what the test sets, without rendering the canvas around it again. */
function Slot({ publish }) {
  const [shown, set] = useState(null);
  useLayoutEffect(() => publish(set), [publish]);
  return shown;
}
const content = {
  'a provider': ({ fontFaces, onText }) =>
    createElement(GlyphProvider, { fontFaces }, createElement(Text, { font: 'Label', ref: onText }, 'Ag')),
  'a font hook': (props) => createElement(HookText, props),
};

for (const [name, element] of Object.entries(content)) {
  for (const wrapper of [Fragment, StrictMode]) {
    const mode = wrapper === StrictMode ? ' in StrictMode' : '';
    test(`the font of ${name}${mode} outlives its last user while another canvas is about to commit`, async (context) => {
      const declare = glyph.fontFace;
      const faces = [];
      context.mock.method(glyph, 'fontFace', (...input) => {
        const face = Reflect.apply(declare, glyph, input);
        faces.push(face);
        return face;
      });
      const src = new Blob([bytes]);
      const fontFaces = { Label: { src, format: bitmap(strikes) } };
      const errors = [];
      // Every wait below ends with the step it is for or with the first error a canvas reports.
      const failed = Promise.withResolvers();
      failed.promise.catch(() => undefined);
      const reach = (step) => Promise.race([step, failed.promise]);
      const show = {};
      const canvas = (id) =>
        createElement(
          wrapper,
          null,
          createElement(
            GlyphErrorBoundary,
            {
              onError: (error) => {
                errors.push(error.message);
                failed.reject(error);
              },
              fallback: null,
            },
            createElement(Slot, { publish: (set) => void (show[id] = set) }),
          ),
        );
      const page = (onText, gate) =>
        createElement(Suspense, { fallback: null }, gate, element({ src, fontFaces, onText }));

      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      const renderers = [
        await create(canvas('first'), { frameloop: 'never' }),
        await create(canvas('second'), { frameloop: 'never' }),
      ];
      context.after(async () => {
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
        for (const renderer of renderers) await renderer.unmount();
      });
      let first;
      await act(async () => show.first(page((text) => void (first = text ?? first), null)));
      await act(async () => Promise.all(faces.map((face) => face.load())));
      // Without a text in the first canvas there is nothing to hand over, and the steps below would never come.
      assert.deepEqual(errors, []);
      assert.ok(first !== undefined, 'the first canvas shows its text');

      globalThis.IS_REACT_ACT_ENVIRONMENT = false;
      const waiting = Promise.withResolvers();
      const opened = Promise.withResolvers();
      const Gate = () => {
        waiting.resolve();
        return use(opened.promise);
      };
      const shown = Promise.withResolvers();

      show.second(page((text) => text !== null && shown.resolve(text), createElement(Gate)));
      await reach(waiting.promise);
      await new Promise(setImmediate);
      heldCommit = Promise.withResolvers();
      opened.resolve(null);
      const commit = await reach(heldCommit.promise);
      heldCommit = undefined;

      show.first(null);
      await new Promise(setImmediate);
      await new Promise(setImmediate);
      commit();
      const text = await reach(shown.promise);
      await new Promise(setImmediate);
      assert.deepEqual(errors, []);
      assert.equal(faces.length, 1, 'one declaration for both');
      assert.equal(text.disposed, false);
      assert.equal(text.measure().glyphCount, 2);

      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      for (const renderer of renderers.splice(0)) await renderer.unmount();
      await act(async () => undefined);
      assert.equal(faces[0].disposed, true, 'released by its last user');
    });
  }
}
