import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium, webkit, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';

/**
 * Shared by the site's browser checks: the preview server, the browsers, and page instrumentation.
 *
 * The checks run in a GPU-enabled Chromium and in Playwright's WebKit, the engine Safari is built on. `SITE_BROWSERS`
 * narrows a run to one of them (`SITE_BROWSERS=webkit`). WebKit must be the revision this Playwright expects, or
 * `SITE_WEBKIT_EXECUTABLE` must name another build's `pw_run.sh`. Playwright's WebKit is not Safari: it shares the
 * engine, not the browser's process model, media policies, extensions or release schedule.
 */
export const SITE = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export interface GpuCounters {
  readonly devices: number;
  readonly destroyed: number;
  readonly contexts: readonly string[];
}

export async function serve(port: number): Promise<() => void> {
  const child = spawn(process.execPath, [resolve(SITE, 'scripts/preview.mts')], {
    cwd: SITE,
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((ready, fail) => {
    child.stdout.once('data', () => ready());
    child.once('error', fail);
    child.once('exit', (code) => fail(new Error(`preview server exited with ${code}; is dist/ built?`)));
  });
  return () => child.kill();
}

export type Engine = 'chromium' | 'webkit';

const isEngine = (name: string): name is Engine => name === 'chromium' || name === 'webkit';

/** The engines a check runs in: both, or the ones `SITE_BROWSERS` lists. */
export function engines(): readonly Engine[] {
  const asked = (process.env['SITE_BROWSERS'] ?? 'chromium,webkit').split(',').map((name) => name.trim());
  const unknown = asked.filter((name) => !isEngine(name));
  if (unknown.length > 0)
    throw new Error(`SITE_BROWSERS names ${unknown.join(', ')}; the engines are chromium and webkit`);
  return asked.filter(isEngine);
}

export function launch(engine: Engine = 'chromium'): Promise<Browser> {
  if (engine === 'webkit') {
    const executablePath = process.env['SITE_WEBKIT_EXECUTABLE'];
    return webkit.launch(executablePath === undefined ? {} : { executablePath });
  }
  return chromium.launch({ args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'] });
}

/**
 * Counts every GPU device the page creates and destroys and every rendering context it creates, from before its
 * first script.
 */
export async function instrument(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const counters = { devices: 0, destroyed: 0, contexts: [] as string[] };
    Object.defineProperty(window, '__glyphGpu', { value: counters });
    const scope = globalThis as {
      GPUAdapter?: { prototype: { requestDevice: (...args: unknown[]) => unknown } };
      GPUDevice?: { prototype: { destroy: (...args: unknown[]) => unknown } };
    };
    const adapter = scope.GPUAdapter;
    if (adapter !== undefined) {
      const requestDevice = adapter.prototype.requestDevice;
      adapter.prototype.requestDevice = function (...args: unknown[]) {
        counters.devices += 1;
        return requestDevice.apply(this, args);
      };
    }
    const device = scope.GPUDevice;
    if (device !== undefined) {
      const destroy = device.prototype.destroy;
      device.prototype.destroy = function (...args: unknown[]) {
        counters.destroyed += 1;
        return destroy.apply(this, args);
      };
    }
    const seen = new WeakSet<object>();
    for (const canvas of [HTMLCanvasElement, OffscreenCanvas]) {
      const getContext = canvas.prototype.getContext as (this: object, type: string, ...rest: unknown[]) => unknown;
      (canvas.prototype as { getContext: unknown }).getContext = function (
        this: object,
        type: string,
        ...rest: unknown[]
      ) {
        const result = getContext.call(this, type, ...rest);
        if (result !== null && !seen.has(this)) {
          seen.add(this);
          counters.contexts.push(type);
        }
        return result;
      };
    }
  });
}

export function watch(page: Page, label: string, options: { readonly warnings?: boolean } = {}): string[] {
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`${label}: console error: ${message.text()}`);
    if (options.warnings === true && message.type() === 'warning') {
      problems.push(`${label}: console warning: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => problems.push(`${label}: uncaught: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`${label}: HTTP ${response.status()} ${response.url()}`);
  });
  page.on('requestfailed', (request) => {
    // A request the page itself gave up on, by navigating away, is not a failure of the site.
    const reason = request.failure()?.errorText ?? '';
    if (!/abort|cancel/i.test(reason)) problems.push(`${label}: request failed: ${request.url()} ${reason}`);
  });
  return problems;
}

export const gpuCounters = (page: Page) =>
  page.evaluate(() => (window as unknown as { __glyphGpu: GpuCounters }).__glyphGpu) as Promise<GpuCounters>;

export const waitForProxyState = (page: Page, selector: string, state: string, timeout = 30_000) =>
  page.waitForFunction(
    ([query, wanted]) => document.querySelector(query!)?.getAttribute('data-glyph-state') === wanted,
    [selector, state] as const,
    { timeout },
  );

/**
 * The share of a proxy's canvas, sampled at 160 × 90, that is brighter than the ground in any channel. The examples
 * draw on `#07080b`, so a drawn scene has text pixels well above 48 and a blank or cleared canvas has none.
 */
export const inkShare = (proxy: Locator) =>
  proxy.evaluate(async (node) => {
    const canvas = node.shadowRoot?.querySelector('canvas');
    if (!canvas || canvas.width === 0 || canvas.height === 0) return 0;
    const bitmap = await createImageBitmap(canvas, { resizeWidth: 160, resizeHeight: 90 });
    const scratch = new OffscreenCanvas(160, 90).getContext('2d')!;
    scratch.drawImage(bitmap, 0, 0);
    const data = scratch.getImageData(0, 0, 160, 90).data;
    let inked = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (Math.max(data[index]!, data[index + 1]!, data[index + 2]!) > 48) inked += 1;
    }
    return inked / (160 * 90);
  });

/** What one proxy showed over a run of animation frames; see `watchFrames`. */
export interface FrameWatch {
  readonly scene: string;
  /** `data-glyph-state` at the end, and how many times it changed. */
  readonly state: string;
  readonly stateChanges: number;
  /** Frames the proxy was given during the run, and every scene one of them was rendered from. */
  readonly frames: number;
  readonly scenes: readonly string[];
  /** Times the canvas's backing size changed. */
  readonly resizes: number;
  /** Samples that differed from the one before. */
  readonly moving: number;
  /** Samples that differed from the one before and matched the one before that: two pictures taking turns. */
  readonly alternations: number;
  /** Samples with no ink after a sample that had some, and samples that were not opaque. */
  readonly blanks: number;
  readonly transparent: number;
}

/**
 * Watches every proxy that has been given a frame, for `frames` animation frames: its state, which scene each
 * frame it was given came from, its canvas size, and the pixels of the canvas itself, read at 48 × 27.
 *
 * A scene may move or stand still, but once live it must be one scene, at one size, and its picture must not take
 * turns with another: a sample that differs from the one before it and matches the one before that is two pictures
 * alternating, which smooth motion never produces (there the sample two back is further away, not nearer).
 */
export const watchFrames = (page: Page, frames = 120) =>
  page.evaluate(async (count) => {
    type Watched = HTMLElement & { frameCount: number; frameScene: string | undefined };
    const [width, height] = [48, 27];
    const scratch = document.createElement('canvas');
    scratch.width = width;
    scratch.height = height;
    const context = scratch.getContext('2d', { willReadFrequently: true })!;
    const watched = [...document.querySelectorAll<Watched>('glyph-proxy')]
      .filter((proxy) => proxy.frameCount > 0)
      .map((proxy) => ({
        proxy,
        canvas: proxy.shadowRoot!.querySelector('canvas')!,
        first: proxy.frameCount,
        state: proxy.getAttribute('data-glyph-state') ?? '',
        size: '',
        scenes: new Set<string>(),
        history: [] as Float32Array[],
        inked: false,
        totals: { stateChanges: 0, resizes: 0, moving: 0, alternations: 0, blanks: 0, transparent: 0 },
      }));
    const distance = (a: Float32Array, b: Float32Array) => {
      let sum = 0;
      for (let index = 0; index < a.length; index += 1) sum += Math.abs(a[index]! - b[index]!);
      return sum / a.length;
    };
    for (let frame = 0; frame < count; frame += 1) {
      await new Promise((next) => requestAnimationFrame(next));
      for (const entry of watched) {
        const { proxy, canvas, totals } = entry;
        const state = proxy.getAttribute('data-glyph-state') ?? '';
        if (state !== entry.state) totals.stateChanges += 1;
        entry.state = state;
        const size = `${canvas.width}x${canvas.height}`;
        if (entry.size !== '' && size !== entry.size) totals.resizes += 1;
        entry.size = size;
        if (proxy.frameScene !== undefined) entry.scenes.add(proxy.frameScene);

        context.clearRect(0, 0, width, height);
        context.drawImage(canvas, 0, 0, width, height);
        const pixels = context.getImageData(0, 0, width, height).data;
        const sample = new Float32Array(width * height);
        let ink = 0;
        let clear = 0;
        for (let index = 0; index < sample.length; index += 1) {
          const [red, green, blue, alpha] = [
            pixels[4 * index]!,
            pixels[4 * index + 1]!,
            pixels[4 * index + 2]!,
            pixels[4 * index + 3]!,
          ];
          sample[index] = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
          if (Math.max(red, green, blue) > 48) ink += 1;
          if (alpha < 255) clear += 1;
        }
        if (clear > 0) totals.transparent += 1;
        if (ink === 0 && entry.inked) totals.blanks += 1;
        if (ink > 0) entry.inked = true;
        const [before, twoBefore] = [entry.history.at(-1), entry.history.at(-2)];
        if (before !== undefined) {
          const step = distance(sample, before);
          if (step > 0.02) totals.moving += 1;
          if (twoBefore !== undefined && step > 0.3 && distance(sample, twoBefore) < step * 0.25) {
            totals.alternations += 1;
          }
        }
        entry.history.push(sample);
        if (entry.history.length > 2) entry.history.shift();
      }
    }
    return watched.map(({ proxy, first, state, scenes, totals }) => ({
      scene: proxy.getAttribute('data-scene') ?? 'default',
      state,
      frames: proxy.frameCount - first,
      scenes: [...scenes],
      ...totals,
    }));
  }, frames) as Promise<FrameWatch[]>;

const ALTERNATION_LIMIT = 3;

/** The ways a watched proxy broke the rule; empty when it showed one steady scene. */
export function frameFaults(
  watched: FrameWatch,
  expected: { readonly live: boolean; readonly arriving?: boolean },
): string[] {
  const faults: string[] = [];
  if (watched.scenes.some((scene) => scene !== watched.scene))
    faults.push(`was given frames of ${watched.scenes.join(', ')}`);
  // A proxy that came into view beside the one being watched may still be on its way to live: two changes at most.
  if (watched.stateChanges > (expected.arriving === true ? 2 : 0)) {
    faults.push(`changed state ${watched.stateChanges} time(s), ending ${watched.state}`);
  }
  if (watched.resizes > 0) faults.push(`its canvas was resized ${watched.resizes} time(s)`);
  // One sample unlike both its neighbours is a flash a scene may draw, such as a strike and its recoil. Two
  // pictures taking turns do it on most frames.
  if (watched.alternations >= ALTERNATION_LIMIT) {
    faults.push(`two pictures took turns on ${watched.alternations} frame(s)`);
  }
  if (watched.blanks > 0) faults.push(`${watched.blanks} blank frame(s)`);
  if (watched.transparent > 0) faults.push(`${watched.transparent} frame(s) were not opaque`);
  if (expected.live && watched.frames === 0) faults.push('was given no frame while live');
  if (!expected.live && watched.frames > 0) faults.push(`was given ${watched.frames} frame(s) without a lease`);
  if (!expected.live && watched.moving > 0) faults.push(`a held frame changed on ${watched.moving} sample(s)`);
  return faults;
}

/** What a page's own canvas showed over a run of animation frames; see `watchCanvas`. */
export interface CanvasWatch {
  /** Times the canvas's backing size changed. */
  readonly resizes: number;
  /** Samples that differed from the one before. */
  readonly moving: number;
  /** Samples that differed from the one before and matched the one before that: two pictures taking turns. */
  readonly alternations: number;
  /** Samples with no ink after a sample that had some. */
  readonly blanks: number;
}

/**
 * `watchFrames` for a page that draws to its own canvas, as the landing page does: the same samples and the same
 * rule for two pictures taking turns, read from the first canvas matching `selector`.
 */
export const watchCanvas = (page: Page, selector: string, frames = 240) =>
  page.evaluate(
    async ([query, count]) => {
      const canvas = document.querySelector<HTMLCanvasElement>(query)!;
      const [width, height] = [48, 27];
      const scratch = document.createElement('canvas');
      scratch.width = width;
      scratch.height = height;
      const context = scratch.getContext('2d', { willReadFrequently: true })!;
      const totals = { resizes: 0, moving: 0, alternations: 0, blanks: 0 };
      const history: Float32Array[] = [];
      let size = '';
      let inked = false;
      const distance = (a: Float32Array, b: Float32Array) => {
        let sum = 0;
        for (let index = 0; index < a.length; index += 1) sum += Math.abs(a[index]! - b[index]!);
        return sum / a.length;
      };
      for (let frame = 0; frame < count; frame += 1) {
        await new Promise((next) => requestAnimationFrame(next));
        const now = `${canvas.width}x${canvas.height}`;
        if (size !== '' && now !== size) totals.resizes += 1;
        size = now;
        context.clearRect(0, 0, width, height);
        context.drawImage(canvas, 0, 0, width, height);
        const pixels = context.getImageData(0, 0, width, height).data;
        const sample = new Float32Array(width * height);
        let ink = 0;
        for (let index = 0; index < sample.length; index += 1) {
          const [red, green, blue] = [pixels[4 * index]!, pixels[4 * index + 1]!, pixels[4 * index + 2]!];
          sample[index] = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
          if (Math.max(red, green, blue) > 48) ink += 1;
        }
        if (ink === 0 && inked) totals.blanks += 1;
        if (ink > 0) inked = true;
        const [before, twoBefore] = [history.at(-1), history.at(-2)];
        if (before !== undefined) {
          const step = distance(sample, before);
          if (step > 0.02) totals.moving += 1;
          if (twoBefore !== undefined && step > 0.3 && distance(sample, twoBefore) < step * 0.25) {
            totals.alternations += 1;
          }
        }
        history.push(sample);
        if (history.length > 2) history.shift();
      }
      return totals;
    },
    [selector, frames] as const,
  ) as Promise<CanvasWatch>;
