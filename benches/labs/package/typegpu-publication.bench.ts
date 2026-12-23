import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { assert, bench, group } from '@pmndrs/labs';

import { font, glyph } from './fixture.ts';
import { createRecordingTypeGpuHandle } from './typegpu-recording-host.ts';

const packageRoot = process.env.GLYPH_LABS_PACKAGE_ROOT;
if (packageRoot === undefined) throw new Error('Installed Glyph package root is required');
const { defineTypeGpuConfig } = (await import(
  pathToFileURL(resolve(packageRoot, 'dist/typegpu.js')).href
)) as typeof import('@pmndrs/glyph/typegpu');
const { resourceLease } = (await import(
  pathToFileURL(resolve(packageRoot, 'dist/core.js')).href
)) as typeof import('@pmndrs/glyph/core');
// This host records CPU adapter work; it does not measure GPU execution.
function createTypeGpuLabels(count: number) {
  const { handle, stats, frame } = createRecordingTypeGpuHandle({ glyph, defineTypeGpuConfig, resourceLease });
  const labels = Array.from({ length: count }, (_, index) =>
    handle.createText({
      font,
      position: [index, 0],
      text: `label ${String(index).padStart(4, '0')}`,
      style: { fontSize: 16 },
    }),
  );
  frame();
  stats.publications = 0;
  return { handle, labels, stats, frame };
}

group('TypeGPU adapter CPU publication @publication', () => {
  bench('move 1000 retained TypeGPU labels @position', { batch: false }, function* () {
    const count = 1_000;
    const created = createTypeGpuLabels(count);
    let y = 0;

    // One frame: move every label, publish, and draw, which uploads transforms that publication left pending.
    const move = () => {
      const publicationCount = created.stats.publications;
      y = y === 1 ? 2 : 1;
      created.stats.movedY = y;
      created.stats.positionWrites = 0;
      for (let index = 0; index < created.labels.length; index++) {
        created.labels[index]!.update({ position: [index, y] });
      }
      created.frame();
      return {
        publications: created.stats.publications - publicationCount,
        positionWrites: created.stats.positionWrites,
      };
    };
    move();
    const result = yield move;
    try {
      if (process.env.GLYPH_LABS_ARTIFACT_ROLE === 'baseline') assert.equal(result.publications <= 1, true);
      else assert.equal(result.publications, 0);
      assert.equal(result.positionWrites, count);
    } finally {
      created.handle.dispose();
    }
  });
});
