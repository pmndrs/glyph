import { readFileSync } from 'node:fs';
import { brotliCompressSync } from 'node:zlib';
const b = readFileSync(process.argv[2]);
let p = 8;
const leb = () => {
  let r = 0,
    s = 0,
    x;
  do {
    x = b[p++];
    r |= (x & 127) << s;
    s += 7;
  } while (x & 128);
  return r >>> 0;
};
const sizes = [],
  names = {};
let imp = 0;
const secs = {};
while (p < b.length) {
  const id = b[p++],
    n = leb(),
    end = p + n;
  secs[id] = (secs[id] ?? 0) + n;
  if (id === 2) {
    imp = leb();
  }
  if (id === 10) {
    const c = leb();
    for (let i = 0; i < c; i++) {
      const s = leb();
      sizes.push([s, p]);
      p += s;
    }
  }
  if (id === 0) {
    const l = leb();
    const nm = b.toString('utf8', p, p + l);
    p += l;
    if (nm === 'name')
      while (p < end) {
        const k = b[p++],
          m = leb(),
          e = p + m;
        if (k === 1) {
          const c = leb();
          for (let i = 0; i < c; i++) {
            const index = leb(),
              length = leb();
            names[index] = b.toString('utf8', p, p + length);
            p += length;
          }
        }
        p = e;
      }
  }
  p = end;
}
const short = (s) =>
  (s ?? '?')
    .replace(/17h[0-9a-f]{16}E/, '')
    .replace(/^_ZN/, '')
    .replace(/pmndrs_glyph_shaper_vm/, '')
    .replace(/\d+/g, ':')
    .slice(0, 70);
console.log('sections', JSON.stringify(secs));
sizes
  .map((s, i) => [s[0], short(names[i + imp]), brotliCompressSync(b.subarray(s[1], s[1] + s[0])).length])
  .sort((x, y) => y[0] - x[0])
  .slice(0, +(process.argv[3] ?? 45))
  .forEach((r) => console.log(String(r[0]).padStart(6), String(r[2]).padStart(6), r[1]));
