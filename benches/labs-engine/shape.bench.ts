import { assert, bench, group } from '@pmndrs/labs';

import { arms, builds, shaperFor } from './arms.ts';
import { workloads } from './texts.ts';

// One call shapes 10,000 UTF-16 units, so 1 µs of a call is 0.1 ns a unit.
for (const [name, workload] of Object.entries(workloads)) {
  // 32 units is an edit in a line, 512 a paragraph.
  for (const window of [32, 512]) {
    for (const build of builds) {
      group(`${name}, pieces of ${String(window)}, ${build} @shape`, () => {
        for (const arm of Object.keys(arms.shapers)) {
          bench(arm, { baseline: arm === 'vm' }, function* () {
            const shaper = shaperFor(arm, build, workload)();
            const glyphs = yield () => shaper.run(window);
            assert(glyphs > 0, 'the shaper gave no glyphs');
            return { snapshot: String(shaper.checksum(window)) };
          });
        }
      });
    }
  }
}
