/// <reference types="@webgpu/types" />
import tgpu, { d, std, type TgpuRoot, type WithBinding } from 'typegpu';

import { COLOR_ATLAS_WIDTH } from '../../color/atlas.js';
import { ROW_TEXELS, TILE_SIZE, TILE_TOP_LEVEL, type ColorGlyphTable } from '../../color/glyph-table.js';
import { INSTANCE_NUMBERS, pictureSheets, TileCells, TiledFont, type PictureCopy } from '../../color/tiles.js';
import { reportUncaught } from '../../render-failures.js';
import { TEXEL } from '../../shape/encode.js';
import { colorGlyph, colorTableTexelSlot, TypeGpuColorGlyph } from '../../shaders/typegpu/color.js';
import {
  slugBandCurveTexelSlot,
  slugBandCurveWidthAccessor,
  slugHeaderTexelSlot,
  slugHeaderWidthAccessor,
} from '../../shaders/typegpu/slug/slug-texture.js';
import { GridTexture, GrowingBuffer } from './growing.js';
import { corner } from './pipeline.js';

const TILE_FORMAT = 'rgba8unorm';
/** Numbers of a `TypeGpuColorRow`. */
const ROW_NUMBERS = (ROW_TEXELS + 1) * TEXEL;

/** What every program that runs color glyphs binds of their font. */
export interface ColorFontLayout {
  readonly $: {
    readonly table: readonly d.v4f[];
    readonly headers: d.texture2d<d.U32>;
    readonly curves: d.texture2d<d.U32>;
  };
}

/** Lets the color shaders read their font through a layout. */
export function withColorFont(root: WithBinding, layout: ColorFontLayout): WithBinding {
  return root
    .with(colorTableTexelSlot, (index) => {
      'use gpu';
      return d.vec4f(layout.$.table[index]!);
    })
    .with(slugHeaderWidthAccessor, d.u32(COLOR_ATLAS_WIDTH))
    .with(slugBandCurveWidthAccessor, d.u32(COLOR_ATLAS_WIDTH))
    .with(slugHeaderTexelSlot, (coords) => {
      'use gpu';
      return std.textureLoad(layout.$.headers, coords, 0);
    })
    .with(slugBandCurveTexelSlot, (coords) => {
      'use gpu';
      return std.textureLoad(layout.$.curves, coords, 0);
    });
}

const tileFont = tgpu.bindGroupLayout({
  table: { storage: d.arrayOf(d.vec4f), access: 'readonly', visibility: ['fragment'] },
  headers: { texture: d.texture2d(d.u32), visibility: ['fragment'] },
  curves: { texture: d.texture2d(d.u32), visibility: ['fragment'] },
});
const TileInstance = d.struct({ cell: d.vec4f, area: d.vec4f, program: d.vec4f, bounds: d.vec4f });
const tileInstances = tgpu.vertexLayout(d.arrayOf(TileInstance), 'instance');

/** A font's color glyphs on the GPU, and the tiles they have. */
export class ColorFontBuffers extends TiledFont {
  readonly index: GridTexture;
  readonly headers: GridTexture;
  readonly curves: GridTexture;
  readonly rows: GrowingBuffer;
  readonly table: GrowingBuffer;
  /** Advances when one of them has been replaced. */
  generation = 0;
  #glyphsShown = -1;
  #placesShown = -1;
  #rowData = new Float32Array(0);

  constructor(root: TgpuRoot, glyphs: ColorGlyphTable) {
    super(glyphs);
    this.index = new GridTexture(root, 'r32uint');
    this.headers = new GridTexture(root, 'r32uint');
    this.curves = new GridTexture(root, 'rgba32uint');
    this.rows = new GrowingBuffer(root, ROW_NUMBERS * 4 * 64);
    this.table = new GrowingBuffer(root, 4096);
  }

  /** Brings what has changed to the GPU. */
  update(): void {
    const { atlas, index, rows, programs, revision } = this.glyphs;
    const count = programs.length;
    if (this.#glyphsShown !== revision) {
      this.#glyphsShown = revision;
      const words = index.length;
      this.index.write({ data: index, lines: words / COLOR_ATLAS_WIDTH, used: words, words: 1 });
      this.headers.write(atlas.headers);
      this.curves.write(atlas.curves);
      const { data, used } = atlas.table;
      const replaced = [
        this.table.reserve(used * TEXEL * 4),
        this.rows.reserve(count * ROW_NUMBERS * 4),
        this.index.replaced,
        this.headers.replaced,
        this.curves.replaced,
      ];
      if (replaced.includes(true)) this.generation += 1;
      this.table.write(data, 0, used * TEXEL);
      this.#placesShown = -1;
    }
    if (this.#placesShown === this.revision) return;
    this.#placesShown = this.revision;
    if (this.#rowData.length < count * ROW_NUMBERS) this.#rowData = new Float32Array(count * 2 * ROW_NUMBERS);
    for (let row = 0; row < count; row += 1) {
      const from = row * ROW_TEXELS * TEXEL;
      this.#rowData.set(rows.data.subarray(from, from + ROW_TEXELS * TEXEL), row * ROW_NUMBERS);
      if (row < this.places.used)
        this.#rowData.set(
          this.places.data.subarray(row * TEXEL, (row + 1) * TEXEL),
          row * ROW_NUMBERS + ROW_TEXELS * TEXEL,
        );
    }
    this.rows.write(this.#rowData, 0, count * ROW_NUMBERS);
  }

  override dispose(): void {
    super.dispose();
    for (const { gpu } of [this.rows, this.table]) gpu.destroy();
    for (const texture of [this.index, this.headers, this.curves]) texture.destroy();
  }
}

/** The tiles of every color font drawn with one TypeGPU root. */
export class ColorTiles {
  view: GPUTextureView;
  /** Advances with {@link view}. */
  generation = 0;
  readonly sampler: GPUSampler;
  readonly #root: TgpuRoot;
  readonly #cells = new TileCells<ColorFontBuffers>();
  readonly #fonts = new Set<ColorFontBuffers>();
  readonly #pending = new Set<Promise<void>>();
  readonly #mips: Mipmaps;
  #texture: GPUTexture;
  #paints: ReturnType<typeof paintPipeline> | undefined;
  #paintsReady = false;
  #task = 1;
  #counting = false;

  constructor(root: TgpuRoot) {
    this.#root = root;
    this.#mips = new Mipmaps(root.device);
    this.sampler = root.device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
      maxAnisotropy: 4,
    });
    this.#texture = this.#create();
    this.view = this.#texture.createView({ dimension: '2d-array' });
  }

  get size(): number {
    return this.#cells.size;
  }

  add(font: ColorFontBuffers): void {
    this.#fonts.add(font);
  }

  remove(font: ColorFontBuffers): void {
    this.#fonts.delete(font);
    this.#cells.release(font);
  }

  /** Resolves once every pipeline and picture asked for so far is ready. */
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.all(this.#pending);
  }

  track(work: Promise<void>): void {
    const pending = work.catch(reportUncaught).finally(() => this.#pending.delete(pending));
    this.#pending.add(pending);
  }

  /**
   * Makes the tiles of these rows ready for the pass being recorded, but for those whose shader or picture is not. The
   * tiles are submitted at once, so before that pass is.
   */
  use(font: ColorFontBuffers, rows: readonly number[], paints: boolean): void {
    if (paints && this.#paints === undefined) {
      this.#paints = paintPipeline(this.#root);
      this.track(this.#paints.initAsync().then(() => void (this.#paintsReady = true)));
    }
    const held = !this.#cells.empty;
    const ready = { paints: this.#paintsReady, pictures: true };
    const pages = this.#cells.use(font, rows, this.#pass(), ready, (work) => this.track(work));
    const { size, pages: depth } = this.#cells;
    if (size !== this.#texture.width || depth !== this.#texture.depthOrArrayLayers) {
      const before = this.#texture;
      // The old one is let go, not destroyed: a draw recorded before this one may still read it when it is submitted.
      this.#texture = this.#create();
      this.view = this.#texture.createView({ dimension: '2d-array' });
      this.generation += 1;
      if (held) this.#keep(before);
    }
    for (const each of this.#fonts) each.update();
    if (pages.length === 0) return;
    for (const { page, paints: instances, pictures } of pages) {
      this.#copy(page, pictures);
      if (instances.length > 0) this.#paint(font, page, instances);
    }
    this.#mips.draw(
      this.#texture,
      pages.map(({ page }) => page),
    );
  }

  /**
   * A number that stays the same until the task ends that records with it. What is recorded is taken to be submitted by
   * then, so only later may its tiles be given to other glyphs.
   */
  #pass(): number {
    if (!this.#counting) {
      this.#counting = true;
      setTimeout(() => {
        this.#counting = false;
        this.#task += 1;
      });
    }
    return this.#task;
  }

  #create(): GPUTexture {
    const { size, pages } = this.#cells;
    return this.#root.device.createTexture({
      size: [size, size, pages],
      format: TILE_FORMAT,
      mipLevelCount: TILE_TOP_LEVEL + 1,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.COPY_DST,
    });
  }

  /** Copies the tiles of `before` into the texture that takes its place, where they have the same cells. */
  #keep(before: GPUTexture): void {
    const { device } = this.#root;
    const encoder = device.createCommandEncoder();
    for (let mipLevel = 0; mipLevel <= TILE_TOP_LEVEL; mipLevel += 1) {
      const size = before.width >> mipLevel;
      encoder.copyTextureToTexture({ texture: before, mipLevel }, { texture: this.#texture, mipLevel }, [
        size,
        size,
        before.depthOrArrayLayers,
      ]);
    }
    device.queue.submit([encoder.finish()]);
  }

  #copy(page: number, pictures: readonly PictureCopy[]): void {
    const { width: size } = this.#texture;
    for (const { canvas, instances, count } of pictureSheets(pictures)) {
      for (let index = 0; index < count; index += 1) {
        const [left, top, , , x, y] = instances.subarray(index * 8) as unknown as number[];
        this.#root.device.queue.copyExternalImageToTexture(
          { source: canvas, origin: [x!, y!] },
          {
            texture: this.#texture,
            origin: [Math.round(((left! + 1) / 2) * size), Math.round(((1 - top!) / 2) * size), page],
            premultipliedAlpha: true,
          },
          [TILE_SIZE, TILE_SIZE],
        );
      }
    }
  }

  #paint(font: ColorFontBuffers, page: number, instances: Float32Array<ArrayBuffer>): void {
    const { device } = this.#root;
    const buffer = device.createBuffer({
      size: instances.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(buffer, 0, instances);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.#texture.createView({
            dimension: '2d',
            baseArrayLayer: page,
            arrayLayerCount: 1,
            mipLevelCount: 1,
          }),
          loadOp: 'load',
          storeOp: 'store',
        },
      ],
    });
    this.#paints!
      .with(
        this.#root.createBindGroup(tileFont, {
          table: font.table.gpu,
          headers: font.headers.view,
          curves: font.curves.view,
        }),
      )
      .with(tileInstances, buffer)
      .with(pass)
      .draw(6, instances.length / INSTANCE_NUMBERS);
    pass.end();
    device.queue.submit([encoder.finish()]);
    buffer.destroy();
  }
}

function paintPipeline(root: TgpuRoot) {
  const flat = d.interpolate('flat', d.vec4f);
  const vertex = tgpu.vertexFn({
    in: { index: d.builtin.vertexIndex, cell: d.vec4f, area: d.vec4f, program: d.vec4f, bounds: d.vec4f },
    out: { position: d.builtin.position, point: d.vec2f, program: flat, bounds: flat },
  })((input) => {
    'use gpu';
    const unit = corner(input.index);
    return {
      position: d.vec4f(input.cell.xy.add(unit.mul(input.cell.zw)), 0, 1),
      point: std.mix(input.area.xy, input.area.zw, unit),
      program: input.program,
      bounds: input.bounds,
    };
  });
  const fragment = tgpu.fragmentFn({ in: { point: d.vec2f, program: flat, bounds: flat }, out: d.vec4f })((input) => {
    'use gpu';
    const glyph = TypeGpuColorGlyph({
      address: d.i32(input.program.x),
      count: d.i32(input.program.y),
      flags: d.i32(input.program.z),
      bounds: input.bounds,
      text: d.vec3f(0),
    });
    return colorGlyph(glyph, input.point, std.dpdx(input.point), std.dpdy(input.point));
  });
  return withColorFont(root, tileFont as unknown as ColorFontLayout).createRenderPipeline({
    vertex,
    fragment,
    attribs: tileInstances.attrib,
    targets: { format: TILE_FORMAT },
  });
}

/** Draws each smaller level of a page from the one above it. */
class Mipmaps {
  readonly #device: GPUDevice;
  #pipeline: GPURenderPipeline | undefined;

  constructor(device: GPUDevice) {
    this.#device = device;
  }

  draw(texture: GPUTexture, pages: readonly number[]): void {
    this.#pipeline ??= this.#create();
    const encoder = this.#device.createCommandEncoder();
    for (const page of pages) {
      const view = (level: number) =>
        texture.createView({
          dimension: '2d',
          baseArrayLayer: page,
          arrayLayerCount: 1,
          baseMipLevel: level,
          mipLevelCount: 1,
        });
      for (let level = 1; level <= TILE_TOP_LEVEL; level += 1) {
        const pass = encoder.beginRenderPass({
          colorAttachments: [{ view: view(level), loadOp: 'clear', storeOp: 'store' }],
        });
        pass.setPipeline(this.#pipeline);
        pass.setBindGroup(
          0,
          this.#device.createBindGroup({
            layout: this.#pipeline.getBindGroupLayout(0),
            entries: [{ binding: 0, resource: view(level - 1) }],
          }),
        );
        pass.draw(3);
        pass.end();
      }
    }
    this.#device.queue.submit([encoder.finish()]);
  }

  #create(): GPURenderPipeline {
    // Every level is exactly half the one above, so a texel is the mean of four.
    const module = this.#device.createShaderModule({
      code: `@group(0) @binding(0) var above: texture_2d<f32>;
@vertex fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  return vec4f(f32(index & 1) * 4 - 1, f32(index >> 1) * 4 - 1, 0, 1);
}
@fragment fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let at = vec2i(position.xy) * 2;
  return (textureLoad(above, at, 0) + textureLoad(above, at + vec2i(1, 0), 0)
    + textureLoad(above, at + vec2i(0, 1), 0) + textureLoad(above, at + vec2i(1, 1), 0)) / 4;
}`,
    });
    return this.#device.createRenderPipeline({
      layout: 'auto',
      vertex: { module },
      fragment: { module, targets: [{ format: TILE_FORMAT }] },
    });
  }
}
