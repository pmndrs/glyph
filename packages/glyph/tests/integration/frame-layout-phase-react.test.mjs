// The react-three-fiber side of the two-step frame: the canvas prepares before it renders, an imperative
// setter asks an on-demand canvas for a frame, and an in-canvas boundary contains an invalid prop.
import { crossingsOf, trapNextCall } from '../support/wasm-crossings.mjs';

import assert from 'node:assert/strict';
import test from 'node:test';

import { createElement, Suspense, use } from 'react';
import { create } from '@react-three/test-renderer/webgpu';
import { createFontStack, glyph, GlyphInputError } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';
import { GlyphErrorBoundary, GlyphProvider, Text as ReactText, TextGroup } from '@pmndrs/glyph/react';
import { immutableFontVariantIdentity } from '../../dist/loaded-font.js';
import { acquireThreeHandleFont, loadThreeHandleFont } from '../../dist/three/internal/handle-access.js';
import { adapterFont, adapterIconFont } from '../support/adapter-behavior.mjs';
import { assertFirstMountError } from '../support/first-mount-errors.mjs';
import { reportsOf } from '../support/reported-failures.mjs';
import { renderScene } from '../support/three-render.mjs';
import { assertCanvasReportsRenderFailures } from '../support/framework-render-failures.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.self ??= globalThis;
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => undefined;
await glyph.init();

test('React: the canvas prepares before it renders, and a setter asks an on-demand canvas for a frame', async () => {
  const adapter = await adapterFont();
  let label;
  const seen = [];
  const renderer = await create(
    createElement(
      Suspense,
      { fallback: null },
      createElement(
        ReactText,
        {
          font: adapter.face,
          ref: (value) => {
            if (value !== null) label = value;
          },
          onLayout: (text, layout) => seen.push([text, layout.glyphCount, text.commitState().status]),
        },
        'label',
      ),
    ),
    { frameloop: 'demand' },
  );
  try {
    const scene = renderer.scene.instance;
    assert.equal(scene.children[0].name, '@pmndrs/glyph-prepare', 'the root learned its Scene when the Text mounted');
    // One frame of the canvas: the layout callback runs while the text is still unpublished, then it is drawn.
    assert.deepEqual(await crossingsOfAsync(() => renderer.advanceFrames(1, 0.016)), {
      engine_prepare_batch: 1,
      // The callback reads `glyphCount`, glyph info the batch's summary computes on first read.
      engine_measure_paragraph: 1,
      engine_update_batch: 1,
    });
    assert.deepEqual(seen, [[label, label.measure().glyphCount, 'pending']]);
    assert.equal(label.commitState().status, 'committed');

    // The canvas state object is read at call time; replacing its function in place re-renders nothing.
    const state = label.__r3f.root.getState();
    const invalidate = state.invalidate;
    let invalidations = 0;
    state.invalidate = (...parameters) => {
      invalidations += 1;
      return invalidate(...parameters);
    };
    label.text = 'set through the ref';
    assert.ok(invalidations >= 1, 'an imperative setter asks the on-demand canvas for a frame');
    state.invalidate = invalidate;
  } finally {
    await renderer.unmount();
    adapter.dispose();
  }
});

test('React: a canvas render reports a failure instead of throwing it into the loop', () =>
  assertCanvasReportsRenderFailures('react:render-failures', async (handle, face) => {
    let text;
    const ref = (value) => {
      if (value !== null) text = value;
    };
    const pending = new Promise(() => undefined);
    const Suspended = () => use(pending);
    const tree = (hidden) =>
      createElement(
        GlyphProvider,
        { handle },
        createElement(
          Suspense,
          { fallback: null },
          createElement(ReactText, { font: face, ref }, 'label'),
          hidden ? createElement(Suspended) : null,
        ),
      );
    const renderer = await create(tree(false), { frameloop: 'never' });
    return {
      text,
      scene: renderer.scene.instance,
      hide: () => renderer.update(tree(true)),
      unmount: () => renderer.unmount(),
    };
  }));

test('React: an onLayout prop positions the first frame exactly', async () => {
  const adapter = await adapterFont();
  let label;
  const renderer = await create(
    createElement(
      Suspense,
      { fallback: null },
      createElement(
        ReactText,
        {
          font: adapter.face,
          ref: (value) => {
            if (value !== null) label = value;
          },
          onLayout: (text, layout) => {
            text.position.x = -layout.width / 2;
          },
        },
        'centred on its own width',
      ),
    ),
    { frameloop: 'demand' },
  );
  try {
    await renderer.advanceFrames(1, 0.016);
    const width = label.measure().width;
    assert.ok(width > 0);
    assert.equal(label.matrixWorld.elements[12], -width / 2, 'the first rendered frame uses the callback position');
    assert.equal(label.commitState().status, 'committed');
    const table = [];
    renderer.scene.instance.traverse((object) => {
      const transforms = object.geometry?.attributes?._pmndrsGlyphTransforms;
      if (transforms !== undefined) table.push(...transforms.array);
    });
    assert.ok(table.includes(-width / 2), 'and the published transform table carries it');
  } finally {
    await renderer.unmount();
    adapter.dispose();
  }
});

test('React: GlyphErrorBoundary keeps an invalid Text from unmounting the canvas', async () => {
  const adapter = await adapterFont();
  const caught = [];
  let sibling;
  const tree = (style) =>
    createElement(
      Suspense,
      { fallback: null },
      createElement(
        GlyphErrorBoundary,
        { fallback: null, onError: (error) => caught.push(error) },
        createElement(ReactText, { font: adapter.face, style }, 'guarded'),
      ),
      createElement(
        ReactText,
        {
          font: adapter.face,
          ref: (value) => {
            if (value !== null) sibling = value;
          },
        },
        'sibling',
      ),
    );
  const consoleError = console.error;
  console.error = () => undefined;
  const renderer = await create(tree({ fontSize: 16 }), { frameloop: 'never' });
  try {
    await renderer.update(tree({ fontSize: Number.NaN }));
    assert.equal(caught.length, 1);
    assert.ok(caught[0] instanceof GlyphInputError);
    assert.deepEqual(caught[0].path, ['style']);
    assert.equal(sibling.disposed, false, 'the rest of the canvas is still mounted');
    renderer.scene.instance.updateMatrixWorld(true);
    assert.equal(sibling.commitState().status, 'committed');
  } finally {
    console.error = consoleError;
    await renderer.unmount();
    adapter.dispose();
  }
});

test('React: an invalid prop of the first mount reaches a GlyphErrorBoundary that mounts with it', async (context) => {
  const adapter = await adapterFont();
  const icons = await adapterIconFont();
  const invalid = [
    [ReactText, { font: adapter.face, style: { fontSize: -1 }, children: 'label' }, /^Text style fontSize must be /],
    [ReactText, { font: adapter.face, onLayout: false, children: 'label' }, /^Text onLayout must be a function$/],
    [
      ReactText,
      { font: createFontStack(adapter.face, icons.face), rasterPixelRatio: 0, children: 'label' },
      /^Text rasterPixelRatio must be positive/,
    ],
    [TextGroup, { batching: 'none' }, /^TextGroup batching must be /],
    [TextGroup, { renderOrder: Number.NaN }, /^TextGroup renderOrder must be finite$/],
  ];
  const handle = glyph.handle('r3f:first-mount', ThreeConfig);
  const leases = ({ face }) => {
    const font = acquireThreeHandleFont(handle, face);
    try {
      return immutableFontVariantIdentity(font).leases;
    } finally {
      font.dispose();
    }
  };
  await Promise.all([adapter, icons].map(({ face }) => loadThreeHandleFont(handle, face)));
  const idle = [adapter, icons].map(leases);
  try {
    for (const [component, props, message] of invalid) {
      const element = createElement(GlyphProvider, { handle }, createElement(component, props));
      await assertFirstMountError(context, create, element, message);
    }
    assert.equal(handle.textCount, 0);
    assert.deepEqual([adapter, icons].map(leases), idle, 'no render that threw kept a font');
  } finally {
    handle.dispose();
    adapter.dispose();
    icons.dispose();
  }
});

async function crossingsOfAsync(operation) {
  let pending;
  const crossings = crossingsOf(() => {
    pending = operation();
  });
  await pending;
  return crossings;
}

test('React: two canvases of one root leave in the order they came and restore its callback', async () => {
  const adapter = await adapterFont();
  const handle = glyph.handle('r3f:two-canvases', ThreeConfig);
  const applicationCallback = () => undefined;
  handle.onInvalidate = applicationCallback;
  const mount = () =>
    create(createElement(GlyphProvider, { handle }, createElement(ReactText, { font: adapter.face }, 'label')), {
      frameloop: 'never',
    });
  try {
    const canvases = [await mount(), await mount()];
    for (const canvas of canvases) await canvas.unmount();
    assert.equal(handle.onInvalidate, applicationCallback);
  } finally {
    handle.dispose();
    adapter.dispose();
  }
});

test('React: a Scene nested in the canvas reports its failures, rendered by the canvas or by itself', async () => {
  const adapter = await adapterFont();
  const handle = glyph.handle('r3f:nested-scene', ThreeConfig);
  let text;
  let scene;
  const canvas = await create(
    createElement(
      GlyphProvider,
      { handle },
      createElement(
        'scene',
        { ref: (value) => void (scene = value ?? scene) },
        createElement(ReactText, { font: adapter.face, ref: (value) => void (text = value ?? text) }, 'label'),
      ),
    ),
    { frameloop: 'never' },
  );
  try {
    for (const rendered of [scene, scene.parent]) {
      renderScene(rendered);
      text.text = rendered === scene ? 'changed' : 'changed again';
      trapNextCall(/engine_prepare_batch/);
      assert.equal(
        reportsOf(() => {
          rendered.updateMatrixWorld();
          rendered.onBeforeRender();
          rendered.onAfterRender();
        }).length,
        1,
      );
    }
  } finally {
    await canvas.unmount();
    handle.dispose();
    adapter.dispose();
  }
});
