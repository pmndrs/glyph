import { palette, verifyTour } from '@pmndrs/glyph-feature-tour-shared';
import { ready } from '/src/main.ts';

const tour = await ready;
tour.pause();
const { root, layout } = tour;
const errors: string[] = [];
root.device.addEventListener('uncapturederror', (event: GPUUncapturedErrorEvent) => errors.push(event.error.message));

// The tour draws into any pass: here a texture of one pixel per layout unit, read back after each frame.
const format = navigator.gpu.getPreferredCanvasFormat();
const target = root.device.createTexture({
  size: [layout.width, layout.height],
  format,
  usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
});
// A copied row is padded to a multiple of 256 bytes.
const rowBytes = Math.ceil((layout.width * 4) / 256) * 256;
const readback = root.device.createBuffer({
  size: rowBytes * layout.height,
  usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
});
const clear = [1, 3, 5].map((at) => parseInt(palette.canvas.slice(at, at + 2), 16) / 255);

async function capture(seconds: number): Promise<Uint8Array> {
  tour.setTime(seconds);
  root.device.pushErrorScope('validation');
  const encoder = root.device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [
      {
        view: target.createView(),
        clearValue: [clear[0]!, clear[1]!, clear[2]!, 1],
        loadOp: 'clear',
        storeOp: 'store',
      },
    ],
  });
  tour.record(pass);
  pass.end();
  encoder.copyTextureToBuffer({ texture: target }, { buffer: readback, bytesPerRow: rowBytes }, [
    layout.width,
    layout.height,
  ]);
  root.device.queue.submit([encoder.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  const padded = new Uint8Array(readback.getMappedRange());
  const pixels = new Uint8Array(layout.width * layout.height * 4);
  for (let row = 0; row < layout.height; row += 1) {
    pixels.set(padded.subarray(row * rowBytes, row * rowBytes + layout.width * 4), row * layout.width * 4);
  }
  readback.unmap();
  const error = await root.device.popErrorScope();
  if (error !== null) throw new Error(error.message);
  if (format.startsWith('bgra')) {
    for (let at = 0; at < pixels.length; at += 4) {
      const blue = pixels[at]!;
      pixels[at] = pixels[at + 2]!;
      pixels[at + 2] = blue;
    }
  }
  return pixels;
}

try {
  const report = await verifyTour({
    layout,
    editor: tour.editor,
    richText: tour.richText,
    text: tour.text,
    capture,
  });
  if (errors.length !== 0) throw new Error(errors.join('\n'));
  console.log('typegpu-feature-tour-live-ok', JSON.stringify(report));
} finally {
  readback.destroy();
  target.destroy();
  window.dispatchEvent(new Event('pagehide'));
}
export {};
