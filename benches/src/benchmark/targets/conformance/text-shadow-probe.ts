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
 * - `opacity`: the style's opacity swept over 0.6, 0.5 and 0.49: the first two cast the shadow of the opaque text,
 *   pixel for pixel, and the last casts nothing.
 * - `fade`: a caller's material that draws the technique's opacity scaled by a uniform: at 1 it casts the ink, at
 *   0.1 nothing.
 * - `outline`: a transparent fill inside an opaque outline; the shadow is the ring. MSDF only.
 * - `drop-shadow`: the 2D drop shadow layer of the style, too dim to count as ink, so the expected shape is the fill
 *   alone; a drop shadow that cast would double the shape. MSDF only.
 * - `underline`: a decoration, which is a draw of its own and must cast with its text.
 * - `behind`: the text turned to show the light its back faces.
 * - `spot`, `point`: a perspective light, whose shadow is the ink scaled about the light.
 * - `vsm`: a variance shadow map.
 * - `receive`: a lit caller material on a Text with `receiveShadow`, under the shadow of another object.
 * - `interleaved`: five texts in a row that share one draw, of which every other one casts, then one alone, then
 *   every other one again. The draw stays one, the shadow passes draw it once, and only the casters' columns of the
 *   wall go dark.
 * - `mixed`: the same row over two raster formats in alternation, so two draws, each holding a caster between
 *   non-casters; one caster alone then reaches the shadow pass through its own draw only.
 * - `receive-interleaved`: the same row under one lit caller material and another object's shadow, of which every
 *   other text receives, then one alone. The draw stays one and only the receivers' ink goes dark.
 * - `unmasked`: the negative control, a material whose shadow mask keeps every fragment, which is what a shadow pass
 *   draws when glyph coverage is not applied. The same judgement must reject it.
 */
export type TextShadowCase =
  | 'text'
  | 'group'
  | 'displaced'
  | 'opacity'
  | 'fade'
  | 'outline'
  | 'drop-shadow'
  | 'underline'
  | 'behind'
  | 'spot'
  | 'point'
  | 'vsm'
  | 'receive'
  | 'interleaved'
  | 'mixed'
  | 'receive-interleaved'
  | 'unmasked';

export interface TextShadowResult {
  readonly backend: RendererBackend;
  readonly technique: TextShadowTechnique;
  readonly transformMode: TransformMode;
  readonly scenario: TextShadowCase;
  /** Pixels the caster's own ink covers in the camera's view. */
  readonly inkPixels: number;
  /** Area of the box around that ink: what a shadow of the caster's quads would at least fill. */
  readonly inkBoxPixels: number;
  /** Pixels darkened while the caster casts (`receive`: ink pixels darkened under the other object's shadow). */
  readonly shadowPixels: number;
  /**
   * How well the darkened pixels match the ink moved to where the light projects it: intersection over union under
   * the directional light, and agreement within one pixel under a spot or point light.
   */
  readonly overlap: number;
  /** Wall pixels darkened before `castShadow` was set and after it was cleared. */
  readonly idlePixels: number;
  /** Draw calls of the whole frame while nothing casts, and while the caster casts. */
  readonly idleDrawCalls: number;
  readonly castDrawCalls: number;
  /** Draw calls the shadow passes added for the casting text, and how many light faces see it. */
  readonly shadowDrawCalls: number;
  readonly lightFaces: number;
  /** Draw meshes of text in the frame that casts or receives: what the main pass draws for the texts. */
  readonly textDraws: number;
  /** Why the shadow is not the caster's ink; empty when it is. */
  readonly failures: readonly string[];
  /** PNG data URLs of the idle and casting frames, when asked for. */
  readonly images: Readonly<{ idle: string; cast: string }> | undefined;
}

interface Frame {
  readonly pixels: Uint8Array;
  /** `renderer.info.render.drawCalls` of the frame: the main pass and every shadow pass. */
  readonly drawCalls: number;
  /** Visible meshes in the scene, each of which the main pass draws once, and those among them that cast. */
  readonly meshes: number;
  readonly casting: readonly THREE.Mesh[];
  /** Visible draw meshes of text. */
  readonly textDraws: number;
}

/**
 * Real shadow-map oracle. A text stands in the XY plane in front of a lit wall parallel to it, under an orthographic
 * camera at one unit per pixel. Under the directional light, falling at 45 degrees, the projection onto the wall is
 * a translation, so the shadow of the ink is the ink itself, exactly `wallDepth` pixels lower; under a spot or point
 * light it is the ink scaled about the light.
 *
 * The expected shape is therefore the text's own main-pass coverage, read from a frame without the wall, and never a
 * stored reference. A second text beside the caster never casts, so a flag that leaked across a shared draw darkens
 * its side of the wall. Every frame also reports its draw calls: a shadow pass must draw each casting mesh once per
 * light face that sees it.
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
  if (scenario === 'vsm') renderer.shadowMap.type = THREE.VSMShadowMap;
  let root: ReturnType<typeof createBenchmarkThreeRoot> | undefined;
  let font: Font<RasterFormatMetadata> | undefined;
  let secondFont: Font<RasterFormatMetadata> | undefined;
  let caster: Text<RasterFormatMetadata> | undefined;
  let bystander: Text<RasterFormatMetadata> | undefined;
  /** The row cases: one text per column of the frame. */
  const row: Text<RasterFormatMetadata>[] = [];
  const inRow = scenario === 'interleaved' || scenario === 'mixed' || scenario === 'receive-interleaved';
  const receives = scenario === 'receive' || scenario === 'receive-interleaved';
  /** The columns whose text casts or receives, and the one that does so alone: each stands between two that do not. */
  const flagged: readonly number[] = scenario === 'mixed' ? [0, 3] : [0, 2, 4];
  const alone = scenario === 'mixed' ? 0 : 2;
  /** `receive-interleaved` shades every column; `receive` shades the left of its one text. */
  const occluderWidth = inRow ? width : occluderRight;
  let group: TextGroup | undefined;
  let target: THREE.RenderTarget | undefined;
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(4 * width, 4 * width), new THREE.MeshLambertMaterial());
  /** `receive` only: stands between the light and the left of the caster, above the camera's view. */
  const occluder = new THREE.Mesh(
    new THREE.PlaneGeometry(occluderWidth, 80),
    // Three's shadow pass draws the faces a single-sided material hides from the light.
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }),
  );
  try {
    root = createBenchmarkThreeRoot(`text-shadow-${backend}-${technique}-${transformMode}-${scenario}`, {
      transformMode,
    });
    font = await loadFont(technique);
    // The Bitmap fixture's largest strike is 32 px; the camera draws it one texel per pixel.
    const opaque = { fontSize: technique === 'bitmap' ? 32 : 64, color: '#ffffff' };
    const style =
      scenario === 'outline'
        ? { ...opaque, color: '#ffffff00', outline: { color: '#ffffff', width: 3 } }
        : scenario === 'drop-shadow'
          ? { ...opaque, shadow: { color: '#404040', offset: [6, 6] as const } }
          : scenario === 'underline'
            ? { ...opaque, decoration: { underline: true, thickness: underlineThickness } }
            : opaque;
    if (inRow) {
      if (scenario === 'mixed') secondFont = await loadFont(technique === 'slug' ? 'mtsdf' : 'slug');
      for (const [column, glyph] of rowGlyphs.entries()) {
        // The second format draws at its own size, so both stay inside their columns.
        const second = secondFont !== undefined && column % 2 === 1;
        const text = root.createText({
          font: second ? secondFont! : font,
          text: glyph,
          style: second ? { ...opaque, fontSize: 64 } : opaque,
        });
        text.position.set(column * columnWidth + 12, -12, 0);
        row.push(text);
      }
    }
    caster = inRow ? row[alone]! : root.createText({ font, text: 'BO8', style });
    bystander = inRow ? undefined : root.createText({ font, text: 'QD', style: opaque });
    if (!inRow) {
      caster.position.set(16, -12, 0);
      bystander!.position.set(bystanderColumn + 16, -12, 0);
    }
    if (scenario === 'behind') {
      caster.rotation.y = Math.PI;
      caster.position.x = bystanderColumn - 10;
    }
    const fade = TSL.uniform(1);
    if (scenario === 'displaced' || scenario === 'fade' || receives) {
      const offset = scenario === 'displaced' ? displacement : 0;
      const drawn = defineTextMaterial(
        (context) => {
          // Only the built-in techniques are drawn here; an external raster's context carries no shader output.
          if (!('shader' in context)) return context.createDefaultMaterial();
          const material = receives
            ? new THREE.MeshLambertNodeMaterial(textDraw)
            : new THREE.MeshBasicNodeMaterial(textDraw);
          material.positionNode = context.position.add(TSL.vec3(0, -offset, 0));
          material.colorNode = context.shader.color;
          material.opacityNode = context.shader.opacity.mul(fade);
          // The quads carry no normals; the text faces the camera.
          if (receives) material.normalNode = TSL.vec3(0, 0, 1);
          return material;
        },
        { boundsPadding: offset },
      );
      // One material for the whole row, so its texts keep sharing a draw.
      for (const text of inRow ? row : [caster]) text.material = drawn;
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
      scene.add(group, ...(bystander === undefined ? [] : [bystander]));
    } else {
      scene.add(...(bystander === undefined ? row : [caster, bystander]));
    }
    /** The objects whose flag a case sets: the caster or its group, or the flagged columns of a row. */
    const flag = (name: 'castShadow' | 'receiveShadow', columns: readonly number[] | undefined): void => {
      if (!inRow) (group ?? caster!)[name] = columns !== undefined;
      else for (const [column, text] of row.entries()) text[name] = columns?.includes(column) ?? false;
    };
    /** Whether a frame column belongs to a text that is flagged. */
    const flaggedColumn = (x: number, columns: readonly number[] = flagged): boolean =>
      inRow ? columns.includes(Math.floor(x / columnWidth)) : x < bystanderColumn;
    wall.position.set(width / 2, -height / 2, -wallDepth);
    wall.receiveShadow = true;
    const light = createLight(scenario);
    light.castShadow = true;
    light.shadow.mapSize.set(2048, 2048);
    // A variance map also draws its receivers, so the wall needs a bias not to shade itself.
    if (scenario === 'vsm') light.shadow.bias = -0.01;
    scene.add(wall, light);
    if (receives) {
      // Its shadow falls `occluderDepth` lower on the text's plane, over the caster's rows; it is itself above the
      // camera's view. The light is raised until the lit text saturates, so its ink reads as it does unlit.
      occluder.position.set(occluderWidth / 2, occluderDepth - 44, occluderDepth);
      light.intensity = 6;
      occluder.castShadow = true;
      scene.add(occluder);
    }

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
    const frame = (): Promise<Frame> =>
      new Promise((resolve, reject) => {
        const render = (): void => {
          renderer.setAnimationLoop(null).catch(reject);
          try {
            renderer.setRenderTarget(target!);
            renderer.setClearColor(0x000000, 1);
            renderer.clear();
            renderer.render(scene, camera);
            const drawCalls = renderer.info.render.drawCalls;
            let meshes = 0;
            let textDraws = 0;
            const casting: THREE.Mesh[] = [];
            scene.traverseVisible((object) => {
              if (!(object instanceof THREE.Mesh)) return;
              meshes += 1;
              if (object !== occluder && object !== wall) textDraws += 1;
              if (object.castShadow && object !== occluder) casting.push(object);
            });
            read().then((pixels) => resolve({ pixels, drawCalls, meshes, casting, textDraws }), reject);
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        };
        renderer.setAnimationLoop(render).catch(reject);
      });

    // The text alone over black: its own coverage is the shape its shadow must have.
    wall.visible = false;
    const inkFrame = (await frame()).pixels;
    const failures: string[] = [];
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
        // A row that receives is judged on every text's ink; a shadow is judged against the casters' ink alone.
        if (value < 128 || !(scenario === 'receive-interleaved' || flaggedColumn(x))) continue;
        ink[y * width + x] = 1;
        inkPixels += 1;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    const inkBoxPixels = inkPixels === 0 ? 0 : (right - left + 1) * (bottom - top + 1);
    if (inkPixels < 300) failures.push(`the caster draws only ${String(inkPixels)} ink pixels`);

    if (receives) {
      // The lit text over black, under the other object's shadow: without the flag Three compiles no shadow into
      // the text's material, and with it the ink of a text that receives goes dark where the shadow falls.
      const idle = await frame();
      flag('receiveShadow', flagged);
      const receiving = await frame();
      flag('receiveShadow', undefined);
      const after = await frame();
      /**
       * Ink pixels in the shadow of a frame's receivers, those of them that are dark, and dark ink that should be
       * lit: right of the occluder's edge, or in a row, the ink of a text that does not receive.
       */
      const judge = (pixels: Uint8Array, columns: readonly number[]) => {
        let shadedInk = 0;
        let shadedDark = 0;
        let litDark = 0;
        for (let index = 0; index < ink.length; index += 1) {
          if (ink[index] === 0) continue;
          const x = index % width;
          const dark = pixels[index * 4]! < 64;
          if (inRow ? flaggedColumn(x, columns) : x < occluderRight - 4) {
            shadedInk += 1;
            if (dark) shadedDark += 1;
          } else if ((inRow || x >= occluderRight + 4) && dark) {
            litDark += 1;
          }
        }
        return { shadedInk, shadedDark, litDark };
      };
      let idleDark = 0;
      for (let index = 0; index < ink.length; index += 1) {
        if (ink[index] === 1 && (idle.pixels[index * 4]! < 128 || after.pixels[index * 4]! < 128)) idleDark += 1;
      }
      const { shadedInk, shadedDark, litDark } = judge(receiving.pixels, flagged);
      if (idleDark !== 0) failures.push(`${String(idleDark)} ink pixels are dark while the text does not receive`);
      if (shadedInk < 300) failures.push(`only ${String(shadedInk)} ink pixels stand in the shadow`);
      if (shadedDark < 0.95 * shadedInk) {
        failures.push(`receiveShadow darkened ${String(shadedDark)} of ${String(shadedInk)} shadowed ink pixels`);
      }
      if (litDark !== 0) failures.push(`${String(litDark)} ink pixels outside the shadow went dark`);
      if (receiving.casting.length !== 0) failures.push('a text that only receives was drawn as a caster');
      if (inRow) {
        flag('receiveShadow', [alone]);
        const one = await frame();
        const single = judge(one.pixels, [alone]);
        if (single.shadedInk < 100 || single.shadedDark < 0.95 * single.shadedInk) {
          failures.push(
            `one receiver among five darkened ${String(single.shadedDark)} of ${String(single.shadedInk)} of its ink pixels`,
          );
        }
        if (single.litDark !== 0) {
          failures.push(`${String(single.litDark)} ink pixels of texts beside the one receiver went dark`);
        }
        flag('receiveShadow', flagged);
        const again = await frame();
        let changed = 0;
        for (let index = 0; index < ink.length; index += 1) {
          if (receiving.pixels[index * 4] !== again.pixels[index * 4]) changed += 1;
        }
        if (changed !== 0) failures.push(`${String(changed)} pixels differ once every other text receives again`);
        flag('receiveShadow', undefined);
        for (const [state, taken] of Object.entries({ idle, receiving, after, one, again })) {
          if (taken.textDraws !== 1) {
            failures.push(`the row is ${String(taken.textDraws)} draws in the ${state} frame, not one`);
          }
        }
        if (one.drawCalls !== receiving.drawCalls || again.drawCalls !== receiving.drawCalls) {
          failures.push('the draw calls of a receiving frame depend on which texts receive');
        }
        if (after.drawCalls !== idle.drawCalls) failures.push('the draw calls did not return once nothing receives');
      }
      return {
        backend,
        technique,
        transformMode,
        scenario,
        inkPixels,
        inkBoxPixels,
        shadowPixels: shadedDark,
        overlap: shadedInk === 0 ? 0 : shadedDark / shadedInk,
        idlePixels: idleDark,
        idleDrawCalls: idle.drawCalls,
        castDrawCalls: receiving.drawCalls,
        shadowDrawCalls: 0,
        lightFaces: 1,
        textDraws: receiving.textDraws,
        failures,
        images: capture ? { idle: png(idle.pixels), cast: png(receiving.pixels) } : undefined,
      };
    }

    wall.visible = true;
    const idleBefore = await frame();
    flag('castShadow', flagged);
    const casting = await frame();
    flag('castShadow', undefined);
    const idleAfter = await frame();
    flag('castShadow', flagged);
    const recast = await frame();

    /** Where the light projects a point of the text's plane onto the wall, inverted: the source of a wall pixel. */
    const source = projectedSource(light);
    const darkened = (pixels: Uint8Array, index: number): boolean =>
      covered[index] === 0 && pixels[index * 4]! < idleBefore.pixels[index * 4]! / 2;
    /** Wall pixels dark in one of two frames and not the other. */
    const difference = (a: Uint8Array, b: Uint8Array): number => {
      let count = 0;
      for (let index = 0; index < ink.length; index += 1) if (darkened(a, index) !== darkened(b, index)) count += 1;
      return count;
    };
    const dark = (pixels: Uint8Array): number => {
      let count = 0;
      for (let index = 0; index < ink.length; index += 1) if (darkened(pixels, index)) count += 1;
      return count;
    };
    let unlit = 0;
    let idlePixels = 0;
    let shadowPixels = 0;
    let expectedPixels = 0;
    const shadowMask = new Uint8Array(width * height);
    const expectedMask = new Uint8Array(width * height);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = y * width + x;
        if (covered[index] === 0 && idleBefore.pixels[index * 4]! < minimumLit) unlit += 1;
        if (darkened(idleAfter.pixels, index)) idlePixels += 1;
        const [sx, sy] = source(x, y);
        if (darkened(casting.pixels, index)) {
          shadowMask[index] = 1;
          shadowPixels += 1;
        }
        if (sx >= 0 && sx < width && sy >= 0 && sy < height && ink[sy * width + sx] === 1) {
          expectedMask[index] = 1;
          expectedPixels += 1;
        }
      }
    }
    // A translation maps pixels to pixels, so the directional shadow is compared exactly, as intersection over
    // union. A scaled shadow is compared with a one-bit mask enlarged at whole pixels, whose edge is only known to
    // within a pixel, so it is the share of both shapes' pixels that have the other shape within a pixel.
    const overlap =
      light instanceof THREE.DirectionalLight
        ? intersectionOverUnion(shadowMask, expectedMask)
        : agreementWithinOnePixel(shadowMask, expectedMask);

    // A wall lit everywhere before the flag is set is a wall nothing casts on: a shadow would leave it dark there.
    if (unlit !== 0) failures.push(`${String(unlit)} wall pixels are not lit before anything casts`);
    if (expectedPixels < 0.9 * inkPixels) failures.push('the expected shadow leaves the frame');
    if (idlePixels !== 0) failures.push(`${String(idlePixels)} wall pixels are dark after castShadow was cleared`);
    if (shadowPixels === 0) failures.push('castShadow darkened nothing');
    if (overlap < minimumOverlap) {
      failures.push(`the shadow overlaps the projected ink by ${overlap.toFixed(3)}, below ${String(minimumOverlap)}`);
    }
    if (shadowPixels > maximumBoxFill * inkBoxPixels) {
      failures.push(
        `the shadow fills ${(shadowPixels / inkBoxPixels).toFixed(3)} of the ink box: counters and gaps are not lit`,
      );
    }
    const toggled = difference(casting.pixels, recast.pixels);
    if (toggled !== 0) failures.push(`${String(toggled)} wall pixels differ after castShadow went off and on again`);

    // The main pass draws every visible mesh once; whatever else a frame draws, its shadow passes drew. A frame
    // that casts nothing still runs them (a variance map draws its receivers and its blur), so the casting text's
    // share is the difference.
    const shadowDrawCalls = casting.drawCalls - casting.meshes - (idleBefore.drawCalls - idleBefore.meshes);
    const lightFaces = casting.casting.reduce((count, mesh) => count + facesSeeing(light, mesh), 0);
    if (casting.casting.length === 0) failures.push('no draw mesh carries castShadow');
    if (idleBefore.casting.length !== 0 || idleAfter.casting.length !== 0) {
      failures.push('a draw mesh carries castShadow while nothing casts');
    }
    if (shadowDrawCalls !== lightFaces) {
      failures.push(
        `the shadow passes drew the casting text ${String(shadowDrawCalls)} times for ${String(lightFaces)} light faces`,
      );
    }
    if (recast.drawCalls !== casting.drawCalls) failures.push('the draw calls changed after the flag went off and on');
    if (idleAfter.drawCalls !== idleBefore.drawCalls) {
      failures.push('the draw calls did not return once nothing casts');
    }

    if (inRow) {
      // Under this light a shadow falls straight down its own column, so a text that does not cast leaves its
      // column of the wall lit even though it shares the casters' draw.
      const strayIn = (pixels: Uint8Array, columns: readonly number[]): number => {
        let count = 0;
        for (let index = 0; index < ink.length; index += 1) {
          if (!flaggedColumn(index % width, columns) && darkened(pixels, index)) count += 1;
        }
        return count;
      };
      const stray = strayIn(casting.pixels, flagged);
      if (stray !== 0) failures.push(`${String(stray)} wall pixels are dark under texts that do not cast`);
      const formats = scenario === 'mixed' ? 2 : 1;
      for (const [state, taken] of Object.entries({ idleBefore, casting, idleAfter, recast })) {
        if (taken.textDraws !== formats) {
          failures.push(`the row is ${String(taken.textDraws)} draws in the ${state} frame, not ${String(formats)}`);
        }
      }
      if (casting.casting.length !== formats) {
        failures.push(`${String(casting.casting.length)} draws cast for casters in ${String(formats)} formats`);
      }

      flag('castShadow', [alone]);
      const one = await frame();
      const oneShadow = dark(one.pixels);
      const oneStray = strayIn(one.pixels, [alone]);
      if (oneShadow < 100) failures.push(`one caster among five darkens only ${String(oneShadow)} wall pixels`);
      if (oneStray !== 0) failures.push(`${String(oneStray)} wall pixels are dark beside the one caster's column`);
      if (one.textDraws !== formats) failures.push('one caster among five changed the draws of the row');
      // Only the draw that holds the caster reaches the shadow pass, whatever the other formats draw.
      const oneShadowDraws = one.drawCalls - one.meshes - (idleBefore.drawCalls - idleBefore.meshes);
      if (one.casting.length !== 1 || oneShadowDraws !== 1) {
        failures.push(
          `one caster among five put ${String(one.casting.length)} draws in the shadow pass, drawn ${String(oneShadowDraws)} times`,
        );
      }
      flag('castShadow', flagged);
      const again = await frame();
      const changed = difference(casting.pixels, again.pixels);
      if (changed !== 0) failures.push(`${String(changed)} wall pixels differ once every other text casts again`);
      if (again.drawCalls !== casting.drawCalls) failures.push('the draw calls changed across the toggle sequence');
    }

    if (scenario === 'opacity') {
      for (const opacity of [0.6, 0.5]) {
        caster.set({ style: { ...style, opacity } });
        const changed = difference(casting.pixels, (await frame()).pixels);
        if (changed !== 0) {
          failures.push(`opacity ${String(opacity)} changed ${String(changed)} pixels of the opaque text's shadow`);
        }
      }
      caster.set({ style: { ...style, opacity: 0.49 } });
      const faint = dark((await frame()).pixels);
      if (faint !== 0) failures.push(`opacity 0.49 still darkens ${String(faint)} wall pixels`);
    }
    if (scenario === 'fade') {
      fade.value = 0.1;
      const faded = dark((await frame()).pixels);
      if (faded !== 0) failures.push(`a material drawing at a tenth of its opacity darkens ${String(faded)} pixels`);
      fade.value = 1;
      const restored = difference(casting.pixels, (await frame()).pixels);
      if (restored !== 0) failures.push(`${String(restored)} pixels differ once the material is opaque again`);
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
      idleDrawCalls: idleBefore.drawCalls,
      castDrawCalls: casting.drawCalls,
      shadowDrawCalls,
      lightFaces,
      textDraws: casting.textDraws,
      failures,
      images: capture ? { idle: png(idleBefore.pixels), cast: png(casting.pixels) } : undefined,
    };
  } finally {
    renderer.setRenderTarget(null);
    target?.dispose();
    wall.geometry.dispose();
    wall.material.dispose();
    occluder.geometry.dispose();
    occluder.material.dispose();
    if (!inRow) caster?.dispose();
    bystander?.dispose();
    for (const text of row) text.dispose();
    group?.dispose();
    if (root !== undefined) disposeBenchmarkThreeRoot(root);
    font?.dispose();
    secondFont?.dispose();
    await disposeConfiguredRenderer(renderer);
  }
}

/** A shadow of the ink overlaps its projection almost exactly; a shadow of the quads overlaps it by about half. */
const minimumOverlap = 0.85;
/** Ink leaves counters and gaps between letters lit; a shadow of the quads fills its box. */
const maximumBoxFill = 0.75;
/** Thick enough that the pixel row its edge falls in is a small part of the rectangle. */
const underlineThickness = 6;
/** The least an uncovered wall pixel reads when lit, under every light of the probe. */
const minimumLit = 40;
/** `receive`: the occluder's shadow covers the text's plane left of this column, from this far in front of it. */
const occluderRight = 100;
const occluderDepth = 200;
/** The row cases: one glyph per column, each well inside its column at either font size. */
const rowGlyphs = ['B', 'O', '8', 'D', 'Q'] as const;
const columnWidth = width / rowGlyphs.length;
/** What every caller material of the probe shares with the default text material. */
const textDraw = { depthTest: false, depthWrite: false, side: THREE.DoubleSide, transparent: true } as const;

function intersectionOverUnion(a: Uint8Array, b: Uint8Array): number {
  let intersection = 0;
  let union = 0;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] === 1 && b[index] === 1) intersection += 1;
    if (a[index] === 1 || b[index] === 1) union += 1;
  }
  return union === 0 ? 0 : intersection / union;
}

/** The share of the pixels of two masks that have a pixel of the other mask on them or beside them. */
function agreementWithinOnePixel(a: Uint8Array, b: Uint8Array): number {
  const near = (mask: Uint8Array, x: number, y: number): boolean => {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height && mask[ny * width + nx] === 1) return true;
      }
    }
    return false;
  };
  let matched = 0;
  let total = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (a[index] === 1) {
        total += 1;
        if (near(b, x, y)) matched += 1;
      }
      if (b[index] === 1) {
        total += 1;
        if (near(a, x, y)) matched += 1;
      }
    }
  }
  return total === 0 ? 0 : matched / total;
}

type ProbeLight = THREE.DirectionalLight | THREE.SpotLight | THREE.PointLight;

function createLight(scenario: TextShadowCase): ProbeLight {
  if (scenario === 'point') {
    const light = new THREE.PointLight(0xffffff, 4e5, 0, 2);
    light.position.set(width / 2, -height / 2 + 300, 300);
    Object.assign(light.shadow.camera, { near: 50, far: 2_000 });
    return light;
  }
  const light =
    scenario === 'spot'
      ? new THREE.SpotLight(0xffffff, 4e5, 0, Math.PI / 4, 0, 2)
      : new THREE.DirectionalLight(0xffffff, 2);
  light.target.position.set(width / 2, -height / 2, 0);
  light.target.updateMatrixWorld();
  light.position.set(width / 2, -height / 2 + 400, 400);
  if (light instanceof THREE.SpotLight) Object.assign(light.shadow.camera, { near: 50, far: 2_000 });
  else Object.assign(light.shadow.camera, { left: -280, right: 280, top: 280, bottom: -280, near: 1, far: 1_200 });
  return light;
}

/**
 * The point of the text's plane whose shadow falls on a wall pixel. A directional light at 45 degrees moves the ink
 * down by the wall's distance; a light at a point scales it about that point by the ratio of the two distances.
 */
function projectedSource(light: ProbeLight): (x: number, y: number) => readonly [number, number] {
  if (light instanceof THREE.DirectionalLight) return (x, y) => [x, y - wallDepth];
  const scale = light.position.z / (light.position.z + wallDepth);
  // The camera maps world (x, y) to pixel (x, -y).
  const lightX = light.position.x;
  const lightY = -light.position.y;
  return (x, y) => [Math.round(lightX + (x - lightX) * scale), Math.round(lightY + (y - lightY) * scale)];
}

/**
 * How many shadow-map faces of a light see a mesh: one for a directional or spot light, and for a point light each
 * of the six 90-degree faces of its cube whose frustum meets the mesh's bounding sphere, which is Three's own cull.
 */
function facesSeeing(light: ProbeLight, mesh: THREE.Mesh): number {
  if (!(light instanceof THREE.PointLight)) return 1;
  const face = new THREE.PerspectiveCamera(90, 1, light.shadow.camera.near, light.shadow.camera.far);
  const frustum = new THREE.Frustum();
  let faces = 0;
  for (const [x, y, z] of [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ] as const) {
    face.position.copy(light.position);
    face.up.set(0, y === 0 ? 1 : 0, y === 0 ? 0 : 1);
    face.lookAt(light.position.x + x, light.position.y + y, light.position.z + z);
    face.updateMatrixWorld();
    frustum.setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(face.projectionMatrix, face.matrixWorldInverse),
      face.coordinateSystem,
    );
    if (frustum.intersectsObject(mesh)) faces += 1;
  }
  return faces;
}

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
