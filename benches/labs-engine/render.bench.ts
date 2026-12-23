import { assert, bench, group, webgpu } from '@pmndrs/labs';

import type * as Renderer from './renderer/entry.ts';

// The bundle that `build-renderer.mts` made last, or the one `compare.mts` put beside this copy.
const bundle: string = new URL('../.cache/labs-engine/renderer/renderer.js', import.meta.url).href;
const { LETTERS, threeLabels, typeGpuLabels } = (await import(bundle)) as typeof Renderer;

/** What one frame changes. Frames replay in the same order on every run. */
const changes: Record<string, (scene: Renderer.Scene, frame: number) => void> = {
  'nothing changes': () => {},
  'one letter changes': (scene, frame) => scene.letter(scene.count >> 1, LETTERS[frame % LETTERS.length]!),
  'one label changes its length': (scene, frame) => scene.length(scene.count >> 1, frame % 2 === 0),
  'ten labels move': (scene, frame) => {
    for (let moved = 0; moved < 10; moved += 1) scene.move(Math.floor((moved * scene.count) / 10), frame % 2);
  },
  'every label moves': (scene, frame) => {
    for (let label = 0; label < scene.count; label += 1) scene.move(label, frame % 2);
  },
};
/** Rounds of a change and its draw in one timed frame, so the work is well above the browser's clock step. */
const ROUNDS = 8;
const options = { warmup: 60, samples: 240, requires: ['webgpu'] } as const;

group('1,000 labels, TypeGPU @render', () => {
  for (const [name, change] of Object.entries(changes)) {
    bench.frames(`${name}, 8 rounds`, { ...options, metric: 'work' }, async function* ({ gpu }) {
      const labels = await typeGpuLabels(await gpu, 1_000);
      yield webgpu.render(labels.descriptor, (pass, { frame }: { frame: number }) => {
        for (let round = 0; round < ROUNDS; round += 1) {
          change(labels.scene, frame * ROUNDS + round);
          labels.shape();
          labels.draw(pass);
        }
      });
      assert((await labels.lit()) > 5_000, 'the labels are not on the target');
    });
  }
  bench.frames('nothing changes, GPU', { ...options, metric: 'gpu' }, async function* ({ gpu }) {
    const labels = await typeGpuLabels(await gpu, 1_000);
    labels.shape();
    yield webgpu.render(labels.descriptor, (pass) => {
      labels.draw(pass);
    });
    assert((await labels.lit()) > 5_000, 'the labels are not on the target');
  });
});

group('1,000 labels, Three.js @render', () => {
  for (const [name, change] of Object.entries(changes)) {
    bench.frames(`${name}, 8 rounds`, { ...options, metric: 'work' }, async function* () {
      const labels = await threeLabels(1_000);
      yield ({ frame }) => {
        for (let round = 0; round < ROUNDS; round += 1) {
          change(labels.scene, frame * ROUNDS + round);
          labels.draw();
        }
      };
      assert((await labels.lit()) > 5_000, 'the labels are not on the target');
    });
  }
});
