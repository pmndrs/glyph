import { createReadStream } from 'node:fs';
import { copyFile, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { Browser } from 'playwright';
import { build, createServer } from 'vite';

const workers = ['runtime-bake-worker', 'bitmap-worker', 'msdf-worker', 'slug-worker'] as const;

const contentTypes: Readonly<Record<string, string>> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
};

/**
 * Bakes in all four workers of an installed package: from Vite's dev server, from a production build of Vite, and as
 * plain modules without a bundler. `consumer` holds the package in `node_modules`.
 */
export async function checkPackedWorkers(browser: Browser, consumer: string): Promise<void> {
  const packageUrl = '/node_modules/@pmndrs/glyph/dist';
  const importMap = JSON.stringify({ imports: { '@pmndrs/glyph': `${packageUrl}/index.js` } });
  const html = (head: string) =>
    `<!doctype html><link rel="icon" href="data:," />${head}<script type="module" src="./workers.js"></script>\n`;
  const font = fileURLToPath(new URL('../../fixtures/fonts/fredoka-issue-216/Fredoka-Regular.ttf', import.meta.url));
  await Promise.all([
    copyFile(font, join(consumer, 'workers.ttf')),
    writeFile(join(consumer, 'workers.html'), html('')),
    writeFile(join(consumer, 'plain.html'), html(`<script type="importmap">${importMap}</script>`)),
    // The font's worker bakes the first format of a source with it, and a format asked for later has its own worker.
    writeFile(
      join(consumer, 'workers.js'),
      `import { bitmap, glyph, msdf, slug } from '@pmndrs/glyph'
const formats = [msdf, bitmap({ strikes: [16] }), slug]
const bake = async (name, formats) => {
  for (const format of formats) {
    await glyph.fontFace('/workers.ttf?' + name, { format }).load()
  }
}
globalThis.baked = bake('msdf', formats)
  .then(() => bake('slug', formats.toReversed()))
  .then(() => 'baked', (error) => String(error?.stack ?? error))
`,
    ),
  ]);

  const dev = await createServer({
    root: consumer,
    configFile: false,
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0 },
  });
  try {
    await dev.listen();
    await check('dev server', `${origin(dev.httpServer?.address())}/workers.html`);
  } finally {
    await dev.close();
  }

  await build({
    root: consumer,
    configFile: false,
    logLevel: 'error',
    build: { outDir: 'built', rolldownOptions: { input: join(consumer, 'workers.html') } },
  });
  await checkStatic('build', join(consumer, 'built'), 'workers.html');
  await checkStatic('plain modules', consumer, 'plain.html');

  async function checkStatic(name: string, root: string, file: string): Promise<void> {
    const server = createHttpServer((request, response) => {
      const path = normalize(decodeURIComponent(new URL(request.url!, 'http://localhost').pathname));
      const source = path.endsWith('.ttf') ? font : join(root, path);
      const stream = createReadStream(source);
      stream.once('open', () => {
        response.writeHead(200, { 'content-type': contentTypes[extname(source)] ?? 'application/octet-stream' });
        stream.pipe(response);
      });
      stream.once('error', () => response.writeHead(404).end());
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await check(name, `${origin(server.address())}/${file}`);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }

  async function check(name: string, url: string): Promise<void> {
    const page = await browser.newPage();
    const errors: string[] = [];
    const started = new Set<string>();
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('worker', (worker) => started.add(worker.url()));
    page.on('response', (response) => {
      // A loader first looks for a baked file beside the source, which is not there.
      if (response.status() >= 400 && !response.url().includes('.font.glb'))
        errors.push(`HTTP ${String(response.status())} ${response.url()}`);
    });
    try {
      await page.goto(url);
      await page.waitForFunction(() => 'baked' in globalThis);
      const baked = page.evaluate(() => (globalThis as typeof globalThis & { baked: Promise<string> }).baked);
      const result = await Promise.race([baked, setTimeout(120_000, 'no answer after two minutes', { ref: false })]);
      const missing = workers.filter((worker) => ![...started].some((own) => own.includes(worker)));
      if (result !== 'baked' || errors.length > 0 || missing.length > 0) {
        throw new Error(
          `${name}: ${[result, ...errors, ...missing.map((worker) => `${worker} never ran`)].join('\n')}`,
        );
      }
      console.log(`Workers from ${name}: ${workers.join(', ')}`);
    } finally {
      await page.close();
    }
  }
}

function origin(address: AddressInfo | string | null | undefined): string {
  if (typeof address !== 'object' || address === null) throw new Error('the server did not open a TCP port');
  return `http://127.0.0.1:${String(address.port)}`;
}
