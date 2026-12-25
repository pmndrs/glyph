// Holds the TypeGPU shader library under Three (`@pmndrs/glyph/three/typegpu`) to the TSL one (`@pmndrs/glyph/three`):
// one renderer, one camera and the same texts through both configs, on WebGPU or (`?backend=webgl2`) WebGL2.
import { glyph } from '@pmndrs/glyph';
import {
  defineTextMaterial,
  defineThreeConfig as defineTslConfig,
  type ThreeConfigOptions,
  type ThreeHandle,
  type ThreeTextMaterial,
} from '@pmndrs/glyph/three';
import { defineThreeConfig as defineTypeGpuShaderConfig } from '@pmndrs/glyph/three/typegpu';
import * as TSL from 'three/tsl';

import {
  base64,
  createThreeSceneRenderer,
  HEIGHT,
  loadSceneFonts,
  rgbaToPng,
  scenes,
  WIDTH,
  type Scene,
} from './parity-scenes';
import type { ThreeShaderParityProof } from './three-shader-parity-contract';

interface Case {
  readonly scene: Scene;
  readonly options: ThreeConfigOptions;
  readonly material?: ThreeTextMaterial;
}

/**
 * Writes the nodes a caller's material can read from each program as opaque colours, so a difference in a value no
 * default material shows is a difference in pixels. `picked` selects one triple per format.
 */
const outputs = (picked: 'fields' | 'coverages'): ThreeTextMaterial =>
  defineTextMaterial((context) => {
    const material = context.createDefaultMaterial();
    if (context.kind === 'decoration') return material;
    // The formats are open to an application's own; these are the ones the scenes draw.
    if (context.format === 'pmndrs.msdf') {
      const { shader } = context;
      material.colorNode =
        picked === 'fields'
          ? TSL.vec3(shader.fillDistance.add(0.5), shader.trueDistance.add(0.5), shader.pixelRange.div(32))
          : TSL.vec3(shader.fillCoverage, shader.outlineCoverage, shader.shadowCoverage);
      material.opacityNode = TSL.float(1);
    } else if (context.format === 'pmndrs.bitmap') {
      const { shader } = context;
      material.colorNode =
        picked === 'fields'
          ? TSL.vec3(shader.atlasUv, 0.25)
          : TSL.vec3(shader.coverage, shader.opacity, shader.color.b);
      material.opacityNode = TSL.float(1);
    } else if (context.format === 'pmndrs.slug') {
      const { shader } = context;
      // The integral at a caller's coordinate: displaced by a twentieth of an em, as a Slug drop shadow samples it.
      const displaced = shader.coverageAt(shader.renderCoordinate.sub(TSL.vec2(0.05, -0.05)));
      material.colorNode =
        picked === 'fields'
          ? TSL.vec3(shader.renderCoordinate.add(0.5).mul(0.5), 0.25)
          : TSL.vec3(shader.coverage, displaced, shader.opacity);
      material.opacityNode = TSL.float(1);
    }
    return material;
  });

/** A vertex displacement and a colour from the glyph's own index and origin, and from a line's interpolated ones. */
const glyphInfo = defineTextMaterial(
  (context) => {
    const material = context.createDefaultMaterial();
    if (!('glyphIndex' in context)) return material;
    const index = TSL.float(context.glyphIndex);
    material.positionNode = context.position.add(TSL.vec3(0, TSL.sin(index.mul(0.7)).mul(4), 0));
    material.colorNode = TSL.vec3(index.mod(8).div(8), context.glyphOrigin.x.div(WIDTH), 0.5);
    return material;
  },
  { boundsPadding: 4 },
);

/** The scenes whose steps only the direct renderer takes; Three draws their final state, which other scenes cover. */
const steppedScenes = new Set(['labels-grown', 'labels-moving', 'slug-arrived', 'slug-labels-grown']);

function cases(): Readonly<Record<string, Case>> {
  const result: Record<string, Case> = {};
  for (const [name, scene] of Object.entries(scenes)) {
    if (steppedScenes.has(name)) continue;
    result[name] = {
      scene,
      options: {
        ...(scene.sdf === true ? { msdfAtlas: 'sdf' } : {}),
        ...(scene.nearest === true ? { bitmapFilter: 'nearest' } : {}),
        ...(scene.minification === true ? { msdfMinification: true } : {}),
      },
    };
  }
  const formats = { msdf: scenes.fx!, bitmap: scenes.bitmap!, slug: scenes.slug! };
  for (const [format, scene] of Object.entries(formats)) {
    result[`${format}-fields`] = { scene, options: {}, material: outputs('fields') };
    result[`${format}-coverages`] = { scene, options: {}, material: outputs('coverages') };
    result[`${format}-direct`] = { scene, options: { transformMode: 'direct' } };
  }
  result['decorations-direct'] = { scene: scenes.decorations!, options: { transformMode: 'direct' } };
  result['glyph-info'] = { scene: scenes.decorations!, options: { glyphInfo: true }, material: glyphInfo };
  result['slug-persp'] = { scene: { ...scenes.slug!, perspective: true }, options: {} };
  result['bitmap-persp'] = { scene: { ...scenes.bitmap!, perspective: true }, options: {} };
  return result;
}

window.threeShaderParity = start();

async function start(): Promise<ThreeShaderParityProof> {
  const forceWebGL = new URLSearchParams(location.search).get('backend') === 'webgl2';
  await glyph.init();
  const { renderer, capture } = await createThreeSceneRenderer(await loadSceneFonts(), forceWebGL);
  if ('isWebGLBackend' in renderer.backend !== forceWebGL) throw new Error('Three chose the other backend');
  const handles = new Map<string, { readonly tsl: ThreeHandle; readonly typegpu: ThreeHandle }>();
  const handlesFor = (options: ThreeConfigOptions): { readonly tsl: ThreeHandle; readonly typegpu: ThreeHandle } => {
    const key = JSON.stringify(options);
    let pair = handles.get(key);
    if (pair === undefined) {
      pair = {
        tsl: glyph.handle(`shader-parity:tsl:${key}`, defineTslConfig(options)),
        typegpu: glyph.handle(`shader-parity:typegpu:${key}`, defineTypeGpuShaderConfig(options)),
      };
      handles.set(key, pair);
    }
    return pair;
  };
  const all = cases();
  return {
    scenes: Object.keys(all),
    async capture(name) {
      const selected = all[name];
      if (selected === undefined) throw new RangeError(`unknown shader parity scene ${name}`);
      const { tsl, typegpu } = handlesFor(selected.options);
      const reference = await capture(selected.scene, tsl, selected.material);
      const candidate = await capture(selected.scene, typegpu, selected.material);
      return { width: WIDTH, height: HEIGHT, tsl: base64(reference.pixels), typegpu: base64(candidate.pixels) };
    },
    toPng: rgbaToPng,
  };
}
