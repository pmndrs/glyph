// A summary-only `measure()` answers from flow layout and computes its glyph info (glyph and missing-glyph counts,
// line glyph spans, ink) on first read. These tests hold it to the deferred, never-stale contract: exact before the
// first publication, exact for the text as it was measured after later edits, exact in `onLayout` on the first
// frame, and no growth across many measure and edit cycles.
import { shaperInstanceCount, shaperMemoryPages, trapNextCall } from '../support/wasm-crossings.mjs';

import assert from 'node:assert/strict';
import test from 'node:test';

import { bitmap, glyph } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { createFontCache, timeout } from '../support/text-mutation-lanes.mjs';

const fonts = createFontCache({ inter: { file: 'inter-bitmap-16.font.glb', raster: bitmap({ strikes: [16] }) } });
let nextHandle = 1;

test.after(() => fonts.dispose());

async function createScene(t) {
  const font = await fonts.load('inter');
  const handle = glyph.handle(`three:measure-deferred-glyph-info:${String(nextHandle++)}`, ThreeConfig);
  t.after(() => handle.dispose());
  const scene = new THREE.Scene();
  const add = (properties) => {
    const text = handle.createText({ font, ...properties });
    scene.add(text);
    return text;
  };
  return { add, frame: () => scene.updateMatrixWorld(true) };
}

/** Every field of a summary, glyph info included, as plain data. */
function summaryOf(measurement) {
  return {
    width: measurement.width,
    height: measurement.height,
    contentWidth: measurement.contentWidth,
    lineCount: measurement.lineCount,
    glyphCount: measurement.glyphCount,
    missingGlyphCount: measurement.missingGlyphCount,
    inkBounds: measurement.inkBounds,
    lines: measurement.lines.map((line) => ({
      textStart: line.textStart,
      textEnd: line.textEnd,
      glyphStart: line.glyphStart,
      glyphCount: line.glyphCount,
      advance: line.advance,
      baseline: line.baseline,
      inkBounds: line.inkBounds,
    })),
  };
}

/** The summary a fresh, published text reports for `properties`. */
async function coldSummary(t, properties) {
  const cold = await createScene(t);
  const text = cold.add(properties);
  cold.frame();
  return summaryOf(text.measure());
}

const paragraph = 'The quick brown fox jumps over the lazy dog. '.repeat(16);
const wide = { text: paragraph, constraints: { width: { mode: 'exact', size: 320 } } };

// A trap replaces the engine, which then holds nothing a summary measured. The summary still answers for the text as
// it was measured, whatever the text did after the restart.
for (const after of ['unchanged', 'edited', 'edited and published', 'disposed']) {
  test(`a summary measured before an engine restart answers when the text is ${after}`, { timeout }, async (t) => {
    const edited = { text: `${paragraph}and then some`, constraints: { width: { mode: 'exact', size: 260 } } };
    const expected = await coldSummary(t, wide);
    const expectedEdited = await coldSummary(t, edited);
    const { add, frame } = await createScene(t);
    const text = add({ text: 'mounted', constraints: wide.constraints });
    const sibling = add({ text: 'sibling' });
    frame();
    text.text = wide.text;
    const measurement = text.measure();
    // The sibling's read traps: the engine restarts and every text restates itself.
    sibling.text = 'sibling after';
    const instances = shaperInstanceCount();
    trapNextCall(/engine_measure_paragraph/);
    sibling.measure();
    assert.equal(shaperInstanceCount(), instances + 1, 'the engine instance was replaced');
    if (after !== 'unchanged') text.set(edited);
    if (after === 'edited and published') frame();
    if (after === 'disposed') text.dispose();
    assert.deepEqual(summaryOf(measurement), expected);
    if (after === 'disposed') return;
    frame();
    assert.deepEqual(summaryOf(text.measure()), after === 'unchanged' ? expected : expectedEdited);
    assert.equal(text.commitState().status, 'committed');
  });
}

// Growing the engine's memory detaches every view of it. A read that grows it must leave nothing behind that reads the
// old memory: not a summary taken before, not the next read, not the next frame.
test('reads stay exact when one of them grows the engine memory', { timeout }, async (t) => {
  const large = { text: paragraph.repeat(90), constraints: wide.constraints };
  const expected = await coldSummary(t, wide);
  const { add, frame } = await createScene(t);
  const text = add({ text: 'mounted', constraints: wide.constraints });
  const sibling = add({ text: 'sibling', constraints: wide.constraints });
  frame();
  text.text = wide.text;
  const before = text.measure();
  const pages = shaperMemoryPages();
  sibling.text = large.text;
  const grown = sibling.measure();
  assert.ok(shaperMemoryPages() > pages, 'the read grew the memory');
  assert.deepEqual(summaryOf(before), expected, 'a summary taken before');
  assert.deepEqual(summaryOf(text.measure()), expected, 'the next read');
  assert.equal(grown.lineCount, sibling.measure().lineCount);
  frame();
  assert.equal(text.commitState().status, 'committed');
  assert.deepEqual(summaryOf(text.measure()), expected, 'after the frame');
  assert.deepEqual(summaryOf(grown), summaryOf(sibling.measure()));
});
