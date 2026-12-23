import { deepStrictEqual } from 'node:assert';

import { assert, bench, group } from '@pmndrs/labs';

import {
  committedGlyphSnapshot,
  endFrame,
  createLabels,
  createMultiOwnerPublication,
  multiOwnerTexts,
  disposeLabels,
  glyph,
} from './fixture.ts';

// Each operation changes separated owners before one submit; clean gaps remain part of the same batch.
group('multiple-owner publication @multi-owner @edit-sized @edit @publication', () => {
  for (const count of [100, 1_000]) {
    for (const balanced of [true, false]) {
      for (const engineOnly of [true, false]) {
        const mode = balanced ? 'balanced' : 'unbalanced';
        const boundary = engineOnly ? 'engine' : 'scene';
        bench(
          `${String(count)} labels separated ${mode} grow-shrink-space ${boundary} publication`,
          { batch: false },
          function* () {
            const texts = multiOwnerTexts(balanced);
            const expected = texts.map((values) =>
              values.map((text) => {
                const cold = createLabels(1);
                try {
                  cold.labels[0]!.text = text;
                  if (engineOnly) glyph.shape();
                  else {
                    cold.scene.updateMatrixWorld(true);
                    endFrame(cold.scene);
                  }
                  return cold.labels[0]!.measure();
                } finally {
                  disposeLabels(cold);
                }
              }),
            );
            const workload = createMultiOwnerPublication(count, balanced, engineOnly);
            const { created, indices, edited, publish } = workload;
            const untouched = created.labels.filter((_, index) => !indices.includes(index));
            const clean = untouched.map(committedGlyphSnapshot);
            publish();
            publish();
            const textCount = yield publish;
            assert.equal(textCount, count);
            deepStrictEqual(
              edited.map((label) => label.measure()),
              expected[workload.selected],
            );
            deepStrictEqual(untouched.map(committedGlyphSnapshot), clean);
            disposeLabels(created);
          },
        );
      }
    }
  }
});
