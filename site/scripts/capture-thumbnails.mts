/* @workflow {
  "name": "site:capture-thumbnails",
  "summary": "Capture the posters for the hosted examples and for the scenes a docs page owns, from the built site.",
  "requirements": "A built site/dist and a GPU-enabled Chromium; pass example slugs, or <set>/<scene> for a docs scene, to capture a subset.",
  "writes": "Checked-in site/examples/public/thumbnails/<slug>.webp and site/docs/assets/posters/<set>/<scene>.webp files"
} */

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium, type Page } from 'playwright';

import {
  EXAMPLES,
  EXAMPLE_SLUGS,
  isExampleSlug,
  type ExampleEntry,
  type ExampleSlug,
} from '../examples/src/catalog.ts';
import { declaredPages, POSTER_SETS, posterFile, posterUrl } from './posters.ts';

/**
 * Gallery posters for the hosted examples.
 *
 * Every card in the docs shows a still of its scene before the scene is asked to run, and those
 * stills are checked in. This captures them: it serves the built site, opens one example per tab
 * at the poster's own shape and resolution, lets it reach the moment worth showing, hides the badge that
 * links back to the page, and reads the WebGPU canvas straight out as WebP.
 *
 * The scenes are animated, so a capture has to name a moment. `AT` is that choice — the point in
 * a scene's own timeline where it reads as what it is, which for a typewriter scene is far enough
 * in that there are words on screen and for a still one is as soon as it has settled. It is art
 * direction, not a timing cushion: a scene captured at a different second is a different picture,
 * not a flakier one.
 *
 * A docs page may own scenes that are not examples: the introduction's are. Their root names a poster set under
 * `docs/assets/posters/`, and each is captured where it is shown, from its proxy on that page, cropped to the box
 * the proxy gives it, so the still and the first live frame are the same picture.
 *
 *   pnpm --filter @pmndrs/glyph-site capture:thumbnails                         # every example and docs scene
 *   pnpm --filter @pmndrs/glyph-site capture:thumbnails orbit                   # just these examples
 *   pnpm --filter @pmndrs/glyph-site capture:thumbnails introduction/physics    # one docs scene
 *
 * It needs a built `dist/` and a GPU-enabled Chromium.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = resolve(HERE, '..');
const OUT = resolve(SITE, 'examples/public/thumbnails');

/**
 * A poster has the shape its entry asks for, 1080 pixels on its short side. A proxy lays its still out at the
 * frame's full width, as it does the live scene, so a still at least as tall as every box it is shown in fills
 * each of them at the scale the scene will have.
 *
 * A scene on the pixel camera does not scale with its frame: its text is a fixed number of pixels. It is captured
 * at the width of a docs column, at the density the root renders at, so the still has the layout a reader gets.
 */
const SHORT_SIDE = 1080;
const PIXEL_SCENE_WIDTH = 640;
const PIXEL_SCENE_DENSITY = 1.5;

function posterFrame(entry: ExampleEntry): {
  readonly width: number;
  readonly height: number;
  readonly density: number;
} {
  const [across, down] = (entry.aspect ?? '16 / 9').split('/').map(Number) as [number, number];
  if (entry.stage.orthographic === true) {
    return {
      width: PIXEL_SCENE_WIDTH,
      height: Math.round((PIXEL_SCENE_WIDTH * down) / across),
      density: PIXEL_SCENE_DENSITY,
    };
  }
  return across >= down
    ? { width: Math.round((SHORT_SIDE * across) / down), height: SHORT_SIDE, density: 1 }
    : { width: SHORT_SIDE, height: Math.round((SHORT_SIDE * down) / across), density: 1 };
}

/** Seconds into a scene's own run to capture it. The default suits a scene that settles and holds. */
const SETTLE = 6;
const AT: Partial<Record<ExampleSlug, number>> = {
  // The typewriter scenes need a passage on screen; these are the beats where one is.
  kinetic: 14,
  orbit: 9,
  ripple: 11,
  editing: 9,
  caret: 8,
  ribbon: 8,
  'break-apart': 10,
  'split-flap': 7,
};

async function serve(): Promise<{ readonly origin: string; readonly stop: () => void }> {
  const port = 5399;
  const child = spawn(process.execPath, [resolve(HERE, 'preview.mts')], {
    cwd: SITE,
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise<void>((ok, fail) => {
    child.stdout.once('data', () => ok());
    child.once('error', fail);
    child.once('exit', (code) => fail(new Error(`server exited with ${code}; is dist/ built?`)));
  });
  return { origin: `http://127.0.0.1:${port}`, stop: () => child.kill() };
}

/** Reads the scene's canvas, wherever the explainer element put it, as a WebP data URL. */
async function readCanvas(page: Page): Promise<string> {
  return page.evaluate(() => {
    const canvas = document.querySelector('glyph-proxy')?.shadowRoot?.querySelector('canvas');
    if (!canvas) throw new Error('no proxy canvas on the page');
    return canvas.toDataURL('image/webp', 0.92);
  });
}

async function capture(slug: ExampleSlug, origin: string, page: Page): Promise<number> {
  await page.goto(`${origin}/examples/?example=${slug}`, { waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('glyph-proxy')?.getAttribute('data-glyph-state') === 'live');
  // The badge links back to the docs page and is chrome, not scene; the poster is the scene alone.
  await page.addStyleTag({ content: '.example-source { display: none !important; }' });
  await page.waitForTimeout((AT[slug] ?? SETTLE) * 1000);
  const url = await readCanvas(page);
  const bytes = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  await writeFile(resolve(OUT, `${slug}.webp`), bytes);
  return bytes.byteLength;
}

/** A scene a docs page owns: the page it is on, which proxy shows it, and the checked-in file its still goes to. */
interface DocsScene {
  readonly name: string;
  readonly route: string;
  readonly index: number;
  readonly file: string;
}

/** Every proxy whose root names a poster set other than the examples' own. */
function docsScenes(): DocsScene[] {
  const examples = POSTER_SETS[0]!.base;
  return declaredPages(resolve(SITE, 'docs')).flatMap((page) =>
    page.proxies.flatMap((proxy, index) => {
      const url = posterUrl(page, proxy);
      const file = url === undefined || url.startsWith(examples) ? undefined : posterFile(url);
      if (file === undefined) return [];
      return [{ name: `${basename(dirname(file))}/${proxy.scene}`, route: page.route, index, file }];
    }),
  );
}

/** The docs column at a common desktop width, at the density a high-density display asks a still for. */
const DOCS_VIEWPORT = { width: 1440, height: 900 } as const;
const DOCS_SETTLE = 4;

/** Reads what the proxy's box shows of its canvas: the centred window, or the covered frame, at canvas resolution. */
async function captureDocsScene(scene: DocsScene, origin: string, page: Page): Promise<number> {
  if (!page.url().endsWith(`/docs/${scene.route}`)) {
    await page.goto(`${origin}/docs/${scene.route}`, { waitUntil: 'load' });
    await page.waitForFunction(() => customElements.get('glyph-proxy') !== undefined);
  }
  const proxy = page.locator('glyph-proxy').nth(scene.index);
  await proxy.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  await proxy.evaluate(
    (node) =>
      new Promise<void>((live) => {
        const poll = () => (node.getAttribute('data-glyph-state') === 'live' ? live() : requestAnimationFrame(poll));
        poll();
      }),
  );
  await page.waitForTimeout(DOCS_SETTLE * 1000);
  const url = await proxy.evaluate((node) => {
    const canvas = node.shadowRoot?.querySelector('canvas');
    if (!canvas) throw new Error('no proxy canvas');
    const host = node.getBoundingClientRect();
    const box = { left: host.left + node.clientLeft, top: host.top + node.clientTop };
    const frame = canvas.getBoundingClientRect();
    const scale = canvas.width / frame.width;
    let source: readonly [number, number, number, number];
    if (node.getAttribute('fit') === 'cover') {
      // `object-fit: cover`: the frame is scaled to cover the box and its overflow is cropped evenly.
      const cover = Math.max(node.clientWidth / canvas.width, node.clientHeight / canvas.height);
      const [width, height] = [node.clientWidth / cover, node.clientHeight / cover];
      source = [(canvas.width - width) / 2, (canvas.height - height) / 2, width, height];
    } else {
      source = [
        (box.left - frame.left) * scale,
        (box.top - frame.top) * scale,
        node.clientWidth * scale,
        node.clientHeight * scale,
      ];
    }
    const still = document.createElement('canvas');
    still.width = Math.round(source[2]);
    still.height = Math.round(source[3]);
    still.getContext('2d')!.drawImage(canvas, ...source, 0, 0, still.width, still.height);
    return still.toDataURL('image/webp', 0.92);
  });
  const bytes = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  await mkdir(dirname(resolve(SITE, scene.file)), { recursive: true });
  await writeFile(resolve(SITE, scene.file), bytes);
  return bytes.byteLength;
}

// `pnpm scripts run <name> -- <slugs>` forwards the separator itself, so it is dropped here.
const asked = process.argv.slice(2).filter((argument) => argument !== '--');
const everyDocsScene = docsScenes();
const bad = asked.filter((name) => !isExampleSlug(name) && !everyDocsScene.some((scene) => scene.name === name));
if (bad.length > 0) throw new Error(`neither examples nor docs scenes: ${bad.join(', ')}`);
const slugs: readonly ExampleSlug[] = asked.length > 0 ? asked.filter(isExampleSlug) : EXAMPLE_SLUGS;
const scenes = asked.length > 0 ? everyDocsScene.filter((scene) => asked.includes(scene.name)) : everyDocsScene;

await mkdir(OUT, { recursive: true });
const server = await serve();
const browser = await chromium.launch({
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu'],
});
try {
  for (const slug of slugs) {
    const { width, height, density } = posterFrame(EXAMPLES[slug]);
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: density });
    const page = await context.newPage();
    page.on('pageerror', (error) => {
      throw error; // a scene that threw is not a poster
    });
    const size = await capture(slug, server.origin, page);
    console.log(`${slug}.webp  ${width * density}×${height * density}  ${(size / 1024).toFixed(0)}KB`);
    await context.close();
  }
  if (scenes.length > 0) {
    const docs = await browser.newContext({ viewport: DOCS_VIEWPORT, deviceScaleFactor: 2 });
    const docsPage = await docs.newPage();
    docsPage.on('pageerror', (error) => {
      throw error;
    });
    for (const scene of scenes) {
      const size = await captureDocsScene(scene, server.origin, docsPage);
      console.log(`${scene.file}  ${(size / 1024).toFixed(0)}KB`);
    }
  }
} finally {
  await browser.close();
  server.stop();
}
