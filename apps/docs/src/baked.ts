import type { FontFaceSelection } from '@pmndrs/glyph';

import type { Contents } from './bake-file.js';

/** The place where a visitor bakes a font of their own. */
export const BAKER = 'fonts/worker';

/** Where the bake has got to: what the drawing, the panel and an agent all go by. */
export interface Baked {
  readonly at: 'start' | 'baking' | 'failed' | 'ready';
  /** How much of it is done, from 0 to 1. */
  readonly part: number;
  /** Where it is, in words. The name of the file is not in them, since an agent far away may be told them. */
  readonly said: string;
  /** What went wrong, for the visitor alone. */
  readonly why?: string;
  /** The baked font once for each format in it, and what each is called. */
  readonly fonts: readonly FontFaceSelection[];
  readonly names: readonly string[];
  readonly text: string;
  /** How many characters of the text the font does not have. */
  readonly missing: number;
  readonly file?: {
    readonly name: string;
    readonly url: string;
    /** What bakes the same file in a build. */
    readonly command: string;
    readonly holds: Contents;
  };
}
const START: Baked = { at: 'start', part: 0, said: 'No font yet', fonts: [], names: [], text: '', missing: 0 };

let now = START;
const heard = new Set<() => void>();
export const baked = (): Baked => now;
const set = (next: Baked): void => {
  now = next;
  for (const one of heard) one();
};
export const tell = (change: Partial<Baked>): void => set({ ...now, ...change });
export const listen = (one: () => void): (() => void) => {
  heard.add(one);
  return () => void heard.delete(one);
};

let release: (() => void) | undefined;
/** Stops the bake that runs, or frees the font that came of it. */
export function forget(): void {
  release?.();
  release = undefined;
  set(START);
}
/** Says what has to be let go of when what is there now is forgotten. */
export const keep = (free: () => void): void => void (release = free);
