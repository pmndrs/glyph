import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

// node scripts/fuzz.mts <address> <out> [seconds] [seed]
// Clicks about the contents at random, often before the last flight is over, and says when the page goes dark, what it
// said before that, whether it reloaded, and whether frames still come.
const [address, out, seconds = '45', seed = '1'] = process.argv.slice(2);
await mkdir(out!, { recursive: true });
let state = Number(seed) * 2654435761;
const random = (): number => {
  state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
  return state / 2 ** 32;
};
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const began = Date.now();
const say = (...words: unknown[]): void => console.log(`${((Date.now() - began) / 1000).toFixed(1)}s`, ...words);
const told = new Map<string, number>();
const once = (kind: string, text: string): void => {
  const key = text.slice(0, 160);
  told.set(key, (told.get(key) ?? 0) + 1);
  if (told.get(key) === 1) say(kind, text.slice(0, 900));
};
page.on('pageerror', (error) => once('ERROR', String(error.stack)));
page.on('console', (one) => {
  if (one.type() === 'error' || (one.type() === 'warning' && !one.text().includes('state.gl')))
    once(one.type(), one.text());
});
page.on('crash', () => say('CRASH'));
page.on('load', () => say('loaded'));
// As text, since a function would arrive with helpers in it that the page does not have.
await page.addInitScript(`
  const ask = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (...given) {
    const device = await ask.apply(this, given);
    void device.lost.then((info) => console.error('DEVICE LOST ' + info.reason + ' ' + info.message));
    return device;
  };
  let frames = 0;
  const count = () => ((frames += 1), void requestAnimationFrame(count));
  requestAnimationFrame(count);
  Object.assign(window, { framesSeen: () => frames });
`);
await page.goto(address!);
await page.waitForFunction('window.glyphSite !== undefined', undefined, { timeout: 20000 });
await page.waitForTimeout(2500);
let clicks = 0;
let dark = 0;
const trail: string[] = [];
while (Date.now() - began < Number(seconds) * 1000 && dark < 3) {
  const links = page.locator('nav a');
  const at = Math.floor(random() * (await links.count()));
  const name = await links
    .nth(at)
    .getAttribute('href')
    .catch(() => null);
  await links
    .nth(at)
    .evaluate((one: HTMLElement) => one.click())
    .catch(() => {});
  trail.push(String(name));
  clicks += 1;
  await page.waitForTimeout(random() < 0.6 ? 100 + random() * 700 : 1500 + random() * 1500);
  if (clicks % 4 !== 0) continue;
  // The mean brightness of the middle of the page: paper is about 40 to 65, and nothing is 13.
  const shot = await page.screenshot({ clip: { x: 400, y: 100, width: 900, height: 700 }, scale: 'css' });
  const light = await page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))]));
    const pen = new OffscreenCanvas(60, 40).getContext('2d')!;
    pen.drawImage(bitmap, 0, 0, 60, 40);
    const { data } = pen.getImageData(0, 0, 60, 40);
    return data.reduce((sum, value, index) => (index % 4 === 3 ? sum : sum + value), 0) / (60 * 40 * 3);
  }, shot.toString('base64'));
  if (light < 24) {
    dark += 1;
    const more = await page.evaluate(
      `({ at: location.pathname, draws: glyphSite.stats?.draws, frames: framesSeen() })`,
    );
    say('DARK', light.toFixed(1), JSON.stringify(more), 'after', trail.slice(-8).join(' '));
    await page.screenshot({ path: `${out}/dark-${seed}-${dark}.png` });
    await page.waitForTimeout(3000);
  }
}
const memory = (await page.evaluate('performance.memory.usedJSHeapSize')) as number;
say(
  `${clicks} clicks, ${dark} dark, ${Math.round(memory / 1048576)} MB`,
  [...told]
    .filter(([, n]) => n > 1)
    .map(([k, n]) => `${n}× ${k.slice(0, 60)}`)
    .join(' | '),
);
await browser.close();
