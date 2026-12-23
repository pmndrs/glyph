import { assert, bench, group } from '@pmndrs/labs';

import { arms, builds, shaperFor } from './arms.ts';
import { workloads, type WorkloadName } from './texts.ts';

// From the font's bytes to the first shaped line. HarfBuzz and HarfRust put work off until a glyph is asked for, so the
// line is part of what is timed.
const names: readonly WorkloadName[] = ['Latin prose', 'Arabic prose', 'Hindi prose', 'Japanese prose'];
for (const name of names) {
  for (const build of builds) {
    group(`load ${workloads[name].font} and shape a line, ${build} @load`, () => {
      for (const arm of Object.keys(arms.shapers)) {
        bench(arm, { baseline: arm === 'vm' }, function* () {
          const load = shaperFor(arm, build, workloads[name], workloads[name].text.slice(0, 80));
          const glyphs = yield () => {
            const shaper = load();
            const count = shaper.run(80);
            shaper.dispose();
            return count;
          };
          assert(glyphs > 0, 'the shaper gave no glyphs');
        });
      }
    });
  }
}
