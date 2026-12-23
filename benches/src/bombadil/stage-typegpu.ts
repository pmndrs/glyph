import { glyph } from '@pmndrs/glyph';
import { defineTypeGpuConfig } from '@pmndrs/glyph/typegpu';
import tgpu, { d } from 'typegpu';

import { attempt, publish, type StageRenderer } from './stage';

const FORMAT = 'rgba8unorm';

export async function createTypeGpuRenderer(): Promise<StageRenderer> {
  const adapter = await navigator.gpu.requestAdapter();
  if (adapter === null) throw new Error('WebGPU adapter is unavailable');
  const device = await adapter.requestDevice();
  const root = tgpu.initFromDevice({ device });
  const scroll = root.createUniform(d.f32);
  let [width, height] = [0, 0];
  let target: GPUTexture | undefined;

  return {
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    resize(nextWidth, nextHeight) {
      [width, height] = [nextWidth, nextHeight];
      target?.destroy();
      target = device.createTexture({
        size: [width, height],
        format: FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
    },
    createStage(name) {
      const handle = glyph.handle(
        name,
        defineTypeGpuConfig({
          root,
          format: FORMAT,
          transformPosition: (position, viewport) => {
            'use gpu';
            return d.vec4f(
              (position.x * 2) / viewport.x - 1,
              1 - ((position.y - scroll.$) * 2) / viewport.y,
              position.z,
              1,
            );
          },
        }),
      );
      let scrolled = Number.NaN;
      return {
        add(properties, x, y) {
          const text = handle.createText({ ...properties, position: [x, y] });
          return {
            object: text,
            update: (update) => text.update(update),
            place: (left, top) => text.update({ position: [left, top] }),
            onLayout: (callback) => void (text.onLayout = callback),
            dispose: () => text.dispose(),
          };
        },
        draw(scrollY) {
          const errors: unknown[] = [];
          publish(errors);
          if (scrollY !== scrolled) scroll.write((scrolled = scrollY));
          const encoder = device.createCommandEncoder();
          const pass = encoder.beginRenderPass({
            colorAttachments: [
              { view: target!.createView(), clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' },
            ],
          });
          attempt(errors, () => handle.draw(pass, { width, height }));
          pass.end();
          device.queue.submit([encoder.finish()]);
          return errors;
        },
        dispose: () => handle.dispose(),
      };
    },
    async read() {
      const stride = Math.ceil((width * 4) / 256) * 256;
      const buffer = device.createBuffer({
        size: stride * height,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      try {
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer({ texture: target! }, { buffer, bytesPerRow: stride }, [width, height]);
        device.queue.submit([encoder.finish()]);
        await buffer.mapAsync(GPUMapMode.READ);
        const mapped = new Uint8Array(buffer.getMappedRange());
        const rows = new Uint8Array(width * 4 * height);
        for (let y = 0; y < height; y += 1)
          rows.set(mapped.subarray(y * stride, y * stride + width * 4), y * width * 4);
        return rows;
      } finally {
        buffer.destroy();
      }
    },
  };
}
