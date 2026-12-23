/* @workflow { "name": "benchmark:bombadil-fixture", "summary": "Bake the small Arabic MSDF font of the Bombadil suite from the checked-in Amiri.", "requirements": "Built @pmndrs/glyph and HarfBuzz's hb-subset on PATH.", "writes": "benches/bombadil/fixtures/amiri-letters-mtsdf.font.glb.gz" } */
// The MSDF bake of the whole Amiri has 84 MB, more than `glyph.fontFace()` loads. This one keeps the Arabic letters,
// marks and digits the suite types, and through `hb-subset` every joined form and ligature those can shape to.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

import { bakeFont } from '@pmndrs/glyph/bake';
import { msdfBaker } from '@pmndrs/glyph/bakers/msdf';

const UNICODES = '20-22,28-29,2c,2e,3a,5b,5d,60c,61b,61f,621-63a,640-652,660-669,200b-200f,202a-202e,2066-2069';
const directory = resolve('bombadil/fixtures');
const output = join(directory, 'amiri-letters-mtsdf.font.glb.gz');
const temporary = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-bombadil-fixture-'));
try {
  const subset = join(temporary, 'amiri-letters.ttf');
  await promisify(execFile)('hb-subset', [
    resolve('fixtures/fonts/amiri-1.002/Amiri-Regular.ttf'),
    `--unicodes=${UNICODES}`,
    `--output-file=${subset}`,
  ]);
  const baked = join(temporary, 'amiri-letters.font.glb');
  await bakeFont({
    input: subset,
    output: baked,
    font: { fontFaceIndex: 0 },
    rasters: [{ baker: msdfBaker, packaging: { artifact: 'embedded' }, options: undefined }],
  });
  const bytes = await readFile(baked);
  const compressed = gzipSync(bytes, { level: 9 });
  await mkdir(directory, { recursive: true });
  await writeFile(output, compressed);
  process.stdout.write(`${output}: ${String(bytes.byteLength)} bytes, ${String(compressed.byteLength)} compressed\n`);
} finally {
  await rm(temporary, { force: true, recursive: true });
}
