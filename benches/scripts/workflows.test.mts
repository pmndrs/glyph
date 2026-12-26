/* @workflow { "name": "benchmark:workflow-check", "summary": "Verify benchmark workflow discovery, command forwarding, and isolated loopback ports.", "requirements": "Workspace Node toolchain.", "writes": "stdout" } */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Project, SyntaxKind } from 'ts-morph';
import { version as reactVersion } from 'react';

import { forwardedWorkflowArguments, workflowCommandArguments } from './workflow-arguments.mts';
import { hasVitexecFailure } from './workflow-output.mts';
import { bakeBitmapFixture } from '../labs/package/bake-fixture.ts';
import { acceptLabsResult, assertLabsResultHasNoErrors } from './support/labs-result.mts';
import { type LabsComparison, type LabsRow, renderLabsSummary, writeLabsSummary } from './support/labs-summary.mts';
import { LOOPBACK_HOST, selectLoopbackPort } from './support/loopback-port.mts';
import {
  installedAdapterDependencies,
  installedCoreDependencies,
  installedPackageDependencies,
} from './support/package-labs-dependencies.mts';
import {
  fullSuiteBenchFiles,
  planPackageLabs,
  previousStableRelease,
  selectPackageLabsSuite,
  shardMinutes,
  isFullShard,
  PULL_REQUEST_BUDGET_MINUTES,
} from './support/package-labs-suite.mts';
import { affectedBenchmarks, benchmarkSources } from './support/package-labs-affected.mts';
import { packedArchiveDependency } from './support/packed-archive.mts';

const execute = promisify(execFile);
const workflowScript = fileURLToPath(new URL('workflows.mts', import.meta.url));

test('indexes current specialized workflows from source metadata', async () => {
  const { stdout } = await execute(process.execPath, [workflowScript, 'list']);

  assert.match(stdout, /benchmark:presentation\n/);
  assert.match(stdout, /benchmark:labs-package\n/);
  assert.match(stdout, /fixture:japanese-showcase:check\n/);
  assert.doesNotMatch(stdout, /harfbuzz/);
  assert.match(stdout, /release:size:generate\n/);
  assert.doesNotMatch(stdout, /advanced-shaping-performance/);
  assert.doesNotMatch(stdout, /slug-fixed32-performance/);
});

test('describes requirements, writes, and source for one workflow', async () => {
  const { stdout } = await execute(process.execPath, [workflowScript, 'show', 'benchmark:presentation']);

  assert.match(stdout, /Requires: GPU-enabled Chromium and authenticated benchmark fixtures\./);
  assert.match(stdout, /Writes: Ignored browser caches only\./);
  assert.match(stdout, /Source: benches\/scripts\/run-presentation-workload-matrix\.mts/);
});

test('treats Vitexec browser and injected-module errors as workflow failures', () => {
  assert.equal(hasVitexecFailure('logs:\n[log] presentation-ready'), false);
  assert.equal(hasVitexecFailure('logs:\n[error] injected probe failed'), true);
  assert.equal(hasVitexecFailure('logs:\n[page error] renderer failed'), true);
});

test('rejects benchmark-body errors even when Labs exits successfully', () => {
  assert.doesNotThrow(() =>
    assertLabsResultHasNoErrors({
      files: [{ file: 'healthy.bench.ts', benchmarks: [{ runs: [{ name: 'healthy' }] }] }],
    }),
  );
  assert.throws(
    () =>
      assertLabsResultHasNoErrors({
        files: [
          {
            file: 'broken.bench.ts',
            benchmarks: [{ alias: 'layout', runs: [{ name: 'suffix-edit', error: { message: 'memory grew' } }] }],
          },
        ],
      }),
    /broken\.bench\.ts \/ layout \/ suffix-edit: memory grew/u,
  );
  assert.throws(() => assertLabsResultHasNoErrors({ files: [] }), /did not contain any benchmark runs/u);
  assert.throws(
    () =>
      assertLabsResultHasNoErrors({
        files: [{ file: 'healthy.bench.ts', benchmarks: [{ runs: [{ name: 'healthy' }] }] }],
        crashes: [{ file: 'dead.bench.ts', error: 'bench worker exited with SIGKILL' }],
      }),
    /dead\.bench\.ts: bench worker exited with SIGKILL/u,
  );
});

test('lets a baseline fail checks for behavior it predates, but never the candidate', () => {
  const result = {
    files: [
      {
        file: 'adapter.bench.ts',
        benchmarks: [
          { alias: 'reuse', runs: [{ name: 'reuse snapshots', error: { message: 'expected 1000 but got 0' } }] },
          { alias: 'healthy', runs: [{ name: 'healthy' }] },
        ],
      },
    ],
  };

  assert.doesNotThrow(() => acceptLabsResult(result, 'baseline'));
  assert.throws(() => acceptLabsResult(result, 'candidate'), /adapter\.bench\.ts \/ reuse \/ reuse snapshots/u);
  assert.throws(() => acceptLabsResult({ files: [] }, 'baseline'), /did not contain any benchmark runs/u);
});

test('routes package Labs by event and one explicit pull-request label', () => {
  assert.equal(selectPackageLabsSuite({ eventName: 'pull_request' }), undefined);
  assert.equal(
    selectPackageLabsSuite({ eventName: 'pull_request', labels: ['documentation', 'benchmark:layout'] }),
    'layout',
  );
  assert.equal(selectPackageLabsSuite({ eventName: 'pull_request', labels: ['benchmark:cold'] }), 'cold');
  assert.equal(selectPackageLabsSuite({ eventName: 'pull_request', labels: ['benchmark:edit'] }), 'edit');
  assert.equal(selectPackageLabsSuite({ eventName: 'pull_request', labels: ['benchmark:assignment'] }), 'assignment');
  assert.equal(selectPackageLabsSuite({ eventName: 'pull_request', labels: ['benchmark:spans'] }), 'spans');
  assert.equal(selectPackageLabsSuite({ eventName: 'pull_request', labels: ['benchmark:edit-sized'] }), 'edit-sized');
  assert.equal(selectPackageLabsSuite({ eventName: 'pull_request', labels: ['benchmark:multi-owner'] }), 'multi-owner');
  assert.equal(selectPackageLabsSuite({ eventName: 'pull_request', labels: ['benchmark:frontier'] }), 'frontier');
  assert.equal(selectPackageLabsSuite({ eventName: 'pull_request', labels: ['benchmark:adapters'] }), 'adapters');
  assert.equal(
    selectPackageLabsSuite({
      eventName: 'pull_request',
      labels: ['benchmark:measure', 'benchmark:full', 'benchmark:stress'],
    }),
    'full',
  );
  assert.equal(selectPackageLabsSuite({ eventName: 'push', ref: 'refs/tags/v0.3.0' }), 'full');
  assert.throws(() => selectPackageLabsSuite({ eventName: 'push', ref: 'refs/heads/main' }), /does not run/u);
  assert.equal(selectPackageLabsSuite({ eventName: 'workflow_dispatch', requestedSuite: 'glyphs' }), 'glyphs');
  assert.throws(
    () =>
      selectPackageLabsSuite({
        eventName: 'pull_request',
        labels: ['benchmark:layout', 'benchmark:measure'],
      }),
    /Select one focused benchmark label/u,
  );
  assert.throws(
    () => selectPackageLabsSuite({ eventName: 'workflow_dispatch', requestedSuite: 'unknown' }),
    /Unknown Package Labs suite/u,
  );
  assert.throws(
    () => selectPackageLabsSuite({ eventName: 'pull_request', labels: ['benchmark:typo'] }),
    /Unknown Package Labs suite/u,
  );
});

/** A package laid out as the published one is: public entries, a shared chunk, Wasm and a worker named by URL. */
async function writeBuiltPackage(root: string, overrides: Readonly<Record<string, string>> = {}): Promise<string> {
  const entry = (name: string) => [`./${name}`, { types: `./dist/${name}.d.ts`, import: `./dist/${name}.js` }];
  const files: Record<string, string> = {
    'package.json': JSON.stringify({
      version: '1.0.0',
      dependencies: { 'suspend-react': '1.0.0' },
      exports: {
        '.': { import: './dist/index.js' },
        ...Object.fromEntries(['three', 'react', 'vue', 'typegpu', 'core', 'bake', 'bakers/bitmap'].map(entry)),
        './vue/*': { import: './dist/vue/*.js' },
      },
    }),
    'dist/index.js': 'import"./internal/engine.js";',
    'dist/index.d.ts': 'export type A = 1;',
    // Shipped code holds strings no filesystem accepts beside its specifiers.
    'dist/internal/engine.js': `new URL(\`../../dist/text-shaper.wasm\`,import.meta.url);["\\0","${'a'.repeat(400)}"];`,
    'dist/internal/frame-wire.js': 'export const wire = 1;',
    'dist/text-shaper.wasm': 'wasm',
    'dist/three.js': 'import"./index.js";',
    'dist/react.js': 'import{suspend}from"suspend-react";import"./three.js";',
    'dist/vue.js': 'import"./three.js";',
    'dist/typegpu.js': 'import"./index.js";',
    'dist/core.js': 'import"./index.js";',
    'dist/raster/bitmap.js': 'export const bitmap = 1;',
    'dist/node/bake.js': 'new URL(`../../dist/runtime-bake-worker.js`,import.meta.url);',
    'dist/runtime-bake-worker.js': 'export const worker = 1;',
    'dist/bake.js': 'import"./node/bake.js";',
    'dist/bakers/bitmap.js': 'export const baker = 1;',
    ...overrides,
  };
  for (const [path, source] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  return root;
}

test('selects the bench files that load something the two packages differ in', async (context) => {
  const temporary = await mkdtemp(join(tmpdir(), 'glyph-affected-'));
  context.after(() => rm(temporary, { recursive: true, force: true }));
  const sources = benchmarkSources(fileURLToPath(new URL('../..', import.meta.url)));
  const every = [...sources.benches.keys()];
  const baseline = await writeBuiltPackage(join(temporary, 'baseline'));
  let variant = 0;
  const affected = async (overrides: Record<string, string>, ...changedPaths: string[]) => {
    const candidate = await writeBuiltPackage(join(temporary, String((variant += 1))), overrides);
    const { selected } = affectedBenchmarks({ sources, candidate, baseline, changedPaths });
    return [...selected.keys()].sort();
  };
  const loadingIndex = every.filter((label) => label !== 'package/request-arena.bench.ts');

  // A new version, type declarations and paths that ship nothing are not changes a benchmark can load.
  assert.deepEqual(
    await affected(
      { 'dist/index.d.ts': 'export type A = 2;' },
      'pnpm-lock.yaml',
      'packages/glyph/src/index.ts',
      '.github/workflows/ci.yml',
    ),
    [],
  );
  assert.deepEqual(await affected({ 'dist/react.js': 'import"./three.js";' }), ['package/adapters.bench.ts']);
  assert.deepEqual(await affected({ 'dist/typegpu.js': '' }), [
    'package/adapters.bench.ts',
    'package/typegpu-publication.bench.ts',
  ]);
  assert.deepEqual(await affected({ 'dist/internal/frame-wire.js': '' }), ['package/request-arena.bench.ts']);
  assert.deepEqual(await affected({ 'dist/text-shaper.wasm': 'slower' }), loadingIndex);
  assert.deepEqual(await affected({ 'dist/runtime-bake-worker.js': '' }), loadingIndex);
  const manifest = JSON.parse(await readFile(join(baseline, 'package.json'), 'utf8')) as object;
  assert.deepEqual(
    await affected({ 'package.json': JSON.stringify({ ...manifest, dependencies: { 'suspend-react': '2.0.0' } }) }),
    ['package/adapters.bench.ts'],
  );

  assert.deepEqual(await affected({}, 'benches/labs/package/outlines.bench.ts'), ['package/outlines.bench.ts']);
  assert.deepEqual(await affected({}, 'benches/labs/package/adapter-publication-workload.ts'), [
    'package/adapter-publication.bench.ts',
  ]);
  assert.deepEqual(await affected({}, 'benches/fixtures/fonts/inter-v4.1/Inter-Regular.ttf'), loadingIndex);
  assert.deepEqual(await affected({}, 'benches/fixtures/rendering/inter-slug.font.glb'), []);

  for (const path of [
    'benches/scripts/run-package-labs.mts',
    'benches/scripts/support/package-labs-affected.mts',
    'benches/package.json',
    '.github/workflows/package-performance.yml',
  ]) {
    const { runner } = affectedBenchmarks({ sources, candidate: baseline, baseline, changedPaths: [path] });
    assert.deepEqual(runner, [path]);
  }
});

test('reads what a bench loads, leaving out everything type erasure removes', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'glyph-bench-sources-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const files: Record<string, string> = {
    'benches/labs/package/example.bench.ts': [
      "import type { A } from '@pmndrs/glyph/type-clause';",
      "import { type B } from '@pmndrs/glyph/type-bindings';",
      "export type { C } from '@pmndrs/glyph/type-export';",
      "export { type D } from '@pmndrs/glyph/type-export-bindings';",
      "type E = import('@pmndrs/glyph/type-position').E;",
      "interface F { readonly path: '@pmndrs/glyph/type-literal' }",
      "import { type G, h } from '@pmndrs/glyph/mixed';",
      "import i, { type J } from '@pmndrs/glyph/with-default';",
      "import * as k from '@pmndrs/glyph/namespace';",
      "import '@pmndrs/glyph';",
      "export * from '../helper.ts';",
      "new URL('../../fixtures/fonts/', import.meta.url);",
      "new URL('../../fixtures/data.bin', import.meta.url);",
      "const built = 'dist/internal/frame.js';",
    ].join('\n'),
    'benches/labs/helper.ts': "export { l } from '@pmndrs/glyph/through-helper';",
    'benches/fixtures/fonts/a.ttf': 'font',
    'benches/fixtures/data.bin': 'data',
    'benches/scripts/run-package-labs.mts': "import { m } from './support/runner-helper.mts';",
    'benches/scripts/support/runner-helper.mts': 'export const m = 1;',
    'benches/scripts/select-package-labs-suite.mts': '',
    'benches/labs.config.ts': '',
  };
  for (const [path, source] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }

  const { benches, runner } = benchmarkSources(root);
  const bench = benches.get('package/example.bench.ts')!;
  assert.deepEqual([...bench.entries].sort(), [
    '@pmndrs/glyph',
    '@pmndrs/glyph/mixed',
    '@pmndrs/glyph/namespace',
    '@pmndrs/glyph/through-helper',
    '@pmndrs/glyph/with-default',
    'dist/internal/frame.js',
  ]);
  assert.deepEqual([...bench.files].sort(), [
    'benches/fixtures/data.bin',
    'benches/fixtures/fonts/',
    'benches/labs/helper.ts',
    'benches/labs/package/example.bench.ts',
  ]);
  assert.equal(runner.has('benches/scripts/support/runner-helper.mts'), true);
});

test('follows export conditions, self references and dependency names through a built package', async (context) => {
  const temporary = await mkdtemp(join(tmpdir(), 'glyph-closure-'));
  context.after(() => rm(temporary, { recursive: true, force: true }));
  const manifest = (dependencies: Record<string, string>) =>
    JSON.stringify({
      version: '1.0.0',
      dependencies,
      exports: {
        './nested': { import: { default: './dist/nested.js' } },
        './vue/*': { import: './dist/vue/*.js' },
        './core': './dist/core.js',
      },
    });
  const files = {
    'package.json': manifest({ '@scope/dependency': '1.0.0', unrelated: '1.0.0' }),
    'dist/nested.js': 'import"@scope/dependency/subpath";',
    'dist/vue/composable.js': 'import"@pmndrs/glyph/core";',
    'dist/core.js': 'export const core = 1;',
  };
  const baseline = await writeBuiltPackage(join(temporary, 'baseline'), files);
  const bench = (entry: string) => ({ files: new Set<string>(), entries: new Set([entry]) });
  const sources = {
    runner: new Set<string>(),
    benches: new Map([
      ['nested.bench.ts', bench('@pmndrs/glyph/nested')],
      ['vue.bench.ts', bench('@pmndrs/glyph/vue/composable')],
      ['missing.bench.ts', bench('@pmndrs/glyph/absent')],
    ]),
  };
  const selected = async (name: string, overrides: Record<string, string>) => {
    const candidate = await writeBuiltPackage(join(temporary, name), { ...files, ...overrides });
    return Object.fromEntries(affectedBenchmarks({ sources, candidate, baseline, changedPaths: [] }).selected);
  };
  // An entry neither package has is one the bench cannot load, so it always counts.
  const absent = { 'missing.bench.ts': ['package:@pmndrs/glyph/absent'] };

  assert.deepEqual(await selected('same', {}), absent);
  assert.deepEqual(await selected('core', { 'dist/core.js': '' }), {
    ...absent,
    'vue.bench.ts': ['package:dist/core.js'],
  });
  assert.deepEqual(
    await selected('dependency', {
      'package.json': manifest({ '@scope/dependency': '2.0.0', unrelated: '2.0.0' }),
    }),
    { ...absent, 'nested.bench.ts': ['dependency:@scope/dependency'] },
  );
});

test('runs affected files within the pull-request budget and names what it defers or skips', async () => {
  const benchFiles = [
    'package/adapters.bench.ts',
    'package/common.bench.ts',
    'package/edit-sized.bench.ts',
    'package/lifecycle.bench.ts',
  ];
  const plan = (files: string[], all = benchFiles) =>
    planPackageLabs({
      suite: undefined,
      benchFiles: all,
      affected: new Map(files.map((file) => [file, ['packages/glyph/src/x.ts']])),
    });

  assert.deepEqual(plan([]).shards, []);
  assert.deepEqual(
    planPackageLabs({ suite: undefined, benchFiles, affected: new Map(), runner: ['benches/labs.config.ts'] }).shards,
    [{ name: 'smoke', suite: 'smoke', files: '' }],
  );
  assert.match(plan([]).report, /\| package\/common\.bench\.ts \| skipped \|/u);

  const narrow = plan(['package/common.bench.ts', 'package/adapters.bench.ts']);
  assert.deepEqual(narrow.shards, [
    { name: 'affected', suite: 'full', files: 'package/common.bench.ts' },
    { name: 'adapters', suite: 'adapters', files: '' },
  ]);
  assert.match(narrow.report, /\| package\/edit-sized\.bench\.ts \| skipped \|/u);

  // Adapters runs beside the other job, so its 10 minutes do not push these over the budget.
  assert.deepEqual(
    plan(['package/edit-sized.bench.ts', 'package/adapters.bench.ts']).shards.map((shard) => shard.name),
    ['affected', 'adapters'],
  );

  const broad = plan(['package/edit-sized.bench.ts', 'package/lifecycle.bench.ts']);
  assert.deepEqual(broad.shards, [
    { name: 'label-edits', suite: 'full', files: 'package/edit-sized.bench.ts' },
    { name: 'label-lifecycle', suite: 'full', files: 'package/lifecycle.bench.ts' },
  ]);
  assert.match(broad.report, /^Runs the 2 affected bench files \(in 2 parts, longest about 12 min compared\)\./u);

  const real = await labsBenchFiles();
  const every = plan(real, real).shards;
  assert.deepEqual(
    every
      .flatMap((shard) => (shard.suite === 'adapters' ? ['package/adapters.bench.ts'] : shard.files.split(' ')))
      .sort(),
    [...real].sort(),
  );
  for (const shard of every) {
    assert.ok(shardMinutes(shard) <= PULL_REQUEST_BUDGET_MINUTES, `${shard.name} is over the budget`);
    assert.equal(isFullShard(shard), false, `${shard.name} would have to hold every case of full`);
  }
  assert.deepEqual(
    every.map((shard) => shard.name),
    ['label-edits', 'label-lifecycle', 'long-text', 'text-operations', 'adapters'],
  );

  // A new benchmark counts 5 minutes per version until it gets a timing and topic.
  const unclassified = ['package/new-a.bench.ts', 'package/new-b.bench.ts', 'package/new-c.bench.ts'];
  const expanded = [...real, ...unclassified];
  const withNew = plan([...real, ...unclassified.slice(0, 2)], expanded).shards;
  assert.deepEqual(
    withNew.find((shard) => shard.name === 'unclassified'),
    {
      name: 'unclassified',
      suite: 'full',
      files: 'package/new-a.bench.ts package/new-b.bench.ts',
    },
  );
  const over = plan(expanded, expanded);
  assert.deepEqual(over.shards, [{ name: 'smoke', suite: 'smoke', files: '' }]);
  assert.match(over.report, /longest about 30 min compared\), over/u);
  assert.match(over.report, /\| package\/new-a\.bench\.ts \| deferred \| `packages\/glyph\/src\/x\.ts` \|/u);
});

async function labsBenchFiles(): Promise<string[]> {
  const labs = fileURLToPath(new URL('../labs/', import.meta.url));
  return (await readdir(labs, { recursive: true }))
    .filter((label) => label.endsWith('.bench.ts'))
    .map((label) => label.replaceAll('\\', '/'));
}

test('gives every release shard and pull-request plan a job limit with a quarter to spare', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/package-performance.yml', import.meta.url), 'utf8');
  const limit = Number(/^ {2}measure:$[\s\S]*?^ {4}timeout-minutes: (\d+)$/mu.exec(workflow)?.[1]);
  const setupMinutes = 1;
  const benchFiles = await labsBenchFiles();
  const shards = planPackageLabs({ suite: 'full', benchFiles, release: true }).shards;

  assert.equal(shards.at(-1)?.suite, 'adapters');
  for (const shard of shards) {
    const needed = shardMinutes(shard) * 1.25 + setupMinutes;
    assert.ok(needed <= limit, `${shard.name} needs ${needed.toFixed(1)} min of a ${limit} min limit`);
  }
  assert.ok(PULL_REQUEST_BUDGET_MINUTES * 1.25 + setupMinutes <= limit, `a ${limit} min limit cuts off a full budget`);
});

test('splits full into shards that measure every file once, and adds adapters to a release', async () => {
  const benchFiles = await labsBenchFiles();
  const release = planPackageLabs({ suite: 'full', benchFiles, release: true }).shards;

  assert.deepEqual(
    release.flatMap((shard) => (shard.files === '' ? [] : shard.files.split(' '))).sort(),
    benchFiles.filter((file) => file !== 'package/adapters.bench.ts').sort(),
  );
  assert.equal(release.at(-1)?.suite, 'adapters');
  assert.equal(
    planPackageLabs({ suite: 'full', benchFiles }).shards.every((shard) => shard.suite === 'full'),
    true,
  );
});

test('compares a release with the newest stable release before it', () => {
  const published = ['0.1.0', '0.2.0', '0.10.0', '0.3.0-canary-abc-20261223', '0.3.0'];
  assert.equal(previousStableRelease(published, '0.3.0'), '0.2.0');
  assert.equal(previousStableRelease(published, '0.11.0'), '0.10.0');
  assert.throws(() => previousStableRelease(published, '0.1.0'), /No published release/u);
});

test('forwards runner options in the position each runner parses', () => {
  assert.deepEqual(forwardedWorkflowArguments(['--', '--cpu-profile', '/tmp/profile.cpuprofile']), [
    '--cpu-profile',
    '/tmp/profile.cpuprofile',
  ]);
  assert.deepEqual(workflowCommandArguments('node', 'probe.mts', ['--fixed'], ['--samples', '7']), [
    'probe.mts',
    '--fixed',
    '--samples',
    '7',
  ]);
  assert.deepEqual(workflowCommandArguments('vitexec', 'probe.ts', ['--gpu'], ['--cpu-profile', '/tmp/profile']), [
    '--gpu',
    '--cpu-profile',
    '/tmp/profile',
    'probe.ts',
  ]);
});

test('bakes each fixture once per installed package and never shares it between two', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'glyph-labs-fixture-test-'));
  const previous = process.env.GLYPH_LABS_FIXTURE_CACHE;
  context.after(async () => {
    if (previous === undefined) delete process.env.GLYPH_LABS_FIXTURE_CACHE;
    else process.env.GLYPH_LABS_FIXTURE_CACHE = previous;
    await rm(directory, { recursive: true, force: true });
  });
  process.env.GLYPH_LABS_FIXTURE_CACHE = join(directory, 'cache');
  const bakes = join(directory, 'bakes');
  // Stands in for an installed package: its baker writes the package's name and records that it ran.
  const install = async (name: string) => {
    const root = join(directory, name);
    await mkdir(join(root, 'dist/node'), { recursive: true });
    await mkdir(join(root, 'dist/bakers'), { recursive: true });
    await writeFile(join(root, 'package.json'), '{ "type": "module" }');
    await writeFile(
      join(root, 'dist/node/bake.js'),
      `import { appendFile, writeFile } from 'node:fs/promises';
export async function bakeFont({ output }) {
  await appendFile(${JSON.stringify(bakes)}, '${name}\\n');
  await writeFile(output, '${name}');
}`,
    );
    await writeFile(join(root, 'dist/bakers/bitmap.js'), 'export const bitmapBaker = {};');
    return root;
  };
  const [baseline, candidate] = [await install('baseline'), await install('candidate')];
  const font = pathToFileURL(join(directory, 'font.ttf'));
  const baked = async (root: string) => new TextDecoder().decode(await bakeBitmapFixture(root, font));

  assert.deepEqual(
    [await baked(baseline), await baked(candidate), await baked(baseline), await baked(candidate)],
    ['baseline', 'candidate', 'baseline', 'candidate'],
  );
  assert.equal(await readFile(bakes, 'utf8'), 'baseline\ncandidate\n');
});

test('installs the archive emitted by pnpm pack regardless of package version', () => {
  assert.equal(packedArchiveDependency(['pmndrs-glyph-0.1.0.tgz']), 'file:archives/pmndrs-glyph-0.1.0.tgz');
  assert.equal(
    packedArchiveDependency(['pmndrs-glyph-0.0.0-canary-deadbeef-20260918.tgz']),
    'file:archives/pmndrs-glyph-0.0.0-canary-deadbeef-20260918.tgz',
  );
});

test('pins React and fast-deep-equal to the frozen workspace installation for offline core consumers', () => {
  const dependencies = installedCoreDependencies('file:archives/glyph.tgz');
  const fromGlyph = createRequire(new URL('../../packages/glyph/package.json', import.meta.url));
  const fromAjv = createRequire(fromGlyph.resolve('ajv/package.json'));
  assert.deepEqual(dependencies, {
    '@pmndrs/glyph': 'file:archives/glyph.tgz',
    react: reactVersion,
    'fast-deep-equal': fromAjv('fast-deep-equal/package.json').version,
  });
  assert.match(dependencies.react, /^\d+\.\d+\.\d+$/u, 'offline consumers must request an exact provisioned version');
});

test('installs the optional peers exercised by installed-package Labs', () => {
  assert.deepEqual(installedPackageDependencies('file:archives/glyph.tgz'), {
    ...installedCoreDependencies('file:archives/glyph.tgz'),
    three: '0.187.0',
    typegpu: '0.12.12',
  });
});

test('installs the adapter peers the benchmark workspace pins, plus the declared Fiber 9 minimum', async () => {
  const installedVersion = async (name: string) =>
    (
      JSON.parse(
        await readFile(fileURLToPath(new URL(`../node_modules/${name}/package.json`, import.meta.url)), 'utf8'),
      ) as { version: string }
    ).version;
  const pinned = installedAdapterDependencies('file:archives/glyph.tgz', 'pinned');
  for (const name of [
    '@react-three/fiber',
    '@react-three/test-renderer',
    'vue',
    '@tresjs/core',
    'happy-dom',
  ] as const) {
    assert.equal(pinned[name], await installedVersion(name), `${name} must match the benchmark workspace pin`);
  }
  assert.deepEqual(installedAdapterDependencies('file:archives/glyph.tgz', 'v9'), {
    ...installedPackageDependencies('file:archives/glyph.tgz'),
    '@react-three/fiber': '9.7.0',
    '@react-three/test-renderer': '9.1.1',
  });
  const glyphManifest = JSON.parse(
    await readFile(fileURLToPath(new URL('../../packages/glyph/package.json', import.meta.url)), 'utf8'),
  ) as { peerDependencies: Record<string, string> };
  assert.match(
    glyphManifest.peerDependencies['@react-three/fiber']!,
    /^>=9\.7\.0 /u,
    'v9 rows run the declared minimum',
  );
});

test('leaves the standalone adapters suite out of full', async () => {
  assert.deepEqual(
    fullSuiteBenchFiles([
      { label: 'package/common.bench.ts', source: "group('common @smoke', () => {});" },
      { label: 'package/adapters.bench.ts', source: "group('React @adapters', () => {});" },
    ]),
    ['package/common.bench.ts'],
  );
  const labs = fileURLToPath(new URL('../labs/', import.meta.url));
  const labels = (await readdir(labs, { recursive: true })).filter((label) => label.endsWith('.bench.ts')).sort();
  const files = await Promise.all(
    labels.map(async (label) => ({ label, source: await readFile(join(labs, label), 'utf8') })),
  );
  assert.deepEqual(
    fullSuiteBenchFiles(files),
    labels.filter((label) => label !== join('package', 'adapters.bench.ts')),
  );
});

test('selects and releases an available loopback port for private Vite servers', async () => {
  const port = await selectLoopbackPort();
  assert.ok(Number.isSafeInteger(port) && port > 0 && port <= 65_535);

  const listener = createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen({ exclusive: true, host: LOOPBACK_HOST, port }, resolve);
  });
  await new Promise<void>((resolve, reject) => {
    listener.close((error) => {
      if (error === undefined) resolve();
      else reject(error);
    });
  });
});

const summarize = (benches: LabsComparison['benches']) =>
  renderLabsSummary({
    suite: 'edit',
    baseline: '0.1.0 (aaaaaaaa)',
    candidate: '0.1.1 (bbbbbbbb)',
    comparison: { outcome: 'passed', failures: [], warnings: [], benches },
  });
const labsRow = (
  verdict: LabsRow['verdict'],
  name: string,
  change: number,
  ci: readonly [number, number],
): LabsRow => ({
  verdict,
  name,
  change,
  ci,
  p: 0.002,
  minDetectableChange: 0.03,
  baselineP50Ns: 1e6,
  candidateP50Ns: 1.1e6,
});

test('renders every verdict of a real Labs 0.16 comparison', async () => {
  const comparison = JSON.parse(
    await readFile(fileURLToPath(new URL('support/__fixtures__/labs-compare.json', import.meta.url)), 'utf8'),
  ) as LabsComparison;
  const markdown = renderLabsSummary({ suite: 'edit', baseline: 'a', candidate: 'b', comparison });
  const lines = markdown.split('\n');
  assert.equal(lines[0], '## Package performance: `edit` suite');
  assert.equal(lines[2], '1 faster · 1 slower · 2 neutral · 1 inconclusive · 3 skipped · outcome: failed');
  assert.ok(lines.includes('> ⚠ baseline CPU calibration drifted 56.3% during its run'));
  assert.ok(markdown.includes('Every bench below starts with “type one character into a long”.'));
  const plot = plotLines(markdown);
  assert.match(plot[0]!, /faster ◀ +┊ +▶ slower +Δ p50 +p$/u);
  assert.deepEqual(
    plot.slice(1, 6).map((line) => line.slice(0, 35).trimEnd()),
    ['- …paragraph', '+ …Fredoka paragraph and publish it', '! …unstable paragraph', '  …table', '  …line | wrapped'],
  );
  for (const row of [
    '| 🔴 slower | type one character into a long paragraph | 1.46ms | 2.43ms | +0.970ms | +73.2% | <.001 | +50.3..+141.6% |',
    '| inconclusive, resolves ±12.4% | type one character into a long unstable paragraph | 1.63ms | 1.71ms | +0.080ms | +7.3% | .195 | -3.4..+19.7% |',
    '| failed: baseline ✦ expected 1000 but got 0 | type one character into a long form that the baseline fails |  |  |  |  |  |  |',
    '| missing: only in candidate | type one character into a long outline |  |  |  |  |  |  |',
  ]) {
    assert.ok(lines.includes(row), row);
  }
  assert.match(markdown, /\| skipped: sampling changed from unbatched to batched\. .+ in another mode \|/u);
  assert.ok(markdown.includes('long line \\| wrapped'));
  assert.match(markdown, /- type one .+ unstable paragraph: baseline ✦ timings shifted during sampling/u);
});

test('orders slower first, draws intervals, and never calls inconclusive benches neutral', () => {
  const markdown = summarize([
    labsRow('faster', 'quick', -0.103, [-0.14, -0.06]),
    labsRow('neutral', 'same', 0.08, [-0.06, 0.2]),
    labsRow('slower', 'slow', 0.12, [0.07, 0.18]),
    labsRow('slower', 'slowest', 0.31, [0.2, 0.44]),
  ]);
  const order = markdown.split('\n').filter((line) => /^\| (🔴|🟢)/u.test(line));
  assert.deepEqual(
    order.map((line) => line.split(' | ')[1]),
    ['slowest', 'slow', 'quick'],
  );
  const plot = plotLines(markdown);
  assert.match(plot[1]!, /├─+●─+┤ +\+31\.0% +\.002$/u);
  assert.match(plot[4]!, /├─*┼─*●─*┤/u, 'an interval across zero keeps the zero line');
  assert.equal(plot.at(-1)!.trim(), '-45%           0           +45%');

  const neutral = labsRow('neutral', 'same', 0, [-0.01, 0.01]);
  assert.ok(summarize([neutral]).includes('All 1 compared benches are neutral.'));
  const unresolved = summarize([neutral, labsRow('inconclusive', 'noisy', 0.02, [-0.2, 0.3])]);
  assert.ok(unresolved.includes('No bench with a verdict is faster or slower; 1 of 2 are neutral.'));
  assert.ok(unresolved.includes('No answer for 1 of 2 benches: noisy (±3.0%)'));
  assert.ok(!unresolved.includes('compared benches are neutral'));
  assert.ok(summarize([]).includes('no bench could be compared.'));
});

test('shortens long names in the middle and caps the axis', () => {
  const long =
    'layout across a very long mixed-script paragraph with many words, spans, and runs, and a distinct ending';
  const plot = plotLines(
    summarize([labsRow('slower', long, 1.4, [0.6, 3]), labsRow('slower', 'x', 0.04, [0.01, 0.07])]),
  );
  const name = plot[1]!.slice(2, 62);
  assert.equal(name.length, 60);
  assert.ok(name.startsWith('layout across') && name.trimEnd().endsWith('distinct ending') && name.includes('…'));
  assert.ok(plot[1]!.includes('┊              ▶'), 'a bench past the capped axis draws as an arrow at its edge');
  assert.ok(!plot[1]!.includes('●') && !plot[1]!.includes('├'));
  assert.equal(plot.at(-1)!.trim(), '-50%           0           +50%');
});

/** The lines inside the summary's ```diff block, header first and the tick labels last. */
function plotLines(markdown: string): string[] {
  const lines = markdown.split('\n');
  const start = lines.indexOf('```diff');
  return lines.slice(start + 1, lines.indexOf('```', start + 1));
}

test('appends to the Actions job summary only when it is configured', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'labs-summary-'));
  try {
    const jobSummary = join(directory, 'step-summary.md');
    await writeFile(jobSummary, 'earlier\n');
    await writeLabsSummary('first', directory, {});
    assert.equal(await readFile(join(directory, 'summary.md'), 'utf8'), 'first');
    assert.equal(await readFile(jobSummary, 'utf8'), 'earlier\n');
    await writeLabsSummary('second', directory, { GITHUB_STEP_SUMMARY: jobSummary });
    assert.equal(await readFile(join(directory, 'summary.md'), 'utf8'), 'second');
    assert.equal(await readFile(jobSummary, 'utf8'), 'earlier\nsecond\n');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// Labs otherwise picks batched or unbatched timing per run, and a slowdown that flips the choice would leave the two
// arms uncomparable, so no slowdown was reported for it.
test('pins the batching mode of every bench case', () => {
  const project = new Project({ useInMemoryFileSystem: false, skipAddingFilesFromTsConfig: true });
  const files = project.addSourceFilesAtPaths(fileURLToPath(new URL('../labs/**/*.ts', import.meta.url)));
  const unpinned = files.flatMap((file) =>
    file
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .filter((call) => ['bench', 'spanBench'].includes(call.getExpression().getText()))
      .filter((call) => !/^(options$|\{\s*batch\b)/u.test(call.getArguments()[1]?.getText() ?? ''))
      .map((call) => `${file.getBaseName()}:${call.getStartLineNumber()}`),
  );
  assert.ok(files.length > 0);
  assert.deepEqual(unpinned, []);
});
