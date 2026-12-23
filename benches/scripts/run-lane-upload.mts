/* @workflow { "name": "benchmark:lane-upload", "summary": "Verify that a record lane kept in an array texture draws like Three's storage texture on WebGL2 and uploads only the edited layers.", "requirements": "Project Chromium with WebGPU and WebGL2.", "writes": "No repository files." } */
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
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(`http://127.0.0.1:${String(address.port)}/lane-upload.html`);
  const results = (await page
    .waitForFunction(() => 'laneUploadReady' in window)
    .then(() => page.evaluate(() => (window as unknown as { laneUploadReady: Promise<never> }).laneUploadReady))
    .catch((error: unknown) => {
      throw new Error(`${String(error)} ${errors.join(' | ')}`);
    })) as {
    layout: string;
    backend: string;
    laneBytes: number;
    editBytes?: number;
    litPixels: number;
    differentPixels: number;
    editedPixels: number;
  }[];
  for (const result of results) process.stdout.write(`${JSON.stringify(result)}\n`);
  if (errors.length > 0) throw new Error(errors.join(' | '));
  const [storage, layers, buffers] = results;
  if (layers!.backend !== 'webgl2' || buffers!.backend !== 'webgpu') throw new Error('a requested backend is missing');
  if (results.some(({ litPixels, editedPixels }) => litPixels < 100 || editedPixels === 0)) {
    throw new Error('the proof drew nothing to compare');
  }
  if (results.some(({ differentPixels }) => differentPixels !== 0)) throw new Error('a layout draws something else');
  if (layers!.editBytes! * 8 > storage!.editBytes!)
    throw new Error('the array texture uploads more than its edited layers');
} finally {
  await browser?.close();
  await server.close();
}
