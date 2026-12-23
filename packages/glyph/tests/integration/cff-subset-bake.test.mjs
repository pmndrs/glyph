import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { read as readKtx2 } from 'ktx-parse';

import { bitmap, glyph } from '@pmndrs/glyph';
import { inspectFont } from '@pmndrs/glyph/bake';
import { defineThreeConfig } from '@pmndrs/glyph/three';

import { parseGlb } from '../../dist/font-baker/validator.js';
import { loadFont } from '../../dist/loader.js';
import { runCli } from '../../dist/node/cli.js';

const fixture = (path) => fileURLToPath(new URL(`../../../../benches/fixtures/fonts/${path}`, import.meta.url));
/** Name-keyed CFF, 1,017 glyphs. */
const dancingScript = fixture('dancing-script-3.000/DancingScript-Regular.otf');
/** CID-keyed CFF, 65,535 glyphs in 18 Font DICTs. */
const notoSansCjk = fixture('noto-sans-cjk-2.004/NotoSansCJKjp-Regular.otf');
/** The 155 glyphs HarfBuzz's `hb-subset` 13.0.0 cut from Noto Sans CJK JP for the showcase corpus. */
const notoSansCjkShowcase = fixture('noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf');

async function bake(t, input, argv) {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-cff-subset-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = join(root, 'font.glb');
  const io = captureIo();
  // The tests read the strike pages as stored KTX2.
  const raster = ['--bitmap', '16', '--compression=none'];
  assert.equal(
    await runCli(['bake', '--input', input, '--output', output, ...raster, '--json', ...argv], io.io),
    0,
    io.stderr(),
  );
  return { bytes: new Uint8Array(await readFile(output)), report: JSON.parse(io.stdout()) };
}

/** Loads a Bitmap 16 bake and returns what layout decides for a text, plus each glyph's strike pixels. */
async function load(t, name, bytes) {
  await glyph.init();
  const font = await loadFont({ baked: { bytes } }, bitmap({ strikes: [16] }));
  const handle = glyph.handle(
    `three:integration:cff-subset:${name}`,
    defineThreeConfig({ capacity: { size: 256, policy: 'grow' } }),
  );
  t.after(() => {
    handle.dispose();
    font.dispose();
  });
  const { document, bin } = parseGlb(bytes);
  const view = (index) => {
    const { byteOffset = 0, byteLength } = document.bufferViews[index];
    return bin.subarray(byteOffset, byteOffset + byteLength);
  };
  const strike = document.extensions.PMNDRS_font_bitmap.strikes[0];
  const records = view(strike.recordBufferView);
  const record = new DataView(records.buffer, records.byteOffset, records.byteLength);
  const pages = strike.pages.map((page) => ({
    width: page.width,
    pixels: readKtx2(view(page.variants[0].source.bufferView)).levels[0].levelData,
  }));
  return {
    layout(text) {
      const paragraph = handle.createText({ font, text, style: { fontSize: 16 } });
      t.after(() => paragraph.dispose());
      const glyphs = paragraph.glyphs();
      const measurement = paragraph.measure();
      return {
        glyphIds: [...glyphs.glyphIds],
        placement: {
          width: measurement.width,
          height: measurement.height,
          clusters: [...glyphs.clusters],
          x: [...glyphs.x],
          y: [...glyphs.y],
          advances: [...glyphs.glyphAdvances],
          inkX: [...glyphs.glyphInkX],
          inkY: [...glyphs.glyphInkY],
          inkWidths: [...glyphs.glyphInkWidths],
          inkHeights: [...glyphs.glyphInkHeights],
        },
      };
    },
    /** The glyph's plane bounds and coverage bytes, or `absent` for a glyph the strike has no pixels for. */
    raster(glyphId) {
      const at = glyphId * 20;
      const page = pages[record.getUint16(at + 16, true)];
      if (page === undefined) return 'absent';
      const [left, top, right, bottom] = [8, 10, 12, 14].map((field) => record.getUint16(at + field, true));
      const rows = [];
      for (let y = top; y < bottom; y += 1) {
        rows.push(Buffer.from(page.pixels.subarray(y * page.width + left, y * page.width + right)).toString('hex'));
      }
      return { plane: [0, 2, 4, 6].map((field) => record.getInt16(at + field, true)), rows };
    },
  };
}

/** Shapes and rasters of `text` must not depend on which of the two bakes drew it; only glyph numbers may. */
function assertDrawsAlike(reference, subset, text) {
  const expected = reference.layout(text);
  const actual = subset.layout(text);
  assert.deepEqual(actual.placement, expected.placement, `"${text}" is placed alike`);
  assert.equal(actual.glyphIds.length, expected.glyphIds.length);
  let drawn = 0;
  for (const [index, glyphId] of actual.glyphIds.entries()) {
    const raster = subset.raster(glyphId);
    assert.deepEqual(raster, reference.raster(expected.glyphIds[index]), `glyph ${index} of "${text}"`);
    if (raster !== 'absent') drawn += 1;
  }
  return drawn;
}

test('a Unicode subset of a CFF font packages only the glyphs its code points reach', async (t) => {
  // Before the outline table was subset, the four prepared sources were 75,736, 94,236, 15,981,356 and 15,969,864
  // bytes and kept source glyph IDs, so the ASCII bakes rasterized nearly every glyph of their font: 3,032, 271,172,
  // 22,561,792 and 22,104,016 bytes of artifact. The ceilings leave about a fifth over the measured sizes.
  for (const [name, input, unicodes, glyphCount, preparedCeiling, artifactCeiling] of [
    ['name-keyed, one letter', dancingScript, 'U+0041', 2, 3_200, 3_600],
    ['name-keyed, ASCII', dancingScript, 'U+0020-007E', 112, 39_000, 68_000],
    ['CID-keyed, one kana', notoSansCjk, 'U+3042', 3, 4_700, 4_800],
    ['CID-keyed, ASCII', notoSansCjk, 'U+0020-007E', 129, 21_500, 64_500],
  ]) {
    const { bytes, report } = await bake(t, input, ['--unicodes', unicodes]);
    assert.equal(report.preparation.glyphCount, glyphCount, name);
    assert.equal(report.shared.shaping.extentsBytes, glyphCount * 8, `${name}: one extent per kept glyph`);
    assert.ok(
      report.preparation.preparedBytes <= preparedCeiling,
      `${name}: prepared ${report.preparation.preparedBytes} bytes exceed ${preparedCeiling}`,
    );
    assert.ok(bytes.byteLength <= artifactCeiling, `${name}: artifact ${bytes.byteLength} exceeds ${artifactCeiling}`);
  }
});

test('a CFF subset baked with outlines embeds an outline table for its glyphs only', async (t) => {
  // The whole `CFF ` table is 74,441 bytes for Dancing Script and 15,458,582 for Noto Sans CJK JP.
  for (const [name, input, unicodes, ceiling] of [
    ['name-keyed', dancingScript, 'U+0020-007E', 20_500],
    ['CID-keyed', notoSansCjk, 'U+3042,U+65E5,U+672C,U+8A9E', 3_300],
  ]) {
    const { report } = await bake(t, input, ['--unicodes', unicodes, '--outlines']);
    const outlines = report.shared.outlines.tables.find(({ tag }) => tag === 'CFF ');
    assert.ok(outlines.rawBytes <= ceiling, `${name}: ${outlines.rawBytes} bytes of CFF exceed ${ceiling}`);
  }
});

test('text in a name-keyed CFF subset is placed and rasterized as a bake of the whole font does it', async (t) => {
  const full = await load(t, 'dancing-full', (await bake(t, dancingScript, [])).bytes);
  const subset = await load(t, 'dancing-ascii', (await bake(t, dancingScript, ['--unicodes', 'U+0020-007E'])).bytes);
  let drawn = 0;
  for (let codePoint = 0x20; codePoint <= 0x7e; codePoint += 1) {
    drawn += assertDrawsAlike(full, subset, String.fromCodePoint(codePoint));
  }
  assert.equal(drawn, 94, 'every printable ASCII character but the space has pixels');
  // Kerning, the `fi` and `ffl` ligatures and contextual joining forms, which reach glyphs no code point maps to.
  for (const text of [
    'Wavy Typography, AVATAR To Yo.',
    'office waffle',
    'The quick brown fox jumps over the lazy dog',
  ]) {
    assertDrawsAlike(full, subset, text);
  }
  // A character outside the subset has no glyph: both draw the font's own `.notdef`.
  const missing = subset.layout('é');
  assert.deepEqual(missing.glyphIds, [0]);
  assert.deepEqual(subset.raster(0), full.raster(0));
  assert.notEqual(subset.raster(0), 'absent');
});

test('a CID-keyed CFF subset is placed and rasterized as an hb-subset of the same code points is', async (t) => {
  // A bake of all of Noto Sans CJK JP takes most of a minute, so the reference is HarfBuzz's own subset for the
  // same code points, baked whole: an independent subsetter's outlines for exactly the glyphs this one keeps.
  const { glyphs } = await inspectFont({ input: notoSansCjkShowcase });
  const codePoints = glyphs.map(({ codePoint }) => codePoint);
  const unicodes = codePoints.map((codePoint) => `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`);
  const reference = await bake(t, notoSansCjkShowcase, []);
  const baked = await bake(t, notoSansCjk, ['--unicodes', unicodes.join(',')]);
  assert.equal(baked.report.preparation.glyphCount, reference.report.preparation.glyphCount);
  // hb-subset's file is 38,092 bytes; both prepare with the same name and layout tables.
  assert.ok(
    baked.report.preparation.preparedBytes <= reference.report.preparation.preparedBytes + 2_000,
    `${baked.report.preparation.preparedBytes} bytes against ${reference.report.preparation.preparedBytes}`,
  );
  const hbSubset = await load(t, 'noto-hb-subset', reference.bytes);
  const subset = await load(t, 'noto-subset', baked.bytes);
  let drawn = 0;
  for (const codePoint of codePoints) drawn += assertDrawsAlike(hbSubset, subset, String.fromCodePoint(codePoint));
  assert.equal(drawn, codePoints.length, 'every code point of the corpus has pixels');
  // Glyph for glyph, including the ones only layout features reach: the two subsets number their glyphs alike.
  for (let glyphId = 0; glyphId < baked.report.preparation.glyphCount; glyphId += 1) {
    assert.deepEqual(subset.raster(glyphId), hbSubset.raster(glyphId), `glyph ${glyphId}`);
  }
});

function captureIo() {
  const output = [];
  const errors = [];
  return {
    io: {
      stdout: { write: (value) => output.push(value) },
      stderr: { write: (value) => errors.push(value) },
    },
    stdout: () => output.join(''),
    stderr: () => errors.join(''),
  };
}
