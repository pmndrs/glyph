import { chromium } from 'playwright';

// node scripts/check-boards.mts [address]   runs every exhibit's code in the browser and says which does not
const base = process.argv[2] ?? 'http://127.0.0.1:4860/docs';
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal'],
});
const page = await browser.newPage({ viewport: { width: 640, height: 400 } });
const thrown: string[] = [];
page.on('pageerror', (error) => thrown.push(`${String(error.message).slice(0, 200)}`));
page.on('console', (message) =>
  message.type() === 'error' ? thrown.push(`${message.text().slice(0, 200)}`) : undefined,
);
await page.goto(`${base}/type/text`);
await page.waitForSelector('html[data-ready]', { state: 'attached', timeout: 20000 });
const ran = (await page.evaluate('window.glyphSite.check()')) as { id: string; problem?: string; ms: number }[];
const failed = ran.filter(({ problem }) => problem !== undefined);
console.log(`${ran.length - failed.length} of ${ran.length} exhibits run`);
for (const { id, problem } of failed) console.log('  ', id, ' ', problem);
for (const one of new Set(thrown)) console.log('   thrown:', one);
console.log(
  'slowest:',
  ran
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 6)
    .map(({ id, ms }) => `${id} ${ms.toFixed(0)} ms`)
    .join(', '),
);
await browser.close();
process.exitCode = failed.length + thrown.length > 0 ? 1 : 0;
