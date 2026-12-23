import { canvasReader, requestedBackend, verifyTour } from '@pmndrs/glyph-feature-tour-shared';
import { ready } from '/src/main.ts';

const tour = await ready;
tour.pause();
const { app, layout } = tour;
const backend = requestedBackend();
if (app.renderer.name !== backend) throw new Error(`PixiJS chose ${app.renderer.name}, not ${backend}`);

// One pixel per layout unit, read from the canvas in the task that drew it, before the frame is presented.
app.renderer.resize(layout.width, layout.height, 1);
const read = canvasReader(app.canvas, layout);

try {
  const report = await verifyTour({
    layout,
    editor: tour.editor,
    richText: tour.richText,
    text: tour.text,
    capture: (seconds) => {
      tour.setTime(seconds);
      tour.draw();
      return Promise.resolve(read());
    },
  });
  console.log(`pixi3d-feature-tour-live-ok ${backend}`, JSON.stringify(report));
} finally {
  window.dispatchEvent(new Event('pagehide'));
}
export {};
