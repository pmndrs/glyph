/* @workflow {
  "name": "site:verify-navigation",
  "summary": "Navigate the built docs in-app, in Chromium and WebKit, across every kind of page pair: posters first, every scene live, only the named sections fetched, no errors.",
  "requirements": "A built site/dist, a GPU-enabled Chromium and Playwright's WebKit; SITE_BROWSERS narrows the engines.",
  "writes": "Nothing"
} */

import { resolve } from 'node:path';

import type { Page } from 'playwright';

import {
  engines,
  gpuCounters,
  inkShare,
  instrument,
  launch,
  serve,
  SITE,
  watch,
  type Engine,
  type GpuCounters,
} from './browser.mts';
import { declaredPages, posterUrl, type DeclaredPage } from './posters.ts';

/**
 * The docs are a hydrated app: a reader who follows a sidebar link, or goes back, gets a new page in the same
 * document. `verify:pages` loads every route fresh, so it never sees a page arrive that way. This does, in each
 * engine, along one walk that covers every kind of pair:
 *
 * - a page with no scenes to one with scenes, and back out to one with none;
 * - between two pages of the same section, and between pages of different sections, through every section;
 * - to a page whose root names two sections, one already fetched;
 * - back and forward through history;
 * - a deep link to a scene page followed by an in-app step.
 *
 * At every page that declares scenes it holds that each proxy shows its still as soon as the page is there (the
 * stylesheet's rule, before the element is upgraded or its scene fetched), that the first proxy goes live and draws,
 * that the sections fetched so far are the ones the visited pages name and no others, that the renderer of the page
 * before is gone, and that nothing was logged as an error and no request failed. Every wait is on a page condition.
 *
 *   pnpm --filter @pmndrs/glyph-site verify:navigation
 */
const PORT = 4393;
const ORIGIN = `http://127.0.0.1:${PORT}`;

type Step =
  | { readonly open: string; readonly why: string }
  | { readonly follow: string; readonly why: string }
  | { readonly history: 'back' | 'forward'; readonly lands: string; readonly why: string };

const WALK: readonly Step[] = [
  { open: 'reference/core', why: 'deep link to a page with no scenes' },
  { follow: 'getting-started/introduction', why: 'no scenes → scenes' },
  { follow: 'tutorials/first-text-react', why: 'different section' },
  { follow: 'guides/layout/size-a-paragraph', why: 'different section' },
  { follow: 'guides/layout/wrap-and-align', why: 'same section' },
  { follow: 'guides/text/style-text', why: 'different section' },
  { follow: 'guides/text/languages-and-scripts', why: 'to a root naming two sections, one fetched' },
  { follow: 'explanation/formats', why: 'from two sections to one of them' },
  { follow: 'guides/editing/edit-text', why: 'different section' },
  { follow: 'guides/inspect/measure-text', why: 'different section' },
  { follow: 'guides/scene/place-text-in-3d', why: 'different section' },
  { follow: 'guides/scene/animate-glyphs', why: 'different section' },
  { follow: 'getting-started/examples', why: 'to a root naming two sections, both fetched' },
  { follow: 'getting-started/installation', why: 'scenes → no scenes' },
  { history: 'back', lands: 'getting-started/examples', why: 'back: no scenes → scenes' },
  { history: 'back', lands: 'guides/scene/animate-glyphs', why: 'back: scenes → scenes' },
  { history: 'forward', lands: 'getting-started/examples', why: 'forward: scenes → scenes' },
  { open: 'guides/text/rich-text', why: 'deep link to a page with scenes' },
  { follow: 'guides/layout/justify', why: 'in-app from a deep link, different section' },
  { follow: 'reference/glyph', why: 'scenes → no scenes' },
  { history: 'back', lands: 'guides/layout/justify', why: 'back: no scenes → scenes' },
];

const declared = new Map(declaredPages(resolve(SITE, 'docs')).map((page) => [page.route, page]));
const failures: string[] = [];
function check(condition: boolean, claim: string): void {
  console.info(`${condition ? 'ok  ' : 'FAIL'} ${claim}`);
  if (!condition) failures.push(claim);
}

const onRoute = (page: Page, route: string) =>
  page.waitForFunction((path) => window.location.pathname.replace(/\/$/, '') === path, `/docs/${route}`);

/** Follows the sidebar's own link to a route, opening the collapsed categories first when the link is in one. */
async function follow(page: Page, route: string): Promise<void> {
  const sidebar = page.locator('nav:visible');
  const link = sidebar.locator(`a[href="/docs/${route}"]`).first();
  const collapsed = sidebar.locator('[aria-expanded="false"]');
  // Opening one category leaves the others as they are, so the first collapsed one is opened until none is.
  while ((await link.count()) === 0 && (await collapsed.count()) > 0) await collapsed.first().click();
  await link.click();
  await onRoute(page, route);
}

/** What a page that declares scenes must show the moment it is the current page, and then once its scenes run. */
async function verifyScenes(page: Page, label: string, expected: DeclaredPage): Promise<void> {
  const proxies = page.locator('glyph-proxy');
  await page.waitForFunction(
    (count) => document.querySelectorAll('glyph-proxy').length === count,
    expected.proxies.length,
  );
  const stills = expected.proxies.map((proxy) => posterUrl(expected, proxy) ?? '');
  // The stylesheet's rule: holds before the element is upgraded, so it is asked first and waited on only for
  // the stylesheet itself, which a page reached in-app may still be fetching.
  const shown = await page
    .waitForFunction(
      (urls) =>
        [...document.querySelectorAll('glyph-proxy')].every((proxy, index) =>
          getComputedStyle(proxy).backgroundImage.includes(urls[index]!),
        ),
      stills,
      { timeout: 10_000 },
    )
    .then(
      () => true,
      () => false,
    );
  check(shown, `${label}: each of ${stills.length} proxies has its still as its background`);
  const decoded = await page.evaluate(
    (urls) =>
      Promise.all(urls.map((url) => Object.assign(new Image(), { src: url }).decode())).then(
        () => true,
        () => false,
      ),
    stills,
  );
  check(decoded, `${label}: every still is served and decodes`);

  const upgraded = await page
    .waitForFunction(
      () => [...document.querySelectorAll('glyph-proxy')].every((proxy) => proxy.shadowRoot),
      undefined,
      {
        timeout: 15_000,
      },
    )
    .then(
      () => true,
      () => false,
    );
  check(upgraded, `${label}: the explainer script ran and upgraded every proxy`);
  if (!upgraded) return;
  const first = proxies.first();
  await first.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  const started = Date.now();
  const live = await first
    .evaluate(
      (node, timeout) =>
        new Promise<boolean>((done) => {
          const begun = performance.now();
          const poll = () => {
            if (node.getAttribute('data-glyph-state') === 'live') done(true);
            else if (performance.now() - begun > timeout) done(false);
            else requestAnimationFrame(poll);
          };
          poll();
        }),
      30_000,
    )
    .catch(() => false);
  const scene = expected.proxies[0]!.scene;
  check(live, `${label}: "${scene}" goes live (${Date.now() - started} ms)`);
  if (live) check((await inkShare(first)) > 0.001, `${label}: "${scene}" draws`);
  const error = await page.locator('glyph-explainer-root').getAttribute('data-glyph-error');
  check(error === null, `${label}: the root reports no missing section${error === null ? '' : ` (${error})`}`);
}

async function walk(engine: Engine): Promise<void> {
  const browser = await launch(engine);
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
    await instrument(context);
    const page = await context.newPage();
    const problems = watch(page, engine);
    const fetched = new Set<string>();
    page.on('response', (response) => {
      const section = /\/section-([\w-]+)-[\w-]{8}\.js$/.exec(response.url());
      if (section !== null) fetched.add(section[1]!);
    });
    const named = new Set<string>();
    let from = 'nowhere';

    for (const step of WALK) {
      const route = 'open' in step ? step.open : 'follow' in step ? step.follow : step.lands;
      const label = `${engine}: ${from} → ${route} (${step.why})`;
      const reported = problems.length;
      if ('open' in step) {
        // A new document starts with nothing fetched.
        fetched.clear();
        named.clear();
        await page.goto(`${ORIGIN}/docs/${route}`, { waitUntil: 'load' });
        // A mark on the document: it survives a navigation the app makes and not one the browser makes.
        await page.evaluate(() => void ((window as { glyphVisit?: boolean }).glyphVisit = true));
      } else {
        if ('follow' in step) await follow(page, route);
        else {
          await (step.history === 'back' ? page.goBack() : page.goForward());
          await onRoute(page, route);
        }
        const sameDocument = await page.evaluate(() => (window as { glyphVisit?: boolean }).glyphVisit === true);
        check(sameDocument, `${label}: the app navigated, the document did not reload`);
      }

      const expected = declared.get(route);
      if (expected === undefined) {
        check((await page.locator('glyph-proxy').count()) === 0, `${label}: a page with no scenes shows none`);
      } else {
        for (const section of expected.sections) named.add(section);
        await verifyScenes(page, label, expected);
        const missing = expected.sections.filter((section) => !fetched.has(section));
        check(missing.length === 0, `${label}: fetched the sections the page names (${expected.sections.join(' ')})`);
      }
      // The page before this one had its own renderer; it is disposed shortly after its root leaves.
      const oneDevice = await page
        .waitForFunction(() => {
          const gpu = (window as unknown as { __glyphGpu: GpuCounters }).__glyphGpu;
          return gpu.devices - gpu.destroyed <= 1;
        })
        .then(
          () => true,
          () => false,
        );
      const gpu = await gpuCounters(page);
      check(oneDevice, `${label}: at most one GPU device is alive (${gpu.devices} made, ${gpu.destroyed} destroyed)`);
      const strays = [...fetched].filter((section) => !named.has(section));
      check(strays.length === 0, `${label}: fetched no section the visited pages do not name${strays.join(' ')}`);
      const logged = problems.slice(reported);
      check(
        logged.length === 0,
        `${label}: no errors or failed requests${logged.map((p) => `\n       ${p}`).join('')}`,
      );
      from = route;
    }
  } finally {
    await browser.close();
  }
}

const stop = await serve(PORT);
try {
  for (const engine of engines()) await walk(engine);
} finally {
  stop();
}
if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}
console.info(
  `\n${WALK.length} steps in ${engines().join(' and ')}: every page arrived with its stills and its scenes.`,
);
