/* @workflow { "name": "benchmark:edits", "summary": "Edit many random texts with the actions of the browser suite and require of each drawn edit that it raises no error and stands where a fresh text does.", "requirements": "Built @pmndrs/glyph. --seed, --texts, --edits=<edits of each text> and --show=<faults of each kind>. --known=<names> are counted instead of reported, --strict knows none. --plant leaves every fifth edit out of the text and requires that this is found.", "writes": "none; each fault is printed as a log that benchmark:bombadil-replay repeats" } */
// The browser suite compares pixels and asks far more of a frame. This only lays out, in Node, and reaches many more
// edits a minute, such as those that move a line and keep its letters.
import { parseArgs } from 'node:util';

import { glyph, type GlyphLayoutInspection } from '@pmndrs/glyph';
import { ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';

import { ACTIONS } from '../src/bombadil/actions.ts';
import { compareLayouts, onlyInvisibleBetween } from '../src/bombadil/checks.ts';
import type { Op, TextModel } from '../src/bombadil/contract.ts';
import { editSpans, random, textModel } from '../src/bombadil/model.ts';
import { patchedProperties, properties } from '../src/bombadil/stage.ts';
import { loadNodeStacks } from './support/bombadil-node.mts';
import { requireKnownFaults } from './support/known-faults.mts';

const { values: options } = parseArgs({
  options: {
    seed: { type: 'string', default: '1' },
    texts: { type: 'string', default: '5000' },
    edits: { type: 'string', default: '6' },
    show: { type: 'string', default: '2' },
    known: { type: 'string', default: 'invisible-names-cluster' },
    strict: { type: 'boolean', default: false },
    plant: { type: 'boolean', default: false },
  },
});
const EDITS = [
  'insert delete paste replace breaks strays sizes sizes flowing flowing column tight tight retext style span font',
  'direction width align nudge nudge nudge nudge nudge',
].flatMap((names) => names.split(' '));
/** What rounding may move a glyph, as in the browser suite. */
const POSITION_ROUNDING = 0.01;
/** Characters that draw nothing and take no room. */
const INVISIBLE_PAIR = /[\p{Cf}\u034f]{2}/u;

const known = options.strict || options.known === '' ? [] : options.known.split(',');
await requireKnownFaults(known);
const stacks = await loadNodeStacks();
const scene = new THREE.Scene();
let handle = glyph.handle('check-edits', ThreeConfig);
const choose = random(Number(options.seed));

type Text = ReturnType<typeof handle.createText>;
const mount = (model: TextModel): Text => {
  const text = handle.createText(properties(model, stacks) as never);
  scene.add(text);
  return text;
};
/** What `renderer.render()` does to a scene. */
function draw(): void {
  scene.updateMatrixWorld();
  scene.onBeforeRender(...([] as never as Parameters<typeof scene.onBeforeRender>));
  scene.onAfterRender(...([] as never as Parameters<typeof scene.onAfterRender>));
}

const seen = { known: 0, edits: 0, moved: 0, movedPairs: 0 };
/** Counts the lines that hold the same text as before in another place, which the engine does not break anew. */
function countMoved(text: string, before: GlyphLayoutInspection, after: GlyphLayoutInspection): void {
  const lines = (all: GlyphLayoutInspection): Map<string, string> =>
    new Map(
      Array.from({ length: all.lineCount }, (_, line) => {
        const first = all.lineGlyphStarts[line]!;
        return [
          `${String(all.lineTextStarts[line])}-${String(all.lineTextEnds[line])}`,
          `${String(all.x[first])} ${String(all.lineBaselines[line])}`,
        ];
      }),
    );
  const old = lines(before);
  for (const [range, place] of lines(after)) {
    if (!old.has(range) || old.get(range) === place) continue;
    seen.moved += 1;
    if (INVISIBLE_PAIR.test(text.slice(...(range.split('-').map(Number) as [number, number])))) seen.movedPairs += 1;
  }
}

function apply(text: Text, model: TextModel, op: Op): TextModel {
  if (op.op === 'replace') {
    text.replace(op.start, op.end, op.insert);
    const { start, end, insert } = op;
    return {
      ...model,
      text: model.text.slice(0, start) + insert + model.text.slice(end),
      spans: editSpans(model, start, end, insert),
    };
  }
  if (op.op !== 'set') throw new Error(`${op.op} is no edit of a text`);
  const next = { ...model, ...op.patch };
  text.set(patchedProperties(next, op.patch, stacks) as never);
  return next;
}

/** What is wrong with a frame that was just edited, or null. */
function problemOf(text: Text, model: TextModel): string | null {
  const fresh = mount(model);
  try {
    draw();
    const { structure, delta, where } = compareLayouts(
      text.glyphs(),
      fresh.glyphs(),
      (left, right) =>
        known.includes('invisible-names-cluster') &&
        onlyInvisibleBetween(model.text, left, right) &&
        (seen.known += 1) > 0,
    );
    return structure ?? (delta > POSITION_ROUNDING ? `${where!} (${String(delta)})` : null);
  } catch (error) {
    return messageOf(error);
  } finally {
    scene.remove(fresh);
    fresh.dispose();
  }
}

/** The message of an error, with those it gathers. A text quoted in it is left out. */
const messageOf = (error: unknown): string =>
  error instanceof AggregateError ? error.errors.map(messageOf).join('; ') : String(error).replace(/ ".*"/su, '');
/** A fault without its numbers. */
const kindOf = (problem: string): string => problem.replaceAll(/[\d.-]+/gu, 'N');
const found = new Map<string, { problem: string; frames: Op[] }[]>();
for (let id = 1; id <= Number(options.texts); id += 1) {
  let model = textModel(choose, id, ['bitmap']);
  const frames: Op[] = [{ op: 'add', model }];
  let text: Text;
  try {
    text = mount(model);
    draw();
  } catch (error) {
    // The model makes valid texts only, so a refusal is a fault.
    const problem = `a new text: ${messageOf(error)}`;
    found.set(kindOf(problem), [...(found.get(kindOf(problem)) ?? []), { problem, frames }]);
    handle.dispose();
    handle = glyph.handle(`check-edits ${String(id)}`, ThreeConfig);
    scene.clear();
    continue;
  }
  for (let edit = 0; edit < Number(options.edits); edit += 1) {
    const world = { choose, formats: ['bitmap'] as const, models: [model], nextId: () => id };
    const [op] = ACTIONS[choose.pick(EDITS)]!(world);
    frames.push(op!);
    const before = text.glyphs();
    const was = model;
    model = apply(text, model, op!);
    if (options.plant && seen.edits % 5 === 0) apply(text, model, { op: 'set', id, patch: { ...was } });
    seen.edits += 1;
    const problem = problemOf(text, model);
    if (problem !== null) {
      found.set(kindOf(problem), [...(found.get(kindOf(problem)) ?? []), { problem, frames }]);
      break;
    }
    if (op!.op === 'set') countMoved(model.text, before, text.glyphs());
  }
  scene.remove(text);
  text.dispose();
}
handle.dispose();

const total = [...found.values()].reduce((sum, faults) => sum + faults.length, 0);
process.stdout.write(
  `${String(seen.edits)} edits of ${options.texts} texts, seed ${options.seed}: ${String(seen.moved)} lines moved without other letters, ${String(seen.movedPairs)} of them with two characters in a row that draw nothing\n` +
    `${total === 0 ? 'ok  ' : 'FAIL'} an edit equals a fresh text: ${String(total)} broken\n`,
);
if (!options.plant)
  for (const faults of found.values()) {
    process.stdout.write(`     ${String(faults.length)} times such as\n`);
    const size = ({ frames }: { frames: Op[] }): number => JSON.stringify(frames).length;
    for (const { problem, frames } of faults.toSorted((a, b) => size(a) - size(b)).slice(0, Number(options.show)))
      process.stdout.write(`     ${problem}\n${frames.map((op) => `${JSON.stringify([op])}\n`).join('')}`);
  }
if (seen.known > 0) process.stdout.write(`known fault invisible-names-cluster, ${String(seen.known)} times\n`);
process.exitCode = total > 0 === options.plant ? 0 : 1;
