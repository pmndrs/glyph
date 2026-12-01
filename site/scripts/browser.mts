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
