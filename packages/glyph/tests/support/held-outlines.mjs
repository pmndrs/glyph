import { atlas } from '../../dist/three/internal/shape-batch.js';

/** Counts what shapes hold of the outline atlas from here on; what is still held after they are gone has leaked. */
export function heldOutlines(context) {
  let held = 0;
  const paths = new Set();
  const { acquire, release } = atlas;
  context.mock.method(atlas, 'acquire', (...part) => {
    acquire.apply(atlas, part);
    held += 1;
    paths.add(part[0]);
  });
  context.mock.method(atlas, 'release', (...part) => {
    release.apply(atlas, part);
    held -= 1;
  });
  return {
    get held() {
      return held;
    },
    /** Every path a shape held, so one parsed twice counts twice. */
    paths,
  };
}
