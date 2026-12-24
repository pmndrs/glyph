import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, relative, sep } from 'node:path';
import type { Browser } from 'playwright';
import { build, type Rolldown } from 'vite';

/** The modules and Wasm of `dist` that only baking needs. */
const bakerFile =
  /^(?:runtime-bake(?:-worker)?\.js|runtime-bakers\/|bakers\/|node\/|font-baker\/(?!contract\.js)|generated\/.*-baker-|internal\/(?:serial-worker-host|raster-bake|font-bake)|.*-baker\.wasm)/u;

const load = (source: string) =>
  `glyph.fontFace('${source}', { format: bitmap({ strikes: [16] }) }).load().then(() => 'ok', String)`;
/** The apps, and the workers and baker Wasm that each may load. */
const apps = {
  'import-only': { done: "glyph.init().then(() => 'ok', String)", workers: [], wasm: [] },
  'baked-font': { done: load('/Inter.font.glb'), workers: [], wasm: [] },
  'bitmap-bake': {
    done: load('/Inter-Regular.ttf'),
    workers: ['runtime-bake-worker.js'],
    wasm: ['bitmap-baker.wasm', 'font-baker.wasm'],
  },
};
const contentTypes: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
};

/**
 * Proves that an app which bakes nothing loads no baker, no worker of one and no Wasm of one, and that an app which bakes
 * loads those of its format alone: as plain modules and as a Vite production build. `consumer` holds the installed
 * package and the two fonts.
 */
export async function assertBakersLoadOnDemand(browser: Browser, consumer: string): Promise<void> {
  const dist = join(consumer, 'node_modules/@pmndrs/glyph/dist');
  const root = join(consumer, 'on-demand');
  await mkdir(root);
  const imports = { '@pmndrs/glyph': '/node_modules/@pmndrs/glyph/dist/index.js' };
  const head = `<!doctype html><link rel="icon" href="data:," /><script type="importmap">${JSON.stringify({ imports })}</script>`;
  await Promise.all(
    Object.entries(apps).flatMap(([name, { done }]) => [
      writeFile(join(root, `${name}.html`), `${head}<script type="module" src="./${name}.js"></script>\n`),
      writeFile(
        join(root, `${name}.js`),
        `import { glyph, bitmap } from '@pmndrs/glyph'\nglobalThis.bitmap = bitmap\nglobalThis.done = ${done}\n`,
      ),
    ]),
  );
  const names = Object.keys(apps) as (keyof typeof apps)[];
  const output = (await build({
    root,
    base: './',
    configFile: false,
    logLevel: 'warn',
    resolve: { preserveSymlinks: true },
    build: { outDir: 'built', rolldownOptions: { input: names.map((name) => join(root, `${name}.html`)) } },
  })) as Rolldown.RolldownOutput;
  // A bundler may put a baker into any chunk, so a chunk stands for the modules it has code of.
  const built = new Map(
    output.output.map((file) => [
      file.fileName,
      file.type === 'chunk'
        ? Object.entries(file.modules).flatMap(([id, { code }]) => (code ? [relative(dist, id)] : []))
        : [file.fileName.replace(/^assets\//u, '').replace(/-[\w-]{8}(\.\w+)$/u, '$1')],
    ]),
  );

  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    const file = createReadStream(join(consumer, pathname));
    file.once('error', () => response.writeHead(404).end());
    file.once('open', () => {
      response.writeHead(200, { 'content-type': contentTypes[extname(pathname)] ?? 'application/octet-stream' });
      file.pipe(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;

  /** The files of `dist` a request brings. */
  const filesOf = (url: string): string[] => {
    const path = join(consumer, new URL(url).pathname);
    const files = built.get(relative(join(root, 'built'), path)) ?? [relative(dist, path)];
    return files.map((file) => file.split(sep).join('/')).filter((file) => !file.startsWith('../'));
  };
  const prove = async (directory: string, name: keyof typeof apps) => {
    const context = await browser.newContext();
    const requested = new Set<string>();
    const workers: string[] = [];
    context.on('request', (request) => filesOf(request.url()).forEach((file) => requested.add(file)));
    const page = await context.newPage();
    page.on('worker', (worker) => {
      // One from elsewhere, such as a blob, counts by its address.
      const files = filesOf(worker.url());
      workers.push(...(files.length === 0 ? [worker.url()] : files));
    });
    await page.goto(`${origin}/on-demand/${directory}${name}.html`);
    await page.waitForFunction(() => 'done' in globalThis);
    const result = await page.evaluate(() => (globalThis as unknown as { done: Promise<string> }).done);
    await page.waitForLoadState('networkidle');
    await context.close();

    const app = `${name} as ${directory === '' ? 'plain modules' : 'a production build'}`;
    const expected = apps[name];
    const loaded = [...requested].filter((file) => bakerFile.test(file)).sort();
    assert.equal(result, 'ok', app);
    assert.ok(requested.has('loader.js'), `${app}: requests were not recognised`);
    assert.deepEqual(workers, expected.workers, `${app} starts other workers`);
    if (expected.workers.length === 0) assert.deepEqual(loaded, [], `${app} loads files of a baker`);
    else assert.ok(loaded.includes('runtime-bake.js'), `${app}: baker modules were not recognised`);
    assert.deepEqual(
      loaded.filter((file) => file.endsWith('.wasm')),
      expected.wasm,
      `${app} loads other baker Wasm`,
    );
  };
  try {
    await Promise.all(['', 'built/'].flatMap((directory) => names.map((name) => prove(directory, name))));
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
