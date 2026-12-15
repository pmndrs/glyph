/* @workflow { "name": "benchmark:three-shader-parity", "summary": "Render the same texts through Three with Glyph's TSL shaders and with its TypeGPU shaders, on WebGPU and on WebGL2, and compare their pixels.", "requirements": "Playwright Chromium with WebGPU and the baked rendering fixtures. --backend=webgpu|webgl2 selects one backend; --scenes=a,b selects scenes; --out=<dir> writes both images of every scene; --tolerance=<n> sets the channel tolerance (default 8); --where lists the first pixels over it.", "writes": "Only the directory named by --out." } */
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';

import type { ThreeShaderCapture } from '../src/three-shader-parity-contract.ts';
import { comparePixels } from './support/pixel-difference.mts';
import { launchProjectChromium } from './support/project-chromium.mts';

const root = fileURLToPath(new URL('..', import.meta.url));
const option = (name: string): string | undefined =>
  process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const tolerance = Number(option('tolerance') ?? 8);
const outDirectory = option('out');
const selected = option('scenes')?.split(',');
const backend = option('backend');
const backends = backend === undefined ? ['webgpu', 'webgl2'] : [backend];
const decode = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'));

let browser: Awaited<ReturnType<typeof launchProjectChromium>> | undefined;
let server: ViteDevServer | undefined;
const failures: string[] = [];
try {
  server = await createServer({ root, logLevel: 'warn', server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  const address = server.httpServer?.address();
  if (address === null || address === undefined || typeof address === 'string') {
    throw new Error('Vite did not publish its loopback TCP address');
  }
  browser = await launchProjectChromium({
    headless: true,
    args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
  });
  process.stdout.write(`Channel tolerance ${String(tolerance)}/255; "lost" = lit with TSL, black with TypeGPU.\n\n`);
  process.stdout.write('| backend | scene | lit px | differ | over | max | lost |\n');
  process.stdout.write('| --- | --- | --- | --- | --- | --- | --- |\n');
  for (const name of backends) {
    const page = await browser.newPage({ viewport: { width: 832, height: 600 }, deviceScaleFactor: 1 });
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${String(address.port)}/three-shader-parity.html?backend=${name}`, {
      waitUntil: 'commit',
    });
    // Vite transforms the library from source on first load, so loading counts against the one limit below.
    await page.waitForFunction(() => window.threeShaderParity !== undefined, undefined, { timeout: 120_000 });
    const scenes = await page.evaluate(async () => (await window.threeShaderParity).scenes);
    for (const scene of scenes) {
      if (selected !== undefined && !selected.includes(scene)) continue;
      const capture: ThreeShaderCapture = await page.evaluate(
        // A failure is rethrown as text: renderer errors can hold reference chains Playwright cannot serialize.
        async (value) => {
          try {
            return await (await window.threeShaderParity).capture(value);
          } catch (error) {
            throw new Error(error instanceof Error ? (error.stack ?? error.message) : String(error), { cause: error });
          }
        },
        scene,
      );
      if (errors.length !== 0) throw new Error(`${name} ${scene}: browser errors: ${errors.join(' | ')}`);
      const difference = comparePixels(decode(capture.typegpu), decode(capture.tsl), capture.width, tolerance);
      const { lit, differing, over, max, lost } = difference;
      process.stdout.write(`| ${[name, scene, lit, differing, over, max, lost].join(' | ')} |\n`);
      if (process.argv.includes('--where')) {
        for (const at of difference.where) process.stdout.write(`    ${at}\n`);
      }
      if (lit < 100) failures.push(`${name} ${scene}: the TypeGPU shaders drew ${String(lit)} lit pixels`);
      if (over > 0) {
        failures.push(`${name} ${scene}: ${String(over)} pixels differ from TSL by more than ${String(tolerance)}/255`);
      }
      if (outDirectory !== undefined) {
        await mkdir(resolve(outDirectory), { recursive: true });
        for (const library of ['tsl', 'typegpu'] as const) {
          const png = await page.evaluate(
            async ([rgba, width, height]) => (await window.threeShaderParity).toPng(rgba, width, height),
            [capture[library], capture.width, capture.height] as const,
          );
          await writeFile(resolve(outDirectory, `${name}-${scene}.${library}.png`), Buffer.from(png, 'base64'));
        }
      }
    }
    await page.close();
  }
} finally {
  await browser?.close();
  await server?.close();
}
if (failures.length !== 0) {
  process.stderr.write(`\n${failures.join('\n')}\n`);
  process.exit(1);
}
process.stdout.write('\nthree-shader-parity-ok\n');
