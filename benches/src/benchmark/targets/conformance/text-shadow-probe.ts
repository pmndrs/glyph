import type { Font, RasterFormatMetadata } from '@pmndrs/glyph';
import { defineTextMaterial, type Text, type TextGroup } from '@pmndrs/glyph/three';
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

import { compactRgba8Readback } from '../../low-level/raster/rgba-readback';
import {
  createConfiguredRenderer,
  disposeConfiguredRenderer,
  type RendererBackend,
} from '../../../renderer/webgpu-renderer';
import { createBenchmarkThreeRoot, disposeBenchmarkThreeRoot } from '../../../three-root';
import { loadBenchmarkFontAsset } from '../../../workloads/font-assets';

const width = 360;
const height = 220;
/** The wall stands this far behind the text, and the light falls at 45 degrees from above. */
const wallDepth = 100;
/** Columns left of this belong to the caster; the bystander, which never casts, stands right of it. */
const bystanderColumn = 200;
const displacement = 30;

export type TextShadowTechnique = 'bitmap' | 'mtsdf' | 'slug';
type TransformMode = 'direct' | 'indexed';

/**
 * - `text`: `castShadow` set on the Text, default material.
 * - `group`: `castShadow` set on the TextGroup enclosing the Text.
 * - `displaced`: a caller's own material, with no shadow mask of its own, that moves every vertex down.
 * - `unmasked`: the negative control, a material whose shadow mask keeps every fragment, which is what a shadow pass
 *   draws when glyph coverage is not applied. The same judgement must reject it.
 */
export type TextShadowCase = 'text' | 'group' | 'displaced' | 'unmasked';

export interface TextShadowResult {
  readonly backend: RendererBackend;
  readonly technique: TextShadowTechnique;
  readonly transformMode: TransformMode;
  readonly scenario: TextShadowCase;
  /** Pixels the caster's own ink covers in the camera's view. */
  readonly inkPixels: number;
  /** Area of the box around that ink: what a shadow of the caster's quads would at least fill. */
  readonly inkBoxPixels: number;
  /** Wall pixels darkened while the caster casts. */
  readonly shadowPixels: number;
  /** Intersection over union of the darkened pixels and the ink moved to where the light projects it. */
  readonly overlap: number;
  /** Wall pixels darkened before `castShadow` was set and after it was cleared. */
  readonly idlePixels: number;
  /** Why the shadow is not the caster's ink; empty when it is. */
  readonly failures: readonly string[];
  /** PNG data URLs of the idle and casting frames, when asked for. */
  readonly images: Readonly<{ idle: string; cast: string }> | undefined;
}

/**
 * Real shadow-map oracle. A text stands in the XY plane in front of a lit wall parallel to it, under an orthographic
 * camera at one unit per pixel and a directional light falling at 45 degrees. A parallel projection onto a parallel
 * plane is a translation, so the shadow of the ink is the ink itself, exactly `wallDepth` pixels lower.
 *
 * The expected shape is therefore the text's own main-pass coverage, read from a frame without the wall, and never a
 * stored reference. A second text beside the caster never casts, so a flag that leaked across a shared draw darkens
 * its side of the wall.
 */
export async function probeTextShadow(
  backend: RendererBackend,
  technique: TextShadowTechnique,
  transformMode: TransformMode,
  scenario: TextShadowCase,
  capture: boolean,
): Promise<TextShadowResult> {
  const renderer = await createConfiguredRenderer({
    canvas: document.createElement('canvas'),
    width,
    height,
    dpr: 1,
    backend,
  });
  renderer.shadowMap.enabled = true;
  let root: ReturnType<typeof createBenchmarkThreeRoot> | undefined;
  let font: Font<RasterFormatMetadata> | undefined;
  let caster: Text<RasterFormatMetadata> | undefined;
  let bystander: Text<RasterFormatMetadata> | undefined;
  let group: TextGroup | undefined;
  let target: THREE.RenderTarget | undefined;
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(4 * width, 4 * width), new THREE.MeshLambertMaterial());
  try {
    root = createBenchmarkThreeRoot(`text-shadow-${backend}-${technique}-${transformMode}-${scenario}`, {
      transformMode,
    });
    font = await loadFont(technique);
    // The Bitmap fixture's largest strike is 32 px; the camera draws it one texel per pixel.
    const style = { fontSize: technique === 'bitmap' ? 32 : 64, color: '#ffffff' };
    caster = root.createText({ font, text: 'BO8', style });
    bystander = root.createText({ font, text: 'QD', style });
    caster.position.set(16, -12, 0);
    bystander.position.set(bystanderColumn + 16, -12, 0);
    if (scenario === 'displaced') {
      caster.material = defineTextMaterial(
        (context) => {
          // Only the built-in techniques are drawn here; an external raster's context carries no shader output.
          if (!('shader' in context)) return context.createDefaultMaterial();
          const material = new THREE.MeshBasicNodeMaterial({
            depthTest: false,
            depthWrite: false,
            side: THREE.DoubleSide,
            transparent: true,
          });
          material.positionNode = context.position.add(TSL.vec3(0, -displacement, 0));
          material.colorNode = context.shader.color;
          material.opacityNode = context.shader.opacity;
          return material;
        },
        { boundsPadding: displacement },
      );
    } else if (scenario === 'unmasked') {
      caster.material = defineTextMaterial((context) => {
        const material = context.createDefaultMaterial();
        material.maskShadowNode = TSL.bool(true);
        return material;
      });
    }

    const scene = new THREE.Scene();
    if (scenario === 'group') {
      group = root.createTextGroup();
      group.add(caster);
      scene.add(group, bystander);
    } else {
      scene.add(caster, bystander);
    }
    const shadowSource: THREE.Object3D = group ?? caster;
    wall.position.set(width / 2, -height / 2, -wallDepth);
    wall.receiveShadow = true;
    const light = new THREE.DirectionalLight(0xffffff, 2);
    light.target.position.set(width / 2, -height / 2, 0);
    light.position.set(width / 2, -height / 2 + 400, 400);
    light.castShadow = true;
    light.shadow.mapSize.set(2048, 2048);
    Object.assign(light.shadow.camera, { left: -280, right: 280, top: 280, bottom: -280, near: 1, far: 1_200 });
    scene.add(wall, light, light.target);

    const camera = new THREE.OrthographicCamera(0, width, 0, -height, 0.1, 1_000);
    camera.position.z = 500;
    camera.updateProjectionMatrix();
    target = new THREE.RenderTarget(width, height, {
      stencilBuffer: false,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      type: THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
    });
    target.texture.colorSpace = THREE.NoColorSpace;
    target.texture.generateMipmaps = false;
    const read = async (): Promise<Uint8Array> => {
      const readback = await renderer.readRenderTargetPixelsAsync(target!, 0, 0, width, height);
      return compactRgba8Readback(
        new Uint8Array(readback.buffer, readback.byteOffset, readback.byteLength),
        width,
        height,
        backend === 'webgl2' ? 'bottom-to-top' : 'top-to-bottom',
      );
    };
    // Three redraws a shadow map once per camera per frame of its own animation loop, and only that loop begins a
    // frame, so every frame here is rendered from it: the shadow map each one samples was drawn for it.
    const frame = (): Promise<Uint8Array> =>
      new Promise((resolve, reject) => {
        const render = (): void => {
          renderer.setAnimationLoop(null).catch(reject);
          try {
            renderer.setRenderTarget(target!);
            renderer.setClearColor(0x000000, 1);
            renderer.clear();
            renderer.render(scene, camera);
            resolve(read());
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        };
        renderer.setAnimationLoop(render).catch(reject);
      });

    // The text alone over black: its own coverage is the shape its shadow must have.
    wall.visible = false;
    const inkFrame = await frame();
    wall.visible = true;
    const idleBefore = await frame();
    shadowSource.castShadow = true;
    const casting = await frame();
    shadowSource.castShadow = false;
    const idleAfter = await frame();

    const lit = idleBefore[(4 * width + 4) * 4]!;
    const ink = new Uint8Array(width * height);
    /** Pixels the text itself draws on or beside, where the wall cannot be read. */
    const covered = new Uint8Array(width * height);
    let inkPixels = 0;
    let left = width;
    let right = -1;
    let top = height;
    let bottom = -1;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const value = inkFrame[(y * width + x) * 4]!;
        if (value === 0) continue;
        for (let dy = -2; dy <= 2; dy += 1) {
          for (let dx = -2; dx <= 2; dx += 1) {
            const cx = x + dx;
            const cy = y + dy;
            if (cx >= 0 && cx < width && cy >= 0 && cy < height) covered[cy * width + cx] = 1;
          }
        }
        if (value < 128 || x >= bystanderColumn) continue;
        ink[y * width + x] = 1;
        inkPixels += 1;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    const inkBoxPixels = inkPixels === 0 ? 0 : (right - left + 1) * (bottom - top + 1);
    const darkened = (pixels: Uint8Array, index: number): boolean =>
      covered[index] === 0 && pixels[index * 4]! < lit / 2;
    let idlePixels = 0;
    let shadowPixels = 0;
    let intersection = 0;
    let union = 0;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = y * width + x;
        if (darkened(idleBefore, index) || darkened(idleAfter, index)) idlePixels += 1;
        const shadow = darkened(casting, index);
        const expected = y >= wallDepth && ink[(y - wallDepth) * width + x] === 1;
        if (shadow) shadowPixels += 1;
        if (shadow && expected) intersection += 1;
        if (shadow || expected) union += 1;
      }
    }
    const overlap = union === 0 ? 0 : intersection / union;

    const failures: string[] = [];
    if (lit < 60) failures.push(`the wall is not lit (${String(lit)})`);
    if (inkPixels < 300) failures.push(`the caster draws only ${String(inkPixels)} ink pixels`);
    if (bottom + wallDepth >= height) failures.push('the expected shadow leaves the frame');
    if (idlePixels !== 0) failures.push(`${String(idlePixels)} wall pixels are dark while nothing casts`);
    if (shadowPixels === 0) failures.push('castShadow darkened nothing');
    if (overlap < minimumOverlap) {
      failures.push(`the shadow overlaps the projected ink by ${overlap.toFixed(3)}, below ${String(minimumOverlap)}`);
    }
    if (shadowPixels > maximumBoxFill * inkBoxPixels) {
      failures.push(
        `the shadow fills ${(shadowPixels / inkBoxPixels).toFixed(3)} of the ink box: counters and gaps are not lit`,
      );
    }
    return {
      backend,
      technique,
      transformMode,
      scenario,
      inkPixels,
      inkBoxPixels,
      shadowPixels,
      overlap,
      idlePixels,
      failures,
      images: capture ? { idle: png(idleBefore), cast: png(casting) } : undefined,
    };
  } finally {
    renderer.setRenderTarget(null);
    target?.dispose();
    wall.geometry.dispose();
    wall.material.dispose();
    caster?.dispose();
    bystander?.dispose();
    group?.dispose();
    if (root !== undefined) disposeBenchmarkThreeRoot(root);
    font?.dispose();
    await disposeConfiguredRenderer(renderer);
  }
}

/** A shadow of the ink overlaps its projection almost exactly; a shadow of the quads overlaps it by about half. */
const minimumOverlap = 0.85;
/** Ink leaves counters and gaps between letters lit; a shadow of the quads fills its box. */
const maximumBoxFill = 0.75;

async function loadFont(technique: TextShadowTechnique): Promise<Font<RasterFormatMetadata>> {
  if (technique === 'bitmap') {
    return (await loadBenchmarkFontAsset({ technique, fixture: 'inter', delivery: 'baked', bitmapDensity: 'live' }))
      .loaded;
  }
  return (await loadBenchmarkFontAsset({ technique, fixture: 'inter', delivery: 'baked' })).loaded;
}

function png(pixels: Uint8Array): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('2D canvas is unavailable for the shadow capture');
  const image = context.createImageData(width, height);
  image.data.set(pixels);
  context.putImageData(image, 0, 0);
  return canvas.toDataURL('image/png');
}
