/* @workflow {
  "name": "hero:verify",
  "summary": "Check a built Glyph Hero page in Chromium and WebKit: the still before any script, time to the first live frame, bytes served, frame rate through the loop, frame-to-frame stability, less motion, no WebGPU, and a phone that still scrolls.",
  "requirements": "A built page (apps/hero/dist, or --dir site/dist), Playwright's Chromium with WebGPU and its WebKit; HERO_WEBKIT_EXECUTABLE names WebKit's pw_run.sh when the installed build is not the one this Playwright expects.",
  "writes": "report.json and screenshots under --out (default /Volumes/Depot/Developer/glyph-scratch/hero/verify)",
  "args": ["--engines", "chromium,webkit"]
} */
import { createReadStream } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { chromium, webkit, type Browser, type Page } from 'playwright';

const { values } = parseArgs({
  options: {
    dir: { type: 'string', default: fileURLToPath(new URL('../dist', import.meta.url)) },
    out: { type: 'string', default: '/Volumes/Depot/Developer/glyph-scratch/hero/verify' },
    engines: { type: 'string', default: 'chromium,webkit' },
    /** Device pixel ratio of the desktop passes. Two is a Retina display, which is what the full tier is for. */
    scale: { type: 'string', default: '2' },
    /** Seconds of the loop the frame-rate and stability passes watch. The whole loop is about 62. */
    seconds: { type: 'string', default: '62' },
    port: { type: 'string', default: '5314' },
    /** Run only these passes: load, rate, stable, still, nogpu, phone, input, tier. */
    only: { type: 'string', default: '' },
  },
});

type Engine = 'chromium' | 'webkit';
const root = resolve(values.dir);
const origin = `http://127.0.0.1:${values.port}`;
const seconds = Number(values.seconds);
const only = new Set(values.only.split(',').filter(Boolean));
const wants = (pass: string) => only.size === 0 || only.has(pass);
const failures: string[] = [];
const report: Record<string, Record<string, unknown>> = {};
let engine: Engine = 'chromium';

function check(condition: boolean, claim: string): void {
  console.log(`${condition ? 'ok  ' : 'FAIL'} ${engine}: ${claim}`);

  if (!condition) failures.push(`${engine}: ${claim}`);
}

/** The loop's beats, in seconds from the first live frame. They are the capture script's. */
const BEATS = [
  ['caret', 0, 5],
  ['spread', 5, 13],
  ['columns', 13, 25],
  ['stone', 25, 37],
  ['rewind', 37, 41],
  ['edit', 41, 52],
  ['dive', 52, 62],
] as const;

const TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
};
/** What a host that compresses text would send for these. Images and fonts in a GLB are counted as they are. */
const COMPRESSIBLE = new Set(['.css', '.html', '.js', '.json', '.txt', '.wasm', '.glb']);

/** Every file the server sent since the last reset: the page's transfer, counted where it cannot be missed. */
let served: { path: string; bytes: number; gzip: number }[] = [];

function serve(): Promise<Server> {
  const server = createServer(async (request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', origin).pathname);
    const requested = join(root, normalize(pathname).replace(/^(\.\.(\/|\\|$))+/, ''));

    for (const candidate of [requested, join(requested, 'index.html')]) {
      const found = await stat(candidate).catch(() => undefined);

      if (found?.isFile() !== true) continue;

      const extension = extname(candidate);
      served.push({
        path: pathname,
        bytes: found.size,
        gzip: COMPRESSIBLE.has(extension) ? gzipSync(readFileSync(candidate)).length : found.size,
      });
      response.writeHead(200, { 'content-type': TYPES[extension] ?? 'application/octet-stream' });
      createReadStream(candidate).pipe(response);

      return;
    }

    response.writeHead(404).end('Not found');
  });

  return new Promise((ready) => server.listen(Number(values.port), '127.0.0.1', () => ready(server)));
}

function launch(name: Engine): Promise<Browser> {
  if (name === 'webkit') {
    const executablePath = process.env['HERO_WEBKIT_EXECUTABLE'];

    return webkit.launch(executablePath === undefined ? {} : { executablePath });
  }

  return chromium.launch({
    args: ['--enable-unsafe-webgpu', '--enable-features=WebGPU', '--use-angle=metal', '--ignore-gpu-blocklist'],
  });
}

/** Everything the page logs or fails to fetch. A landing page says nothing. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      problems.push(`${message.type()}: ${message.text().slice(0, 300)}`);
    }
  });
  page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`HTTP ${response.status()} ${response.url()}`);
  });

  return problems;
}

/**
 * Headless Chromium has no display behind it and delivers animation frames unevenly, 75 to 95 a second, which the
 * page's own measurement can read as a fast display and halve. Its passes pin an ordinary display. WebKit's frames
 * arrive on a steady sixty, and are measured by the page as a visitor's would be.
 */
const address = () => (engine === 'chromium' ? `${origin}/?hz=60` : `${origin}/`);

const state = (page: Page) => page.evaluate(() => ({ ...document.documentElement.dataset }));

const settled = (page: Page, timeout = 90_000) =>
  page.waitForFunction(
    () => ['ready', 'still', 'failed'].includes(document.documentElement.dataset.heroState ?? ''),
    undefined,
    { timeout },
  );

const percentile = (numbers: readonly number[], fraction: number) => {
  const sorted = [...numbers].sort((left, right) => left - right);

  return Number((sorted[Math.floor((sorted.length - 1) * fraction)] ?? 0).toFixed(2));
};

/**
 * The still, the first live frame and the bytes. The still's time is when the image in the document has decoded,
 * polled from before the page's first script. The first live frame is the loading domain's `hero-ready` mark.
 */
async function load(browser: Browser, out: string): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: Number(values.scale),
  });
  await context.addInitScript(() => {
    const started = performance.now();
    const poll = () => {
      const image = document.querySelector<HTMLImageElement>('.hero-still img');

      if (image !== null && image.complete && image.naturalWidth > 0) {
        (window as unknown as { heroStillAt: number }).heroStillAt = performance.now();
        (window as unknown as { heroStillScripts: number }).heroStillScripts = performance
          .getEntriesByType('resource')
          .filter((entry) => entry.name.endsWith('.js')).length;

        return;
      }

      if (performance.now() - started < 30_000) requestAnimationFrame(poll);
    };
    poll();
  });
  const page = await context.newPage();
  const problems = watch(page);
  served = [];
  await page.goto(address(), { waitUntil: 'commit' });
  await page.waitForFunction(() => 'heroStillAt' in window, undefined, { timeout: 30_000 });
  await page.screenshot({ path: join(out, 'load-1-still.png') });
  await settled(page);
  const timing = await page.evaluate(() => {
    const mark = (name: string) => performance.getEntriesByName(name).at(-1)?.startTime;
    const split = performance.getEntriesByName('hero-split').at(-1)?.duration;

    return {
      stillMs: (window as unknown as { heroStillAt: number }).heroStillAt,
      scriptsFetchedBeforeStill: (window as unknown as { heroStillScripts: number }).heroStillScripts,
      preparingMs: mark('hero-preparing'),
      compilingMs: mark('hero-compiling'),
      readyMs: mark('hero-ready'),
      splitMs: split,
      state: document.documentElement.dataset.heroState,
    };
  });
  await page.evaluate(async () => {
    for (let frame = 0; frame < 45; frame++) await new Promise(requestAnimationFrame);
  });
  await page.screenshot({ path: join(out, 'load-2-live.png') });
  const kinds = (test: (path: string) => boolean) => {
    const files = served.filter(({ path }) => test(path));

    return {
      files: files.length,
      bytes: files.reduce((sum, file) => sum + file.bytes, 0),
      gzip: files.reduce((sum, file) => sum + file.gzip, 0),
    };
  };
  const transfer = {
    total: kinds(() => true),
    script: kinds((path) => path.endsWith('.js')),
    wasm: kinds((path) => path.endsWith('.wasm')),
    fonts: kinds((path) => path.endsWith('.glb')),
    stills: kinds((path) => path.endsWith('.webp')),
    document: kinds((path) => path === '/' || path.endsWith('.html') || path.endsWith('.css')),
  };
  report[engine]!.load = { ...timing, transfer, problems };
  console.log(
    `     ${engine}: still ${timing.stillMs?.toFixed(0)} ms, first live frame ${timing.readyMs?.toFixed(0)} ms, ${(transfer.total.bytes / 1e6).toFixed(2)} MB served (${(transfer.total.gzip / 1e6).toFixed(2)} MB gzipped) in ${transfer.total.files} files`,
  );
  check(timing.state === 'ready', 'the live page takes over from the still');
  check((timing.stillMs ?? Infinity) < (timing.readyMs ?? 0), 'the still is on screen before the first live frame');
  check(
    problems.length === 0,
    `no console errors, warnings or failed requests${problems.map((p) => `\n       ${p}`).join('')}`,
  );
  await context.close();
}

/** Frame intervals through the loop, by beat, on the display's own clock, and what the frame budget did about them. */
async function rate(browser: Browser): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: Number(values.scale),
  });
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto(address());
  await settled(page);
  const run = await page.evaluate(async (length) => {
    const intervals: [at: number, ms: number][] = [];
    const quality: [at: number, tier: string, scale: string][] = [];
    const smoothed: [at: number, frameMs: string, budgetMs: string][] = [];
    let sampledAt = -1;
    const start = performance.now();
    let previous = start;
    let seen = '';

    while (previous - start < length * 1000) {
      const now = await new Promise<number>(requestAnimationFrame);
      intervals.push([(now - start) / 1000, now - previous]);
      previous = now;
      const { heroTier = '', heroScale = '', heroFrameMs = '', heroBudgetMs = '' } = document.documentElement.dataset;

      // The page's own account of its frame interval, a few times over the run.
      if ((now - start) / 1000 - sampledAt >= 4) {
        sampledAt = (now - start) / 1000;
        smoothed.push([Math.round(sampledAt), heroFrameMs, heroBudgetMs]);
      }

      if (`${heroTier}${heroScale}` !== seen) {
        seen = `${heroTier}${heroScale}`;
        quality.push([(now - start) / 1000, heroTier, heroScale]);
      }
    }

    return {
      intervals,
      quality,
      smoothed,
      canvas: [document.querySelector('canvas')?.width, document.querySelector('canvas')?.height],
    };
  }, seconds);
  const beats = BEATS.filter(([, from]) => from < seconds).map(([name, from, to]) => {
    const within = run.intervals.filter(([at]) => at >= from && at < to).map(([, ms]) => ms);

    return {
      beat: name,
      frames: within.length,
      fps: Number((within.length / Math.max(1e-6, within.reduce((sum, ms) => sum + ms, 0) / 1000)).toFixed(1)),
      p50: percentile(within, 0.5),
      p95: percentile(within, 0.95),
      worst: percentile(within, 1),
      late: within.filter((ms) => ms > 25).length,
    };
  });
  console.table(beats);
  console.log(`     ${engine}: canvas ${run.canvas.join('x')}, quality ${JSON.stringify(run.quality)}`);
  console.log(`     ${engine}: the page's smoothed interval and budget ${JSON.stringify(run.smoothed)}`);
  const all = run.intervals.map(([, ms]) => ms);
  const final = run.quality.at(-1);
  // Each change of scale, in order: a page that went back up and came down again more than once is pumping.
  const scales = run.quality.map(([, , scale]) => Number(scale));
  const relapses = scales.filter(
    (scale, index) => index >= 2 && scale < scales[index - 1]! && scales[index - 1]! > scales[index - 2]!,
  ).length;
  report[engine]!.rate = {
    beats,
    quality: run.quality,
    smoothed: run.smoothed,
    canvas: run.canvas,
    p50: percentile(all, 0.5),
    p95: percentile(all, 0.95),
    problems,
  };
  const steppedDown = final !== undefined && (final[1] === 'lite' || Number(final[2]) < 1);
  check(
    percentile(all, 0.5) <= 17.5 || steppedDown,
    `sixty frames a second, or a step down (median interval ${percentile(all, 0.5)} ms, tier ${final?.[1]}, scale ${final?.[2]})`,
  );
  check(relapses <= 1, `the resolution settles: it came back up and fell again ${relapses} time(s)`);
  check(problems.length === 0, `the loop logs nothing${problems.map((p) => `\n       ${p}`).join('')}`);
  await context.close();
}

/**
 * Sample the canvas every animation frame and look for the ways a frame can be wrong between its neighbours: a
 * frame that goes back to the one before the last (two pictures alternating), and a frame that is black between two
 * that are not. The canvas is drawn down to 320 by 180 and averaged over blocks of five, because a picture of fine
 * type sampled any more coarsely changes at every pixel when the camera moves a hair. A frame identical to the last
 * is the same picture shown twice, as a page pacing itself to half a fast display does, and is counted, not judged.
 */
const sampler = async ({ length, beats }: { length: number; beats: readonly number[] }) => {
  const canvas = document.querySelector('canvas')!;
  const [width, height, block] = [320, 180, 5];
  const scratch = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })!;
  scratch.imageSmoothingQuality = 'high';
  const frames: { at: number; mean: number; step: number; back: number }[] = [];
  const start = performance.now();
  let last: Float32Array | undefined;
  let before: Float32Array | undefined;
  let repeats = 0;
  const cells = (width / block) * (height / block);
  const difference = (left: Float32Array, right: Float32Array) => {
    let sum = 0;

    for (let index = 0; index < left.length; index++) sum += Math.abs(left[index]! - right[index]!);

    return sum / left.length;
  };
  const due = [...beats];

  for (;;) {
    const now = await new Promise<number>(requestAnimationFrame);
    const at = (now - start) / 1000;

    if (at > length) break;

    // Drawn in the frame's own task, after the page's frame callback: the picture this frame presents.
    scratch.drawImage(canvas, 0, 0, width, height);
    const pixels = scratch.getImageData(0, 0, width, height).data;
    const sample = new Float32Array(cells * 3);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const from = (y * width + x) * 4;
        const to = (Math.floor(y / block) * (width / block) + Math.floor(x / block)) * 3;
        sample[to] = sample[to]! + pixels[from]! / (block * block);
        sample[to + 1] = sample[to + 1]! + pixels[from + 1]! / (block * block);
        sample[to + 2] = sample[to + 2]! + pixels[from + 2]! / (block * block);
      }
    }

    const step = last === undefined ? Infinity : difference(sample, last);

    if (step === 0) repeats++;
    else {
      frames.push({
        at,
        mean: sample.reduce((sum, value) => sum + value, 0) / sample.length,
        step: last === undefined ? 0 : step,
        back: before === undefined ? Infinity : difference(sample, before),
      });
      before = last;
      last = sample;
    }

    if (due.length > 0 && at >= due[0]!) {
      due.shift();
      document.documentElement.dataset.heroBeatDue = String(at);
    }
  }

  return { frames, repeats };
};

function judge({ frames, repeats }: Awaited<ReturnType<typeof sampler>>) {
  // A step of one in 255, averaged over the frame, is a change anyone would see. Motion carries the picture on, so
  // it is about as far from the frame before the last as two steps. An alternation is back where it was.
  const alternations = frames.filter(
    (frame, index) => index >= 2 && frame.step > 1 && frames[index - 1]!.step > 1 && frame.back < frame.step * 0.25,
  );
  const blacks = frames.filter(
    (frame, index) =>
      index >= 1 &&
      index + 1 < frames.length &&
      frame.mean < 0.5 &&
      frames[index - 1]!.mean > 4 &&
      frames[index + 1]!.mean > 4,
  );
  const steps = frames.map((frame) => frame.step);

  return {
    frames: frames.length,
    repeats,
    alternations,
    blacks,
    // The largest changes, for a reader: the loop's cut and each letter of the headline landing are among them.
    largest: [...frames].sort((left, right) => right.step - left.step).slice(0, 8),
    steps: { p50: percentile(steps, 0.5), p99: percentile(steps, 0.99), max: percentile(steps, 1) },
    drawn: frames.filter((frame) => frame.mean > 1).length,
  };
}

/** The loop, watched frame by frame, with a screenshot in the middle of each beat. */
async function stable(browser: Browser, out: string): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto(address());
  await settled(page);
  const mids = BEATS.filter(([, from]) => from < seconds).map(([, from, to]) => (from + Math.min(to, seconds)) / 2);
  const sampling = page.evaluate(sampler, { length: seconds, beats: mids });

  for (const [index, [name]] of BEATS.filter(([, from]) => from < seconds).entries()) {
    await page.waitForFunction(
      (count) => Number(document.documentElement.dataset.heroBeatDue ?? -1) >= count,
      mids[index]!,
      {
        timeout: 120_000,
      },
    );
    await page.screenshot({ path: join(out, `beat-${index + 1}-${name}.png`) });
  }

  const verdict = judge(await sampling);
  const brief = ({ at, step, back }: { at: number; step: number; back: number }) => ({
    at: Number(at.toFixed(2)),
    step: Number(step.toFixed(1)),
    back: Number(back.toFixed(1)),
  });
  report[engine]!.stable = {
    ...verdict,
    alternations: verdict.alternations.map(brief),
    blacks: verdict.blacks.map(({ at }) => Number(at.toFixed(2))),
    largest: verdict.largest.map(brief),
    problems,
  };
  console.log(
    `     ${engine}: ${verdict.frames} distinct frames and ${verdict.repeats} repeats sampled, step p50 ${verdict.steps.p50} p99 ${verdict.steps.p99} max ${verdict.steps.max}`,
  );
  console.log(`     ${engine}: largest changes ${JSON.stringify(verdict.largest.map(brief))}`);
  check(verdict.drawn > verdict.frames * 0.6, 'the sampled frames are the picture, not an empty canvas');
  check(
    verdict.alternations.length === 0,
    `no frame goes back to the one before the last (${JSON.stringify(verdict.alternations.map(brief))})`,
  );
  check(verdict.blacks.length === 0, `no black frame between two drawn ones (${verdict.blacks.length})`);
  check(problems.length === 0, `the loop logs nothing${problems.map((p) => `\n       ${p}`).join('')}`);
  await context.close();
}

/** A visitor who asked for less motion: the finished spread, held, and theirs. */
async function still(browser: Browser, out: string): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto(address());
  await settled(page);
  // The room's light eases in over the first frames even here.
  await page.evaluate(async () => {
    for (let frame = 0; frame < 120; frame++) await new Promise(requestAnimationFrame);
  });
  const verdict = judge(await page.evaluate(sampler, { length: 4, beats: [] }));
  await page.screenshot({ path: join(out, 'less-motion.png') });
  const dataset = await state(page);
  report[engine]!.still = { steps: verdict.steps, frames: verdict.frames, repeats: verdict.repeats, dataset, problems };
  check(dataset.heroState === 'ready', 'less motion still gets the live page');
  check(
    verdict.frames <= 1 || verdict.steps.max < 0.25,
    `nothing moves by itself (${verdict.frames} distinct frames in four seconds, largest change ${verdict.steps.max} of 255)`,
  );
  check(problems.length === 0, `it logs nothing${problems.map((p) => `\n       ${p}`).join('')}`);
  await context.close();
}

/** A browser without WebGPU: the still stays, says what it is, and nothing of the live piece is fetched. */
async function nogpu(browser: Browser, out: string): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'gpu', { get: () => undefined, configurable: true });
    delete (Navigator.prototype as { gpu?: unknown }).gpu;
  });
  const page = await context.newPage();
  const problems = watch(page);
  served = [];
  await page.goto(address());
  await settled(page);
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: join(out, 'no-webgpu.png') });
  const found = await page.evaluate(() => {
    const image = document.querySelector<HTMLImageElement>('.hero-still img')!;
    const note = document.querySelector<HTMLElement>('.hero-note')!;

    return {
      state: document.documentElement.dataset.heroState,
      still: image.complete && image.naturalWidth > 0 && getComputedStyle(image.parentElement!).opacity === '1',
      note: note.textContent,
      noteOpacity: getComputedStyle(note).opacity,
      noteAt: note.getBoundingClientRect().left,
      canvases: document.querySelectorAll('canvas').length,
      links: [...document.querySelectorAll<HTMLAnchorElement>('.site-nav a')].map((link) => link.getAttribute('href')),
    };
  });
  const bytes = served.reduce((sum, file) => sum + file.bytes, 0);
  report[engine]!.nogpu = { ...found, bytes, files: served.map(({ path }) => path), problems };
  check(found.state === 'still' && found.still, 'without WebGPU the still stays on screen');
  check(Number(found.noteOpacity) > 0.5 && found.noteAt > 0, `and says what it is ("${found.note}")`);
  check(
    found.canvases === 0 && !served.some(({ path }) => /\.(wasm|glb)$/.test(path)),
    `nothing of the live piece is fetched (${(bytes / 1024).toFixed(0)} kB served)`,
  );
  check(found.links.includes('/docs/') && found.links.includes('/examples/'), 'the links are still there');
  check(problems.length === 0, `it logs nothing${problems.map((p) => `\n       ${p}`).join('')}`);
  await context.close();
}

/** A phone held upright: the page scrolls under a finger, keys reach the links, and the piece runs on its lighter tier. */
async function phone(browser: Browser, out: string): Promise<void> {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    hasTouch: true,
    isMobile: engine === 'chromium',
  });
  const page = await context.newPage();
  const problems = watch(page);
  await page.goto(address());
  await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.hero-still img')?.complete === true);
  await page.screenshot({ path: join(out, 'phone-1-still.png') });
  await settled(page);
  await page.evaluate(async () => {
    for (let frame = 0; frame < 240; frame++) await new Promise(requestAnimationFrame);
  });
  await page.screenshot({ path: join(out, 'phone-2-live.png') });
  const found = await page.evaluate(async () => {
    const canvas = document.querySelector('canvas');
    const scroller = document.scrollingElement!;
    window.scrollTo(0, 120);
    await new Promise(requestAnimationFrame);
    const scrolled = scroller.scrollTop;
    window.scrollTo(0, 0);
    // A key on a link is the link's: the page must not take it.
    const link = document.querySelector<HTMLAnchorElement>('.site-nav a.site-cta')!;
    link.focus();
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    link.dispatchEvent(enter);
    link.blur();
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    document.body.dispatchEvent(space);
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.body.dispatchEvent(tab);

    return {
      dataset: { ...document.documentElement.dataset },
      coarse: matchMedia('(pointer: coarse)').matches,
      touchAction: canvas === null ? 'no canvas' : getComputedStyle(canvas).touchAction,
      scrollHeight: scroller.scrollHeight,
      viewport: innerHeight,
      scrolled,
      overflow: getComputedStyle(document.body).overflowY,
      enterTaken: enter.defaultPrevented,
      spaceTaken: space.defaultPrevented,
      tabTaken: tab.defaultPrevented,
      navWidth: document.querySelector('.site-nav')!.getBoundingClientRect().right,
      modeAfterKeys: document.documentElement.dataset.heroMode,
    };
  });
  // The wheel over the hero is the document's while the loop plays by itself.
  await page.mouse.move(195, 400);
  await page.mouse.wheel(0, 200);
  await page
    .waitForFunction(() => document.scrollingElement!.scrollTop > 0, undefined, { timeout: 5000 })
    .catch(() => undefined);
  const wheeled = await page.evaluate(() => document.scrollingElement!.scrollTop);
  await page.screenshot({ path: join(out, 'phone-3-scrolled.png') });
  report[engine]!.phone = { ...found, wheeled, problems };
  check(
    found.scrollHeight > found.viewport && found.scrolled > 0,
    `the page is taller than the screen and scrolls (${found.scrollHeight} of ${found.viewport} px)`,
  );
  check(wheeled > 0, `a wheel over the playing hero scrolls the page (${wheeled} px)`);
  check(
    !found.coarse || found.touchAction === 'pan-y',
    `a finger's vertical drag is the page's (touch-action ${found.touchAction}, coarse pointer ${found.coarse})`,
  );
  check(
    !found.enterTaken && !found.spaceTaken && !found.tabTaken,
    'Enter on a link, the space bar and Tab are left to the page',
  );
  check(found.navWidth <= 390, `the links fit the screen (right edge at ${found.navWidth.toFixed(0)} px)`);
  check(
    found.dataset.heroState === 'ready' || found.dataset.heroState === 'still',
    `the phone gets the live page or the still (${found.dataset.heroState}, tier ${found.dataset.heroTier})`,
  );
  check(problems.length === 0, `it logs nothing${problems.map((p) => `\n       ${p}`).join('')}`);
  await context.close();
}

/**
 * Real pointer and key events. A click takes the page from the loop, a click in the essay puts a caret there that
 * typing goes to, a gutter can be pulled, the wheel then dives, and none of it moves the document or leaves it.
 */
async function input(browser: Browser, out: string): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const problems = watch(page);
  const navigations: string[] = [];
  await page.goto(address());
  await settled(page);
  page.on('framenavigated', (frame) => navigations.push(frame.url()));
  const frames = (count: number) =>
    page.evaluate(async (wanted) => {
      for (let frame = 0; frame < wanted; frame++) await new Promise(requestAnimationFrame);
    }, count);
  const dataset = (name: string, value: string) =>
    page
      .waitForFunction(([key, wanted]) => document.documentElement.dataset[key!] === wanted, [name, value] as const, {
        timeout: 5000,
      })
      .then(
        () => true,
        () => false,
      );
  await dataset('heroMode', 'attract');
  await page.mouse.click(900, 300);
  const taken = await dataset('heroMode', 'play');
  // The camera pulls back to the whole spread, where the essay's first column is under this point.
  await frames(200);
  await page.mouse.click(300, 560);
  const caret = await dataset('heroCaret', '0');
  await page.keyboard.type('Typed live. ');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('ArrowLeft');
  await frames(90);
  await page.screenshot({ path: join(out, 'input-1-typed.png') });
  const afterTyping = await page.evaluate(() => document.scrollingElement!.scrollTop);
  // The gutter between the first two columns, pressed and pulled wide with the mouse: three columns become two.
  await page.mouse.move(432, 560);
  await page.mouse.down();
  await page.mouse.move(640, 570, { steps: 30 });
  await frames(30);
  const columns = await page.evaluate(() => document.querySelector('.hero-readout')?.textContent ?? '');
  await page.screenshot({ path: join(out, 'input-2-dragging.png') });
  await page.mouse.up();
  await frames(120);
  await page.mouse.wheel(0, 400);
  await frames(60);
  const afterWheel = await page.evaluate(() => document.scrollingElement!.scrollTop);
  await page.screenshot({ path: join(out, 'input-3-wheel.png') });
  await page.keyboard.press('Escape');
  const found = await page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>('[data-copy]')!;

    return { command: button.dataset.copy, href: document.querySelector('.site-cta')?.getAttribute('href') };
  });
  report[engine]!.input = { taken, caret, columns, afterTyping, afterWheel, navigations, ...found, problems };
  check(taken, 'a click on the page takes it from the loop');
  check(caret, 'a click in the essay puts a caret there');
  check(afterTyping === 0, `typing at the caret, the space bar included, does not scroll the page (${afterTyping} px)`);
  check(/· 2 columns ·/.test(columns), `a gutter pulled with the mouse resets the essay in two columns (${columns})`);
  check(afterWheel === 0, `once taken, the wheel dives and the page stays put (${afterWheel} px)`);
  check(navigations.length === 0, `no key or click leaves the page (${navigations.join(', ')})`);
  check(
    found.command === 'npm install @pmndrs/glyph' && found.href === '/docs/',
    'the install command and the docs link are in the document',
  );
  check(problems.length === 0, `real input logs nothing${problems.map((p) => `\n       ${p}`).join('')}`);
  await context.close();
}

/**
 * A change of tier rebuilds the canvas. It happens at the loop's cut, on black, and must stay on black: the still
 * of the spread must not come back, and the rebuilt canvas's warm-up frames must not show.
 */
async function tier(browser: Browser, out: string): Promise<void> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  // The probe page times its passes on the GPU and nothing here collects the timings, which three warns about,
  // and WebKit notes the probe's late import of a chunk the document preloaded. Neither is the page's own.
  const logged = watch(page);
  const problems = () =>
    logged.filter((problem) => !/WebGPUTimestampQueryPool|preloaded using link preload/.test(problem));
  await page.goto(`${address()}${engine === 'chromium' ? '&' : '?'}probe&tier=full`);
  await settled(page);
  await page.waitForFunction(() => 'heroProbe' in window);
  // The still's own fade is over.
  await page.evaluate(async () => {
    for (let frame = 0; frame < 60; frame++) await new Promise(requestAnimationFrame);
  });
  const seen = await page.evaluate(async () => {
    type Probe = { heroProbe: { actions: { setTier(tier: string): void } } };
    const cover = document.querySelector<HTMLElement>('.hero-still')!;
    const picture = cover.querySelector('img')!;
    const frames: { state: string; covered: boolean; picture: boolean }[] = [];
    (window as unknown as Probe).heroProbe.actions.setTier('lite');

    for (let frame = 0; frame < 1200; frame++) {
      await new Promise(requestAnimationFrame);
      const phase = document.documentElement.dataset.heroState ?? '';
      frames.push({
        state: phase,
        covered: getComputedStyle(cover).visibility === 'visible' && getComputedStyle(cover).opacity === '1',
        picture: getComputedStyle(picture).visibility === 'visible',
      });

      if (phase === 'ready' && frames.some((entry) => entry.state !== 'ready')) break;
    }

    return {
      rebuilding: frames.filter((entry) => entry.state !== 'ready').length,
      uncovered: frames.filter((entry) => entry.state !== 'ready' && !entry.covered).length,
      pictured: frames.filter((entry) => entry.picture).length,
      tier: document.documentElement.dataset.heroTier,
      settled: frames.at(-1)?.state,
    };
  });
  await page.screenshot({ path: join(out, 'tier-rebuilt.png') });
  report[engine]!.tier = { ...seen, problems: problems() };
  check(
    seen.rebuilding > 0 && seen.settled === 'ready',
    `a change of tier rebuilds the canvas and comes back (${seen.rebuilding} frames)`,
  );
  check(seen.uncovered === 0, `the rebuild is covered in every frame (${seen.uncovered} were not)`);
  check(seen.pictured === 0, `and the cover is black, not the still of the spread (${seen.pictured} frames showed it)`);
  check(
    problems().length === 0,
    `it logs nothing else${problems()
      .map((p) => `\n       ${p}`)
      .join('')}`,
  );
  await context.close();
}

const server = await serve();

try {
  for (const name of values.engines.split(',').map((entry) => entry.trim())) {
    if (name !== 'chromium' && name !== 'webkit')
      throw new Error(`--engines names ${name}; the engines are chromium and webkit`);

    engine = name;
    report[engine] = {};
    const out = join(values.out, engine);
    await mkdir(out, { recursive: true });
    const browser = await launch(engine);

    try {
      report[engine]!.browser = { version: browser.version() };

      if (wants('load')) await load(browser, out);
      if (wants('nogpu')) await nogpu(browser, out);
      if (wants('still')) await still(browser, out);
      if (wants('phone')) await phone(browser, out);
      if (wants('input')) await input(browser, out);
      if (wants('tier')) await tier(browser, out);
      if (wants('rate')) await rate(browser);
      if (wants('stable')) await stable(browser, out);
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
  await writeFile(
    join(values.out, 'report.json'),
    `${JSON.stringify({ dir: root, failures, report }, undefined, 2)}\n`,
  );
}

console.log(`\nwrote ${values.out}`);

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed:\n${failures.join('\n')}`);
  process.exit(1);
}
