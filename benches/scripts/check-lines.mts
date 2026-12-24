/* @workflow { "name": "benchmark:lines", "summary": "Ask of many fresh random layouts whether each is right by itself: full lines, whole words, alignment, sizes, selection, boxes and limits.", "requirements": "Built @pmndrs/glyph. --seed, --texts and --show=<faults of each question>, which are shortened first. --known=<names> are counted instead of reported, --strict knows none. --plant=<question> spoils every layout for that question of src/bombadil/lines.ts and requires that it is found.", "writes": "none" } */
// The questions are those of `src/bombadil/lines.ts`, which the browser suite asks of its edited texts. This lays each
// text of the same model out once, in Node, and reaches many more layouts a minute.
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';

import { bitmap, createFontStack, glyph, type GlyphLayoutInspection } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';

import type { FontOrder, TextModel } from '../src/bombadil/contract.ts';
import { ask, linesOf, QUESTIONS, spoil, type Lines, type Question } from '../src/bombadil/lines.ts';
import { column, flowing, random, sizes, textModel } from '../src/bombadil/model.ts';
import { properties } from '../src/bombadil/stage.ts';
import { requireKnownFaults } from './support/known-faults.mts';

const { values: options } = parseArgs({
  options: {
    seed: { type: 'string', default: '1' },
    texts: { type: 'string', default: '20000' },
    show: { type: 'string', default: '3' },
    known: {
      type: 'string',
      default:
        'rtl-space-break,marked-space-hangs,invisible-hides-break,space-starts-line,justified-end-at-left,ellipsis-ignores-indent,empty-line-left-out,flow-without-width,invisible-takes-spacing,exact-gap,wide-space-takes-room,mixed-beside-box,indent-past-place,word-over-box,wide-line-start',
    },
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
await requireKnownFaults(known.keys());
const avoids = (name: string): boolean => {
  const count = known.get(name);
  if (count !== undefined) known.set(name, count + 1);
  return count !== undefined;
};
const found = new Map<Question, { model: TextModel; detail: string }[]>();
const asked = new Map<Question, number>();
const planted = options.plant as Question | undefined;
let lines = 0;
let refused = 0;

/** Calls `read` with the lines of a fresh text, or answers undefined when the engine refuses the text. */
function withLines<Result>(
  model: TextModel,
  read: (lines: Lines | undefined, layout: GlyphLayoutInspection) => Result,
): Result | undefined {
  let text;
  let layout;
  try {
    text = handle.createText(
      properties(model, ((_: string, order: FontOrder) => stacks.get(order)!) as never) as never,
    );
    layout = text.glyphs();
  } catch {
    text?.dispose();
    return undefined;
  }
  try {
    return read(linesOf(model, layout, text.rangeRects.bind(text)), layout);
  } finally {
    text.dispose();
  }
}

function problemOf(question: Question, model: TextModel): string | null {
  return (
    withLines(model, (read) => (read === undefined ? null : ask(question, read, (name) => known.has(name)).problem)) ??
    null
  );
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
  const changed: TextModel = { ...made, ...change?.(choose, made) };
  // Regions have a width of their own, so a flow needs none.
  const model = changed.flow !== undefined && choose.chance(0.2) ? { ...changed, width: null } : changed;
  const read = withLines(model, (own, layout) => {
    lines += layout.lineCount;
    if (own === undefined) return true;
    const all = planted === undefined ? own : linesOf(model, ...spoil(planted, layout, own.select, model.text))!;
    for (const question of planted === undefined ? QUESTIONS : [planted]) {
      const { checked, problem } = ask(question, all, avoids);
      asked.set(question, (asked.get(question) ?? 0) + checked);
      if (problem !== null) found.set(question, [...(found.get(question) ?? []), { model, detail: problem }]);
    }
    return true;
  });
  if (read === undefined) refused += 1;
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
