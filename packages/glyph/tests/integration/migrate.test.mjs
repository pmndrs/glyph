import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { runCli } from '../../dist/node/cli.js';

// A project written against the published 0.1.0 API: every name below exists in that release's declarations.
const consumer = {
  'package.json': `{
  "name": "glyph-0.1-consumer",
  "private": true,
  "scripts": {
    "bake": "glyph bake --input fonts/Inter.ttf --output public/inter.font.glb --msdf --yes",
    "bake:icons": "glyph bake --yes --input fonts/icons.ttf --unicodes U+F000-F8FF",
    "build": "vite build"
  },
  "dependencies": {
    "@pmndrs/glyph": "0.1.0"
  }
}
`,
  'src/labels.ts': `import { glyph } from '@pmndrs/glyph';
import { TextFrameError, type GlyphCaret, type Text, type ThreeTextMaterial } from '@pmndrs/glyph/three';
import shaperUrl from '@pmndrs/glyph/text-shaper.wasm?url';

export async function start(): Promise<void> {
  await glyph.init({ wasm: fetch(shaperUrl) });
}

export function firstGlyph(text: Text): number {
  return text.withGlyphs((glyphs) => glyphs.glyphAt(0).glyphId);
}

export function explode(text: Text | undefined) {
  const [glyphs, decorations] = text?.breakApart() ?? [];
  for (const measurement of glyphs?.measurements ?? []) console.log(measurement.sourceIndex);
  return decorations;
}

export function caret(text: Text, x: number, y: number): GlyphCaret | undefined {
  const rects = text.selectionRects(0, 4) ?? [];
  return rects.length > 0 ? text.caretAt(x, y) : undefined;
}

export function watch(text: Text): void {
  text.onError = (error) => {
    if (error instanceof TextFrameError && error.code === 'frame-rejected') console.error(error);
  };
  try {
    text.text = 'hello';
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  if (text.commitState() === 'failed') console.warn('failed');
  if (text.measure().lineCount === 0) console.warn('empty');
}

export const wave: ThreeTextMaterial = { create: (context) => context.material };
`,
  'src/scene.tsx': `import { Canvas } from '@react-three/fiber/webgpu';
import { Text, TextGroup } from '@pmndrs/glyph/react';

export function Scene({ report }: { report: (error: unknown) => void }) {
  return (
    <Canvas>
      <TextGroup onError={report}>
        <Text font="Inter" order={2} fontSize={24}>
          Hello
        </Text>
        <Text
          font="Inter"
          order={3}
        >
          World
        </Text>
      </TextGroup>
    </Canvas>
  );
}
`,
  // Never imports Glyph: the same member names here belong to something else and must not be rewritten.
  'src/unrelated.ts': `export function split(molecule: { breakApart(): string[]; onError: () => void; order: number }): string[] {
  molecule.onError = () => {};
  return molecule.breakApart();
}
`,
  'src/Label.vue': `<script setup lang="ts">
import { Text } from '@pmndrs/glyph/vue';
import { ref } from 'vue';

const label = ref<InstanceType<typeof Text>>();
function count(): number {
  return label.value?.text.withGlyphs((glyphs) => glyphs.glyphCount) ?? 0;
}
defineExpose({ count });
</script>

<template>
  <Text ref="label" font="Inter" :order="1" @error="console.error">Hello</Text>
</template>
`,
  'src/broken.js': `import { glyph } from '@pmndrs/glyph';
export const = ;
`,
  'node_modules/dependency/index.js': `text.withGlyphs(() => 0);\n`,
  'dist/bundle.js': `text.withGlyphs(() => 0);\n`,
};

const expectedFindings = [
  'fix bake-yes package.json:5',
  'fix bake-yes package.json:6',
  'fix order src/scene.tsx:8',
  'fix order src/scene.tsx:13',
  'fix read-glyphs src/Label.vue:7',
  'fix read-glyphs src/labels.ts:10',
  'fix split src/labels.ts:14',
  'review custom-material src/labels.ts:2',
  'review custom-wasm src/labels.ts:3',
  'review custom-wasm src/labels.ts:6',
  'review detached-indices src/labels.ts:15',
  'review editing-methods src/labels.ts:2',
  'review editing-methods src/labels.ts:20',
  'review editing-methods src/labels.ts:21',
  'review empty-text-lines src/labels.ts:35',
  'review fiber-v10 src/scene.tsx:1',
  'review input-errors src/labels.ts:31',
  'review order src/Label.vue:13',
  'review rebake-fonts package.json:5',
  'review rebake-fonts package.json:6',
  'review render-errors src/Label.vue:13',
  'review render-errors src/labels.ts:2',
  'review render-errors src/labels.ts:25',
  'review render-errors src/labels.ts:26',
  'review render-errors src/labels.ts:34',
  'review render-errors src/scene.tsx:7',
  'review split src/unrelated.ts:3',
  'review unparsed src/broken.js:1',
];

async function createConsumer(t) {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-migrate-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(consumer)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

async function migrate(argv) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(['migrate', ...argv], {
    stdout: { write: (value) => (stdout += value) },
    stderr: { write: (value) => (stderr += value) },
  });
  return { code, stdout, stderr };
}

const summarize = (report) =>
  report.findings
    .map((finding) => `${finding.kind} ${finding.rule} ${finding.file}:${finding.line}`)
    .sort((a, b) => a.localeCompare(b));

test('glyph migrate reports every 0.1 site and changes nothing without --write', async (t) => {
  const root = await createConsumer(t);
  const { code, stdout, stderr } = await migrate([root, '--json']);
  assert.equal(code, 0, stderr);
  const report = JSON.parse(stdout);

  assert.equal(report.written, false);
  assert.equal(report.filesScanned, 6, 'node_modules and dist are not scanned');
  assert.deepEqual(
    summarize(report),
    [...expectedFindings].sort((a, b) => a.localeCompare(b)),
  );
  for (const finding of report.findings) {
    assert.match(finding.guide, /^MIGRATION-0\.2\.md#[a-z0-9-]+$/);
    assert.ok(finding.instruction.length > 0);
  }
  const guide = await readFile(report.guidePath, 'utf8');
  const anchors = new Set(
    guide
      .split('\n')
      .filter((line) => line.startsWith('#'))
      .map((line) =>
        line
          .replace(/^#+\s*/, '')
          .toLowerCase()
          .replace(/[^a-z0-9 -]/g, '')
          .replaceAll(' ', '-'),
      ),
  );
  for (const { guide: link } of [...report.findings, ...report.checklist]) {
    assert.ok(anchors.has(link.split('#')[1]), `${link} names a section of the shipped guide`);
  }

  const rename = report.findings.find((finding) => finding.rule === 'read-glyphs' && finding.file === 'src/labels.ts');
  assert.deepEqual(
    { found: rename.found, replacement: rename.replacement, line: rename.line, column: rename.column },
    { found: 'withGlyphs', replacement: 'readGlyphs', line: 10, column: 15 },
  );
  for (const [path, text] of Object.entries(consumer)) {
    assert.equal(await readFile(join(root, path), 'utf8'), text, `${path} is unchanged`);
  }
});

test('glyph migrate --write applies exactly the mechanical rewrites and then finds none left', async (t) => {
  const root = await createConsumer(t);
  const written = await migrate([root, '--write', '--json']);
  assert.equal(written.code, 0, written.stderr);
  assert.equal(JSON.parse(written.stdout).written, true);

  const read = (path) => readFile(join(root, path), 'utf8');
  assert.equal(
    await read('package.json'),
    consumer['package.json'].replace('--msdf --yes"', '--msdf"').replace('bake --yes --input', 'bake --input'),
  );
  assert.equal(
    await read('src/labels.ts'),
    consumer['src/labels.ts']
      .replace('text.withGlyphs(', 'text.readGlyphs(')
      .replace('text?.breakApart()', 'text?.split()'),
  );
  assert.equal(
    await read('src/scene.tsx'),
    consumer['src/scene.tsx'].replace(' order={2}', '').replace('          order={3}\n', ''),
  );
  assert.equal(await read('src/Label.vue'), consumer['src/Label.vue'].replace('.withGlyphs(', '.readGlyphs('));
  for (const path of ['src/unrelated.ts', 'src/broken.js', 'node_modules/dependency/index.js', 'dist/bundle.js']) {
    assert.equal(await read(path), consumer[path], `${path} is not rewritten`);
  }
  JSON.parse(await read('package.json'));

  const again = JSON.parse((await migrate([root, '--json'])).stdout);
  assert.deepEqual(
    again.findings.filter((finding) => finding.kind === 'fix'),
    [],
  );
  // What remains is what needs a decision; the two renames are gone and `--yes` no longer appears.
  assert.deepEqual(
    summarize(again),
    expectedFindings.filter((finding) => finding.startsWith('review')).sort((a, b) => a.localeCompare(b)),
  );
});

test('glyph migrate prints a readable report and rejects what it cannot run', async (t) => {
  const root = await createConsumer(t);
  const text = await migrate([root]);
  assert.equal(text.code, 0);
  assert.match(text.stdout, /7 places can be rewritten \(run again with --write\)/);
  assert.match(text.stdout, /src\/labels\.ts:10:15 {2}withGlyphs -> readGlyphs/);
  assert.match(text.stdout, /21 places to review/);

  const help = await migrate(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: glyph migrate/);

  const unknown = await migrate([root, '--dry-run']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /Unexpected argument: --dry-run/);

  const missing = await migrate([join(root, 'absent')]);
  assert.equal(missing.code, 1);
});
