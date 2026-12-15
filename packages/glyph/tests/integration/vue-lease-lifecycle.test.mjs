/** Tres's custom renderer owns Three-object disposal through `remove()`; the Vue adapter must balance every Glyph lease across that, mirror the R3F contract, and survive Tres disposing the whole scene on canvas unmount. */
import { mountTres, nextTick } from '../support/vue-tres-host.mjs';

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';
import { h, shallowRef } from 'vue';

import { bitmap, glyph, msdf } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';

import { GlyphProvider, Text, TextGroup, clearFont, preloadFont, useFont } from '@pmndrs/glyph/vue';
import { clearBitmap, preloadBitmap, useBitmap } from '@pmndrs/glyph/vue/bitmap';

const fontUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const multiFormatFontUrl = new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url);
await glyph.init();
const vueHandle = glyph.handle('three:vue-lease-tests', ThreeConfig);
after(() => vueHandle.dispose());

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

/** Capture the wrapper's exposed Three object through a component ref. */
function capture() {
  const holder = { component: undefined };
  return {
    ref: (component) => {
      holder.component = component ?? holder.component;
    },
    get instance() {
      return holder.component?.instance;
    },
  };
}

/** Resolution of a FontFace load is observed by the adapter one microtask later; flush that and Vue's render queue. */
async function settle() {
  await Promise.resolve();
  await nextTick();
}

test('Text and TextGroup share the built-in default handle without a provider', async () => {
  const fixture = await loadFixture();
  const group = capture();
  const text = capture();
  try {
    const host = await mountTres(() =>
      h(TextGroup, { ref: group.ref }, () => h(Text, { font: fixture.font, ref: text.ref }, () => 'default')),
    );
    assert.ok(group.instance !== undefined, 'the default handle must construct the retained Three group');
    assert.ok(text.instance !== undefined, 'the default handle must construct the retained Three text');
    assert.equal(text.instance.parent, group.instance, 'Tres inserts the Text below its TextGroup');
    assert.equal(text.instance.text, 'default');
    const mountedText = text.instance;
    const mountedGroup = group.instance;
    await host.unmount();
    assert.equal(mountedText.disposed, true);
    assert.equal(mountedGroup.disposed, true);
  } finally {
    fixture.dispose();
  }
});

test('a nested Text flattens into the outer paragraph without a second Three object', async () => {
  const fixture = await loadFixture();
  const text = capture();
  const host = await mountTres(() =>
    h(GlyphProvider, { handle: vueHandle }, () =>
      h(Text, { font: fixture.font, ref: text.ref }, () => [
        'Hello ',
        h(Text, { textStyle: { color: '#ff2f00' } }, () => 'world'),
      ]),
    ),
  );
  try {
    assert.equal(text.instance.text, 'Hello world');
    assert.equal(vueHandle.textCount, 1);
  } finally {
    await host.unmount();
    fixture.dispose();
  }
});

test('Text throws a failed FontFace load to Vue error handling once and does not restart it on re-render', async () => {
  const face = glyph.fontFace(new Blob([new Uint8Array([0])], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
  const width = shallowRef(300);
  const host = await mountTres(() =>
    h(GlyphProvider, { handle: vueHandle }, () =>
      h(
        Text,
        {
          font: face.bitmap,
          constraints: { width: { mode: 'exact', size: width.value } },
        },
        () => 'broken',
      ),
    ),
  );
  try {
    const loadFailure = await face.bitmap.load().then(
      () => assert.fail('the load must fail'),
      (error) => error,
    );
    await settle();
    assert.equal(host.errors.length, 1, 'the adapter throws the failed load once');
    assert.equal(host.errors[0].name, loadFailure.name);
    for (const size of [320, 340, 360]) {
      width.value = size;
      await nextTick();
      await assert.rejects(face.bitmap.load());
      await settle();
    }
    assert.equal(host.errors.length, 1, 'a re-render after a failure must not restart the load or rethrow the error');
    assert.equal(vueHandle.textCount, 0, 'no paragraph constructs for a font that failed to load');
  } finally {
    await host.unmount();
    face.dispose();
  }
});

test('GlyphProvider disposes declarations it creates from source forms', async () => {
  const input = new Blob([await readFile(multiFormatFontUrl)], { type: 'model/gltf-binary' });
  const created = captureCreatedFontFaces();
  const text = capture();
  try {
    const host = await mountTres(() =>
      h(GlyphProvider, { handle: vueHandle, fontFaces: { Inter: { src: input, format: msdf } } }, () =>
        h(Text, { font: 'Inter', ref: text.ref }, () => 'provider source'),
      ),
    );
    assert.equal(created.faces.length, 1);
    const owned = created.faces[0];
    await owned.load();
    await settle();
    assert.ok(text.instance !== undefined);
    assert.equal(owned.disposed, false);
    await host.unmount();
    assert.equal(owned.disposed, true, 'the provider must dispose declarations it creates from source forms');
  } finally {
    created.restore();
  }
});

test('Text and TextGroup reject a handle prop', async () => {
  const fixture = await loadFixture();
  try {
    await assert.rejects(
      mountTres(() => h(Text, { font: fixture.font, handle: vueHandle }, () => 'invalid')),
      /Vue Text does not accept a handle prop/,
    );
    await assert.rejects(
      mountTres(() => h(TextGroup, { handle: vueHandle })),
      /Vue TextGroup does not accept a handle prop/,
    );
  } finally {
    fixture.dispose();
  }
  assert.equal(vueHandle.textCount, 0);
});

test('GlyphProvider rejects a handle change instead of rebinding mounted objects', async () => {
  const replacement = glyph.handle('three:vue-provider-replacement-test', ThreeConfig);
  const fixture = await loadFixture();
  const handle = shallowRef(vueHandle);
  const host = await mountTres(() =>
    h(GlyphProvider, { handle: handle.value }, () => h(Text, { font: fixture.font }, () => 'stable provider')),
  );
  try {
    handle.value = replacement;
    await nextTick();
    assert.equal(host.errors.length, 1);
    assert.match(String(host.errors[0]), /GlyphProvider handle and fontFaces are immutable/);
    assert.equal(vueHandle.textCount, 1, 'the mounted paragraph stays on its original root');
    assert.equal(replacement.textCount, 0);
  } finally {
    await host.unmount();
    fixture.dispose();
    replacement.dispose();
  }
  assert.equal(vueHandle.textCount, 0);
});

test('GlyphProvider selects one terminal named root without rebinding the anonymous root', async () => {
  const fixture = await loadFixture();
  const hud = vueHandle('hud');
  const host = await mountTres(() =>
    h(GlyphProvider, { handle: hud }, () => h(Text, { font: fixture.font }, () => 'named root')),
  );
  try {
    assert.equal(hud.textCount, 1);
    assert.equal(vueHandle.textCount, 0, 'the handle continues to front only its anonymous root');
  } finally {
    await host.unmount();
    fixture.dispose();
  }
  assert.equal(hud.textCount, 0);
});

test('GlyphProvider string shorthand selects a named root on the built-in default handle', async () => {
  const fixture = await loadFixture();
  const host = await mountTres(() =>
    h(GlyphProvider, { handle: 'provider-string-root' }, () => h(Text, { font: fixture.font }, () => 'named')),
  );
  try {
    host.scene.updateMatrixWorld(true);
    assert.ok(host.scene.children.some(({ name }) => name === '@pmndrs/glyph:provider-string-root'));
  } finally {
    await host.unmount();
    fixture.dispose();
  }
});

test('useFont owns a mounted lease that the component scope releases', async () => {
  const input = new Blob([await readFile(fontUrl)], { type: 'model/gltf-binary' });
  const text = capture();
  let ready;
  let fontRef;
  const Consumer = {
    setup() {
      const loaded = useFont(input, { format: bitmap({ strikes: [16] }) });
      ready = loaded.ready;
      fontRef = loaded.font;
      return () =>
        loaded.font.value === undefined ? null : h(Text, { font: loaded.font.value, ref: text.ref }, () => 'hooked');
    },
  };
  const host = await mountTres(() => h(GlyphProvider, { handle: vueHandle }, () => h(Consumer)));
  try {
    assert.equal(fontRef.value, undefined, 'the font is unavailable until the load settles');
    await ready;
    await settle();
    assert.ok(fontRef.value !== undefined);
    assert.equal(fontRef.value.disposed, false);
    assert.ok(text.instance !== undefined);
    assert.equal(vueHandle.textCount, 1);
  } finally {
    await host.unmount();
  }
  assert.equal(vueHandle.textCount, 0);
  assert.equal(fontRef.value?.disposed ?? true, true, 'the mounted lease is released with the component scope');
});

test('preloadFont and the composable share one default-handle resource', async () => {
  const input = new Blob([await readFile(fontUrl)], { type: 'model/gltf-binary' });
  const options = { strikes: [16] };
  const preload = preloadBitmap(input, options);
  assert.equal(preloadBitmap(input, options), preload, 'preload shares one pending operation');
  await preload;
  assert.equal(preloadBitmap(input, options), preload, 'preload keeps the same fulfilled operation');
  let ready;
  let fontRef;
  const Consumer = {
    setup() {
      const loaded = useBitmap(input, options);
      ready = loaded.ready;
      fontRef = loaded.font;
      return () => null;
    },
  };
  const host = await mountTres(() => h(Consumer));
  try {
    await ready;
    await settle();
    const mounted = fontRef.value;
    assert.ok(mounted !== undefined);
    clearBitmap(input, options);
    assert.equal(mounted.disposed, false, 'clear releases the preload owner, not the mounted composable lease');
  } finally {
    await host.unmount();
  }
  assert.equal(fontRef.value?.disposed ?? true, true);
});

test('a rejected preload is shared, releases its declaration, and a later preload retries', async () => {
  const input = new Blob([new Uint8Array([0])], { type: 'model/gltf-binary' });
  const config = { format: bitmap({ strikes: [16] }) };
  const createdFaces = captureCreatedFontFaces();
  try {
    const failed = preloadFont(input, config);
    assert.equal(preloadFont(input, config), failed, 'concurrent callers share the failing operation');
    await assert.rejects(failed);
    assert.equal(createdFaces.faces[0].disposed, true, 'a cached rejection must not retain its failed declaration');
    const retry = preloadFont(input, config);
    assert.notEqual(retry, failed, 'a later explicit preload replaces the settled rejected operation');
    await assert.rejects(retry);
    assert.equal(createdFaces.faces.length, 2, 'retry must create exactly one fresh declaration');
    assert.equal(createdFaces.faces[1].disposed, true, 'the retry rejection must also release its declaration');
    clearFont(input, config);
  } finally {
    createdFaces.restore();
  }
});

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
