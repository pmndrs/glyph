// Lays out random texts of the Bombadil model in Node, each once, and asks the questions of `src/bombadil/lines.ts`.
// It reaches many more layouts a minute than the browser suite, which asks the same of its edited texts.
//
// node scripts/check-lines.mts [--seed=N] [--texts=N] [--show=N] [--strict] [--known=<names>] [--plant=<question>]
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';

import { bitmap, createFontStack, glyph, type GlyphLayoutInspection } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';

import type { FontOrder, TextModel } from '../src/bombadil/contract.ts';
import { ask, linesOf, QUESTIONS, spoil, type Question } from '../src/bombadil/lines.ts';
import { column, flowing, random, sizes, textModel } from '../src/bombadil/model.ts';
import { properties } from '../src/bombadil/stage.ts';

const { values: options } = parseArgs({
  options: {
    seed: { type: 'string', default: '1' },
    texts: { type: 'string', default: '20000' },
    show: { type: 'string', default: '3' },
    known: { type: 'string', default: 'rtl-space-break,gap-under-box,marked-space-hangs,invisible-hides-break' },
    strict: { type: 'boolean', default: false },
    plant: { type: 'string' },
  },
});
const FONTS: Readonly<Record<FontOrder, string>> = {
  latin: 'fixtures/rendering/inter',
  arabic: 'fixtures/rendering/amiri',
  indic: 'fixtures/rendering/noto-sans-devanagari',
  bengali: 'bombadil/fixtures/noto-sans-bengali',
  cjk: 'fixtures/rendering/noto-sans-cjk-showcase',
  hangul: 'bombadil/fixtures/noto-sans-hangul',
};

await glyph.init();
const orders = Object.keys(FONTS) as FontOrder[];
const faces = await Promise.all(
  orders.map(async (order) => {
    const path = (end: string): URL => new URL(`../${FONTS[order]}-bitmap-16-32.font.glb${end}`, import.meta.url);
    const bytes = await readFile(path('.gz')).then(gunzipSync, () => readFile(path('')));
    const face = glyph.fontFace(new Blob([bytes]), { format: bitmap({ strikes: [16, 32] }) });
    await face.load();
    return face;
  }),
);
const stacks = new Map(
  orders.map((order, index) => [order, createFontStack(faces[index]!, ...faces.filter((_, other) => other !== index))]),
);

const handle = glyph.handle('check-lines', ThreeConfig);
const choose = random(Number(options.seed));
const known = new Map(options.strict ? [] : options.known.split(',').map((name) => [name, 0]));
const avoids = (name: string): boolean => {
  const count = known.get(name);
  if (count !== undefined) known.set(name, count + 1);
  return count !== undefined;
};
const found = new Map<Question, { model: TextModel; detail: string }[]>();
const asked = new Map<Question, number>();
let lines = 0;
let refused = 0;

function layoutOf(model: TextModel): GlyphLayoutInspection | undefined {
  try {
    const text = handle.createText(
      properties(model, ((_: string, order: FontOrder) => stacks.get(order)!) as never) as never,
    );
    try {
      return text.glyphs();
    } finally {
      text.dispose();
    }
  } catch {
    return undefined;
  }
}

function problemOf(question: Question, model: TextModel): string | null {
  const layout = layoutOf(model);
  const read = layout && linesOf(model, layout);
  return read === undefined ? null : ask(question, read, (name) => known.has(name)).problem;
}

/** The smallest model that keeps the same question broken: fewer characters, spans, and settings. */
function shrink(question: Question, model: TextModel): TextModel {
  const without = <T extends object>(value: T): T[] =>
    Object.keys(value).map((key) => Object.fromEntries(Object.entries(value).filter(([name]) => name !== key)) as T);
  for (;;) {
    const { text, spans, style, layout, flow, ...rest } = model;
    const flows = flow === undefined ? {} : { flow };
    const boxes = flow?.regions.flatMap((region, index) =>
      (region.exclusions ?? []).map((box) => ({
        regions: flow.regions.map((one, at) =>
          at === index ? { ...one, exclusions: one.exclusions!.filter((other) => other !== box) } : one,
        ),
      })),
    );
    const smaller = [
      ...without(style).map((next) => ({ ...rest, ...flows, text, spans, style: next, layout })),
      ...without(layout).map((next) => ({ ...rest, ...flows, text, spans, style, layout: next })),
      ...spans.map((_, at) => ({ ...rest, ...flows, text, spans: spans.toSpliced(at, 1), style, layout })),
      ...(boxes ?? []).map((next) => ({ ...rest, flow: next, text, spans, style, layout })),
      ...Array.from({ length: text.length }, (_, at) => ({
        ...rest,
        ...flows,
        text: text.slice(0, at) + text.slice(at + 1),
        spans: spans
          .map((one) => ({ ...one, start: one.start - Number(one.start > at), end: one.end - Number(one.end > at) }))
          .filter(({ start, end }) => end > start),
        style,
        layout,
      })),
    ].find((next) => problemOf(question, next) !== null);
    if (smaller === undefined) return model;
    model = smaller;
  }
}
for (let id = 1; id <= Number(options.texts); id += 1) {
  const made = textModel(choose, id, ['bitmap']);
  const change = choose.pick([undefined, flowing, flowing, column, (one: typeof choose) => sizes(one, 'bitmap')]);
  const model: TextModel = { ...made, ...change?.(choose, made) };
  const layout = layoutOf(model);
  if (layout === undefined) {
    refused += 1;
    continue;
  }
  lines += layout.lineCount;
  const read = linesOf(model, options.plant === undefined ? layout : spoil(options.plant as Question, layout));
  if (read === undefined) continue;
  for (const question of QUESTIONS) {
    const { checked, problem } = ask(question, read, avoids);
    asked.set(question, (asked.get(question) ?? 0) + checked);
    if (problem !== null) found.set(question, [...(found.get(question) ?? []), { model, detail: problem }]);
  }
}

process.stdout.write(
  `${options.texts} texts, ${String(lines)} lines, ${String(refused)} refused, seed ${options.seed}\n`,
);
for (const question of QUESTIONS) {
  const faults = (found.get(question) ?? []).toSorted((one, other) => one.model.text.length - other.model.text.length);
  const count = `asked ${String(asked.get(question) ?? 0)} times`;
  process.stdout.write(
    `${faults.length === 0 ? 'ok  ' : 'FAIL'} ${question}: ${count}, ${String(faults.length)} texts broken\n`,
  );
  const shown = new Set<string>();
  for (const { model, detail } of faults) {
    if (shown.size === Number(options.show)) break;
    const small = options.plant === undefined ? shrink(question, model) : model;
    const { format: _format, x: _x, y: _y, id: _id, ...kept } = small;
    const line = `     ${problemOf(question, small) ?? detail}\n       ${JSON.stringify(kept)}\n`;
    if (!shown.has(line)) process.stdout.write(line);
    shown.add(line);
  }
}
for (const [name, count] of known) if (count > 0) process.stdout.write(`known fault ${name}, ${String(count)} times\n`);
const broken = options.plant === undefined ? found.size > 0 : !found.has(options.plant as Question);
process.exitCode = broken ? 1 : 0;
handle.dispose();
