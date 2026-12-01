import { trait } from 'koota';
import { BUDGET_MS } from './content';

/** What the frame may spend. `lite` is the tier for phones and weak GPUs, chosen at load or after slow frames. */
export type Tier = 'full' | 'lite';

export const Quality = trait({
  tier: 'full' as Tier,
  /** A tier waiting for the next cut: changing tier rebuilds the canvas, which must not happen mid-shot. */
  pendingTier: undefined as Tier | undefined,
  /** The share of the tier's pixel ratio being drawn, lowered while frames run over budget. */
  scale: 1,
  /**
   * The most `scale` may be given back to. It starts at one and comes down to wherever a restored step had to be
   * shed again, so a page that cannot hold a resolution is not offered it twice.
   */
  ceiling: 1,
  /** The smoothed frame interval when resolution was first shed, to judge whether shedding it shortened frames. */
  shedFrom: 0,
  /**
   * The frame interval is not the resolution's doing, so the budget has stopped steering by it: a browser that
   * shows half its display's frames, as one saving power does, is as slow at any resolution.
   */
  resigned: false as boolean,
  /** Seconds since resolution was last given back. A shed soon after one means that step was too much. */
  sinceRestore: Infinity,
  /** The visitor asked for less motion: no camera moves, no springs, no attract loop. */
  reducedMotion: false,
  /** The most frames a second the piece draws, or zero for every frame the display shows. */
  fps: 0,
  /** A smoothed frame interval over this many milliseconds is a page dropping frames. */
  budgetMs: BUDGET_MS,
  /** The smoothed frame interval, in milliseconds. */
  frameMs: 0,
  /** Seconds the smoothed frame has spent over budget, and under it with room to spare. */
  overBudget: 0,
  underBudget: 0,
});
