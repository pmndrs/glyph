/* @workflow { "name": "fixture:zstd-render:generate", "summary": "Regenerate the Zstandard copies of the Inter and CJK render fixtures.", "requirements": "Built runtime packages, authenticated fonts, and Node 22.15 or newer.", "writes": "Checked-in *-zstd.font.glb render fixtures." } */
/* @workflow { "name": "fixture:zstd-render:check", "summary": "Verify the Zstandard copies of the Inter and CJK render fixtures.", "requirements": "Built runtime packages, authenticated fonts, and Node 22.15 or newer.", "writes": "Nothing.", "args": ["--check"] } */
import { resolve } from 'node:path';

import { runCli } from '../../packages/glyph/dist/node/cli.js';

// Every other fixture has the default compression. These hold the same data as the fixture they are named after.
const fonts = [
  { stem: 'inter', input: 'fixtures/fonts/inter-v4.1/Inter-Regular.ttf' },
  {
    stem: 'noto-sans-cjk-showcase',
    input: 'fixtures/fonts/noto-sans-cjk-showcase-v0/NotoSansCJKjp-Showcase.otf',
  },
];
const rasters = [
  { suffix: 'bitmap-16-32', arguments: ['--bitmap', '16,32'] },
  { suffix: 'mtsdf', arguments: ['--msdf'] },
  { suffix: 'slug', arguments: ['--slug'] },
];

for (const { stem, input } of fonts) {
  for (const raster of rasters) {
    const output = resolve(`fixtures/rendering/${stem}-${raster.suffix}-zstd.font.glb`);
    const status = await runCli(
      ['bake', '--input', resolve(input), '--output', output, ...raster.arguments, '--compression=zstd'].concat(
        process.argv.includes('--check') ? ['--check'] : ['--force'],
      ),
    );
    if (status !== 0) throw new Error(`${output} was not ${process.argv.includes('--check') ? 'verified' : 'baked'}`);
  }
}
