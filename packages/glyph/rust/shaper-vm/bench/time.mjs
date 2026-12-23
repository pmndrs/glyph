// Interleaved timings of the harness modules: `node time.mjs <compiled inter> <compiled amiri>
// [<inter program> <amiri program>]`.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../../../..');
const read = (path) => readFileSync(join(root, path));
const LENGTH = 15_000;
const WINDOWS = (process.env.WINDOWS ?? `8,32,128,512,${LENGTH}`).split(',').map(Number);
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
// Frames of an animated picture drawn in characters: neighbours are alike, and no stretch repeats.
const animation = () => {
  const ramp = ' .:-=+*#%@';
  let text = '';
  for (let at = 0; at < LENGTH; at += 1) {
    const [x, y, time] = [at % 80, Math.floor(at / 80) % 36, Math.floor(at / 2_880)];
    const light =
      Math.sin(x * 0.17 + time * 1.3) +
      Math.sin(y * 0.31 - time * 0.7) +
      Math.sin(Math.hypot(x - 37, y * 2 - 31) * 0.23);
    text += ramp[Math.min(9, Math.floor(((light + 3) / 6) * 10))];
  }
  return text;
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
if (process.argv[4]) inter.program = readFileSync(process.argv[4]);
const amiri = { sfnt: read(`${fonts}amiri-1.002/Amiri-Regular.ttf`), vm: readFileSync(process.argv[3]) };
if (process.argv[5]) amiri.program = readFileSync(process.argv[5]);
const workloads = [
  ['inter ascii frame', inter, cycle(ascii()), 0x4c61746e, 0],
  ['inter animation', inter, animation(), 0x4c61746e, 0],
  ['inter prose', inter, cycle(prose()), 0x4c61746e, 0],
  ['amiri prose', amiri, cycle(arabic()), 0x41726162, 1],
];
// The last arm is the one the others are compared with.
const names = (process.env.ARMS ?? 'harfrust,simple,vm').split(',');
const only = new RegExp(process.env.ONLY ?? '');
const modules = Object.fromEntries(
  names.map((n) => [n, new WebAssembly.Module(readFileSync(join(here, `target/modules/${n}.wasm`)))]),
);

const median = (a) => a.toSorted((x, y) => x - y)[a.length >> 1];
const quantile = (a, q) => a.toSorted((x, y) => x - y)[Math.floor((a.length - 1) * q)];

for (const [name, font, text, script, rtl] of workloads.filter((workload) => only.test(workload[0]))) {
  const arms = names.map((arm) => {
    const { exports } = new WebAssembly.Instance(modules[arm]);
    const put = (bytes) => {
      const at = exports.reserve(bytes.length);
      new Uint8Array(exports.memory.buffer).set(bytes, at);
      return at;
    };
    const data = /^(harfrust|simple|upstream)/.test(arm) ? font.sfnt : /^program/.test(arm) ? font.program : font.vm;
    const units = new Uint8Array(Uint16Array.from(text, (c) => c.charCodeAt(0)).buffer);
    const [f, t] = [put(data), put(units)];
    const bench = exports.open(f, data.length, t, text.length, script, rtl);
    if (bench === 0) throw new Error(`${arm} refused ${name}`);
    return { arm, exports, bench };
  });
  for (const window of WINDOWS) {
    const sums = arms.map((a) => a.exports.checksum(a.bench, window) >>> 0);
    // Another release of HarfRust may shape a little differently.
    const same = sums.filter((_, index) => names[index] !== 'upstream');
    if (same[0] !== undefined && sums.some((sum) => sum !== same[0]) && new Set(same).size === 1)
      console.log(`${name} ${window}: upstream shapes differently`);
    if (new Set(same).size > 1) throw new Error(`${name} ${window}: outputs differ ${sums}`);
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
    const last = arms.at(-1).times;
    const show = ({ arm, times }) => {
      const p10 = quantile(times, 0.1);
      const spread = `${p10.toFixed(0)} (${median(times).toFixed(0)}, ${quantile(times, 0.9).toFixed(0)})`;
      const paired = median(times.map((time, i) => time / last[i]));
      return times === last
        ? `${arm} ${spread}`
        : `${arm} ${spread} = ${(p10 / quantile(last, 0.1)).toFixed(2)}x p10, ${paired.toFixed(2)}x paired`;
    };
    console.log(`${name.padEnd(18)} ${String(window).padStart(5)} ns/unit  ${arms.map(show).join('  |  ')}`);
  }
}
