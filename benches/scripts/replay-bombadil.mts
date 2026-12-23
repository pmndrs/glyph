/* @workflow { "name": "benchmark:bombadil-replay", "summary": "Repeat or shorten a logged Bombadil run in the project Chromium without Bombadil, or drive the page from a seed alone.", "requirements": "Built @pmndrs/glyph and Playwright Chromium. --log=<file.jsonl> replays the frames of a log; without it --actions=<n> named actions are chosen from --seed=<n>, all or those of --act=<names>. --renderer=three|typegpu|pixi3d, --backend=webgpu|webgl2, --formats=slug,bitmap,msdf --loop=shape|render --engine=flat --fresh=retained and --fault=<name> as for benchmark:bombadil. --strict stops avoiding the known faults of known-faults.ts, and --known=<names> avoids only those. --carets=none asks a replay nothing about carets, since reading a text can hide a fault of drawing. --keep-going replays the whole log and reports every frame. --shrink removes frames and operations while the run still breaks the same property.", "writes": "The built page and, with --shrink, <log>.min.jsonl, under --out=<dir> (default .cache/bombadil)." } */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Browser } from 'playwright';

import { brokenProperties } from '../bombadil/properties.ts';
import type { Backend, Op, PageState, RendererName } from '../src/bombadil/contract.ts';
import { knownFaultsOf } from '../src/bombadil/known-faults.ts';
import { buildBombadilPage, serveBombadilPage } from './support/bombadil-page.mts';
import { launchProjectChromium } from './support/project-chromium.mts';

type Frames = readonly (readonly Op[])[];

const option = (name: string): string | undefined =>
  process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const out = resolve(option('out') ?? '.cache/bombadil');
const logPath = option('log');
const seed = option('seed') ?? '1';
const keepsGoing = process.argv.includes('--keep-going');
const actions = Number(option('actions') ?? 200);

const pageQuery = new URLSearchParams({ seed, log: '1' });
for (const name of ['renderer', 'backend', 'formats', 'fault', 'pixels', 'loop', 'engine', 'fresh']) {
  const value = option(name);
  if (value !== undefined) pageQuery.set(name, value);
}

const known = process.argv.includes('--strict')
  ? []
  : knownFaultsOf(
      (option('renderer') ?? 'three') as RendererName,
      (option('backend') ?? 'webgpu') as Backend,
      option('loop') === 'render' ? 'render' : 'shape',
      option('engine'),
      option('known')?.split(','),
    );
pageQuery.set('known', known.join(','));

// Sampled caret questions would differ once a frame is removed.
if (logPath !== undefined) pageQuery.set('carets', option('carets') ?? 'all');

async function inPage<Result>(
  browser: Browser,
  origin: string,
  empty: boolean,
  work: (page: Awaited<ReturnType<Browser['newPage']>>) => Promise<Result>,
): Promise<Result> {
  const page = await browser.newPage({ viewport: { width: 832, height: 648 } });
  try {
    await page.goto(`${origin}/bombadil.html?${pageQuery.toString()}${empty ? '&empty=1' : ''}`);
    await page.waitForFunction(() => window.glyphBombadil?.state.ready || window.glyphBombadil?.state.fatal);
    const fatal = await page.evaluate(() => window.glyphBombadil.state.fatal);
    if (fatal !== null) throw new Error(`the page did not start: ${fatal}`);
    return await work(page);
  } finally {
    await page.close();
  }
}

/** Plays frames until a property breaks, and returns the state then and how many frames it took. */
async function replay(browser: Browser, origin: string, frames: Frames): Promise<{ state: PageState; frame: number }> {
  return inPage(browser, origin, true, async (page) => {
    let state = await page.evaluate(() => window.glyphBombadil.state);
    for (const [index, ops] of frames.entries()) {
      state = await page.evaluate((frame) => window.glyphBombadil.replay([frame]), ops);
      if (keepsGoing) {
        for (const { property, detail } of brokenProperties(state))
          process.stdout.write(`frame ${String(index + 1)} BROKEN ${property}: ${detail}\n`);
      } else if (brokenProperties(state).length !== 0) return { state, frame: index + 1 };
    }
    return { state, frame: frames.length };
  });
}

async function drive(browser: Browser, origin: string): Promise<{ state: PageState; frame: number }> {
  return inPage(browser, origin, false, async (page) => {
    const names = option('act')?.split(',') ?? (await page.evaluate(() => window.glyphBombadil.actions));
    let mixed = Number(seed) >>> 0;
    let state = await page.evaluate(() => window.glyphBombadil.state);
    for (let index = 0; index < actions; index += 1) {
      mixed = (Math.imul(mixed, 1_664_525) + 1_013_904_223) >>> 0;
      const name = names[(mixed >>> 8) % names.length]!;
      state = await page.evaluate(async (action) => {
        await window.glyphBombadil.act(action);
        return window.glyphBombadil.state;
      }, name);
      if (brokenProperties(state).length !== 0) return { state, frame: index + 1 };
    }
    return { state, frame: actions };
  });
}

/** Removes ever smaller pieces while the first broken property stays broken. */
async function shrink(browser: Browser, origin: string, frames: Frames, property: string): Promise<Frames> {
  let kept = frames;
  const breaks = async (candidate: Frames): Promise<boolean> => {
    const { state, frame } = await replay(browser, origin, candidate);
    if (!brokenProperties(state).some((broken) => broken.property === property)) return false;
    kept = candidate.slice(0, frame);
    return true;
  };
  for (let size = Math.ceil(frames.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2)) {
    for (let from = 0; from < kept.length; ) {
      const candidate = [...kept.slice(0, from), ...kept.slice(from + size)];
      if (!(candidate.length !== 0 && (await breaks(candidate)))) from += size;
    }
  }
  for (let frame = 0; frame < kept.length; frame += 1) {
    for (let op = 0; op < (kept[frame]?.length ?? 0); ) {
      const candidate = kept.map((ops, index) => (index === frame ? ops.filter((_, at) => at !== op) : ops));
      if (!(await breaks(candidate))) op += 1;
    }
  }
  return kept;
}

await mkdir(out, { recursive: true });
const site = join(out, 'site');
if (!process.argv.includes('--built')) await buildBombadilPage(site);
const server = await serveBombadilPage(site);
const browser = await launchProjectChromium({
  headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  await server.startLog(join(out, 'replay.jsonl'));
  const frames =
    logPath === undefined
      ? undefined
      : ((await readFile(logPath, 'utf8'))
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => JSON.parse(line)) as Frames);
  const started = performance.now();
  const { state, frame } =
    frames === undefined ? await drive(browser, server.origin) : await replay(browser, server.origin, frames);
  const broken = brokenProperties(state);
  process.stdout.write(
    `${String(frame)} frames in ${String(Math.round(performance.now() - started))} ms\n${JSON.stringify(state, null, 1)}\n`,
  );
  for (const { property, detail } of broken) process.stdout.write(`BROKEN ${property}: ${detail}\n`);
  if (broken.length !== 0) process.exitCode = 2;
  if (broken.length !== 0 && frames !== undefined && process.argv.includes('--shrink')) {
    const least = await shrink(browser, server.origin, frames, broken[0]!.property);
    const path = `${logPath!.replace(/\.jsonl$/u, '')}.min.jsonl`;
    await writeFile(path, `${least.map((ops) => JSON.stringify(ops)).join('\n')}\n`);
    process.stdout.write(`${String(least.length)} frames left in ${path}\n`);
  }
} finally {
  await browser.close();
  await server.close();
}
