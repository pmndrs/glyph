// Named page actions. Each turns seeded choices and the current model into concrete operations for the log.
import type { Format, Op, RefusedInput, TextModel, TextPatch } from './contract';
import {
  boundaries,
  hasStrays,
  paintSpan,
  paragraphLayout,
  paste,
  snippetFor,
  spanStyle,
  strayText,
  textModel,
  textStyle,
  width,
  withoutEffects,
  type Random,
} from './model';

export interface World {
  readonly choose: Random;
  readonly formats: readonly Format[];
  /** Current models, in paint order. An action that returns several operations plans them all from here. */
  readonly models: readonly TextModel[];
  nextId(): number;
}

export const MOST_TEXTS = 7;
const LONGEST_TEXT = 320;

function range(choose: Random, text: string): readonly [number, number] {
  const stops = boundaries(text);
  const from = choose.below(stops.length);
  const to = Math.min(stops.length - 1, from + choose.below(choose.chance(0.2) ? stops.length : 6));
  return [stops[from]!, stops[to]!];
}

const add = (world: World): Op => ({ op: 'add', model: textModel(world.choose, world.nextId(), world.formats) });

function edit(kind: 'insert' | 'delete' | 'paste' | 'replace') {
  return ({ choose }: World, model: TextModel): Op => {
    const [start, end] = range(choose, model.text);
    // A text that has grown long only shrinks, so a run keeps its pace.
    const insert =
      kind === 'delete' || model.text.length > LONGEST_TEXT
        ? ''
        : kind === 'paste'
          ? paste(choose)
          : snippetFor(choose, model.text);
    const shrink = model.text.length > LONGEST_TEXT;
    return {
      op: 'replace',
      id: model.id,
      start: shrink ? 0 : start,
      end: shrink ? boundaries(model.text).find((stop) => stop > LONGEST_TEXT / 2)! : kind === 'insert' ? start : end,
      insert,
    };
  };
}

const set =
  (patch: (choose: Random, model: TextModel, world: World) => TextPatch) =>
  (world: World, model: TextModel): Op => ({ op: 'set', id: model.id, patch: patch(world.choose, model, world) });

function font(choose: Random, model: TextModel, world: World): TextPatch {
  const format = choose.pick(world.formats);
  const order = choose.pick(['latin', 'arabic', 'indic', 'bengali', 'cjk'] as const);
  if (format === 'msdf' || format === model.format) return { format, order };
  const spans = model.spans.map((span) => ({ ...span, style: withoutEffects(span.style) }));
  return { format, order, style: withoutEffects(model.style), spans };
}

/** Actions on one text. */
const ON_TEXT = {
  insert: edit('insert'),
  delete: edit('delete'),
  paste: edit('paste'),
  replace: edit('replace'),
  /** Line breaks typed at the end, which change nothing that is drawn. */
  breaks: ({ choose }: World, { id, text }: TextModel): Op => ({
    op: 'replace',
    id,
    start: text.length,
    end: text.length,
    insert: text.length > LONGEST_TEXT ? 'x' : choose.pick(['\n', ' \n']).repeat(1 + choose.below(20)),
  }),
  /** Edits a text that holds marks without a letter, or makes it one. */
  strays: (world: World, model: TextModel): Op =>
    hasStrays(model.text) && model.text.length <= LONGEST_TEXT
      ? edit('replace')(world, model)
      : { op: 'set', id: model.id, patch: { text: strayText(world.choose), spans: [] } },
  retext: set((choose) => ({ text: paste(choose), spans: [] })),
  style: set((choose, model) => ({ style: textStyle(choose, model.format) })),
  span: set((choose, model) => {
    const [start, end] = range(choose, model.text);
    return { spans: start === end ? [] : paintSpan(model, start, end, spanStyle(choose, model.format)) };
  }),
  font: set(font),
  direction: set((choose, model) => ({
    style: { ...model.style, direction: choose.pick(['auto', 'ltr', 'rtl'] as const) },
  })),
  width: set((choose) => ({ width: width(choose) })),
  align: set((choose) => ({ layout: paragraphLayout(choose) })),
  move: set((choose) => ({ x: 8 + choose.below(400) + 0.5, y: 8 + choose.below(420) })),
  read: (_world: World, model: TextModel): Op => ({ op: 'read', id: model.id }),
  refuse: ({ choose }: World, model: TextModel): Op => ({
    op: 'refuse',
    id: model.id,
    input: choose.pick<RefusedInput>(['font-size', 'width', 'max-lines', 'inside-grapheme', 'out-of-range']),
  }),
} as const;

const PLAIN = [
  'insert',
  'delete',
  'paste',
  'replace',
  'breaks',
  'strays',
  'retext',
  'style',
  'span',
  'font',
  'direction',
] as const;

type Action = (world: World) => readonly Op[];

const onText =
  (action: (world: World, model: TextModel) => Op): Action =>
  (world) =>
    world.models.length === 0 ? [add(world)] : [action(world, world.choose.pick(world.models))];

export const ACTIONS: Readonly<Record<string, Action>> = {
  ...Object.fromEntries(Object.entries(ON_TEXT).map(([name, action]) => [name, onText(action)])),
  add: (world) =>
    world.models.length < MOST_TEXTS ? [add(world)] : [{ op: 'remove', id: world.choose.pick(world.models).id }],
  remove: (world) => (world.models.length === 0 ? [] : [{ op: 'remove', id: world.choose.pick(world.models).id }]),
  /** Several texts changed within one frame, one change each, some read in between. */
  burst: (world) =>
    world.models.flatMap((model) => {
      if (world.choose.chance(0.3)) return [];
      const change = ON_TEXT[world.choose.pick(PLAIN)](world, model);
      return world.choose.chance(0.3) ? [change, { op: 'read', id: model.id }] : [change];
    }),
  clear: () => [{ op: 'clear' }],
  recreate: () => [{ op: 'recreate' }],
  'layout-throws': (world) =>
    world.models.length === 0 ? [] : [{ op: 'layout-throws', id: world.choose.pick(world.models).id }],
  /** The engine crashes in one of the calls that draw this edit. */
  trap: (world) =>
    world.models.length === 0
      ? []
      : [ON_TEXT.insert(world, world.choose.pick(world.models)), { op: 'trap', after: world.choose.below(6) }],
};
