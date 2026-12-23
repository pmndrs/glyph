/* @workflow { "name": "benchmark:color-cost", "summary": "Time color glyphs of 8 and 30 layers drawn in one fragment shader beside the same quads showing a cached texture, with shader compile time, and compare the picture with Canvas 2D.", "requirements": "Built Glyph and project Chromium with WebGPU and WebGL2. Optional --samples=<n> (default 15), --backend=webgpu|webgl, --only=pictures, --page=rules|text|code|layers|tables|first|motion|emoji|real|axis, --font=<path of a flat color font, for code, emoji and real>, --points=<hexadecimal code points, for real>, --renderer=three|typegpu|pixi3d for text, emoji and real, --screenshot=<path prefix>, --all to print the cases that pass too.", "writes": "A PNG per backend, only with --screenshot." } */
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

import { launchProjectChromium } from './support/project-chromium.mts';

const option = (name: string) => process.argv.find((argument) => argument.startsWith(`--${name}=`))?.split('=')[1];
const server = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  logLevel: 'error',
  optimizeDeps: {
    entries: [
      'color-cost.html',
      'color-rules.html',
      'color-text.html',
      'color-code.html',
      'color-layers.html',
      'color-tables.html',
      'color-first.html',
      'color-motion.html',
      'color-emoji.html',
      'color-real.html',
      'color-axis.html',
    ],
  },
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
      page.on('console', (message) => {
        if (message.type() === 'info') console.error(backend, message.text());
        if (message.type() === 'error' || message.type() === 'warning')
          console.error(backend, message.text().slice(0, 2000));
      });
      const broken = new Promise<never>((_, reject) => {
        page.on('pageerror', reject);
        page.on('response', (response) => {
          if (response.status() >= 500) reject(new Error(`${response.url()} answered ${response.status()}`));
        });
      });
      const query = new URLSearchParams({ backend });
      const font = option('font');
      if (font !== undefined) query.set('font', '1');
      if (font !== undefined) await page.route('**/local-font', (route) => route.fulfill({ path: font }));
      for (const name of ['samples', 'only', 'sizes', 'counts', 'glyphs', 'points', 'shaders', 'renderer'])
        if (option(name) !== undefined) query.set(name, option(name)!);
      await page.goto(`http://127.0.0.1:${address.port}/color-${option('page') ?? 'cost'}.html?${query}`);
      const finished = page.waitForFunction(() => (window as { colorCost?: unknown }).colorCost, undefined, {
        timeout: 400_000,
      });
      const result = await Promise.race([finished, broken]);
      const report = (await result.jsonValue()) as { failed?: string };
      if (report.failed !== undefined) throw new Error(report.failed);
      const round = (_: string, value: unknown) =>
        typeof value === 'number' ? Math.round(value * 1000) / 1000 : value;
      const failed = Object.values(report).filter((cells) => (cells as { passes?: boolean }).passes === false).length;
      if (option('page') !== undefined) console.log(backend, `${failed} of ${Object.keys(report).length} cases differ`);
      for (const [name, cells] of Object.entries(report))
        if (process.argv.includes('--all') || (cells as { passes?: boolean }).passes !== true)
          console.log(backend, name, JSON.stringify(cells, round));
      const prefix = option('screenshot');
      if (prefix !== undefined) await page.locator('#pictures').screenshot({ path: `${prefix}-${backend}.png` });
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
