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
 * `mount(handle, face)` mounts one Text in one canvas and returns `{ text, scene, hide, unmount }`; `hide` takes the Text
 * away, or out of sight, and leaves the canvas.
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
      await canvas.hide();
      const other = handle('imperative').createText({ font: adapter.face, text: 'another root' });
      canvas.scene.add(other);
      renderScene(canvas.scene);
      other.text = 'another root, changed';
      trapNextCall(/engine_prepare_batch/);
      assert.equal(
        reportsOf(() => {
          canvas.scene.updateMatrixWorld();
          canvas.scene.onBeforeRender();
          canvas.scene.onAfterRender();
        }).length,
        1,
        'the canvas still reports what any root finds once its Text is out of sight',
      );
      other.dispose();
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
