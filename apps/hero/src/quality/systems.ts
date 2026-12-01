import type { World } from 'koota';
import { Time } from '../time/traits';
import { DEMOTE_AFTER, HELPED_BY, LEAST_SCALE, RELAPSE_WITHIN, RESTORE_AFTER, SCALE_STEP, SHED_AFTER } from './content';
import { Quality } from './traits';

/**
 * Hold the frame to its budget. A frame interval that stays over budget is a page dropping frames: it is drawn at
 * a lower resolution, a step at a time, and gets its resolution back when there is room again. A step that is given
 * back and has to be shed again soon after is not given back a second time, so the picture settles at the
 * resolution the page can hold and never pumps between two. A full-tier page
 * still over budget at the least resolution asks for the lite tier, which the director grants at its next cut. A
 * long gap is a hidden tab or a stall, not a slow frame, and counts for nothing. If the least resolution left the
 * frame as long as it was, the resolution is given back once and the budget stops steering.
 */
export function budgetFrame(world: World): void {
  const quality = world.get(Quality)!;
  const { delta, raw } = world.get(Time)!;
  // The unclamped interval: playback's own delta is capped, and a capped stall must not read as a slow frame.
  const frameMs = raw * 1000;

  if (frameMs >= 100 || quality.resigned) return;

  const budget = quality.budgetMs;
  const smoothed = quality.frameMs === 0 ? frameMs : quality.frameMs + (frameMs - quality.frameMs) * 0.08;
  let overBudget = smoothed > budget ? quality.overBudget + delta : 0;
  let underBudget = smoothed < budget * 0.88 ? quality.underBudget + delta : 0;
  let { scale, pendingTier, ceiling, shedFrom } = quality;
  let resigned: boolean = false;
  let sinceRestore = quality.sinceRestore + delta;

  if (overBudget > SHED_AFTER && scale > LEAST_SCALE) {
    if (scale === ceiling && shedFrom === 0) shedFrom = smoothed;

    scale = Math.max(LEAST_SCALE, scale - SCALE_STEP);
    overBudget = 0;

    if (sinceRestore < RELAPSE_WITHIN) ceiling = scale;
  } else if (overBudget > DEMOTE_AFTER && shedFrom > 0 && smoothed > shedFrom * (1 - HELPED_BY)) {
    // Drawing far fewer pixels did not shorten the frame, so pixels are not what it is waiting for. Take them back
    // and leave the page alone: stepping down a tier would cost the picture and buy nothing.
    scale = ceiling;
    pendingTier = undefined;
    resigned = true;
  } else if (overBudget > DEMOTE_AFTER && quality.tier === 'full') {
    pendingTier = 'lite';
  } else if (underBudget > RESTORE_AFTER && scale < ceiling) {
    scale = Math.min(ceiling, scale + SCALE_STEP);
    underBudget = 0;
    sinceRestore = 0;
  }

  world.set(Quality, {
    frameMs: smoothed,
    overBudget,
    underBudget,
    scale,
    pendingTier,
    ceiling,
    sinceRestore,
    shedFrom,
    resigned,
  });
}
