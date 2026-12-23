/** Draws one color glyph with Glyph's TypeGPU shader into a target of its own and reads it back. */
import { ColorAtlas, COLOR_ATLAS_WIDTH, type ColorGlyphSource } from '@pmndrs/glyph/color';
import {
  slugBandCurveTexelSlot,
  slugBandCurveWidthAccessor,
  slugHeaderTexelSlot,
  slugHeaderWidthAccessor,
} from '@pmndrs/glyph/shaders/typegpu';
import { colorGlyph, colorTableTexelSlot, TypeGpuColorGlyph } from '@pmndrs/glyph/shaders/typegpu/color';
import tgpu, { d, std, type TgpuRoot } from 'typegpu';

const FORMAT = 'rgba8unorm';
const layout = tgpu.bindGroupLayout({
  glyph: { uniform: TypeGpuColorGlyph },
  table: { storage: d.arrayOf(d.vec4f), access: 'readonly' },
  headers: { storage: d.arrayOf(d.u32), access: 'readonly' },
  curves: { storage: d.arrayOf(d.vec4u), access: 'readonly' },
});
const address = (coords: d.v2i) => {
  'use gpu';
  return coords.y * COLOR_ATLAS_WIDTH + coords.x;
};

export class TypeGpuColorDrawing {
  readonly #atlas: ColorAtlas;
  #root!: TgpuRoot;
  #draw!: (glyph: d.Infer<typeof TypeGpuColorGlyph>, target: GPUTexture) => void;

  /** Encodes glyphs `0` to `count - 1` of the source. */
  constructor(source: ColorGlyphSource, count: number) {
    this.#atlas = new ColorAtlas(source);
    for (let glyph = 0; glyph < count; glyph += 1) this.#atlas.program(glyph);
  }

  async init(): Promise<void> {
    const root = (this.#root = await tgpu.init());
    const { device } = root;
    device.addEventListener('uncapturederror', ({ error }) => reportError(new Error(error.message)));
    const upload = (data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>) => {
      const buffer = device.createBuffer({
        size: Math.max(data.byteLength, 16),
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      device.queue.writeBuffer(buffer, 0, data);
      return buffer;
    };
    const { table, headers, curves } = this.#atlas;
    const glyphUniform = root.createBuffer(TypeGpuColorGlyph).$usage('uniform');
    const group = root.createBindGroup(layout, {
      glyph: glyphUniform,
      table: upload(table.data),
      headers: upload(headers.data),
      curves: upload(curves.data),
    });
    const vertex = tgpu.vertexFn({
      in: { index: d.builtin.vertexIndex },
      out: { position: d.builtin.position, uv: d.vec2f },
    })(({ index }) => {
      'use gpu';
      const uv = d.vec2f(d.f32((index & 1) * 2), d.f32((index >>> 1) * 2));
      return { position: d.vec4f(uv.mul(2).sub(1), 0, 1), uv };
    });
    const fragment = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })(({ uv }) => {
      'use gpu';
      const bounds = d.vec4f(layout.$.glyph.bounds);
      const point = std.mix(bounds.xy, bounds.zw, uv);
      return colorGlyph(layout.$.glyph, point, std.dpdx(point), std.dpdy(point));
    });
    const pipeline = root
      .with(colorTableTexelSlot, (index) => {
        'use gpu';
        return d.vec4f(layout.$.table[index]!);
      })
      .with(slugHeaderWidthAccessor, COLOR_ATLAS_WIDTH)
      .with(slugBandCurveWidthAccessor, COLOR_ATLAS_WIDTH)
      .with(slugHeaderTexelSlot, (coords) => {
        'use gpu';
        return d.vec4u(layout.$.headers[address(coords)]!);
      })
      .with(slugBandCurveTexelSlot, (coords) => {
        'use gpu';
        return d.vec4u(layout.$.curves[address(coords)]!);
      })
      .createRenderPipeline({ vertex, fragment, targets: { format: FORMAT } });
    this.#draw = (glyph, target) => {
      glyphUniform.write(glyph);
      pipeline
        .with(group)
        .withColorAttachment({
          view: target.createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: [0, 0, 0, 0],
        })
        .draw(3);
    };
  }

  /** The pixels of the glyph's bounds, multiplied by alpha, from the top row down. */
  async pixels(glyph: number, size: number, text: readonly [number, number, number]): Promise<Uint8Array> {
    const program = this.#atlas.program(glyph);
    const result = new Uint8Array(size * size * 4);
    if (program === undefined) return result;
    const { device } = this.#root;
    const target = device.createTexture({
      size: [size, size],
      format: FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const { address: start, count, flags, bounds } = program;
    this.#draw({ address: start, count, flags, bounds: d.vec4f(...bounds), text: d.vec3f(...text) }, target);
    const bytesPerRow = Math.ceil((size * 4) / 256) * 256;
    const readback = device.createBuffer({
      size: bytesPerRow * size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow }, [size, size]);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const rows = new Uint8Array(readback.getMappedRange());
    for (let y = 0; y < size; y += 1) {
      result.set(rows.subarray(y * bytesPerRow, y * bytesPerRow + size * 4), y * size * 4);
    }
    readback.destroy();
    target.destroy();
    return result;
  }
}
