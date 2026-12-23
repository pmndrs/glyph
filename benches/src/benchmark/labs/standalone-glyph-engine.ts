/** The smallest engine that reuses nothing: plain WebGPU, one raster format, and only `@pmndrs/glyph` and `/core`. */
import {
  type CodecBufferId,
  type Constraints,
  type FontFaceSelection,
  type GlyphBufferInput,
  type GlyphConfig,
  type GlyphOwned,
  type GlyphRoot,
  type ParagraphLayout,
  type RasterFormatRequest,
  type TextStyle,
} from '@pmndrs/glyph';
import { createRasterCodecProgram, defineCodecBuffers, defineGlyphConfig, id } from '@pmndrs/glyph/core';
import { glyphExample, glyphExampleCodec, glyphExampleSchema } from '@pmndrs/glyph-example-raster';

const system = defineCodecBuffers({
  stableGlyphId: { id: id.buffer('standalone/stable-glyph'), scalar: 'u32', lanes: ['stableGlyphId'] },
  placementSlot: { id: id.buffer('standalone/placement-slot'), scalar: 'u32', lanes: ['placementSlot'] },
});
const capabilitySet = {
  capabilities: ['storage-buffers', 'alias-vec2', 'alias-vec4', 'ordered-direct'],
  maxBufferBytes: 16 * 1024 * 1024,
  updateAlignment: 4,
  coalesceGapBytes: 128,
  rangeCallPenaltyBytes: 256,
  maxBuffersPerDraw: 8,
  maxResourcesPerDraw: 4,
  maxIndirectDraws: 0,
  fragmentationBudget: 8,
  wholeBufferThresholdBasisPoints: 7_500,
} as const;
/** The lanes a vertex steps through, in shader location order. */
const { origin, size, color } = glyphExampleSchema.buffers;
const vertexLanes = [origin, size, color, system.placementSlot];
const formats = ['float32x2', 'float32x2', 'float32x4', 'uint32'] as const;

const shader = /* wgsl */ `
  @group(0) @binding(0) var<uniform> viewport: vec2f;
  @group(0) @binding(1) var<uniform> textOffset: vec2f;
  @group(0) @binding(2) var<storage, read> placements: array<vec2f>;
  struct Varying { @builtin(position) position: vec4f, @location(0) color: vec4f, @location(1) uv: vec2f }
  @vertex fn vertex(
    @builtin(vertex_index) index: u32,
    @location(0) origin: vec2f, @location(1) size: vec2f, @location(2) color: vec4f, @location(3) slot: u32,
  ) -> Varying {
    let uv = vec2f(f32(index == 1 || index == 2 || index == 4), f32(index == 2 || index == 4 || index == 5));
    let pixel = origin + placements[slot] + uv * size + textOffset;
    return Varying(vec4f(2 * pixel.x / viewport.x - 1, 1 - 2 * pixel.y / viewport.y, 0, 1), color, uv);
  }
  @fragment fn fragment(input: Varying) -> @location(0) vec4f {
    let edge = min(min(input.uv.x, 1 - input.uv.x), min(input.uv.y, 1 - input.uv.y));
    return vec4f(input.color.rgb, input.color.a * (1 - step(0.08, edge)));
  }`;

type Offset = GPUBuffer;
interface LaneBuffer extends GlyphOwned {
  readonly gpu: GPUBuffer;
}
interface Draw extends GlyphOwned {
  readonly group: GPUBindGroup;
  readonly vertexBuffers: readonly GPUBuffer[];
  readonly first: number;
  readonly count: number;
}

export interface StandaloneTextOptions {
  readonly font: FontFaceSelection<typeof glyphExample | RasterFormatRequest<typeof glyphExample> | undefined>;
  readonly text: string;
  readonly position?: readonly [x: number, y: number];
  readonly style?: TextStyle;
  readonly layout?: ParagraphLayout;
  readonly constraints?: Constraints;
}
export interface StandaloneText extends GlyphOwned {
  update(options: Partial<Omit<StandaloneTextOptions, 'font'>>): void;
}
export interface StandaloneRoot extends GlyphRoot {
  createText(options: StandaloneTextOptions): StandaloneText;
  draw(pass: GPURenderPassEncoder, viewport: { readonly width: number; readonly height: number }): void;
}

/** What one root holds on the GPU. */
class Host {
  readonly viewport: GPUBuffer;
  readonly pipeline: GPURenderPipeline;
  draws: readonly Draw[] = [];

  constructor(
    readonly device: GPUDevice,
    format: GPUTextureFormat,
  ) {
    this.viewport = this.buffer(8, GPUBufferUsage.UNIFORM);
    const module = device.createShaderModule({ code: shader });
    this.pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module,
        buffers: vertexLanes.map(({ lanes }, shaderLocation) => ({
          arrayStride: lanes.length * 4,
          stepMode: 'instance',
          attributes: [{ shaderLocation, offset: 0, format: formats[shaderLocation]! }],
        })),
      },
      fragment: {
        module,
        targets: [
          {
            format,
            blend: {
              color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
            },
          },
        ],
      },
    });
  }

  buffer(byteLength: number, usage: GPUBufferUsageFlags): GPUBuffer {
    return this.device.createBuffer({ size: Math.max(byteLength, 8), usage: usage | GPUBufferUsage.COPY_DST });
  }

  lane({ declaration, byteLength }: GlyphBufferInput): LaneBuffer {
    const usage = declaration.kind === 'placement' ? GPUBufferUsage.STORAGE : GPUBufferUsage.VERTEX;
    const gpu = this.buffer(byteLength, usage);
    return { gpu, dispose: () => gpu.destroy() };
  }

  draw(
    lanes: ReadonlyMap<CodecBufferId, LaneBuffer>,
    placements: LaneBuffer,
    offset: Offset,
  ): Omit<Draw, 'first' | 'count'> {
    const entries = [this.viewport, offset, placements.gpu].map((buffer, binding) => ({
      binding,
      resource: { buffer },
    }));
    return {
      group: this.device.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries }),
      vertexBuffers: vertexLanes.map((lane) => lanes.get(lane.id)!.gpu),
      dispose: () => undefined,
    };
  }

  record(pass: GPURenderPassEncoder, width: number, height: number): void {
    this.device.queue.writeBuffer(this.viewport, 0, new Float32Array([width, height]));
    pass.setPipeline(this.pipeline);
    for (const { group, vertexBuffers, first, count } of this.draws) {
      pass.setBindGroup(0, group);
      vertexBuffers.forEach((buffer, slot) => pass.setVertexBuffer(slot, buffer));
      pass.draw(6, count, 0, first);
    }
  }
}

export type StandaloneGlyphConfig = GlyphConfig<
  StandaloneRoot,
  Host,
  GlyphOwned,
  LaneBuffer,
  Draw,
  never,
  Offset,
  { readonly glyphExample: typeof glyphExample }
>;

export function defineStandaloneConfig(device: GPUDevice, format: GPUTextureFormat): StandaloneGlyphConfig {
  return defineGlyphConfig({
    fonts: { default: 'glyphExample', formats: { glyphExample } },
    encode: ({ ids }) => ({
      descriptor: {
        capabilitySets: [capabilitySet],
        programs: [
          createRasterCodecProgram(glyphExampleCodec, {
            ids,
            namespace: 'standalone',
            system,
            capabilitySet,
            transformMode: 'direct',
          }),
        ],
      },
    }),
    device: {
      // The shader makes the format's unit quad itself.
      resource: (): GlyphOwned => ({ dispose: () => undefined }),
      buffer: (host, input) => host.lane(input),
      write: (host, { gpu }, byteOffset, bytes) =>
        host.device.queue.writeBuffer(gpu, byteOffset, bytes as Uint8Array<ArrayBuffer>),
      draw: (host, { buffers, transform, start, count }) => ({
        ...host.draw(buffers.lanes, buffers.placements!, transform!),
        first: start,
        count,
      }),
      order: (host, draws) => {
        host.draws = draws;
      },
    },
    root: {
      create({ fonts, services, create }) {
        const host = new Host(device, format);
        const createText = ({
          font: selection,
          position = [0, 0],
          ...initial
        }: StandaloneTextOptions): StandaloneText => {
          const font = fonts!.acquire(selection);
          const transform = host.buffer(8, GPUBufferUsage.UNIFORM);
          const place = (to: readonly [number, number]): void =>
            device.queue.writeBuffer(transform, 0, new Float32Array(to));
          place(position);
          let state = { ...initial, font, transform };
          const controller = services.createText(state);
          return {
            update: ({ position: moved, ...changed }) => {
              if (moved !== undefined) place(moved);
              state = { ...state, ...changed };
              controller.update(state);
            },
            dispose: () => {
              controller.dispose();
              font.dispose();
              transform.destroy();
            },
          };
        };
        return create<Omit<StandaloneRoot, keyof GlyphRoot>>(
          { createText, draw: (pass, { width, height }) => host.record(pass, width, height) },
          { boundary: host, dispose: () => host.viewport.destroy() },
        );
      },
    },
  });
}
