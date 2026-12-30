import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createFontStack, txt, bitmap, slug } from '@pmndrs/glyph';
import { loadFont } from '../../dist/loader.js';
import { span as textSpan } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { assertCommitted } from '../support/three-render.mjs';
import {
  fontUrl,
  amiriFontUrl,
  interSlugFontUrl,
  instrumentedGlyph,
  createThreeTestHandle,
  rootDraws,
} from '../support/three-cases.mjs';

test('public 2D flow accepts keyed polygons and composes around multiple exclusions', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  t.after(() => font.dispose());
  instrumentedGlyph.reset();
  const text = three.createText({
    font,
    text: 'iiiiiiiiiiiiiiiiiiii',
    layout: { wrap: 'word', dropCap: { lines: 3, marginInline: 4 } },
    constraints: {
      width: { mode: 'exact', size: 120 },
      height: { mode: 'exact', size: 80 },
    },
    flow: {
      regions: [
        {
          key: 'body',
          shape: {
            kind: 'polygon',
            vertices: [
              [0, 0],
              [120, 0],
              [120, 80],
              [0, 80],
            ],
          },
          exclusions: [
            { key: 'first', shape: { kind: 'rectangle', bounds: [24 + 2 ** -30, 0, 34, 80] } },
            { key: 'second', shape: { kind: 'rectangle', bounds: [64, 0, 74, 80] } },
          ],
        },
      ],
    },
  });
  t.after(() => text.dispose());

  assert.deepEqual(
    [instrumentedGlyph.measureCrossings, instrumentedGlyph.prepareBatchCrossings, instrumentedGlyph.crossings],
    [0, 0, 0],
    'construction validates the flow configuration without entering the engine',
  );
  const layout = text.glyphs();
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'the first read prepares the paragraph in one crossing');
  assert.deepEqual(text.glyphs(), layout, 'a second read of the prepared paragraph answers the same columns');
  assert.equal(instrumentedGlyph.measureCrossings, 1, 'a second read replays no flow configuration');
  assert.equal(layout.lineCount, 1, 'the three disjoint slots remain one logical line');
  const inlineJumps = [...layout.x]
    .slice(1)
    .map((x, index) => x - layout.x[index])
    .filter((advance) => advance > 8);
  assert.equal(inlineJumps.length, 2, 'the exclusions introduce two cross-slot x jumps');
  assert.ok(Object.isFrozen(text.flow));
  assert.ok(Object.isFrozen(text.flow.regions[0].shape.vertices));
  assert.equal(
    text.flow.regions[0].exclusions[0].shape.bounds[0],
    24,
    'public flow coordinates normalize to their exact f32 wire value before revision comparison',
  );

  assert.throws(() => {
    text.flow = {
      regions: [
        { key: 'duplicate', shape: { kind: 'rectangle', bounds: [0, 0, 20, 20] } },
        { key: 'duplicate', shape: { kind: 'rectangle', bounds: [20, 0, 40, 20] } },
      ],
    };
  }, /region key "duplicate" is duplicated/);
  assert.throws(() => {
    text.flow = {
      regions: [
        {
          key: 'crossed',
          shape: {
            kind: 'polygon',
            vertices: [
              [0, 0],
              [20, 20],
              [0, 20],
              [20, 0],
            ],
          },
        },
      ],
    };
  }, /nonzero finite area|must not self-intersect/);
});

test('moving multiple exclusions matches cold LTR, RTL, and mixed-direction flow', async (t) => {
  const three = await createThreeTestHandle(t);
  const [inter, amiri] = await Promise.all([
    loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] })),
    loadFont({ baked: { bytes: await readFile(amiriFontUrl) } }, bitmap({ strikes: [16] })),
  ]);
  const mixed = createFontStack(inter, amiri);
  const mixedWord = 'النصPMNDRS2026العربي';
  t.after(() => {
    inter.dispose();
    amiri.dispose();
  });
  const flowAt = (moved) => ({
    regions: [
      {
        key: 'body',
        shape: { kind: 'rectangle', bounds: [0, 0, 220, 400] },
        exclusions: [
          {
            key: 'upper',
            shape: { kind: 'rectangle', bounds: moved ? [46, 20, 104, 80] : [18, 20, 76, 80] },
          },
          {
            key: 'lower',
            shape: {
              kind: 'polygon',
              vertices: moved
                ? [
                    [116, 84],
                    [182, 80],
                    [174, 144],
                    [108, 140],
                  ]
                : [
                    [140, 84],
                    [206, 80],
                    [198, 144],
                    [132, 140],
                  ],
            },
          },
        ],
      },
    ],
  });
  const cases = [
    {
      name: 'LTR',
      font: inter,
      text: 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau '.repeat(
        2,
      ),
      style: { direction: 'ltr', language: 'en' },
    },
    {
      name: 'RTL',
      font: amiri,
      text: 'النص العربي يتدفق بوضوح حول العوائق ويتابع القراءة بين الأعمدة دون فقدان ترتيب الكلمات '.repeat(2),
      style: { direction: 'rtl', language: 'ar' },
    },
    {
      name: 'mixed',
      font: mixed,
      text: `${mixedWord} يتدفق حول object42 ثم يعود إلى العمود التالي مع Latintext واضح `.repeat(2),
      style: { direction: 'rtl', language: 'ar' },
    },
  ];
  const layoutFields = [
    'glyphIds',
    'clusters',
    'glyphFontSlots',
    'glyphBidiLevels',
    'glyphFontSizes',
    'x',
    'y',
    'glyphAdvances',
    'glyphInkX',
    'glyphInkY',
    'glyphInkWidths',
    'glyphInkHeights',
    'glyphFlags',
    'lineTextStarts',
    'lineTextEnds',
    'lineGlyphStarts',
    'lineGlyphCounts',
    'lineBaselines',
    'lineAdvances',
  ];

  for (const fixture of cases) {
    const properties = {
      font: fixture.font,
      text: fixture.text,
      style: { fontSize: 16, lineHeight: 1.25, ...fixture.style },
      constraints: {
        width: { mode: 'exact', size: 220 },
        height: { mode: 'exact', size: 400 },
      },
      layout: { align: 'justify', wrap: 'word' },
    };
    const retained = three.createText({ ...properties, flow: flowAt(false) });
    const initial = retained.glyphs();
    retained.flow = flowAt(true);
    const incremental = retained.glyphs();
    const cold = three.createText({ ...properties, flow: flowAt(true) });
    const rebuilt = cold.glyphs();
    try {
      assert.ok(incremental.lineCount > 2, `${fixture.name} must exercise multiple exclusion bands`);
      assert.ok(
        incremental.lineBaselines.some((baseline) => baseline >= 20 && baseline < 80),
        `${fixture.name} must cross the upper exclusion band`,
      );
      const occupiesLowerBand = incremental.lineBaselines.some((baseline) => baseline >= 80 && baseline < 144);
      if (fixture.name === 'mixed') {
        const wordOffset = fixture.text.lastIndexOf(mixedWord);
        const line = incremental.lineTextStarts.indexOf(wordOffset);
        assert.ok(line >= 0, 'the mixed word must start a new line');
        assert.ok(incremental.lineTextEnds[line] >= wordOffset + mixedWord.length, 'the mixed word must stay whole');
        // The lower side slopes from 140 to 144; the word has room to its left just before the end.
        const { y } = retained.caret({ offset: wordOffset, affinity: 'downstream' }).rect;
        assert.ok(y > 143 && y < 144, String(y));
        assert.equal(occupiesLowerBand, false, 'the mixed word and its line must clear the lower exclusion');
      } else {
        assert.ok(occupiesLowerBand, `${fixture.name} must cross the lower exclusion band`);
      }
      assert.notDeepEqual(
        Array.from(incremental.x),
        Array.from(initial.x),
        `${fixture.name} exclusions must move glyphs`,
      );
      if (fixture.name === 'LTR') {
        assert.ok(
          incremental.glyphBidiLevels.every((level) => (level & 1) === 0),
          'the LTR fixture must remain visually even-level',
        );
      } else if (fixture.name === 'RTL') {
        assert.ok(
          incremental.glyphBidiLevels.every((level) => (level & 1) === 1),
          'the RTL fixture must remain visually odd-level',
        );
      } else {
        assert.ok(new Set(incremental.glyphBidiLevels).size > 1, 'the mixed fixture must resolve multiple bidi levels');
      }
      assert.deepEqual(
        Array.from(incremental.glyphStableIds).sort((left, right) => left - right),
        Array.from(initial.glyphStableIds).sort((left, right) => left - right),
        `${fixture.name} exclusion movement must retain glyph identities`,
      );
      for (const field of layoutFields) {
        assert.deepEqual(
          Array.from(incremental[field]),
          Array.from(rebuilt[field]),
          `${fixture.name} ${field} must match cold flow`,
        );
      }
      assert.deepEqual(retained.measure(), cold.measure(), `${fixture.name} measurement must match cold flow`);
    } finally {
      retained.dispose();
      cold.dispose();
    }
  }
});

test('same-source drop caps preserve source ownership and flow body lines beside the cap', async (t) => {
  const three = await createThreeTestHandle(t);
  const [font, capFont] = await Promise.all([
    loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] })),
    loadFont({ baked: { bytes: await readFile(interSlugFontUrl) } }, slug),
  ]);
  const cap = textSpan(capFont, { fontSize: 48 });
  const source = 'f\u0301ollow brown fox jumps over the lazy dog and keeps running through the narrow column';
  const properties = {
    font,
    text: txt`${cap`f\u0301`}ollow brown fox jumps over the lazy dog and keeps running through the narrow column`,
    style: { fontSize: 16, lineHeight: 20 },
    constraints: { width: { mode: 'exact', size: 180 } },
    layout: {
      wrap: 'word',
      dropCap: {
        lines: 3,
        marginInline: 4,
        contour: [
          [0, 0],
          [1, 0],
          [0, 1],
        ],
      },
    },
  };
  const label = three.createText(properties);
  const scene = new THREE.Scene();
  scene.add(label);
  scene.updateMatrixWorld();
  t.after(() => {
    label.dispose();
    font.dispose();
    capFont.dispose();
  });

  const measurement = label.measure();
  assertCommitted(label);
  assert.ok(measurement.lineCount > 0, 'the combined flow must compose at least one body line');
  const layout = label.glyphs();
  assert.equal(layout.glyphCount, source.length, 'the source glyph stream has no duplicated or omitted unit');
  assert.deepEqual(
    Array.from(layout.clusters),
    [0, 0, ...Array.from({ length: source.length - 2 }, (_, index) => index + 2)],
    'the complete combining-mark grapheme stays in the cap and every later source unit stays in the body',
  );
  assert.ok(layout.lineCount > 3, 'the fixture must extend beyond the reserved body-line span');
  assert.equal(layout.lineTextStarts[0], 0, 'the first line owns the cap source prefix');

  const capIndex = layout.clusters.indexOf(0);
  const firstBodyIndex = layout.clusters.indexOf(2);
  assert.equal(capIndex, 0);
  assert.equal(firstBodyIndex, 2);
  assert.ok(layout.x[firstBodyIndex] > layout.x[capIndex] + 20, 'the first body line starts beside the cap');
  assert.ok(
    layout.x[layout.lineGlyphStarts[1]] < layout.x[firstBodyIndex],
    'the caller-authored triangular contour gives the next body line more inline space',
  );
  const firstUncutLineGlyph = layout.lineGlyphStarts[3];
  assert.ok(
    layout.x[firstUncutLineGlyph] < layout.x[firstBodyIndex],
    'body flow returns to the region start after the requested line span',
  );
  assert.ok(
    label.measureGlyphs()?.every((measuredGlyph) => measuredGlyph.drawnOrigin.equals(measuredGlyph.shapedOrigin)),
  );
  assert.equal(rootDraws(scene).length, 2, 'the Slug cap and Bitmap body remain two raster batches');

  label.text = txt`${cap`g\u0301`}ollow brown fox jumps over the lazy dog and keeps running through the narrow column`;
  scene.updateMatrixWorld(true);
  const incremental = label.glyphs();
  assert.equal(rootDraws(scene).length, 2, 'a retained cap edit preserves mixed-raster draw topology');
  const cold = three.createText({
    ...properties,
    text: txt`${cap`g\u0301`}ollow brown fox jumps over the lazy dog and keeps running through the narrow column`,
  });
  t.after(() => cold.dispose());
  const coldLayout = cold.glyphs();
  for (const field of ['glyphIds', 'clusters', 'lineGlyphStarts', 'lineGlyphCounts', 'x', 'y']) {
    assert.deepEqual(
      Array.from(incremental[field]),
      Array.from(coldLayout[field]),
      `${field} must match cold cap edit`,
    );
  }
});

test('same-source drop caps compose through an explicit multi-line flow region', async (t) => {
  const three = await createThreeTestHandle(t);
  const font = await loadFont({ baked: { bytes: await readFile(fontUrl) } }, bitmap({ strikes: [16] }));
  const scene = new THREE.Scene();
  const cap = textSpan({ fontSize: 48 });
  const source = 'f\u0301ollow brown fox jumps over the lazy dog and keeps running through the narrow column';
  const formatted = txt`${cap`f\u0301`}ollow brown fox jumps over the lazy dog and keeps running through the narrow column`;
  const flowAt = (inlineStart) => ({
    regions: [
      {
        key: 'body',
        shape: { kind: 'rectangle', bounds: [0, 0, 180, 180] },
        exclusions: [{ key: 'lower-float', shape: { kind: 'rectangle', bounds: [inlineStart, 70, 175, 110] } }],
      },
    ],
  });
  const initialFlow = flowAt(130);
  const movedFlow = flowAt(105);
  const properties = {
    font,
    text: formatted,
    style: { fontSize: 16, lineHeight: 1.25 },
    constraints: {
      width: { mode: 'exact', size: 180 },
      height: { mode: 'exact', size: 180 },
    },
    layout: { wrap: 'word', dropCap: { lines: 3, marginInline: 4 } },
  };
  const label = three.createText({
    ...properties,
    flow: initialFlow,
  });
  scene.add(label);
  scene.updateMatrixWorld(true);
  t.after(() => {
    label.dispose();
    font.dispose();
  });

  const layout = label.glyphs();
  assertCommitted(label);
  assert.ok(layout.lineCount > 3);
  assert.equal(layout.glyphCount, source.length);

  label.flow = movedFlow;
  scene.updateMatrixWorld(true);
  const incremental = label.glyphs();
  const cold = three.createText({ ...properties, flow: movedFlow });
  scene.add(cold);
  scene.updateMatrixWorld(true);
  t.after(() => cold.dispose());
  const coldLayout = cold.glyphs();
  assert.notDeepEqual(Array.from(incremental.x), Array.from(layout.x));
  assert.deepEqual(
    Array.from(incremental.glyphStableIds),
    Array.from(layout.glyphStableIds),
    'moving the exclusion must retain the paragraph glyph identities',
  );
  for (const field of ['clusters', 'lineGlyphStarts', 'lineGlyphCounts', 'x', 'y']) {
    assert.deepEqual(Array.from(incremental[field]), Array.from(coldLayout[field]), `${field} must match cold flow`);
  }
  const interactionSnapshot = (text) => {
    const inspected = text.glyphs();
    const bodyLine = 3;
    const bodyGlyph = inspected.lineGlyphStarts[bodyLine];
    const caret = (glyphIndex, line) => {
      const position = text.hitTest({ x: inspected.x[glyphIndex], y: inspected.lineBaselines[line] });
      const { rect } = text.caret(position);
      return { ...position, rect: [rect.x, rect.y, rect.width, rect.height] };
    };
    const selection = (start, end) =>
      text.rangeRects(start, end).map((rect) => [rect.x, rect.y, rect.width, rect.height]);
    return {
      capCaret: caret(0, 0),
      bodyCaret: caret(bodyGlyph, bodyLine),
      capSelection: selection(0, 2),
      bodySelection: selection(2, source.length),
      measurements: text.measureGlyphs()?.map((placement) => ({
        index: placement.index,
        shapedOrigin: placement.shapedOrigin.toArray(),
        drawnOrigin: placement.drawnOrigin.toArray(),
        matrix: placement.originalMatrix.toArray(),
        ink: [...placement.localInkBounds.min.toArray(), ...placement.localInkBounds.max.toArray()],
        advance: [...placement.localAdvanceBounds.min.toArray(), ...placement.localAdvanceBounds.max.toArray()],
      })),
    };
  };
  const incrementalInteractions = interactionSnapshot(label);
  assert.ok(incrementalInteractions.capSelection?.length === 1, 'the complete cap grapheme has one selection rect');
  assert.ok(incrementalInteractions.bodySelection?.length > 1, 'the body selection spans several composed lines');
  assert.ok(incrementalInteractions.capCaret !== undefined, 'the cap owns a reachable caret');
  assert.ok(incrementalInteractions.bodyCaret !== undefined, 'the resumed body owns a reachable caret');
  assert.deepEqual(
    incrementalInteractions,
    interactionSnapshot(cold),
    'drop-cap measurement, caret, and selection queries must match cold flow',
  );
});
