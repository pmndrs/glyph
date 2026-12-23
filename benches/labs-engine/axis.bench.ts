import { assert, bench, group } from '@pmndrs/labs';

import { arms, builds, shaperFor } from './arms.ts';
import { tag, workloads } from './texts.ts';

// An animated axis: each call moves it to the next of 64 places and shapes one line there.
const { variable } = arms;
if (variable !== undefined) {
  const workload = { ...workloads['Latin prose'], font: 'variable', sfnt: variable.sfnt };
  const axis = tag(variable.axis);
  const place = (step: number) => {
    const along = Math.abs((step % 64) - 32) / 32;
    return variable.from + (variable.to - variable.from) * along;
  };
  for (const build of builds) {
    group(`move ${variable.axis} and shape a line, ${build} @axis`, () => {
      // HarfRust is built without variations, as the shipped shaper is.
      for (const arm of ['vm', 'harfbuzz']) {
        bench(arm, { baseline: arm === 'vm' }, function* () {
          const shaper = shaperFor(arm, build, workload, workload.text.slice(0, 80))();
          let step = 0;
          const glyphs = yield () => {
            shaper.place(axis, place(step));
            step += 1;
            return shaper.run(80);
          };
          assert(glyphs > 0, 'the shaper gave no glyphs');
          shaper.place(axis, variable.from);
          return { snapshot: String(shaper.checksum(80)) };
        });
      }
    });
  }
}
