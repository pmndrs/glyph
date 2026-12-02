import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, Suspense, useEffect, useLayoutEffect } from 'react';
import { create, act } from '@react-three/test-renderer/webgpu';
import { glyph } from '@pmndrs/glyph';
import { Text as ThreeText, TextGroup as ThreeTextGroup, ThreeConfig } from '@pmndrs/glyph/three';
import { GlyphProvider, Text, TextGroup } from '@pmndrs/glyph/react';
import { adapterBehavior, adapterFont } from '../support/adapter-behavior.mjs';
import { renderScene } from '../support/three-render.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.self ??= globalThis;
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => undefined;
await glyph.init();

async function mountReactAdapter(initial) {
  let object;
  let groupObject;
  let requests = 0;
  const ref = (value) => {
    if (value !== null) object = value;
  };
  const tree = ({ text, group, ...props }) => {
    const paragraph = createElement(Text, { ...props, ref }, text);
    return createElement(
      Suspense,
      { fallback: null },
      group === undefined
        ? paragraph
        : createElement(
            TextGroup,
            {
              ...group,
              ref: (value) => {
                groupObject = value;
              },
            },
            paragraph,
          ),
    );
  };
  const renderer = await create(tree(initial), {
    frameloop: 'demand',
    onCreated(state) {
      const invalidate = state.invalidate;
      state.set({
        invalidate: (...args) => {
          requests += 1;
          invalidate(...args);
        },
      });
    },
  });
  return {
    get text() {
      return object;
    },
    get group() {
      return groupObject;
    },
    get frameRequests() {
      return requests;
    },
    resetFrameRequests() {
      requests = 0;
    },
    update: (props) => renderer.update(tree(props)),
    async settle(promise) {
      await act(async () => {
        await promise;
      });
    },
    unmount: () => renderer.unmount(),
  };
}

adapterBehavior('React', mountReactAdapter);

test('React delegates fresh props after caller-owned input mutates in place', async () => {
  const font = await adapterFont();
  const style = { fontSize: 16, decoration: { underline: true } };
  const initial = { font: font.face, text: 'authoritative state', style };
  const host = await mountReactAdapter(initial);
  try {
    style.fontSize = 48;
    style.decoration.underline = false;
    await host.update(initial);
    assert.deepEqual(
      host.text.style,
      { fontSize: 16, decoration: { underline: true } },
      'mutating stable React props must not rewrite accepted engine state',
    );

    await host.update({
      ...initial,
      style: { fontSize: 48, decoration: { underline: false } },
    });
    assert.deepEqual(
      host.text.style,
      { fontSize: 48, decoration: { underline: false } },
      'a fresh legitimate update must not be swallowed by mutated caller input',
    );
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('React does not let a mutated nested span swallow a fresh update', async () => {
  const font = await adapterFont();
  const decoration = { underline: true };
  const nested = createElement(Text, { style: { decoration } }, 'nested span');
  const initial = { font: font.face, text: nested };
  const host = await mountReactAdapter(initial);
  try {
    const accepted = host.text.measure();
    decoration.underline = false;
    await host.update(initial);
    assert.equal(host.text.measure(), accepted, 'mutating stable nested props must not invalidate accepted state');

    await host.update({
      ...initial,
      text: createElement(Text, { style: { decoration: { underline: false } } }, 'nested span'),
    });
    assert.notEqual(
      host.text.measure(),
      accepted,
      'a fresh nested update must not be swallowed by mutated caller input',
    );
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('React preserves layout across fresh equivalent nested text', async () => {
  const font = await adapterFont();
  const nested = () => createElement(Text, { style: { decoration: { underline: true } } }, 'nested span');
  const initial = { font: font.face, text: nested() };
  const host = await mountReactAdapter(initial);
  try {
    const accepted = host.text.measure();
    await host.update({ ...initial, text: nested() });
    assert.equal(host.text.measure(), accepted);
  } finally {
    await host.unmount();
    font.dispose();
  }
});

test('React: Text and TextGroup refs are set before the first layout and passive effects', async () => {
  const font = await adapterFont();
  const seen = [];
  const refs = { text: null, group: null };
  const textRef = (value) => {
    refs.text = value;
  };
  const groupRef = (value) => {
    refs.group = value;
  };
  function Consumer() {
    useLayoutEffect(() => {
      seen.push(['layout', refs.text, refs.group]);
    }, []);
    useEffect(() => {
      seen.push(['passive', refs.text, refs.group]);
    }, []);
    return createElement(
      TextGroup,
      { ref: groupRef },
      createElement(Text, { font: font.face, ref: textRef }, 'first effect'),
    );
  }
  let renderer = await create(createElement(Suspense, { fallback: null }, createElement(Consumer)));
  try {
    assert.deepEqual(
      seen.map(([phase, text, group]) => [phase, text instanceof ThreeText, group instanceof ThreeTextGroup]),
      [
        ['layout', true, true],
        ['passive', true, true],
      ],
    );
    await renderer.unmount();
    renderer = undefined;
    assert.deepEqual(refs, { text: null, group: null }, 'unmount clears both refs');
  } finally {
    await renderer?.unmount();
    font.dispose();
  }
});

test('React: an unmounted canvas hands a shared root back with the frame request it found', async () => {
  const font = await adapterFont();
  const handle = glyph.handle('react:root-invalidation', ThreeConfig);
  const root = handle('shared');
  const own = () => undefined;
  root.onInvalidate = own;
  const tree = createElement(
    GlyphProvider,
    { handle: root },
    createElement(Suspense, { fallback: null }, createElement(Text, { font: font.face }, 'shared root')),
  );
  try {
    // One canvas after another, as when a canvas remounts: each must leave nothing of itself on the root.
    for (const canvas of ['first', 'second']) {
      const renderer = await create(tree, { frameloop: 'demand' });
      assert.notEqual(root.onInvalidate, own, `the ${canvas} canvas asks for frames through the root`);
      await renderer.unmount();
      assert.equal(root.onInvalidate, own, `the ${canvas} canvas restores the callback it found`);
    }
  } finally {
    handle.dispose();
    font.dispose();
  }
});

test('React: text still publishes after the test renderer advances frames it cannot draw', async () => {
  const font = await adapterFont();
  let text;
  const tree = (content) =>
    createElement(
      Text,
      {
        font: font.face,
        ref: (value) => {
          if (value !== null) text = value;
        },
      },
      content,
    );
  const renderer = await create(tree('before'), { frameloop: 'demand' });
  try {
    let scene = text;
    while (scene.parent !== null) scene = scene.parent;
    renderScene(scene);
    assert.equal(text.commitState().status, 'committed');
    // Each step is a real `renderer.render` that throws after `Scene.onBeforeRender`: no device backs the canvas.
    await renderer.advanceFrames(1, 16);
    await renderer.update(tree('after'));
    renderScene(scene);
    assert.equal(text.commitState().status, 'committed', 'an abandoned render does not stop publication');
  } finally {
    await renderer.unmount();
    font.dispose();
  }
});
