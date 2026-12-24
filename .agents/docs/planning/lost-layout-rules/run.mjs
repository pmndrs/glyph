// Prepares each font of this folder with the built baker and shapes it with HarfBuzz, before and after.
// node run.mjs   (needs hb-shape and packages/glyph/dist)
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = new URL('../../../../packages/glyph/dist/', import.meta.url);
const { createFontBaker } = await import(new URL('font-baker/index.js', dist));
const baker = await createFontBaker(await readFile(new URL('font-baker.wasm', dist)));
const texts = {
  'cursive-null-record': ['AC', 'AB'],
  'context-class-past-sets': ['A'],
  'chain-class-past-sets': ['A'],
  'value-dangling-variation': ['A'],
  'anchor-dangling-variation': ['AC'],
  'base-reference-glyph': ['A'],
  'single-pos-long-coverage': ['A'],
};
const selections = { whole: [{ start: 0, end: 0x10ffff }], ascii: [{ start: 0x20, end: 0x7e }] };
const shape = (font, text) =>
  execFileSync('hb-shape', ['--no-glyph-names', '--shapers=ot', font, text], { encoding: 'utf8' }).trim();
const layoutTables = (font) =>
  Array.from({ length: font.readUInt16BE(4) }, (_, index) => font.toString('latin1', 12 + 16 * index, 16 + 16 * index))
    .filter((tag) => ['BASE', 'GPOS', 'GSUB'].includes(tag))
    .join(' ');
const directory = await mkdtemp(join(tmpdir(), 'lost-layout-rules-'));
try {
  for (const [name, cases] of Object.entries(texts)) {
    const file = fileURLToPath(new URL(`${name}.ttf`, import.meta.url));
    const source = await readFile(file);
    const show = (label, path, bytes) =>
      console.log(
        `  ${label.padEnd(7)}${layoutTables(bytes).padEnd(5)}${cases.map((text) => shape(path, text)).join(' ')}`,
      );
    console.log(name);
    show('source', file, source);
    for (const [label, unicodeRanges] of Object.entries(selections)) {
      try {
        const { bytes } = baker.prepare({ source, selection: { formatVersion: 0, fontFaceIndex: 0, unicodeRanges } });
        const prepared = join(directory, `${name}.${label}.ttf`);
        await writeFile(prepared, bytes);
        show(label, prepared, Buffer.from(bytes));
      } catch (error) {
        console.log(`  ${label.padEnd(7)}${error.message}`);
      }
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
