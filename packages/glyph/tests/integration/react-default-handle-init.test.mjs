// Deliberately never initializes Glyph up front: the first render suspends on initialization.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createElement, Suspense } from 'react';
import { create, act } from '@react-three/test-renderer/webgpu';
import { bitmap, glyph } from '@pmndrs/glyph';
import { Text as ThreeText } from '@pmndrs/glyph/three';
import { Text } from '@pmndrs/glyph/react';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.self ??= globalThis;
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => undefined;

const fontUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);

test('React: Text that suspended on Glyph initialization resumes through the same use()', async () => {
  assert.equal(glyph.initialized, false, 'this file must start before Glyph is initialized');
  const face = glyph.fontFace(new Blob([await readFile(fontUrl)]), { format: bitmap({ strikes: [16] }) });
  const errors = [];
  const consoleError = console.error;
  console.error = (...values) => errors.push(values.map(String).join(' '));
  let object = null;
  let renderer;
  try {
    renderer = await create(
      createElement(
        Suspense,
        { fallback: null },
        createElement(Text, { font: face, ref: (value) => (object = value) }, 'after initialization'),
      ),
    );
    await act(async () => {
      await glyph.init();
      await face.load();
    });
    assert.ok(object instanceof ThreeText, 'the Text mounted once Glyph initialized');
    assert.deepEqual(errors, [], 'React reported no conditional use() on the resumed render');
  } finally {
    console.error = consoleError;
    await renderer?.unmount();
    face.dispose();
  }
});
