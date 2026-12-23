import { glyph, type GlyphHandle } from '@pmndrs/glyph';
import type { TypeGpuText } from '@pmndrs/glyph/typegpu';
import { glyphExample } from '@pmndrs/glyph-example-raster';
import { defineExampleConfig, type ExampleHandle } from '@pmndrs/glyph-example-renderer';
import { tgpu } from 'typegpu';

import { sourceUrlForFixture } from '../../workloads/font-assets/runtime';
import { defineStandaloneConfig, type StandaloneRoot } from './standalone-glyph-engine';

const WIDTH = 768;
const HEIGHT = 192;
const SUBMISSION_WARMUP = 20;
const SUBMISSION_SAMPLES = 101;

/** Hardware-backed draw, recovery, and publication evidence from the TypeGPU lab. */
export interface RenderTechniqueTypeGpuLabReport {
  readonly initialVisiblePixels: number;
  readonly updatedVisiblePixels: number;
  readonly changedPixels: number;
  readonly coldMismatchPixels: number;
  readonly recoveredVisiblePixels: number;
  /** Pixels that an engine reusing nothing draws differently from the override. */
  readonly standaloneMismatchPixels: number;
  readonly publicationUploads: number;
  readonly idleUploads: number;
  readonly clearedVisiblePixels: number;
  readonly submissionMedianMs: number;
  readonly submissionP95Ms: number;
}

/** Draws an engine made by overriding the TypeGPU config on a real WebGPU device, and reads its RGBA target back. */
export async function runRenderTechniqueTypeGpuLab(): Promise<RenderTechniqueTypeGpuLabReport> {
  if (navigator.gpu === undefined) throw new Error('the TypeGPU renderer lab requires WebGPU');
  await glyph.init();
  const stages: LabStage<LabHandle>[] = [];
  const fontFace = glyph.fontFace(sourceUrlForFixture('inter'), {
    format: glyphExample({ paletteSeed: 17, inset: 0.08 }),
  });
  try {
    await fontFace.glyphExample.load();
    const textOptions = (width: number) =>
      ({
        font: fontFace.glyphExample,
        text: 'Portable TypeGPU reflow',
        style: { fontSize: 64 },
        constraints: size(width),
        layout: { maxLines: 64 },
      }) as const;
    const primary = await LabStage.create('primary', overrideHandle);
    stages.push(primary);
    const text = primary.handle.createText(textOptions(360));
    primary.publish('initial narrow layout');
    const initialPixels = await primary.readPixels();
    text.update({ constraints: size(720) });
    primary.publish('retained width reflow');
    const updatedPixels = await primary.readPixels();
    primary.dispose();

    const recovered = await LabStage.create('recovered', overrideHandle);
    stages.push(recovered);
    const recoveredText: TypeGpuText<typeof fontFace.glyphExample> = recovered.handle.createText(textOptions(720));
    recovered.publish('cold wide layout');
    const recoveredPixels = await recovered.readPixels();
    const standalone = await LabStage.create('standalone', (name, device) =>
      glyph.handle(name, defineStandaloneConfig(device, 'rgba8unorm')),
    );
    stages.push(standalone);
    const standaloneText = standalone.handle.createText(textOptions(360));
    standalone.publish('standalone narrow layout');
    const standaloneNarrow = await standalone.readPixels();
    standaloneText.update({ constraints: size(720) });
    standalone.publish('standalone reflow');
    const standaloneWide = await standalone.readPixels();
    standaloneText.dispose();
    standalone.dispose();
    const samples: number[] = [];
    let publicationUploads = 0;
    for (let index = 0; index < SUBMISSION_WARMUP + SUBMISSION_SAMPLES; index += 1) {
      recoveredText.update({ text: index % 2 === 0 ? 'Pipeline WebGPU' : 'Updated WebGPU' });
      const started = performance.now();
      publicationUploads = recovered.publish('submission sample');
      recovered.submit();
      if (index >= SUBMISSION_WARMUP) samples.push(performance.now() - started);
    }
    samples.sort((left, right) => left - right);
    const idleUploads = recovered.publish('idle frame');
    recoveredText.dispose();
    recovered.publish('clear frame');
    const clearedPixels = await recovered.readPixels();
    return Object.freeze({
      initialVisiblePixels: visiblePixelCount(initialPixels),
      updatedVisiblePixels: visiblePixelCount(updatedPixels),
      changedPixels: changedPixelCount(initialPixels, updatedPixels),
      coldMismatchPixels: changedPixelCount(updatedPixels, recoveredPixels),
      recoveredVisiblePixels: visiblePixelCount(recoveredPixels),
      standaloneMismatchPixels:
        changedPixelCount(initialPixels, standaloneNarrow) + changedPixelCount(updatedPixels, standaloneWide),
      publicationUploads,
      idleUploads,
      clearedVisiblePixels: visiblePixelCount(clearedPixels),
      submissionMedianMs: percentile(samples, 0.5),
      submissionP95Ms: percentile(samples, 0.95),
    });
  } finally {
    for (const stage of stages) stage.dispose();
    fontFace.dispose();
  }
}

function size(width: number) {
  return { width: { mode: 'at-most', size: width }, height: { mode: 'at-most', size: HEIGHT } } as const;
}

type LabHandle = ExampleHandle | GlyphHandle<StandaloneRoot>;

function overrideHandle(name: string, device: GPUDevice): ExampleHandle {
  return glyph.handle(name, defineExampleConfig({ root: tgpu.initFromDevice({ device }), format: 'rgba8unorm' }));
}

/** One device, the target it draws to and the handle that draws there. */
class LabStage<Handle extends LabHandle> {
  readonly handle: Handle;
  readonly #device: GPUDevice;
  readonly #target: GPUTexture;
  #uploads = 0;
  #disposed = false;

  private constructor(name: string, device: GPUDevice, createHandle: (name: string, device: GPUDevice) => Handle) {
    this.#device = device;
    const { queue } = device;
    const writeBuffer = queue.writeBuffer.bind(queue);
    queue.writeBuffer = (...input: Parameters<typeof writeBuffer>): undefined => {
      this.#uploads += 1;
      return writeBuffer(...input);
    };
    this.#target = device.createTexture({
      size: [WIDTH, HEIGHT],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    this.handle = createHandle(`benchmark:typegpu:${name}`, device);
  }

  static async create<Handle extends LabHandle>(
    name: string,
    createHandle: (name: string, device: GPUDevice) => Handle,
  ): Promise<LabStage<Handle>> {
    return new LabStage(name, await requestGpuDevice(), createHandle);
  }

  /** Publishes the pending changes, and returns how many buffer uploads that took. */
  publish(label: string): number {
    const before = this.#uploads;
    try {
      glyph.shape();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`TypeGPU renderer lab failed during ${label}: ${detail}`, { cause: error });
    }
    return this.#uploads - before;
  }

  submit(readback?: GPUBuffer): void {
    const encoder = this.#device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: this.#target.createView(), clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' },
      ],
    });
    this.handle.draw(pass, { width: WIDTH, height: HEIGHT });
    pass.end();
    // 768 four-byte pixels make a row that WebGPU can copy without padding.
    if (readback !== undefined) {
      encoder.copyTextureToBuffer(
        { texture: this.#target },
        { buffer: readback, bytesPerRow: WIDTH * 4 },
        { width: WIDTH, height: HEIGHT },
      );
    }
    this.#device.queue.submit([encoder.finish()]);
  }

  async readPixels(): Promise<Uint8Array> {
    this.#device.pushErrorScope('validation');
    const readback = this.#device.createBuffer({
      size: WIDTH * HEIGHT * 4,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    this.submit(readback);
    const invalid = await this.#device.popErrorScope();
    if (invalid !== null) throw new Error(`TypeGPU renderer lab drew an invalid frame: ${invalid.message}`);
    await readback.mapAsync(GPUMapMode.READ);
    const pixels = new Uint8Array(readback.getMappedRange()).slice();
    readback.destroy();
    return pixels;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.handle.dispose();
    this.#target.destroy();
    this.#device.destroy();
  }
}

async function requestGpuDevice(): Promise<GPUDevice> {
  const adapter = await navigator.gpu.requestAdapter();
  if (adapter === null) throw new Error('the TypeGPU renderer lab could not acquire a WebGPU adapter');
  return adapter.requestDevice();
}

function percentile(sorted: readonly number[], quantile: number): number {
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * quantile));
  const value = sorted[index];
  if (value === undefined) throw new Error('TypeGPU submission benchmark produced no samples');
  return value;
}

function visiblePixelCount(pixels: Uint8Array): number {
  let count = 0;
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] !== 0) count += 1;
  }
  return count;
}

function changedPixelCount(left: Uint8Array, right: Uint8Array): number {
  if (left.length !== right.length) throw new RangeError('TypeGPU renderer pixel snapshots need equal dimensions');
  let count = 0;
  for (let index = 0; index < left.length; index += 4) {
    if (
      left[index] !== right[index] ||
      left[index + 1] !== right[index + 1] ||
      left[index + 2] !== right[index + 2] ||
      left[index + 3] !== right[index + 3]
    ) {
      count += 1;
    }
  }
  return count;
}
