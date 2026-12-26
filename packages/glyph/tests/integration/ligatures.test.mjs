// A font joins letters and signs only where a style says `ligatures: 'normal'`; a span inherits that apart from
// `features`. The joins Arabic needs stay without it.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { bitmap, glyph, msdf, span, TextStyle, txt } from '@pmndrs/glyph';
import { bakeFont } from '@pmndrs/glyph/bake';
import { bitmapBaker } from '@pmndrs/glyph/bakers/bitmap';
import { Pixi3DConfig } from '@pmndrs/glyph/pixi3d';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';
import { recordingHost } from '../support/typegpu-recording-host.mjs';

const off = ['liga', 'clig', 'calt'].map((tag) => ({ tag, value: 0 }));
const on = off.map(({ tag }) => ({ tag }));
const kernOff = [{ tag: 'kern', value: 0 }];
const normal = { ligatures: 'normal' };
const none = { ligatures: 'none' };

const fixture = (name) =>
  new URL(`../../../../benches/fixtures/rendering/${name}-bitmap-16-32.font.glb`, import.meta.url);

async function page(t, url = fixture('source-serif-4')) {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
  t.after(() => font.dispose());
  const text = (value, style, properties) => {
    const node = three.createText({ font, text: value, style: [{ fontSize: 16 }, style], ...properties });
    t.after(() => node.dispose());
    return node;
  };
  return { text, glyphs: (...of) => [...text(...of).glyphs().glyphIds] };
}

/** Everything a caller reads of where the glyphs stand. */
const placed = (node) => {
  const view = node.glyphs();
  return [view.glyphIds, view.clusters, view.x, view.y, view.lineTextStarts, view.lineAdvances].map((row) => [...row]);
};

test('a font joins letters only where a style asks for it', async (t) => {
  const { glyphs } = await page(t);
  const [parted, joined] = [glyphs('fi', { features: off }), glyphs('fi', { features: on })];
  assert.deepEqual([joined.length, parted.length], [1, 2]);
  assert.deepEqual(glyphs('fi'), parted);
  assert.deepEqual(glyphs('fi', none), parted);
  assert.deepEqual(glyphs('fi', normal), joined);
  assert.deepEqual(glyphs('fi', [normal, none]), parted);
  assert.deepEqual(glyphs('fi', [none, kernOff, normal]), joined);
  assert.throws(() => TextStyle.create({ code: { ligatures: 'off' } }), /ligatures/);
});

test('the default is off in the PixiJS and TypeGPU hosts too', async (t) => {
  await glyph.init();
  const url = new URL('../../../../benches/fixtures/rendering/source-serif-4-mtsdf.font.glb', import.meta.url);
  const font = glyph.fontFace(new Blob([await readFile(url)]), { format: msdf });
  await font.load();
  t.after(() => font.dispose());
  for (const [name, config] of [
    ['pixi3d', Pixi3DConfig],
    ['typegpu', recordingHost().config],
  ]) {
    const handle = glyph.handle(`ligatures:${name}`, config);
    const count = (style) => {
      const node = handle.createText({ font, text: 'fi', style: { fontSize: 16, ...style } });
      t.after(() => node.dispose());
      return node.glyphs().glyphIds.length;
    };
    assert.deepEqual([count({}), count(none), count(normal)], [2, 2, 1], name);
  }
});

test('spans inherit the setting and the features apart from each other', async (t) => {
  const { glyphs, text } = await page(t);
  const [parted, joined] = [glyphs('fi'), glyphs('fi', normal)];
  const three = (outer, middle, inner) => glyphs(txt`fi${span(middle)`fi${span(inner)`fi`}fi`}fi`, outer);
  const row = (...places) => places.flatMap((place) => (place ? joined : parted));
  assert.deepEqual(three(normal, none, normal), row(1, 0, 1, 0, 1));
  assert.deepEqual(three(none, normal, none), row(0, 1, 0, 1, 0));
  assert.deepEqual(three(normal, { features: kernOff }, { color: '#ff0000' }), row(1, 1, 1, 1, 1));
  assert.deepEqual(three({}, normal, { features: kernOff }), row(0, 1, 1, 1, 0));

  // The other way around: the features around a span stay when it only sets `ligatures`.
  const width = (value, style) => text(value, style).glyphs().lineAdvances[0];
  const kerned = width('AVAV', {});
  const loose = width('AVAV', { features: kernOff });
  assert.ok(loose - kerned > 1);
  assert.equal(width(txt`${span(normal)`AVAV`}`, { features: kernOff }), loose);
});

test('a feature named in a style wins over the setting, in its range', async (t) => {
  const { glyphs } = await page(t);
  const [parted, joined, space] = [glyphs('fi'), glyphs('fi', normal), glyphs(' ')];
  const second = (value) => ({ features: [{ tag: 'liga', value, start: 3, end: 5 }] });
  assert.deepEqual(glyphs('fi', { features: [{ tag: 'liga' }] }), joined);
  assert.deepEqual(glyphs('fi', { ...normal, features: [{ tag: 'liga', value: 0 }] }), parted);
  assert.deepEqual(glyphs('fi fi', second(1)), [...parted, ...space, ...joined]);
  assert.deepEqual(glyphs('fi fi', { ...normal, ...second(0) }), [...joined, ...space, ...parted]);
});

test('Arabic keeps its joins without the setting, and Latin letters beside it do not join', async (t) => {
  const { glyphs } = await page(t, fixture('amiri'));
  const arabic = 'السلام لا الله لمحة';
  assert.deepEqual(glyphs(arabic), glyphs(arabic, normal));
  // Latin letters inside the Arabic paragraph: three glyphs, or one `ffi`.
  assert.equal(glyphs('لا ffi لا').length - glyphs('لا ffi لا', normal).length, 2);
});

// `hb-subset --unicodes=20,627,644,647 --layout-features='*' --layout-scripts='*'` of Noto Naskh Arabic 1.08, which draws
// the word for God with a ligature in `liga`, not in `rlig`. HarfBuzz 15.2.0 gives glyph 14 for its three letters.
test('Arabic keeps a join its font has in liga, unless a style names liga', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-ligatures-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = fileURLToPath(new URL('../../rust/shaper/tests/fonts/NotoNaskhArabic-Allah.ttf', import.meta.url));
  const output = join(root, 'naskh.font.glb');
  await bakeFont({
    input,
    output,
    font: { fontFaceIndex: 0 },
    rasters: [{ baker: bitmapBaker, packaging: { artifact: 'embedded' }, options: { strikes: [16, 32] } }],
  });
  const { glyphs, text } = await page(t, output);
  const parted = [9, 8, 7];
  const liga = (value, range) => ({ features: [{ tag: 'liga', value, ...range }] });
  for (const style of [{}, none, normal]) {
    assert.deepEqual(glyphs('لله', style), [14]);
    assert.deepEqual(glyphs('لله', { ...style, ...liga(0) }), parted);
    // The second word stands to the left of the first.
    assert.deepEqual(glyphs('لله لله', { ...style, ...liga(0, { start: 0, end: 3 }) }).slice(0, 1), [14]);
    assert.deepEqual(glyphs('لله لله', { ...style, ...liga(0, { start: 0, end: 3 }) }).slice(-3), parted);
    // The lines follow the glyph that was drawn: one letter space, and no break inside it.
    const lay = (letterSpacing, size) => {
      const box = { layout: { wrap: 'character' }, constraints: { width: { mode: 'exact', size } } };
      return text('لله', { ...style, letterSpacing }, box).glyphs();
    };
    assert.ok(Math.abs(lay(5, 100).lineAdvances[0] - lay(0, 100).lineAdvances[0] - 5) < 0.01);
    assert.equal(lay(0, 1).lineCount, 1);
  }
});

test('lines follow what was joined', async (t) => {
  const { text } = await page(t);
  const wrapped = (value, style, size, layout) =>
    text(value, style, { layout, constraints: { width: { mode: 'exact', size } } });
  const lay = (value, style, letterSpacing) =>
    wrapped(value, { ...style, letterSpacing }, 200, { wrap: 'character' }).glyphs().lineAdvances[0];
  // One letter space behind a ligature, one behind every letter without it.
  assert.ok(Math.abs(lay('ffi', normal, 5) - lay('ffi', normal, 0) - 5) < 0.01);
  assert.ok(Math.abs(lay('ffi', {}, 5) - lay('ffi', {}, 0) - 15) < 0.01);
  // Character wrap parts `ffi` only where the letters are apart.
  const lines = (style) => wrapped('ffi', style, 8, { wrap: 'character' }).glyphs().lineCount;
  assert.deepEqual([lines(normal), lines({})], [1, 3]);
  // The setting equals the same features turned off by hand, at line edges, before an ellipsis and in a drop cap.
  for (const [size, layout] of [
    [40, { wrap: 'word' }],
    [33, { wrap: 'character' }],
    [47, { wrap: 'none', overflow: 'ellipsis' }],
    [120, { dropCap: { lines: 2 } }],
  ]) {
    const value = 'fifty offices baffle Tffi fjord';
    const [plain, forced] = [{}, { features: off }].map((style) => placed(wrapped(value, style, size, layout)));
    assert.deepEqual(plain, forced, JSON.stringify(layout));
    const [asked, named] = [normal, { features: on }].map((style) => placed(wrapped(value, style, size, layout)));
    assert.deepEqual(asked, named, JSON.stringify(layout));
  }
});

test('operators keep the same line breaks with and without ligatures', async (t) => {
  const { text } = await page(t, fixture('inter'));
  for (const sign of ['!=', '!==', '|>', '++', '->']) {
    for (const style of [{}, normal]) {
      // One pixel too narrow for the last sign: the word goes to the next line whole.
      const size = text(`aaaa b${sign}`, style).glyphs().lineAdvances[0] - 1;
      const view = text(`aaaa b${sign}c`, style, { constraints: { width: { mode: 'exact', size } } }).glyphs();
      assert.deepEqual([...view.lineTextStarts], [0, 5], sign);
    }
  }
});

test('a change of the setting alone equals a new text', async (t) => {
  const { text } = await page(t);
  const properties = { constraints: { width: { mode: 'exact', size: 70 } } };
  const value = 'offices fit five ruffled fjords';
  const fresh = (style) => placed(text(value, style, properties));
  const [apart, together] = [fresh({}), fresh(normal)];
  assert.notDeepEqual(apart, together);
  const node = text(value, {}, properties);
  for (const [style, expected] of [
    [normal, together],
    [none, apart],
    [[none, normal], together],
    [{}, apart],
  ]) {
    node.style = [{ fontSize: 16 }, style];
    assert.deepEqual(placed(node), expected);
  }
});
