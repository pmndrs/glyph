import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { bitmap, glyph, msdf, slug } from '@pmndrs/glyph';
import { validateFontArtifact } from '@pmndrs/glyph/bake';
import { chromium, type Page } from 'playwright';

// node scripts/check-bake.mts [address] [folder]   Bakes fonts in the built page as a visitor does: chooses a file,
// waits for it, sees it drawn, downloads it and loads it again with Glyph. The folder takes the pictures.
const [, , base = 'http://127.0.0.1:4860/docs', out = 'dist/bake'] = process.argv;
mkdirSync(out, { recursive: true });
const fonts = fileURLToPath(new URL('../../../benches/fixtures/fonts/', import.meta.url));
const INTER = join(fonts, 'inter-v4.1/Inter-Regular.ttf');
const AMIRI = join(fonts, 'amiri-1.002/Amiri-Regular.ttf');
const DEVANAGARI = join(fonts, 'noto-sans-devanagari/NotoSansDevanagari.ttf');
/** What only a bake needs. */
const BAKER = /runtime-bake-worker|(?:slug|mtsdf|bitmap)-baker.*\.wasm|\/bake-[\w-]{8}\.js/u;

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal'],
});
// With the page held still, two pictures of it differ only when what it draws does.
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
const page = await context.newPage();
const thrown: string[] = [];
page.on('pageerror', (error) => thrown.push(error.message));
// Without a relay behind it the page says so and goes on, and a freed file is asked for on purpose.
page.on(
  'console',
  (one) => one.type() === 'error' && !/\/glyph\/ws|ERR_FILE_NOT_FOUND/u.test(one.text()) && thrown.push(one.text()),
);
const asked: { url: string; method: string; body: boolean }[] = [];
context.on('request', (one) =>
  asked.push({ url: one.url(), method: one.method(), body: one.postDataBuffer() !== null }),
);

const panel = page.getByRole('region', { name: 'Bake a font' });
const still = (): Promise<string> => page.evaluate('window.glyphSite.still()');
/** Waits until the drawing is not what it was. */
const redrawn = async (before: string): Promise<string> => {
  for (;;) {
    const now = await still();
    if (now !== before) return now;
  }
};
const shoot = (name: string): Promise<unknown> => page.screenshot({ path: join(out, `${name}.png`) });
const choose = (file: Parameters<Page['setInputFiles']>[1]): Promise<void> =>
  panel.locator('input[type=file]').setInputFiles(file);
const ready = (): Promise<void> => panel.getByText(/^Ready, /u).waitFor({ timeout: 120_000 });
async function taken(name: string): Promise<Uint8Array<ArrayBuffer>> {
  const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('link').click()]);
  assert.equal(download.suggestedFilename(), `${name}.font.glb`);
  const path = join(out, download.suggestedFilename());
  await download.saveAs(path);
  return Uint8Array.from(readFileSync(path));
}

await page.goto(`${base}/fonts/worker`);
await page.waitForSelector('html[data-ready]', { state: 'attached', timeout: 60_000 });
await panel.waitFor();
await page.waitForLoadState('networkidle');
assert.deepEqual(
  asked.filter(({ url }) => BAKER.test(url)),
  [],
  'the baker is not sent for with the page',
);
console.log(`the page opens with ${asked.length} requests, none for the baker`);
const empty = await still();
await shoot('1-before');

// Three formats of some of Inter, stopped once on the way.
await choose(INTER);
await panel.getByLabel('MSDF').check();
await panel.getByLabel('Bitmap', { exact: true }).check();
await shoot('2-options');
await panel.getByRole('button', { name: 'Bake', exact: true }).click();
await panel.getByText(/^MSDF \d/u).waitFor({ timeout: 60_000 });
await shoot('3-during');
await panel.getByRole('button', { name: 'Stop' }).click();
await panel.getByLabel('Characters').fill('U+0020-007E');
await panel.getByLabel('Features').fill('smcp, tnum');
await panel.getByRole('button', { name: 'Bake', exact: true }).click();
await ready();
const drawn = await redrawn(empty);
await panel.getByLabel('Text').fill('Baked here, 1234');
await redrawn(drawn);
assert.equal(await panel.getByText('not in the font').count(), 0);
await panel.getByLabel('Text').fill('Baked é');
await panel.getByText('1 character of this text is not in the font.').waitFor();
await panel.getByLabel('Text').fill('Baked here, 1234');
await page.evaluate('window.glyphSite.still()');
await shoot('4-after');
assert.equal(await page.evaluate('window.glyphSite.error()'), undefined);

const bytes = await taken('Inter-Regular');
// The command it shows bakes the very same file.
const shown = await panel.locator('pre').innerText();
const cli = fileURLToPath(new URL('../../../packages/glyph/bin/glyph.js', import.meta.url));
const built = join(out, 'by-command.font.glb');
execFileSync('sh', [
  '-c',
  shown
    .replace('npx glyph', `'${process.execPath}' '${cli}'`)
    .replace('--input Inter-Regular.ttf', `--input '${INTER}'`)
    .replace('--output Inter-Regular.font.glb', `--output '${built}'`),
]);
assert.equal(Buffer.compare(readFileSync(built), bytes), 0, 'the command shown bakes the same file');
const { glyphCount } = await validateFontArtifact(bytes);
await glyph.init();
const again = glyph.fontFace(new Blob([bytes]), { format: [slug, msdf, bitmap({ strikes: [32, 64] })] });
await again.load();
again.dispose();
console.log(`Inter: ${bytes.length} bytes, ${glyphCount} glyphs, loaded again as Slug, MSDF and Bitmap`);

// Another font frees the one before it, whole fonts of other scripts are met in their own, and errors are plain.
const before = await panel.getByRole('link').getAttribute('href');
for (const [name, file, letters] of [
  ['Amiri-Regular', AMIRI, /\p{Script=Arabic}/u],
  ['NotoSansDevanagari', DEVANAGARI, /\p{Script=Devanagari}/u],
] as const) {
  await choose(file);
  await panel.getByLabel('MSDF').uncheck();
  await panel.getByLabel('Bitmap', { exact: true }).uncheck();
  await panel.getByLabel('Characters').fill('');
  await panel.getByLabel('Features').fill('');
  const last = await still();
  await panel.getByRole('button', { name: 'Bake', exact: true }).click();
  await ready();
  await redrawn(last);
  assert.match(await panel.getByLabel('Text').inputValue(), letters);
  await page.evaluate('window.glyphSite.still()');
  await shoot(`5-${name}`);
  const whole = await taken(name);
  const face = glyph.fontFace(new Blob([whole]), { format: slug });
  await face.load();
  face.dispose();
  console.log(`${name}: ${whole.length} bytes, loaded again as Slug`);
}
assert.equal(await page.evaluate(`fetch(${JSON.stringify(before)}).then(() => 'kept', () => 'freed')`), 'freed');

const alert = panel.getByRole('alert');
await choose({ name: 'photo.ttf', mimeType: 'font/ttf', buffer: Buffer.from('not a font at all') });
await alert.getByText('This file is not a font. Choose a TTF or OTF file.').waitFor();
await still();
await shoot('6-error');
await choose({ name: 'web.woff2', mimeType: 'font/woff2', buffer: Buffer.from('wOF2....') });
await alert.getByText('This is a WOFF file.').waitFor();
await choose({ name: 'cut.ttf', mimeType: 'font/ttf', buffer: readFileSync(INTER).subarray(0, 9000) });
await panel.getByRole('button', { name: 'Bake', exact: true }).click();
await alert.getByText('This font could not be baked.').waitFor({ timeout: 60_000 });
console.log(`a damaged font: ${await alert.textContent()}`);
await choose(INTER);
await panel.getByLabel('Characters').fill('a-z');
await panel.getByRole('button', { name: 'Bake', exact: true }).click();
await alert.getByText('is not a range of characters').waitFor();

// Whoever leaves the place leaves the font: it is freed, and the page goes on drawing without it.
await panel.getByLabel('Characters').fill('U+0020-007E');
await panel.getByRole('button', { name: 'Bake', exact: true }).click();
await ready();
const left = await panel.getByRole('link').getAttribute('href');
const held = await still();
await page.evaluate("window.glyphSite.focus('fonts/load')");
await panel.waitFor({ state: 'detached' });
await redrawn(held);
assert.equal(await page.evaluate(`fetch(${JSON.stringify(left)}).then(() => 'kept', () => 'freed')`), 'freed');

const away = asked.filter(({ url, method, body }) => body || method !== 'GET' || !/^(?:blob:)?http:\/\/127/u.test(url));
assert.deepEqual(away, [], 'nothing is sent anywhere');
console.log(`${asked.length} requests in all, none with a body and none to another host`);
for (const url of new Set(asked.map((one) => one.url).filter((url) => BAKER.test(url))))
  console.log(`   for the bake: ${url}`);
assert.deepEqual(thrown, []);
await browser.close();
