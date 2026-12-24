/** Verifies edits reach the GPU-sampled packed instanced attributes, not just engine state (`layout`/`glyphs`/counts) — an edit can pass those while rendering the wrong glyph. Shared oracle lives in `../support/text-mutation-lanes.mjs`; sequences are seeded and deterministic. */
import test, { after } from 'node:test';
import * as fc from 'fast-check';
import { bitmap, msdf, slug } from '@pmndrs/glyph';
import {
  assertMatchesFreshBuild,
  createFontCache,
  edit,
  mount,
  spliced,
  spliceHistories,
  timeout,
  unmount,
} from '../support/text-mutation-lanes.mjs';

/** The product-shaped box from the reported regression: centered, single line, clipped. */
const layout = {
  align: 'center',
  maxLines: 1,
  overflow: 'clip',
  wrap: 'none',
};
const constraints = { width: { mode: 'exact', size: 96 } };
/** Wide enough that mixed span sizes stay inside the line instead of clipping into it. */
const wideConstraints = { width: { mode: 'exact', size: 320 } };
const style = { fontSize: 6, lineHeight: 1 };
const paint = { color: '#ffffff' };

const TECHNIQUES = {
  bitmap: { file: 'inter-bitmap-16.font.glb', raster: bitmap({ strikes: [16] }) },
  msdf: { file: 'inter-mtsdf.font.glb', raster: msdf },
  slug: { file: 'inter-slug.font.glb', raster: slug },
};

const fonts = createFontCache(TECHNIQUES);
after(() => fonts.dispose());

/** Spans derive from the text (not fixed), so an edited node and a freshly built one share identical authored style — keeping the comparison a test of the incremental path only. */
function paragraph(text, { bounds = constraints, position, rasterPixelRatio, styled = false } = {}) {
  return {
    position,
    properties: {
      constraints: bounds,
      layout,
      spans: styled ? spansFor(text) : [],
      style: { ...style, ...paint },
      text,
      ...(rasterPixelRatio === undefined ? {} : { rasterPixelRatio }),
    },
  };
}

/** Two leading runs in different colours and sizes; the remainder keeps the paragraph defaults. */
function spansFor(text) {
  if (text.length < 3) return [];
  const third = Math.floor(text.length / 3);
  return [
    { start: 0, end: third, style: { ...{ fontSize: 9, lineHeight: 1 }, ...{ color: '#ff2f00' } } },
    { start: third, end: third * 2, style: { ...{ fontSize: 4, lineHeight: 1 }, ...{ color: '#0040ff' } } },
  ];
}

/** Every edit class the incremental path distinguishes, each as (from, to). */
const EDIT_CLASSES = [
  ['deletion between a shared prefix and suffix', 'ACTIVATE', 'ACTIVE'],
  ['deletion of an interior span', 'ABXYZC', 'ABC'],
  ['suffix-only deletion', 'RUNNING', 'RUN'],
  ['prefix-only deletion', 'PREFIXED', 'FIXED'],
  ['insertion between a shared prefix and suffix', 'ACTIVE', 'ACTIVATE'],
  ['insertion at the suffix', 'RUN', 'RUNNING'],
  ['insertion at the prefix', 'FIXED', 'PREFIXED'],
  ['same-length substitution', 'ACTIVE', 'ARCHER'],
  ['shrink to empty', 'ACTIVE', ''],
  ['grow from empty', '', 'ACTIVE'],
  ['single character to single character', 'A', 'E'],
  ['collapse to one character', 'ACTIVATE', 'A'],
];

/** Distinct position/size/color per node means every packed lane carries a value identifying its own slot, so slot corruption can't read back correct by accident. `rasterPixelRatio` also varies per node — not a packed lane itself, but a resource-selection input that exercises the gather's selection-change branch. */
function styledScene(texts) {
  return texts.map((text, index) =>
    paragraph(text, {
      bounds: wideConstraints,
      position: [index * 24, index * -12, index * 3],
      rasterPixelRatio: 1 + index,
      styled: true,
    }),
  );
}

for (const technique of Object.keys(TECHNIQUES)) {
  for (const [label, from, to] of EDIT_CLASSES) {
    test(`${technique}: ${label}`, { timeout }, async () => {
      const font = await fonts.load(technique);
      const mounted = mount(font, [paragraph(from)]);
      try {
        edit(mounted, font, [paragraph(to)]);
        assertMatchesFreshBuild(font, mounted, [paragraph(to)], `${technique} ${from}->${to}`);
      } finally {
        unmount(mounted);
      }
    });
  }

  test(`${technique}: repeated edits without remounting`, { timeout }, async () => {
    const font = await fonts.load(technique);
    const mounted = mount(font, [paragraph('ACTIVATE')]);
    try {
      for (const [step, text] of ['ACTIVE', 'ACTIVATE', 'ACTIVE', 'ACTIVATE', 'ACTIVE'].entries()) {
        edit(mounted, font, [paragraph(text)]);
        assertMatchesFreshBuild(font, mounted, [paragraph(text)], `${technique} toggle step ${step} -> ${text}`);
      }
    } finally {
      unmount(mounted);
    }
  });

  test(`${technique}: seeded chaotic edit sequences`, { timeout }, async () => {
    const font = await fonts.load(technique);
    // A small alphabet with real kern pairs and repeated letters, so edits land on shared
    // prefixes and suffixes far more often than random text would.
    const alphabet = 'ACEIRTVX';
    await fc.assert(
      fc.asyncProperty(spliceHistories([...alphabet], 3), async (history) => {
        // This higher-order sequence owns the styled multi-node invariant for every technique: every
        // edit has to keep the untouched nodes' colour, size, transform, and ratio lanes intact.
        let texts = ['ACTIVATE', 'ACTIVATE', 'ACTIVATE'];
        const mounted = mount(font, styledScene(texts));
        try {
          for (const [step, splices] of history.entries()) {
            texts = texts.map((text, index) => spliced(text, [...Array(text.length + 1).keys()], splices[index]));
            const authored = styledScene(texts);
            edit(mounted, font, authored);
            assertMatchesFreshBuild(font, mounted, authored, `${technique} step ${step} -> ${JSON.stringify(texts)}`);
          }
        } finally {
          unmount(mounted);
        }
      }),
      { seed: 0x504d4e44, numRuns: 5 },
    );
  });
}
