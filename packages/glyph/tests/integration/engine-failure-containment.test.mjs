// Preparation cannot take a root down: a failure is one paragraph's, a trap replaces the engine and
// every owner restates itself, and a failed frame is retried by the next one.
import {
  crossingsOf,
  lastCallArguments,
  refuseSynchronousInstances,
  shaperInstanceCount,
  trapCallsWhen,
  trapNextCall,
  trapRequestsHolding,
} from '../support/wasm-crossings.mjs';

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { bitmap, glyph } from '@pmndrs/glyph';
import { Pixi3DConfig } from '@pmndrs/glyph/pixi3d';
import { ThreeConfig, defineTextMaterial } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';
import { createFontCache, timeout } from '../support/text-mutation-lanes.mjs';
import { GlyphEngineStatusError } from '../../dist/engine-error.js';
import { RenderFailures } from '../../dist/render-failures.js';
import { textShaperAbi } from '../../dist/text-shaper-abi.js';
import { renderScene } from '../support/three-render.mjs';

const fonts = createFontCache({ inter: { file: 'inter-bitmap-16.font.glb', raster: bitmap({ strikes: [16] }) } });
const run = promisify(execFile);
const scenario = fileURLToPath(new URL('../support/capped-memory-scenario.mjs', import.meta.url));
const behindRefusal = fileURLToPath(new URL('../support/growth-behind-refusal-scenario.mjs', import.meta.url));
let nextHandle = 1;

test.after(() => fonts.dispose());

async function createScene(t, config = ThreeConfig) {
  const font = await fonts.load('inter');
  const handle = glyph.handle(`three:containment:${String(nextHandle++)}`, config);
  t.after(() => handle.dispose());
  const scene = new THREE.Scene();
  const add = ({ from = handle, ...properties }) => {
    const text = from.createText({ font, ...properties });
    scene.add(text);
    return text;
  };
  return { add, scene, frame: () => scene.updateMatrixWorld(true), render: () => renderScene(scene) };
}

const layoutOf = (text) => {
  const glyphs = text.glyphs();
  return { width: text.measure().width, glyphIds: [...glyphs.glyphIds], x: [...glyphs.x], y: [...glyphs.y] };
};

for (const recovery of ['shrink', 'dispose']) {
  for (const maxPages of [300, 500, 700, 1_000, 4_000]) {
    test(
      `at ${String(maxPages)} pages of memory the sibling works and the victim can ${recovery}`,
      { timeout },
      async () => {
        const { stdout } = await run(process.execPath, [scenario, String(maxPages), recovery]);
        const report = JSON.parse(stdout.trim().split('\n').at(-1));
        assert.ok(report.failure !== undefined, 'the paragraph grew until the engine refused it');
        assert.equal(report.failure.where, 'frame', 'a setter never fails for a layout reason');
        assert.match(
          report.failure.error,
          /^GlyphError: Glyph text "The quick brown fox jumps over the lazy …" was not drawn: /u,
          'the render names the text it could not draw',
        );
        assert.equal(report.victimKeptItsValue, true);
        assert.deepEqual(report.siblingRead, { value: true }, 'the sibling still measures what it measured');
        assert.equal(report.recovery.threw, undefined, `recovery threw: ${String(report.recovery.threw)}`);
        assert.equal(report.recovery.value.sibling, 'committed');
        if (recovery === 'shrink') {
          assert.equal(report.recovery.value.victim, 'committed');
          assert.equal(report.recovery.value.glyphs, 'small again'.length);
        }
        assert.deepEqual(report.siblingAfter, { value: 'committed' });
        // A paragraph refused at its own preparation never reaches its sibling. A publication that no
        // longer fits, the 300-page case, fails that one frame for the root; the paragraph that does not
        // fit is then withheld, so the sibling publishes from the next frame on while the victim draws nothing.
        assert.equal(report.siblingAtFailure, 'committed');
        assert.deepEqual(report.siblingSet, { value: 'committed' });
        assert.deepEqual(report.victimWhileSiblingPublishes, { value: 'pending' });
      },
    );
  }
}

// The texts behind a refused one are prepared by calls of their own while the answers of later roots are unread.
for (const memory of ['keeps its size', 'grows', 'is lost']) {
  test(`a batch is read to its end if the memory ${memory} behind a refused text`, { timeout }, async () => {
    const { stdout } = await run(process.execPath, [behindRefusal, memory]);
    const { isPreparedAlone, thrown, drawn, next } = JSON.parse(stdout.trim().split('\n').at(-1));
    assert.ok(isPreparedAlone);
    const isLost = memory === 'is lost';
    // A trap takes the preparations of every root with it; the next frame draws them.
    const restart = 'GlyphEngineRestartError: the text engine trapped and was restarted';
    assert.deepEqual(thrown, isLost ? [restart, 'Error: render planner has no staged preparation'] : []);
    const others = { refused: 'pending', behind: 'committed', elsewhere: 'committed' };
    assert.deepEqual(drawn, isLost ? { refused: 'pending', behind: 'pending', elsewhere: 'pending' } : others);
    assert.deepEqual(next, others);
  });
}

for (const call of ['engine_prepare_batch', 'engine_update_batch']) {
  test(`a frame whose ${call} traps is retried by the next frame`, { timeout }, async (t) => {
    const { add, frame, render } = await createScene(t);
    const texts = Array.from({ length: 20 }, (_, index) => add({ text: `label ${String(index)}` }));
    frame();
    for (const [index, text] of texts.entries()) text.text = `value ${String(index)}`;
    const instances = shaperInstanceCount();
    trapNextCall(new RegExp(call, 'u'));
    assert.doesNotThrow(frame, 'a trap never escapes scene traversal');
    assert.equal(shaperInstanceCount(), instances + 1);
    assert.equal(texts[3].commitState().status, 'pending', 'the trapped frame drew none of its new input');
    assert.throws(render, /trapped and was restarted/u, 'the render that follows throws the trap');
    assert.doesNotThrow(render, 'and throws it once');
    // No setter and no read in between: the next frame restates every text on the new instance.
    frame();
    const cold = await createScene(t);
    for (const [index, text] of texts.entries()) {
      assert.equal(text.commitState().status, 'committed', `label ${String(index)}`);
    }
    assert.deepEqual(layoutOf(texts[7]), layoutOf(cold.add({ text: 'value 7' })));
    texts[0].text = 'still editable';
    assert.deepEqual(crossingsOf(frame), { engine_prepare_batch: 1, engine_update_batch: 1 });
  });
}

test('a paragraph whose input always traps is refused alone', { timeout }, async (t) => {
  const { add, frame, render } = await createScene(t);
  const texts = Array.from({ length: 6 }, (_, index) => add({ text: `label ${String(index)}` }));
  frame();
  const culprit = texts[2];
  culprit.measure();
  const culpritParagraph = lastCallArguments('engine_measure_paragraph')[3];
  for (const [index, text] of texts.entries()) text.text = `value ${String(index)}`;
  // Whatever holds the culprit's input traps: every batch while it is dirty, and its own request.
  let culpritDirty = true;
  trapCallsWhen(
    (name, args) =>
      (name === 'engine_prepare_batch' && culpritDirty) ||
      (name === 'engine_measure_paragraph' && args[3] === culpritParagraph && culpritDirty),
  );
  t.after(() => trapCallsWhen(undefined));
  frame();
  frame();
  for (const [index, text] of texts.entries()) {
    if (text === culprit) continue;
    assert.equal(text.commitState().status, 'committed', `label ${String(index)} is unaffected`);
    assert.equal(text.measure().glyphCount, `value ${String(index)}`.replaceAll(' ', '').length + 1);
  }
  assert.equal(culprit.commitState().status, 'pending', 'the culprit draws nothing');
  let thrown;
  try {
    render();
  } catch (error) {
    thrown = error;
  }
  const messages = (thrown?.errors ?? [thrown]).map((error) => String(error?.message));
  assert.ok(
    messages.some((message) => /^Glyph text "value 2" was not drawn: .*trapped/u.test(message)),
    `the render names the culprit: ${JSON.stringify(messages)}`,
  );
  assert.equal(culprit.text, 'value 2', 'the culprit keeps the value it was given');
  // New input is a new chance.
  culpritDirty = false;
  culprit.text = 'harmless';
  frame();
  assert.equal(culprit.commitState().status, 'committed');
  const cold = await createScene(t);
  assert.deepEqual(layoutOf(culprit), layoutOf(cold.add({ text: 'harmless' })));
});

test('where an instance cannot be made synchronously the engine restarts asynchronously', { timeout }, async (t) => {
  const { add, frame, render } = await createScene(t);
  const text = add({ text: 'before' });
  frame();
  text.text = 'after an asynchronous restart';
  refuseSynchronousInstances(true);
  t.after(() => refuseSynchronousInstances(false));
  const instances = shaperInstanceCount();
  trapNextCall(/engine_measure_paragraph/);
  assert.throws(() => text.measure(), /trapped and is restarting/u);
  assert.throws(() => text.measure(), /restarting/u, 'reads fail until the new instance lands');
  assert.doesNotThrow(() => {
    text.text = 'setters never enter the engine';
  });
  assert.doesNotThrow(frame, 'a frame during the restart leaves the last draws alone');
  assert.throws(render, /the text engine is restarting/u, 'the render throws the restart');
  assert.doesNotThrow(render, 'every frame until the instance lands meets the same failure, thrown once');
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(shaperInstanceCount(), instances + 1);
  frame();
  assert.equal(text.commitState().status, 'committed');
  const cold = await createScene(t);
  assert.deepEqual(layoutOf(text), layoutOf(cold.add({ text: 'setters never enter the engine' })));
});

/** What is reported as uncaught until the test ends, for work no call of the test encloses. */
function collectReports(t) {
  const reports = [];
  globalThis.reportError = (error) => void reports.push(error.message);
  t.after(() => {
    delete globalThis.reportError;
  });
  return reports;
}

/** Stops the engine for good: the text's next read traps, and the restart that follows cannot instantiate. */
async function stopEngine(t, text) {
  const instantiate = WebAssembly.instantiate;
  const state = { failing: true, attempts: 0 };
  WebAssembly.instantiate = async (...args) => {
    state.attempts += 1;
    if (state.failing) throw new RangeError('simulated allocation failure');
    return instantiate.apply(WebAssembly, args);
  };
  refuseSynchronousInstances(true);
  t.after(async () => {
    state.failing = false;
    trapCallsWhen(undefined);
    await glyph.init();
    WebAssembly.instantiate = instantiate;
    refuseSynchronousInstances(false);
  });
  trapNextCall(/engine_measure_paragraph/);
  assert.throws(() => text.measure(), /trapped and is restarting/u);
  await assert.rejects(glyph.init(), /simulated allocation failure/u, 'glyph.init() reports the restart in flight');
  assert.equal(state.attempts, 1, 'and joins it');
  return state;
}

test('glyph.init() restarts an engine that could not restart itself', { timeout }, async (t) => {
  const { add, frame, render } = await createScene(t);
  const text = add({ text: 'before' });
  const sibling = add({ text: 'sibling' });
  frame();
  text.text = 'after';
  const engine = await stopEngine(t, text);

  assert.equal(glyph.initialized, true);
  assert.throws(() => text.measure(), /could not be restarted; await glyph\.init\(\) to try again/u);
  frame();
  assert.throws(render, /could not be restarted/u, 'a render throws the failure');
  assert.doesNotThrow(render, 'once');
  for (let index = 0; index < 5; index += 1) frame();
  assert.equal(engine.attempts, 1, 'no frame, read or render starts a restart');

  const failed = glyph.init();
  assert.equal(glyph.init(), failed, 'callers during an attempt share it');
  await assert.rejects(failed, /simulated allocation failure/u);
  assert.equal(engine.attempts, 2);

  engine.failing = false;
  await glyph.init();
  assert.equal(engine.attempts, 3);
  await glyph.init();
  assert.equal(engine.attempts, 3, 'an engine that answers is left alone');
  frame();
  assert.doesNotThrow(render);
  assert.equal(text.commitState().status, 'committed');
  const cold = await createScene(t);
  assert.deepEqual(layoutOf(text), layoutOf(cold.add({ text: 'after' })), 'every text is stated again');
  assert.deepEqual(layoutOf(sibling), layoutOf(cold.add({ text: 'sibling' })));
});

test('a restart that fails with nobody waiting for it is reported', { timeout }, async (t) => {
  const { add, frame, render } = await createScene(t);
  const text = add({ text: 'before' });
  frame();
  text.text = 'after';
  const instantiate = WebAssembly.instantiate;
  const reports = collectReports(t);
  t.after(async () => {
    WebAssembly.instantiate = instantiate;
    refuseSynchronousInstances(false);
    await glyph.init();
  });
  WebAssembly.instantiate = () => Promise.reject(new RangeError('simulated allocation failure'));
  refuseSynchronousInstances(true);
  trapNextCall(/engine_prepare_batch/u);
  assert.throws(render, /trapped and is restarting/u);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reports, ['the text engine could not be restarted; await glyph.init() to try again']);
});

test('what is disposed while the engine is stopped stays disposed after it restarts', { timeout }, async (t) => {
  const { add, frame } = await createScene(t);
  const kept = add({ text: 'kept' });
  const gone = add({ text: 'gone' });
  const handle = glyph.handle('three:containment:stopped', ThreeConfig);
  const cache = createFontCache({ inter: { file: 'inter-bitmap-16.font.glb', raster: bitmap({ strikes: [16] }) } });
  const other = handle.createText({ font: await cache.load('inter'), text: 'another handle and font' });
  other.measure();
  frame();
  kept.text = 'kept and changed';
  const engine = await stopEngine(t, kept);
  assert.doesNotThrow(() => gone.dispose());
  assert.doesNotThrow(() => other.dispose());
  assert.doesNotThrow(() => handle.dispose());
  assert.doesNotThrow(() => cache.dispose());
  engine.failing = false;
  await glyph.init();
  frame();
  assert.equal(kept.commitState().status, 'committed');
  const cold = await createScene(t);
  assert.deepEqual(layoutOf(kept), layoutOf(cold.add({ text: 'kept and changed' })));
});

/** Two fonts and two handles, so a restart has several of everything to state again. */
async function createSharedScene() {
  const raster = bitmap({ strikes: [16] });
  const caches = [0, 1].map(() => createFontCache({ inter: { file: 'inter-bitmap-16.font.glb', raster } }));
  const [first, second] = await Promise.all(caches.map((cache) => cache.load('inter')));
  const handles = [0, 1].map(() => glyph.handle(`three:containment:${String(nextHandle++)}`, ThreeConfig));
  const texts = [
    handles[0].createText({ font: first, text: 'one' }),
    handles[0].createText({ font: second, text: 'two words' }),
    handles[1].createText({ font: second, text: 'another handle' }),
  ];
  const scene = new THREE.Scene();
  scene.add(...texts);
  scene.updateMatrixWorld(true);
  return {
    edit() {
      texts[0].text = 'one, edited';
      texts[1].style = { fontSize: 22 };
      texts[2].text = 'another handle, edited to be longer';
    },
    /** What the scene shows once frames may retry: a refused render is thrown once, and the next frame draws. */
    draw() {
      for (let index = 0; index < 3; index += 1) {
        try {
          renderScene(scene);
        } catch (error) {
          assert.equal(error.code, 'engine-failed');
        }
      }
      for (const text of texts) assert.equal(text.commitState().status, 'committed');
      return texts.map(layoutOf);
    },
    frame: () => scene.updateMatrixWorld(true),
    /** Reads one text; the next frame prepares the others together. */
    read: () => layoutOf(texts[1]),
    dispose() {
      for (const owner of [...texts, ...handles, ...caches]) owner.dispose();
    },
  };
}

/** Runs `attempt` once per matching engine call it makes, with that call trapping, and returns the calls it trapped. */
async function trapEachCall(attempt, matching = /./u) {
  const trapped = [];
  for (let position = 0; ; position += 1) {
    let calls = 0;
    let name;
    const arm = () =>
      trapCallsWhen((call) => {
        if (!matching.test(call) || calls++ !== position) return false;
        name = call;
        return true;
      });
    const disarm = () => {
      trapCallsWhen(undefined);
      return name;
    };
    await attempt(arm, disarm);
    if (name === undefined) return new Set(trapped);
    trapped.push(name);
  }
}

const engineFailed = (error) => {
  assert.equal(error?.code, 'engine-failed', error?.stack);
};

for (const synchronous of [true, false]) {
  const how = synchronous ? 'synchronous' : 'asynchronous';
  test(`a trap in any call of an update recovers, with ${how} instantiation`, { timeout }, async (t) => {
    t.after(() => refuseSynchronousInstances(false));
    const cold = await createSharedScene();
    cold.edit();
    const expected = cold.draw();
    cold.dispose();
    const trapped = await trapEachCall(async (arm, disarm) => {
      const scene = await createSharedScene();
      scene.edit();
      refuseSynchronousInstances(!synchronous);
      arm();
      try {
        scene.read();
        scene.frame();
      } catch (error) {
        engineFailed(error);
      }
      disarm();
      await glyph.init();
      refuseSynchronousInstances(false);
      assert.deepEqual(scene.draw(), expected);
      scene.dispose();
    });
    for (const call of ['engine_measure_paragraph', 'engine_prepare_batch', 'engine_update_batch']) {
      assert.ok(trapped.has(call), `${call} trapped`);
    }
  });
}

test(
  'a trap in any call of a restart fails that glyph.init() and loses nothing for the next',
  { timeout },
  async (t) => {
    t.after(() => refuseSynchronousInstances(false));
    const cold = await createSharedScene();
    cold.edit();
    const expected = cold.draw();
    cold.dispose();
    const trapped = await trapEachCall(async (arm, disarm) => {
      const scene = await createSharedScene();
      scene.edit();
      refuseSynchronousInstances(true);
      trapNextCall(/engine_measure_paragraph/u);
      assert.throws(scene.read, /trapped and is restarting/u);
      arm();
      const failure = await glyph.init().then(
        () => undefined,
        (error) => error,
      );
      const call = disarm();
      assert.equal(failure === undefined, call === undefined, `glyph.init() reports a trap in ${String(call)}`);
      await glyph.init();
      refuseSynchronousInstances(false);
      assert.deepEqual(scene.draw(), expected);
      scene.dispose();
    });
    for (const call of ['register_font', 'register_font_binding', 'register_font_stack', 'register_codec']) {
      assert.ok(
        [...trapped].some((name) => name.endsWith(call)),
        `${call} trapped`,
      );
    }
  },
);

test('a trap in any call of a synchronous restart leaves glyph.init() to recover', { timeout }, async () => {
  const cold = await createSharedScene();
  cold.edit();
  const expected = cold.draw();
  cold.dispose();
  const trapped = await trapEachCall(async (arm, disarm) => {
    const scene = await createSharedScene();
    scene.edit();
    trapNextCall(/engine_measure_paragraph/u);
    arm();
    let failure;
    try {
      scene.read();
    } catch (error) {
      failure = error;
    }
    const call = disarm();
    if (call === undefined) assert.equal(failure, undefined, 'a read asks again after a restart, and is answered');
    else engineFailed(failure);
    await glyph.init();
    assert.deepEqual(scene.draw(), expected);
    scene.dispose();
    // Not the calls of the read itself: a second trap there is the paragraph's own, and refuses it.
  }, /^shaper_|register_|create_root/u);
  assert.ok(trapped.has('shaper_register_font'), 'a restated font trapped');
});

for (const [how, answer] of [
  ['trap', true],
  ['are refused', 4],
]) {
  test(`registrations that always ${how} stop the engine after one new instance`, { timeout }, async (t) => {
    const { add, frame } = await createScene(t);
    const text = add({ text: 'before' });
    frame();
    text.text = 'after';
    t.after(() => trapCallsWhen(undefined));
    const instances = shaperInstanceCount();
    trapNextCall(/engine_measure_paragraph/u);
    trapCallsWhen((name) => (name === 'shaper_register_font' ? answer : undefined));
    assert.throws(() => text.measure(), /could not restate its registrations/u);
    assert.throws(() => text.measure(), /could not be restarted; await glyph\.init\(\) to try again/u);
    assert.equal(shaperInstanceCount(), instances + 1);
    trapCallsWhen(undefined);
    await glyph.init();
    assert.ok(text.measure().width > 0);
  });
}

test('a dispose whose engine call traps throws once, and disposing again finishes it', { timeout }, async () => {
  const survivor = await createSharedScene();
  const expected = survivor.draw();
  const trapped = await trapEachCall(async (arm, disarm) => {
    const scene = await createSharedScene();
    arm();
    try {
      scene.dispose();
    } catch (error) {
      engineFailed(error);
    }
    disarm();
    scene.dispose();
    assert.deepEqual(survivor.draw(), expected);
  });
  survivor.dispose();
  assert.ok(trapped.size >= 4, [...trapped].join());
});

const KEEPS_TRAPPING = /trapped 17 times in a row; await glyph\.init\(\) to try again/u;

for (const synchronous of [true, false]) {
  const how = synchronous ? 'synchronous' : 'asynchronous';
  test(`a publication that always traps stops the engine, with ${how} instantiation`, { timeout }, async (t) => {
    const { add, render } = await createScene(t);
    const text = add({ text: 'before' });
    render();
    text.text = 'after';
    t.after(() => {
      trapCallsWhen(undefined);
      refuseSynchronousInstances(false);
    });
    refuseSynchronousInstances(!synchronous);
    trapCallsWhen((name) => name === 'engine_update_batch');
    const instances = shaperInstanceCount();
    const thrown = [];
    for (let index = 0; index < 60; index += 1) {
      try {
        render();
      } catch (error) {
        thrown.push(error.message);
      }
      if (!synchronous) await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(shaperInstanceCount(), instances + 16);
    assert.match(thrown.at(-1), KEEPS_TRAPPING);
    assert.equal(new Set(thrown).size, thrown.length, `each failure is thrown once: ${JSON.stringify(thrown)}`);
    trapCallsWhen(undefined);
    await glyph.init();
    render();
    assert.equal(text.commitState().status, 'committed');
  });

  test(`PixiJS 3D: a publication that always traps lets the page run, with ${how} instantiation`, async (t) => {
    const font = await fonts.load('inter');
    const handle = glyph.handle(`pixi3d:containment:${how}`, Pixi3DConfig);
    const reports = collectReports(t);
    t.after(() => {
      trapCallsWhen(undefined);
      refuseSynchronousInstances(false);
      handle.dispose();
    });
    const text = handle.createText({ font, text: 'before' });
    await Promise.resolve();
    refuseSynchronousInstances(!synchronous);
    let traps = 0;
    // A page that never gets back to its event loop would never end the test, so the trap gives up in the end.
    trapCallsWhen((name) => name === 'engine_update_batch' && traps++ < 100);
    text.text = 'after';
    for (let turn = 0; turn < 40; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(traps, 17);
    assert.match(reports.at(-1), KEEPS_TRAPPING);
    assert.equal(reports.filter((report) => KEEPS_TRAPPING.test(report)).length, 1);
    const { length } = reports;
    let published = 0;
    trapCallsWhen((name) => {
      if (name === 'engine_update_batch') published += 1;
      return false;
    });
    await glyph.init();
    await Promise.resolve();
    assert.equal(published, 1, 'the restart that glyph.init() made publishes the text');
    assert.equal(reports.length, length);
  });
}

test('glyph.init() waits for an asynchronous restart whose first publication traps again', { timeout }, async (t) => {
  const font = await fonts.load('inter');
  const handle = glyph.handle('pixi3d:containment:twice', Pixi3DConfig);
  collectReports(t);
  t.after(() => {
    trapCallsWhen(undefined);
    refuseSynchronousInstances(false);
    handle.dispose();
  });
  const text = handle.createText({ font, text: 'before' });
  await Promise.resolve();
  refuseSynchronousInstances(true);
  let traps = 0;
  trapCallsWhen((name) => name === 'engine_update_batch' && traps++ < 2);
  text.text = 'after';
  await Promise.resolve();
  assert.equal(traps, 1);
  await glyph.init();
  assert.ok(traps > 2, 'the text was published after the second trap');
  assert.ok(text.measure().width > 0, 'the engine answers');
});

test('many paragraphs that trap one after another are each refused', { timeout }, async (t) => {
  const { add, frame, render } = await createScene(t);
  const texts = Array.from({ length: 24 }, (_, index) => add({ text: `label ${String(index)}` }));
  frame();
  const paragraphs = new Set(
    texts.slice(0, 20).map((text) => {
      text.measure();
      return lastCallArguments('engine_measure_paragraph')[3];
    }),
  );
  for (const [index, text] of texts.entries()) text.text = `value ${String(index)}`;
  trapCallsWhen(
    (name, args) => name === 'engine_prepare_batch' || (name === 'engine_measure_paragraph' && paragraphs.has(args[3])),
  );
  t.after(() => trapCallsWhen(undefined));
  frame();
  frame();
  assert.throws(render);
  assert.deepEqual(
    texts.map((text) => text.commitState().status),
    texts.map((_, index) => (index < 20 ? 'pending' : 'committed')),
  );
});

test('an engine that runs out of memory every frame is thrown once', { timeout }, async (t) => {
  const { add, render } = await createScene(t);
  const text = add({ text: 'before' });
  render();
  trapCallsWhen((name) => (name === 'engine_prepare_batch' ? 7 : undefined));
  t.after(() => trapCallsWhen(undefined));
  let thrown = 0;
  for (let index = 0; index < 10; index += 1) {
    text.text = `value ${String(index)}`;
    try {
      render();
    } catch (error) {
      assert.equal(error.code, 'engine-failed');
      thrown += 1;
    }
  }
  assert.equal(thrown, 1);
  trapCallsWhen(undefined);
  render();
  assert.equal(text.commitState().status, 'committed');
});

test('a material factory may call glyph.init()', { timeout }, async (t) => {
  const { add, render } = await createScene(t);
  let started;
  const material = defineTextMaterial((context) => {
    started = glyph.init();
    return context.createDefaultMaterial();
  });
  const text = add({ text: 'material', material });
  render();
  await started;
  assert.equal(text.commitState().status, 'committed');
});

for (const synchronous of [true, false]) {
  const how = synchronous ? 'synchronous' : 'asynchronous';
  test(`texts of two roots that trap are both withheld, with ${how} instantiation`, { timeout }, async (t) => {
    const { add, frame } = await createScene(t);
    const other = glyph.handle(`three:containment:other:${how}`, ThreeConfig);
    t.after(() => {
      trapCallsWhen(undefined);
      refuseSynchronousInstances(false);
      other.dispose();
    });
    const bad = [add({ text: 'bad' }), add({ text: 'bad', from: other })];
    const good = [add({ text: 'good' }), add({ text: 'good', from: other })];
    refuseSynchronousInstances(!synchronous);
    trapRequestsHolding('poison', textShaperAbi.layouts.engineUpdateBatchEntry);
    for (const text of bad) text.text = 'poison';
    for (const text of good) text.text = 'edited';
    const instances = shaperInstanceCount();
    for (let index = 0; index < 30; index += 1) {
      frame();
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok(shaperInstanceCount() - instances <= 4, String(shaperInstanceCount() - instances));
    for (const text of good) assert.equal(text.commitState().status, 'committed');
    for (const text of bad) {
      assert.equal(text.commitState().status, 'pending');
      assert.throws(() => text.measure(), /Glyph text "poison" was not drawn/u);
      text.text = 'fixed';
    }
    frame();
    for (const text of bad) assert.equal(text.commitState().status, 'committed');
  });
}

test('glyph.init() called while the engine restarts does not extend how often it may trap', async (t) => {
  const font = await fonts.load('inter');
  const handle = glyph.handle('pixi3d:containment:handler', Pixi3DConfig);
  t.after(() => {
    delete globalThis.reportError;
    trapCallsWhen(undefined);
    refuseSynchronousInstances(false);
    handle.dispose();
  });
  const text = handle.createText({ font, text: 'before' });
  await Promise.resolve();
  globalThis.reportError = (error) => {
    if (/is restarting/u.test(error.message)) glyph.init().catch(() => undefined);
  };
  refuseSynchronousInstances(true);
  let traps = 0;
  trapCallsWhen((name) => name === 'engine_update_batch' && traps++ < 100);
  text.text = 'after';
  for (let turn = 0; turn < 40; turn += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(traps, 17);
  trapCallsWhen(undefined);
  await glyph.init();
});

for (const synchronous of [true, false]) {
  const how = synchronous ? 'synchronous' : 'asynchronous';
  test(`a page that only measures survives any number of single traps, with ${how} instantiation`, async (t) => {
    const { add } = await createScene(t);
    const text = add({ text: 'line' });
    t.after(() => {
      trapCallsWhen(undefined);
      refuseSynchronousInstances(false);
    });
    refuseSynchronousInstances(!synchronous);
    let calls = 0;
    trapCallsWhen((name) => name === 'engine_measure_paragraph' && ++calls % 5 === 0);
    for (let index = 0; index < 200; index += 1) {
      text.text = `line ${String(index)}`;
      try {
        text.measure();
      } catch (error) {
        assert.equal(synchronous, false, error.message);
        assert.match(error.message, /trapped and is restarting/u);
        await glyph.init();
        assert.ok(text.measure().width > 0);
      }
    }
  });
}

for (const call of ['engine_update_batch_capacity', 'engine_update_batch_ptr']) {
  test(`PixiJS 3D: a publication that always traps in ${call} lets the page run`, async (t) => {
    const font = await fonts.load('inter');
    const handle = glyph.handle(`pixi3d:containment:${call}`, Pixi3DConfig);
    collectReports(t);
    t.after(() => {
      trapCallsWhen(undefined);
      handle.dispose();
    });
    const text = handle.createText({ font, text: 'before' });
    await Promise.resolve();
    let traps = 0;
    trapCallsWhen((name) => name === call && traps++ < 100);
    text.text = 'after';
    for (let turn = 0; turn < 40; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(traps, 17);
    trapCallsWhen(undefined);
    await glyph.init();
    assert.ok(text.measure().width > 0);
  });
}

test('a withheld text draws again when it is set back before the engine is', { timeout }, async (t) => {
  const { add, render } = await createScene(t);
  const text = add({ text: 'first' });
  render();
  t.after(() => {
    trapCallsWhen(undefined);
    refuseSynchronousInstances(false);
  });
  refuseSynchronousInstances(true);
  trapNextCall(/engine_update_batch$/u);
  text.text = 'second';
  assert.throws(render, /is restarting/u);
  await glyph.init();
  text.text = 'fine';
  text.measure();
  trapRequestsHolding('poison', textShaperAbi.layouts.engineUpdateBatchEntry);
  text.text = 'poison';
  // The same failure as the last render's, so it is not thrown again.
  render();
  assert.equal(text.commitState().status, 'pending');
  text.text = 'fine';
  await glyph.init();
  render();
  assert.equal(text.commitState().status, 'committed');
  assert.ok(text.measure().width > 0);
});

test('an engine failure that several roots repeat every frame is thrown once', () => {
  const failures = new RenderFailures();
  const outOfMemory = () => {
    const failed = () => new GlyphEngineStatusError('prepare Glyph batch', 7);
    return new AggregateError([failed(), failed()], 'multiple Glyph roots rejected prepare()');
  };
  failures.defer(outOfMemory());
  assert.throws(() => failures.throwFound(), GlyphEngineStatusError);
  for (let frame = 0; frame < 3; frame += 1) {
    failures.defer(outOfMemory());
    failures.throwFound();
  }
  failures.throwFound();
  failures.defer(outOfMemory());
  assert.throws(() => failures.throwFound(), GlyphEngineStatusError, 'a failure that went away and came back is new');
});
