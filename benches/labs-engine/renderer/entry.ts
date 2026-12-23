/** Scenes the renderer benches draw. `build-renderer.mts` bundles this against the Glyph of one worktree. */
import { glyph, msdf } from '@pmndrs/glyph';
import { defineThreeConfig } from '@pmndrs/glyph/three';
import { defineTypeGpuConfig, type TypeGpuText } from '@pmndrs/glyph/typegpu';
import * as THREE from 'three/webgpu';
import tgpu from 'typegpu';

// From the worktree that is measured, because an older Glyph cannot read a font baked by a newer one.
import interUrl from 'worktree:apps/typegpu-hello-world/assets/inter-latin.font.glb?url';

export const WIDTH = 832;
export const HEIGHT = 600;
const FORMAT = 'rgba8unorm';
/** The letters that frames put into a label. */
export const LETTERS = 'bcdeghnopqsuxyz';

/** What a frame of a scene can change before it is drawn. */
export interface Scene {
  /** Replaces the last letter of one label. */
  letter(label: number, letter: string): void;
  /** Gives one label a longer or a shorter text. */
  length(label: number, long: boolean): void;
  move(label: number, by: number): void;
  readonly count: number;
}

const text = (label: number) => `Label ${String(label).padStart(4, '0')}a`;
const place = (label: number): [number, number] => [2 + (label % 25) * 32, 1 + Math.floor(label / 25) * 14.9];
const style = (label: number) => ({ fontSize: 7 + (label % 5), color: '#ffffff' });

async function inter() {
  await glyph.init();
  const face = glyph.fontFace(interUrl, { format: msdf });
  await face.load();
  return face;
}

/** Labels drawn straight through TypeGPU into a pass of the caller's device. */
export async function typeGpuLabels(device: GPUDevice, count: number) {
  const font = await inter();
  const handle = glyph.handle(
    'labs:typegpu',
    defineTypeGpuConfig({ root: tgpu.initFromDevice({ device }), format: FORMAT }),
  );
  const texts: TypeGpuText[] = Array.from({ length: count }, (_, label) =>
    handle.createText({
      font,
      text: text(label),
      position: place(label),
      style: style(label),
      layout: { wrap: 'none' },
    }),
  );
  const target = device.createTexture({
    size: [WIDTH, HEIGHT],
    format: FORMAT,
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const view = target.createView();
  const scene: Scene = {
    count,
    letter: (label, letter) => texts[label]!.update({ text: text(label).slice(0, -1) + letter }),
    length: (label, long) => texts[label]!.update({ text: long ? `${text(label)} more` : text(label) }),
    move(label, by) {
      const [x, y] = place(label);
      texts[label]!.update({ position: [x + by, y] });
    },
  };
  const descriptor = {
    colorAttachments: [{ view, clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' }],
  } satisfies GPURenderPassDescriptor;
  // Every letter the frames use is in the atlas before the first of them, which draws several rounds into one pass.
  for (const content of [`${text(0)} more ${LETTERS}`, text(0)]) {
    texts[0]!.update({ text: content });
    glyph.shape();
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass(descriptor);
    handle.draw(pass, { width: WIDTH, height: HEIGHT });
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
  return {
    scene,
    descriptor,
    shape: () => glyph.shape(),
    draw: (pass: GPURenderPassEncoder) => handle.draw(pass, { width: WIDTH, height: HEIGHT }),
    /** Pixels that are not black, which shows that the labels are there. */
    async lit(): Promise<number> {
      const bytesPerRow = WIDTH * 4;
      const buffer = device.createBuffer({
        size: bytesPerRow * HEIGHT,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const encoder = device.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture: target }, { buffer, bytesPerRow }, [WIDTH, HEIGHT]);
      device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(GPUMapMode.READ);
      const pixels = litPixels(new Uint8Array(buffer.getMappedRange()));
      buffer.destroy();
      return pixels;
    },
  };
}

/** The same labels as Three.js objects, through its WebGPU renderer. */
export async function threeLabels(count: number) {
  const font = await inter();
  const renderer = new THREE.WebGPURenderer({ antialias: false });
  renderer.setSize(WIDTH, HEIGHT, false);
  await renderer.init();
  const target = new THREE.RenderTarget(WIDTH, HEIGHT);
  renderer.setRenderTarget(target);
  const camera = new THREE.OrthographicCamera(0, WIDTH, 0, -HEIGHT, 0.1, 10);
  camera.position.z = 1;
  const world = new THREE.Scene();
  const handle = glyph.handle('labs:three', defineThreeConfig());
  const texts = Array.from({ length: count }, (_, label) => {
    const made = handle.createText({ font, text: text(label), style: style(label), layout: { wrap: 'none' } });
    const [x, y] = place(label);
    made.position.set(x, -y, 0);
    world.add(made);
    return made;
  });
  const scene: Scene = {
    count,
    letter(label, letter) {
      texts[label]!.text = text(label).slice(0, -1) + letter;
    },
    length(label, long) {
      texts[label]!.text = long ? `${text(label)} more` : text(label);
    },
    move(label, by) {
      texts[label]!.position.x = place(label)[0] + by;
    },
  };
  return {
    scene,
    draw: () => renderer.render(world, camera),
    lit: async () => litPixels((await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT)) as Uint8Array),
  };
}

function litPixels(pixels: Uint8Array): number {
  let lit = 0;
  for (let at = 0; at < pixels.length; at += 4) if (pixels[at] !== 0) lit += 1;
  return lit;
}
