/**
 * The `aGlyphInfo` attribute of `@pmndrs/glyph/pixi3d`: every vertex of a glyph carries the index `glyphs()` reports
 * the glyph at and its pen origin, only for a recipe that declares the attribute on a handle that publishes it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { Mesh3D } from '@pixi/3d';
import { bitmap, glyph, msdf, slug, span, txt } from '@pmndrs/glyph';
import { definePixi3DConfig, Pixi3DTextMaterial } from '@pmndrs/glyph/pixi3d';
import { gunzipSync } from 'node:zlib';

const fixtures = new URL('../../../../benches/fixtures/rendering/', import.meta.url);
/**
 * Amiri shapes Arabic and applies `liga` to Latin f-pairs. Its MSDF artifact is larger than the loader accepts by
 * default, so MSDF runs the left-to-right half of the specimen with Inter.
 */
const SOURCES = {
  bitmap: { raster: bitmap({ strikes: [16] }), main: 'amiri-bitmap-16.font.glb' },
  msdf: { raster: msdf, main: 'inter-mtsdf.font.glb.gz' },
  slug: { raster: slug, main: 'amiri-slug.font.glb.gz' },
};
const ARABIC = 'سلام عليكم';
/** A recipe whose only purpose is to ask for the glyph info. */
const infoBit = {
  name: 'testGlyphInfo',
  attributes: { aGlyphInfo: 'float32x4' },
  interStage: { vGlyphTestInfo: 'vec4<f32>' },
  gpu: { vertex: { end: 'output.vGlyphTestInfo = input.aGlyphInfo;' } },
  gl: { vertex: { end: 'vGlyphTestInfo = aGlyphInfo;' } },
};
async function load(format, name) {
  const source = SOURCES[format];
  const bytes = await readFile(new URL(source[name], fixtures));
  const font = glyph.fontFace(new Blob([source[name].endsWith('.gz') ? gunzipSync(bytes) : bytes]), {
    format: source.raster,
  });
  await font.load();
  return font;
}

/** Every glyph a text's meshes draw as `{ index, x, y }`, from the per-vertex attribute or the native material row. */
function drawnInfo(text) {
  const info = [];
  for (const mesh of text.children.filter((child) => child instanceof Mesh3D)) {
    const attribute = mesh.geometry.attributes.aGlyphInfo;
    if (attribute === undefined) {
      const row = mesh.material.data.glyphRecordInfo;
      assert.ok(row, 'a native record carries the info as its material row');
      info.push({ index: row[2], x: row[0], y: row[1] });
      continue;
    }
    const values = attribute.buffer.data;
    for (let vertex = 0; vertex < values.length / 4; vertex += 4) {
      const corners = [0, 1, 2, 3].map((corner) => [
        ...values.subarray((vertex + corner) * 4, (vertex + corner) * 4 + 4),
      ]);
      for (const corner of corners)
        assert.deepEqual(corner, corners[0], 'a glyph is constant across its four vertices');
      info.push({ index: corners[0][2], x: corners[0][0], y: corners[0][1] });
    }
  }
  return info.toSorted((left, right) => left.index - right.index);
}

/** Holds the drawn info to the inspection: exactly the glyphs with ink, each at its own index and pen origin. */
function assertInfoMatchesInspection(text, where) {
  const layout = text.glyphs();
  const drawn = drawnInfo(text);
  const inked = [];
  for (let index = 0; index < layout.glyphCount; index += 1) {
    if (layout.glyphInkWidths[index] > 0 && layout.glyphInkHeights[index] > 0) inked.push(index);
  }
  assert.deepEqual(
    drawn.map((entry) => entry.index),
    inked,
    `${where}: the drawn indices are the inspection's inked glyphs`,
  );
  for (const entry of drawn) {
    assert.ok(Math.abs(entry.x - layout.x[entry.index]) < 1e-3, `${where}: origin x of glyph ${entry.index}`);
    assert.ok(Math.abs(entry.y + layout.y[entry.index]) < 1e-3, `${where}: origin y of glyph ${entry.index}`);
  }
  return { drawn, layout };
}

for (const format of Object.keys(SOURCES)) {
  test(`${format}: aGlyphInfo carries each glyph's layout index and pen origin`, async () => {
    await glyph.init({ wasm: await readFile(new URL('../../dist/text-shaper.wasm', import.meta.url)) });
    const handle = glyph.handle(`pixi3d:glyph-info:${format}`, definePixi3DConfig({ glyphInfo: true }));
    const main = await load(format, 'main');
    const shapesArabic = SOURCES[format].main.startsWith('amiri');
    const material = () => new Pixi3DTextMaterial({ extraBits: [infoBit] });
    try {
      // Blanks are glyphs of the layout no mesh draws; in Amiri "ffi" is one glyph over three characters.
      const latin = handle.createText({ font: main, material: material(), text: 'To office' });
      // A right-to-left run between two left-to-right ones, over three lines.
      const body = shapesArabic ? ARABIC : 'middle words';
      const mixed = handle.createText({ font: main, material: material(), text: `ab ${body} cd\nsecond\n${body}` });
      // A span of another size is its own placement span and shares the text's one index sequence.
      const fonts = handle.createText({
        font: main,
        material: material(),
        text: txt`ab${span({ fontSize: 40 })`cd`}ef`,
      });
      // One character is a native material row instead of per-vertex attributes.
      const single = handle.createText({ font: main, material: material(), text: 'M' });
      glyph.shape();

      const { drawn: latinDrawn, layout: latinLayout } = assertInfoMatchesInspection(latin, `${format} latin`);
      if (shapesArabic) {
        assert.deepEqual([...latinLayout.clusters], [0, 1, 2, 3, 4, 7, 8]);
        assert.deepEqual(
          latinDrawn.map((entry) => entry.index),
          [0, 1, 3, 4, 5, 6],
        );
      } else {
        assert.equal(latinDrawn.length, 8);
      }

      const { drawn: mixedDrawn, layout: mixedLayout } = assertInfoMatchesInspection(mixed, `${format} mixed`);
      assert.equal(mixedLayout.lineCount, 3);
      const firstLine = mixedDrawn.filter((entry) => entry.index < mixedLayout.lineGlyphCounts[0]);
      // Visual order: indices ascend left to right, through a right-to-left run whose text runs backwards.
      assert.deepEqual(
        firstLine.map((entry) => entry.x),
        firstLine.map((entry) => entry.x).toSorted((left, right) => left - right),
      );
      if (shapesArabic) {
        const arabic = firstLine.filter((entry) => mixedLayout.glyphBidiLevels[entry.index] === 1);
        assert.ok(arabic.length >= 6);
        assert.deepEqual(
          arabic.map((entry) => mixedLayout.clusters[entry.index]),
          arabic.map((entry) => mixedLayout.clusters[entry.index]).toSorted((left, right) => right - left),
        );
      }

      const { drawn: fontsDrawn } = assertInfoMatchesInspection(fonts, `${format} fonts`);
      assert.deepEqual(
        fontsDrawn.map((entry) => entry.index),
        [0, 1, 2, 3, 4, 5],
      );
      assertInfoMatchesInspection(single, `${format} single`);

      // One more blank on the first line moves every later glyph one index on.
      mixed.update({ text: `ab  ${body} cd\nsecond\n${body}` });
      glyph.shape();
      assertInfoMatchesInspection(mixed, `${format} after a blank`);
      for (const text of [latin, mixed, fonts, single]) text.dispose();
    } finally {
      handle.dispose();
      main.dispose();
    }
  });
}

test('a recipe that does not declare aGlyphInfo carries none, and a handle that does not publish it refuses one', async () => {
  await glyph.init({ wasm: await readFile(new URL('../../dist/text-shaper.wasm', import.meta.url)) });
  const font = await load('bitmap', 'main');
  const publishing = glyph.handle('pixi3d:glyph-info:unread', definePixi3DConfig({ glyphInfo: true }));
  const plain = glyph.handle('pixi3d:glyph-info:unpublished', definePixi3DConfig());
  try {
    const unread = publishing.createText({ font, text: 'plain' });
    glyph.shape();
    const mesh = unread.children.find((child) => child instanceof Mesh3D);
    assert.equal(mesh.geometry.attributes.aGlyphInfo, undefined);
    unread.dispose();

    plain.createText({ font, material: new Pixi3DTextMaterial({ extraBits: [infoBit] }), text: 'asks' });
    assert.throws(() => glyph.shape(), /aGlyphInfo.*definePixi3DConfig\(\{ glyphInfo: true \}\)/);
    assert.throws(() => definePixi3DConfig({ glyphInfo: 1 }), /glyphInfo must be a boolean/);
  } finally {
    publishing.dispose();
    plain.dispose();
    font.dispose();
  }
});
