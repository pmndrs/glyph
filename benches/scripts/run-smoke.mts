/* @workflow {
  "name": "benchmark:smoke",
  "summary": "Pack Glyph, build a React Three Fiber app against the installed archive, and render, edit and dispose baked and runtime-baked text on WebGPU and WebGL2.",
  "requirements": "Built Glyph package, pnpm cache or registry access, and Playwright Chromium. Pass --software-gpu to require SwiftShader on both backends; on Linux that needs a display, such as xvfb-run.",
  "writes": "Ignored temporary files under benches/.cache, removed before exit."
} */
import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Browser } from 'playwright';
import { build, preview, type PreviewServer } from 'vite';

import type { SmokeInk, SmokeState } from '../src/smoke/contract.ts';
import { installedCoreDependencies } from './support/package-labs-dependencies.mts';
import { packedArchiveDependency } from './support/packed-archive.mts';
import { launchProjectChromium, webGpuArguments } from './support/project-chromium.mts';

const execFile = promisify(execFileCallback);
const benches = fileURLToPath(new URL('..', import.meta.url));
const softwareGpu = process.argv.includes('--software-gpu');
const fonts = {
  'inter-bitmap.font.glb': 'fixtures/rendering/inter-bitmap-16-32-zstd.font.glb',
  'inter-msdf.font.glb': 'fixtures/rendering/inter-mtsdf-zstd.font.glb',
  'inter-slug.font.glb': 'fixtures/rendering/inter-slug-zstd.font.glb',
  'Inter-Regular.ttf': 'fixtures/fonts/inter-v4.1/Inter-Regular.ttf',
  'Amiri-Regular.ttf': 'fixtures/fonts/amiri-1.002/Amiri-Regular.ttf',
  'Fredoka-Regular.ttf': 'fixtures/fonts/fredoka-issue-216/Fredoka-Regular.ttf',
};

const started = performance.now();
const stage = (message: string) =>
  process.stdout.write(`[smoke ${((performance.now() - started) / 1000).toFixed(1)}s] ${message}\n`);

await mkdir(join(benches, '.cache'), { recursive: true });
const consumer = await mkdtemp(join(benches, '.cache', 'smoke-'));
let server: PreviewServer | undefined;
let browser: Browser | undefined;
try {
  await buildConsumer();
  server = await preview({ root: consumer, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0 } });
  const address = server.httpServer.address();
  assert(address !== null && typeof address === 'object', 'the preview server has no TCP port');
  browser = await launchProjectChromium({
    headless: !(softwareGpu && process.platform === 'linux'),
    args: webGpuArguments(softwareGpu),
  });
  stage('browser launched');
  const origin = `http://127.0.0.1:${String(address.port)}`;
  const results = await Promise.allSettled((['webgpu', 'webgl2'] as const).map((name) => prove(origin, name)));
  const failures = results.flatMap((result) => (result.status === 'rejected' ? [result.reason as unknown] : []));
  if (failures.length > 0) throw new AggregateError(failures, 'Glyph smoke test failed');
  stage('passed');
} finally {
  await browser?.close();
  await server?.close();
  await rm(consumer, { recursive: true, force: true });
}

/** Pack Glyph, install the archive beside the workspace's pinned peers, and build the app for production. */
async function buildConsumer(): Promise<void> {
  const archives = join(consumer, 'archives');
  await mkdir(archives);
  await execFile('pnpm', ['pack', '--pack-destination', archives], { cwd: join(benches, '../packages/glyph') });
  const peers = await Promise.all(
    ['@react-three/fiber', 'react', 'react-dom', 'three'].map(async (name) => {
      const manifest = await readFile(join(benches, 'node_modules', name, 'package.json'), 'utf8');
      return [name, (JSON.parse(manifest) as { version: string }).version] as const;
    }),
  );
  const manifest = {
    private: true,
    type: 'module',
    dependencies: {
      ...installedCoreDependencies(packedArchiveDependency(await readdir(archives))),
      ...Object.fromEntries(peers),
    },
  };
  await writeFile(join(consumer, 'package.json'), `${JSON.stringify(manifest, undefined, 2)}\n`);
  await cp(join(benches, 'src/smoke'), consumer, { recursive: true });
  await mkdir(join(consumer, 'public/fonts'), { recursive: true });
  await Promise.all(
    Object.entries(fonts).map(([name, source]) => cp(join(benches, source), join(consumer, 'public/fonts', name))),
  );
  await execFile(
    'pnpm',
    [
      'install',
      '--ignore-workspace',
      '--prefer-offline',
      '--ignore-scripts',
      '--config.node-linker=hoisted',
      '--config.auto-install-peers=false',
    ],
    { cwd: consumer, env: { ...process.env, CI: 'true' } },
  );
  stage('archive installed');
  await build({
    root: consumer,
    configFile: false,
    logLevel: 'warn',
    oxc: { jsx: { runtime: 'automatic' } },
    build: { target: 'es2022' },
  });
  stage('app built');
}

async function prove(origin: string, expected: 'webgpu' | 'webgl2'): Promise<void> {
  const page = await browser!.newPage({ viewport: { width: 640, height: 480 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(90_000);
  const errors: string[] = [];
  const workers = new Set<string>();
  page.on('worker', (worker) => workers.add(/\/([a-z-]+-worker)-[^/]*\.js$/u.exec(worker.url())?.[1] ?? worker.url()));
  const failed = Promise.withResolvers<never>();
  const fail = (message: string) => {
    errors.push(message);
    failed.reject(new Error(`${expected}: ${message}`));
  };
  page.on('pageerror', (error) => fail(error.stack ?? error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') fail(`${message.text()} @ ${message.location().url}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) fail(`HTTP ${String(response.status())} ${response.url()}`);
  });

  const scenario = async () => {
    await page.goto(`${origin}/?backend=${expected}`);
    await page.waitForFunction(() => window.smoke !== undefined);
    const capture = async (state: SmokeState): Promise<SmokeInk> => {
      const png = (await page.screenshot()).toString('base64');
      return page.evaluate(([image, rects]) => window.smoke.ink(image, rects), [
        png,
        state.rows.map((row) => row.box),
      ] as const);
    };

    const before = await page.evaluate(() => window.smoke.state(0));
    assert.equal(before.backend.name, expected, `renderer backend (${before.backend.adapter})`);
    if (softwareGpu) assert.match(before.backend.adapter, /swiftshader/iu, `${expected} adapter is not SwiftShader`);
    stage(`${expected}: adapter "${before.backend.adapter}"`);
    const drawn = await capture(before);
    assertDrawn(expected, before, drawn);
    assert.deepEqual([...workers].sort(), ['bitmap-worker', 'msdf-worker', 'runtime-bake-worker', 'slug-worker']);

    let shown = { state: before, ink: drawn };
    for (const step of [1, 2] as const) {
      await page.evaluate((next) => window.smoke.edit(next), step);
      const state = await page.evaluate((next) => window.smoke.state(next), step);
      const ink = await capture(state);
      assertDrawn(expected, state, ink);
      for (const [index, row] of state.rows.entries()) {
        const label = `${expected} ${row.id} "${row.text}"`;
        if (step === 2)
          assert(row.width > shown.state.rows[index]!.width, `${label}: longer text did not measure wider`);
        const overlap = agreement(shown.ink.rows[index]!.mask, ink.rows[index]!.mask);
        assert(overlap < 0.8, `${label}: the screen did not change after the edit (${overlap.toFixed(3)} unchanged)`);
      }
      shown = { state, ink };
    }

    await page.evaluate(() => window.smoke.unmount());
    // With no boxes left, every lit pixel counts as outside.
    const cleared = await capture({ ...shown.state, rows: [] });
    assert.equal(cleared.outside, 0, `${expected}: ink stayed on screen after unmounting`);
    assert.deepEqual(errors, []);
    stage(`${expected}: rendered, edited and disposed`);
  };
  await Promise.race([scenario(), failed.promise]);
  await page.close();
}

function assertDrawn(backend: string, state: SmokeState, ink: SmokeInk): void {
  assert.equal(ink.outside, 0, `${backend}: ink outside every measured box`);
  for (const [index, row] of state.rows.entries()) {
    const label = `${backend} ${row.id} "${row.text}"`;
    const { coverage, gaps, mask } = ink.rows[index]!;
    assert(row.width > 0 && row.box.width > 0 && row.box.height > 0, `${label}: empty measurement`);
    assert(!row.glyphIds.includes(0), `${label}: missing glyphs ${row.glyphIds.join()}`);
    assert(coverage > 0.08 && coverage < 0.5, `${label}: lit ${coverage.toFixed(3)} of its box`);
    assert(Math.max(...gaps) <= 3, `${label}: the box is not tight on its ink (gaps ${gaps.join()})`);
    if (row.id !== 'arabic' && !row.id.startsWith('second-')) {
      assert.equal(row.glyphIds.length, row.text.length, `${label}: glyph count`);
    }
    if (row.id === 'arabic') {
      // The word starts with an alef standing alone and has another joined after a lam, so joining gives the one
      // letter two glyphs, and the run reads right to left.
      assert.equal(row.text[0], row.text[4]);
      const glyphAt = (offset: number) => row.glyphIds[row.clusters.indexOf(offset)];
      assert.notEqual(glyphAt(0), glyphAt(4), `${label}: the letters did not take their joined forms`);
      assert(row.firstX > row.lastX, `${label}: not laid out right to left`);
      continue;
    }
    // Independent raster decoders, bakers and shaders must draw the same letters of each typeface.
    const id = row.id.startsWith('second-') ? 'second-msdf' : 'msdf';
    const same = agreement(ink.rows[state.rows.findIndex((other) => other.id === id)]!.mask, mask);
    assert(same > 0.6, `${label}: ${same.toFixed(2)} agreement with ${id}`);
  }
}

/** Intersection over union of two lit-pixel sets. */
function agreement(left: readonly number[], right: readonly number[]): number {
  const set = new Set(left);
  const shared = right.filter((pixel) => set.has(pixel)).length;
  return shared / (left.length + right.length - shared);
}
