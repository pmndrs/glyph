/** A font stack of FontFace selections, on every renderer's text. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { createFontStack, glyph, GlyphFontError, GlyphInputError, msdf, slug, span, txt } from '@pmndrs/glyph';
import { definePixi3DConfig } from '@pmndrs/glyph/pixi3d';
import { ThreeConfig } from '@pmndrs/glyph/three';

import { immutableFontVariantIdentity } from '../../dist/loaded-font.js';
import { acquireThreeHandleFont } from '../../dist/three/internal/handle-access.js';
import { recordingHost } from '../support/typegpu-recording-host.mjs';

const latinBytes = await readFile(
  new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url),
);
const iconBytes = await readFile(
  new URL('../../../../benches/fixtures/rendering/font-awesome-free-6.7.2-slug.font.glb', import.meta.url),
);
await glyph.init();

/** Each renderer's config, and how its text takes a change. */
const renderers = [
  { name: 'three', config: () => ThreeConfig, update: (text, change) => text.set(change), readsFont: true },
  {
    name: 'pixi3d',
    config: () => definePixi3DConfig(),
    update: (text, change) => text.update(change),
    readsFont: true,
    // The two formats of the stack draw through materials of their own.
    drawn: (text) => assert.ok(text.children.length >= 2, 'the MSDF and Slug glyphs draw as their own meshes'),
  },
  { name: 'typegpu', config: () => recordingHost().config, update: (text, change) => text.update(change) },
];

const columns = (text) => {
  const { glyphCount, glyphIds, glyphFontSlots, x } = text.glyphs();
  return {
    glyphIds: Array.from(glyphIds.subarray(0, glyphCount)),
    glyphFontSlots: Array.from(glyphFontSlots.subarray(0, glyphCount)),
    x: Array.from(x.subarray(0, glyphCount)),
  };
};

for (const { name, config, update, readsFont, drawn } of renderers) {
  test(`${name}: a text takes a font stack of FontFace selections, alone or in a span, and leases their Fonts`, async (t) => {
    const handle = glyph.handle(`contract:face-stack:${name}`, config());
    const hooks = glyph.handle(`contract:face-stack-hooks:${name}`, ThreeConfig);
    const latin = glyph.fontFace(new Blob([latinBytes]), { format: msdf });
    const icons = glyph.fontFace(new Blob([iconBytes], { type: 'model/gltf-binary' }), { format: slug });
    const unloaded = glyph.fontFace(new Blob([latinBytes]), { format: slug });
    const fonts = [];
    t.after(() => {
      for (const font of fonts) font.dispose();
      handle.dispose();
      hooks.dispose();
      for (const face of [latin, icons, unloaded]) face.dispose();
    });
    await Promise.all([latin.load(), icons.load()]);
    fonts.push(acquireThreeHandleFont(hooks, latin), acquireThreeHandleFont(hooks, icons));
    const stack = createFontStack(latin, icons);
    const fromFaces = handle.createText({ font: stack, text: 'Hello \uf0ac' });
    const fromFonts = handle.createText({ font: createFontStack(fonts[0], fonts[1]), text: 'Hello \uf0ac' });
    const fromSpan = handle.createText({ font: latin, text: txt`Hello ${span(icons)`\uf0ac`}` });
    const expected = columns(fromFonts);
    assert.deepEqual(columns(fromFaces), expected);
    assert.deepEqual(columns(fromSpan), expected);
    assert.equal(new Set(expected.glyphFontSlots).size, 2);
    if (readsFont) assert.equal(fromFaces.font, stack, 'a text reads back the font as written');
    glyph.shape();
    drawn?.(fromFaces);

    update(fromFaces, { font: latin });
    assert.notDeepEqual(columns(fromFaces).glyphFontSlots, expected.glyphFontSlots);
    update(fromFaces, { font: stack });
    assert.deepEqual(columns(fromFaces), expected, 'a stack named again is leased again');
    update(fromSpan, { text: 'Hello' });
    update(fromSpan, { text: txt`Hello ${span(createFontStack(icons, latin))`\uf0ac`}` });
    assert.deepEqual(columns(fromSpan), expected);

    const notLoaded = (error) => error instanceof GlyphFontError && error.reason === 'FONT_FACE_FORMAT_NOT_LOADED';
    assert.throws(() => handle.createText({ font: createFontStack(latin, unloaded), text: 'late' }), notLoaded);
    assert.throws(() => update(fromFaces, { font: createFontStack(latin, unloaded) }), notLoaded);
    assert.throws(
      () => update(fromFaces, { font: createFontStack(fonts[0], latin) }),
      (error) => error instanceof GlyphInputError && error.path.join('.') === 'font',
    );
    if (readsFont) assert.equal(fromFaces.font, stack, 'a refused font leaves the text as it was');
    assert.deepEqual(columns(fromFaces), expected);

    // A twin naming the caller's Fonts releases only what the engine held; the face stack holds one lease more.
    const iconLeases = () => immutableFontVariantIdentity(fonts[1]).leases;
    const released = (action) => {
      const before = iconLeases();
      action();
      return before - iconLeases();
    };
    glyph.shape();
    const engine = released(() => update(fromFonts, { font: latin }));
    assert.equal(
      released(() => update(fromFaces, { font: latin })),
      engine + 1,
      'a font change releases the face lease',
    );
    update(fromFaces, { font: stack });
    update(fromFonts, { font: createFontStack(fonts[0], fonts[1]) });
    glyph.shape();
    const disposedEngine = released(() => fromFonts.dispose());
    assert.equal(
      released(() => fromFaces.dispose()),
      disposedEngine + 1,
      'dispose releases the face lease',
    );
    fromSpan.dispose();
    for (const face of [latin, icons]) assert.equal(face.disposed, false, 'a text never disposes the faces it names');
  });
}
