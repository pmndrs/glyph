import { createActions } from 'koota';
import { Quality, type Tier } from './traits';
import { cadence } from './utils';

export const qualityActions = createActions((world) => ({
  setTier: (tier: Tier) => {
    world.set(Quality, {
      tier,
      pendingTier: undefined,
      scale: 1,
      ceiling: 1,
      sinceRestore: Infinity,
      shedFrom: 0,
      resigned: false,
      overBudget: 0,
      underBudget: 0,
    });
  },
  /** At a cut: move to the tier the budget asked for, if it asked. Returns whether the canvas will be rebuilt. */
  grantPendingTier: () => {
    const { pendingTier, tier } = world.get(Quality)!;

    if (pendingTier === undefined || pendingTier === tier) return false;

    qualityActions(world).setTier(pendingTier);

    return true;
  },
  /** Pace the piece for the display it is on. Called once, before anything is mounted. */
  setDisplay: (displayMs: number) => {
    world.set(Quality, cadence(displayMs));
  },
  setReducedMotion: (reducedMotion: boolean) => {
    world.set(Quality, { reducedMotion });
  },
}));
