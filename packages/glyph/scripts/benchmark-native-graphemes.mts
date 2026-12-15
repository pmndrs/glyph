/* @workflow { "name": "glyph:native-grapheme-spike", "summary": "Compare the internal Intl.Segmenter grapheme helper with the shipped Rust engine's grapheme segmentation: boundary agreement on the Unicode 17 vectors, throughput through the engine's public query path, and bytes.", "requirements": "Built @pmndrs/glyph, the authenticated Inter Bitmap LFS fixture, and a Node.js whose ICU carries Unicode 17 (the repository pin does). A spike probe, not a benchmark protocol: run it alone on a quiet host. Optional --samples <count> (default 31).", "writes": "Nothing; reports JSON to stdout. Exits 1 when any implementation disagrees with the vectors or with another implementation." } */
//
// What each throughput row includes:
//
// - `native`: `findNativeGraphemeBoundaries(text)` per text. JavaScript and ICU only: the well-formedness
//   check, one `Intl.Segmenter` iteration and the boundary array. No Wasm, no font, no layout.
// - `engineQuery`: every boundary of texts the engine has already prepared, read through the public
//   `Text.boundary(position, 'grapheme')`. One Wasm crossing, one decoded record and one frozen result per
//   grapheme. The engine segmented the text when it prepared it and keeps the boundaries, so this row holds
//   no segmentation work: it is the price of asking.
// - `engineSetAndQuery`: assign a changed text to a mounted `Text`, then read every boundary the same way. The
//   first query prepares the paragraph, so this row holds the engine's preparation of the change (Unicode
//   analysis with grapheme, line-break, script and bidi results, shaping against the font, layout) as well as
//   the queries. The engine reuses what an edit leaves standing: consecutive vectors may share a prefix, while
//   the two alternated paragraphs share neither end. The engine has no entry point that segments without
//   preparing, so this is an upper bound on its segmentation cost, not a measurement of it.
import { readFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { gzipSync } from 'node:zlib';

import * as THREE from 'three/webgpu';
import { build } from 'vite';

import { bitmap, glyph } from '../dist/index.js';
import { findNativeGraphemeBoundaries } from '../dist/internal/native-graphemes.js';
import { loadFont } from '../dist/loader.js';
import { ThreeConfig } from '../dist/three.js';
import { findEngineGraphemeBoundaries } from '../tests/support/engine-graphemes.mjs';
import { graphemeBreakVectors } from '../tests/support/grapheme-break-vectors.mjs';
import { findGraphemeBoundaries as findOracleGraphemeBoundaries } from '../tests/support/graphemes.mjs';

interface Vector {
  readonly line: number;
  readonly text: string;
  readonly boundaries: readonly number[];
}

interface EngineText {
  text: string;
  boundary(position: { offset: number; affinity: 'downstream' }, unit: 'grapheme'): { start: number; end: number };
}

interface Timing {
  readonly medianMs: number;
  readonly p25Ms: number;
  readonly p75Ms: number;
  readonly passesPerSecond: number;
  readonly graphemesPerSecond: number;
}

const WARMUP_ROUNDS = 5;
const sampleCount = samplesArgument();

// A paragraph an application would hold, where the per-call cost of a tiny vector does not dominate: Latin
// with combining marks, Hangul, a Devanagari conjunct, emoji ZWJ, flag and modifier sequences.
const PARAGRAPH = 'The quick brown fox, café naïve; 한국어 텍스트, क्षत्रिय हिन्दी, 👨‍👩‍👧 🇺🇸 👍🏽 ȩ́. '.repeat(40);

const vectors: readonly Vector[] = await graphemeBreakVectors();

await glyph.init();
const font = await loadFont(
  {
    baked: {
      bytes: await readFile(new URL('../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url)),
    },
  },
  bitmap({ strikes: [16] }),
);
const handle = glyph.handle('three:native-grapheme-spike', ThreeConfig);
const scene = new THREE.Scene();
const group = handle.createTextGroup();
scene.add(group);

function mount(text: string): EngineText {
  const node = handle.createText({ font, style: { fontSize: 16 }, text });
  group.add(node);
  return node;
}

const same = (left: ArrayLike<number>, right: ArrayLike<number>): boolean =>
  left.length === right.length && Array.prototype.every.call(left, (value, index) => value === right[index]);

// Conformance. Every vector is prepared by the engine once here and stays mounted for the query timing.
const prepared = vectors.map((vector) => mount(vector.text));
const failedLines = { native: [] as number[], engine: [] as number[], oracle: [] as number[] };
const disagreements: {
  line: number;
  codePoints: string[];
  vector: readonly number[];
  native: number[];
  engine: number[];
}[] = [];
for (const [index, vector] of vectors.entries()) {
  const native = [...findNativeGraphemeBoundaries(vector.text)];
  const engine = findEngineGraphemeBoundaries(prepared[index], vector.text.length);
  if (!same(native, vector.boundaries)) failedLines.native.push(vector.line);
  if (!same(engine, vector.boundaries)) failedLines.engine.push(vector.line);
  if (!same(findOracleGraphemeBoundaries(vector.text), vector.boundaries)) failedLines.oracle.push(vector.line);
  if (!same(native, engine)) {
    disagreements.push({
      line: vector.line,
      codePoints: Array.from(vector.text, (character) => character.codePointAt(0)!.toString(16).toUpperCase()),
      vector: vector.boundaries,
      native,
      engine,
    });
  }
}
const paragraphText = mount(PARAGRAPH);
const paragraphNative = findNativeGraphemeBoundaries(PARAGRAPH);
const paragraphAgrees = same(paragraphNative, findEngineGraphemeBoundaries(paragraphText, PARAGRAPH.length));

// Throughput. One mounted `Text` takes every assigned text in turn for the set-and-query rows.
const scratch = mount('');
const vectorGraphemes = vectors.reduce((total, vector) => total + vector.boundaries.length - 1, 0);
const throughput = {
  vectors: measure(vectorGraphemes, {
    native: () => vectors.reduce((count, vector) => count + findNativeGraphemeBoundaries(vector.text).length, 0),
    engineQuery: () =>
      vectors.reduce(
        (count, vector, index) => count + findEngineGraphemeBoundaries(prepared[index], vector.text.length).length,
        0,
      ),
    engineSetAndQuery: () =>
      vectors.reduce((count, vector) => {
        scratch.text = vector.text;
        return count + findEngineGraphemeBoundaries(scratch, vector.text.length).length;
      }, 0),
  }),
  paragraph: measure(paragraphNative.length - 1, {
    native: () => findNativeGraphemeBoundaries(PARAGRAPH).length,
    engineQuery: () => findEngineGraphemeBoundaries(paragraphText, PARAGRAPH.length).length,
    // Two texts with no common prefix or suffix: every assignment changes the whole paragraph, and each
    // holds one grapheme more than `PARAGRAPH`.
    engineSetAndQuery: (round) => {
      const text = round % 2 === 0 ? `${PARAGRAPH}x` : `x${PARAGRAPH}`;
      scratch.text = text;
      return findEngineGraphemeBoundaries(scratch, text.length).length;
    },
  }),
};

const nativeHelper = await isolatedBundle(new URL('../src/internal/native-graphemes.ts', import.meta.url));
const shaperWasm = await readFile(new URL('../dist/text-shaper.wasm', import.meta.url));

handle.dispose();
font.dispose();

const agrees =
  failedLines.native.length === 0 &&
  failedLines.engine.length === 0 &&
  failedLines.oracle.length === 0 &&
  disagreements.length === 0 &&
  paragraphAgrees;
if (!agrees) process.exitCode = 1;

process.stdout.write(
  `${JSON.stringify(
    {
      runtime: {
        node: process.versions.node,
        v8: process.versions.v8,
        icu: process.versions.icu,
        unicode: process.versions.unicode,
        platform: `${process.platform}-${process.arch}`,
        cpu: cpus()[0]?.model,
      },
      conformance: {
        unicode: '17.0.0',
        vectors: vectors.length,
        nativePassed: vectors.length - failedLines.native.length,
        enginePassed: vectors.length - failedLines.engine.length,
        oraclePassed: vectors.length - failedLines.oracle.length,
        failedLines,
        nativeEqualsEngine: vectors.length - disagreements.length,
        disagreements,
        paragraphNativeEqualsEngine: paragraphAgrees,
      },
      corpus: {
        vectors: {
          texts: vectors.length,
          utf16CodeUnits: vectors.reduce((total, vector) => total + vector.text.length, 0),
          graphemes: vectorGraphemes,
        },
        paragraph: { texts: 1, utf16CodeUnits: PARAGRAPH.length, graphemes: paragraphNative.length - 1 },
        samples: sampleCount,
        warmupRounds: WARMUP_ROUNDS,
      },
      throughput,
      bytes: {
        nativeHelper,
        shippedShaperWasm: {
          rawBytes: shaperWasm.byteLength,
          gzipBytes: gzipSync(shaperWasm, { level: 9 }).byteLength,
        },
        engineGraphemeShare: {
          gzipBytes: null,
          reason:
            'Not isolable. The grapheme categories share one trie with the word, sentence and emoji categories ' +
            '(vendor/unicode-segmentation/src/category_trie.rs), and the dense kernel resolves grapheme boundaries ' +
            'in the same pass and tables as line breaks (packages/glyph/rust/shaper/src/unicode_kernel.rs). ' +
            'Shaping, layout and editing all consume the boundaries, so no shippable build omits them.',
        },
      },
    },
    null,
    2,
  )}\n`,
);

/**
 * Times each operation once per round, in the same order every round, so drift on the host lands on all of
 * them alike. `graphemes` is what one pass segments.
 */
function measure<Name extends string>(
  graphemes: number,
  operations: Readonly<Record<Name, (round: number) => number>>,
): Record<Name, Timing> {
  const names = Object.keys(operations) as Name[];
  const durations = new Map<Name, number[]>(names.map((name) => [name, []]));
  let boundaries = 0;
  for (let round = 0; round < WARMUP_ROUNDS + sampleCount; round += 1) {
    for (const name of names) {
      const started = performance.now();
      boundaries += operations[name](round);
      const duration = performance.now() - started;
      if (round >= WARMUP_ROUNDS) durations.get(name)!.push(duration);
    }
  }
  if (boundaries === 0) throw new Error('the timed operations returned no boundaries');
  const result = {} as Record<Name, Timing>;
  for (const name of names) {
    const sorted = durations.get(name)!.toSorted((left, right) => left - right);
    const at = (fraction: number): number => sorted[Math.floor((sorted.length - 1) * fraction)]!;
    const medianMs = at(0.5);
    result[name] = {
      medianMs,
      p25Ms: at(0.25),
      p75Ms: at(0.75),
      passesPerSecond: 1_000 / medianMs,
      graphemesPerSecond: (graphemes * 1_000) / medianMs,
    };
  }
  return result;
}

/** The module alone as a minified ES bundle: what an entry that imported only it would add. */
async function isolatedBundle(entry: URL): Promise<{ rawBytes: number; gzipBytes: number }> {
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    build: { write: false, minify: 'oxc', target: 'es2025', lib: { entry: entry.pathname, formats: ['es'] } },
  });
  const code: string[] = [];
  for (const buildOutput of Array.isArray(result) ? result : [result]) {
    if (!('output' in buildOutput)) throw new Error('the isolated bundle produced no output');
    for (const output of buildOutput.output) {
      if (output.type === 'chunk') code.push(output.code);
    }
  }
  const bytes = new TextEncoder().encode(code.join('\n'));
  return { rawBytes: bytes.byteLength, gzipBytes: gzipSync(bytes, { level: 9 }).byteLength };
}

function samplesArgument(): number {
  const index = process.argv.indexOf('--samples');
  if (index === -1) return 31;
  const samples = Number(process.argv[index + 1]);
  if (!Number.isInteger(samples) || samples < 1) throw new Error('--samples takes a positive integer');
  return samples;
}
