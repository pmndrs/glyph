/* @workflow { "name": "benchmark:shape-cost", "summary": "Time whole frames of many vector shapes in one ShapeGroup (still, panned, one moved, all moved, zoomed in) beside the same fills as triangulated Three meshes.", "requirements": "Built Glyph and project Chromium with WebGPU and WebGL2. Optional --shapes=<n> (default 10000), --samples=<n> (default 60), --backend=webgpu|webgl.", "writes": "Nothing." } */
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

import { launchProjectChromium } from './support/project-chromium.mts';

const option = (name: string) => process.argv.find((argument) => argument.startsWith(`--${name}=`))?.split('=')[1];
const server = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  logLevel: 'error',
  optimizeDeps: { entries: ['shape-cost.html'] },
  server: { host: '127.0.0.1', port: 0 },
});
try {
  await server.listen();
  const address = server.httpServer?.address();
  if (address === undefined || address === null || typeof address === 'string') throw new Error('missing Vite address');
  const browser = await launchProjectChromium({
    headless: true,
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
  });
  try {
    for (const backend of [option('backend') ?? ['webgpu', 'webgl']].flat()) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const query = new URLSearchParams({ backend });
      for (const name of ['shapes', 'samples', 'only']) if (option(name) !== undefined) query.set(name, option(name)!);
      await page.goto(`http://127.0.0.1:${address.port}/shape-cost.html?${query}`);
      const result = await page.waitForFunction(() => (window as { shapeCost?: unknown }).shapeCost, undefined, {
        timeout: 180_000,
      });
      const report = (await result.jsonValue()) as { failed?: string };
      if (report.failed !== undefined) throw new Error(report.failed);
      const round = (_: string, value: unknown) => (typeof value === 'number' ? Math.round(value * 100) / 100 : value);
      for (const [name, cells] of Object.entries(report)) console.log(backend, name, JSON.stringify(cells, round));
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
