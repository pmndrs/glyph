// Labs selects bench files by the tag text they contain; the three-span rows here carry @prepare-spans.
import { assert, bench, group } from '@pmndrs/labs';

import {
  endFrame,
  createLabels,
  createGroupedLabels,
  disposeLabels,
  disposeGroupedLabels,
  inspectDraws,
} from './fixture.ts';
import {
  assertSpanLayout,
  coldLabelLayouts,
  finishSpan,
  prepareSpans,
  spanBench,
  splitRowName,
} from './prepare-spans.ts';

group('batched text operations @batch @publication', () => {
  bench('edit and measure one of 100 retained labels @layout @measure', { batch: false }, function* () {
    const created = createLabels();
    const target = created.labels[0]!;
    let alternate = false;
    const glyphCount = yield () => {
      alternate = !alternate;
      target.text = alternate ? 'edited alpha' : 'edited bravo';
      return target.measure().glyphCount;
    };
    assert(glyphCount > 0, 'measurement must contain glyphs');
    disposeLabels(created);
  });

  for (const count of [64, 128, 256, 512]) {
    for (const span of prepareSpans) {
      const frontier = count === 512 && span === 'frame' ? ' @frontier' : '';
      spanBench(
        splitRowName(`rewrite ${String(count)} labels in one group`, span, `@batch @publication${frontier}`),
        { batch: false },
        function* () {
          const cold = (['alpha', 'bravo'] as const).map((prefix) =>
            coldLabelLayouts(
              Array.from({ length: count }, (_, index) => `${prefix} ${String(index)}`),
              { layout: { wrap: 'word' } },
            ),
          );
          const created = createGroupedLabels(count);
          const initial = inspectDraws(created.scene);
          assert.equal(initial.draws, 1);
          let alternate = false;
          const rewrite = () => {
            alternate = !alternate;
            const prefix = alternate ? 'bravo' : 'alpha';
            for (const [index, text] of created.texts.entries()) text.text = `${prefix} ${String(index)}`;
          };
          const result = yield span === 'frame'
            ? () => {
                rewrite();
                created.scene.updateMatrixWorld(true);
                endFrame(created.scene);
                const draws = inspectDraws(created.scene);
                return draws.draws * 1_000_000 + draws.glyphs;
              }
            : () => {
                rewrite();
                finishSpan(span, created.texts, () => undefined);
                return initial.draws * 1_000_000 + initial.glyphs;
              };
          assert.equal(Math.floor((result as number) / 1_000_000), initial.draws);
          assert.equal((result as number) % 1_000_000, initial.glyphs);
          assertSpanLayout(span, created.texts, cold[alternate ? 1 : 0]!);
          disposeGroupedLabels(created);
        },
      );
    }
  }
});
