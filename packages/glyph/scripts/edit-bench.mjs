/* @workflow {
  "name": "glyph:edit-bench",
  "summary": "Time cumulative edits and a width sweep of one paragraph through the raw engine, interleaving shaper builds.",
  "requirements": "Built @pmndrs/glyph. Accepts --glyphs, --rounds, --steps, --corpus, --flow for a text without line breaks, and repeated --wasm label=path; a label starting with flat drives the flat paragraph.",
  "writes": "Nothing."
} */
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { createRawEngineSession } from './support/raw-engine-session.mjs';

const { values } = parseArgs({
  options: {
    glyphs: { type: 'string', default: '22000' },
    rounds: { type: 'string', default: '3' },
    steps: { type: 'string', default: '100' },
    corpus: { type: 'string', default: 'latin' },
    flow: { type: 'boolean', default: false },
    only: { type: 'string' },
    wasm: {
      type: 'string',
      multiple: true,
      default: [`dist=${fileURLToPath(new URL('../dist/text-shaper.wasm', import.meta.url))}`],
    },
  },
});
const steps = Number(values.steps);
const typed =
  values.corpus === 'bidi' ? 'النص العربي يمكن كتابته من اليمين ' : 'the quick brown fox jumps over a lazy dog ';
const letters = Array.from(typed, (c) => c.charCodeAt(0));
const paste = Array.from({ length: 200 }, (_, i) => letters[i % letters.length]);

const scripts = {
  'type-end': (s, i) => s.replace(s.text().length, 0, [letters[i % letters.length]]),
  'insert-middle': (s, i) => s.replace((s.text().length >> 1) + i, 0, [letters[i % letters.length]]),
  'delete-middle': (s) => s.replace(s.text().length >> 1, 1, []),
  'paste-middle': (s) => {
    const at = s.text().length >> 1;
    const timed = s.replace(at, 0, paste);
    s.replace(at, 200, []);
    return timed;
  },
  sweep: (s, i) => s.resize(600 - 4 * (i % 150 < 75 ? i % 150 : 150 - (i % 150))),
};

const samples = new Map();
for (let round = 0; round < Number(values.rounds); round += 1) {
  const arms = round % 2 === 0 ? values.wasm : [...values.wasm].reverse();
  for (const arm of arms) {
    const [label, path] = arm.split('=');
    for (const [name, step] of Object.entries(scripts)) {
      if (values.only !== undefined && !values.only.split(',').includes(name)) continue;
      const engine = await createRawEngineSession({
        corpus: values.corpus,
        flow: values.flow,
        glyphs: Number(values.glyphs),
        wasmPath: path,
      });
      const session = label.startsWith('flat') ? engine.createFlatSession() : engine.createEditSession();
      for (let i = 0; i < 12; i += 1) step(session, i);
      const rows = Array.from({ length: steps }, (_, i) => step(session, i + 12));
      session.dispose();
      const key = `${name}|${label}`;
      const times = rows.map((row) => row.ms).sort((a, b) => a - b);
      const entry = samples.get(key) ?? {
        p50: [],
        p95: [],
        write: rows.map((r) => r.writeBytes).sort((a, b) => a - b)[steps >> 1],
        glyphs: rows.at(-1).glyphs,
        work: rows.at(-1).work,
      };
      entry.p50.push(times[steps >> 1]);
      entry.p95.push(times[Math.floor(steps * 0.95)]);
      samples.set(key, entry);
    }
  }
}
const median = (v) => [...v].sort((a, b) => a - b)[v.length >> 1];
for (const [key, e] of samples) {
  const [name, label] = key.split('|');
  console.log(
    `${name.padEnd(14)} ${label.padEnd(10)} p50 ${median(e.p50).toFixed(3)} [${Math.min(...e.p50).toFixed(3)}-${Math.max(...e.p50).toFixed(3)}] p95 ${median(e.p95).toFixed(3)} write ${(e.write / 1024).toFixed(0)} KB glyphs ${e.glyphs}${e.work === undefined ? '' : ` ${JSON.stringify(e.work)}`}`,
  );
}
