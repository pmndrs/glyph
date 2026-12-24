// The page Bombadil tests. It holds a model of every text, edits a retained Glyph scene to follow it, and after each
// frame compares that scene with a fresh one made from the model. Everything a run chose is in `log`.
//
// ?renderer=three|typegpu|pixi3d &backend=webgpu|webgl2 &seed=N &formats=slug,bitmap,msdf &carets=all|none (default: a sample) &pixels=N (compare every Nth
// frame) &loop=shape|render (Three: whether the page calls glyph.shape() itself) &fault=<name from faults.ts> &nudge=<pixels> &known=<names from known-faults.ts>
// &engine=flat (the flat engine draws, which needs a build with it) &fresh=retained (the fresh copies are the retained one's)
// &log=1 (send the log and the state to the server that serves the page)
import {
  activityOf,
  callEngine,
  switchEngine,
  observedErrors,
  resources,
  takeBackTrap,
  trapEngineAfter,
} from './instrument';

import { glyph, GlyphInputError, TextOffsetError, type TextPosition } from '@pmndrs/glyph';

import { ACTIONS, type World } from './actions';
import {
  checkCarets as judgeCarets,
  comparePixels,
  compareLayouts,
  onlyInvisibleBetween,
  missingLetter,
  whiteSpace,
  type LayoutDifference,
} from './checks';
import type { Backend, Format, Op, PageState, RendererName, Resources, TextModel } from './contract';
import { ENGINE_ROUNDING } from '../../bombadil/properties';
import { FAULTS_OF_LINES, plantedFault } from './faults';
import { loadStacks } from './fonts';
import type { KnownFault } from './known-faults';
import { ask, linesOf, QUESTIONS, spoil, type Select } from './lines';
import { chromium, judge, loadJudge, plain, type Judged } from './flat';
import { boundaries, editSpans, random, textModel } from './model';
import {
  isFlat,
  limitToFlat,
  patchedProperties,
  properties,
  type Stage,
  type StageRenderer,
  type StageText,
  type Stacks,
} from './stage';

const query = new URLSearchParams(location.search);
const rendererName = (query.get('renderer') ?? 'three') as RendererName;
const backend = (query.get('backend') ?? 'webgpu') as Backend;
const formats = (query.get('formats') ?? 'slug,bitmap').split(',') as Format[];
const seed = Number(query.get('seed') ?? 1);
const everyCaret = query.get('carets') === 'all';
const pixelsEvery = Number(query.get('pixels') ?? 1);
const fault = plantedFault(query.get('fault'));
/** How far `nudged-glyph` moves its glyph, in pixels. */
const nudge = Number(query.get('nudge') ?? 1 / 64);
const known = new Map(
  (query.get('known') ?? '')
    .split(',')
    .filter((name) => name !== '')
    .map((name) => [name as KnownFault, 0]),
);
if (query.get('engine') === 'flat') limitToFlat();
const freshIsRetained = query.get('fresh') === 'retained';
const sendsLog = query.get('log') === '1';

const IDLE_EVERY = 4;
const CARETS_PER_FRAME = 6;
const MOST_UNITS = 4_000;
const CALLBACK_FAILURE = 'thrown by a layout callback of the Bombadil page';

interface LiveText {
  model: TextModel;
  /** The model of the last frame, absent before the first. */
  drawn?: TextModel;
  readonly text: StageText;
}
interface Selection {
  readonly id: number;
  readonly anchor: number;
  readonly focus: number;
}
/** Decides its operations when its turn comes, from the texts as they are then. */
type Intent = () => readonly Op[];
interface Pending {
  readonly intent: Intent;
  readonly done: () => void;
}

const choose = random(seed);
const checking = random(seed ^ 0x5eed);
const log: (readonly Op[])[] = [];
const texts = new Map<number, LiveText>();
const unexpected: string[] = [];
const pending: Pending[] = [];
let nextId = 1;
let selection: Selection | undefined;
let goalX: number | undefined;
let scrollY = 0;
let running = false;
let stacks: Stacks;
let renderer: StageRenderer;
let live: Stage;
let stages = 0;
let failureProblem: string | null = null;
let provoked = 0;
let releasedFirst: Resources | null = null;

const view = document.querySelector<HTMLCanvasElement>('#view')!;
const keyboard = document.querySelector<HTMLTextAreaElement>('#keyboard')!;

let state: PageState = {
  ready: false,
  fatal: null,
  requested: 0,
  finished: 0,
  known: {},
  formats,
  engines: 1,
  leftOut: {
    compared: 0,
    drawn: 0,
    texts: 0,
    byChromium: 0,
    asked: 0,
    doubted: 0,
    undoubted: 0,
    undoubtedTexts: [],
    latest: [],
    reasons: {},
    frames: 0,
    empty: 0,
    unsteady: 0,
  },
  flat: null,
  ops: 0,
  texts: 0,
  layout: { compared: 0, structure: null, delta: 0, where: null },
  pixels: { checks: 0, lit: 0, different: 0, channel: 0, where: null, inexact: 0, largest: 0 },
  caret: { checked: 0, problem: null },
  fonts: { checked: 0, problem: null },
  spaces: { checked: 0, problem: null },
  lines: Object.fromEntries(
    QUESTIONS.map((question) => [question, { checked: 0, problem: null }]),
  ) as PageState['lines'],
  selection: null,
  errors: { uncaught: [], gpu: [], unexpected: [] },
  failures: { provoked: 0, problem: null },
  idle: { checks: 0, wasmCalls: 0, uploads: 0, uploadBytes: 0 },
  released: { checks: 0, first: null, latest: null },
};
const publishState = (next: Partial<PageState>): void => void (state = { ...state, ...next });

/** Whether the trigger of a known fault is to be avoided; counts it when it is. */
function avoids(name: KnownFault): boolean {
  const count = known.get(name);
  if (count === undefined) return false;
  known.set(name, count + 1);
  return true;
}

const message = (error: unknown): string =>
  error instanceof Error
    ? `${error.name}: ${error.message}${error instanceof AggregateError ? ` [${error.errors.map(message).join('; ')}]` : ''}`
    : String(error);

// ---- applying operations ----

const models = (): TextModel[] => Array.from(texts.values(), (entry) => entry.model);
const createStage = (): Stage => renderer.createStage(`bombadil-${String((stages += 1))}`);
const mount = (stage: Stage, model: TextModel): StageText => stage.add(properties(model, stacks), model.x, model.y);

function removeText(id: number): void {
  const entry = texts.get(id);
  if (entry === undefined) return;
  if (fault !== 'ghost-text') entry.text.dispose();
  texts.delete(id);
  if (selection?.id === id) selection = undefined;
}

/** The nearest caret stop at or after `offset`, as Glyph tells it. */
function snapped(entry: LiveText, offset: number): number {
  const inside = Math.max(0, Math.min(offset, entry.model.text.length));
  try {
    entry.text.object.caret({ offset: inside, affinity: 'downstream' });
    return inside;
  } catch (error) {
    if (error instanceof TextOffsetError) return error.after ?? 0;
    throw error;
  }
}

function select(id: number, anchor: number, focus: number): void {
  const entry = texts.get(id);
  if (entry === undefined) return;
  selection = { id, anchor: snapped(entry, anchor), focus: snapped(entry, focus) };
  if (fault === 'caret-drift') selection = { ...selection, focus: selection.focus + 1 };
}

function replaceText(entry: LiveText, start: number, end: number, insert: string): void {
  const { model } = entry;
  const text = model.text.slice(0, start) + insert + model.text.slice(end);
  const stale = fault === 'late-edit' && insert.length > 2;
  entry.text.object.replace(start, end, stale ? insert.slice(0, -1) : insert);
  entry.model = { ...model, text, spans: editSpans(model, start, end, insert) };
  if (selection?.id !== model.id) return;
  const caret = start + insert.length;
  select(model.id, caret, caret);
}

/** Gives a text input Glyph must refuse, and says what is wrong when it does not. */
function refuse(entry: LiveText, input: Extract<Op, { op: 'refuse' }>['input']): string | null {
  const { object } = entry.text;
  const { text } = entry.model;
  const stops = new Set(boundaries(text));
  const inside = Array.from({ length: text.length }, (_, offset) => offset).find((offset) => !stops.has(offset));
  if (input === 'inside-grapheme' && inside === undefined) return null;
  const offsets = input === 'inside-grapheme' || input === 'out-of-range';
  provoked += 1;
  try {
    if (fault === 'silent-refusal') return `${input} was accepted`;
    if (input === 'font-size') entry.text.update({ style: { ...entry.model.style, fontSize: -1 } });
    else if (input === 'width') entry.text.update({ constraints: { width: { mode: 'exact', size: Number.NaN } } });
    else if (input === 'max-lines') entry.text.update({ layout: { maxLines: 0 } });
    else if (input === 'inside-grapheme') object.replace(inside!, inside!, 'x');
    else object.replace(0, text.length + 1, 'x');
  } catch (error) {
    if (fault === 'half-applied') entry.text.update({ style: { ...entry.model.style, fontSize: 40 } });
    if (offsets ? error instanceof TextOffsetError : error instanceof GlyphInputError) return null;
    return `${input} threw ${message(error)}`;
  }
  return `${input} was accepted`;
}

interface FrameNotes {
  /** Times a throwing layout callback ran during the frame; each must come out of the frame as one error. */
  callbackRuns: number;
  readonly detach: (() => void)[];
  trap: number | undefined;
  /** The scene was emptied or something failed: compare pixels whatever the rate. */
  comparePixels: boolean;
}

function apply(op: Op, notes: FrameNotes): void {
  if (op.op === 'add') {
    nextId = Math.max(nextId, op.model.id + 1);
    texts.set(op.model.id, { model: op.model, text: mount(live, op.model) });
    return;
  }
  if (op.op === 'clear') {
    for (const id of [...texts.keys()]) removeText(id);
    notes.comparePixels = true;
    return;
  }
  if (op.op === 'recreate') return recreate();
  if (op.op === 'resize') return renderer.resize(op.width, op.height);
  if (op.op === 'scroll') return void (scrollY = op.y);
  if (op.op === 'trap') return void (notes.trap = op.after);
  // A logged operation may name a text that a shortened log no longer adds.
  const entry = texts.get(op.id);
  if (entry === undefined) return;
  switch (op.op) {
    case 'remove':
      return removeText(op.id);
    case 'replace':
      return replaceText(entry, op.start, op.end, op.insert);
    case 'set': {
      const { fontSize = 16 } = entry.model.style;
      entry.model = { ...entry.model, ...op.patch };
      const drawn =
        fault === 'stale-style' ? { ...entry.model, style: { ...entry.model.style, fontSize } } : entry.model;
      const update = patchedProperties(drawn, op.patch, stacks);
      if (Object.keys(update).length !== 0) entry.text.update(update);
      if ('x' in op.patch || 'y' in op.patch) entry.text.place(entry.model.x, entry.model.y);
      if ('text' in op.patch && selection?.id === op.id) select(op.id, selection.anchor, selection.focus);
      return;
    }
    case 'read':
      entry.text.object.measure();
      return;
    case 'select':
      return select(op.id, op.anchor, op.focus);
    case 'refuse':
      failureProblem ??= refuse(entry, op.input);
      notes.comparePixels = true;
      return;
    case 'layout-throws':
      return throwInLayout(entry, notes);
  }
}

function throwInLayout(entry: LiveText, notes: FrameNotes): void {
  const attach = entry.text.onLayout;
  if (attach === undefined) return;
  provoked += 1;
  attach(() => {
    notes.callbackRuns += 1;
    throw new Error(CALLBACK_FAILURE);
  });
  notes.detach.push(() => attach(undefined));
  notes.comparePixels = true;
  // A callback is told about a new layout only, so give it one.
  replaceText(entry, entry.model.text.length, entry.model.text.length, ' end');
  if (fault === 'spreading-failure') for (const other of texts.values()) if (other !== entry) other.text.place(-999, 0);
}

let firstSize: readonly [number, number] = [0, 0];

function recreate(): void {
  if (fault !== 'kept-handle') live.dispose();
  glyph.shape();
  renderer.resize(...firstSize);
  scrollY = 0;
  // A resize drops the page's own render target, and the next frame makes it again; it is there at every count.
  const empty = createStage();
  empty.draw(scrollY);
  empty.dispose();
  const latest = resources();
  releasedFirst ??= latest;
  publishState({ released: { checks: state.released.checks + 1, first: releasedFirst, latest } });
  live = createStage();
  plantGlyph(live, nudge);
  for (const entry of [...texts.values()])
    texts.set(entry.model.id, { model: entry.model, text: mount(live, entry.model) });
}

/** Says which engine draws what is published next. */
function drawFlat(on: boolean): void {
  if (isFlat()) switchEngine('pmndrs_glyph_flat_stand_in', on ? 1 : 0);
}

// ---- one frame ----

async function frame(batch: readonly Pending[]): Promise<void> {
  const notes: FrameNotes = { callbackRuns: 0, detach: [], trap: undefined, comparePixels: false };
  const applied: Op[] = [];
  for (const { intent } of batch) {
    let ops: readonly Op[] = [];
    try {
      ops = intent();
    } catch (error) {
      unexpected.push(`deciding: ${message(error)}`);
    }
    for (const op of ops) {
      applied.push(op);
      try {
        apply(op, notes);
      } catch (error) {
        unexpected.push(`${op.op}: ${message(error)}`);
      }
    }
  }
  if (freshIsRetained)
    for (const op of keepPlain()) {
      applied.push(op);
      apply(op, notes);
    }
  log.push(applied);
  send('log', applied);
  plantErrors();

  draw(notes);
  for (const entry of texts.values()) entry.drawn = entry.model;
  const pixelTurn = notes.comparePixels || log.length % pixelsEvery === 0;
  let drawn = pixelTurn ? await renderer.read() : undefined;
  if (drawn !== undefined) show(drawn);

  // Known fault of the retained engine: without the texts it touches, a new flat stage is compared in place of the live one.
  const alike = freshIsRetained
    ? comparable()
    : models().map((model): Judged & { readonly model: TextModel } => ({ model, expected: model, byChromium: false }));
  if (drawn !== undefined && alike.length !== texts.size) {
    const flat = createStage();
    try {
      for (const { model } of alike) mount(flat, model);
      const errors = flat.draw(scrollY);
      if (errors.length !== 0) unexpected.push(`new flat frame: ${errors.map(message).join('; ')}`);
      drawn = await renderer.read();
    } finally {
      flat.dispose();
    }
  }
  if (freshIsRetained) drawFlat(false);
  const fresh = createStage();
  plantGlyph(fresh, 0);
  try {
    const copies = alike.map(
      ({ expected, byChromium }) => [expected!.id, mount(fresh, expected!), byChromium] as const,
    );
    const layout = compareAllLayouts(
      copies.flatMap(([id, copy, byChromium]) => (byChromium ? [] : [[id, copy] as const])),
    );
    if (drawn !== undefined) {
      const errors = fresh.draw(scrollY);
      if (errors.length !== 0) unexpected.push(`fresh frame: ${errors.map(message).join('; ')}`);
      const expected = await renderer.read();
      let compared = comparePixels(drawn, expected, renderer.width);
      if (freshIsRetained && compared.channel > ENGINE_ROUNDING) {
        const steady = await nearestSteady(
          drawn,
          expected,
          alike.map((one) => one.expected!),
        );
        compared = comparePixels(drawn, steady, renderer.width);
        if (compared.channel <= ENGINE_ROUNDING)
          publishState({ leftOut: { ...state.leftOut, unsteady: state.leftOut.unsteady + 1 } });
      }
      const { checks, inexact, largest } = state.pixels;
      publishState({
        pixels: {
          ...compared,
          checks: checks + 1,
          inexact: inexact + (compared.different === 0 ? 0 : 1),
          largest: Math.max(largest, compared.channel),
        },
      });
    }
    publishState({ layout });
    // The retained engine answers `glyphs()` and the caret for the flat one, which says nothing about flat.
    if (!isFlat()) {
      checkFonts();
      checkSpaces();
      checkLines();
    }
  } finally {
    fresh.dispose();
    drawFlat(true);
  }
  if (!isFlat() && query.get('carets') !== 'none') checkCarets();
  if (log.length % IDLE_EVERY === 0) checkIdle();

  const errors = observedErrors();
  // The retained engine moves the caret on flat, so what it selects is not judged there.
  const entry = selection === undefined || isFlat() ? undefined : texts.get(selection.id);
  publishState({
    engines: isFlat() && freshIsRetained ? 2 : 1,
    flat: isFlat() ? callEngine('pmndrs_glyph_flat_stand_in_count') : null,
    ops: state.ops + applied.length,
    texts: texts.size,
    selection:
      selection === undefined || entry === undefined
        ? null
        : {
            ...selection,
            units: entry.model.text.length,
            onBoundary: selectionOnBoundary(entry.model.text, selection),
          },
    errors: { uncaught: [...errors.uncaught], gpu: [...errors.gpu], unexpected: [...unexpected] },
    failures: { provoked, problem: failureProblem },
    known: Object.fromEntries(known),
  });
}

function draw(notes: FrameNotes): void {
  if (notes.trap !== undefined) trapEngineAfter(notes.trap);
  const errors = live.draw(fault === 'shifted-frame' ? scrollY + 1 : scrollY);
  const trapped = notes.trap !== undefined && takeBackTrap();
  if (trapped) {
    provoked += 1;
    notes.comparePixels = true;
    if (!errors.some((error) => /trapped/u.test(message(error)))) {
      failureProblem ??= `a crash of the engine was reported as ${errors.map(message).join('; ') || 'nothing'}`;
    }
    // The frame after a crash draws every text again, without a setter.
    const next = live.draw(scrollY);
    if (next.length !== 0) failureProblem ??= `the frame after a crash threw ${next.map(message).join('; ')}`;
    return;
  }
  const told = errors.map(message).join('; ').split(CALLBACK_FAILURE).length - 1;
  if (notes.callbackRuns > 0 && (told !== notes.callbackRuns || errors.length !== 1)) {
    failureProblem ??= `${String(notes.callbackRuns)} layout callbacks threw and the frame threw ${errors.map(message).join('; ') || 'nothing'}`;
  }
  if (notes.callbackRuns === 0 && errors.length !== 0) unexpected.push(`frame: ${errors.map(message).join('; ')}`);
  for (const detach of notes.detach) detach();
}

function compareAllLayouts(copies: readonly (readonly [number, StageText])[]): PageState['layout'] {
  let worst: LayoutDifference = { structure: null, delta: 0, where: null };
  for (const [id, copy] of copies) {
    const { model, text } = texts.get(id)!;
    const found = compareLayouts(
      text.object.glyphs(),
      copy.object.glyphs(),
      (left, right) => onlyInvisibleBetween(model.text, left, right) && avoids('invisible-names-cluster'),
    );
    const named = { ...found, where: found.where === null ? null : `text ${String(id)}: ${found.where}` };
    if (found.structure !== null) {
      worst = { ...named, structure: `text ${String(id)}: ${found.structure}` };
      break;
    }
    if (found.delta > worst.delta) worst = named;
  }
  return { ...worst, compared: copies.length };
}

const alone = new Map<string, boolean>();
/** Whether a letter group has no missing glyph when it is a whole text of the same fonts. */
function drawnAlone({ format, order }: TextModel, grapheme: string): boolean {
  const key = `${format} ${order} ${grapheme}`;
  let drawn = alone.get(key);
  if (drawn === undefined) {
    const stage = createStage();
    try {
      const model: TextModel = {
        id: 0,
        text: grapheme,
        spans: [],
        format,
        order,
        style: {},
        layout: {},
        width: null,
        x: 0,
        y: 0,
      };
      drawn = mount(stage, model).object.glyphs().missingGlyphCount === 0;
    } finally {
      stage.dispose();
    }
    alone.set(key, drawn);
  }
  return drawn;
}

function checkFonts(): void {
  let { checked, problem } = state.fonts;
  for (const { model, text } of texts.values()) {
    let layout = text.object.glyphs();
    if (fault === 'lost-letter' && layout.glyphCount !== 0) {
      layout = { ...layout, missingGlyphCount: 1, glyphIds: layout.glyphIds.with(0, 0) };
    }
    if (layout.missingGlyphCount === 0) continue;
    checked += 1;
    const found = missingLetter(layout, model.text, (grapheme) => drawnAlone(model, grapheme));
    if (found !== null) problem ??= `text ${String(model.id)} ${JSON.stringify(model.text)}: ${found}`;
  }
  publishState({ fonts: { checked, problem } });
}

/** What today's engine should draw for each text the flat one drew, without the texts that cannot be compared. */
function comparable(): (Judged & { readonly model: TextModel })[] {
  const alike: (Judged & { readonly model: TextModel })[] = [];
  const reasons: Record<string, number> = { ...state.leftOut.reasons };
  for (const { model, text } of texts.values()) {
    const judged = judge(model, text.object, avoids, fault === 'moved-end');
    if (judged.reason === undefined) alike.push({ ...judged, model });
    else reasons[judged.reason] = (reasons[judged.reason] ?? 0) + 1;
  }
  const left = texts.size - alike.length;
  const others = Array.from(chromium.others);
  const undoubted = others.filter(([, { doubted }]) => !doubted);
  publishState({
    leftOut: {
      compared: state.leftOut.compared + 1,
      drawn: state.leftOut.drawn + texts.size,
      texts: state.leftOut.texts + left,
      byChromium: state.leftOut.byChromium + alike.filter(({ byChromium }) => byChromium).length,
      asked: chromium.asked.size,
      doubted: others.length - undoubted.length,
      undoubted: undoubted.length,
      undoubtedTexts: undoubted
        .slice(0, 6)
        .map(
          ([key, { ends, own }]) =>
            `${key}\n         Chromium ${JSON.stringify(ends)}\n         today    ${JSON.stringify(own)}`,
        ),
      latest: alike.flatMap(({ byChromium, expected }) => (byChromium ? [expected!] : [])),
      reasons,
      frames: state.leftOut.frames + (left === 0 ? 0 : 1),
      empty: state.leftOut.empty + (left > 0 && alike.length === 0 ? 1 : 0),
      unsteady: state.leftOut.unsteady,
    },
  });
  return alike;
}

/** How far the places of the two engines are apart, in pixels: less than the larger of these. */
const APART = [1 / 2048, 1 / 1024];

/**
 * Slug can turn a single pixel on or off when a letter moves by a thousandth of a pixel, in either engine. This takes for
 * each value the one nearest to `drawn` that today's engine draws with its texts moved that little.
 */
async function nearestSteady(drawn: Uint8Array, expected: Uint8Array, all: readonly TextModel[]): Promise<Uint8Array> {
  const least = expected.slice();
  const most = expected.slice();
  for (const moved of APART.flatMap((one) => [-one, one])) {
    const stage = createStage();
    try {
      for (const model of all) mount(stage, { ...model, x: model.x + moved });
      stage.draw(scrollY);
      const seen = await renderer.read();
      for (let at = 0; at < seen.length; at += 1) {
        least[at] = Math.min(least[at]!, seen[at]!);
        most[at] = Math.max(most[at]!, seen[at]!);
      }
    } finally {
      stage.dispose();
    }
  }
  return drawn.map((value, at) => Math.min(most[at]!, Math.max(least[at]!, value)));
}

/** Keeps every other text free of the known faults of today's engine, so that it is compared in full. */
function keepPlain(): Op[] {
  return Array.from(texts.values()).flatMap(({ model, text }): Op[] => {
    if (model.id % 2 !== 0) return [];
    const patch = plain(model, text.object.glyphs().minContentWidth);
    return patch === undefined ? [] : [{ op: 'set', id: model.id, patch }];
  });
}

/** What one layout shows without a fresh one, which finds the faults that both share. */
function checkLines(): void {
  const lines = { ...state.lines };
  for (const { model, text } of texts.values()) {
    const layout = text.object.glyphs();
    const marked: Select = (start, end) => text.object.rangeRects(start, end);
    for (const question of QUESTIONS) {
      const read = linesOf(
        model,
        ...(FAULTS_OF_LINES[question] === fault
          ? spoil(question, layout, marked, model.text)
          : ([layout, marked] as const)),
      );
      if (read === undefined) break;
      const { checked, problem } = ask(question, read, avoids);
      const before = lines[question];
      lines[question] = {
        checked: before.checked + checked,
        problem:
          before.problem ??
          (problem === null ? null : `text ${String(model.id)} ${JSON.stringify(model.text)}: ${problem}`),
      };
    }
  }
  publishState({ lines });
}

function checkSpaces(): void {
  let { checked, problem } = state.spaces;
  for (const { model, text } of texts.values()) {
    let layout = text.object.glyphs();
    if (fault === 'boxed-space') layout = { ...layout, glyphInkWidths: layout.glyphInkWidths.map(() => 5) };
    const found = whiteSpace(layout, model.text, model.layout.overflow === 'ellipsis');
    checked += found.checked;
    if (found.problem !== null) problem ??= `text ${String(model.id)} ${JSON.stringify(model.text)}: ${found.problem}`;
  }
  publishState({ spaces: { checked, problem } });
}

function checkCarets(): void {
  const entries = [...texts.values()];
  let { checked, problem } = state.caret;
  for (let count = 0; count < CARETS_PER_FRAME && entries.length !== 0; count += 1) {
    const { model, text } = everyCaret ? entries[count % entries.length]! : checking.pick(entries);
    const { object } = text;
    const asked =
      fault === 'hit-drift'
        ? Object.assign(Object.create(object) as typeof object, {
            caret: (position: TextPosition) => object.caret(position),
            hitTest: (point: { x: number; y: number }) =>
              object.move(object.hitTest(point), 'forward', 'grapheme').position,
            move: object.move.bind(object),
            rangeRects: object.rangeRects.bind(object),
          })
        : object;
    try {
      const found = judgeCarets(asked, model.text, checking, {
        every: everyCaret,
        mayOverlap: model.flow !== undefined || model.layout.dropCap !== undefined,
      });
      if (found !== null) problem ??= `text ${String(model.id)} ${JSON.stringify(model.text)}: ${found}`;
    } catch (error) {
      problem ??= `text ${String(model.id)} ${JSON.stringify(model.text)}: ${message(error)}`;
    }
    checked += 1;
  }
  publishState({ caret: { checked, problem } });
}

function selectionOnBoundary(text: string, { anchor, focus }: Selection): boolean {
  const stops = boundaries(text);
  return stops.includes(anchor) && stops.includes(focus);
}

/** Draws once so nothing is owed, then counts what a second, unchanged frame does. */
function checkIdle(): void {
  const errors = live.draw(scrollY);
  const spent = activityOf(() => {
    const [first] = texts.values();
    if (fault === 'busy-idle') first?.text.update({ style: { ...first.model.style, letterSpacing: Math.random() } });
    errors.push(...live.draw(scrollY));
  });
  if (errors.length !== 0) unexpected.push(`idle frame: ${errors.map(message).join('; ')}`);
  const viewportOnly = spent.wasmCalls === 0 && spent.uploads === 1 && spent.uploadBytes === 8;
  const counted = viewportOnly && avoids('viewport-upload') ? { wasmCalls: 0, uploads: 0, uploadBytes: 0 } : spent;
  publishState({ idle: { ...counted, checks: state.idle.checks + 1 } });
}

/** Planted fault `nudged-glyph`: one MSDF letter besides the texts, `right` pixels away from its place. */
function plantGlyph(stage: Stage, right: number): void {
  if (fault !== 'nudged-glyph') return;
  const model = { ...textModel(random(0), 0, ['msdf']), text: 'R', order: 'latin', layout: {}, width: null } as const;
  stage.add(properties({ ...model, style: { fontSize: 24, color: '#ffffff' } }, stacks), 300 + right, 300);
}

/** The browser may never report the error of a device that does nothing else, so this one fails again in every frame. */
let faultyDevice: GPUDevice | undefined;

function failAgain(device: GPUDevice): void {
  device.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.VERTEX });
  device.queue.submit([]);
}

function plantErrors(): void {
  if (faultyDevice !== undefined) failAgain(faultyDevice);
  if (log.length !== 3) return;
  if (fault === 'uncaught-error')
    setTimeout(() => {
      throw new Error('planted');
    });
  if (fault === 'rejected-promise') void Promise.reject(new Error('planted'));
  if (fault === 'gpu-error') {
    void navigator.gpu
      .requestAdapter()
      .then((adapter) => adapter!.requestDevice())
      .then((device) => {
        faultyDevice = device;
        failAgain(device);
      });
  }
}

function show(pixels: Uint8Array): void {
  const { width, height } = renderer;
  if (view.width !== width || view.height !== height) Object.assign(view, { width, height });
  const image = new ImageData(new Uint8ClampedArray(pixels), width, height);
  view.getContext('2d')!.putImageData(image, 0, 0);
}

// ---- the queue ----

function enqueue(intent: Intent): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  pending.push({ intent, done: resolve });
  publishState({ requested: state.requested + 1 });
  if (!running && state.ready) void run();
  return promise;
}

/** Everything that arrives while a frame is checked goes into the next frame together, as in a busy application. */
async function run(): Promise<void> {
  running = true;
  try {
    while (pending.length !== 0) {
      if (fault === 'stall' && log.length === 5) return;
      const batch = pending.splice(0);
      await frame(batch);
      publishState({ finished: state.finished + batch.length });
      send('state', state);
      for (const { done } of batch) done();
    }
  } catch (error) {
    publishState({ fatal: `${message(error)}\n${error instanceof Error ? (error.stack ?? '') : ''}` });
  } finally {
    running = false;
  }
}

let sending: Promise<unknown> = Promise.resolve();
function send(kind: 'log' | 'state', content: readonly Op[] | PageState): void {
  if (!sendsLog) return;
  const body = JSON.stringify(content);
  sending = sending.then(() => fetch(`/__bombadil/${kind}`, { method: 'POST', body }));
}

// ---- real input ----

type Unit = Parameters<StageText['object']['move']>[2];

function navigate(direction: Parameters<StageText['object']['move']>[1], unit: Unit, extend: boolean): readonly Op[] {
  const entry = selection === undefined ? undefined : texts.get(selection.id);
  if (selection === undefined || entry === undefined) return [];
  const vertical = direction === 'up' || direction === 'down';
  const from = { offset: selection.focus, affinity: 'downstream' } as const;
  const moved = entry.text.object.move(from, direction, unit, vertical ? goalX : undefined);
  goalX = vertical ? moved.goalX : undefined;
  const focus = moved.position.offset;
  return [{ op: 'select', id: selection.id, anchor: extend ? selection.anchor : focus, focus }];
}

/** Replaces the selection, or the grapheme on one side of it when it is empty and `erase` names a side. */
function type(insert: string, erase?: 'backward' | 'forward'): readonly Op[] {
  const entry = selection === undefined ? undefined : texts.get(selection.id);
  if (selection === undefined || entry === undefined || entry.model.text.length > MOST_UNITS) return [];
  let [start, end] = [selection.anchor, selection.focus].sort((left, right) => left - right) as [number, number];
  if (start === end && erase !== undefined) {
    const to = entry.text.object.move({ offset: start, affinity: 'downstream' }, erase, 'grapheme').position.offset;
    [start, end] = [Math.min(start, to), Math.max(start, to)];
  }
  return [{ op: 'replace', id: selection.id, start, end, insert }];
}

/** The text whose box is nearest a point of the canvas, and the caret there. */
function hit(x: number, y: number, only?: number): readonly [number, number] | undefined {
  let best: readonly [number, LiveText] | undefined;
  for (const entry of texts.values()) {
    if (only !== undefined && entry.model.id !== only) continue;
    const { width, height } = entry.text.object.measure();
    const outside = (at: number, size: number): number => Math.max(0, -at, at - size);
    const distance = outside(x - entry.model.x, width) + outside(y + scrollY - entry.model.y, height);
    if (best === undefined || distance < best[0]) best = [distance, entry];
  }
  if (best === undefined) return undefined;
  const { model, text } = best[1];
  return [model.id, text.object.hitTest({ x: x - model.x, y: y + scrollY - model.y }).offset];
}

function canvasSize(): readonly [number, number] {
  const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, Math.floor(value)));
  return [clamp(innerWidth, 320, 1024), clamp(innerHeight - 48, 240, 720)];
}

function listen(): void {
  let dragging: number | undefined;
  const point = (event: PointerEvent): readonly [number, number] => {
    const box = view.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  };
  view.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    keyboard.focus();
    const [x, y] = point(event);
    const { shiftKey } = event;
    void enqueue(() => {
      const found = hit(x, y);
      if (found === undefined) return [];
      const [id, focus] = found;
      dragging = id;
      goalX = undefined;
      return [{ op: 'select', id, anchor: shiftKey && selection?.id === id ? selection.anchor : focus, focus }];
    });
  });
  view.addEventListener('pointermove', (event) => {
    if (event.buttons === 0) return;
    const [x, y] = point(event);
    void enqueue(() => {
      const found = dragging === undefined ? undefined : hit(x, y, dragging);
      if (found === undefined || selection === undefined) return [];
      return [{ op: 'select', id: found[0], anchor: selection.anchor, focus: found[1] }];
    });
  });
  view.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      const { deltaY } = event;
      void enqueue(() => [{ op: 'scroll', y: Math.max(-100, Math.min(400, Math.round(scrollY + deltaY))) }]);
    },
    { passive: false },
  );
  window.addEventListener('resize', () => {
    void enqueue(() => {
      const [width, height] = canvasSize();
      return width === renderer.width && height === renderer.height ? [] : [{ op: 'resize', width, height }];
    });
  });
  keyboard.addEventListener('input', () => {
    const { value } = keyboard;
    keyboard.value = '';
    if (value !== '') void enqueue(() => type(value));
  });
  const arrows = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const;
  keyboard.addEventListener('keydown', (event) => {
    const { key, shiftKey, altKey } = event;
    const erase = key === 'Backspace' ? 'backward' : key === 'Delete' ? 'forward' : undefined;
    if (key in arrows) {
      const direction = arrows[key as keyof typeof arrows];
      const unit = direction === 'up' || direction === 'down' ? 'line' : altKey ? 'word' : 'grapheme';
      void enqueue(() => navigate(direction, unit, shiftKey));
    } else if (key === 'Home' || key === 'End') {
      void enqueue(() => navigate(key === 'Home' ? 'backward' : 'forward', 'line', shiftKey));
    } else if (erase !== undefined) void enqueue(() => type('', erase));
    else if (key === 'Enter') void enqueue(() => type('\n'));
    else return;
    event.preventDefault();
  });
}

// ---- start ----

async function createRenderer(): Promise<StageRenderer> {
  const canvas = document.querySelector<HTMLCanvasElement>('#gpu')!;
  if (rendererName === 'three')
    return (await import('./stage-three')).createThreeRenderer(canvas, backend, query.get('loop') !== 'render');
  if (rendererName === 'pixi3d') return (await import('./stage-pixi3d')).createPixi3DRenderer(canvas, backend);
  if (backend !== 'webgpu') throw new Error('TypeGPU text draws on WebGPU only');
  return (await import('./stage-typegpu')).createTypeGpuRenderer();
}

const world: World = {
  choose,
  formats,
  get models() {
    return models();
  },
  nextId: () => nextId++,
};

window.glyphBombadil = {
  get state() {
    return state;
  },
  log,
  actions: Object.keys(ACTIONS),
  act(name) {
    const action = ACTIONS[name];
    if (action === undefined) throw new Error(`unknown action ${name}`);
    return enqueue(() => action(world));
  },
  async replay(frames) {
    for (const ops of frames) await enqueue(() => ops);
    return state;
  },
};

async function boot(): Promise<void> {
  await glyph.init();
  [stacks, renderer] = await Promise.all([
    loadStacks(formats),
    createRenderer(),
    freshIsRetained ? loadJudge() : undefined,
  ]);
  if (isFlat() && rendererName !== 'three') throw new Error('the flat engine is drawn by Three.js only');
  drawFlat(true);
  firstSize = canvasSize();
  renderer.resize(...firstSize);
  // One decorated text of every format, drawn and released, so what is made once and shared is not counted as growth.
  live = createStage();
  for (const format of formats) {
    mount(live, { ...textModel(random(0), 0, [format]), style: { decoration: { underline: true } } });
  }
  live.draw(0);
  await renderer.read();
  if (query.get('empty') !== '1') {
    pending.push({ intent: () => [...ACTIONS['add']!(world), ...ACTIONS['add']!(world)], done: () => {} });
    publishState({ requested: 1 });
  }
  live.dispose();
  live = createStage();
  plantGlyph(live, nudge);
  listen();
  publishState({ ready: true });
  void run();
}

boot().catch((error: unknown) => publishState({ fatal: message(error) }));
