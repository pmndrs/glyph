import { assert, bench, group } from '@pmndrs/labs';

import { borrowedChecksum, createLabels, disposeLabels, endFrame, span, txt } from './fixture.ts';

// Framework adapters are timed through their public React, Vue and TypeGPU entries in `adapters.bench.ts`. This file
// keeps the framework-shaped update that needs no framework: equivalent formatted flow desired state on the Three API.
function formattedLabel(text: string) {
  return txt`${span({ color: '#ffffff', decoration: { underline: true } })`${text.slice(0, 5)}`}${text.slice(5)}`;
}

group('framework normalization publication @publication', () => {
  bench('normalize 1000 equivalent formatted flow updates @normalization', { batch: false }, function* () {
    const count = 1_000;
    const created = createLabels(count);
    const desired = [0, 1].map(() =>
      created.labels.map((label) => ({
        text: formattedLabel(label.text),
        style: { fontSize: 16 },
        layout: { wrap: 'word' as const },
        constraints: { width: { mode: 'exact' as const, size: 160 } },
        flow: {
          regions: [{ key: 'main', shape: { kind: 'rectangle' as const, bounds: [0, 0, 160, 64] as const } }],
        },
      })),
    );
    let selected = 0;

    const update = () => {
      selected = selected === 0 ? 1 : 0;
      const next = desired[selected]!;
      for (let index = 0; index < created.labels.length; index++) {
        created.labels[index]!.set(next[index]!);
      }
      created.scene.updateMatrixWorld(true);
      endFrame(created.scene);
      return created.textGroup.textCount;
    };
    update();
    const expectedChecksum = borrowedChecksum(created.labels);
    const textCount = yield update;
    assert.equal(textCount, count);
    assert.equal(borrowedChecksum(created.labels), expectedChecksum);

    disposeLabels(created);
  });
});
