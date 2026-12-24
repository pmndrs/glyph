// stages.mjs <wasm> <program> <text> <script> <rtl> <labels file> : time per stage, by stopping early
import { readFileSync } from 'node:fs';
const [, , wasm, prog, textFile, script, rtl, labelsFile] = process.argv;
const now = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};
const text = readFileSync(textFile, 'utf8');
const labels = ['start', ...readFileSync(labelsFile, 'utf8').trim().split(' ')];
const { exports: e } = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(wasm)));
const put = (bytes) => {
  const at = e.reserve(bytes.length);
  new Uint8Array(e.memory.buffer).set(bytes, at);
  return at;
};
const p = readFileSync(prog);
const u = new Uint8Array(Uint16Array.from(text, (c) => c.charCodeAt(0)).buffer);
const [f, t] = [put(p), put(u)];
const b = e.open(f, p.length, t, text.length, parseInt(Buffer.from(script).toString('hex'), 16), +rtl);
const W = [8, 16, 32, 512];
const res = W.map(() => labels.map(() => []));
const N = labels.length;
const lim = (k) => (k === N - 1 ? 0xffffffff : k); // limit k passes k checkpoints
const rep = W.map((w) => {
  e.limit(0xffffffff);
  let r = 1;
  for (;;) {
    const s = now();
    e.run(b, w, r);
    const d = now() - s;
    if (d > 1.5) return r;
    r = Math.ceil((r * 1.8) / Math.max(d, 0.2));
  }
});
for (let round = 0; round < +(process.env.ROUNDS ?? 25); round++)
  for (let i = 0; i < W.length; i++)
    for (let k = 0; k < N; k++) {
      e.limit(lim(k));
      const r = k < 3 ? rep[i] * 2 : rep[i];
      const s = now();
      e.run(b, W[i], r);
      res[i][k].push(((now() - s) * 1e6) / r / text.length);
    }
const q = (a) => a.toSorted((x, y) => x - y)[Math.floor(a.length * 0.15)];
const groups = {};
const rows = labels.map((l, k) => {
  const v = W.map((_, i) => q(res[i][k]) - (k ? q(res[i][k - 1]) : 0));
  const g = l.split('#')[0];
  (groups[g] ??= W.map(() => 0)).forEach((_, i) => (groups[g][i] += v[i]));
  return [l, v];
});
console.log('stage ns/unit at', W.join(' '));
for (const [g, v] of Object.entries(groups)) console.log(g.padEnd(8), v.map((x) => x.toFixed(1).padStart(7)).join(''));
console.log(
  'total   ',
  W.map((_, i) =>
    q(res[i][N - 1])
      .toFixed(1)
      .padStart(7),
  ).join(''),
);
console.log(
  'top',
  rows
    .filter((r) => r[0].includes('#'))
    .sort((x, y) => y[1][3] - x[1][3])
    .slice(0, 8)
    .map((r) => `${r[0]} ${r[1].map((x) => x.toFixed(1)).join('/')}`)
    .join('; '),
);
