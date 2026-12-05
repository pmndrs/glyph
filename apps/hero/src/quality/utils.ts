import type { World } from 'koota';
import { BUDGET_MS } from './content';
import { Quality } from './traits';

/**
 * How the piece paces itself on a display that refreshes every `displayMs`. It draws every frame of a display up
 * to about 90 Hz and every `every`-th frame of a faster one, so the pace is always a whole number of refreshes: a
 * fixed 60 on a 75 Hz or 100 Hz display would draw every second frame, at 37 or 50, and look like a slow page.
 * The budget is that pace with room to spare, and never less than a 60 Hz display's, so a display that itself runs
 * slow, as a browser saving power does, is not mistaken for a page dropping frames.
 */
export function cadence(displayMs: number): { fps: number; budgetMs: number } {
  const every = Math.max(1, Math.round(1000 / displayMs / 60));

  return {
    // Zero is no cap. A cap sits a little above the pace it asks for, so timer jitter never skips a frame.
    fps: every === 1 ? 0 : (1000 / (displayMs * every)) * 1.04,
    budgetMs: Math.max(BUDGET_MS, displayMs * every * 1.26),
  };
}

/** A frame job's options, with the pace the display was measured to need. */
export function paced<Options extends object>(world: World, options: Options): Options & { fps?: number } {
  const { fps } = world.get(Quality)!;

  return fps > 0 ? { ...options, fps } : options;
}
