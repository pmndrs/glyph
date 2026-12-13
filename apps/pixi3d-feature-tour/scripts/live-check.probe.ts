import { verifyTour } from '@pmndrs/glyph-feature-tour-shared';
import { ready } from '/src/main.ts';

const tour = await ready;
tour.pause();
const { app, layout } = tour;
const backend = new URLSearchParams(location.search).get('backend') === 'webgl' ? 'webgl' : 'webgpu';
if (app.renderer.name !== backend) throw new Error(`PixiJS chose ${app.renderer.name}, not ${backend}`);

// One pixel per layout unit, read from the canvas in the task that drew it, before the frame is presented.
app.renderer.resize(layout.width, layout.height, 1);
// One frame to settle the new size. On WebGL2 the first frame after a resize differed from the second by 1/255 in one
// channel of one pixel, where a Slug label overlaps an MSDF one; every later frame of the same time is identical.
tour.setTime(0);
tour.draw();
const surface = new OffscreenCanvas(layout.width, layout.height);
const context = surface.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })!;

function capture(seconds: number): Promise<Uint8Array> {
  tour.setTime(seconds);
  tour.draw();
  context.drawImage(app.canvas, 0, 0);
  return Promise.resolve(new Uint8Array(context.getImageData(0, 0, layout.width, layout.height).data.buffer));
}

try {
  const report = await verifyTour({
    layout,
    editor: tour.editor,
    richText: tour.richText,
    text: tour.text,
    capture,
  });
  console.log(`pixi3d-feature-tour-live-ok ${backend}`, JSON.stringify(report));
} finally {
  window.dispatchEvent(new Event('pagehide'));
}
export {};
