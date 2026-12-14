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
  'review custom-material src/labels.ts:38',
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

async function createConsumer(t, files = consumer) {
  const root = await mkdtemp(join(tmpdir(), 'pmndrs-glyph-migrate-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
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
  assert.match(text.stdout, /in Vue use onErrorCaptured in a component inside the canvas/);
  assert.match(text.stdout, /- Results that change without a code change\. Empty text now measures one line/);
  assert.match(text.stdout, /- Search for what this command cannot see\..* search the source for: withGlyphs, /);

  const help = await migrate(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage: glyph migrate/);

  const unknown = await migrate([root, '--dry-run']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /Unexpected argument: --dry-run/);

  const missing = await migrate([join(root, 'absent')]);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /^glyph migrate needs a directory: .*absent\n\nUsage: glyph migrate/);
});

// Source a rewrite must leave alone, and 0.1 uses that reach the package indirectly.
const hostile = {
  'package.json': String.raw`{
  "name": "hostile",
  "scripts": {
    "bake": "glyph bake --input a.ttf\t--yes --msdf",
    "bake:again": "glyph bake --input a.ttf\t--yes --msdf",
    "setup": "glyph bake --input a.ttf && npx shadcn add button --yes",
    "npx": "npx --yes -p @pmndrs/glyph glyph bake --input a.ttf",
    "other": "npm init --yes",
    "yes-flag": "glyph bake --input a.ttf --yes-please"
  }
}
`,
  // The class owns a method with a 0.1 name; only the call on the Glyph text is Glyph's.
  'src/own.ts': `import type { Text } from '@pmndrs/glyph/three';
export class Reader {
  constructor(private readonly text: Text) {}
  withGlyphs<T>(read: (count: number) => T): T {
    return read(0);
  }
  count(): number {
    return this.withGlyphs((count) => count) + this.text.breakApart().length;
  }
}
`,
  // Member names every object inherits.
  'src/names.ts': `import { glyph } from '@pmndrs/glyph';
export const name = glyph.constructor.name + glyph.toString() + String(glyph.hasOwnProperty('x'));
`,
  'src/App.js': `import { Text } from '@pmndrs/glyph/react';
export const App = () => <Text font="Inter" order={1}>Hi</Text>;
`,
  // Latin-1, not UTF-8: decoding and writing it back would change its bytes.
  'src/latin1.ts': Buffer.concat([
    Buffer.from('// caf'),
    Buffer.from([0xe9]),
    Buffer.from('\nexport const a = text.withGlyphs(() => 0);\n'),
  ]),
  'src/ns.ts': `import * as G from '@pmndrs/glyph/three';
export { GlyphCaret } from '@pmndrs/glyph/three';
export type Material = G.ThreeTextMaterial;
export const isFrame = (error: unknown) => error instanceof G.TextFrameError;
export async function lazy() {
  const { TextFrameError } = await import('@pmndrs/glyph/three');
  return TextFrameError;
}
`,
  'src/helper.ts': `import { glyph } from '@pmndrs/glyph';
export const make = () => glyph.createText({ text: 'a', order: 1, onError: console.error });
`,
  // Never names the package, but builds on a file that does.
  'src/caller.ts': `import { make } from './helper';
const text = make();
text.set({ order: 2 });
export function rename(value: string): boolean {
  try {
    text.text = value;
    return true;
  } catch (error) {
    return !(error instanceof RangeError);
  }
}
export function parse(value: string): number {
  try {
    return JSON.parse(value);
  } catch (error) {
    if (error instanceof TypeError) return 0;
    throw error;
  }
}
export const count = text.withGlyphs((glyphs) => glyphs.glyphCount);
export const failure = (job: { error?: unknown; onError?: () => void }) => [text.error, job.error, job.onError];
`,
  'src/Kebab.vue': `<script lang="ts">
export default { name: 'Kebab' };
</script>
<script setup lang="ts">
import { Text as Label, TextGroup } from '@pmndrs/glyph/vue';
const close = '</script>';
</script>

<template>
  <text-group v-on:error="console.error">
    <Label font="Inter" v-bind:order="1">Hi</Label>
  </text-group>
</template>
`,
  'lib/copy.mjs': `export const shaper = new URL('@pmndrs/glyph/text-shaper.wasm', import.meta.url);
`,
};

test("glyph migrate rewrites only what is Glyph's and finds 0.1 uses that reach the package indirectly", async (t) => {
  const root = await createConsumer(t, hostile);
  const report = JSON.parse((await migrate([root, '--json'])).stdout);
  assert.deepEqual(
    report.findings.map(
      (finding) => `${finding.kind} ${finding.rule} ${finding.file}:${finding.line}:${finding.column} ${finding.found}`,
    ),
    [
      "review custom-wasm lib/copy.mjs:1:31 '@pmndrs/glyph/text-shaper.wasm'",
      'review rebake-fonts package.json:4:14 glyph bake',
      'fix bake-yes package.json:4:40 --yes',
      'review rebake-fonts package.json:5:20 glyph bake',
      'fix bake-yes package.json:5:46 --yes',
      'review rebake-fonts package.json:6:15 glyph bake',
      'review rebake-fonts package.json:7:40 glyph bake',
      'review rebake-fonts package.json:9:18 glyph bake',
      'fix order src/App.js:2:45 order={1}',
      'review order src/caller.ts:3:12 order: 2',
      'review input-errors src/caller.ts:9:14 error instanceof RangeError',
      'fix read-glyphs src/caller.ts:20:27 withGlyphs',
      'review render-errors src/caller.ts:21:82 error',
      'review order src/helper.ts:2:57 order: 1',
      'review render-errors src/helper.ts:2:67 onError',
      'review render-errors src/Kebab.vue:10:15 v-on:error',
      'review order src/Kebab.vue:11:25 v-bind:order',
      'review unparsed src/latin1.ts:1:1 ',
      'review editing-methods src/ns.ts:2:10 GlyphCaret',
      'review render-errors src/ns.ts:4:63 TextFrameError',
      'review render-errors src/ns.ts:6:11 TextFrameError',
      'review read-glyphs src/own.ts:4:3 withGlyphs',
      'review read-glyphs src/own.ts:8:17 withGlyphs',
      'fix split src/own.ts:8:58 breakApart',
    ],
  );

  assert.equal((await migrate([root, '--write'])).code, 0);
  const read = (path) => readFile(join(root, path), 'utf8');
  const manifest = await read('package.json');
  assert.equal(manifest, hostile['package.json'].replaceAll(String.raw`\t--yes --msdf`, String.raw`\t --msdf`));
  assert.equal(JSON.parse(manifest).scripts.setup, 'glyph bake --input a.ttf && npx shadcn add button --yes');
  assert.equal(await read('src/own.ts'), hostile['src/own.ts'].replace('text.breakApart()', 'text.split()'));
  assert.equal(await read('src/App.js'), hostile['src/App.js'].replace(' order={1}', ''));
  assert.equal(await read('src/caller.ts'), hostile['src/caller.ts'].replace('withGlyphs', 'readGlyphs'));
  assert.deepEqual(await readFile(join(root, 'src/latin1.ts')), hostile['src/latin1.ts']);
  for (const path of ['src/names.ts', 'src/ns.ts', 'src/helper.ts', 'src/Kebab.vue', 'lib/copy.mjs']) {
    assert.equal(await read(path), hostile[path], `${path} is not rewritten`);
  }
});

const findings = async (root) =>
  JSON.parse((await migrate([root, '--json'])).stdout).findings.map(
    (finding) =>
      `${finding.kind} ${finding.rule} ${finding.file}:${finding.line}:${finding.column} ${finding.found.split('\n')[0]}`,
  );

// Plain JavaScript that reaches the package only through a module re-exporting it. No type checker reads this.
const plain = {
  'package.json': `{
  "name": "plain",
  "scripts": {
    "copy-wasm": "cp ./node_modules/@pmndrs/glyph/dist/text-shaper.wasm public/ && echo copied",
    "docs": "echo see node_modules/@pmndrs/glyph/README.md"
  }
}
`,
  'vite.config.js': `export default { copy: ['node_modules/@pmndrs/glyph/dist/text-shaper.wasm', 'node_modules/other/a.wasm'] };
`,
  'src/kit.js': `export { glyph, GlyphError } from '@pmndrs/glyph';
export { Text } from '@pmndrs/glyph/react';
export { TextFrameError } from '@pmndrs/glyph/three';
export * as GlyphThree from '@pmndrs/glyph/three';
`,
  'src/index.js': `export * from './kit.js';
export { GlyphThree as Three } from './kit.js';
`,
  'src/app.jsx': `import { glyph, Three, Text } from './index.js';
const { TextFrameError } = Three;
export const boot = (wasm) => glyph.init({ wasm });
export const flat = { create: (context) => context.createDefaultMaterial() };
const options = { font: 'Inter', text: 'x', order: 1, material: flat, onError() {} };
export const label = glyph.handle('a', Three.ThreeConfig).createText(options);
export function describe(error) {
  if (error instanceof TextFrameError) return error.rejection.cause;
  if (error instanceof TypeError || error instanceof RangeError) return 'input';
  if (label.measure().lineCount === 0) return 'empty';
  const { withGlyphs, caretAt, onError, error: failure } = label;
  const state = label.commitState();
  if (state.status === 'pending') return state.error ?? label.error ?? label.textGroup?.error;
  return [withGlyphs, caretAt, onError, failure, label.onError];
}
export const view = <Text order={1} onError={describe} />;
`,
  // Imports the package's names, so the rules apply, but nothing here is shown to be a text or a material.
  'src/jobs.js': `import { glyph, TextFrameError as Frame } from './index.js';
export const ready = glyph.initialized;
const options = { order: 1 };
export function report(job, response) {
  const { error, onError } = job;
  job.run(options);
  return [error, onError, job.error, job.onError, response.error, { create: () => job }, Frame];
}
`,
  // Its own module with the same names: not a re-export, so its importer is not a Glyph file.
  'src/own.js': `export const glyph = { init: (options) => options };
export const Text = () => null;
`,
  'src/unrelated.jsx': `import { glyph, Text } from './own.js';
glyph.init({ wasm: 1 });
export function check(job, error) {
  const { error: failure, onError, order } = job;
  if (error instanceof TypeError || job.lineCount === 0 || job.status === 'pending') return failure ?? job.error;
  return [onError, order, job.onError, { create: (context) => context }, <Text order={1} onError={onError} />];
}
export const { breakApart } = check;
`,
};

test('glyph migrate follows a re-export as it follows the package, and names what plain JavaScript hides', async (t) => {
  const root = await createConsumer(t, plain);
  assert.deepEqual(await findings(root), [
    'review custom-wasm package.json:4:22 ./node_modules/@pmndrs/glyph/dist/text-shaper.wasm',
    'review render-errors src/app.jsx:2:9 TextFrameError',
    'review custom-wasm src/app.jsx:3:44 wasm',
    'review custom-material src/app.jsx:4:21 { create: (context) => context.createDefaultMaterial() }',
    'review order src/app.jsx:5:45 order: 1',
    'review render-errors src/app.jsx:5:71 onError',
    'review render-errors src/app.jsx:8:24 TextFrameError',
    'review render-errors src/app.jsx:8:53 rejection',
    'review input-errors src/app.jsx:9:7 error instanceof TypeError',
    'review input-errors src/app.jsx:9:37 error instanceof RangeError',
    'review empty-text-lines src/app.jsx:10:7 label.measure().lineCount === 0',
    'review read-glyphs src/app.jsx:11:11 withGlyphs',
    'review editing-methods src/app.jsx:11:23 caretAt',
    'review render-errors src/app.jsx:11:32 onError',
    'review render-errors src/app.jsx:11:41 error',
    "review render-errors src/app.jsx:13:7 state.status === 'pending'",
    'review render-errors src/app.jsx:13:48 error',
    'review render-errors src/app.jsx:13:63 error',
    'review render-errors src/app.jsx:13:89 error',
    'review render-errors src/app.jsx:14:56 onError',
    'review order src/app.jsx:16:27 order={1}',
    'review render-errors src/app.jsx:16:37 onError={describe}',
    'review render-errors src/jobs.js:1:17 TextFrameError as Frame',
    'review render-errors src/kit.js:3:10 TextFrameError',
    'review split src/unrelated.jsx:8:16 breakApart',
    "review custom-wasm vite.config.js:1:25 'node_modules/@pmndrs/glyph/dist/text-shaper.wasm'",
  ]);

  // Every finding here is a review, so --write has nothing to apply.
  assert.equal((await migrate([root, '--write'])).code, 0);
  for (const [path, text] of Object.entries(plain)) {
    assert.equal(await readFile(join(root, path), 'utf8'), text, `${path} is not rewritten`);
  }
});

const template = {
  'src/Headline.vue': `<template>
  <slot />
</template>
`,
  'src/Panel.vue': `<script setup lang="ts">
import { useTemplateRef } from 'vue';
import { Text, TextGroup } from '@pmndrs/glyph/vue';
import Headline from './Headline.vue';
const t = useTemplateRef('t');
const lines = ['a', 'b'];
const handler = (error: unknown) => console.error(error);
const rest = { onError: handler, error: undefined };
</script>

<template>
  <TextGroup :on-error="handler" v-on="{ error: handler }">
    <Text ref="t" font="Inter" :layout="{ align: 'end' }" :order=1 :onError=handler>a</Text>
    <Text font="Inter" :visible="lines.length > 0" @error.once="handler" v-bind="{ onError: handler, 'order': 2 }">b</Text>
    <Text v-for="(line, index) in lines" :key="index" v-bind="rest" v-bind:on-error="handler">{{ line }}</Text>
  </TextGroup>
  <Headline :on-error="handler" :order="1" @error="handler" v-bind="{ onError: handler }" />
  <button @click="lines.pop(); t?.instance?.breakApart()">{{ '😀' }}{{ t?.instance?.withGlyphs((glyphs) => glyphs.glyphCount) }}</button>
  <p v-if="t?.instance?.commitState().status === 'failed'">
    {{ t?.instance?.caretAt(0, 0) }} {{ t?.instance?.selectionRects(0, 1) }} {{ t?.instance?.error }} {{ rest.error }}
  </p>
</template>
`,
};

test('glyph migrate reads Vue template expressions and every spelling of the removed error callback', async (t) => {
  const root = await createConsumer(t, template);
  assert.deepEqual(await findings(root), [
    'review render-errors src/Panel.vue:12:14 :on-error',
    'review render-errors src/Panel.vue:12:42 error',
    'review order src/Panel.vue:13:59 :order',
    'review render-errors src/Panel.vue:13:68 :onError',
    'review render-errors src/Panel.vue:14:52 @error',
    'review render-errors src/Panel.vue:14:84 onError',
    "review order src/Panel.vue:14:102 'order'",
    'review render-errors src/Panel.vue:15:69 v-bind:on-error',
    'review split src/Panel.vue:18:45 breakApart',
    'review read-glyphs src/Panel.vue:18:85 withGlyphs',
    "review render-errors src/Panel.vue:19:12 t?.instance?.commitState().status === 'failed'",
    'review editing-methods src/Panel.vue:20:21 caretAt',
    'review editing-methods src/Panel.vue:20:54 selectionRects',
    'review render-errors src/Panel.vue:20:94 error',
  ]);

  // A template's renames are pointed at, not made: nothing proves what its receivers are.
  assert.equal((await migrate([root, '--write'])).code, 0);
  assert.equal(await readFile(join(root, 'src/Panel.vue'), 'utf8'), template['src/Panel.vue']);
});
