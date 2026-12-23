/** Texts of one color font test, drawn with the integration that `?renderer=` names. */
import { createFontStack, glyph, type Font, type TextStyle, type txt } from '@pmndrs/glyph';
import type { slug } from '@pmndrs/glyph';
import type { color } from '@pmndrs/glyph/three/color';

type Format = typeof color | typeof slug;

export interface HostTextOptions {
  readonly font: Font<Format>;
  readonly text: string | ReturnType<typeof txt<Format>>;
  readonly style: TextStyle;
}

export interface HostText {
  /** Moves the text so that its box has its upper left corner there. */
  place(x: number, y: number): void;
  glyphs(): { readonly x: ArrayLike<number>; readonly y: ArrayLike<number> };
  dispose(): void;
}

export interface ColorHost {
  /** Shown until it is disposed. */
  createText(options: HostTextOptions): HostText;
  /** From the top row down, sRGB-encoded and multiplied by alpha. */
  pixels(width: number, height: number): Promise<Uint8Array>;
  /** Resolves once what the drawn glyphs need is ready for the next drawing. */
  ready(): Promise<void>;
}

/** After `glyph.init()`. */
export function createColorHost(search: URLSearchParams): Promise<ColorHost> {
  if (search.get('renderer') === 'typegpu') return typeGpuHost();
  return threeHost(search.get('backend') === 'webgl', search.get('shaders') === 'typegpu');
}

async function threeHost(webgl: boolean, typeGpuShaders: boolean): Promise<ColorHost> {
  const { colorGlyphsReady } = await import('@pmndrs/glyph/three/color');
  const { defineThreeConfig } = await (typeGpuShaders
    ? import('@pmndrs/glyph/three/typegpu')
    : import('@pmndrs/glyph/three'));
  const { Stage } = await import('./color-stage.ts');
  const stage = new Stage(webgl);
  await stage.init();
  const root = glyph.handle('color-host', defineThreeConfig({}))('color-host');
  return {
    createText(options) {
      const text = root.createText<Format>(options);
      stage.scene.add(text);
      return {
        place: (x, y) => void text.position.set(x, -y, 0),
        glyphs: () => text.glyphs(),
        dispose() {
          text.removeFromParent();
          text.dispose();
        },
      };
    },
    pixels: (width, height) => stage.pixels(width, height),
    ready: () => colorGlyphsReady(stage.renderer),
  };
}

async function typeGpuHost(): Promise<ColorHost> {
  const { colorGlyphsReady } = await import('@pmndrs/glyph/typegpu/color');
  const { defineTypeGpuConfig } = await import('@pmndrs/glyph/typegpu');
  const { default: tgpu } = await import('typegpu');
  const { encodePixels } = await import('./color-pixels.ts');
  const root = await tgpu.init();
  const { device } = root;
  device.addEventListener('uncapturederror', ({ error }) => reportError(new Error(error.message)));
  const format = 'rgba16float';
  const handle = glyph.handle('color-host', defineTypeGpuConfig({ root, format }));
  return {
    createText(options) {
      const text = handle.createText({ ...options, font: createFontStack(options.font) });
      return {
        place: (x, y) => text.update({ position: [x, y] }),
        glyphs() {
          glyph.shape();
          return text.glyphs();
        },
        dispose: () => text.dispose(),
      };
    },
    async pixels(width, height) {
      const target = device.createTexture({
        size: [width, height],
        format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      const bytesPerRow = Math.ceil((width * 8) / 256) * 256;
      const readback = device.createBuffer({
        size: bytesPerRow * height,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      glyph.shape();
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
      });
      handle.draw(pass, { width, height });
      pass.end();
      encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow }, [width, height]);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const pixels = encodePixels(new Uint16Array(readback.getMappedRange()), width, height);
      readback.destroy();
      target.destroy();
      return pixels;
    },
    ready: () => colorGlyphsReady(root),
  };
}
