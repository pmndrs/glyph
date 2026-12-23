import { defineConfig } from '@pmndrs/labs';

export default defineConfig({
  benchDir: '.',
  resultsDir: '../.cache/labs-engine/store',
  environments: { 'render.bench.ts': 'chrome', '**/*.bench.ts': 'node' },
  blocks: 8,
  blockTime: 0.3,
  minSamples: 20,
  alpha: 0.05,
  minDelta: 0.03,
  // Shaping allocates nothing in JavaScript, and a call is long enough for the clock.
  gc: false,
  heap: false,
});
