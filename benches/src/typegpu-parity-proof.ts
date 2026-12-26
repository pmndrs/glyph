// Real-device proof for the direct TypeGPU renderer: the same scenes through `@pmndrs/glyph/typegpu` and through the
// Three MSDF path at the same camera, read back as pixels, plus draw/bind-group/upload counters and frame timings.
import { glyph, type FontFace, type msdf } from '@pmndrs/glyph';
import { decorationSchema } from '@pmndrs/glyph/core';
import { defineTextMaterial, defineThreeConfig } from '@pmndrs/glyph/three';
import { defineTypeGpuConfig, type TypeGpuHandle, type TypeGpuText } from '@pmndrs/glyph/typegpu';
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';
import tgpu, { d, std } from 'typegpu';

import {
  base64,
  createThreeSceneRenderer,
  DEVANAGARI,
  HEIGHT,
  labelScene,
  loadSceneFonts,
  rgbaToPng,
  SAMPLE,
  sceneContent,
  scenes,
  unbase64,
  WIDTH,
  type Scene,
} from './parity-scenes';
import type { Counters, FontCost, GlyphInfoProof, ParityPerf, ParityProof } from './typegpu-parity-contract';

/** The glyph-info callbacks shrink every glyph to this about its origin and drop odd-indexed glyphs this far. */
const FACTS_SCALE = 0.75;
const FACTS_DROP = 26;
/** Pixels a drawn glyph must show with its own index and origin; a thin stem at the smallest size has more. */
const FACTS_MINIMUM_PIXELS = 6;

const counters = emptyCounters();
installCounters();
window.typegpuParity = start();

function emptyCounters(): Counters {
  return {
    draws: 0,
    setBindGroup: 0,
    setPipeline: 0,
    setVertexBuffer: 0,
    createBindGroup: 0,
    createBuffer: 0,
    createTexture: 0,
    createShaderModule: 0,
    createRenderPipeline: 0,
    writeBuffer: 0,
    writeBufferBytes: 0,
    writeTexture: 0,
    writeTextureBytes: 0,
    bufferBytes: 0,
    textureBytes: 0,
  };
}
function resetCounters(): void {
  Object.assign(counters, emptyCounters());
}
function snapshot(): Counters {
  return { ...counters };
}

/** Counts what the renderer asks of the device. Installed on the prototypes, so TypeGPU's own calls are seen. */
function installCounters(): void {
  type Method = (this: unknown, ...values: never[]) => unknown;
  const wrap = (prototype: object, name: string, count: (values: readonly unknown[]) => void): void => {
    const target = prototype as Record<string, Method>;
    const original = target[name]!;
    target[name] = function (this: unknown, ...values: never[]) {
      count(values);
      return original.apply(this, values);
    };
  };
  const pass = GPURenderPassEncoder.prototype;
  wrap(pass, 'draw', () => (counters.draws += 1));
  wrap(pass, 'setBindGroup', () => (counters.setBindGroup += 1));
  wrap(pass, 'setPipeline', () => (counters.setPipeline += 1));
  wrap(pass, 'setVertexBuffer', () => (counters.setVertexBuffer += 1));
  const device = GPUDevice.prototype;
  wrap(device, 'createBindGroup', () => (counters.createBindGroup += 1));
  wrap(device, 'createBuffer', ([descriptor]) => {
    counters.createBuffer += 1;
    counters.bufferBytes += (descriptor as GPUBufferDescriptor).size;
  });
  wrap(device, 'createTexture', ([descriptor]) => {
    counters.createTexture += 1;
    const { size, format } = descriptor as GPUTextureDescriptor;
    const [width, height, layers] = extent(size);
    counters.textureBytes += width * height * layers * (format === 'r8unorm' ? 1 : 4);
  });
  wrap(device, 'createShaderModule', () => (counters.createShaderModule += 1));
  wrap(device, 'createRenderPipeline', () => (counters.createRenderPipeline += 1));
  const queue = GPUQueue.prototype;
  wrap(queue, 'writeBuffer', ([, , data, , size]) => {
    counters.writeBuffer += 1;
    counters.writeBufferBytes += (size as number | undefined) ?? (data as ArrayBufferView).byteLength;
  });
  wrap(queue, 'writeTexture', ([, , , size]) => {
    counters.writeTexture += 1;
    const [width, height, layers] = extent(size as GPUExtent3D);
    counters.writeTextureBytes += width * height * layers * 4;
  });
}

async function start(): Promise<ParityProof> {
  const adapter = await navigator.gpu.requestAdapter();
  if (adapter === null) throw new Error('WebGPU adapter is unavailable');
  const timestamps = adapter.features.has('timestamp-query');
  const device = await adapter.requestDevice({ requiredFeatures: timestamps ? ['timestamp-query'] : [] });
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
  const root = tgpu.initFromDevice({ device });
  await glyph.init();

  const sceneFonts = await loadSceneFonts();
  const { fonts, spanFonts } = sceneFonts;

  const format = 'rgba8unorm';
  const matrix = root.createUniform(d.mat4x4f);
  const flat = glyph.handle('typegpu-parity:flat', defineTypeGpuConfig({ root, format }));
  const flatSdf = glyph.handle('typegpu-parity:flat-sdf', defineTypeGpuConfig({ root, format, msdfAtlas: 'sdf' }));
  const flatNearest = glyph.handle(
    'typegpu-parity:flat-nearest',
    defineTypeGpuConfig({ root, format, bitmapFilter: 'nearest' }),
  );
  const flatMinified = glyph.handle(
    'typegpu-parity:flat-minified',
    defineTypeGpuConfig({ root, format, msdfMinification: true }),
  );
  const flatMinifiedSdf = glyph.handle(
    'typegpu-parity:flat-minified-sdf',
    defineTypeGpuConfig({ root, format, msdfAtlas: 'sdf', msdfMinification: true }),
  );
  const perspectiveConfig: Parameters<typeof defineTypeGpuConfig>[0] = {
    root,
    format,
    transformPosition: (position) => {
      'use gpu';
      return std.mul(matrix.$, d.vec4f(position.x, -position.y, position.z, 1));
    },
  };
  const flatMinifiedInfo = glyph.handle(
    'typegpu-parity:flat-minified-info',
    defineTypeGpuConfig({ root, format, glyphInfo: true, msdfMinification: true }),
  );
  const projected = glyph.handle('typegpu-parity:projected', defineTypeGpuConfig(perspectiveConfig));
  const projectedMinified = glyph.handle(
    'typegpu-parity:projected-minified',
    defineTypeGpuConfig({ ...perspectiveConfig, msdfMinification: true }),
  );
  // A config that publishes glyph info: every glyph shrinks about its own origin and odd ones drop, and the
  // colour is the glyph's index and origin, so both stages' info can be read back out of the pixels.
  const info = glyph.handle(
    'typegpu-parity:glyph-info',
    defineTypeGpuConfig({
      root,
      format,
      glyphInfo: true,
      transformPosition: (position, viewport, glyphIndex, glyphOrigin) => {
        'use gpu';
        const scaled = glyphOrigin.add(position.xy.sub(glyphOrigin).mul(FACTS_SCALE));
        const moved = d.vec2f(scaled.x, scaled.y + d.f32(glyphIndex % 2) * FACTS_DROP);
        return d.vec4f((moved.x * 2) / viewport.x - 1, 1 - (moved.y * 2) / viewport.y, position.z, 1);
      },
      transformColor: (color, _fragmentPosition, glyphIndex, glyphOrigin) => {
        'use gpu';
        // Every pixel at least half covered is written whole, so a value is never blended away: the Bitmap strike is
        // drawn shrunk and filtered, and a thin stem of it need not cover any pixel fully.
        return d.vec4f(
          d.f32(glyphIndex + 1) / 255,
          glyphOrigin.x / WIDTH,
          glyphOrigin.y / HEIGHT,
          std.step(0.5, color.a),
        );
      },
    }),
  );
  // The colours of `info` without its motion, so an underline stays where Three's is.
  const painted = glyph.handle(
    'typegpu-parity:glyph-info-paint',
    defineTypeGpuConfig({
      root,
      format,
      glyphInfo: true,
      transformColor: (color, _fragmentPosition, glyphIndex, glyphOrigin) => {
        'use gpu';
        return d.vec4f(d.f32(glyphIndex + 1) / 255, glyphOrigin.x / WIDTH, glyphOrigin.y / HEIGHT, color.a);
      },
    }),
  );
  const target = device.createTexture({
    size: [WIDTH, HEIGHT],
    format,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const targetView = target.createView();
  const readback = device.createBuffer({
    size: WIDTH * HEIGHT * 4,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const querySet = timestamps ? device.createQuerySet({ type: 'timestamp', count: 2 }) : undefined;
  const queryResolve = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
  });
  const queryRead = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });

  const encodeFrame = (handle: TypeGpuHandle, timed = false): GPUCommandEncoder => {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: targetView, clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' }],
      ...(timed && querySet !== undefined
        ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } }
        : {}),
    });
    handle.draw(pass, { width: WIDTH, height: HEIGHT });
    pass.end();
    return encoder;
  };
  const frame = (handle: TypeGpuHandle): void => {
    device.queue.submit([encodeFrame(handle).finish()]);
  };
  const readPixels = async (handle: TypeGpuHandle): Promise<Uint8Array> => {
    const encoder = encodeFrame(handle);
    encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: WIDTH * 4 }, [WIDTH, HEIGHT]);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const bytes = new Uint8Array(readback.getMappedRange()).slice();
    readback.unmap();
    return bytes;
  };

  const three = await createThreeSceneRenderer(sceneFonts);
  const { renderer, target: threeTarget, pixelCamera } = three;
  const threeMsdf = glyph.handle('typegpu-parity:three', defineThreeConfig({}));
  const threeSdf = glyph.handle('typegpu-parity:three-sdf', defineThreeConfig({ msdfAtlas: 'sdf' }));
  const threeNearest = glyph.handle('typegpu-parity:three-nearest', defineThreeConfig({ bitmapFilter: 'nearest' }));
  const threeMinified = glyph.handle('typegpu-parity:three-minified', defineThreeConfig({ msdfMinification: true }));
  const threeMinifiedSdf = glyph.handle(
    'typegpu-parity:three-minified-sdf',
    defineThreeConfig({ msdfAtlas: 'sdf', msdfMinification: true }),
  );
  // Indexed transform mode, the default: the case where a material reading both values binds the most storage.
  const threeInfo = glyph.handle('typegpu-parity:three-info', defineThreeConfig({ glyphInfo: true }));

  async function captureThree(scene: Scene): Promise<Uint8Array> {
    const handle =
      scene.minification === true
        ? scene.sdf === true
          ? threeMinifiedSdf
          : threeMinified
        : scene.sdf === true
          ? threeSdf
          : scene.nearest === true
            ? threeNearest
            : threeMsdf;
    const { pixels, clip } = await three.capture(scene, handle);
    if (scene.perspective === true) matrix.write(clip.elements);
    return pixels;
  }

  function mount(handle: TypeGpuHandle, scene: Scene): TypeGpuText[] {
    return scene.items.map((item) =>
      handle.createText({
        font: fonts[item.font],
        ...sceneContent(item, spanFonts),
        position: [item.x, item.y],
        ...(scene.snapped === true ? { pixelSnapping: true } : {}),
      }),
    );
  }

  async function captureTypeGpu(scene: Scene): Promise<{ pixels: Uint8Array; gpuMs: number | undefined }> {
    const handle =
      scene.perspective === true
        ? scene.minification === true
          ? projectedMinified
          : projected
        : scene.glyphInfo === true
          ? flatMinifiedInfo
          : scene.minification === true
            ? scene.sdf === true
              ? flatMinifiedSdf
              : flatMinified
            : scene.sdf === true
              ? flatSdf
              : scene.nearest === true
                ? flatNearest
                : flat;
    const texts = mount(handle, {
      ...scene,
      items: scene.items.slice(0, scene.grownFrom).map((item) => {
        const moved =
          scene.movedFrom === undefined
            ? item
            : { ...item, x: item.x + scene.movedFrom[0], y: item.y + scene.movedFrom[1] };
        return scene.arriving === true ? { ...moved, text: item.text.slice(0, 1) } : moved;
      }),
    });
    try {
      glyph.shape();
      frame(handle);
      if (scene.grownFrom !== undefined) {
        for (let from = scene.grownFrom; from < scene.items.length; from += 16) {
          texts.push(...mount(handle, { ...scene, items: scene.items.slice(from, from + 16) }));
          glyph.shape();
          frame(handle);
        }
      }
      if (scene.movedFrom !== undefined) {
        const [dx, dy] = scene.movedFrom;
        for (let step = 1; step <= 12; step += 1) {
          const remaining = 1 - step / 12;
          for (const [index, item] of scene.items.entries()) {
            texts[index]!.update({ position: [item.x + dx * remaining, item.y + dy * remaining] });
          }
          if (step === 6) glyph.shape();
          frame(handle);
        }
      }
      if (scene.arriving === true) {
        for (let step = 1; step <= 6; step += 1) {
          for (const [index, item] of scene.items.entries()) {
            texts[index]!.update({ text: item.text.slice(0, Math.ceil((item.text.length * step) / 6)) });
          }
          glyph.shape();
          frame(handle);
        }
      }
      await device.queue.onSubmittedWorkDone();
      if (errors.length !== 0) throw new Error(errors.splice(0).join('\n'));
      const pixels = await readPixels(handle);
      return { pixels, gpuMs: await gpuPass(handle) };
    } finally {
      for (const text of texts) text.dispose();
      glyph.shape();
    }
  }

  const median = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const measured = (work: () => void): Counters & { ms: number } => {
    resetCounters();
    const started = performance.now();
    work();
    const ms = performance.now() - started;
    return { ...snapshot(), ms };
  };

  /** Median render-pass time over 60 frames by timestamp query; undefined without the feature. */
  async function gpuPass(handle: TypeGpuHandle): Promise<number | undefined> {
    if (querySet === undefined) return undefined;
    const samples: number[] = [];
    for (let index = 0; index < 60; index += 1) {
      const encoder = encodeFrame(handle, true);
      encoder.resolveQuerySet(querySet, 0, 2, queryResolve, 0);
      encoder.copyBufferToBuffer(queryResolve, 0, queryRead, 0, 16);
      device.queue.submit([encoder.finish()]);
      await queryRead.mapAsync(GPUMapMode.READ);
      const [begin, end] = new BigUint64Array(queryRead.getMappedRange().slice(0));
      queryRead.unmap();
      samples.push(Number(end! - begin!) / 1e6);
    }
    return median(samples);
  }

  /** Device errors arrive asynchronously; naming the phase that just finished locates them. */
  const settle = async (phase: string): Promise<void> => {
    await device.queue.onSubmittedWorkDone();
    if (errors.length !== 0) throw new Error(`${phase}: ${errors.splice(0).join('\n')}`);
  };

  async function perf(labels: number, font: 'inter' | 'latin'): Promise<ParityPerf> {
    // One text is the 72 px "one" scene: the fill-bound case, where fragment cost dominates.
    const base = labels === 1 ? scenes.one! : labelScene(labels);
    const scene: Scene = { items: base.items.map((item) => ({ ...item, font })) };
    let texts: TypeGpuText[] = [];
    const mountCost = measured(() => {
      texts = mount(flat, scene);
      glyph.shape();
      frame(flat);
    });
    await settle('mount');
    try {
      for (let warm = 0; warm < 50; warm += 1) frame(flat);
      await settle('idle frames');
      resetCounters();
      frame(flat);
      const frameCounters = snapshot();

      const cpuSamples: number[] = [];
      for (let batch = 0; batch < 9; batch += 1) {
        const started = performance.now();
        for (let index = 0; index < 200; index += 1) frame(flat);
        cpuSamples.push((performance.now() - started) / 200);
        await device.queue.onSubmittedWorkDone();
      }
      const batchSamples: number[] = [];
      for (let batch = 0; batch < 9; batch += 1) {
        const started = performance.now();
        for (let index = 0; index < 100; index += 1) frame(flat);
        await device.queue.onSubmittedWorkDone();
        batchSamples.push((performance.now() - started) / 100);
      }
      const gpuFrameMs = await gpuPass(flat);

      // One label, same glyph count: alternate two strings of equal length.
      const subject = texts[Math.floor(labels / 2)]!;
      const original = scene.items[Math.floor(labels / 2)]!.text;
      const swapped = `${original.slice(0, -1)}X`;
      const editSamples: number[] = [];
      let edit = measured(() => undefined);
      for (let index = 0; index < 41; index += 1) {
        edit = measured(() => {
          subject.update({ text: index % 2 === 0 ? swapped : original });
          glyph.shape();
          frame(flat);
        });
        editSamples.push(edit.ms);
      }
      await settle('same-count edit');
      // One label, same glyph count, each time with a glyph nothing has drawn yet.
      const drawn = new Set(scene.items.flatMap((item) => [...item.text]));
      drawn.add('X');
      const unseen = [...'ABCDEFGHIJKMNOPQRSTUVWYZcdfghijkmnopqrstuvwxyz'].filter((value) => !drawn.has(value));
      const newGlyphSamples: number[] = [];
      for (const value of unseen.slice(0, 30)) {
        newGlyphSamples.push(
          measured(() => {
            subject.update({ text: `${original.slice(0, -1)}${value}` });
            glyph.shape();
            frame(flat);
          }).ms,
        );
      }
      subject.update({ text: original });
      glyph.shape();
      await settle('never-drawn glyph edit');
      // One label, a different glyph count.
      const countSamples: number[] = [];
      let editCount = measured(() => undefined);
      for (let index = 0; index < 41; index += 1) {
        editCount = measured(() => {
          subject.update({ text: index % 2 === 0 ? `${original} more` : original });
          glyph.shape();
          frame(flat);
        });
        countSamples.push(editCount.ms);
      }
      subject.update({ text: original });
      glyph.shape();
      await settle('count-changing edit');
      // Ten labels move; nothing else changes.
      const moveSamples: number[] = [];
      let move10 = measured(() => undefined);
      for (let index = 0; index < 41; index += 1) {
        move10 = measured(() => {
          for (let moved = 0; moved < 10; moved += 1) {
            const at = Math.floor((moved * labels) / 10);
            const item = scene.items[at]!;
            texts[at]!.update({ position: [item.x + (index % 2), item.y] });
          }
          glyph.shape();
          frame(flat);
        });
        moveSamples.push(move10.ms);
      }
      await settle('move');

      // Double the label count: every capacity crossing on the way is counted.
      const added: TypeGpuText[] = [];
      resetCounters();
      for (let index = 0; index < labels; index += 1) {
        const item = scene.items[index]!;
        added.push(
          flat.createText({
            font: fonts[font],
            text: item.text,
            position: [item.x + 3, item.y + 3],
            style: item.style,
            layout: { wrap: 'none' },
          }),
        );
        if (index % 16 === 15) {
          glyph.shape();
          frame(flat);
        }
      }
      glyph.shape();
      frame(flat);
      // A device error here is reported, not thrown: the remaining measurements stay valid.
      const growthError = await settle('growth').then(
        () => undefined,
        (error: unknown) => String(error),
      );
      const growth = { ...snapshot(), labelsAdded: added.length, error: growthError };
      for (const text of added) text.dispose();
      glyph.shape();
      frame(flat);
      await settle('removal');

      return {
        labels,
        glyphs: texts.reduce((sum, text) => sum + text.measure().glyphCount, 0),
        mount: mountCost,
        frame: frameCounters,
        cpuFrameMs: median(cpuSamples),
        gpuFrameMs,
        batchFrameMs: median(batchSamples),
        edit: { ...edit, ms: median(editSamples) },
        editNewGlyph: {
          medianMs: median([...newGlyphSamples]),
          maxMs: Math.max(...newGlyphSamples),
          count: newGlyphSamples.length,
        },
        editCount: { ...editCount, ms: median(countSamples) },
        move10: { ...move10, ms: median(moveSamples) },
        growth,
      };
    } finally {
      for (const text of texts) text.dispose();
      glyph.shape();
      await device.queue.onSubmittedWorkDone();
    }
  }

  /** Device objects each further MSDF font costs once a first one is drawing: one text per font, all kept. */
  async function fontCosts(): Promise<FontCost[]> {
    const costs: FontCost[] = [];
    const texts: TypeGpuText[] = [];
    try {
      for (const [index, name] of (['inter', 'dancing', 'devanagari'] as const).entries()) {
        const cost = measured(() => {
          texts.push(
            flat.createText({
              font: fonts[name],
              text: name === 'devanagari' ? DEVANAGARI : SAMPLE,
              position: [10, 10 + index * 60],
              style: { fontSize: 32, outline: { color: '#ff3030', width: 1 } },
              layout: { wrap: 'none' },
            }),
          );
          glyph.shape();
          frame(flat);
        });
        await settle(`font ${name}`);
        costs.push({
          font: name,
          shaderModules: cost.createShaderModule,
          pipelines: cost.createRenderPipeline,
          bindGroups: cost.createBindGroup,
          textureBytes: cost.textureBytes,
          bufferBytes: cost.bufferBytes,
        });
      }
      return costs;
    } finally {
      for (const text of texts) text.dispose();
      glyph.shape();
      await device.queue.onSubmittedWorkDone();
    }
  }

  /** Holds every inked glyph of `layout`, drawn at (`left`, `top`), to the pixels the glyph-info shaders wrote. */
  function readGlyphInfo(
    label: string,
    layout: ReturnType<TypeGpuText['glyphs']>,
    left: number,
    top: number,
    pixels: Uint8Array,
    failures: string[],
  ): number {
    let glyphs = 0;
    for (let glyphIndex = 0; glyphIndex < layout.glyphCount; glyphIndex += 1) {
      if (layout.glyphInkWidths[glyphIndex]! <= 0 || layout.glyphInkHeights[glyphIndex]! <= 0) continue;
      glyphs += 1;
      const originX = left + layout.x[glyphIndex]!;
      const originY = top + layout.y[glyphIndex]!;
      const drop = (glyphIndex % 2) * FACTS_DROP;
      const scaledX = (value: number): number => originX + (left + value - originX) * FACTS_SCALE;
      const scaledY = (value: number): number => originY + (top + value - originY) * FACTS_SCALE + drop;
      const x0 = Math.floor(scaledX(layout.glyphInkX[glyphIndex]!));
      const x1 = Math.ceil(scaledX(layout.glyphInkX[glyphIndex]! + layout.glyphInkWidths[glyphIndex]!));
      const y0 = Math.floor(scaledY(layout.glyphInkY[glyphIndex]!));
      const y1 = Math.ceil(scaledY(layout.glyphInkY[glyphIndex]! + layout.glyphInkHeights[glyphIndex]!));
      const expected = [glyphIndex + 1, (originX / WIDTH) * 255, (originY / HEIGHT) * 255] as const;
      let matching = 0;
      for (let y = Math.max(y0, 0); y < Math.min(y1, HEIGHT); y += 1) {
        for (let x = Math.max(x0, 0); x < Math.min(x1, WIDTH); x += 1) {
          const offset = (y * WIDTH + x) * 4;
          if (
            pixels[offset] === expected[0] &&
            Math.abs(pixels[offset + 1]! - expected[1]) <= 1 &&
            Math.abs(pixels[offset + 2]! - expected[2]) <= 1
          ) {
            matching += 1;
          }
        }
      }
      if (matching < FACTS_MINIMUM_PIXELS) {
        failures.push(
          `${label} glyph ${String(glyphIndex)}: ${String(matching)} pixels in [${String(x0)}, ${String(y0)}, ${String(x1)}, ${String(y1)}] carry index ${String(expected[0])} and origin (${originX.toFixed(2)}, ${originY.toFixed(2)})`,
        );
      }
    }
    return glyphs;
  }

  /**
   * Holds every underline under `world` to the pixels a renderer wrote along its middle row: the origin of the
   * line's first glyph everywhere, and an index that runs from that glyph's at the left end to the line's last glyph's
   * at the right end. The rectangles are the ones the draws hold; the indices and origins are `glyphs()` alone.
   * Glyphs draw over an underline, so a pixel a dropped glyph covers is skipped by its colour, not counted.
   */
  function readDecorationInfo(
    label: string,
    world: THREE.Object3D,
    layout: ReturnType<TypeGpuText['glyphs']>,
    left: number,
    top: number,
    pixels: Uint8Array,
    failures: string[],
  ): number {
    const rects: [number, number, number, number][] = [];
    world.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || object.userData.pmndrsGlyphPrimitiveKind !== 'decoration') return;
      const geometry = object.geometry as THREE.InstancedBufferGeometry;
      const rect = geometry.getAttribute(`_pmndrsGlyph_${String(decorationSchema.buffers.rect.id)}`).array;
      const runStart = (object.userData.pmndrsGlyphRunStart as number | undefined) ?? 0;
      for (let record = runStart; record < runStart + geometry.instanceCount; record += 1) {
        rects.push([rect[record * 4]!, rect[record * 4 + 1]!, rect[record * 4 + 2]!, rect[record * 4 + 3]!]);
      }
    });
    rects.sort((a, b) => a[1] - b[1]);
    if (rects.length !== layout.lineCount) {
      failures.push(`${label} decoration: ${String(rects.length)} underlines for ${String(layout.lineCount)} lines`);
      return 0;
    }
    let read = 0;
    for (const [line, [rectLeft, rectTop, width, height]] of rects.entries()) {
      const first = layout.lineGlyphStarts[line]!;
      const last = first + layout.lineGlyphCounts[line]! - 1;
      const origin = [((left + layout.x[first]!) / WIDTH) * 255, ((top + layout.y[first]!) / HEIGHT) * 255] as const;
      const y = Math.floor(top + rectTop + height / 2);
      let matching = 0;
      let lowest = Infinity;
      let highest = -Infinity;
      for (let x = Math.ceil(left + rectLeft); x < Math.floor(left + rectLeft + width); x += 1) {
        const offset = (y * WIDTH + x) * 4;
        const along = (x + 0.5 - (left + rectLeft)) / width;
        const expected = first + along * (last - first) + 1;
        if (
          Math.abs(pixels[offset]! - expected) <= 1 &&
          Math.abs(pixels[offset + 1]! - origin[0]) <= 1 &&
          Math.abs(pixels[offset + 2]! - origin[1]) <= 1
        ) {
          matching += 1;
          lowest = Math.min(lowest, pixels[offset]!);
          highest = Math.max(highest, pixels[offset]!);
        }
      }
      read += matching;
      // Most of the row is the underline itself, and what was read spans both of its ends.
      if (matching < width * 0.6 || lowest > first + 2 || highest < last) {
        failures.push(
          `${label} decoration line ${String(line)}: ${String(matching)} of ${width.toFixed(0)} pixels on row ${String(y)} carry an index from ${String(first + 1)} to ${String(last + 1)} (read ${String(lowest)} to ${String(highest)}) and origin (${origin[0].toFixed(1)}, ${origin[1].toFixed(1)})`,
        );
      }
    }
    return read;
  }

  /**
   * One text per raster format through the TypeGPU glyph-info callbacks, then the same specimen through Three's MSDF
   * path in indexed transform mode with a material that reads both values in both stages. Each drawn glyph must put
   * enough pixels carrying its own index and origin inside the box its ink was scaled and dropped to; the expectation
   * is `glyphs()` alone. Both draw the specimen underlined too, and the same expectation holds their underlines.
   */
  async function glyphInfo(): Promise<GlyphInfoProof> {
    const specimens = [
      { font: 'inter', x: 40.5, y: 30.25, size: 56 },
      { font: 'bitmap', x: 60.25, y: 230.5, size: 32 },
      { font: 'slug', x: 30.75, y: 400.25, size: 56 },
    ] as const;
    const specimen = 'To wave ME\nline two';
    const texts = specimens.map(({ font, x, y, size }) =>
      info.createText({
        font: fonts[font] as FontFace<typeof msdf>,
        text: specimen,
        position: [x, y],
        style: { fontSize: size, color: '#ffffff' },
      }),
    );
    const failures: string[] = [];
    let glyphs = 0;
    let decorationPixels = 0;
    try {
      glyph.shape();
      const pixels = await readPixels(info);
      for (const [index, text] of texts.entries()) {
        const { font, x: left, y: top } = specimens[index]!;
        glyphs += readGlyphInfo(`typegpu ${font}`, text.glyphs(), left, top, pixels, failures);
      }
    } finally {
      for (const text of texts) text.dispose();
      glyph.shape();
    }

    const [left, top] = [40.5, 30.25];
    const world = new THREE.Scene();
    const label = threeInfo.createText({
      font: fonts.inter as FontFace<typeof msdf>,
      text: specimen,
      style: { fontSize: 56, color: '#ffffff', decoration: { underline: true, color: '#ffffff' } },
      layout: { wrap: 'none' },
      material: defineTextMaterial(
        (context) => {
          const material = context.createDefaultMaterial();
          if (context.kind === 'decoration') {
            // An underline stays where it is and is painted with the info of the glyphs it runs under.
            material.colorNode = TSL.vec3(
              TSL.float(context.glyphIndex).add(1).div(255),
              context.glyphOrigin.x.add(left).div(WIDTH),
              context.glyphOrigin.y.negate().add(top).div(HEIGHT),
            );
            return material;
          }
          if (context.format !== 'pmndrs.msdf') return material;
          const { glyphIndex, glyphOrigin, paragraphPosition, position } = context;
          // The same shrink about the origin and drop of odd glyphs, in +Y-up paragraph units.
          const fromOrigin = paragraphPosition.sub(glyphOrigin);
          const drop = TSL.float(glyphIndex.mod(2)).mul(-FACTS_DROP);
          material.positionNode = position.add(fromOrigin.mul(FACTS_SCALE - 1)).add(TSL.vec3(0, drop, 0));
          material.colorNode = TSL.vec3(
            TSL.float(glyphIndex.add(1)).div(255),
            glyphOrigin.x.add(left).div(WIDTH),
            glyphOrigin.y.negate().add(top).div(HEIGHT),
          );
          return material;
        },
        { frustumCulled: false },
      ),
    });
    try {
      label.position.set(left, -top, 0);
      world.add(label);
      glyph.shape();
      renderer.render(world, pixelCamera);
      const read = await renderer.readRenderTargetPixelsAsync(threeTarget, 0, 0, WIDTH, HEIGHT);
      const pixels = new Uint8Array(read.buffer, read.byteOffset, read.byteLength);
      glyphs += readGlyphInfo('three msdf indexed', label.glyphs(), left, top, pixels, failures);
      decorationPixels = readDecorationInfo('three', world, label.glyphs(), left, top, pixels, failures);
      const direct = painted.createText({
        font: fonts.inter,
        text: specimen,
        position: [left, top],
        style: { fontSize: 56, color: '#ffffff', decoration: { underline: true, color: '#ffffff' } },
        layout: { wrap: 'none' },
      });
      try {
        glyph.shape();
        const drawn = await readPixels(painted);
        decorationPixels += readDecorationInfo('typegpu', world, direct.glyphs(), left, top, drawn, failures);
      } finally {
        direct.dispose();
      }
    } finally {
      label.removeFromParent();
      label.dispose();
      glyph.shape();
    }
    if (errors.length !== 0) throw new Error(errors.splice(0).join('\n'));
    return { glyphs, decorationPixels, failures };
  }

  return {
    scenes: Object.keys(scenes),
    glyphInfo,
    async fontCosts() {
      const result = await fontCosts();
      if (errors.length !== 0) throw new Error(errors.splice(0).join('\n'));
      return result;
    },
    async capture(name, withThree) {
      const scene = scenes[name];
      if (scene === undefined) throw new RangeError(`unknown parity scene ${name}`);
      // Three first: the perspective scene takes its clip matrix from the Three camera.
      const threePixels = withThree || scene.perspective === true ? await captureThree(scene) : undefined;
      const typegpu = await captureTypeGpu(scene);
      if (errors.length !== 0) throw new Error(errors.splice(0).join('\n'));
      return {
        width: WIDTH,
        height: HEIGHT,
        typegpu: base64(typegpu.pixels),
        three: withThree && threePixels !== undefined ? base64(threePixels) : undefined,
        gpuMs: typegpu.gpuMs,
      };
    },
    async perf(labels, font) {
      const result = await perf(labels, font);
      if (errors.length !== 0) throw new Error(errors.splice(0).join('\n'));
      return result;
    },
    toPng: rgbaToPng,
    async fromPng(png) {
      const bitmapImage = await createImageBitmap(new Blob([unbase64(png)], { type: 'image/png' }), {
        colorSpaceConversion: 'none',
        premultiplyAlpha: 'none',
      });
      const surface = new OffscreenCanvas(bitmapImage.width, bitmapImage.height);
      const context = surface.getContext('2d')!;
      context.drawImage(bitmapImage, 0, 0);
      return base64(new Uint8Array(context.getImageData(0, 0, bitmapImage.width, bitmapImage.height).data.buffer));
    },
  };
}

function extent(size: GPUExtent3D): [number, number, number] {
  if (Symbol.iterator in size) {
    const [width = 1, height = 1, layers = 1] = size;
    return [width, height, layers];
  }
  return [size.width, size.height ?? 1, size.depthOrArrayLayers ?? 1];
}
