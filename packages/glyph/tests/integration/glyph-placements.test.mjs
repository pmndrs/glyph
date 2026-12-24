import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after } from 'node:test';
import * as fc from 'fast-check';

import { bitmap, createFontStack, glyph as glyphRuntime, span, txt } from '@pmndrs/glyph';
import { createGlyphPlacements } from '@pmndrs/glyph/core';
import { defineTextMaterial, defineThreeConfig } from '@pmndrs/glyph/three';
import { loadFont as loadGlyphFont } from '../../dist/loader.js';
import { PlanTransport } from '../../dist/internal/handle-state.js';
import * as THREE from 'three/webgpu';

import { createThreeTestHandle } from '../support/three-handle.mjs';
import { seededRandom } from '../support/text-mutation-lanes.mjs';

const fontUrls = {
  inter: new URL('../../../../benches/fixtures/rendering/inter-bitmap-16-32.font.glb', import.meta.url),
  amiri: new URL('../../../../benches/fixtures/rendering/amiri-bitmap-16-32.font.glb', import.meta.url),
};

const loaded = new Map();

async function loadFont(fixture = 'inter') {
  const existing = loaded.get(fixture);
  if (existing !== undefined) return existing;
  const font = await loadGlyphFont(
    { baked: { bytes: await readFile(fontUrls[fixture]), ownership: 'copy' } },
    bitmap({ strikes: [16, 32] }),
  );
  loaded.set(fixture, font);
  return font;
}

after(() => {
  for (const font of loaded.values()) font.dispose();
});

async function mount(testContext, font, text, properties = {}) {
  const three = await createThreeTestHandle(testContext);
  const scene = new THREE.Scene();
  const group = three.createTextGroup();
  const node = three.createText({ font, style: { fontSize: 16 }, text, ...properties });
  scene.add(group);
  group.add(node);
  scene.updateMatrixWorld(true);
  return { group, node, scene };
}

function unmount({ group, node }) {
  node.dispose();
  group.dispose();
}

const down = (offset) => ({ offset, affinity: 'downstream' });
const up = (offset) => ({ offset, affinity: 'upstream' });

test('caret, hit and range queries resolve grapheme boundaries without exposing a mutable snapshot', async (t) => {
  const mounted = await mount(t, await loadFont(), 'hi there');
  try {
    const line = mounted.node.glyphs().lines[0];
    const start = mounted.node.hitTest({ x: -1_000, y: line.baseline });
    const end = mounted.node.hitTest({ x: 1_000, y: line.baseline });
    assert.deepEqual(start, down(0));
    assert.deepEqual(end, up(mounted.node.text.length), 'no grapheme starts at the end of the text');
    const startCaret = mounted.node.caret(start);
    const endCaret = mounted.node.caret(end);
    assert.equal(startCaret.rect.height, line.lineHeight);
    assert.ok(endCaret.rect.x > startCaret.rect.x);

    assert.deepEqual(mounted.node.rangeRects(3, 3), []);
    const whole = mounted.node.rangeRects(0, mounted.node.text.length);
    assert.equal(whole.length, 1);
    assert.equal(whole[0].height, line.lineHeight);

    const inside = mounted.node.caret(down(3));
    assert.equal(inside.line, 0);
    assert.deepEqual(mounted.node.hitTest({ x: inside.rect.x, y: line.baseline }), down(3));
    assert.throws(
      () => mounted.node.caret(down(mounted.node.text.length + 1)),
      (error) => error.name === 'TextOffsetError' && error.reason === 'out-of-range',
    );
  } finally {
    unmount(mounted);
  }
});

test('an offset inside a grapheme is refused with the boundaries around it', async (t) => {
  const font = await loadFont();
  const astral = await mount(t, font, 'A😀b');
  const combining = await mount(t, font, 'e\u0301x');
  try {
    const refusal = (call) => {
      try {
        call();
      } catch (error) {
        return [error.name, error.reason, error.before, error.after];
      }
      return undefined;
    };
    assert.deepEqual(
      refusal(() => astral.node.caret(down(2))),
      ['TextOffsetError', 'inside-grapheme', 1, 3],
      'an offset inside a surrogate pair is not pinned to the emoji',
    );
    assert.deepEqual(
      refusal(() => combining.node.caret(down(1))),
      ['TextOffsetError', 'inside-grapheme', 0, 2],
      'an offset inside a combining sequence is not pinned to its base',
    );
    for (const [offset, reason] of [
      [-1, 'out-of-range'],
      [0.5, 'not-integer'],
      [astral.node.text.length + 1, 'out-of-range'],
      [Number.NaN, 'not-integer'],
      [Number.POSITIVE_INFINITY, 'not-integer'],
    ]) {
      assert.equal(refusal(() => astral.node.caret(down(offset)))?.[1], reason, String(offset));
    }
    const astralLayout = astral.node.glyphs();
    assert.throws(
      () => createGlyphPlacements(astralLayout, '', astralLayout.x, astralLayout.y, []),
      /paragraph text does not cover/,
      'a public caller cannot pair a real inspection with text shorter than its ranges',
    );
  } finally {
    unmount(astral);
    unmount(combining);
  }
});

function copySnapshot(copy) {
  return {
    glyphs: Array.from({ length: copy.count }, (_, index) => copy.glyphAt(index)),
    measurements: copy.measurements.map(({ anchorPoint, ...measurement }) => ({
      ...measurement,
      center: anchorPoint('center'),
    })),
  };
}

function rendererBytes(scene) {
  const draws = [];
  scene.traverse((object) => {
    if (!object.isMesh) return;
    const attributes = Object.entries(object.geometry.attributes)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, attribute]) => [
        name,
        Buffer.from(attribute.array.buffer, attribute.array.byteOffset, attribute.array.byteLength).toString('hex'),
      ]);
    draws.push({ instanceCount: object.geometry.instanceCount, attributes });
  });
  return draws;
}

test('seeded pending split edits match freshly published Unicode layouts', async (t) => {
  const font = createFontStack(await loadFont(), await loadFont('amiri'));
  const three = await createThreeTestHandle(t);
  const scene = new THREE.Scene();
  const node = three.createText({ font, text: 'seed', style: { fontSize: 16 } });
  scene.add(node);
  const random = seededRandom(0x51a17);
  const fragments = ['office', 'a\u0301', 'سلام', 'ab سلام cd', 'A\nB', 'one two three'];
  try {
    for (let step = 0; step < 32; step += 1) {
      const text = `${fragments[Math.floor(random() * fragments.length)]} ${step}`;
      const properties = {
        style: { fontSize: 12 + Math.floor(random() * 12), color: step % 2 === 0 ? '#ff0000' : '#0000ff' },
        constraints: { width: { mode: 'exact', size: 35 + Math.floor(random() * 100) } },
        layout: { wrap: 'word', align: step % 2 === 0 ? 'start' : 'center' },
      };
      node.set({ text, ...properties });
      const [pending, decorations] = node.split();
      assert.equal(node.commitState().status, 'pending', `step ${step} must not publish the source`);
      const fresh = await mount(t, font, text, properties);
      let published;
      let publishedDecorations;
      try {
        [published, publishedDecorations] = fresh.node.split();
        assert.deepEqual(copySnapshot(pending), copySnapshot(published), `seeded edit ${step}: ${text}`);
        scene.updateMatrixWorld(true);
        assert.equal(node.commitState().status, 'committed');
      } finally {
        pending.dispose();
        decorations?.dispose();
        published?.dispose();
        publishedDecorations?.dispose();
        unmount(fresh);
      }
    }
  } finally {
    node.dispose();
  }
});

test('a long text splits after a letter is typed into it', async (t) => {
  const mounted = await mount(t, await loadFont(), 'a'.repeat(10_000));
  try {
    mounted.node.text += 'a';
    const [glyphs, decorations] = mounted.node.split();
    assert.equal(glyphs.count, 10_001);
    glyphs.dispose();
    decorations?.dispose();
  } finally {
    unmount(mounted);
  }
});

const LINES = 4_000;
const underlined = { fontSize: 16, decoration: { underline: true, color: '#38bdf8' } };
// A tagged template of one coloured letter to a line.
const manyLines = () =>
  txt(
    ['', ...Array(LINES).fill('\n')],
    ...Array.from({ length: LINES }, (_, line) => span({ color: line % 2 ? '#ff0000' : '#0000ff' })`a`),
  );

test('a text of thousands of lines is measured, read and split, colours and underlines included', async (t) => {
  const font = await loadFont();
  // Each reads first on a text of its own: the first answer is the one that needs the room.
  const reads = {
    measure: (node) => assert.equal(node.measure().lineCount, LINES + 1),
    readGlyphs: (node) =>
      assert.equal(
        node.readGlyphs((glyphs) => glyphs.glyphCount),
        LINES,
      ),
    rangeRects: (node) => assert.equal(node.rangeRects(0, node.text.length).length, LINES),
    measureGlyphs: (node) => assert.equal(node.measureGlyphs().length, LINES),
    split(node) {
      const [glyphs, decorations] = node.split();
      assert.equal(glyphs.count, LINES);
      const lines = decorations.children.reduce((sum, draw) => sum + (draw.geometry?.instanceCount ?? 0), 0);
      assert.equal(lines, LINES);
      glyphs.dispose();
      decorations.dispose();
    },
  };
  for (const [name, read] of Object.entries(reads)) {
    const mounted = await mount(t, font, 'a', { style: underlined });
    try {
      mounted.node.text = manyLines();
      assert.doesNotThrow(() => read(mounted.node), name);
    } finally {
      unmount(mounted);
    }
  }
});

test('a result over the configured limit is refused with its size, and the text stays usable', async (t) => {
  const config = defineThreeConfig({});
  const { commands } = config;
  const limits = { ...commands.limits, maxOutputBytes: 400_000 };
  const three = await createThreeTestHandle(t, { ...config, commands: { ...commands, limits } });
  const node = three.createText({ font: await loadFont(), text: 'a'.repeat(12_000) });
  const over = /the result needs \d+ bytes; commands\.limits\.maxOutputBytes sets the most/;
  try {
    assert.throws(() => node.split(), over);
    assert.throws(() => {
      node.text = 'a\n'.repeat(8_000);
      node.measure();
    }, over);
    node.text = 'short';
    const [glyphs] = node.split();
    assert.equal(glyphs.count, 5);
    glyphs.dispose();
  } finally {
    node.dispose();
  }
});

test('layout reads answer nothing once the root is disposed', async (t) => {
  const three = await createThreeTestHandle(t);
  const node = three.createText({ font: await loadFont(), text: 'gone' });
  const group = three.createTextGroup();
  const scene = new THREE.Scene();
  scene.add(group);
  group.add(node);
  scene.updateMatrixWorld(true);
  try {
    three.dispose();
    assert.equal(node.measureGlyphs(), undefined);
    assert.throws(() => node.hitTest({ x: 0, y: 0 }));
    assert.throws(() => node.rangeRects(0, 1));
    assert.throws(() => node.split(), /before a layout is available/);
  } finally {
    node.dispose();
    group.dispose();
  }
});

test('queries carry pending sibling lifecycle after renderer rejection without publishing an over-budget batch', async (t) => {
  for (const initiallyPublished of [false, true]) {
    await t.test(initiallyPublished ? 'previously published source' : 'first publication', async (caseContext) => {
      const three = await createThreeTestHandle(
        caseContext,
        defineThreeConfig({ capacity: { size: 6, policy: 'fixed' } }),
      );
      const font = await loadFont();
      const node = three.createText({ font, text: 'ready' });
      const group = three.createTextGroup();
      const scene = new THREE.Scene();
      scene.add(group);
      group.add(node);
      let extra;
      let pending;
      let published;
      try {
        assert.equal(node.measureGlyphs()?.length, 5);
        if (initiallyPublished) scene.updateMatrixWorld(true);
        const failure = new Error('material creation failed');
        group.material = defineTextMaterial(() => {
          throw failure;
        });
        assert.throws(glyphRuntime.shape.bind(glyphRuntime), (error) => error === failure);
        group.material = undefined;
        extra = three.createText({ font, text: 'more' });
        group.add(extra);
        node.constraints = { width: { mode: 'exact', size: 100 } };
        node.computeBoundingBox();
        assert.equal(node.measure().width, 100);
        assert.equal(node.measureGlyphs()?.length, 5);
        pending = node.split();
        assert.equal(pending[0].count, 5);
        assert.equal(node.commitState().status, 'pending', 'queries cannot acknowledge the rejected source');
        assert.notEqual(extra.commitState().status, 'committed', 'the unrelated sibling remains unpublished');
        extra.dispose();
        scene.updateMatrixWorld(true);
        assert.equal(node.commitState().status, 'committed');
        published = node.split();
        assert.deepEqual(copySnapshot(pending[0]), copySnapshot(published[0]));
      } finally {
        pending?.forEach((copy) => copy?.dispose());
        published?.forEach((copy) => copy?.dispose());
        extra?.dispose();
        node.dispose();
        group.dispose();
      }
    });
  }
});

test('warm sibling placements recover after the frame batch prepares but its result is rejected', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont();
  const scene = new THREE.Scene();
  const a = three.createText({ font, style: { fontSize: 16 }, text: 'A ' });
  const b = three.createText({ font, style: { fontSize: 16 }, text: 'B' });
  const cold = await mount(t, font, 'A ', { style: { fontSize: 16 } });
  const coldEdited = await mount(t, font, 'BB', { style: { fontSize: 16 } });
  scene.add(a, b);
  const copies = [];
  const split = (node) => {
    const [copy] = node.split();
    copies.push(copy);
    return copy;
  };
  try {
    scene.updateMatrixWorld(true);
    assert.equal(a.measureGlyphs().length, 2, 'warm the unchanged sibling placement query, including its blank');
    const acceptedRendererBytes = rendererBytes(scene);
    const originalConsume = PlanTransport.prototype.consumeStagedPreparation;
    const preparationFailure = new Error('injected failure after real batch preparation');
    let batches = 0;
    PlanTransport.prototype.consumeStagedPreparation = function (...args) {
      const result = originalConsume.apply(this, args);
      batches += 1;
      if (batches === 1) throw preparationFailure;
      return result;
    };
    try {
      b.set({ text: 'BB' });
      assert.equal(batches, 0, 'the setter does not prepare');
      assert.doesNotThrow(() => scene.updateMatrixWorld(true), 'a traversal defers its failure to the render');
      assert.equal(batches, 1, 'the real batch preparation completed before its result was rejected');
      assert.deepEqual(b.commitState(), { status: 'pending' });
      assert.throws(
        () => {
          scene.onBeforeRender();
          scene.onAfterRender();
        },
        (error) => error === preparationFailure,
        'the render throws the failure',
      );
      assert.equal(b.text, 'BB', 'the failed frame keeps the authored value the setter accepted');
      assert.deepEqual(rendererBytes(scene), acceptedRendererBytes, 'failed preparation cannot change renderer bytes');

      const beforeRecovery = split(a);
      assert.equal(beforeRecovery.count, 1);
      assert.equal(a.glyphs().glyphCount, 2, 'recovery preserves non-drawable blank glyphs');
      assert.deepEqual(rendererBytes(scene), acceptedRendererBytes, 'recovery reads do not publish renderer bytes');
      assert.equal(batches, 1, 'a read restates its own paragraph without a batch');

      b.set({ style: { fontSize: 16, color: '#ff0000' } });
      scene.updateMatrixWorld(true);
      assert.equal(batches, 2, 'the frame after a later setter restates what is still unprepared in one batch');
      assert.equal(a.commitState().status, 'committed');
      assert.equal(b.commitState().status, 'committed');
      assert.deepEqual(copySnapshot(beforeRecovery), copySnapshot(split(a)));
      assert.deepEqual(copySnapshot(split(a)), copySnapshot(split(cold.node)));
      assert.deepEqual(
        copySnapshot(split(b)).measurements,
        copySnapshot(split(coldEdited.node)).measurements,
        'the restated edit has the geometry of a cold layout',
      );
    } finally {
      PlanTransport.prototype.consumeStagedPreparation = originalConsume;
    }
  } finally {
    for (const copy of copies) copy.dispose();
    a.dispose();
    b.dispose();
    unmount(cold);
    unmount(coldEdited);
  }
});

test('measureGlyphs equals measurements built from the full placement snapshot', async (t) => {
  const { measureGlyphPlacements } = await import('../../dist/three/glyph-measurement.js');
  const cases = [
    ['inter', 'office affluent AVATAR\nsecond line, with a wrap that needs room', {}],
    ['inter', 'anchored paragraph that wraps twice', { constraints: { anchor: { x: 'center', y: 'bottom' } } }],
    ['amiri', 'السلام عليكم ورحمة الله abc وبركاته', {}],
    ['inter', '', {}],
  ];
  for (const [fixture, text, properties] of cases) {
    const font = await loadFont(fixture);
    const { node: label, scene } = await mount(t, font, text, {
      layout: { wrap: 'word' },
      ...properties,
      constraints: { width: { mode: 'exact', size: 120 }, ...properties.constraints },
    });
    for (const published of [true, false]) {
      // The second pass reads an edited revision before its publication.
      if (!published && text !== '') label.style = { fontSize: 17 };
      const layout = label.glyphs();
      const measured = label.measureGlyphs();
      assert.ok(measured !== undefined);
      const expected = measureGlyphPlacements(
        createGlyphPlacements(layout, text, layout.x, layout.y, []),
        new Map(),
        layout.anchorOffset,
      );
      assert.equal(measured.length, expected.length);
      const plain = (entry) => {
        const { anchorPoint, ...fields } = entry;
        return {
          ...fields,
          anchors: ['ink', 'advance'].flatMap((bounds) =>
            ['min', 'center', 'max'].map((axis) => anchorPoint({ x: axis, y: axis }, bounds).toArray()),
          ),
        };
      };
      assert.deepEqual(measured.map(plain), expected.map(plain), `${fixture} ${JSON.stringify(text)} ${published}`);
      assert.ok(measured.every((entry) => Object.isFrozen(entry)) && Object.isFrozen(measured));
    }
    assert.equal(scene.children.length > 0, true);
  }
});

/** The union of the boxes, computed apart from the snapshot's own. A run with no glyph has the empty box. */
function enclosing(boxes) {
  if (boxes.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const x = Math.min(...boxes.map((entry) => entry.x));
  const y = Math.min(...boxes.map((entry) => entry.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((entry) => entry.x + entry.width)) - x,
    height: Math.max(...boxes.map((entry) => entry.y + entry.height)) - y,
  };
}

function assertBox(actual, expected, context) {
  for (const key of ['x', 'y', 'width', 'height']) {
    assert.ok(Math.abs(actual[key] - expected[key]) < 1e-3, `${context} ${key}: ${actual[key]} != ${expected[key]}`);
  }
}

const SEPARATORS = [
  ...[0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004],
  ...[0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000],
].map((code) => String.fromCharCode(code));

test('a placement snapshot addresses its glyphs as the words and lines of its text', async (t) => {
  const font = createFontStack(await loadFont(), await loadFont('amiri'));
  const mounted = await mount(t, font, 'x', { layout: { wrap: 'word' } });
  const { node } = mounted;
  const separator = new RegExp(`[${SEPARATORS.join('')}]`, 'u');
  const snapshot = (text, width, moved = 0) => {
    node.set({ text, constraints: width === undefined ? {} : { width: { mode: 'exact', size: width } } });
    const layout = node.glyphs();
    const shift = (values) => values.map((value) => value + moved);
    return createGlyphPlacements(layout, text, shift(layout.x), shift(layout.y), []);
  };
  const wordTexts = (placements, text) => placements.words.map((word) => text.slice(word.textStart, word.textEnd));
  try {
    for (const space of SEPARATORS) {
      const text = `a${space}b`;
      assert.deepEqual(wordTexts(snapshot(text), text), ['a', 'b'], `U+${space.charCodeAt(0).toString(16)} separates`);
    }
    // Zero-width characters are not presentation word boundaries.
    for (const joiner of ['\u200b', '\u2060', '\ufeff']) {
      const text = `a${joiner}b`;
      assert.equal(snapshot(text).words.length, 1, `U+${joiner.charCodeAt(0).toString(16)} does not separate`);
    }

    // The marked letters give one cluster two equal glyphs, and boxes that do not grow left to right.
    const token = fc.constantFrom(
      'a',
      'of',
      'fi',
      'office',
      'e\u0301',
      'q\u0301',
      'q\u0301\u0301',
      'سلام',
      ' ',
      ' ',
      '\u00a0',
      '\n',
      '\t',
    );
    await fc.assert(
      fc.asyncProperty(
        fc.array(token, { maxLength: 14 }),
        fc.option(fc.integer({ min: 12, max: 160 })),
        fc.integer({ min: -40, max: 40 }),
        async (tokens, width, moved) => {
          const text = tokens.join('');
          const placements = snapshot(text, width ?? undefined, moved);
          const { glyphs, words, lines, layout } = placements;
          assert.equal(placements.space, 'paragraph');
          assert.equal(glyphs.length, layout.glyphCount);
          assert.equal(new Set(glyphs.map((glyph) => glyph.key)).size, glyphs.length, 'keys are unique');
          for (const [index, glyph] of glyphs.entries()) {
            const line = lines[glyph.line];
            assert.equal(glyph.index, index);
            assert.equal(line.glyphs[index - line.glyphStart], glyph);
            assert.equal(glyph.word === -1, separator.test(text[glyph.cluster]), `glyph ${index} is in a word`);
            if (glyph.word !== -1) assert.equal(words[glyph.word].glyphs.includes(glyph), true);
            assertBox(
              glyph.bounds,
              {
                x: glyph.shapedX + moved,
                y: glyph.shapedY + moved - line.ascent,
                width: glyph.advance,
                height: line.lineHeight,
              },
              `glyph ${index} bounds`,
            );
            const ink = { x: layout.glyphInkX[index] + moved, y: layout.glyphInkY[index] + moved };
            assertBox(
              glyph.ink,
              { ...ink, width: layout.glyphInkWidths[index], height: layout.glyphInkHeights[index] },
              `glyph ${index} ink`,
            );
          }
          for (const [index, word] of words.entries()) {
            assert.equal(word.index, index);
            assert.equal(word.kind, 'word');
            assert.equal(word.glyphs.length, word.glyphCount);
            assert.equal(new Set(word.glyphs.map((glyph) => glyph.line)).size, 1, 'a word never crosses a line');
            assert.equal(separator.test(text.slice(word.textStart, word.textEnd)), false);
            for (const glyph of word.glyphs) assert.ok(glyph.cluster >= word.textStart && glyph.cluster < word.textEnd);
            const before = glyphs[word.glyphStart - 1];
            assert.ok(before === undefined || before.word === -1 || before.line !== word.glyphs[0].line, 'maximal');
          }
          for (const [index, line] of lines.entries()) {
            const { baseline, ascent, descent, lineHeight } = layout.lines[index];
            assert.deepEqual(
              [line.kind, line.index, line.baseline, line.ascent, line.descent, line.lineHeight],
              ['line', index, baseline, ascent, descent, lineHeight],
            );
          }
          for (const run of [...words, ...lines]) {
            assertBox(
              run.bounds,
              enclosing(run.glyphs.map((glyph) => glyph.bounds)),
              `${run.kind} ${run.index} bounds`,
            );
            assertBox(run.ink, enclosing(run.glyphs.map((glyph) => glyph.ink)), `${run.kind} ${run.index} ink`);
          }
          // Unwrapped left-to-right text reads its words straight out of the source.
          if (width === null && !text.includes('سلام')) {
            assert.deepEqual(wordTexts(placements, text), text.split(separator).filter(Boolean));
          }
        },
      ),
      {
        seed: 0x574f_5244,
        numRuns: 120,
        examples: [
          [['a', '\n', '\n', 'of'], null, 7],
          [['q\u0301\u0301', 'q\u0301'], null, 0],
          [[], null, 0],
        ],
      },
    );

    // Text that covers every glyph but not the trailing break of the lines is still the wrong text.
    node.set({ text: 'a\n', constraints: {} });
    const broken = node.glyphs();
    assert.throws(() => createGlyphPlacements(broken, 'a', broken.x, broken.y, []), /inspected line ranges/);

    const { layout } = snapshot('office');
    assert.throws(
      () => createGlyphPlacements(layout, 'office', layout.x.slice(1), layout.y, []),
      /drawn glyph origins/,
    );
    assert.throws(
      () => createGlyphPlacements(layout, 'office', layout.x, layout.y.slice(1), []),
      /drawn glyph origins/,
    );
  } finally {
    unmount(mounted);
  }
});
