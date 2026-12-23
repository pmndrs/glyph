/* @workflow { "name": "benchmark:flat-draw", "summary": "Compare what Three (WebGPU and WebGL2) and TypeGPU draw from the flat engine and from the retained one, step by step, for bitmap, MTSDF and Slug.", "requirements": "Built Glyph runtime, the baked showcase fixtures, a shaper module built with the flat feature, and project Chromium with WebGPU and WebGL2.", "writes": "No repository files." } */
/* usage: run-flat-draw.mts <text-shaper.wasm built with the flat feature> [another one, also with it, for the retained engine] */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

import { launchProjectChromium } from './support/project-chromium.mts';

const [path, retainedPath] = process.argv.slice(2);
if (path === undefined) throw new Error('name the shaper module that has the flat engine');
const shaper = readFileSync(path);
const retainedShaper = retainedPath === undefined ? undefined : readFileSync(retainedPath);

interface Result {
  backend: string;
  published: number;
  steps: {
    scene: string;
    glyphInfo: boolean;
    step: number;
    litPixels: number;
    differentPixels: number;
    largest: number;
  }[];
}
let different = 0;
const server = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  logLevel: 'warn',
  server: { host: '127.0.0.1', port: 0 },
});
let browser: Awaited<ReturnType<typeof launchProjectChromium>> | undefined;
try {
  await server.listen();
  const address = server.httpServer?.address();
  if (address === null || address === undefined || typeof address === 'string') throw new Error('Vite has no address');
  browser = await launchProjectChromium({
    headless: true,
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
  });
  for (const raster of ['bitmap', 'mtsdf', 'slug']) {
    for (const backend of ['webgpu', 'webgl2', 'typegpu']) {
      // The pages share one context, and so the frames that the first keeps for the second.
      const context = await browser.newContext();
      const prove = async (module: Buffer, reference: string): Promise<Result> => {
        const page = await context.newPage();
        await page.route('**/text-shaper.wasm*', (route) =>
          route.fulfill({ body: module, contentType: 'application/wasm' }),
        );
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        const crashed = new Promise<never>((_resolve, reject) => {
          page.on('crash', () => reject(new Error('the page crashed')));
        });
        crashed.catch(() => {});
        page.on('console', (message) => {
          if (message.type() === 'error') errors.push(message.text());
        });
        const query = `raster=${raster}&backend=${backend}${reference}`;
        await page.goto(`http://127.0.0.1:${String(address.port)}/flat-draw.html?${query}`);
        const proven = page
          .waitForFunction(() => 'flatDrawReady' in window)
          .then(() => page.evaluate(() => (window as unknown as { flatDrawReady: Promise<never> }).flatDrawReady));
        const result: Result = await Promise.race([proven, crashed]).catch((error: unknown) => {
          throw new Error(`${raster} on ${backend}: ${String(error)} ${errors.join(' | ')}`);
        });
        if (errors.length > 0) throw new Error(`${raster} on ${backend}: ${errors.join(' | ')}`);
        if (result.backend !== backend) throw new Error(`requested ${backend}, rendered ${result.backend}`);
        await page.close();
        return result;
      };
      if (retainedShaper !== undefined) await prove(retainedShaper, '&reference=save');
      const result = await prove(shaper, retainedShaper === undefined ? '' : '&reference=load');
      if (result.published < result.steps.length) throw new Error('the flat engine was not asked for every step');
      // The engines measure a glyph's place from different origins, so the sum the shader makes can differ in its last
      // bit. That moves a glyph by up to 1/16384 pixel and a few pixels of its edge by one step of 255.
      const rounded = (step: { litPixels: number; differentPixels: number; largest: number }) =>
        step.largest <= 1 && step.differentPixels * 500 <= step.litPixels;
      const wrong = result.steps.filter((step) => step.differentPixels !== 0 && !rounded(step));
      const equal = result.steps.filter((step) => step.differentPixels === 0).length;
      different += wrong.length;
      process.stdout.write(
        `${raster} on ${backend}: ${String(result.steps.length)} frames, ${String(equal)} equal, ` +
          `${String(result.steps.length - equal - wrong.length)} equal but for rounding, ${String(wrong.length)} differ\n`,
      );
      for (const step of wrong) process.stdout.write(`  ${JSON.stringify(step)}\n`);
      if (!result.steps.some((step) => step.litPixels > 1_000)) throw new Error('the proof drew nothing to compare');
      await context.close();
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
if (different !== 0) throw new Error(`${String(different)} frames differ`);
