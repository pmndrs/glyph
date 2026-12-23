/** Draws one color glyph with Glyph's shader into a target of its own and reads it back. */
import { ColorAtlas, type ColorGlyphSource } from '@pmndrs/glyph/color';
import { colorGlyph } from '@pmndrs/glyph/shaders/tsl/color';
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

export class ColorDrawing {
  readonly renderer: THREE.WebGPURenderer;
  readonly atlas: ColorAtlas;
  readonly #webgl: boolean;
  readonly #text = TSL.uniform(new THREE.Vector3());
  readonly #program = TSL.uniform(new THREE.Vector3());
  readonly #bounds = TSL.uniform(new THREE.Vector4());
  readonly #scene = new THREE.Scene();

  /** Encodes glyphs `0` to `count - 1` of the source. */
  constructor(source: ColorGlyphSource, count: number, webgl: boolean) {
    this.#webgl = webgl;
    this.renderer = new THREE.WebGPURenderer({ antialias: false, forceWebGL: webgl });
    this.atlas = new ColorAtlas(source);
    for (let glyph = 0; glyph < count; glyph += 1) this.atlas.program(glyph);
    const { table, headers, curves } = this.atlas;
    const resources = {
      table: gridTexture(table.data, table.lines, THREE.RGBAFormat),
      headers: gridTexture(headers.data, headers.lines, THREE.RedIntegerFormat),
      curves: gridTexture(curves.data, curves.lines, THREE.RGBAIntegerFormat),
    };
    const material = new THREE.NodeMaterial();
    material.vertexNode = TSL.vec4(TSL.positionGeometry.xy.mul(2).sub(1), 0, 1);
    const uv = TSL.varying(TSL.positionGeometry.xy);
    material.fragmentNode = TSL.Fn(() =>
      colorGlyph(
        {
          address: TSL.int(this.#program.x),
          count: TSL.int(this.#program.y),
          flags: TSL.int(this.#program.z),
          bounds: this.#bounds,
          text: this.#text,
        },
        TSL.mix(this.#bounds.xy, this.#bounds.zw, uv),
        resources,
      ),
    )();
    material.depthTest = material.depthWrite = false;
    material.blending = THREE.NoBlending;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).translate(0.5, 0.5, 0), material);
    mesh.frustumCulled = false;
    this.#scene.add(mesh);
  }

  async init(): Promise<void> {
    await this.renderer.init();
    this.renderer.setClearColor(0, 0);
  }

  /** The pixels of the glyph's bounds, multiplied by alpha, from the top row down. */
  async pixels(glyph: number, size: number, text: readonly [number, number, number] = [0, 0, 0]): Promise<Uint8Array> {
    const program = this.atlas.program(glyph);
    const result = new Uint8Array(size * size * 4);
    if (program === undefined) return result;
    this.#program.value.set(program.address, program.count, program.flags);
    this.#bounds.value.set(...program.bounds);
    this.#text.value.set(...text);
    const target = new THREE.RenderTarget(size, size, { depthBuffer: false, colorSpace: THREE.NoColorSpace });
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.#scene, new THREE.OrthographicCamera());
    const read = (await this.renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size)) as Uint8Array;
    const stride = read.length === size * size * 4 ? size * 4 : Math.ceil((size * 4) / 256) * 256;
    for (let y = 0; y < size; y += 1) {
      const from = (this.#webgl ? size - 1 - y : y) * stride;
      result.set(read.subarray(from, from + size * 4), y * size * 4);
    }
    target.dispose();
    return result;
  }
}

export function gridTexture(
  data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>,
  lines: number,
  format: THREE.PixelFormat,
): THREE.DataTexture {
  const type = data instanceof Float32Array ? THREE.FloatType : THREE.UnsignedIntType;
  const texture = new THREE.DataTexture(data, 1024, lines, format, type);
  texture.needsUpdate = true;
  return texture;
}

/** Canvas pixels as Glyph's come: multiplied by alpha. */
export function canvasPixels(canvas: OffscreenCanvas): Uint8Array {
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
  return Uint8Array.from(data, (value, index) =>
    index % 4 === 3 ? value : Math.round((value * data[index - (index % 4) + 3]!) / 255),
  );
}
