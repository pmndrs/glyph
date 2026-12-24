import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { glyph, bitmap, span, txt } from '@pmndrs/glyph';
import { loadFont } from '../../dist/loader.js';
import { ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { textShaperAbi } from '../../dist/text-shaper-abi.js';
import { assertCommitted } from '../support/three-render.mjs';
import {
  fontUrl,
  amiriFontUrl,
  instrumentedGlyph,
  createThreeTestHandle,
  assertLineGlyphSpans,
  createThreeFontDomain,
  dataUrl,
  assertPublicSemanticLayoutEqual,
} from '../support/three-cases.mjs';
import { loadInterBitmap } from '../support/inter-bitmap-font.mjs';

test('Text.measure answers attached first-frame state without traversing matrices or realizing draws', async (t) => {
  const three = await createThreeTestHandle(t);
  const fontDomain = createThreeFontDomain();
  const font = await fontDomain.loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const first = three.createText({
    font,
    text: 'measure me before the frame',
    constraints: { width: { mode: 'exact', size: 180 } },
  });
  const second = three.createText({ font, text: 'and me too' });
  first.position.set(12, 34, 0);
  second.position.set(56, 78, 0);

  assert.ok(first.measure().glyphCount > 0, 'detached Text measurement needs no matrix or render attachment');
  assert.deepEqual(first.commitState(), { status: 'unbound' });
  group.add(first, second);
  scene.add(group);
  const matricesBefore = [first, second, group, scene].map((object) => Array.from(object.matrix.elements));
  instrumentedGlyph.reset();

  const firstMeasurement = first.measure();
  const secondMeasurement = second.measure();
  assert.ok(firstMeasurement.lineCount > 0);
  assert.ok(secondMeasurement.glyphCount > 0);
  assert.ok(firstMeasurement.inkBounds, 'read-first measurement includes authoritative positioned ink');
  assert.equal(instrumentedGlyph.crossings, 0, 'measurement must not publish a full engine frame');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    2,
    'attachment leaves the detached read current, so only the unread sibling is prepared by its first read; reading its glyph info positions it',
  );
  assert.equal(instrumentedGlyph.prepareBatchCrossings, 0, 'reads prepare one paragraph each, never a batch');
  assert.equal(group.gpuBytes, 0, 'measurement must not realize renderer buffers');
  assert.equal(group.children.length, 2, 'measurement must not add renderer draw objects');
  for (const [index, object] of [first, second, group, scene].entries()) {
    assert.deepEqual(object.matrix.elements, matricesBefore[index], 'measurement must not update local matrices');
  }
  assert.deepEqual(first.commitState(), { status: 'pending' });
  assert.deepEqual(second.commitState(), { status: 'pending' });

  scene.updateMatrixWorld(true);
  assertCommitted(group);
  assert.equal(instrumentedGlyph.crossings, 1, 'the first traversal publishes exactly one full frame');
  assert.deepEqual(
    [instrumentedGlyph.measureCrossings, instrumentedGlyph.prepareBatchCrossings],
    [2, 1],
    'the frame restates both paragraphs in one batch crossing and no read crossing',
  );
  assert.deepEqual(first.measure(), firstMeasurement, 'the requested summary remains current through publication');
  assert.deepEqual(second.measure(), secondMeasurement, 'the sibling summary remains current through publication');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    2,
    'the batch returns the summaries their callers had read, so reading them again costs no crossing',
  );
  assert.equal(first.commitState().status, 'committed');
  assert.equal(second.commitState().status, 'committed');
  assert.equal(first.boundingBox.isEmpty(), false, 'the first positioned publication must install ink bounds');
  assert.ok(first.boundingBox.max.x > first.boundingBox.min.x);
  assert.ok(first.boundingBox.max.y > first.boundingBox.min.y);
  assert.equal(
    instrumentedGlyph.measureCrossings,
    2,
    'the bounds read answers from the summary the first read produced',
  );

  group.dispose();
  first.dispose();
  second.dispose();
  font.dispose();
  fontDomain.dispose();
});

test('Text.readGlyphs demand-reads scalar records only inside one synchronous borrow', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadInterBitmap(t);
  const label = three.createText({ font, text: 'Borrowed glyph records wrap across two lines' });
  label.constraints = { width: { mode: 'exact', size: 140 } };
  instrumentedGlyph.reset();
  let escaped;
  let glyphCount = 0;
  const selected = [];
  const answer = Object.freeze({ answer: 42 });
  const returned = label.readGlyphs((layout) => {
    escaped = layout;
    glyphCount = layout.glyphCount;
    for (const index of [0, glyphCount - 1]) {
      const glyphRecord = layout.glyphAt(index);
      assert.equal(Object.isFrozen(glyphRecord), true);
      selected.push([index, glyphRecord]);
    }
    assert.throws(() => label.set({ text: 'reentrant mutation' }), /cannot be reentered/);
    assert.throws(() => label.measure(), /cannot be reentered/);
    assert.throws(() => glyph.shape(), /cannot be reentered/);
    return answer;
  });

  assert.equal(returned, answer, 'the callback result retains its identity');
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'borrow setup materializes the missing summary once');
  assert.equal(instrumentedGlyph.crossings, 0, 'borrow setup does not publish');
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 2, 'only explicitly selected glyphs cross the Wasm ABI');
  assert.deepEqual(instrumentedGlyph.borrowedGlyphRangeCounts, [1, 1]);
  const owned = label.glyphs();
  assert.equal(
    instrumentedGlyph.borrowedGlyphRangeCalls,
    2 + Math.ceil(glyphCount / textShaperAbi.engine.borrowedGlyphCapacity),
  );
  assert.equal(glyphCount, owned.glyphCount);
  for (const [index, glyphRecord] of selected) {
    assert.equal(glyphRecord.stableId, owned.glyphStableIds[index]);
    assert.equal(glyphRecord.fontHandle, owned.fontHandles[owned.glyphFontSlots[index]]);
    assert.equal(glyphRecord.glyphId, owned.glyphIds[index]);
    assert.equal(glyphRecord.cluster, owned.clusters[index]);
    assert.equal(glyphRecord.bidiLevel, owned.glyphBidiLevels[index]);
    assert.equal(glyphRecord.fontSize, owned.glyphFontSizes[index]);
    assert.equal(glyphRecord.x, owned.x[index]);
    assert.equal(glyphRecord.y, owned.y[index]);
    assert.equal(glyphRecord.advance, owned.glyphAdvances[index]);
    assert.equal(glyphRecord.inkX, owned.glyphInkX[index]);
    assert.equal(glyphRecord.inkY, owned.glyphInkY[index]);
    assert.equal(glyphRecord.inkWidth, owned.glyphInkWidths[index]);
    assert.equal(glyphRecord.inkHeight, owned.glyphInkHeights[index]);
    assert.equal(glyphRecord.flags, owned.glyphFlags[index]);
  }
  assert.equal(label.text, 'Borrowed glyph records wrap across two lines');
  assert.throws(() => escaped.glyphCount, /expired/);
  assert.throws(() => escaped.glyphAt(0), /expired/);
  label.readGlyphs((layout) => {
    assert.notEqual(layout, escaped);
    assert.throws(() => escaped.glyphCount, /expired/, 'a later borrow does not revive an earlier view');
    assert.throws(() => escaped.glyphAt(0), /expired/);
    return layout.glyphCount;
  });

  let thrownView;
  assert.throws(
    () =>
      label.readGlyphs((layout) => {
        thrownView = layout;
        throw new Error('borrow callback failed');
      }),
    /borrow callback failed/,
  );
  assert.throws(() => thrownView.glyphCount, /expired/);
  assert.throws(() => label.readGlyphs(async () => 42), /must answer synchronously/);
  label.text = 'mutation succeeds after borrow release';
  assert.equal(label.measure().glyphCount, 38);

  label.dispose();
});

test('Text.readGlyphs prepares an edit once and later borrows reuse it without a promotion pass', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadInterBitmap(t);
  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const label = three.createText({ font, text: 'Committed glyph records' });
  group.add(label);
  scene.add(group);
  scene.updateMatrixWorld(true);
  glyph.shape();

  instrumentedGlyph.reset();
  const firstGlyphId = label.readGlyphs((layout) => layout.glyphAt(0).glyphId);
  const secondGlyphId = label.readGlyphs((layout) => layout.glyphAt(0).glyphId);
  assert.equal(firstGlyphId, secondGlyphId);
  assert.equal(
    instrumentedGlyph.measureCrossings,
    1,
    'the first borrow materializes a summary that unchanged borrows reuse',
  );
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 2, 'each selected scalar is read from the prepared arena');

  instrumentedGlyph.reset();
  assert.equal(
    label.readGlyphs((layout) => layout.glyphAt(0).glyphId),
    firstGlyphId,
  );
  assert.equal(instrumentedGlyph.measureCrossings, 0, 'unchanged borrows reuse the already materialized summary');
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 1);

  instrumentedGlyph.reset();
  label.text = 'Dirty';
  assert.equal(instrumentedGlyph.measureCrossings, 0, 'the setter only marks the paragraph dirty');
  assert.equal(
    label.readGlyphs((layout) => layout.glyphCount),
    5,
  );
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'the first borrow after an edit prepares the revision once');
  assert.equal(
    label.readGlyphs((layout) => layout.glyphCount),
    5,
  );
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'the second unchanged borrow still does not prepare');
  assert.equal(
    label.readGlyphs((layout) => layout.glyphCount),
    5,
  );
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'all unchanged reads consume one read-owned revision');

  const measurement = label.measure();
  assert.equal(measurement.x, undefined, 'measure does not expose the canonical inspection columns');
  assert.equal(measurement.glyphIds, undefined, 'measure cannot mutate the private glyph cache');
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'measure reuses the summary the borrow produced');
  scene.updateMatrixWorld(true);
  assert.deepEqual(
    [instrumentedGlyph.prepareBatchCrossings, instrumentedGlyph.crossings],
    [0, 1],
    'the frame publishes the revision the borrow prepared without preparing it again',
  );
  assert.equal(label.commitState().status, 'committed');

  label.renderOrder = 7;
  instrumentedGlyph.reset();
  assert.equal(
    label.readGlyphs((layout) => layout.glyphCount),
    5,
  );
  assert.equal(instrumentedGlyph.measureCrossings, 0, 'order-only changes preserve positioned glyph columns');

  group.dispose();
  label.dispose();
});

test('Text.readGlyphs promotes actual dense demand before the next callback and invalidates on successful edits', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadInterBitmap(t);
  const label = three.createText({ font, text: 'Dense borrowed demand' });
  const count = label.measure().glyphCount;
  assert.ok(count > 4);
  instrumentedGlyph.reset();
  for (let read = 0; read < count * 2; read += 1) {
    label.readGlyphs((layout) => {
      assert.equal(layout.glyphCount, count);
      assert.throws(() => layout.glyphAt(-1), RangeError);
      assert.throws(() => layout.outlineAt(count), RangeError);
    });
  }
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 0, 'descriptor and rejected reads create no dense demand');
  let escaped;
  assert.throws(
    () =>
      label.readGlyphs((layout) => {
        escaped = layout;
        layout.glyphAt(0);
        throw new Error('after successful record');
      }),
    /after successful record/,
  );
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 1);
  assert.throws(() => escaped.glyphAt(0), /expired/);
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 1, 'expired reads create no demand');
  const records = label.readGlyphs((layout) => {
    const result = [];
    for (let index = 1; index < count; index += 1) result.push(layout.glyphAt(index));
    return result;
  });
  assert.equal(
    instrumentedGlyph.borrowedGlyphRangeCalls,
    3,
    'a sequential scan crosses for its first record and then for the rest as one range',
  );
  label.readGlyphs((layout) => {
    assert.equal(
      instrumentedGlyph.borrowedGlyphRangeCalls,
      3 + Math.ceil(count / textShaperAbi.engine.borrowedGlyphCapacity),
      'range promotion completes before the next caller callback',
    );
    records.forEach((record, index) => assert.deepEqual(layout.glyphAt(index + 1), record));
    assert.throws(() => label.set({ text: 'inside owned borrow' }), /cannot be reentered/);
  });
  assert.equal(
    instrumentedGlyph.borrowedGlyphRangeCalls,
    3 + Math.ceil(count / textShaperAbi.engine.borrowedGlyphCapacity),
    'owned callbacks cross no record ABI',
  );
  assert.throws(() => label.set({ constraints: { width: { mode: 'exact', size: NaN } } }), {
    name: 'GlyphInputError',
    code: 'invalid-input',
    path: ['constraints'],
  });
  instrumentedGlyph.reset();
  assert.deepEqual(
    label.readGlyphs((layout) => layout.glyphAt(1)),
    records[0],
  );
  assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 0, 'a rejected setter preserves owned columns');
  const copy = label.glyphs();
  copy.glyphIds.fill(0);
  assert.ok(label.readGlyphs((layout) => layout.glyphAt(0).glyphId) > 0, 'caller copies cannot modify owned columns');
  for (const text of ['Sparse edited demand', 'Sparse edited again']) {
    label.text = text;
    instrumentedGlyph.reset();
    label.readGlyphs((layout) => layout.glyphAt(0));
    assert.equal(instrumentedGlyph.borrowedGlyphRangeCalls, 1, 'each successful edit resets dense demand');
  }
  label.dispose();
  assert.throws(() => label.readGlyphs(() => undefined), /disposed/);
});

test('borrowed reads fetch one record in isolation and growing ranges in sequence', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadInterBitmap(t);
  const count = 700;
  const label = three.createText({ font, text: 'x'.repeat(count) });
  const other = three.createText({ font, text: 'other paragraph' });
  try {
    instrumentedGlyph.reset();
    const scanned = label.readGlyphs((layout) => {
      const records = [];
      for (let index = 0; index < layout.glyphCount; index += 1) records.push(layout.glyphAt(index));
      return records;
    });
    assert.deepEqual(
      instrumentedGlyph.borrowedGlyphRangeCounts,
      [1, 32, 128, 512, 27],
      'a full scan crosses a logarithmic number of times',
    );
    const owned = label.glyphs();
    assert.equal(scanned.length, owned.glyphCount);
    scanned.forEach((record, index) => {
      assert.equal(record.stableId, owned.glyphStableIds[index]);
      assert.equal(record.x, owned.x[index]);
      assert.equal(record.advance, owned.glyphAdvances[index]);
    });

    label.constraints = { width: { mode: 'exact', size: 300 } };
    const wrapped = label.glyphs();
    label.constraints = { width: { mode: 'exact', size: 301 } };
    instrumentedGlyph.reset();
    const sparse = label.readGlyphs((layout) => [650, 3, 400, 401, 2].map((index) => layout.glyphAt(index).x));
    assert.deepEqual(
      instrumentedGlyph.borrowedGlyphRangeCounts,
      [1, 1, 1, 32, 1],
      'isolated reads fetch single records; only a read continuing the previous one widens',
    );
    assert.equal(sparse.length, 5);
    assert.equal(wrapped.glyphCount, count);

    label.constraints = { width: { mode: 'exact', size: 302 } };
    const expected = label.glyphs();
    label.constraints = { width: { mode: 'exact', size: 303 } };
    label.constraints = { width: { mode: 'exact', size: 302 } };
    label.readGlyphs((layout) => {
      assert.equal(layout.glyphAt(10).x, expected.x[10]);
      assert.equal(layout.glyphAt(11).x, expected.x[11]);
      // No other engine call can run inside a borrow, so nothing can rewrite the fetched range.
      assert.throws(() => other.readGlyphs((inner) => inner.glyphAt(0)), /cannot be reentered/u);
      assert.equal(layout.glyphAt(12).x, expected.x[12]);
      assert.equal(layout.glyphAt(600).x, expected.x[600]);
    });
    let escaped;
    label.readGlyphs((layout) => {
      layout.glyphAt(0);
      escaped = layout;
    });
    assert.throws(() => escaped.glyphAt(0), /expired/u, 'a fetched range does not outlive its callback');
  } finally {
    label.dispose();
    other.dispose();
  }
});

test('root-owned Text.measure reads its setter preparation before traversal', async (t) => {
  const three = await createThreeTestHandle(t);
  const fontDomain = createThreeFontDomain();
  const font = await fontDomain.loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const label = three.createText({ font, text: 'standalone first-frame measurement' });
  label.position.set(19, 23, 0);
  scene.add(label);
  const matricesBefore = [label, scene].map((object) => Array.from(object.matrix.elements));
  instrumentedGlyph.reset();

  assert.ok(label.measure().glyphCount > 0);
  assert.equal(instrumentedGlyph.crossings, 0);
  assert.equal(
    instrumentedGlyph.measureCrossings,
    2,
    'the first measure materializes the missing summary; its glyph count positions it',
  );
  const inspection = label.glyphs();
  assert.ok(inspection.inkBounds, 'explicit positioned inspection provides pre-frame ink bounds');
  assert.equal(instrumentedGlyph.measureCrossings, 2, 'glyph inspection reuses the materialized summary');
  assert.equal(label.boundingBox.isEmpty(), false);
  assert.equal(instrumentedGlyph.measureCrossings, 2, 'the Three box reuses the positioned inspection');
  assert.equal(label.gpuBytes, 0);
  assert.equal(label.children.length, 0);
  for (const [index, object] of [label, scene].entries()) {
    assert.deepEqual(object.matrix.elements, matricesBefore[index], 'measurement must not update local matrices');
  }
  assert.deepEqual(label.commitState(), { status: 'pending' });

  scene.updateMatrixWorld(true);
  assert.equal(instrumentedGlyph.crossings, 1);
  assert.equal(
    instrumentedGlyph.measureCrossings,
    2,
    'publication consumes the bound preparation instead of repeating it',
  );
  assert.equal(label.commitState().status, 'committed');

  label.dispose();
  font.dispose();
  fontDomain.dispose();
});

test('alternating detached measurements retain one bounded prepared lifecycle', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const amiri = await loadFont({ baked: { bytes: await readFile(amiriFontUrl) } }, bitmap({ strikes: [16] }));
  const first = three.createText({ font, text: 'first detached query' });
  const second = three.createText({ font, text: 'second detached query' });
  const scene = new THREE.Scene();
  scene.add(first, second);
  scene.updateMatrixWorld(true);
  scene.remove(first, second);
  first.style = { ...first.style, fontSize: 17 };
  second.style = { ...second.style, fontSize: 17 };
  instrumentedGlyph.reset();

  const firstMeasurement = first.measure();
  assert.equal(firstMeasurement.glyphCount, 20);
  assert.equal(second.bound, true, 'the sibling keeps its setter-prepared binding');
  assert.equal(second.measure().glyphCount, 21);
  assert.equal(first.bound, true, 'reads retain the first setter-prepared binding');
  const warmedSummaryCrossings = instrumentedGlyph.measureCrossings;
  assert.equal(
    warmedSummaryCrossings,
    4,
    'the first reads materialize one summary and one glyph count for each setter-prepared Text',
  );
  assert.equal(first.measure(), firstMeasurement, 'returning to the first Text must reuse its controller measurement');
  assert.equal(instrumentedGlyph.measureCrossings, 4, 'alternation must not recreate the first paragraph');

  for (let iteration = 0; iteration < 8_193; iteration += 1) {
    const target = iteration % 2 === 0 ? first : second;
    const unrelated = target === first ? second : first;
    assert.equal(target.measure().glyphCount, target === first ? 20 : 21);
    assert.equal(target.bound, true, 'the explicitly measured Text remains bound to its measurement controller');
    assert.equal(unrelated.bound, true, 'an alternating measurement preserves the prepared sibling');
  }

  assert.equal(instrumentedGlyph.crossings, 0, 'measurements must not publish renderer work');
  assert.equal(instrumentedGlyph.measureCrossings, 4, 'cached siblings must not be destroyed and remeasured');

  for (let iteration = 0; iteration < 8_193; iteration += 1) {
    const target = iteration % 2 === 0 ? first : second;
    const unrelated = target === first ? second : first;
    assert.equal(target.glyphs().glyphCount, target === first ? 20 : 21);
    assert.equal(target.bound, true, 'the explicitly inspected Text remains bound to its measurement controller');
    assert.equal(unrelated.bound, true, 'an alternating inspection preserves the prepared sibling');
  }

  assert.equal(instrumentedGlyph.measureCrossings, 4, 'glyph reads reuse each materialized summary');
  assert.equal(instrumentedGlyph.crossings, 0, 'alternation beyond the mutation limit performs no publication');
  assert.equal(three.textCount, 2, 'measurement alternation must preserve both root-owned Text lifetimes');

  first.text = 'first detached query changed';
  assert.equal(first.measure().glyphCount, 28, 'a semantic mutation invalidates the controller measurement');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    warmedSummaryCrossings + 1,
    'the changed paragraph incurs exactly one new preparation, which answers the glyph count its caller reads',
  );
  assert.equal(second.bound, true);

  first.style = { ...first.style, fontSize: 20 };
  assert.equal(first.measure().glyphCount, 28, 'a style mutation invalidates the controller measurement');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    warmedSummaryCrossings + 2,
    'the changed style incurs exactly one new preparation, which answers the glyph count its caller reads',
  );

  const styledMeasurement = first.measure();
  first.font = font;
  assert.equal(first.measure(), styledMeasurement, 'an equal font selection retains the prepared measurement');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    warmedSummaryCrossings + 2,
    'an equal font selection reuses its prepared revision',
  );
  scene.add(first);
  scene.updateMatrixWorld(true);
  assert.equal(instrumentedGlyph.crossings, 1, 'an explicit equal font selection still publishes its accepted update');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    warmedSummaryCrossings + 2,
    'publishing an equal font selection does not prepare layout',
  );
  assert.equal(first.commitState().status, 'committed');

  first.font = amiri;
  assert.ok(first.measure().glyphCount > 0, 'a distinct font selection keeps the paragraph measurable');
  assert.equal(
    instrumentedGlyph.measureCrossings,
    warmedSummaryCrossings + 3,
    'a changed font binding incurs exactly one new preparation, which answers the glyph count its caller reads',
  );

  const coldThree = await createThreeTestHandle(t);
  const cold = coldThree.createText({ font: amiri, text: first.text, style: first.style });
  assertPublicSemanticLayoutEqual(first, cold, 'changed detached font selection matches a cold paragraph');
  cold.dispose();
  coldThree.dispose();
  instrumentedGlyph.reset();

  scene.add(second);
  scene.updateMatrixWorld(true);
  assert.equal(instrumentedGlyph.crossings, 1, 'later attachment publishes both Texts in one frame');
  assert.equal(first.bound, true);
  assert.equal(second.bound, true);
  assert.equal(first.commitState().status, 'committed');
  assert.equal(second.commitState().status, 'committed');
  assert.equal(second.measure().glyphCount, 21, 'restored detached preparation settles with its own measurement');

  first.dispose();
  second.dispose();
  font.dispose();
  amiri.dispose();
});

test('a publication that requests the measurement view reports line glyph spans', async (t) => {
  // `GlyphShapeOptions.semanticViews` is the integrator's request; the built-in Three root asks for none and
  // measures on demand, so a root that asks for the summary with its publication is the path under test.
  const three = await createThreeTestHandle(t, {
    ...ThreeConfig,
    root: {
      create(context) {
        return ThreeConfig.root.create({
          ...context,
          create(extension, options) {
            const prepare = options.shape?.prepare;
            return context.create(extension, {
              ...options,
              shape: {
                ...options.shape,
                prepare() {
                  const prepared = prepare?.();
                  return prepared === false || prepared === undefined ? prepared : { semanticViews: 'measurement' };
                },
              },
            });
          },
        });
      },
    },
  });
  const font = await loadFont({ baked: dataUrl(await readFile(fontUrl)) }, bitmap({ strikes: [16] }));
  t.after(() => font.dispose());
  const layout = { wrap: 'word' };
  const wide = { width: { mode: 'exact', size: 160 } };
  const narrow = { width: { mode: 'exact', size: 90 } };
  const first = 'alpha beta gamma delta\n\nepsilon zeta eta theta\niota kappa';
  const edited = 'alpha beta gamma delta\n\nepsilon zeta and more eta theta\niota kappa';
  const siblingText = 'a second paragraph in the same group';
  const cold = await createThreeTestHandle(t);
  const coldSpans = (text, constraints) => {
    const reference = cold.createText({ font, text, constraints, layout });
    try {
      return reference.glyphs();
    } finally {
      reference.dispose();
    }
  };

  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const published = three.createText({ font, text: first, constraints: wide, layout });
  const sibling = three.createText({ font, text: siblingText, constraints: narrow, layout });
  t.after(() => {
    published.dispose();
    sibling.dispose();
    group.dispose();
  });
  group.add(published, sibling);
  scene.add(group);
  scene.updateMatrixWorld(true);
  assertCommitted(group);
  assertLineGlyphSpans(published.measure(), coldSpans(first, wide), 'published measurement');
  assertLineGlyphSpans(sibling.measure(), coldSpans(siblingText, narrow), 'second paragraph of the publication');
  published.set({ text: edited });
  scene.updateMatrixWorld(true);
  assertLineGlyphSpans(published.measure(), coldSpans(edited, wide), 'published measurement after an edit');
  published.set({ constraints: narrow });
  scene.updateMatrixWorld(true);
  assertLineGlyphSpans(published.measure(), coldSpans(edited, narrow), 'published measurement after a width change');
  assertLineGlyphSpans(published.glyphs(), coldSpans(edited, narrow), 'inspection after measured publications');
});

test('measured glyph boxes are the inspected columns, per line and anchor, for attached and detached text', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadInterBitmap(t);
  // Two lines of different metrics, and one cluster that repeats a combining mark.
  const text = txt`Ag y\n${span({ fontSize: 32 })`ij`} e\u0301\u0301\u0301`;
  const near = (actual, expected, context) =>
    assert.ok(Math.abs(actual - expected) < 1e-3, `${context}: ${String(actual)} is not ${String(expected)}`);

  for (const [anchor, fraction] of [
    [{}, [0, 0]],
    [{ x: 'right' }, [-1, 0]],
    [{ y: 'bottom' }, [0, -1]],
  ]) {
    const label = three.createText({ font, text, style: { fontSize: 16 }, constraints: { anchor } });
    const layout = label.glyphs();
    const offset = [fraction[0] * label.measure().width, fraction[1] * label.measure().height];
    const attached = label.measureGlyphs();
    const [copy] = label.split();
    t.after(() => copy.dispose());
    assert.equal(new Set(attached.map((entry) => entry.key)).size, layout.glyphCount, 'every glyph has its own key');
    const seen = new Map();
    for (const { key } of attached) {
      const identity = key.slice(0, key.lastIndexOf(':'));
      assert.equal(
        key,
        `${identity}:${seen.get(identity) ?? 0}`,
        'a key counts only repeats of its own glyph in a cluster',
      );
      seen.set(identity, (seen.get(identity) ?? 0) + 1);
    }
    for (const entries of [attached, copy.measurements]) {
      for (const entry of entries) {
        // A detached copy numbers only the glyphs it draws; keys name the same glyph in both.
        const index = attached.findIndex((candidate) => candidate.key === entry.key);
        const line = layout.lineGlyphStarts.findLastIndex((start) => start <= index);
        const context = `${JSON.stringify(anchor)} glyph ${String(index)}`;
        const x = layout.x[index] + offset[0];
        const y = layout.y[index] + offset[1];
        near(entry.shapedOrigin.x, x, `${context} origin x`);
        near(entry.shapedOrigin.y, -y, `${context} origin y`);
        near(entry.drawnOrigin.x, x, `${context} drawn x`);
        near(entry.drawnOrigin.y, -y, `${context} drawn y`);
        const inkX = layout.glyphInkX[index] + offset[0];
        const inkY = layout.glyphInkY[index] + offset[1];
        near(entry.localInkBounds.min.x, inkX, `${context} ink left`);
        near(entry.localInkBounds.max.x, inkX + layout.glyphInkWidths[index], `${context} ink right`);
        near(entry.localInkBounds.max.y, -inkY, `${context} ink top`);
        near(entry.localInkBounds.min.y, -(inkY + layout.glyphInkHeights[index]), `${context} ink bottom`);
        const { ascent, lineHeight } = layout.lines[line];
        near(entry.localAdvanceBounds.min.x, x, `${context} advance left`);
        near(entry.localAdvanceBounds.max.x, x + layout.glyphAdvances[index], `${context} advance right`);
        near(entry.localAdvanceBounds.max.y, -(y - ascent), `${context} advance top`);
        near(entry.localAdvanceBounds.min.y, -(y - ascent + lineHeight), `${context} advance bottom`);
      }
    }
    label.dispose();
  }
});
