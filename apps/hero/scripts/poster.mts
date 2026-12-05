/* @workflow {
  "name": "hero:poster",
  "summary": "Capture the Glyph Hero's stills: the finished spread as the page holds it for a visitor who asked for less motion, wide and upright.",
  "requirements": "Workspace dependencies, built Glyph Wasm artifacts, baked hero fonts, and Playwright's Chromium with WebGPU.",
  "writes": "apps/hero/public/poster.webp and apps/hero/public/poster-portrait.webp"
} */
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { createServer } from 'vite';

/**
 * The stills are frames of the page itself, so the still a visitor sees first and the frame that replaces it are
 * the same picture wherever the page comes to rest. Each is taken at the size and pixel ratio of the screens its
 * media query serves.
 */
const STILLS = [
  { file: 'poster.webp', width: 1600, height: 900, scale: 1 },
  { file: 'poster-portrait.webp', width: 390, height: 844, scale: 2 },
] as const;

const server = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  server: { port: 5313, host: '127.0.0.1' },
  logLevel: 'error',
});
await server.listen();
const browser = await chromium.launch({
  args: ['--enable-unsafe-webgpu', '--enable-features=WebGPU', '--use-angle=metal', '--ignore-gpu-blocklist'],
});

try {
  for (const still of STILLS) {
    const page = await browser.newPage({
      viewport: { width: still.width, height: still.height },
      deviceScaleFactor: still.scale,
      reducedMotion: 'reduce',
    });
    // Without the grain: it is noise, which a still pays for in bytes and a cross-fade to the live frame hides.
    await page.goto(`http://127.0.0.1:5313/?tier=full&nograin&dpr=${still.scale}`);
    await page.waitForFunction(() => document.documentElement.dataset.heroState === 'ready', undefined, {
      timeout: 120_000,
    });
    // Everything over the canvas is the document's, and is drawn over the still as it is over the live frame.
    await page.addStyleTag({ content: '.hero-still, .site-nav, .hero-readout, .hero-hint { display: none }' });
    // The room's light and the ink ease in over a few frames even when nothing else moves.
    await page.evaluate(async () => {
      for (let frame = 0; frame < 30; frame++) await new Promise(requestAnimationFrame);
    });
    const frame = await page.locator('canvas').screenshot({ type: 'png' });
    const output = fileURLToPath(new URL(`../public/${still.file}`, import.meta.url));
    const { size } = await sharp(frame).webp({ quality: 72, effort: 6 }).toFile(output);
    console.log(
      `${still.file}  ${still.width * still.scale}x${still.height * still.scale}  ${(size / 1024).toFixed(1)} kB`,
    );
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
