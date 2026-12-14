// The browser side of a live check for a tour that draws to a canvas: read each frame from the canvas and hand it to
// `verifyTour`.
import type { TourLayout } from './content';
import { verifyTour, type TourReport, type TourUnderTest } from './verify';

export type Backend = 'webgpu' | 'webgl';

/** The backend the page was asked for: `?backend=webgl` selects WebGL2, anything else WebGPU. */
export function requestedBackend(): Backend {
  return new URLSearchParams(location.search).get('backend') === 'webgl' ? 'webgl' : 'webgpu';
}

/**
 * Copies a canvas whose backing store is one pixel per layout unit into opaque RGBA rows from the top. Call the
 * returned function in the task that drew the frame, before the browser presents it: a WebGPU canvas and a WebGL2
 * canvas without `preserveDrawingBuffer` are both readable then.
 */
export function canvasReader(canvas: HTMLCanvasElement, layout: TourLayout): () => Uint8Array {
  const surface = new OffscreenCanvas(layout.width, layout.height);
  const context = surface.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
  if (context === null) throw new Error('A 2D context is needed to read the frame');
  return () => {
    if (canvas.width !== layout.width || canvas.height !== layout.height) {
      throw new Error(
        `the canvas is ${String(canvas.width)}x${String(canvas.height)}, not one pixel per layout unit ` +
          `(${String(layout.width)}x${String(layout.height)})`,
      );
    }
    context.drawImage(canvas, 0, 0);
    return new Uint8Array(context.getImageData(0, 0, layout.width, layout.height).data.buffer);
  };
}

/** What a mounted tour whose framework owns its frame loop hands to its live check. */
export interface MountedTour extends Omit<TourUnderTest, 'capture'> {
  readonly canvas: HTMLCanvasElement;
  /** The backend the renderer chose. */
  readonly backend: Backend;
  /** Stops the clock and the frame loop, and sizes the backing store to one pixel per layout unit. */
  hold(): void;
  /** Renders every animation at `seconds` and draws one frame; the canvas holds that frame when this settles. */
  frame(seconds: number): void | Promise<void>;
}

/** Holds a mounted tour, requires the backend the page was asked for, and runs the shared checks on its canvas. */
export async function verifyMountedTour(tour: MountedTour): Promise<TourReport> {
  const backend = requestedBackend();
  if (tour.backend !== backend) throw new Error(`the renderer chose ${tour.backend}, not ${backend}`);
  tour.hold();
  const read = canvasReader(tour.canvas, tour.layout);
  return verifyTour({
    ...tour,
    capture: async (seconds) => {
      await tour.frame(seconds);
      return read();
    },
  });
}
