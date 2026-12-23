// Interleaved timings of the harness modules: `node time.mjs <compiled inter> <compiled amiri>`.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../../../..');
const read = (path) => readFileSync(join(root, path));
const LENGTH = 15_000;
const ROUNDS = Number(process.env.ROUNDS ?? 300);
const SLICE = Number(process.env.SLICE ?? 1);

// CPU time of this thread, so work of other processes counts only through shared caches and clocks.
const now = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};
const cycle = (text) => text.repeat(Math.ceil(LENGTH / text.length)).slice(0, LENGTH);
const ascii = () => {
  const characters = '.:+*#%@';
  let text = '';
  for (let run = 0; text.length < LENGTH; run += 1) {
    for (let index = 0; index < 40; index += 1) text += characters[(run * 5 + index) % 7];
  }
  return text.slice(0, LENGTH);
};
const prose = () =>
  read('.agents/docs/planning/shaping-compilation-research.md')
    .toString()
    .replace(/[^A-Za-z0-9 .,;:'()\n-]/g, '')
    .replace(/\s+/g, ' ');
const arabic = () =>
  JSON.parse(read('benches/fixtures/shaping/amiri-regular/cases.json'))
    .cases.map((c) => c.text)
    .filter((t) => /^[\u0600-\u06FF\s.,]+$/u.test(t))
    .join(' ');

const fonts = 'benches/fixtures/fonts/';
const inter = { sfnt: read(`${fonts}inter-v4.1/Inter-Regular.ttf`), vm: readFileSync(process.argv[2]) };
const amiri = { sfnt: read(`${fonts}amiri-1.002/Amiri-Regular.ttf`), vm: readFileSync(process.argv[3]) };
const workloads = [
  ['inter ascii frame', inter, cycle(ascii()), 0x4c61746e, 0],
  ['inter prose', inter, cycle(prose()), 0x4c61746e, 0],
  ['amiri prose', amiri, cycle(arabic()), 0x41726162, 1],
];
const names = ['harfrust', 'simple', 'vm'];
const modules = Object.fromEntries(
  names.map((n) => [n, new WebAssembly.Module(readFileSync(join(here, `target/modules/${n}.wasm`)))]),
);

const median = (a) => a.toSorted((x, y) => x - y)[a.length >> 1];
const quantile = (a, q) => a.toSorted((x, y) => x - y)[Math.floor((a.length - 1) * q)];

for (const [name, font, text, script, rtl] of workloads) {
  const arms = names.map((arm) => {
    const { exports } = new WebAssembly.Instance(modules[arm]);
    const put = (bytes) => {
      const at = exports.reserve(bytes.length);
      new Uint8Array(exports.memory.buffer).set(bytes, at);
      return at;
    };
    const data = arm === 'vm' ? font.vm : font.sfnt;
    const units = new Uint8Array(Uint16Array.from(text, (c) => c.charCodeAt(0)).buffer);
    const [f, t] = [put(data), put(units)];
    const bench = exports.open(f, data.length, t, text.length, script, rtl);
    if (bench === 0) throw new Error(`${arm} refused ${name}`);
    return { arm, exports, bench };
  });
  for (const window of [8, 32, 128, 512, LENGTH]) {
    const sums = arms.map((a) => a.exports.checksum(a.bench, window) >>> 0);
    if (new Set(sums).size !== 1) throw new Error(`${name} ${window}: outputs differ ${sums}`);
    for (const a of arms) {
      let repeat = 1;
      for (;;) {
        const start = now();
        a.exports.run(a.bench, window, repeat);
        const spent = now() - start;
        if (spent > SLICE) break;
        repeat = Math.max(repeat + 1, Math.ceil((repeat * SLICE * 1.2) / Math.max(spent, 0.05)));
      }
      a.repeat = repeat;
      a.times = [];
    }
    for (let round = 0; round < ROUNDS; round += 1) {
      for (let k = 0; k < arms.length; k += 1) {
        const a = arms[(k + round) % arms.length];
        const start = now();
        a.exports.run(a.bench, window, a.repeat);
        a.times.push(((now() - start) * 1e6) / a.repeat / LENGTH);
      }
    }
    const [hr, simple, vm] = arms.map((a) => a.times);
    const ratios = (base) => base.map((t, i) => t / vm[i]);
    const show = (t) => `${quantile(t, 0.1).toFixed(1)} (${median(t).toFixed(1)}, ${quantile(t, 0.9).toFixed(1)})`;
    console.log(
      `${name.padEnd(18)} ${String(window).padStart(5)}  hr ${show(hr)}  simple ${show(simple)}  vm ${show(vm)} ns/unit  ` +
        `vm speedup ${(quantile(hr, 0.1) / quantile(vm, 0.1)).toFixed(2)}x p10, ${median(ratios(hr)).toFixed(2)}x paired; ` +
        `over simple ${(quantile(simple, 0.1) / quantile(vm, 0.1)).toFixed(2)}x p10, ${median(ratios(simple)).toFixed(2)}x paired`,
    );
  }
}
