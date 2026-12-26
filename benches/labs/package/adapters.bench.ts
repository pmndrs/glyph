// The framework adapters through their public entries, from the installed artifact and its installed peers. Rows
// tagged `@adapters-cold` mount in the timed call; every other row mounts once in setup and times steady updates.
import { assert, bench, group } from '@pmndrs/labs';

import { loadReactAdapter } from './adapters/react-host.ts';
import {
  freshLabels,
  labelSet,
  replaceLabel,
  type Adapter,
  type AdapterScene,
  type Label,
  type LabelMeasure,
  type SceneObservation,
} from './adapters/scene.ts';
import { loadTypeGpuAdapter } from './adapters/typegpu-host.ts';
import { loadVueAdapter } from './adapters/vue-host.ts';

const baseline = process.env.GLYPH_LABS_ARTIFACT_ROLE === 'baseline';
const paragraph =
  'Typography is a moving system: a responsive panel changes the space around familiar kerning pairs, ' +
  'prices such as 24.50, ranges from 8-512 px, and office, affine and shuffle ligature candidates.';

interface Expectation {
  readonly measure: Pick<LabelMeasure, 'glyphCount' | 'lineCount' | 'width' | 'height'>;
  readonly drawnGlyphs: number | undefined;
  readonly texts: number;
}

function expectation(scene: AdapterScene, key: number): Expectation {
  const { glyphCount, lineCount, width, height } = scene.measure(key);
  const { texts, drawnGlyphs } = scene.observe();
  return { measure: { glyphCount, lineCount, width, height }, drawnGlyphs, texts };
}

async function mountScene<Scene extends AdapterScene>(adapter: Adapter<Scene>, labels: readonly Label[]) {
  const font = await adapter.consumer.loadFont();
  const scene = await adapter.mount(font, labels);
  return {
    scene,
    async dispose() {
      await scene.unmount();
      font.dispose();
    },
  };
}

/**
 * Times alternating between two desired states of one label through the adapter, one frame each. Setup renders both
 * states once and records what each publishes; the two must differ in `distinguishes`, so a call that left the scene
 * unchanged cannot pass. Every timed call must advance the label's publication, and the scene left after timing must
 * match the recorded expectation for its state.
 */
function toggleBench(
  name: string,
  load: () => Promise<Adapter>,
  initial: readonly Label[],
  key: number,
  change: Partial<Omit<Label, 'key'>>,
  distinguishes: keyof Expectation['measure'],
): void {
  bench(name, { batch: false }, async function* () {
    const mounted = await mountScene(await load(), initial);
    const { scene } = mounted;
    const states = [initial, replaceLabel(initial, key, change)] as const;
    await scene.render(states[1]);
    const changed = expectation(scene, key);
    await scene.render(states[0]);
    const unchanged = expectation(scene, key);
    assert(
      changed.measure[distinguishes] !== unchanged.measure[distinguishes],
      `the two states must differ in ${distinguishes}`,
    );
    assert.equal(unchanged.texts, initial.length);
    let selected = 0;
    let unpublished = 0;

    const toggle = async () => {
      selected = selected === 0 ? 1 : 0;
      const before = scene.published(key);
      await scene.render(states[selected]!);
      if (!(scene.published(key) > before)) unpublished++;
      return selected;
    };
    await toggle();
    yield toggle;
    try {
      assert.equal(unpublished, 0, 'every timed call must publish the changed label');
      assert.equal(expectation(scene, key), selected === 1 ? changed : unchanged);
    } finally {
      await mounted.dispose();
    }
  });
}

function adapterBenches(
  name: string,
  load: () => Promise<Adapter>,
  last: (load: () => Promise<Adapter>) => void,
): void {
  group(`${name} @adapters`, () => {
    bench('mount 100 labels with a freshly loaded font @adapters-cold', { batch: false }, async function* () {
      const adapter = await load();
      const labels = labelSet(100);
      const reference = await mountScene(adapter, labels);
      const expected = reference.scene.observe();
      await reference.dispose();
      assert.equal(expected.texts, labels.length);
      if (expected.drawnGlyphs !== undefined) assert(expected.drawnGlyphs > 0, 'the first frame must draw glyphs');
      let mismatches = 0;

      const mount = async () => {
        const mounted = await mountScene(adapter, labels);
        const observed = mounted.scene.observe();
        const published = mounted.scene.published(0);
        await mounted.dispose();
        // Three Texts must have committed (a first revision may be 0); TypeGPU must have published a frame.
        const committed = observed.drawnGlyphs === undefined ? published > 0 : Number.isFinite(published);
        if (observed.texts !== expected.texts || observed.drawnGlyphs !== expected.drawnGlyphs || !committed) {
          mismatches++;
        }
        return observed;
      };
      const first = (yield mount) as SceneObservation;
      assert.equal(first, expected);
      assert.equal(mismatches, 0, 'every timed mount must publish every label');
    });

    toggleBench(
      "edit one label's text among 100",
      load,
      labelSet(100),
      50,
      { text: 'label 0050 edited' },
      'glyphCount',
    );
    toggleBench("change one label's font size among 100", load, labelSet(100), 50, { fontSize: 24 }, 'height');
    toggleBench(
      'reflow one paragraph by width',
      load,
      [{ key: 0, text: paragraph, fontSize: 16, width: 320 }],
      0,
      {
        width: 200,
      },
      'lineCount',
    );

    bench('mount and unmount 10 labels beside 100', { batch: false }, async function* () {
      const base = labelSet(100);
      const extended = labelSet(110);
      const mounted = await mountScene(await load(), base);
      const { scene } = mounted;
      await scene.render(extended);
      assert.equal(scene.observe().texts, extended.length);
      await scene.render(base);
      const expected = scene.observe();
      assert.equal(expected.texts, base.length);
      let mismatches = 0;

      const churn = async () => {
        await scene.render(extended);
        const grown = scene.observe().texts;
        await scene.render(base);
        const shrunk = scene.observe().texts;
        if (grown !== extended.length || shrunk !== base.length) mismatches++;
        return shrunk;
      };
      yield churn;
      try {
        assert.equal(mismatches, 0, 'every timed call must mount and unmount the extra labels');
        assert.equal(scene.observe(), expected);
      } finally {
        await mounted.dispose();
      }
    });

    toggleBench(
      "edit one label's text among 1,000",
      load,
      labelSet(1_000),
      500,
      { text: 'label 0500 edited' },
      'glyphCount',
    );

    last(load);
  });
}

function rerenderBench(load: () => Promise<Adapter>): void {
  bench('re-render 1,000 formatted labels with equal fresh props', { batch: false }, async function* () {
    const labels = labelSet(1_000, { formatted: true });
    const mounted = await mountScene(await load(), labels);
    const { scene } = mounted;
    await scene.render(freshLabels(labels));
    const expected = scene.observe();
    const revisions = labels.map(({ key }) => scene.published(key));
    assert.equal(expected.texts, labels.length);
    let incomplete = 0;
    let republished = 0;

    // The framework renders every label component again; Glyph must recognize the props as unchanged.
    const rerender = async () => {
      const before = scene.renders;
      await scene.render(freshLabels(labels));
      if (scene.renders - before !== labels.length) incomplete++;
      if (scene.published(500) !== revisions[500]) republished++;
      return scene.renders - before;
    };
    yield rerender;
    try {
      assert.equal(incomplete, 0, 'every timed call must render every label component');
      // An older baseline may republish equal props; the candidate must not.
      if (!baseline) {
        assert.equal(republished, 0, 'equal props must not republish');
        assert.equal(
          labels.map(({ key }) => scene.published(key)),
          revisions,
        );
      }
      assert.equal(scene.observe(), expected);
    } finally {
      await mounted.dispose();
    }
  });
}

function positionBench(): void {
  bench('move 1,000 labels, position only', { batch: false }, async function* () {
    const count = 1_000;
    const positions = [1, 2].map((y) => labelSet(count, { y }));
    const mounted = await mountScene(await loadTypeGpuAdapter(), labelSet(count, { y: 0 }));
    const { scene } = mounted;
    let selected = 0;
    let unwritten = 0;
    let published = 0;

    const move = async () => {
      selected = selected === 0 ? 1 : 0;
      const publications = scene.stats.publications;
      scene.stats.movedY = selected + 1;
      scene.stats.positionWrites = 0;
      await scene.render(positions[selected]!);
      if (scene.stats.positionWrites !== count) unwritten++;
      if (scene.stats.publications !== publications) published++;
      return scene.stats.positionWrites;
    };
    await move();
    unwritten = 0;
    published = 0;
    yield move;
    try {
      assert.equal(unwritten, 0, 'every timed call must write every moved position');
      // A position change publishes no semantic frame since #229; an older baseline may still publish.
      if (!baseline) assert.equal(published, 0, 'a position-only move must not publish');
    } finally {
      await mounted.dispose();
    }
  });
}

adapterBenches('React, Fiber 10.0.0-alpha.6', () => loadReactAdapter('pinned'), rerenderBench);
adapterBenches('React, Fiber 9.7.0', () => loadReactAdapter('fiber-v9'), rerenderBench);
adapterBenches('Vue, Tres 5.8.3', loadVueAdapter, rerenderBench);
adapterBenches('TypeGPU, recording root', loadTypeGpuAdapter, positionBench);
