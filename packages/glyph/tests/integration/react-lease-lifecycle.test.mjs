/** r3f's reconciler owns disposal via idle-deferred, error-swallowing `disposeOnIdle`; `IS_REACT_ACT_ENVIRONMENT` forces it synchronous here so assertions see settled state, and StrictMode's doubled mount/unmount means leases must balance across it. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';
import { Fragment, StrictMode, Suspense, createElement, startTransition, use, useLayoutEffect, useState } from 'react';
import { peek } from 'suspend-react';
import { bitmap, msdf, glyph, GlyphFontError } from '@pmndrs/glyph';
import { ThreeConfig, Text as ThreeText, TextGroup as ThreeTextGroup } from '@pmndrs/glyph/three';

import { GlyphErrorBoundary, GlyphProvider, Text, TextGroup, useFont, useBitmap } from '@pmndrs/glyph/react';
import * as THREE from 'three/webgpu';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const fontUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const multiFormatFontUrl = new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url);
await glyph.init();
const r3fHandle = glyph.handle('three:react-lease-tests', ThreeConfig);
after(() => r3fHandle.dispose());

// Three's WebGPU renderer needs a host context node lacks; a minimal scheduler lets it
// construct and tear down without actually rendering.
globalThis.self ??= globalThis;
// A no-op scheduler: the renderer may start its loop, but nothing is ever driven, so the
// process stays quiescent and exits. These tests assert lifecycle accounting, never frames.
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => undefined;

async function loadFixture() {
  const face = glyph.fontFace(new Blob([await readFile(fontUrl)], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
  await face.bitmap.load();
  return {
    font: face.bitmap,
    dispose() {
      face.dispose();
    },
  };
}

test('Text and TextGroup retain their hosts after an application factory extension without a provider', async () => {
  const { create, extend } = await import('../support/r3f-test-renderer.mjs');
  const ApplicationGroup = extend(THREE.Group);
  const fixture = await loadFixture();
  const mountedText = [];
  const mountedGroup = [];
  try {
    const renderer = await create(
      createElement(
        ApplicationGroup,
        null,
        createElement(
          TextGroup,
          { ref: (object) => void (object != null && mountedGroup.push(object)) },
          createElement(
            Text,
            { font: fixture.font, ref: (object) => void (object != null && mountedText.push(object)) },
            'default',
          ),
        ),
      ),
    );
    assert.ok(mountedGroup.at(-1) instanceof ThreeTextGroup);
    assert.ok(mountedText.at(-1) instanceof ThreeText);
    await renderer.unmount();

    fixture.dispose();
    assert.equal(mountedText.at(-1)?.disposed, true);
    assert.equal(mountedGroup.at(-1)?.disposed, true);
  } finally {
    fixture.dispose();
  }
});

test('a font a Text loaded leaves nothing in the Suspense cache, nested fonts included', async () => {
  const { act, create } = await import('../support/r3f-test-renderer.mjs');
  const bytes = await readFile(fontUrl);
  const faces = [0, 1].map(() => glyph.fontFace(new Blob([bytes]), { format: bitmap({ strikes: [16] }) }));
  const cached = () => faces.map((face) => peek(['@pmndrs/glyph/react:font', r3fHandle, face]) !== undefined);
  let text;
  const renderer = await create(
    createElement(
      GlyphProvider,
      { handle: r3fHandle, fallback: null },
      createElement(
        Text,
        { font: faces[0], ref: (value) => void (text = value ?? text) },
        'outer',
        createElement(Text, { font: faces[1] }, 'nested'),
      ),
    ),
  );
  await act(() => Promise.all(faces.map((face) => face.load())));
  assert.equal(text?.text, 'outernested');
  assert.deepEqual(cached(), [false, false]);
  await renderer.unmount();
  for (const face of faces) face.dispose();
});

test('GlyphProvider reuses equal inline source tables and releases its declarations after StrictMode unmount', async () => {
  const { create, waitFor } = await import('../support/r3f-test-renderer.mjs');
  const input = new Blob([await readFile(multiFormatFontUrl)], { type: 'model/gltf-binary' });
  const createdFaces = captureCreatedFontFaces();
  let mountedFont;
  try {
    const tree = () =>
      createElement(
        StrictMode,
        null,
        createElement(
          GlyphProvider,
          { handle: r3fHandle, fontFaces: { Inter: { src: input, format: msdf } }, fallback: null },
          createElement(
            Text,
            { font: 'Inter', ref: (object) => void (mountedFont = object?.font ?? mountedFont) },
            'provider source',
          ),
        ),
      );
    const renderer = await create(tree());
    await createdFaces.faces[0].load();
    await renderer.update(tree());
    await waitFor(() => mountedFont !== undefined);
    assert.equal(createdFaces.faces.length, 1, 'StrictMode must reuse the provider declaration from its stable table');
    const ownedFace = createdFaces.faces[0];
    assert.equal(ownedFace.disposed, false);
    await renderer.unmount();
    await Promise.resolve();
    assert.equal(ownedFace.disposed, true, 'the provider must dispose declarations it creates from source forms');
  } finally {
    createdFaces.restore();
  }
});

test('a text hidden by its Suspense boundary keeps its root and faces, and is shown again', async () => {
  const { act, create } = await import('../support/r3f-test-renderer.mjs');
  const src = new Blob([await readFile(fontUrl)], { type: 'model/gltf-binary' });
  const format = bitmap({ strikes: [16] });
  const fixture = await loadFixture();
  const fontFaces = { Label: { src, format } };
  let text;
  const ref = (value) => void (text = value ?? text);
  function Late({ pending }) {
    use(pending);
    return null;
  }
  const kept = {
    'default root': createElement(Text, { font: fixture.font, ref }, 'kept'),
    'provider with fontFaces': createElement(
      GlyphProvider,
      { fontFaces },
      createElement(Text, { font: 'Label', ref }, 'kept'),
    ),
  };
  try {
    for (const [name, element] of Object.entries(kept)) {
      for (const wrapper of [Fragment, StrictMode]) {
        const where = `${name}, ${wrapper === StrictMode ? 'StrictMode' : 'plain'}`;
        const gate = Promise.withResolvers();
        const tree = (late) =>
          createElement(
            wrapper,
            null,
            createElement(
              Suspense,
              { fallback: null },
              createElement(Fragment, { key: 'kept' }, element),
              late ? createElement(Late, { key: 'late', pending: gate.promise }) : null,
            ),
          );
        const renderer = await create(tree(false), { frameloop: 'never' });
        const mounted = text;
        assert.equal(mounted.disposed, false, where);
        await renderer.update(tree(true));
        await act(async () => new Promise((resolve) => setImmediate(resolve)));
        assert.equal(mounted.disposed, false, `${where}: hidden`);
        await act(async () => gate.resolve());
        assert.ok(text === mounted, `${where}: shown again`);
        mounted.text = 'edited';
        assert.ok(mounted.measure().glyphCount > 0, where);
        await renderer.unmount();
        assert.equal(mounted.disposed, true, `${where}: unmounted`);
      }
    }
  } finally {
    fixture.dispose();
  }
});

test('a page still loading leaves its fontFaces and default root to the page that replaces it', async () => {
  const { act, create } = await import('../support/r3f-test-renderer.mjs');
  const src = new Blob([await readFile(fontUrl)], { type: 'model/gltf-binary' });
  const fixture = await loadFixture();
  const fontFaces = { Label: { src, format: bitmap({ strikes: [16] }) } };
  const pages = {
    'provider with fontFaces': (ref, rest) =>
      createElement(GlyphProvider, { fontFaces }, createElement(Text, { font: 'Label', ref }, 'page'), rest),
    'default root': (ref, rest) =>
      createElement(GlyphProvider, { fallback: null }, createElement(Text, { font: fixture.font, ref }, 'page'), rest),
  };
  const never = new Promise(() => undefined);
  function Loading() {
    use(never);
    return null;
  }
  const show = {};
  function Slot({ name }) {
    const [page, setPage] = useState(null);
    useLayoutEffect(() => void (show[name] = setPage), [name]);
    return page;
  }
  try {
    for (const [name, page] of Object.entries(pages)) {
      const errors = [];
      let settled;
      const tree = createElement(
        GlyphErrorBoundary,
        { onError: (error) => settled(errors.push(error.message)), fallback: null },
        createElement(Slot, { key: 'old', name: 'old' }),
        createElement(Slot, { key: 'new', name: 'new' }),
      );
      const renderer = await create(tree, { frameloop: 'never' });
      await act(async () => show.old(page(undefined, createElement(Loading))));
      let text;
      // Outside `act`, React runs a commit's passive effects in a later task than its layout effects.
      globalThis.IS_REACT_ACT_ENVIRONMENT = false;
      try {
        await new Promise((resolve) => {
          settled = resolve;
          show.old(null);
          startTransition(() => show.new(page((value) => value && resolve((text = value)))));
        });
      } finally {
        globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      }
      await act(async () => undefined);
      assert.deepEqual(errors, [], name);
      assert.equal(text.disposed, false, name);
      assert.ok(text.measure().glyphCount > 0, name);
      await renderer.unmount();
    }
  } finally {
    fixture.dispose();
  }
});

test('nested Text suspends on a provider FontFace alias before publishing the paragraph', async () => {
  const { create, waitFor } = await import('../support/r3f-test-renderer.mjs');
  const fixture = await loadFixture();
  const input = new Blob([await readFile(fontUrl)], { type: 'model/gltf-binary' });
  const nestedFace = glyph.fontFace(input, { format: bitmap({ strikes: [16] }) });
  let mounted = false;
  const tree = createElement(
    GlyphProvider,
    { handle: r3fHandle, fontFaces: { Accent: nestedFace }, fallback: null },
    createElement(
      Text,
      { font: fixture.font, ref: (object) => void (mounted = object !== null) },
      'outer ',
      createElement(Text, { font: 'Accent' }, 'nested'),
    ),
  );
  const renderer = await create(tree);
  try {
    await nestedFace.load();
    await renderer.update(tree);
    await waitFor(() => mounted);
    assert.equal(nestedFace.isLoaded(), true, 'the nested alias is loaded before the paragraph is published');
  } finally {
    await renderer.unmount();
    nestedFace.dispose();
    fixture.dispose();
  }
});

test('nested font prefetch observes rejection while an earlier font suspends', async () => {
  const { create } = await import('../support/r3f-test-renderer.mjs');
  const outerRead = Promise.withResolvers();
  const invalidRead = Promise.withResolvers();
  class DeferredBlob extends Blob {
    arrayBuffer() {
      return outerRead.promise;
    }
  }
  class InvalidBlob extends Blob {
    arrayBuffer() {
      invalidRead.resolve();
      return Promise.resolve(new Uint8Array([0]).buffer);
    }
  }
  const outer = glyph.fontFace(new DeferredBlob([], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
  const nested = glyph.fontFace(new InvalidBlob([], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
  const unhandled = [];
  const observeUnhandled = (error) => unhandled.push(error);
  process.on('unhandledRejection', observeUnhandled);
  const tree = () =>
    createElement(
      GlyphProvider,
      { handle: r3fHandle, fallback: null },
      createElement(Text, { font: outer.bitmap }, 'outer ', createElement(Text, { font: nested.bitmap }, 'nested')),
    );
  let renderer;
  try {
    renderer = await create(tree());
    await invalidRead.promise;
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(unhandled, [], 'speculative nested loads must always observe their rejection');

    outerRead.resolve(bytesToArrayBuffer(await readFile(fontUrl)));
    await outer.bitmap.load();
  } finally {
    process.off('unhandledRejection', observeUnhandled);
    await renderer?.unmount();
    outer.dispose();
    nested.dispose();
  }
});

test('Text and TextGroup reject untyped object-level handle selection', async () => {
  const { create } = await import('../support/r3f-test-renderer.mjs');
  const fixture = await loadFixture();
  try {
    await assert.rejects(
      () => create(createElement(Text, { font: fixture.font, handle: r3fHandle }, 'invalid')),
      /R3F Text does not accept a handle prop/,
    );
    await assert.rejects(
      () => create(createElement(TextGroup, { handle: r3fHandle })),
      /R3F TextGroup does not accept a handle prop/,
    );
  } finally {
    fixture.dispose();
  }
  assert.equal(r3fHandle.textCount, 0);
});

test('GlyphProvider rejects a handle change instead of rebinding mounted objects', async () => {
  const { create } = await import('../support/r3f-test-renderer.mjs');
  const replacement = glyph.handle('three:react-provider-replacement-test', ThreeConfig);
  const fixture = await loadFixture();
  const child = createElement(Text, { font: fixture.font }, 'stable provider');
  const renderer = await create(createElement(GlyphProvider, { handle: r3fHandle }, child));
  try {
    await assert.rejects(
      () => renderer.update(createElement(GlyphProvider, { handle: replacement }, child)),
      /GlyphProvider handle and fontFaces are immutable/,
    );
  } finally {
    await renderer.unmount();
    fixture.dispose();
    replacement.dispose();
  }
  assert.equal(r3fHandle.textCount, 0);
});

test('GlyphProvider string shorthand selects a named root on the built-in default handle', async () => {
  const { create } = await import('../support/r3f-test-renderer.mjs');
  const fixture = await loadFixture();
  const renderer = await create(
    createElement(
      GlyphProvider,
      { handle: 'provider-string-root' },
      createElement(Text, { font: fixture.font }, 'named'),
    ),
  );
  try {
    const scene = renderer.scene.instance;
    scene.updateMatrixWorld(true);
    assert.ok(scene.children.some(({ name }) => name === '@pmndrs/glyph:provider-string-root'));
  } finally {
    await renderer.unmount();
    fixture.dispose();
  }
});

test('preload, StrictMode consumers, clear, and remount share one font resource lifecycle', async () => {
  const { create, waitFor } = await import('../support/r3f-test-renderer.mjs');
  const input = new Blob([await readFile(fontUrl)], { type: 'model/gltf-binary' });
  const options = { strikes: [16] };
  const observed = new Map();
  const createdFaces = captureCreatedFontFaces();
  let renderer;
  let remounted;
  try {
    const preload = useBitmap.preload(input, options);
    assert.equal(
      useFont.preload(input, { format: bitmap(options) }),
      preload,
      'the convenience and generic APIs share one pending operation',
    );
    await preload;
    assert.equal(useBitmap.preload(input, options), preload, 'the fulfilled preload remains stable');

    renderer = await create(bitmapFontTree(input, options, observed, ['first', 'second']));
    await waitFor(() => observed.size === 2 && observed.get('first') !== observed.get('second'));
    const first = observed.get('first');
    const second = observed.get('second');
    const firstFace = createdFaces.faces[0];
    assert.ok(first !== undefined && second !== undefined && firstFace !== undefined);
    assert.equal(createdFaces.faces.length, 1, 'preload, render retries, and StrictMode share one declaration');

    await renderer.update(bitmapFontTree(input, options, observed, ['second']));
    await waitFor(() => first.disposed && observed.get('second') === second);
    assert.equal(second.disposed, false, 'removing one consumer leaves its sibling lease live');

    useBitmap.clear(input, options);
    await Promise.resolve();
    assert.equal(second.disposed, false, 'clear releases the Suspense owner, not a mounted lease');
    assert.equal(firstFace.disposed, false, 'the mounted lease retains its source declaration');

    await renderer.unmount();
    renderer = undefined;
    await Promise.resolve();
    assert.equal(observed.size, 0);
    assert.equal(second.disposed, true, 'the final hook unmount releases its immutable Font lease');
    assert.equal(firstFace.disposed, true, 'the final owner release disposes the first declaration');

    const retry = useBitmap.preload(input, options);
    assert.notEqual(retry, preload, 'clear evicts the fulfilled operation');
    await retry;
    remounted = await create(bitmapFontTree(input, options, observed, ['retry']));
    await waitFor(() => observed.has('retry'));
    assert.equal(createdFaces.faces.length, 2, 'retry creates exactly one new declaration');
    await remounted.unmount();
    remounted = undefined;
    useFont.clear(input, { format: bitmap(options) });
    await Promise.resolve();
    assert.equal(observed.size, 0);
    assert.equal(createdFaces.faces[1]?.disposed, true);
  } finally {
    if (renderer !== undefined) await renderer.unmount();
    if (remounted !== undefined) await remounted.unmount();
    useBitmap.clear(input, options);
    createdFaces.restore();
  }
});

test('a component keeps the font of its hook when it renders after its handle was disposed', async () => {
  const { act, create } = await import('../support/r3f-test-renderer.mjs');
  const handle = glyph.handle('three:react-hook-disposed-handle', ThreeConfig);
  const source = new Blob([await readFile(fontUrl)], { type: 'model/gltf-binary' });
  await useBitmap.preload(source, { strikes: [16] });
  const fonts = [];
  let render;
  function Consumer() {
    const [, setCount] = useState(0);
    useLayoutEffect(() => void (render = setCount), [setCount]);
    fonts.push(useBitmap(source, { strikes: [16] }));
    return null;
  }
  const renderer = await create(
    createElement(GlyphProvider, { handle }, createElement(Suspense, { fallback: null }, createElement(Consumer))),
    { frameloop: 'never' },
  );
  const mounted = fonts.at(-1);
  handle.dispose();
  await act(async () => render(1));
  assert.ok(mounted !== undefined && fonts.at(-1) === mounted);
  await renderer.unmount();
});

test('a rejected hook resource stays stable for the error boundary and a later preload can retry', async () => {
  const { create } = await import('../support/r3f-test-renderer.mjs');
  const input = new Blob([new Uint8Array([0])], { type: 'model/gltf-binary' });
  const config = { format: bitmap({ strikes: [16] }) };
  const createdFaces = captureCreatedFontFaces();
  try {
    const failed = useFont.preload(input, config);
    assert.equal(useFont.preload(input, config), failed, 'concurrent callers share the failing operation');
    const rejection = await failed.then(
      () => assert.fail('the invalid font preload must reject'),
      (error) => error,
    );
    assert.equal(
      createdFaces.faces[0].disposed,
      true,
      'a cached rejection must not retain its failed core declaration',
    );
    let boundaryError;
    const renderer = await create(
      createElement(
        GlyphProvider,
        { fallback: null, errorFallback: (error) => void (boundaryError = error) },
        createElement(RejectedHookFont, { input, config }),
      ),
    );
    assert.equal(
      boundaryError,
      rejection,
      'the stable cached rejection must surface synchronously after its FontFace is released',
    );
    await renderer.unmount();
    const retry = useFont.preload(input, config);
    assert.notEqual(retry, failed, 'a later explicit preload replaces the settled rejected operation');
    await assert.rejects(retry);
    assert.equal(createdFaces.faces.length, 2, 'retry must create exactly one fresh declaration');
    assert.equal(createdFaces.faces[1].disposed, true, 'the retry rejection must also release its declaration');
    useFont.clear(input, config);
  } finally {
    createdFaces.restore();
  }
});

test('a GlyphProvider error fallback retries children only when its caller dismisses it', async () => {
  const { create } = await import('../support/r3f-test-renderer.mjs');
  let broken = true;
  let rendered = false;
  let dismiss;
  const failure = new GlyphFontError('test-retry', 'retryable test failure');

  function RecoverableChild() {
    if (broken) throw failure;
    rendered = true;
    return null;
  }

  const tree = () =>
    createElement(
      GlyphProvider,
      {
        handle: r3fHandle,
        errorFallback: (error, retry) => {
          assert.equal(error, failure);
          dismiss = retry;
          return null;
        },
      },
      createElement(RecoverableChild),
    );

  const renderer = await create(tree());
  try {
    assert.equal(rendered, false);
    assert.equal(typeof dismiss, 'function');
    broken = false;
    dismiss();
    await renderer.update(tree());
    assert.equal(rendered, true, 'dismiss must retry the repaired child tree');
  } finally {
    await renderer.unmount();
  }
});

function bitmapFontTree(input, options, observed, names) {
  return createElement(
    StrictMode,
    null,
    createElement(
      Suspense,
      { fallback: null },
      names.map((name) => createElement(BitmapFontText, { input, key: name, name, observed, options })),
    ),
  );
}

function BitmapFontText({ input, name, observed, options }) {
  const font = useBitmap(input, options);
  useLayoutEffect(() => {
    observed.set(name, font);
    return () => {
      if (observed.get(name) === font) observed.delete(name);
    };
  }, [font, name, observed]);
  return createElement(Text, { font, name }, name);
}

function RejectedHookFont({ input, config }) {
  useFont(input, config);
  return null;
}

function bytesToArrayBuffer(value) {
  return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
}

function captureCreatedFontFaces() {
  const fontFace = glyph.fontFace;
  const faces = [];
  glyph.fontFace = function capturedFontFace(...args) {
    const face = Reflect.apply(fontFace, glyph, args);
    faces.push(face);
    return face;
  };
  return {
    faces,
    restore() {
      glyph.fontFace = fontFace;
    },
  };
}
