import tgpu, {
  d,
  std,
  type TgpuBindGroup,
  type TgpuRenderPass,
  type TgpuRenderPipeline,
  type TgpuRoot,
  type TgpuUniform,
} from 'typegpu';

import { ShapeAtlas, SHAPE_ATLAS_WIDTH, type AtlasGrid } from '../../shape/atlas.js';
import { linearColor, type ShapeColorInput } from '../../shape/color.js';
import { STROKE_RECORD_TEXELS } from '../../shape/encode.js';
import { SHAPE_STATE_TEXELS } from '../../shape/state.js';
import {
  changeStyle,
  createStyle,
  drawnParts,
  sameOutlines,
  PLACED_SHAPE_DEFAULTS,
  validatedPlacement,
  writeStyle,
  type PlacedShapeStyle,
  type ShapeColor,
} from '../../shape/style.js';
import { shapeCorner, shapeCoverage, TypeGpuShapeRecord } from '../../shaders/typegpu/shape.js';
import {
  slugBandCurveTexelSlot,
  slugBandCurveWidthAccessor,
  slugHeaderTexelSlot,
  slugHeaderWidthAccessor,
} from '../../shaders/typegpu/slug/slug-texture.js';
import type { TypeGpuShapeOptions, TypeGpuShapesOptions } from '../shape.js';
import { colorTransform, corner, positionTransform, recordDraw, shaderRoot, target } from './pipeline.js';

const STATE_WORDS = SHAPE_STATE_TEXELS * 4;
/** The floats of a state before its style: three rows of its placement. */
const PLACEMENT_WORDS = 12;

type Resolved = PlacedShapeStyle<ShapeColorInput>;

const NO_COLOR: ShapeColor = { r: 0, g: 0, b: 0 };

/** One path drawn by a root of shapes. Create it with the root's `createShape()`. */
export class TypeGpuShape {
  #renderer: ShapeRenderer | undefined;
  #properties: Resolved;
  #fill: ShapeColor;
  #stroke: ShapeColor;

  /** @internal */
  constructor(renderer: ShapeRenderer, options: TypeGpuShapeOptions) {
    this.#properties = validatedPlacement(createStyle<Resolved>(PLACED_SHAPE_DEFAULTS, options));
    this.#fill = paint('fill', this.#properties);
    this.#stroke = paint('stroke', this.#properties);
    renderer.add(this);
    this.#renderer = renderer;
  }

  get disposed(): boolean {
    return this.#renderer === undefined;
  }

  /** @internal */
  get properties(): Resolved {
    return this.#properties;
  }

  /** Changes the named properties; undefined restores a default. The next `draw()` shows them. */
  update(options: Partial<TypeGpuShapeOptions>): void {
    if (this.#renderer === undefined) throw new Error('TypeGPU shape is disposed');
    const previous = this.#properties;
    const next = validatedPlacement(changeStyle(previous, PLACED_SHAPE_DEFAULTS, options));
    if (next === previous) return;
    // A name or CSS function is read through a Canvas 2D, so an unchanged one is not read again; an array may have
    // been changed in place.
    const kept = (part: 'fill' | 'stroke') => typeof next[part] === 'string' && next[part] === previous[part];
    const fill = kept('fill') ? this.#fill : paint('fill', next);
    const stroke = kept('stroke') ? this.#stroke : paint('stroke', next);
    // An outline may be refused, so nothing has changed yet.
    if (sameOutlines(next, previous)) this.#renderer.restyle(this);
    else this.#renderer.reshape(previous, next);
    this.#properties = next;
    this.#fill = fill;
    this.#stroke = stroke;
  }

  dispose(): void {
    this.#renderer?.remove(this);
    this.#renderer = undefined;
  }

  /** @internal The renderer that owned the shape is gone, and its outlines with it. */
  detach(): void {
    this.#renderer = undefined;
  }

  /** @internal */
  write(states: Float32Array, offset: number): void {
    const m = this.#properties.transform;
    states.set([m[0], m[2], 0, m[4], m[1], m[3], 0, m[5], 0, 0, 1, 0], offset);
    writeStyle(
      states,
      offset + PLACEMENT_WORDS,
      this.#properties,
      this.#fill,
      this.#stroke,
      this.#properties.visible,
      false,
    );
  }
}

function paint(part: 'fill' | 'stroke', properties: Resolved): ShapeColor {
  const color = properties[part];
  return color === null ? NO_COLOR : linearColor(color);
}

const resources = /* @__PURE__ */ tgpu.bindGroupLayout({
  viewport: { uniform: d.vec2f },
  instances: { storage: d.arrayOf(d.vec2u), access: 'readonly', visibility: ['vertex'] },
  records: { storage: d.arrayOf(d.vec4f), access: 'readonly', visibility: ['vertex'] },
  states: { storage: d.arrayOf(d.vec4f), access: 'readonly', visibility: ['vertex'] },
  headers: { texture: d.texture2d(d.u32), visibility: ['fragment'] },
  curves: { texture: d.texture2d(d.u32), visibility: ['fragment'] },
});

/** A buffer replaced by one twice as large when it is outgrown. */
class GrowingBuffer {
  gpu: GPUBuffer;
  readonly #root: TgpuRoot;

  constructor(root: TgpuRoot, bytes: number) {
    this.#root = root;
    this.gpu = this.#create(bytes);
  }

  /** Makes room for `bytes`; true when that took a new, empty buffer. */
  reserve(bytes: number): boolean {
    if (bytes <= this.gpu.size) return false;
    // Left to the garbage collector: a draw recorded before this one may still read it when its commands are submitted.
    this.gpu = this.#create(Math.max(bytes, this.gpu.size * 2));
    return true;
  }

  write(data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>, start: number, end: number): void {
    if (end > start) this.#root.device.queue.writeBuffer(this.gpu, start * 4, data, start, end - start);
  }

  #create(size: number): GPUBuffer {
    return this.#root.device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }
}

/** Draws shapes in the order they were added: one instance per fill and per stroke segment, all in one call. */
export class ShapeRenderer {
  readonly #root: TgpuRoot;
  readonly #pipeline: TgpuRenderPipeline;
  readonly #viewport: TgpuUniform<d.Vec2f>;
  readonly #atlas = new ShapeAtlas();
  readonly #shapes = new Set<TypeGpuShape>();
  readonly #restyled = new Set<TypeGpuShape>();
  readonly #records: GrowingBuffer;
  readonly #instances: GrowingBuffer;
  readonly #states: GrowingBuffer;
  readonly #slots = new Map<TypeGpuShape, number>();
  #stateData = new Float32Array(0);
  #instanceCount = 0;
  #headers: GPUTexture | undefined;
  #curves: GPUTexture | undefined;
  #uploaded = -1;
  #layout = -1;
  #listed = false;
  #bound: TgpuRenderPipeline | undefined;
  #disposed = false;

  constructor(options: TypeGpuShapesOptions) {
    const { root } = options;
    this.#root = root;
    this.#pipeline = createPipeline(options);
    this.#viewport = root.createUniform(d.vec2f, [1, 1]);
    this.#records = new GrowingBuffer(root, 1024);
    this.#instances = new GrowingBuffer(root, 256);
    this.#states = new GrowingBuffer(root, STATE_WORDS * 16);
  }

  add(shape: TypeGpuShape): void {
    if (this.#disposed) throw new Error('TypeGPU shapes are disposed');
    this.#acquire(shape.properties);
    this.#shapes.add(shape);
    this.#listed = false;
  }

  remove(shape: TypeGpuShape): void {
    this.#release(shape.properties);
    this.#shapes.delete(shape);
    this.#restyled.delete(shape);
    this.#listed = false;
  }

  reshape(previous: Resolved, next: Resolved): void {
    // Acquired first, so that a path both use is never without a user.
    this.#acquire(next);
    this.#release(previous);
    this.#listed = false;
  }

  restyle(shape: TypeGpuShape): void {
    this.#restyled.add(shape);
  }

  draw(
    pass: TgpuRenderPass | GPURenderPassEncoder,
    width: number,
    height: number,
    bindGroups: readonly TgpuBindGroup[],
  ): void {
    if (this.#disposed) throw new Error('TypeGPU shapes are disposed');
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
      throw new RangeError('TypeGPU viewport width and height must be positive and finite');
    }
    this.#viewport.write([width, height]);
    if (!this.#listed || this.#layout !== this.#atlas.layout) this.#list();
    else this.#writeStates();
    if (this.#uploaded !== this.#atlas.revision) this.#uploadAtlas();
    if (this.#instanceCount === 0) return;
    this.#bound ??= this.#bind();
    recordDraw(this.#root, this.#bound, pass, bindGroups, 0, this.#instanceCount);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const shape of this.#shapes) shape.detach();
    this.#shapes.clear();
    this.#slots.clear();
    for (const { gpu } of [this.#records, this.#instances, this.#states]) gpu.destroy();
    this.#headers?.destroy();
    this.#curves?.destroy();
    this.#viewport.buffer.destroy();
  }

  #acquire(properties: Resolved): void {
    this.#atlas.hold(properties.path, drawnParts(properties));
  }

  #release(properties: Resolved): void {
    for (const part of drawnParts(properties)) this.#atlas.release(properties.path, part);
  }

  /** Lists the instances of every shape again, and writes every state in its new place. */
  #list(): void {
    this.#listed = true;
    this.#layout = this.#atlas.layout;
    const words = this.#shapes.size * STATE_WORDS;
    if (words > this.#stateData.length) this.#stateData = new Float32Array(Math.max(words, this.#stateData.length * 2));
    this.#slots.clear();
    this.#restyled.clear();
    const instances: number[] = [];
    for (const shape of this.#shapes) {
      const slot = this.#slots.size;
      this.#slots.set(shape, slot);
      shape.write(this.#stateData, slot * STATE_WORDS);
      for (const part of drawnParts(shape.properties)) {
        const records = this.#atlas.records(shape.properties.path, part);
        for (let record = 0; record < (records?.count ?? 0); record += 1) {
          instances.push(records!.address + record * STROKE_RECORD_TEXELS, slot * 2 + (part === 'fill' ? 0 : 1));
        }
      }
    }
    this.#instanceCount = instances.length / 2;
    if (this.#instances.reserve(instances.length * 4)) this.#bound = undefined;
    if (this.#states.reserve(words * 4)) this.#bound = undefined;
    this.#instances.write(new Uint32Array(instances), 0, instances.length);
    this.#states.write(this.#stateData, 0, words);
  }

  #writeStates(): void {
    if (this.#restyled.size === 0) return;
    let first = Infinity;
    let last = 0;
    for (const shape of this.#restyled) {
      const slot = this.#slots.get(shape)!;
      shape.write(this.#stateData, slot * STATE_WORDS);
      first = Math.min(first, slot);
      last = Math.max(last, slot);
    }
    this.#restyled.clear();
    this.#states.write(this.#stateData, first * STATE_WORDS, (last + 1) * STATE_WORDS);
  }

  #uploadAtlas(): void {
    this.#uploaded = this.#atlas.revision;
    const { table, headers, curves } = this.#atlas;
    if (this.#records.reserve(table.used * 16)) this.#bound = undefined;
    this.#records.write(table.data, 0, table.used * 4);
    this.#headers = this.#uploadGrid(this.#headers, headers, 'r32uint', 1);
    this.#curves = this.#uploadGrid(this.#curves, curves, 'rgba32uint', 4);
  }

  #uploadGrid(
    texture: GPUTexture | undefined,
    grid: AtlasGrid<Uint32Array<ArrayBuffer>>,
    format: GPUTextureFormat,
    words: number,
  ): GPUTexture {
    const { device } = this.#root;
    let current = texture;
    if (current === undefined || current.height !== grid.lines) {
      // The old one is let go, not destroyed, as an outgrown buffer is.
      current = device.createTexture({
        size: [SHAPE_ATLAS_WIDTH, grid.lines],
        format,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this.#bound = undefined;
    }
    const lines = Math.ceil(grid.used / SHAPE_ATLAS_WIDTH);
    if (lines > 0) {
      const bytesPerRow = SHAPE_ATLAS_WIDTH * words * 4;
      device.queue.writeTexture({ texture: current }, grid.data, { bytesPerRow }, [SHAPE_ATLAS_WIDTH, lines]);
    }
    return current;
  }

  #bind(): TgpuRenderPipeline {
    return this.#pipeline.with(
      this.#root.createBindGroup(resources, {
        viewport: this.#viewport,
        instances: this.#instances.gpu,
        records: this.#records.gpu,
        states: this.#states.gpu,
        headers: this.#headers!.createView(),
        curves: this.#curves!.createView(),
      }),
    );
  }
}

const flat = /* @__PURE__ */ d.interpolate('flat', d.vec4f);
const varyings = {
  coordinate: d.vec2f,
  isStroke: /* @__PURE__ */ d.interpolate('flat', d.u32),
  paint: flat,
  line: flat,
  dash: flat,
  first: flat,
  second: flat,
  third: flat,
  own: flat,
  others: flat,
};

/** A path point in clip space: through the shape's two rows of placement, then the caller's projection. */
function place(point: d.v2f, across: d.v4f, down: d.v4f, viewport: d.v2f): d.v4f {
  'use gpu';
  const at = d.vec4f(point, 0, 1);
  return positionTransform.$(d.vec3f(std.dot(across, at), std.dot(down, at), 0), viewport);
}

function createPipeline(options: TypeGpuShapesOptions): TgpuRenderPipeline {
  const vertex = tgpu.vertexFn({
    in: { index: d.builtin.vertexIndex, instance: d.builtin.instanceIndex },
    out: { position: d.builtin.position, ...varyings },
  })((input) => {
    'use gpu';
    const instance = resources.$.instances[input.instance]!;
    const address = instance.x;
    const isStroke = instance.y & 1;
    const state = (instance.y >>> 1) * d.u32(SHAPE_STATE_TEXELS);
    const across = d.vec4f(resources.$.states[state]!);
    const down = d.vec4f(resources.$.states[state + 1]!);
    const line = d.vec4f(resources.$.states[state + 5]!);
    const dash = d.vec4f(resources.$.states[state + 6]!);
    const record = TypeGpuShapeRecord({
      first: d.vec4f(resources.$.records[address]!),
      second: d.vec4f(resources.$.records[address + 1]!),
      third: d.vec4f(resources.$.records[address + 2]!),
      own: d.vec4f(resources.$.records[address + 3]!),
      others: d.vec4f(resources.$.records[address + 4]!),
    });
    const viewport = d.vec2f(resources.$.viewport);
    // The projection around the record, from positions about a pixel apart: a scale of any size loses no precision.
    const step = 1 / std.max(std.length(d.vec2f(across.x, down.x)), std.length(d.vec2f(across.y, down.y)), 1e-30);
    const origin = record.first.xy;
    const clip = place(origin, across, down, viewport);
    const right = place(origin.add(d.vec2f(step, 0)), across, down, viewport)
      .sub(clip)
      .div(step);
    const below = place(origin.add(d.vec2f(0, step)), across, down, viewport)
      .sub(clip)
      .div(step);
    const projection = d.mat4x4f(right, below, d.vec4f(0), clip.sub(right.mul(origin.x)).sub(below.mul(origin.y)));
    const unit = corner(input.index);
    const coordinate = shapeCorner(unit, isStroke === 1, record, line, dash, projection, viewport);
    return {
      position: place(coordinate, across, down, viewport),
      coordinate,
      isStroke,
      paint: d.vec4f(resources.$.states[state + 3 + isStroke]!),
      line,
      dash,
      first: record.first,
      second: record.second,
      third: record.third,
      own: record.own,
      others: record.others,
    };
  });
  const fragment = tgpu.fragmentFn({
    in: { position: d.builtin.position, ...varyings },
    out: d.vec4f,
  })((input) => {
    'use gpu';
    const record = TypeGpuShapeRecord({
      first: input.first,
      second: input.second,
      third: input.third,
      own: input.own,
      others: input.others,
    });
    const covered = shapeCoverage(input.coordinate, input.isStroke === 1, record, input.line, input.dash).x;
    return colorTransform.$(d.vec4f(input.paint.rgb, input.paint.a * covered), input.position);
  });
  const pipeline = shaderRoot(options)
    .with(slugHeaderWidthAccessor, d.u32(SHAPE_ATLAS_WIDTH))
    .with(slugBandCurveWidthAccessor, d.u32(SHAPE_ATLAS_WIDTH))
    .with(slugHeaderTexelSlot, (coords) => {
      'use gpu';
      return std.textureLoad(resources.$.headers, coords, 0);
    })
    .with(slugBandCurveTexelSlot, (coords) => {
      'use gpu';
      return std.textureLoad(resources.$.curves, coords, 0);
    })
    .createRenderPipeline({
      vertex,
      fragment,
      targets: target(options),
      multisample: { count: options.sampleCount ?? 1 },
      depthStencil: options.depthStencil,
    });
  pipeline.initSync();
  return pipeline;
}
