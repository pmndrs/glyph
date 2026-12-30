import { anatomy } from './anatomy.js';
import { editing } from './editing.js';
import { engine } from './engine.js';
import { errors } from './errors.js';
import { flow } from './flow.js';
import { fonts } from './fonts.js';
import { frameworks } from './frameworks.js';
import { ink } from './ink.js';
import type { Exhibit, IslandData } from './kinds.js';
import { micro } from './micro.js';
import { motion } from './motion.js';
import { paragraph } from './paragraph.js';
import { project } from './project.js';
import { scale } from './scale.js';
import { scripts } from './scripts.js';
import { shapes } from './shapes.js';
import { space } from './space.js';
import { type } from './type.js';

export type { Exhibit, IslandData, Param } from './kinds.js';

/** Whether this build carries the held island's own demo pages. */
declare const __GLYPH_LIVE__: boolean;
export const LIVE = typeof __GLYPH_LIVE__ === 'undefined' ? process.env['VITE_LIVE'] === 'true' : __GLYPH_LIVE__;

/** In reading order: first what everyone needs, then what builders need. */
export const ISLANDS: readonly IslandData[] = [
  type,
  paragraph,
  flow,
  scripts,
  editing,
  anatomy,
  ink,
  scale,
  space,
  motion,
  shapes,
  ...(LIVE ? [micro] : []),
  fonts,
  frameworks,
  engine,
  errors,
  project,
];

export interface Stop {
  readonly id: string;
  readonly island: IslandData;
  readonly exhibit: Exhibit;
  readonly number: string;
}
/** Every exhibit under the address it is reached by. */
export const STOPS: ReadonlyMap<string, Stop> = new Map(
  ISLANDS.flatMap((island, i) =>
    island.exhibits.map((exhibit, j): [string, Stop] => {
      const id = `${island.slug}/${exhibit.slug}`;
      return [id, { id, island, exhibit, number: `${i + 1}.${j + 1}` }];
    }),
  ),
);
