/**
 * What the first frame of a page costs that has ordinary text, with and without glyphs of a color font beside it. Each
 * case has a renderer and a root of its own, so that nothing is compiled when it starts.
 */
import { glyph, slug } from '@pmndrs/glyph';
import { colorGlyphRecord } from '@pmndrs/glyph/color';
import { path } from '@pmndrs/glyph/shape';
import { color, colorGlyphsReady, registerColorFontReader } from '@pmndrs/glyph/three/color';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';

import { CASES } from './color-cases.ts';
import { OUTLINES } from './color-fixtures.ts';
import { colorFont } from './color-font.ts';
import { median, Stage } from './color-stage.ts';
import {
  createFontDeliveryMetrics,
  loadSourceFont,
  measuredRuntimeFontBake,
  sourceUrlForFixture,
} from './workloads/font-assets/runtime.ts';

const search = new URLSearchParams(location.search);
const SAMPLES = Number(search.get('samples') ?? 5);
const glyphs = Object.values(CASES);
const LAYERED = '\ue000\ue001';
const SINGLE = String.fromCodePoint(0xe000 + Object.keys(CASES).indexOf('one outline tinted seven times'));

registerColorFontReader(() => ({
  glyph: (id) => (glyphs[id - 1] === undefined ? undefined : colorGlyphRecord(glyphs[id - 1]!)),
  outline: (key) => path(OUTLINES[key]!).segments,
}));

/** Adds a number to every shader, so that no cache of the browser or the system has seen it. */
function salt(renderer: THREE.WebGPURenderer): void {
  const number = `${Math.random().toFixed(7)}`;
  const { device, gl } = renderer.backend as unknown as { device?: GPUDevice; gl?: WebGL2RenderingContext };
  if (device !== undefined) {
    const create = device.createShaderModule.bind(device);
    device.createShaderModule = (given) =>
      create({
        ...given,
        code: given.code.replace(
          /(fn main\([^{]*\{)/,
          `$1\nvar salted : f32 = ${number}; if ( salted > 2.0 ) { salted = 1.0; }\n`,
        ),
      });
    return;
  }
  const source = gl!.shaderSource.bind(gl!);
  gl!.shaderSource = (shader, code) =>
    source(
      shader,
      code.replace(/(void main\(\s*\)\s*\{)/, `$1\nfloat salted = ${number}; if ( salted > 2.0 ) { salted = 1.0; }\n`),
    );
}

try {
  await glyph.init();
  const runtimeBake = measuredRuntimeFontBake(createFontDeliveryMetrics('runtime'));
  const file = new Blob([colorFont(glyphs, OUTLINES)]);
  const emoji = await loadSourceFont({ source: URL.createObjectURL(file), raster: color, runtimeBake });
  const inter = await loadSourceFont({ source: sourceUrlForFixture('inter'), raster: slug, runtimeBake });
  const cases = { plain: '', single: SINGLE, layered: LAYERED };
  const found = Object.fromEntries(Object.keys(cases).map((name) => [name, [] as Record<string, number>[]]));
  /** The first of each, whose shaders the browser has never seen. */
  const cold: Record<string, Record<string, number>> = {};
  let round = 0;
  for (let sample = 0; sample < SAMPLES + 1; sample += 1) {
    for (const [name, characters] of Object.entries(cases)) {
      const stage = new Stage(search.get('backend') === 'webgl');
      await stage.init();
      if (sample === 0) salt(stage.renderer);
      round += 1;
      const root = glyph.handle(`first-${round}`, defineThreeConfig({}))(`first-${round}`);
      const made = [
        root.createText({ font: inter, text: `Ordinary text ${round}`, style: { fontSize: 40, color: '#ffffff' } }),
        ...(characters === ''
          ? []
          : [root.createText({ font: emoji, text: characters, style: { fontSize: 40, color: '#ffffff' } })]),
      ];
      made[1]?.position.set(0, -60, 0);
      stage.scene.add(...made);
      stage.look(400, 120);
      const target = new THREE.RenderTarget(400, 120, { depthBuffer: false });
      stage.renderer.setRenderTarget(target);
      stage.scene.updateMatrixWorld(true);
      const start = performance.now();
      stage.renderer.render(stage.scene, stage.camera);
      const call = performance.now() - start;
      await stage.settle();
      const done = performance.now() - start;
      // The longest frame until all is shown, which is what a scroll would feel.
      const state = { ready: false };
      let longest = 0;
      void colorGlyphsReady(stage.renderer).then(() => (state.ready = true));
      let after = 0;
      while (!state.ready || after < 3) {
        if (state.ready) after += 1;
        await new Promise((resolve) => setTimeout(resolve, 4));
        const begun = performance.now();
        stage.renderer.setRenderTarget(target);
        stage.renderer.render(stage.scene, stage.camera);
        longest = Math.max(longest, performance.now() - begun);
      }
      const all = performance.now() - start;
      if (sample === 0) cold[name] = { call, done, longest, all };
      else found[name]!.push({ call, done, longest, all });
      for (const text of made) {
        text.removeFromParent();
        text.dispose();
      }
      target.dispose();
      stage.renderer.dispose();
    }
  }
  const report = Object.fromEntries(
    Object.entries(found).map(([name, samples]) => [
      name,
      Object.fromEntries(Object.keys(samples[0]!).map((key) => [key, median(samples.map((sample) => sample[key]!))])),
    ]),
  );
  Object.assign(window, { colorCost: { ...report, cold } });
} catch (error) {
  Object.assign(window, { colorCost: { failed: String(error instanceof Error ? error.stack : error) } });
}
