// Prints where browsers put the space that ends a Latin line of a right-to-left paragraph.
// Run in benches/: node scripts/hanging-space-sides.mts
import { chromium, firefox, webkit } from 'playwright';

const cases: [name: string, text: string, width: number][] = [
  ['wrap', 'abc def', 90],
  ['wrap, Arabic on another line', 'abc def كتاب', 90],
  ['wrap, Arabic after a newline', 'abc def\nكتاب', 90],
  ['newline', 'abc \ndef', 300],
  ['newline, Arabic on another line', 'abc \nكتاب', 300],
  ['end of text', 'abc ', 300],
  ['end of text, Arabic on another line', 'كتاب\nabc ', 300],
];

for (const type of [chromium, firefox, webkit]) {
  const browser = await type.launch();
  const page = await browser.newPage();
  console.log(type.name(), browser.version());
  for (const [name, text, width] of cases) {
    await page.setContent(
      `<!doctype html><meta charset="utf-8"><div dir="rtl" style="font:32px Arial;width:${width}px;white-space:pre-wrap">${text}</div>`,
    );
    const side = await page.evaluate(() => {
      const node = document.querySelector('div')!.firstChild!;
      const start = node.textContent!.indexOf('abc');
      const left = (from: number, to: number) => {
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, to);
        return [...range.getClientRects()].find((rect) => rect.width > 0.5)?.left;
      };
      const [letters, space] = [left(start, start + 3), left(start + 3, start + 4)];
      if (letters === undefined || space === undefined) return 'no width';
      return space < letters ? 'left' : 'right';
    });
    console.log(`  ${name}: ${side}`);
  }
  await browser.close();
}
