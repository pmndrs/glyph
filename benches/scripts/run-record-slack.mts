/* @workflow { "name": "benchmark:record-slack", "summary": "Verify that zero records between a draw's glyph records draw nothing, for bitmap, MTSDF and Slug on WebGPU and WebGL2.", "requirements": "Built Glyph runtime, the baked Inter fixtures, and project Chromium with WebGPU and WebGL2.", "writes": "No repository files." } */
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

import { launchProjectChromium } from './support/project-chromium.mts';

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
    for (const backend of ['webgpu', 'webgl2']) {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      await page.goto(`http://127.0.0.1:${String(address.port)}/record-slack.html?raster=${raster}&backend=${backend}`);
      const result = (await page
        .waitForFunction(() => 'recordSlackReady' in window)
        .then(() => page.evaluate(() => (window as unknown as { recordSlackReady: Promise<never> }).recordSlackReady))
        .catch((error: unknown) => {
          throw new Error(`${raster} on ${backend}: ${String(error)} ${errors.join(' | ')}`);
        })) as { backend: string; litPixels: number; differentPixels: number; controlPixels: number };
      process.stdout.write(`${raster} ${JSON.stringify(result)}\n`);
      if (errors.length > 0) throw new Error(`${raster} on ${backend}: ${errors.join(' | ')}`);
      if (result.backend !== backend) throw new Error(`requested ${backend}, rendered ${result.backend}`);
      if (result.litPixels < 100 || result.controlPixels === 0) throw new Error('the proof drew nothing to compare');
      if (result.differentPixels !== 0) throw new Error(`${raster} on ${backend}: slack is visible`);
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
