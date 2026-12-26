// A flow is public input: it is checked, copied and frozen where it comes in, and only there.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { bitmap } from '@pmndrs/glyph';

import { loadFont } from '../../dist/loader.js';
import { createThreeTestHandle } from '../support/three-handle.mjs';

const SQUARE = [
  [0, 0],
  [40, 0],
  [40, 40],
  [0, 40],
];
const flow = (vertices, exclusion = SQUARE) => ({
  regions: [
    {
      key: 'column',
      shape: { kind: 'polygon', vertices },
      exclusions: [{ key: 'box', shape: { kind: 'polygon', vertices: exclusion } }],
    },
  ],
});

async function setup(t) {
  const three = await createThreeTestHandle(t);
  const url = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16-32.font.glb', import.meta.url);
  const font = await loadFont({ baked: { bytes: await readFile(url) } }, bitmap({ strikes: [16, 32] }));
  t.after(() => font.dispose());
  return (value) => three.createText({ font, text: 'a', flow: value });
}

const LARGE = [
  [0, 0],
  [200, 0],
  [200, 200],
  [0, 200],
];

test('a polygon that is not simple is refused, as a region and as an exclusion', async (t) => {
  const create = await setup(t);
  const node = create(flow(LARGE));
  const before = node.flow;
  for (const [vertices, message] of [
    [
      [
        [0, 0],
        [40, 0],
        [40, 40],
        [20, -10],
      ],
      /must not self-intersect/,
    ], // prettier-ignore
    [
      [
        [0, 0],
        [40, 0],
        [40, 40],
        [20, 0],
        [0, 40],
      ],
      /must not self-intersect/,
    ], // prettier-ignore
    [
      [
        [0, 0],
        [40, 0],
        [40, 40],
        [40, 0],
        [0, 40],
      ],
      /repeats a vertex/,
    ], // prettier-ignore
    [
      [
        [0, 0],
        [0, 0],
        [40, 0],
        [40, 40],
      ],
      /consecutive duplicate vertices/,
    ], // prettier-ignore
    [
      [
        [0, 0],
        [20, 20],
        [40, 40],
      ],
      /nonzero finite area/,
    ], // prettier-ignore
    [
      [
        [0, 0],
        [40, 0],
        [40, Number.NaN],
      ],
      /finite f32 coordinates/,
    ], // prettier-ignore
    [
      [
        [0, 0],
        [40, 0],
      ],
      /at least three vertices/,
    ], // prettier-ignore
  ]) {
    assert.throws(() => (node.flow = flow(vertices)), message);
    assert.throws(() => (node.flow = flow(LARGE, vertices)), message);
    assert.equal(node.flow, before);
  }
});

test('a text keeps its own frozen copy of a flow, and another text takes that copy as it is', async (t) => {
  const create = await setup(t);
  const input = flow([...LARGE], [...SQUARE].reverse());
  const node = create(input);
  const kept = node.flow;
  const [region] = kept.regions;
  const [box] = region.exclusions;
  for (const shape of [region.shape, box.shape]) {
    assert.ok([shape, shape.vertices, ...shape.vertices].every(Object.isFrozen));
  }
  // Every polygon turns the same way after this.
  assert.deepEqual(box.shape.vertices, SQUARE);
  input.regions[0].shape.vertices[0] = [100, 100];
  assert.deepEqual(kept.regions[0].shape.vertices, LARGE);
  assert.equal(create(kept).flow, kept);
});

test('uses the same exclusion wrap side it validated', async (t) => {
  const create = await setup(t);
  const input = flow(LARGE);
  let reads = 0;
  Object.defineProperty(input.regions[0].exclusions[0], 'wrapSide', {
    get() {
      return ++reads === 1 ? 'inline-end' : 'invalid';
    },
  });

  const node = create(input);
  assert.equal(node.flow.regions[0].exclusions[0].wrapSide, 'inline-end');
  assert.equal(reads, 1);
});

test('validates the indexed flow data when an array supplies its own map', async (t) => {
  const create = await setup(t);
  const withMap = (entries, otherEntries) => Object.assign(entries, { map: () => otherEntries });
  const input = flow(LARGE);

  assert.throws(() => create({ regions: withMap([null], input.regions) }), /region 0 must be an object/);

  input.regions[0].exclusions = withMap([null], []);
  assert.throws(() => create(input), /exclusion 0 must be an object/);

  const vertices = withMap(
    [
      [0, 0],
      [40, 0],
      [40, Number.NaN],
    ],
    SQUARE,
  );
  assert.throws(() => create(flow(vertices)), /vertex 2 must contain finite f32 coordinates/);
});
