import { glyph } from '@pmndrs/glyph';
import { Group } from 'three/webgpu';

import { STOPS } from './islands/index.js';
import { fetchFont, handle, RARE_FONTS } from './lib.js';
import { Stage } from './stage.js';
import { sourceOf } from './world.js';

/** Runs every exhibit's code away from the page, twice, and says which of it does not work and what each run took. */
export async function check(): Promise<
  { readonly id: string; readonly problem: string | undefined; readonly ms: number }[]
> {
  const ink = new Group();
  const type = handle.createTextGroup({}) as unknown as Group;
  const all = [];
  await Promise.all(RARE_FONTS.map(fetchFont));
  for (const id of STOPS.keys()) {
    const began = performance.now();
    const stage = new Stage(ink, type, {});
    stage.load(sourceOf(id, 'demo'));
    let problem = stage.error?.message;
    if (problem === undefined) {
      stage.draw(1.7);
      problem = stage.error?.message;
    }
    if (problem === undefined && stage.drawn === 0) problem = 'draws nothing';
    try {
      glyph.shape();
    } catch (error) {
      problem ??= String(error);
    }
    stage.dispose();
    all.push({ id, problem, ms: performance.now() - began });
    await new Promise((done) => setTimeout(done));
  }
  return all;
}
