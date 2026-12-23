/** The plain TypeGPU renderer of the shape proof: render passes of the page's own. */
import { path } from '@pmndrs/glyph/shape';
import { createTypeGpuShapes, type TypeGpuShape, type TypeGpuShapes } from '@pmndrs/glyph/typegpu/shape';
import { Euler, Matrix4, PerspectiveCamera, WebGPUCoordinateSystem } from 'three/webgpu';
import tgpu, { d, std } from 'typegpu';

import type { ShapeProofRenderer, ShapeProofTilt } from './shape-proof-contract.ts';
import { difference, SIZE } from './shape-proof-pixels.ts';

const FORMAT = 'rgba8unorm';

export async function createTypeGpuRenderer(): Promise<ShapeProofRenderer> {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter!.requestDevice();
  const errors: string[] = [];
  device.addEventListener('uncapturederror', (event) => errors.push(event.error.message));
  const root = tgpu.initFromDevice({ device });
  const shapes = createTypeGpuShapes({ root, format: FORMAT });

  // The tilted views go through a projection the caller binds, as a scene's camera would be.
  const camera = tgpu.bindGroupLayout({ matrix: { uniform: d.mat4x4f } });
  const matrix = root.createUniform(d.mat4x4f);
  const tilted = createTypeGpuShapes({
    root,
    format: FORMAT,
    transformPosition: (position) => {
      'use gpu';
      return std.mul(camera.$.matrix, d.vec4f(position, 1));
    },
  });
  const encoded = createTypeGpuShapes({ root, format: `${FORMAT}-srgb` });
  const cameraGroup = root.createBindGroup(camera, { matrix });

  return {
    errors,
    async draw(properties, { size, scale, origin, tilt }) {
      const owner = tilt === undefined ? shapes : tilted;
      const shape = owner.createShape({
        ...properties,
        ...(tilt === undefined ? { transform: [scale, 0, 0, scale, origin * scale, origin * scale] as const } : {}),
      });
      if (tilt !== undefined) matrix.write(tiltMatrix(tilt));
      const pixels = await capture(tilt === undefined ? shapes : tilted.with(cameraGroup), size);
      shape.dispose();
      return pixels;
    },
    async drawSvg(source) {
      const drawing = shapes.createSvg(source);
      const pixels = await capture(shapes);
      drawing.dispose();
      return pixels;
    },
    blendsLinearly: true,
    async paint(source, next) {
      const drawing = typeof source === 'string' ? encoded.createSvg(source) : encoded.createShape(source);
      let pixels = await capture(encoded, SIZE, undefined, `${FORMAT}-srgb`);
      if (next !== undefined) {
        (drawing as TypeGpuShape).update(next);
        pixels = await capture(encoded, SIZE, undefined, `${FORMAT}-srgb`);
      }
      drawing.dispose();
      return pixels;
    },
    behaviours,
  };

  function tiltMatrix({ rotation, stretch }: ShapeProofTilt): d.m4x4f {
    const view = new PerspectiveCamera(50, 1, 1, 1000);
    view.coordinateSystem = WebGPUCoordinateSystem;
    view.updateProjectionMatrix();
    const model = new Matrix4()
      .makeRotationFromEuler(new Euler(...rotation))
      .multiply(new Matrix4().makeScale(1, -stretch, 1));
    const e = view.projectionMatrix.multiply(new Matrix4().makeTranslation(0, 0, -200)).multiply(model).elements;
    const column = (at: number) => d.vec4f(e[at]!, e[at + 1]!, e[at + 2]!, e[at + 3]!);
    return d.mat4x4f(column(0), column(4), column(8), column(12));
  }

  async function capture(
    drawn: Pick<TypeGpuShapes, 'draw'>,
    size = SIZE,
    record?: (pass: GPURenderPassEncoder) => void,
    format: GPUTextureFormat = FORMAT,
  ): Promise<Uint8ClampedArray> {
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC;
    const target = device.createTexture({ size: [size, size], format, usage });
    const bytesPerRow = Math.ceil((size * 4) / 256) * 256;
    const readback = device.createBuffer({
      size: bytesPerRow * size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: target.createView(), clearValue: [0, 0, 0, 1], loadOp: 'clear' as const, storeOp: 'store' as const },
      ],
    });
    record?.(pass);
    drawn.draw(pass, { width: size, height: size });
    pass.end();
    encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow }, [size, size]);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const padded = new Uint8Array(readback.getMappedRange());
    const pixels = new Uint8ClampedArray(size * size * 4);
    for (let row = 0; row < size; row += 1) {
      pixels.set(padded.subarray(row * bytesPerRow, row * bytesPerRow + size * 4), row * size * 4);
    }
    readback.destroy();
    target.destroy();
    return pixels;
  }

  async function behaviours(): Promise<Record<string, boolean>> {
    const results: Record<string, boolean> = {};
    const same = (left: Uint8ClampedArray, right: Uint8ClampedArray) =>
      left.every((value, index) => value === right[index]);
    const many = createTypeGpuShapes({ root, format: FORMAT });
    const square = path('M0 0H20V20H0Z');
    const chevron = path('M0 0L20 10L0 20');
    const made = Array.from({ length: 600 }, (_, index) => {
      const turn = [Math.cos(index), -Math.sin(index), Math.sin(index), Math.cos(index)] as const;
      return many.createShape({
        path: index % 3 === 0 ? chevron : square,
        fill: index % 3 === 0 ? null : [index / 600, 1 - index / 600, 0.5, 1],
        stroke: index % 3 === 0 ? '#fff' : null,
        strokeWidth: 3,
        opacity: 0.6,
        transform: [...turn, (index * 37) % SIZE, (index * 53) % SIZE],
      });
    });
    let draws = 0;
    const all = await capture(many, SIZE, (pass) => {
      const draw = pass.draw.bind(pass);
      pass.draw = (...counts) => {
        draws += 1;
        draw(...counts);
      };
    });
    results['600 shapes take 1 draw'] = draws === 1;
    const moved = made[1]!;
    moved.update({ fill: null, stroke: '#ff0000', transform: [1, 0, 0, 1, 100, 100] });
    results['a change shows in the next frame'] = !same(all, await capture(many));
    moved.update({ visible: false });
    const hidden = await capture(many);
    moved.dispose();
    results['hiding equals removing'] = difference('hiding against removing', hidden, await capture(many)).worst === 0;
    many.dispose();
    results['disposing the root disposes its shapes'] = made.every((shape) => shape.disposed);

    // Outlines replaced over and over must not grow the atlas without bound, nor disturb a shape that stays.
    const still = shapes.createShape({
      path: path('M16 96C48 -20 80 210 112 96S160 20 176 120'),
      fill: null,
      stroke: '#ffffff',
      strokeWidth: 4,
    });
    const original = await capture(shapes);
    const churn = shapes.createShape({ path: square, visible: false });
    for (let index = 0; index < 3000; index += 1) {
      churn.update({ path: path((pen) => pen.ellipse(0, 0, 5 + index)) });
    }
    results['a shape survives 3000 replaced outlines'] = same(original, await capture(shapes));
    churn.dispose();
    still.dispose();

    const back = shapes.createShape({ path: path('M0 0H192V192H0Z'), fill: 'rebeccapurple' });
    const middle = (SIZE / 2) * (SIZE + 1) * 4;
    const purple = (await capture(shapes)).slice(middle, middle + 3);
    // #663399 as linear light.
    results['a named color is its linear value'] = [34, 8, 81].every((want, at) => Math.abs(purple[at]! - want) <= 1);
    const front = shapes.createShape({ path: path('M0 0H192V192H0Z') });
    results['a later shape covers an earlier'] = (await capture(shapes))[middle] === 255;
    front.dispose();
    back.dispose();
    return results;
  }
}
