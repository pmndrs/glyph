/* @workflow { "name": "benchmark:shapes", "summary": "Compare filled, stroked and dashed shapes with the browser's Canvas 2D pixel by pixel in every integration, and prove their batching, culling, trimming, atlas reuse and shadows.", "requirements": "Built Glyph and project Chromium with WebGPU and WebGL2. Optional --renderer=three|three-typegpu|typegpu|pixi3d draws with that one alone. Optional --screenshot=<path prefix> saves both pictures of every case.", "writes": "Optional external screenshots; no tracked artifacts." } */
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

import type { ShapeProofReport } from '../src/shape-proof-contract.ts';
import { launchProjectChromium } from './support/project-chromium.mts';

const MAX_INK_ERROR = 0.008;

const screenshot = process.argv.find((argument) => argument.startsWith('--screenshot='))?.slice(13);
/** Extra page options, such as `&seeds=500` or `&match=random 6 `. */
const query = process.argv.find((argument) => argument.startsWith('--query='))?.slice(8) ?? '';
const RENDERERS = [
  { name: 'three', backends: ['webgpu', 'webgl'] },
  { name: 'three-typegpu', backends: ['webgpu', 'webgl'] },
  // It draws in a WebGPU pass, which WebGL2 has none of.
  { name: 'typegpu', backends: ['webgpu'] },
  { name: 'pixi3d', backends: ['webgpu', 'webgl'] },
] as const;
const only = process.argv.find((argument) => argument.startsWith('--renderer='))?.slice(11);
const runs = RENDERERS.filter(({ name }) => only === undefined || name === only).flatMap(({ name, backends }) =>
  backends.map((backend) => ({ renderer: name, backend })),
);
if (runs.length === 0) throw new Error(`--renderer takes one of ${RENDERERS.map(({ name }) => name).join(', ')}`);
const server = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  logLevel: 'error',
  optimizeDeps: { entries: ['shapes.html'] },
  server: { host: '127.0.0.1', port: 0 },
});
let failures = 0;
try {
  await server.listen();
  const address = server.httpServer?.address();
  if (address === undefined || address === null || typeof address === 'string') throw new Error('missing Vite address');
  const browser = await launchProjectChromium({
    headless: true,
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
  });
  try {
    for (const { renderer, backend } of runs) {
      const label = `${renderer} ${backend}`;
      const page = await browser.newPage({ viewport: { width: 1640, height: 1500 } });
      const messages: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error' || message.type() === 'warning') messages.push(message.text());
        else if (message.type() === 'info') console.log(`     ${label} ${message.text()}`);
      });
      page.on('pageerror', (error) => messages.push(error.message));
      const show = `${screenshot === undefined ? '' : '&show=1'}${query}`;
      await page.goto(`http://127.0.0.1:${address.port}/shapes.html?renderer=${renderer}&backend=${backend}${show}`);
      const report = (await (
        await page.waitForFunction(() => (window as { shapeProof?: unknown }).shapeProof, undefined, {
          timeout: 60_000,
        })
      ).jsonValue()) as ShapeProofReport | { readonly failed: string };
      if (screenshot !== undefined)
        await page.screenshot({ path: `${screenshot}-${renderer}-${backend}.png`, fullPage: true });
      if ('failed' in report) {
        failures += 1;
        console.error(`${label}: ${report.failed}`);
      } else {
        for (const entry of [...report.cases, report.svg]) {
          const passed = entry.wrong <= entry.allowed && Math.abs(entry.inkError) <= MAX_INK_ERROR;
          if (!passed) failures += 1;
          const ink = `${(entry.inkError * 100).toFixed(2)}%`;
          console.log(
            `${passed ? 'ok  ' : 'FAIL'} ${label} ${entry.name}: worst ${entry.worst}, wrong ${entry.wrong}, ink ${ink}`,
          );
        }
        for (const { name, wrong, worst, allowed } of report.gradients) {
          if (wrong > allowed) failures += 1;
          console.log(`${wrong > allowed ? 'FAIL' : 'ok  '} ${label} ${name}: wrong ${wrong}, worst ${worst}`);
        }
        for (const [name, passed] of Object.entries(report.behaviour)) {
          if (!passed) failures += 1;
          console.log(`${passed ? 'ok  ' : 'FAIL'} ${label} ${name}`);
        }
        messages.push(...report.errors);
      }
      for (const message of new Set(messages)) {
        failures += 1;
        console.error(`${label} reported: ${message.slice(0, 1200)}`);
      }
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
if (failures > 0) throw new Error(`${failures} shape checks failed`);
