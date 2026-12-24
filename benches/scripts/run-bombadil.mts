/* @workflow { "name": "benchmark:bombadil", "summary": "Test text through random actions in the project Chromium with Bombadil, and judge every frame against a fresh one.", "requirements": "Built @pmndrs/glyph and Playwright Chromium. --mode=short (default, about a minute, for every change), --mode=long (for a release; --minutes=<n> for each renderer, default 10) or --mode=faults (plants every fault of src/bombadil/faults.ts and requires that its property breaks). --only=<text> keeps the runs whose name contains it. Each run prints which known faults of src/bombadil/known-faults.ts it avoided and how often; --strict avoids none, --known=<names> only those, and --mode=long requires one of them. --engine=flat draws with the flat engine, in Three.js, where the build has it; --fresh=retained then compares it with the retained one. --seed=<n> seeds the choices of the page; Bombadil's own choices have no seed.", "writes": "The built page, and for each run a Bombadil trace without screenshots, the log of the page and Bombadil's output, under --out=<dir> (default .cache/bombadil). Each run replaces its last files." } */
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { brokenProperties, PIXEL_ROUNDING, type Property } from '../bombadil/properties.ts';
import type { Backend, PageState, RendererName } from '../src/bombadil/contract.ts';
import { FAULTS, FAULTS_OF_COMPARISON, type Fault } from '../src/bombadil/faults.ts';
import { KNOWN_FAULTS, knownFaultsOf, type KnownFault } from '../src/bombadil/known-faults.ts';
import { buildBombadilPage, serveBombadilPage, type ServedPage } from './support/bombadil-page.mts';
import { requireKnownFaults } from './support/known-faults.mts';
import { launchProjectChromium } from './support/project-chromium.mts';

interface Run {
  readonly name: string;
  readonly renderer: RendererName;
  readonly backend: Backend;
  readonly formats: string;
  readonly seconds: number;
  readonly loop?: 'render';
  readonly fault?: Fault;
}

const option = (name: string): string | undefined =>
  process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const mode = option('mode') ?? 'short';
const seed = Number(option('seed') ?? Date.now() % 1_000_000);
/** `flat`: a build of Glyph with the flat engine draws, and the retained one makes the fresh copies. */
const engine = option('engine');
/** `retained`: the fresh copies of a flat run are drawn by the retained engine, which compares the two. */
const fresh = option('fresh');
const strict = process.argv.includes('--strict');
const only = option('known')?.split(',');
if (mode === 'long' && !strict && only === undefined) {
  throw new Error('a release run needs --strict; --known=<names> runs long while avoiding those known faults');
}
const out = resolve(option('out') ?? '.cache/bombadil');
const benches = fileURLToPath(new URL('..', import.meta.url));

function runs(): Run[] {
  const three = { renderer: 'three', backend: 'webgpu', formats: 'slug,bitmap' } as const;
  if (mode === 'faults') {
    const planted =
      fresh === 'retained'
        ? FAULTS_OF_COMPARISON
        : (Object.keys(FAULTS) as Fault[]).filter((fault) => fault !== 'moved-end');
    return planted.map((fault) => ({
      ...three,
      name: `fault-${fault}`,
      seconds: 60,
      fault,
      ...(fault === 'nudged-glyph' ? { formats: 'msdf' } : {}),
    }));
  }
  const each = mode === 'long' ? Math.round(Number(option('minutes') ?? 10) * 60) : undefined;
  if (mode !== 'short' && mode !== 'long') throw new Error(`unknown mode ${mode}`);
  const all: Run[] = [
    { ...three, name: 'three-webgpu', seconds: each ?? 15 },
    { ...three, name: 'three-webgl2', backend: 'webgl2', seconds: each ?? 10 },
    { ...three, name: 'typegpu', renderer: 'typegpu', seconds: each ?? 10 },
    { ...three, name: 'pixi3d-webgpu', renderer: 'pixi3d', seconds: each ?? 10 },
  ];
  if (each === undefined) return all;
  return [
    ...all,
    { ...three, name: 'pixi3d-webgl2', renderer: 'pixi3d', backend: 'webgl2', seconds: each },
    { ...three, name: 'three-render-loop', loop: 'render', seconds: each },
    { ...three, name: 'three-webgpu-msdf', formats: 'msdf,slug,bitmap', seconds: each },
  ];
}

/** The name in `bombadil/glyph.spec.ts` of the property each planted fault must break. */
const SPECIFIED = {
  layout: 'layoutEqualsFresh',
  pixels: 'pixelsEqualFresh',
  caret: 'caretAnswersAreValid',
  fonts: 'lettersFindTheirFont',
  spaces: 'whiteSpaceIsAGap',
  full: 'linesAreFull',
  narrow: 'linesFitTheirColumn',
  boxes: 'lettersStayOutOfBoxes',
  words: 'wordsStayWhole',
  torn: 'tornWordsFillLines',
  high: 'linesStandAsHighAsTheyFit',
  aligned: 'linesAreAligned',
  sizes: 'sizesAreTrue',
  selected: 'selectionCoversLines',
  limit: 'linesStayWithinLimit',
  starts: 'linesStartWithoutSpace',
  ordered: 'lettersStandInOrder',
  selection: 'selectionIsInsideText',
  errors: 'noErrors',
  failures: 'failuresAreReported',
  idle: 'idleDoesNothing',
  released: 'releaseReturnsEverything',
  progress: 'framesFinish',
} as const satisfies Record<Property | 'progress', string>;

/** Bombadil's own properties for errors of a page. Either of them or ours may see an error first, and ends the run. */
const BUILT_IN: ReadonlySet<string> = new Set(['noUncaughtExceptions', 'noUnhandledPromiseRejections']);

const freePort = (): Promise<number> =>
  new Promise((done, failed) => {
    const server = createServer().once('error', failed);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => done(port));
    });
  });

interface Outcome {
  readonly exitCode: number | null;
  readonly state: PageState | undefined;
  readonly actions: number;
  readonly violated: readonly string[];
}

async function test(run: Run, page: ServedPage): Promise<Outcome> {
  const port = await freePort();
  const browser = await launchProjectChromium({
    headless: true,
    args: [
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      '--enable-unsafe-webgpu',
      '--enable-precise-memory-info',
      `--remote-debugging-port=${String(port)}`,
    ],
  });
  const base = join(out, run.name);
  try {
    await page.startLog(`${base}.jsonl`);
    const query = new URLSearchParams({
      renderer: run.renderer,
      backend: run.backend,
      formats: run.formats,
      seed: String(seed),
      loop: run.loop ?? 'shape',
      fault: run.fault ?? '',
      known: strict ? '' : knownFaultsOf(run.renderer, engine, only).join(','),
      ...(engine === undefined ? {} : { engine }),
      ...(fresh === undefined ? {} : { fresh }),
      log: '1',
    });
    const child = spawn(
      join(benches, 'node_modules/.bin/bombadil'),
      [
        'browser',
        'test-external',
        '--remote-debugger',
        `http://127.0.0.1:${String(port)}`,
        '--create-target',
        '--exit-on-violation',
        '--no-screenshots',
        '--width=832',
        '--height=648',
        `--time-limit=${String(run.seconds)}s`,
        `--output-path=${base}.trace`,
        '--output-path-overwrite',
        // The page, not the libraries it is bundled with, decides what is interesting; coverage only slows the page.
        '--instrument-javascript=inline',
        `${page.origin}/bombadil.html?${query.toString()}`,
        join(benches, 'bombadil/glyph.spec.ts'),
      ],
      { cwd: benches, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const output = createWriteStream(`${base}.out`);
    child.stdout.pipe(output, { end: false });
    child.stderr.pipe(output, { end: false });
    const exitCode = await new Promise<number | null>((done, failed) => {
      child.once('error', failed);
      child.once('close', done);
    });
    await new Promise<void>((done) => output.end(done));
    const text = await readFile(`${base}.out`, 'utf8');
    return { exitCode, state: page.lastState(), actions: actionsIn(text), violated: violationsIn(text) };
  } finally {
    await browser.close();
  }
}

const actionsIn = (text: string): number => (text.match(/^\d+:\d+\.\d+ (?!Waiting)/gmu) ?? []).length;
const violationsIn = (text: string): string[] =>
  Array.from(text.matchAll(/^(\w+) was violated:/gmu), ([, name]) => name!);

await mkdir(out, { recursive: true });
const site = join(out, 'site');
if (!process.argv.includes('--built')) await buildBombadilPage(site);
const selected = runs().filter(
  ({ name, renderer }) => name.includes(option('only') ?? '') && (engine === undefined || renderer === 'three'),
);
if (!strict)
  await requireKnownFaults(new Set(selected.flatMap(({ renderer }) => knownFaultsOf(renderer, engine, only))));
const page = await serveBombadilPage(site);
const print = (line: string): void => void process.stdout.write(`${line}\n`);
print(`seed ${String(seed)}${strict ? ', strict' : ''}`);
try {
  for (const run of selected) {
    const outcome = await test(run, page);
    const { state } = outcome;
    const broken = state === undefined ? [] : brokenProperties(state);
    const size = await stat(join(out, `${run.name}.trace`)).then(
      (file) => file.size,
      () => 0,
    );
    const expected = run.fault === undefined ? undefined : FAULTS[run.fault];
    // A fault without a test of its own must come up in the run.
    const gone = Object.entries(state?.known ?? {}).filter(
      ([name, times]) => run.fault === undefined && times === 0 && !('test' in KNOWN_FAULTS[name as KnownFault]),
    );
    const passed =
      expected === undefined
        ? outcome.exitCode === 0 && broken.length === 0 && gone.length === 0
        : outcome.exitCode === 2 &&
          outcome.violated.some(
            (name) =>
              name === SPECIFIED[expected] ||
              (expected === 'errors' && BUILT_IN.has(name)) ||
              // In a text whose letters all have a size of their own, only the underline shows the stale one.
              (run.fault === 'stale-style' && name === SPECIFIED.pixels),
          );
    print(
      `${passed ? 'ok  ' : 'FAIL'} ${run.name}: ${String(outcome.actions)} actions, ${String(state?.ops ?? 0)} operations, ${String(state?.pixels.checks ?? 0)} frames compared, ${String(state?.caret.checked ?? 0)} carets, ${String(state?.fonts.checked ?? 0)} texts with a missing glyph, ${String(state?.failures.provoked ?? 0)} failures provoked, ${String(state?.idle.checks ?? 0)} idle and ${String(state?.released.checks ?? 0)} release checks, trace ${String(Math.round(size / 1024))} KiB`,
    );
    print(
      `     ${String(state?.pixels.inexact ?? 0)} frames were not equal to the fresh one, by at most ${String(state?.pixels.largest ?? 0)} of 255; allowed: ${JSON.stringify(PIXEL_ROUNDING)}`,
    );
    if (engine !== undefined) print(`     ${String(state?.flat ?? 0)} publications drawn by the ${engine} engine`);
    if (fresh === 'retained' && state !== undefined) {
      const {
        compared,
        drawn,
        texts,
        byChromium,
        asked,
        doubted,
        undoubted,
        undoubtedTexts,
        reasons,
        frames,
        empty,
        unsteady,
      } = state.leftOut;
      const share = (part: number, whole: number): string =>
        `${String(part)} of ${String(whole)} (${((100 * part) / Math.max(1, whole)).toFixed(1)}%)`;
      print(
        `     compared with today's engine: ${String(compared)} frames, ${share(drawn - texts, drawn)} of the texts, each counted in every frame; ${String(byChromium)} with the line ends of Chromium`,
      );
      print(
        `     Chromium gave the line ends of ${String(asked)} different texts: other ones than today's engine for ${String(doubted)} doubted and ${String(undoubted)} not doubted`,
      );
      print(
        `     ${String(unsteady)} frames had a pixel that today's engine turns on or off when a text moves by 1/1024 px`,
      );
      for (const text of undoubtedTexts) print(`       not doubted: ${text}`);
      print(`     ${share(frames, compared)} frames lack some text, and ${String(empty)} have none left to compare`);
      for (const [name, times] of Object.entries(reasons).toSorted((one, other) => other[1] - one[1]))
        print(`       not compared for ${name}: ${share(times, drawn)}`);
    }
    for (const [name, times] of Object.entries(state?.known ?? {})) {
      print(`     known fault ${name}, ${String(times)} times: ${KNOWN_FAULTS[name as KnownFault].avoids}`);
    }
    if (outcome.violated.length !== 0) print(`     violated: ${outcome.violated.join(', ')}`);
    if (passed) continue;
    process.exitCode = 2;
    for (const [name] of gone) print(`     ${name} did not occur: take it off the avoided faults if it is fixed`);
    print(`     exit ${String(outcome.exitCode)}, output in ${join(out, `${run.name}.out`)}`);
    for (const { property, detail } of broken) print(`     ${property}: ${detail}`);
    print(
      `     repeat: pnpm scripts run benchmark:bombadil-replay -- --log=${join(out, `${run.name}.jsonl`)} --renderer=${run.renderer} --backend=${run.backend} --formats=${run.formats} --shrink${strict ? ' --strict' : ''}`,
    );
  }
} finally {
  await page.close();
}
