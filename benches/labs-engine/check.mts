/** Every arm has to give the same glyphs, clusters, advances and offsets as HarfBuzz, or its time means nothing. */
import { readFileSync } from 'node:fs';
import { brotliCompressSync } from 'node:zlib';

import { arms, builds, shaperFor } from './arms.ts';
import { workloads } from './texts.ts';

let wrong = 0;
for (const [name, workload] of Object.entries(workloads)) {
  for (const window of [32, 80, 512]) {
    const expected = shaperFor('harfbuzz', 'native', workload)().checksum(window);
    for (const arm of Object.keys(arms.shapers)) {
      for (const build of builds) {
        const actual = shaperFor(arm, build, workload)().checksum(window);
        if (actual === expected) continue;
        wrong += 1;
        process.stdout.write(`${name}, pieces of ${String(window)}: ${arm} ${build} differs from HarfBuzz\n`);
      }
    }
  }
}
for (const [arm, { wasm }] of Object.entries(arms.shapers)) {
  const bytes = readFileSync(wasm);
  process.stdout.write(`${arm}: ${String(bytes.length)} bytes, ${String(brotliCompressSync(bytes).length)} Brotli\n`);
}
process.stdout.write(wrong === 0 ? 'All arms agree with HarfBuzz\n' : `${String(wrong)} cases differ\n`);
if (wrong !== 0) process.exitCode = 1;
