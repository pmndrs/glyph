/* @workflow {
  "name": "site:verify-browser",
  "summary": "Check the built site in Chromium and WebKit: one GPU device per page, poster, live and held frames, pool limit and input targeting.",
  "requirements": "A built site/dist, a GPU-enabled Chromium and Playwright's WebKit; SITE_BROWSERS narrows the engines; pass an output directory for the screenshots.",
  "writes": "Screenshots under site/.cache/verify-explainers/<engine> or the given directory"
} */

import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

import type { BrowserContext, Page } from 'playwright';

import {
  engines,
  frameFaults,
  gpuCounters as gpu,
  pictureDistance,
  pictureOf,
  saturatedPoint,
  instrument,
  launch,
  serve,
  SITE,
  waitForProxyState as waitForState,
  watchCanvas,
  watchFrames,
  watch,
} from './browser.mts';
import { GROUND } from '../examples/src/theme.ts';

/**
 * Drives the built site in a GPU-enabled Chromium and in WebKit. The landing page at `/` must show its still and its
 * links, hand over to the live page, and stay silent in the console. On the docs and the examples it checks what the explainer element promises:
 * one renderer and one device per page however many proxies it has, a poster until a scene's first
 * frame, frames streamed while a proxy holds a lease, the last frame held when it does not, scenes
 * resumed rather than remounted when a proxy returns, and input delivered to the proxy it was made on.
 *
 *   pnpm --filter @pmndrs/glyph-site verify:browser [output-directory]
 *
 * Every wait is on a page condition. Screenshots are evidence for a reader, not the assertion.
 */
const ROOT = resolve(process.argv[2] ?? resolve(SITE, '.cache/verify-explainers'));
/** The engine being driven, and where its screenshots go. */
let engine = engines()[0]!;
let OUT = resolve(ROOT, engine);
const PORT = 4391;
const ORIGIN = `http://127.0.0.1:${PORT}`;

const failures: string[] = [];
function check(condition: boolean, claim: string): void {
  console.info(`${condition ? 'ok  ' : 'FAIL'} ${engine}: ${claim}`);
  if (!condition) failures.push(`${engine}: ${claim}`);
}

const stateOf = (page: Page, selector: string) =>
  page.evaluate((query) => document.querySelector(query)?.getAttribute('data-glyph-state') ?? 'missing', selector);

const rootAttribute = (page: Page, name: string) =>
  page.evaluate((attribute) => document.querySelector('glyph-explainer-root')?.getAttribute(attribute) ?? '', name);

/** A digest of the pixels a proxy is showing, read from the canvas in its shadow tree. */
async function frameDigest(page: Page, selector: string): Promise<number> {
  return page.evaluate(async (query) => {
    const canvas = document.querySelector(query)?.shadowRoot?.querySelector('canvas');
    if (!canvas) return -1;
    const bitmap = await createImageBitmap(canvas, { resizeWidth: 64, resizeHeight: 36 });
    const scratch = new OffscreenCanvas(64, 36).getContext('2d')!;
    scratch.drawImage(bitmap, 0, 0);
    let digest = 0;
    for (const value of scratch.getImageData(0, 0, 64, 36).data) digest = (Math.imul(digest, 31) + value) | 0;
    return digest;
  }, selector);
}

/** Resolves once the proxy has shown a frame that differs from `from`: proof that frames are streamed into it. */
async function framesAdvance(page: Page, selector: string): Promise<boolean> {
  const from = await frameDigest(page, selector);
  for (let frame = 0; frame < 240; frame += 1) {
    await page.evaluate(() => new Promise((next) => requestAnimationFrame(next)));
    if ((await frameDigest(page, selector)) !== from) return true;
  }
  return false;
}

/** True when the proxy shows the same pixels across sixty animation frames. */
async function frameHolds(page: Page, selector: string): Promise<boolean> {
  const from = await frameDigest(page, selector);
  for (let frame = 0; frame < 60; frame += 1) {
    await page.evaluate(() => new Promise((next) => requestAnimationFrame(next)));
    if ((await frameDigest(page, selector)) !== from) return false;
  }
  return true;
}

const scrollTo = (page: Page, selector: string) =>
  page.evaluate((query) => document.querySelector(query)?.scrollIntoView({ block: 'center' }), selector);

/** Scrolls so that two proxies, one above the other, are both in view, centred as a pair. */
const centrePair = (page: Page, upper: string, lower: string) =>
  page.evaluate(
    ([above, below]) => {
      const top = document.querySelector(above)!.getBoundingClientRect().top;
      const bottom = document.querySelector(below)!.getBoundingClientRect().bottom;
      window.scrollBy(0, (top + bottom) / 2 - window.innerHeight / 2);
    },
    [upper, lower] as const,
  );

const lastInput = (page: Page, needle: string) =>
  page.waitForFunction(
    (wanted) =>
      (document.querySelector('glyph-explainer-root')?.getAttribute('data-glyph-last-input') ?? '').includes(wanted),
    needle,
  );

async function verifyDocsPage(context: BrowserContext): Promise<void> {
  const page = await context.newPage();
  const problems = watch(page, 'docs');
  // Six proxies on a root limited to two logical roots.
  await page.goto(`${ORIGIN}/docs/guides/scene/custom-materials`, { waitUntil: 'load' });
  await page.waitForFunction(() => customElements.get('glyph-proxy') !== undefined);

  const proxy = (scene: string) => `glyph-proxy[data-scene="${scene}"]`;
  const scenes = await page
    .locator('glyph-proxy')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-scene') ?? ''));
  const first = proxy('ripple');
  check((await page.locator('glyph-explainer-root').count()) === 1, 'docs: the page has one explainer root');
  check(scenes.length === 6, `docs: six proxies are bound to it (${scenes.length})`);

  await scrollTo(page, first);
  await page.waitForFunction((query) => {
    const poster = document.querySelector(query)?.shadowRoot?.querySelector('img');
    return poster !== null && poster !== undefined && poster.complete && poster.naturalWidth > 0;
  }, first);
  check(true, 'docs: a proxy shows the poster its root names');
  await waitForState(page, first, 'live');
  check(await framesAdvance(page, first), 'docs: frames are streamed into a live proxy');
  await page.screenshot({ path: resolve(OUT, 'docs-1-live.png') });

  // Leaving the viewport ends the lease: the proxy holds its last frame and stops updating.
  const mountsBefore = Number(await rootAttribute(page, 'data-glyph-mounts'));
  await scrollTo(page, proxy(scenes[0]!));
  await waitForState(page, first, 'held');
  check(await frameHolds(page, first), 'docs: a proxy without a lease keeps its last frame and stops updating');
  await page.screenshot({ path: resolve(OUT, 'docs-2-scrolled-held.png') });

  await scrollTo(page, first);
  await waitForState(page, first, 'live');
  check(await framesAdvance(page, first), 'docs: a returning proxy streams again');
  await page.screenshot({ path: resolve(OUT, 'docs-3-returned-live.png') });

  // Walk the whole page: every scene goes live, and the pool never exceeds its limit.
  const limit = Number(await rootAttribute(page, 'data-glyph-pool-limit'));
  let peak = 0;
  for (const scene of scenes) {
    await scrollTo(page, proxy(scene));
    await waitForState(page, proxy(scene), 'live');
    peak = Math.max(peak, Number(await rootAttribute(page, 'data-glyph-slot-count')));
  }
  check(peak <= limit, `docs: the pool peaked at ${peak} logical roots, within its limit of ${limit}`);
  check(Number(await rootAttribute(page, 'data-glyph-mounts')) > mountsBefore, 'docs: later scenes were mounted');

  const counters = await gpu(page);
  const rendering = counters.contexts.filter((type) => type === 'webgpu' || type.startsWith('webgl'));
  check(counters.devices === 1, `docs: one GPU device served six proxies (${counters.devices})`);
  check(rendering.length === 1, `docs: one rendering context exists (${rendering.join(', ')})`);
  check(
    counters.contexts.filter((type) => type === 'bitmaprenderer').length > 0,
    'docs: proxies present transferred bitmaps, not their own renderers',
  );
  console.info(
    `     backend ${await rootAttribute(page, 'data-glyph-backend')}, frame ${await rootAttribute(page, 'data-glyph-frame')}`,
  );

  // Input goes to the proxy it was made on, and to the scene that proxy shows.
  await page.goto(`${ORIGIN}/docs/guides/editing/keyboard-movement`, { waitUntil: 'load' });
  await page.waitForFunction(() => customElements.get('glyph-proxy') !== undefined);
  await scrollTo(page, proxy('editing-boundary'));
  await waitForState(page, proxy('editing-boundary'), 'live');
  await page.locator(proxy('editing-boundary')).hover({ position: { x: 200, y: 120 } });
  await lastInput(page, ':editing-boundary:pointermove');
  check(true, 'docs: pointer motion over one proxy is delivered to its scene');
  await page.screenshot({ path: resolve(OUT, 'docs-4-boundary-hover.png') });

  // Keys reach the focused proxy's scene.
  await page.goto(`${ORIGIN}/docs/tutorials/editable-text-field`, { waitUntil: 'load' });
  await page.waitForFunction(() => customElements.get('glyph-proxy') !== undefined);
  const field = proxy('editing-field');
  await scrollTo(page, field);
  await waitForState(page, field, 'live');
  const before = await frameDigest(page, field);
  await page.locator(field).click({ position: { x: 240, y: 150 } });
  await lastInput(page, ':editing-field:pointer');
  await page.keyboard.type('glyph');
  await lastInput(page, ':editing-field:keydown');
  await page.waitForFunction(
    () => new Promise((next) => requestAnimationFrame(() => requestAnimationFrame(() => next(true)))),
  );
  check((await frameDigest(page, field)) !== before, 'docs: typing in the focused field changes what it draws');
  await page.screenshot({ path: resolve(OUT, 'docs-5-field-typed.png') });

  // A scene control sends its action through the same ordered stream.
  await page.goto(`${ORIGIN}/docs/getting-started/introduction`, { waitUntil: 'load' });
  await page.waitForFunction(() => customElements.get('glyph-proxy') !== undefined);
  await scrollTo(page, '#introduction-physics-proxy');
  await waitForState(page, '#introduction-physics-proxy', 'live');
  await page.locator('glyph-scene-control').click();
  await lastInput(page, ':introduction-physics-proxy:physics:control');
  check(true, 'docs: a scene control reaches the proxy it names');

  // The introduction's root gives an idle logical root five seconds. With two proxies in view it holds two; with
  // one, the other is retired when its time is up and not before the page asks for it again.
  const slots = (count: number) =>
    page
      .waitForFunction(
        (wanted) => document.querySelector('glyph-explainer-root')?.getAttribute('data-glyph-slot-count') === wanted,
        String(count),
        { timeout: 30_000 },
      )
      .then(
        () => true,
        () => false,
      );
  // Clicking the control scrolled it into view; where that leaves the showcase above depends on what had loaded.
  await centrePair(page, '#introduction-object-showcase-proxy', '#introduction-physics-proxy');
  check(await slots(2), 'docs: two proxies in view hold two logical roots');
  // Both are rendered into one surface in one task; each box must show its own.
  await page.waitForFunction(
    () => document.querySelectorAll('glyph-proxy[data-glyph-state="live"]').length === 2,
    undefined,
    { timeout: 30_000 },
  );
  const pairFaults = (await watchFrames(page, 180)).flatMap((watched) =>
    frameFaults(watched, { live: watched.state === 'live' }).map((fault) => `"${watched.scene}" ${fault}`),
  );
  check(
    pairFaults.length === 0,
    `docs: two scenes live at once each show their own picture${pairFaults.map((f) => `\n       ${f}`).join('')}`,
  );
  await scrollTo(page, '#introduction-techniques-proxy');
  await waitForState(page, '#introduction-techniques-proxy', 'live');
  check(await slots(1), 'docs: a logical root idle past its time to live is retired');
  check(
    (await stateOf(page, '#introduction-physics-proxy')) === 'held',
    'docs: the proxy whose root was retired still shows its last frame',
  );

  check(
    problems.length === 0,
    `docs: no console errors or failed requests${problems.map((p) => `\n       ${p}`).join('')}`,
  );
}

/**
 * A scene that changes its own mode from a control drawn inside it. The introduction's object showcase opens a
 * panel when an object is clicked, and its "Run" pill fills the field with several hundred labelled objects; the
 * physics scene is live in the box below. Nothing about that click concerns the host: no scene is changed, no lease
 * moves, nothing is mounted. Both boxes must go on showing their own scene on every frame after it.
 */
async function verifySceneMode(context: BrowserContext): Promise<void> {
  const page = await context.newPage();
  const problems = watch(page, 'scene mode');
  await page.goto(`${ORIGIN}/docs/getting-started/introduction`, { waitUntil: 'load' });
  await page.waitForFunction(() => customElements.get('glyph-proxy') !== undefined);
  const [showcase, physics] = ['#introduction-object-showcase-proxy', '#introduction-physics-proxy'] as const;
  await centrePair(page, showcase, physics);
  await waitForState(page, showcase, 'live');
  await waitForState(page, physics, 'live');
  const frames = (count: number) =>
    page.evaluate(async (wanted) => {
      for (let frame = 0; frame < wanted; frame += 1) await new Promise((next) => requestAnimationFrame(next));
    }, count);
  const press = async (x: number, y: number) => {
    const box = (await page.locator(showcase).boundingBox())!;
    await page.mouse.move(box.x + x * box.width, box.y + y * box.height);
    await page.mouse.down();
    await page.mouse.up();
  };
  const mountsBefore = await rootAttribute(page, 'data-glyph-mounts');

  // An object is the most saturated thing in the picture. Clicking it flies the camera to it and opens the panel.
  await frames(60);
  const orbiting = await pictureOf(page.locator(showcase));
  const object = await saturatedPoint(page.locator(showcase));
  check(object !== undefined && object.score > 40, `scene mode: the showcase shows an object to click`);
  await press(object?.x ?? 0.5, object?.y ?? 0.5);
  await frames(150);
  const focused = await pictureOf(page.locator(showcase));
  check(
    pictureDistance(orbiting, focused) > 8,
    `scene mode: clicking an object opens its panel (picture moved ${pictureDistance(orbiting, focused).toFixed(1)})`,
  );

  // The "Run" pill, where `object-showcase/ui-layout.ts` puts it: 96 × 34, inset 30 from the right and the bottom.
  const box = (await page.locator(showcase).boundingBox())!;
  await press((box.width - 30 - 48) / box.width, (box.height - 30 - 17) / box.height);
  await frames(240);
  const dense = await pictureOf(page.locator(showcase));
  // A click that missed the pill closes the panel and returns to the orbit; the dense field is unlike both.
  check(
    pictureDistance(focused, dense) > 8 && pictureDistance(orbiting, dense) > 8,
    `scene mode: "Run" enters the dense mode (picture moved ${pictureDistance(focused, dense).toFixed(1)} from the panel, ${pictureDistance(orbiting, dense).toFixed(1)} from the orbit)`,
  );
  await page.screenshot({ path: resolve(OUT, 'scene-mode-1-dense.png') });

  // Five seconds of frames at sixty a second, with the pointer resting on the scene's own control.
  const watched = await watchFrames(page, 300);
  const faults = watched.flatMap((entry) =>
    frameFaults(entry, { live: entry.state === 'live' }).map((fault) => `"${entry.scene}" ${fault}`),
  );
  const live = watched.filter((entry) => entry.state === 'live').map((entry) => entry.scene);
  check(
    live.includes('object-showcase') && live.includes('physics'),
    `scene mode: both scenes are still live (${live.join(', ')})`,
  );
  check(
    faults.length === 0,
    `scene mode: after "Run", each box shows its own scene on every frame${faults.map((f) => `\n       ${f}`).join('')}`,
  );
  check(
    (await rootAttribute(page, 'data-glyph-mounts')) === mountsBefore,
    'scene mode: a control inside a scene mounts nothing in the host',
  );
  check(
    problems.length === 0,
    `scene mode: no console errors or failed requests${problems.map((p) => `\n       ${p}`).join('')}`,
  );
}

/**
 * More proxies in view than the root has logical roots. Where two of them are equally far from the centre, a page
 * that moves a few pixels must not hand the lease back and forth, and a pointer over a proxy with no lease must not
 * trade it with the next scroll: each trade mounts a scene, and a box that trades every frame flashes between two.
 */
const GROUND_RGB = [1, 3, 5].map((at) => Number.parseInt(GROUND.slice(at, at + 2), 16));

/** The colour at the corner of the frame a proxy is showing: the stage's ground in every example. */
const groundOf = (page: Page, scene: string) =>
  page.evaluate((name) => {
    const proxy = document.querySelector(`glyph-proxy[data-scene="${name}"]`)!;
    const frame = proxy.shadowRoot!.querySelector('canvas')!;
    const probe = document.createElement('canvas');
    probe.width = 1;
    probe.height = 1;
    const context = probe.getContext('2d')!;
    context.drawImage(frame, 4, 4, 1, 1, 0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  }, scene);

async function verifyContention(context: BrowserContext): Promise<void> {
  const page = await context.newPage();
  const problems = watch(page, 'contention');
  await page.setViewportSize({ width: 1280, height: 1500 });
  // Four proxies a paragraph apart, on a root limited to two logical roots.
  await page.goto(`${ORIGIN}/docs/getting-started/examples`, { waitUntil: 'load' });
  await page.waitForFunction(() => customElements.get('glyph-proxy') !== undefined);
  await waitForState(page, 'glyph-proxy', 'live');
  const mounts = async () => Number(await rootAttribute(page, 'data-glyph-mounts'));
  const inView = Number(await rootAttribute(page, 'data-glyph-visible-count'));
  check(inView > 2, `contention: ${inView} proxies are in view of a root with two logical roots`);

  // The scroll position at which the first and third proxies are equally far from the viewport centre.
  const tie = await page.evaluate(() => {
    const centres = [...document.querySelectorAll('glyph-proxy')].map((proxy) => {
      const box = proxy.getBoundingClientRect();
      return (box.top + box.bottom) / 2 + window.scrollY;
    });
    return (centres[0]! + centres[2]!) / 2 - window.innerHeight / 2;
  });
  check(tie > 40, `contention: the page can be scrolled to the tie (${Math.round(tie)} px)`);
  // The docs scroll smoothly; a position asked for here has to be the position the page is at.
  await page.evaluate((position) => {
    document.documentElement.style.scrollBehavior = 'auto';
    window.scrollTo(0, position - 40);
  }, tie);
  await page.waitForFunction(
    () => document.querySelectorAll('glyph-proxy[data-glyph-state="live"]').length === 2,
    undefined,
    { timeout: 30_000 },
  );
  const beforeJitter = await mounts();
  await page.evaluate(
    (position) =>
      new Promise<void>((done) => {
        let frame = 0;
        const step = () => {
          window.scrollTo(0, position + (frame % 2 === 0 ? -4 : 4));
          frame += 1;
          if (frame > 120) done();
          else requestAnimationFrame(step);
        };
        step();
      }),
    tie,
  );
  const jitterMounts = (await mounts()) - beforeJitter;
  check(jitterMounts === 0, `contention: a page moving four pixels about a tie mounts no scene (${jitterMounts})`);

  // A pointer moving over the proxy that has no lease, while the page moves under it.
  const idle = page.locator('glyph-proxy:not([data-glyph-state="live"])').first();
  const box = (await idle.boundingBox())!;
  const beforeHover = await mounts();
  for (let step = 0; step < 40; step += 1) {
    await page.mouse.move(box.x + box.width / 2 + (step % 5), Math.min(1480, Math.max(20, box.y + 30)) + (step % 3));
    await page.evaluate((offset) => window.scrollBy(0, offset), step % 2 === 0 ? -4 : 4);
  }
  await page.waitForFunction(() => new Promise((next) => requestAnimationFrame(() => next(true))));
  const hoverMounts = (await mounts()) - beforeHover;
  check(hoverMounts <= 1, `contention: a pointer over a proxy with no lease takes one, once (${hoverMounts} mounts)`);

  await page.waitForFunction(
    () => document.querySelectorAll('glyph-proxy[data-glyph-state="live"]').length === 2,
    undefined,
    { timeout: 30_000 },
  );
  const faults = (await watchFrames(page)).flatMap((watched) =>
    frameFaults(watched, { live: watched.state === 'live' }).map((fault) => `"${watched.scene}" ${fault}`),
  );
  check(
    faults.length === 0,
    `contention: every proxy then shows one steady scene${faults.map((f) => `\n       ${f}`).join('')}`,
  );
  check(
    problems.length === 0,
    `contention: no console errors or failed requests${problems.map((p) => `\n       ${p}`).join('')}`,
  );
}

/**
 * One renderer draws every scene on a page, and scenes ask different things of it: a lit scene is drawn through a
 * tone-mapping curve and the rest untouched. Each must be drawn under its own settings whatever is mounted beside it.
 */
async function verifySceneSettings(context: BrowserContext): Promise<void> {
  const page = await context.newPage();
  const problems = watch(page, 'settings');
  await page.setViewportSize({ width: 1280, height: 1500 });
  await page.goto(`${ORIGIN}/docs/guides/scene/custom-materials`, { waitUntil: 'load' });
  await page.waitForFunction(() => customElements.get('glyph-proxy') !== undefined);
  // The relief scene is lit and the material-positions scene under it is not.
  const lit = 'glyph-proxy[data-scene="relief"]';
  const plain = 'glyph-proxy[data-scene="scene-material-positions"]';
  await page.evaluate(
    ([above, below]) => {
      document.documentElement.style.scrollBehavior = 'auto';
      const top = document.querySelector(above!)!.getBoundingClientRect().top;
      const bottom = document.querySelector(below!)!.getBoundingClientRect().bottom;
      window.scrollBy(0, (top + bottom) / 2 - window.innerHeight / 2);
    },
    [lit, plain],
  );
  await waitForState(page, lit, 'live');
  await waitForState(page, plain, 'live');
  // Every animation frame draws every live scene: a frame held back shows as a stutter on a steady display.
  const paced = await page.evaluate(
    (selectors) =>
      new Promise<readonly number[]>((done) => {
        const proxies = selectors.map(
          (selector) => document.querySelector(selector) as HTMLElement & { frameCount: number },
        );
        const before = proxies.map((proxy) => proxy.frameCount);
        let frames = 0;
        const step = () => {
          frames += 1;
          if (frames > 120) done(proxies.map((proxy, index) => proxy.frameCount - before[index]!));
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    [lit, plain],
  );
  check(
    paced.every((count) => count >= 119),
    `settings: two live scenes are each drawn on every animation frame (${paced.join(' and ')} of 120)`,
  );
  const ground = await groundOf(page, 'scene-material-positions');
  check(
    ground.every((channel, index) => Math.abs(channel - GROUND_RGB[index]!) <= 1),
    `settings: an unlit scene beside a lit one is drawn untouched (ground ${ground.join(',')}, theme ${GROUND_RGB.join(',')})`,
  );
  check(
    problems.length === 0,
    `settings: no console errors or failed requests${problems.map((p) => `\n       ${p}`).join('')}`,
  );
}

async function verifyGallery(context: BrowserContext): Promise<void> {
  const page = await context.newPage();
  const problems = watch(page, 'gallery');
  await page.goto(`${ORIGIN}/examples/`, { waitUntil: 'load' });
  await page.waitForFunction(() => customElements.get('glyph-proxy') !== undefined);

  const card = (slug: string) => `glyph-proxy[data-scene="${slug}"]`;
  const cards = await page.locator('glyph-proxy').count();
  await page.waitForFunction((query) => {
    const poster = document.querySelector(query)?.shadowRoot?.querySelector('img');
    return poster !== null && poster !== undefined && poster.complete && poster.naturalWidth > 0;
  }, card('first-text'));
  check(
    await page.evaluate(() =>
      [...document.querySelectorAll('glyph-proxy')].every(
        (proxy) => proxy.getAttribute('data-glyph-state') === 'poster',
      ),
    ),
    `gallery: all ${cards} cards show a poster before anything is engaged`,
  );
  check((await gpu(page)).devices === 0, 'gallery: no GPU device exists until a card is engaged');
  await page.screenshot({ path: resolve(OUT, 'gallery-1-posters.png') });

  await page.locator(card('first-text')).hover();
  await waitForState(page, card('first-text'), 'live');
  await page.screenshot({ path: resolve(OUT, 'gallery-2-first-card-live.png') });

  await page.locator(card('ripple')).hover();
  await waitForState(page, card('ripple'), 'live');
  check(await framesAdvance(page, card('ripple')), 'gallery: an engaged card streams frames');
  await page.locator(card('shaping')).hover();
  await waitForState(page, card('shaping'), 'live');
  await waitForState(page, card('first-text'), 'held');
  check(await frameHolds(page, card('first-text')), 'gallery: the card that lost its lease holds its last frame');
  const galleryFaults = (await watchFrames(page)).flatMap((watched) =>
    frameFaults(watched, { live: watched.state === 'live' }).map((fault) => `"${watched.scene}" ${fault}`),
  );
  check(
    galleryFaults.length === 0,
    `gallery: every engaged card shows one steady scene${galleryFaults.map((f) => `\n       ${f}`).join('')}`,
  );
  await page.screenshot({ path: resolve(OUT, 'gallery-3-third-card-live-first-held.png') });

  const counters = await gpu(page);
  check(counters.devices === 1, `gallery: one GPU device served every engaged card (${counters.devices})`);
  check(Number(await rootAttribute(page, 'data-glyph-slot-count')) <= 2, 'gallery: at most two logical roots exist');
  check(
    problems.length === 0,
    `gallery: no console errors or failed requests${problems.map((p) => `\n       ${p}`).join('')}`,
  );
}

async function verifyPreview(context: BrowserContext): Promise<void> {
  const page = await context.newPage();
  const problems = watch(page, 'preview');
  await page.goto(`${ORIGIN}/examples/?example=caret`, { waitUntil: 'commit' });
  // The poster is what the reader sees while the scene, its fonts and the engine load.
  await page.waitForFunction(() => {
    const poster = document.querySelector('glyph-proxy')?.shadowRoot?.querySelector('img');
    return poster !== null && poster !== undefined && poster.complete && poster.naturalWidth > 0;
  });
  const before = await stateOf(page, 'glyph-proxy');
  await page.screenshot({ path: resolve(OUT, 'preview-1-poster.png') });
  await waitForState(page, 'glyph-proxy', 'live');
  await page.screenshot({ path: resolve(OUT, 'preview-2-live.png') });
  check(before === 'poster' || before === 'entering' || before === 'live', `preview: poster shown first (${before})`);
  await page.mouse.click(400, 300);
  await page.waitForFunction(() =>
    (document.querySelector('glyph-explainer-root')?.getAttribute('data-glyph-last-input') ?? '').includes(':caret:'),
  );
  await page.screenshot({ path: resolve(OUT, 'preview-3-caret-placed.png') });
  check(true, 'preview: a click reaches the caret scene');
  const previewFaults = (await watchFrames(page)).flatMap((watched) => frameFaults(watched, { live: true }));
  check(
    previewFaults.length === 0,
    `preview: the scene is one steady picture${previewFaults.map((f) => `\n       ${f}`).join('')}`,
  );
  check(
    problems.length === 0,
    `preview: no console errors or failed requests${problems.map((p) => `\n       ${p}`).join('')}`,
  );
}

/**
 * The landing page at `/` is the hero app (`apps/hero`), built into the site. Here it must show its still and its
 * links before the live page, hand over to the live page where WebGPU is granted, draw, and log nothing.
 * `hero:verify -- --dir site/dist` measures the rest: frame rate, frame-to-frame stability, less motion, no WebGPU
 * and a phone.
 */
async function verifyLanding(context: BrowserContext): Promise<void> {
  const page = await context.newPage();
  const problems = watch(page, 'landing', { warnings: true });
  // Headless Chromium has no display behind it and delivers animation frames unevenly, which the page can read as
  // a fast display and draw every second frame of. A WebGPU canvas read on a frame nothing was drawn in is empty,
  // so the watch below would count every other sample as a blank. `?hz=60` pins an ordinary display there.
  await page.goto(`${ORIGIN}/${engine === 'chromium' ? '?hz=60' : ''}`, { waitUntil: 'commit' });
  const still = await page
    .waitForFunction(
      () => {
        const image = document.querySelector<HTMLImageElement>('.hero-still img');
        return image !== null && image.complete && image.naturalWidth > 0;
      },
      undefined,
      { timeout: 30_000 },
    )
    .then(
      () => true,
      () => false,
    );
  check(still, 'landing: the still of the page is shown');
  const links = await page.evaluate(() => ({
    docs: document.querySelector('.site-nav a[href="/docs/"]')?.textContent ?? '',
    examples: document.querySelector('.site-nav a[href="/examples/"]') !== null,
    github: document.querySelector('.site-nav a[href="https://github.com/pmndrs/glyph"]') !== null,
    install: document.querySelector<HTMLElement>('.site-nav [data-copy]')?.dataset['copy'],
  }));
  check(/get started/i.test(links.docs), 'landing: "Get started" links to the docs');
  check(links.examples && links.github, 'landing: the examples and GitHub are linked');
  check(links.install === 'npm install @pmndrs/glyph', 'landing: the install command is offered for copying');
  const settled = await page
    .waitForFunction(
      () => ['ready', 'still', 'failed'].includes(document.documentElement.dataset['heroState'] ?? ''),
      undefined,
      { timeout: 90_000 },
    )
    .then(
      () => page.evaluate(() => document.documentElement.dataset['heroState']),
      () => 'never settled',
    );
  check(settled === 'ready', `landing: the live page takes over from the still (${settled})`);
  // The page opens on a caret typing a lit headline on a dark field, so a drawn frame has bright pixels.
  const drawn = await page
    .waitForFunction(
      () => {
        const canvas = document.querySelector('canvas');
        if (canvas === null || canvas.width < 2) return false;
        const scratch = new OffscreenCanvas(64, 40).getContext('2d')!;
        scratch.drawImage(canvas, 0, 0, 64, 40);
        const pixels = scratch.getImageData(0, 0, 64, 40).data;
        let bright = 0;
        for (let index = 0; index < pixels.length; index += 4)
          if (pixels[index]! + pixels[index + 1]! + pixels[index + 2]! > 360) bright += 1;
        return bright > 12;
      },
      undefined,
      { timeout: 30_000, polling: 'raf' },
    )
    .then(
      () => true,
      () => false,
    );
  check(drawn, 'landing: the live page is drawn');
  // Four seconds of the opening, by the rule the proxies are held to. The frame budget may lower the resolution
  // once in that time, and no more.
  const watched = await watchCanvas(page, 'canvas');
  check(
    watched.alternations < 3 && watched.blanks === 0 && watched.resizes <= 1 && watched.moving > 0,
    `landing: the picture moves and never takes turns with another (${JSON.stringify(watched)})`,
  );
  await page.screenshot({ path: resolve(OUT, 'landing-1-drawn.png') });
  const favicon = await page.request.get(`${ORIGIN}/favicon.ico`);
  check(favicon.ok(), 'landing: the favicon is served');
  check(
    problems.length === 0,
    `landing: no console errors, warnings or failed requests${problems.map((p) => `\n       ${p}`).join('')}`,
  );
}

const stop = await serve(PORT);
try {
  for (engine of engines()) {
    OUT = resolve(ROOT, engine);
    await mkdir(OUT, { recursive: true });
    const browser = await launch(engine);
    try {
      // Each part has its own context and closes it whole; a WebKit page does not always answer a close of its own.
      for (const verify of [
        verifyLanding,
        verifyDocsPage,
        verifySceneMode,
        verifyContention,
        verifySceneSettings,
        verifyGallery,
        verifyPreview,
      ]) {
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
        await instrument(context);
        try {
          await verify(context);
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  stop();
}
console.info(`\nScreenshots: ${ROOT}`);
if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}
