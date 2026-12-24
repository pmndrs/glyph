// Named page actions. Each turns seeded choices and the current model into concrete operations for the log.
import type { Format, Op, RefusedInput, TextModel, TextPatch } from './contract';
import {
  boundaries,
  column,
  flowing,
  moveBoxes,
  hasSizes,
  editLinked,
  isLinked,
  isTight,
  linked,
  tight,
  hasStrays,
  isColumn,
  ORDERS,
  paintSpan,
  paragraphLayout,
  paste,
  sizes,
  snippetFor,
  spanStyle,
  strayText,
  textModel,
  textStyle,
  width,
  withoutEffects,
  type Random,
} from './model.ts';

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
  const order = choose.pick(ORDERS);
  if (format === 'msdf' || format === model.format) return { format, order };
  const spans = model.spans.map((span) => ({ ...span, style: withoutEffects(span.style) }));
  return { format, order, style: withoutEffects(model.style), spans };
}

const isShortWords = ({ text }: TextModel): boolean => text.length <= LONGEST_TEXT && /\S/u.test(text);

/** Mostly grows or shrinks a word behind its first letter, so that it keeps its span. */
function editWord(world: World, model: TextModel): Op {
  if (world.choose.chance(0.3)) return edit('replace')(world, model);
  const { 0: word, index } = world.choose.pick([...model.text.matchAll(/\S+/gu)]);
  const stops = boundaries(model.text);
  const start = stops.find((stop) => stop > index)!;
  const end = stops.findLast((stop) => stop <= index + word.length)!;
  const insert = world.choose.pick(['', 'i', 'ord', 'WMm', 'WMwmGQ']);
  return { op: 'replace', id: model.id, start, end: Math.max(start, end), insert };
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
  /** Edits a text whose words have their own sizes, mostly so that a word moves to another line, or makes it one. */
  sizes: (world: World, model: TextModel): Op =>
    hasSizes(model) && isShortWords(model)
      ? editWord(world, model)
      : { op: 'set', id: model.id, patch: sizes(world.choose, model.format) },
  /** Changes letters of a text that runs through columns and around boxes, or makes it one. */
  flowing: (world: World, model: TextModel): Op => {
    if (model.flow === undefined || !isShortWords(model) || world.choose.chance(0.08))
      return { op: 'set', id: model.id, patch: flowing(world.choose, model) };
    if (world.choose.chance(0.2)) return editWord(world, model);
    if (world.choose.chance(0.3) && model.flow.regions.some(({ exclusions }) => exclusions?.length))
      return { op: 'set', id: model.id, patch: { flow: moveBoxes(world.choose, model.flow) } };
    const { 0: letter, index } = world.choose.pick([...model.text.matchAll(/[inW]|\S/gu)]);
    const stops = boundaries(model.text);
    const [start, end] = [
      stops.findLast((stop) => stop <= index)!,
      stops.find((stop) => stop >= index + letter.length)!,
    ];
    return { op: 'replace', id: model.id, start, end, insert: world.choose.pick(['i', 'n', 'W']) };
  },
  /** Edits a right-to-left text of one word per line, or makes it one. */
  column: (world: World, model: TextModel): Op =>
    isColumn(model) && model.text.length <= LONGEST_TEXT
      ? edit('replace')(world, model)
      : { op: 'set', id: model.id, patch: column(world.choose, model.style) },
  /** Edits long words in a narrow column, or makes a text of them. */
  tight: (world: World, model: TextModel): Op =>
    isTight(model) && model.text.length <= LONGEST_TEXT
      ? editWord(world, model)
      : { op: 'set', id: model.id, patch: tight(world.choose) },
  /** Edits words whose letters the font shapes together, mostly without a change of their number, or makes a text of them. */
  linked: (world: World, model: TextModel): Op =>
    isLinked(model) && /^[\x20-\x7e\u2013-\u201d]+$/u.test(model.text) && model.text.length <= LONGEST_TEXT
      ? { op: 'replace', id: model.id, ...editLinked(world.choose, model.text) }
      : { op: 'set', id: model.id, patch: linked(world.choose) },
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
  /** One small change that leaves most lines as they were, so that they only move. */
  nudge: set((choose, model) => {
    if (model.width !== null && model.flow === undefined && choose.chance(0.5))
      return { width: Math.max(8, model.width + choose.pick([-7, -2, -0.5, 0.5, 2, 7])) };
    const align = choose.pick(['start', 'center', 'end', 'justify'] as const);
    const wrap = choose.pick(['none', 'word', 'character'] as const);
    return { layout: { ...model.layout, ...(choose.chance(0.5) ? { wrap } : { align }) } };
  }),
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
  'sizes',
  'flowing',
  'column',
  'tight',
  'linked',
  'retext',
  'style',
  'span',
  'font',
  'direction',
] as const;

type Action = (world: World) => readonly Op[];

/** The texts some actions go on editing rather than make another one of. */
const OWN: Partial<Record<string, (model: TextModel) => boolean>> = {
  strays: ({ text }) => hasStrays(text),
  sizes: hasSizes,
  flowing: ({ flow }) => flow !== undefined,
  column: isColumn,
  tight: isTight,
  linked: isLinked,
};
const onText =
  (action: (world: World, model: TextModel) => Op, isOwn?: (model: TextModel) => boolean): Action =>
  (world) => {
    if (world.models.length === 0) return [add(world)];
    const own = isOwn === undefined ? [] : world.models.filter(isOwn);
    return [action(world, world.choose.pick(own.length > 0 && world.choose.chance(0.9) ? own : world.models))];
  };

export const ACTIONS: Readonly<Record<string, Action>> = {
  ...Object.fromEntries(Object.entries(ON_TEXT).map(([name, action]) => [name, onText(action, OWN[name])])),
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
