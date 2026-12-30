import { createWorld, relation, trait } from 'koota';

import { fullOf } from './full.js';
import { HOME } from './home.js';
import { microFile } from './micro-file.js';
import samples from './samples.json' with { type: 'json' };
import { ISLANDS, LIVE, STOPS, type Exhibit, type IslandData, type Param } from './islands/index.js';

export { LIVE, type Param } from './islands/index.js';
export type Values = Readonly<Record<string, number | string>>;

/** The libraries a reader may be writing for. The first is what the page opens with. */
export const FRAMEWORKS = [
  { id: 'three', title: 'Three.js' },
  { id: 'react', title: 'React' },
  { id: 'vue', title: 'Vue' },
  { id: 'typegpu', title: 'TypeGPU' },
  { id: 'pixi', title: 'PixiJS' },
  { id: 'pixi-react', title: 'Pixi React' },
] as const;
export type Framework = (typeof FRAMEWORKS)[number]['id'];
/** What holds for the whole page rather than for one place on it. */
export const view: { framework: Framework; open: string | undefined; rev: number } = {
  framework: 'three',
  /** The exhibit whose code is shown whole. */
  open: undefined,
  rev: 0,
};

export const Island = trait(() => ({ data: undefined as unknown as IslandData }));
export const Stop = trait(() => ({ data: undefined as unknown as Exhibit }));
/** Where a reader is asked to look: `type/text` for an exhibit, `type` for an island. */
export const Address = trait({ id: '', number: '' });
/** What a visitor or an agent has changed. `code` replaces the exhibit's own while it is set. */
export const Edited = trait(() => ({ values: {} as Values, code: undefined as string | undefined, rev: 0 }));
export const Focused = trait();
export const PartOf = relation({ exclusive: true });

export const world = createWorld();
type Entity = ReturnType<typeof world.spawn>;
export const places = new Map<string, Entity>();

for (const [index, data] of ISLANDS.entries())
  places.set(data.slug, world.spawn(Island({ data }), Address({ id: data.slug, number: String(index + 1) })));
for (const { id, island, exhibit, number } of STOPS.values())
  places.set(
    id,
    world.spawn(
      Stop({ data: exhibit }),
      Address({ id, number }),
      Edited({
        values: Object.fromEntries(exhibit.params.map(({ name, value }) => [name, value])),
        code: undefined,
        rev: 0,
      }),
      PartOf(places.get(island.slug)!),
    ),
  );

const decimals = (step = 0.01): number => (String(step).split('.')[1] ?? '').length;
export const shown = ({ step, value }: Param, now: number | string): string =>
  typeof value === 'number' ? Number(now).toFixed(decimals(step)) : String(now);

/** The value a parameter takes when it is given one, or why it cannot take it. */
export function settle(
  param: Param,
  value: unknown,
): { readonly value: number | string } | { readonly problem: string } {
  const { name, min = -Infinity, max = Infinity, step = 0.01, options } = param;
  if (typeof param.value === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value))
      return { problem: `${name} takes a number from ${min} to ${max}` };
    return { value: Number((Math.round(Math.min(max, Math.max(min, value)) / step) * step).toFixed(4)) };
  }
  return options!.includes(String(value))
    ? { value: String(value) }
    : { problem: `${name} is one of ${options!.join(', ')}` };
}

const exhibit = (id: string): Entity | string => {
  const entity = places.get(id);
  return entity?.has(Stop) ? entity : `there is no exhibit "${id}"; they are ${[...STOPS.keys()].join(', ')}`;
};

/** Clicks, drags, keys, addresses and agents all come through these. A string says why nothing was done. */
export const actions = {
  focus(id: string | null): string | undefined {
    const next = id === null ? undefined : places.get(id);
    if (id !== null && next === undefined)
      return `there is no place "${id}"; they are ${[...places.keys()].join(', ')}`;
    for (const entity of world.query(Focused)) if (entity !== next) entity.remove(Focused);
    if (next !== undefined && !next.has(Focused)) next.add(Focused);
    return undefined;
  },
  set(id: string, changes: Readonly<Record<string, unknown>>): string | undefined {
    const entity = exhibit(id);
    if (typeof entity === 'string') return entity;
    const { data } = entity.get(Stop)!;
    const now = entity.get(Edited)!;
    const values: Record<string, number | string> = { ...now.values };
    for (const [name, given] of Object.entries(changes)) {
      const param = data.params.find((one) => one.name === name);
      if (param === undefined)
        return `"${id}" has no parameter "${name}"; it has ${data.params.map((one) => one.name).join(', ') || 'none'}`;
      const made = settle(param, given);
      if ('problem' in made) return made.problem;
      values[name] = made.value;
    }
    if (Object.entries(values).every(([name, value]) => now.values[name] === value)) return undefined;
    entity.set(Edited, { ...now, values, rev: now.rev + 1 });
    return undefined;
  },
  /** Puts other code on the board, or the exhibit's own back. */
  write(id: string, code: string | undefined): string | undefined {
    const entity = exhibit(id);
    if (typeof entity === 'string') return entity;
    if (code !== undefined && !runs(id))
      return `the code of "${id}" is for another program than this page, so it cannot be run here`;
    if (code !== undefined && code.length > 6000) return 'that is more than 6,000 characters';
    const now = entity.get(Edited)!;
    // What is written is Three.js, since that is what draws the page, so that is what the board turns to.
    if (code !== undefined) actions.use('three');
    if (now.code !== code) entity.set(Edited, { ...now, code, rev: now.rev + 1 });
    return undefined;
  },
  /** Shows all code for another library. */
  use(framework: string): string | undefined {
    const found = FRAMEWORKS.find((one) => one.id === framework);
    if (found === undefined)
      return `there is no code for "${framework}"; there is for ${FRAMEWORKS.map((one) => one.id).join(', ')}`;
    if (view.framework !== found.id) {
      view.framework = found.id;
      view.rev += 1;
    }
    return undefined;
  },
};

export const focused = (): string | null => world.queryFirst(Focused)?.get(Address)?.id ?? null;
/** The island a place belongs to, or is. */
export const islandOf = (id: string): string => id.split('/')[0]!;

interface Version {
  readonly code?: string;
  readonly show?: readonly (readonly number[])[];
  readonly missing?: string;
}
const versions = samples as Readonly<Record<string, Partial<Record<Framework, Version>>>>;
/** Whether an exhibit's own code is what draws it, and may be changed. */
export const runs = (id: string): boolean => versions[id]?.three?.code !== undefined;
/** The libraries an exhibit has code for. None when its code is the same for all of them. */
export const frameworksOf = (id: string): readonly Framework[] =>
  FRAMEWORKS.map((one) => one.id).filter((one) => versions[id]?.[one] !== undefined);
/** Where the real thing runs on its own, for a place whose board only stands for it. */
export function liveOf(id: string): string | undefined {
  const [slug] = id.split('/');
  const page = STOPS.get(id)?.exhibit.live ?? ISLANDS.find((one) => one.slug === slug)?.live;
  return page === undefined ? undefined : `${HOME}/live/${slug}/${page}`;
}
/** Whether what the board shows now can be typed in. */
export const writable = (id: string): boolean => view.framework === 'three' && runs(id);

interface Row {
  /** The line of the whole code it is, and how far that is indented past it. */
  readonly line: number;
  readonly cut: number;
}
export interface Board {
  readonly source: 'framework' | 'reference' | 'unavailable';
  readonly code: string;
  readonly params: readonly Param[];
  /** Where each line comes from, while only the lines that matter are shown. */
  readonly rows: readonly (Row | undefined)[] | undefined;
}
/** Shows all of an exhibit's code, or with nothing named only the lines that matter. */
export function openCode(id: string | undefined): void {
  if (view.open === id) return;
  view.open = id;
  view.rev += 1;
}
/** All of an exhibit's code for one library, with a `$name` where a value goes, and the values it has. */
function wholeOf(id: string, framework: Framework): Omit<Board, 'rows'> {
  const entity = places.get(id)!;
  const { data } = entity.get(Stop)!;
  const { code } = entity.get(Edited)!;
  const version = versions[id]?.[framework];
  if (code !== undefined && framework === 'three') return { source: 'framework', code, params: [] };
  if (version?.missing !== undefined) return { source: 'unavailable', code: `// ${version.missing}`, params: [] };
  return {
    source: version?.code === undefined ? 'reference' : 'framework',
    code: version?.code ?? data.code,
    params: data.params,
  };
}
/** What an exhibit's board says: the lines about its feature, or all of them once it is opened or changed. */
export function boardOf(id: string, framework: Framework = view.framework, all: boolean = view.open === id): Board {
  const whole = wholeOf(id, framework);
  const show = versions[id]?.[framework]?.show;
  if (all || show === undefined || whole.params !== places.get(id)!.get(Stop)!.data.params)
    return { ...whole, rows: undefined };
  const lines = whole.code.split('\n');
  const rows: (Row | undefined)[] = [];
  const said: string[] = [];
  for (const [from, to] of show as readonly [number, number][]) {
    if (rows.length > 0) {
      rows.push(undefined);
      said.push('…');
    }
    const part = lines.slice(from, to + 1);
    const cut = Math.min(...part.filter((line) => line !== '').map((line) => line.search(/\S/u)));
    for (const [index, line] of part.entries()) {
      rows.push({ line: from + index, cut });
      said.push(line.slice(cut));
    }
  }
  return { ...whole, code: said.join('\n'), rows };
}
/** Where a place on the board is in all of the code. Both are counted with the values in. */
export function wholeOffset(id: string, offset: number): number {
  const board = boardOf(id);
  if (board.rows === undefined) return offset;
  const { values } = places.get(id)!.get(Edited)!;
  const before = fill(board.code, board.params, values).slice(0, offset).split('\n');
  const row = board.rows[before.length - 1];
  if (row === undefined) return 0;
  const lines = sourceOf(id).split('\n');
  return lines.slice(0, row.line).reduce((sum, line) => sum + line.length + 1, 0) + row.cut + before.at(-1)!.length;
}
/** An exhibit's code as a file that runs, for a reader to take or an agent to hand over. */
export function fileOf(id: string, framework: Framework = view.framework): string {
  const code = sourceOf(id, 'code', framework);
  if (versions[id]?.[framework]?.code !== undefined) return fullOf(code, framework);
  return LIVE && islandOf(id) === 'micro' && code.includes('micro.') && !code.startsWith('#') ? microFile(code) : code;
}
/** An exhibit's code with its values in it: what the board shows, or what is drawn. */
export function sourceOf(id: string, of: 'code' | 'demo' = 'code', framework: Framework = view.framework): string {
  const { data } = places.get(id)!.get(Stop)!;
  const { values } = places.get(id)!.get(Edited)!;
  if (of === 'demo' && !runs(id)) return fill(data.demo ?? data.code, data.params, values);
  const { code, params } = wholeOf(id, of === 'demo' ? 'three' : framework);
  return fill(code, params, values);
}
export const settingPlaceholders = /\$([a-z]+)/gu;
export const fill = (text: string, params: readonly Param[], values: Values): string =>
  text.replaceAll(settingPlaceholders, (whole, name: string) => {
    const param = params.find((one) => one.name === name);
    return param === undefined ? whole : shown(param, values[name]!);
  });
