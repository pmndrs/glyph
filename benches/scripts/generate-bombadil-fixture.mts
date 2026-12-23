/* @workflow { "name": "benchmark:bombadil-fixture", "summary": "Bake the fonts only the Bombadil suite needs: a small Arabic one for MSDF, a small Hangul one and a Bengali one.", "requirements": "Built @pmndrs/glyph and HarfBuzz's hb-subset on PATH. --bengali=<ttf> bakes the Bengali font from a static Noto Sans Bengali, which is not in the repository; without it that one is left out. --only=<name> bakes one font.", "writes": "benches/bombadil/fixtures/*.font.glb.gz" } */
// The MSDF bake of the whole Amiri has 84 MB, more than `glyph.fontFace()` loads. The small one keeps the Arabic
// letters, marks and digits the suite types, and through `hb-subset` every joined form and ligature those can shape to. Glyph ids stay
// those of the whole font, so that HarfBuzz can be asked about it.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';

import { bakeFont } from '@pmndrs/glyph/bake';
import { bitmapBaker } from '@pmndrs/glyph/bakers/bitmap';
import { msdfBaker } from '@pmndrs/glyph/bakers/msdf';
import { slugBaker } from '@pmndrs/glyph/bakers/slug';

const COMMON = '20-22,28-29,2c,2e,3a,5b,5d,200b-200f,202a-202e,2066-2069';
const ARABIC = `${COMMON},60c,61b,61f,621-63a,640-652,660-669`;
const BENGALI = `${COMMON},964-965,980-9ff,25cc`;
// The syllables the suite types, every letter of modern Hangul, and four of old Hangul that no syllable holds.
const HANGUL_TEXT = '한국어조선말글꼴문단줄바꿈가각힣밟의안녕하세요계대민그리고은는';
const HANGUL = `${COMMON},a0,2009,3000,300c-300d,1100-1112,1161-1175,11a8-11c2,1140,1159,119e,11eb,3131-3163,${[...HANGUL_TEXT].map((c) => c.codePointAt(0)!.toString(16)).join()}`;
const packaging = { artifact: 'embedded' } as const;
const BAKES = {
  mtsdf: { baker: msdfBaker, packaging, options: undefined },
  slug: { baker: slugBaker, packaging, options: undefined },
  'bitmap-16-32': { baker: bitmapBaker, packaging, options: { strikes: [16, 32] } },
} as const;

const directory = resolve('bombadil/fixtures');
const bengali = process.argv.find((argument) => argument.startsWith('--bengali='))?.slice('--bengali='.length);
const only = process.argv.find((argument) => argument.startsWith('--only='))?.slice('--only='.length);
const temporary = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-bombadil-fixture-'));

async function generate(font: string, unicodes: string, name: string, kinds: readonly (keyof typeof BAKES)[]) {
  if (only !== undefined && !name.startsWith(only)) return;
  const subset = join(temporary, `${name}.ttf`);
  await promisify(execFile)('hb-subset', [
    resolve(font),
    `--unicodes=${unicodes}`,
    '--retain-gids',
    `--output-file=${subset}`,
  ]);
  for (const kind of kinds) {
    const baked = join(temporary, `${name}-${kind}.font.glb`);
    await bakeFont({ input: subset, output: baked, font: { fontFaceIndex: 0 }, rasters: [BAKES[kind]] });
    const bytes = await readFile(baked);
    const compressed = gzipSync(bytes, { level: 9 });
    const output = join(directory, `${name}-${kind}.font.glb.gz`);
    await writeFile(output, compressed);
    process.stdout.write(`${output}: ${String(bytes.byteLength)} bytes, ${String(compressed.byteLength)} compressed\n`);
  }
}

try {
  await mkdir(directory, { recursive: true });
  await generate('fixtures/fonts/amiri-1.002/Amiri-Regular.ttf', ARABIC, 'amiri-letters', ['mtsdf']);
  await generate('fixtures/fonts/noto-sans-cjk-2.004/NotoSansCJKjp-Regular.otf', HANGUL, 'noto-sans-hangul', [
    'slug',
    'bitmap-16-32',
    'mtsdf',
  ]);
  if (bengali !== undefined) {
    await generate(bengali, BENGALI, 'noto-sans-bengali', ['slug', 'bitmap-16-32', 'mtsdf']);
  }
} finally {
  await rm(temporary, { force: true, recursive: true });
}
