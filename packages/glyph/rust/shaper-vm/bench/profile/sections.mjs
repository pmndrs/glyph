import { readFileSync } from 'node:fs';
import { brotliCompressSync as z } from 'node:zlib';
const b = readFileSync(process.argv[2]),
  g = new Map();
let at = 0;
const L = (s) => z(s).length;
for (const l of readFileSync(process.argv[3], 'utf8').split('\n')) {
  if (!l.startsWith('@ ')) continue;
  const [, n, e] = l.split(' ');
  if (!g.has(n)) g.set(n, []);
  g.get(n).push(b.subarray(at, +e));
  at = +e;
}
console.log('total', b.length, L(b));
for (const [n, p] of g) {
  const s = Buffer.concat(p);
  const rest = Buffer.concat([...g].filter((x) => x[0] !== n).flatMap((x) => x[1]));
  if (s.length)
    console.log(n.padEnd(13), String(s.length).padStart(7), String(L(s)).padStart(6), 'marginal', L(b) - L(rest));
}
