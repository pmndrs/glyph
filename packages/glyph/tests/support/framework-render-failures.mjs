import { trapNextCall } from './wasm-crossings.mjs';

import assert from 'node:assert/strict';

import { glyph } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';

import { adapterFont } from './adapter-behavior.mjs';
import { reportsOf } from './reported-failures.mjs';
import { endRender, renderScene } from './three-render.mjs';

/**
 * A framework's loop calls the render, and a throw from it unmounts React Three Fiber's canvas and stops Tres's loop.
 * While a canvas holds a root, its renders report what they find; without one, the application's own render throws it.
 * `mount(handle, face)` mounts one Text in one canvas and returns `{ text, scene, unmount }`.
 */
export async function assertCanvasReportsRenderFailures(name, mount) {
  const adapter = await adapterFont();
  const handle = glyph.handle(name, ThreeConfig);
  const trapped = (text, scene) => {
    renderScene(scene);
    text.text += ' changed';
    trapNextCall(/engine_prepare_batch/);
    scene.updateMatrixWorld();
  };
  try {
    const canvas = await mount(handle, adapter.face);
    try {
      trapped(canvas.text, canvas.scene);
      const reports = reportsOf(() => {
        canvas.scene.onBeforeRender();
        canvas.scene.onAfterRender();
      });
      assert.equal(reports.length, 1);
      assert.match(reports[0].message, /trapped and was restarted/u);
      assert.deepEqual(
        reportsOf(() => renderScene(canvas.scene)),
        [],
        'reported once',
      );
      assert.equal(canvas.text.commitState().status, 'committed', 'the next frame of the same loop draws the text');
    } finally {
      await canvas.unmount();
    }

    const scene = new THREE.Scene();
    const text = handle.createText({ font: adapter.face, text: 'plain Three' });
    scene.add(text);
    trapped(text, scene);
    const none = reportsOf(() =>
      assert.throws(
        () => {
          scene.onBeforeRender();
          scene.onAfterRender();
        },
        /trapped and was restarted/u,
        "a render nobody's canvas owns throws",
      ),
    );
    assert.deepEqual(none, []);
    endRender(scene);
    text.dispose();
  } finally {
    handle.dispose();
    adapter.dispose();
  }
}
