import { baked, BAKER } from '../baked.js';
import { describe } from '../describe.js';
import { HOME } from '../home.js';
import { ISLANDS, STOPS } from '../islands/index.js';
import { Edited, focused, LIVE, places, view, type Values } from '../world.js';

/**
 * What an agent may ask of the page, and the words it is answered in. Only the page knows what is on it, so
 * everything an agent reads about the site is written here, and done through the same operations hands use.
 */
interface Site {
  focus(id: string | null): unknown;
  set(id: string, values: Record<string, unknown>): string | undefined;
  use(framework: string): string | undefined;
  write(id: string, code: string | undefined): string | undefined;
  error(): { readonly message: string; readonly at: number } | undefined;
  settled(): boolean;
}
interface Told {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly use: string;
  readonly note: string;
  readonly address: string;
  readonly rev: number;
  readonly edited: boolean;
  readonly writable: boolean;
  /** The library every board shows code for now, and the ones this exhibit has code for. */
  readonly framework: string;
  readonly frameworks: readonly string[];
  readonly params: readonly {
    readonly name: string;
    readonly value: number | string;
    readonly default: number | string;
    readonly min?: number;
    readonly max?: number;
    readonly step?: number;
    readonly options?: readonly string[];
  }[];
  /** The real thing running on its own, where the board only stands for it. */
  readonly live?: string | undefined;
  /** The whole sample: for Three.js, what writing takes back. */
  readonly code: string;
  /** The lines the visitor sees while the board is at rest, and a whole file that runs. */
  readonly excerpt?: string;
  readonly file?: string;
  readonly documents: readonly string[];
}
/** One thing worth doing next: what to say of it, and the command it is. */
export interface Link {
  readonly say: string;
  readonly op: string;
  readonly args: Readonly<Record<string, unknown>>;
}
export interface Out {
  ok: boolean;
  text: string;
  image?: string;
  /** The place the answer is about, which the things to do next are chosen for. */
  about?: string | null;
  /** The things to do next, where the answer knows better than the place does. */
  next?: Link[];
}

const site = (): Site | undefined => (window as unknown as { glyphSite?: Site }).glyphSite;
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const cut = (text: string, most: number): string =>
  text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text;
const fail = (code: string, why: string, next: string): Out => ({
  ok: false,
  text: `error: ${code} — ${why}\nnext: ${next}`,
});

// ---------------------------------------------------------------------------------------------------------------
// What the visitor did, as against what the agent was last told.

interface Seen {
  focus: string | null;
  readonly exhibits: Map<string, { rev: number; values: Readonly<Record<string, number | string>>; edited: boolean }>;
}
let seen: Seen | undefined;
/** What the agent was last told, which is what its next change is checked against. */
let known: Seen | undefined;
const now = (): Seen => ({
  focus: focused(),
  exhibits: new Map(
    [...STOPS.keys()].map((id) => {
      const { rev, values, code } = places.get(id)!.get(Edited)!;
      return [id, { rev, values, edited: code !== undefined }];
    }),
  ),
});
/** One line for each thing that changed without the agent, then the agent is up to date. */
function visitor(): string[] {
  const before = seen;
  const after = (seen = now());
  if (before === undefined) return [];
  const lines: string[] = [];
  if (before.focus !== after.focus) lines.push(`went to ${after.focus === null ? 'the whole plan ("")' : after.focus}`);
  for (const [id, one] of after.exhibits) {
    const was = before.exhibits.get(id);
    if (was === undefined || was.rev === one.rev) continue;
    const changed = Object.keys(one.values)
      .filter((name) => was.values[name] !== one.values[name])
      .map((name) => `${name} ${was.values[name]} → ${one.values[name]}`);
    if (changed.length > 0) lines.push(`changed ${id}: ${changed.join(', ')} (rev ${one.rev})`);
    else lines.push(`${one.edited ? 'edited the code of' : 'put back the code of'} ${id} (rev ${one.rev})`);
  }
  return lines.length === 0 ? [] : [`visitor: ${cut(lines.join('; '), 600)}`];
}

// Hands win: while the visitor is pressing or typing, an agent's changes wait.
let held = false;
let typed = -Infinity;
addEventListener('pointerdown', (event) => void (held = event.isTrusted), true);
addEventListener('pointerup', () => void (held = false), true);
addEventListener('pointercancel', () => void (held = false), true);
addEventListener('keydown', (event) => void (typed = event.isTrusted ? performance.now() : typed), true);
const busy = (): Out | undefined =>
  held || performance.now() - typed < 1200
    ? fail(
        'visitor_busy',
        'the person is dragging or typing on the page right now, and their hands come first.',
        'say what you were about to do, give them a moment, then call look and go on from what you find.',
      )
    : undefined;

// ---------------------------------------------------------------------------------------------------------------
// What is said about a place.

const told = (id: string, framework?: string): Told =>
  (framework === undefined ? describe(id) : describe(id, framework as never)) as Told;
const order = [...STOPS.keys()];
const params = (one: Told): string =>
  one.params.length === 0
    ? 'params: none'
    : `params: ${one.params
        .map(({ name, value, min, max, options }) =>
          options === undefined ? `${name}=${value} (${min}–${max})` : `${name}=${value} [${options.join('|')}]`,
        )
        .join(', ')}`;
/** Where in the code a fault is, counted the way an editor counts. */
function spot(code: string, at: number): { line: number; column: number; text: string } {
  const before = code.slice(0, at).split('\n');
  return { line: before.length, column: before.at(-1)!.length + 1, text: code.split('\n')[before.length - 1] ?? '' };
}

function head(id: string | null): string {
  if (id === null) return `at "" — the whole plan: ${ISLANDS.length} islands, ${STOPS.size} exhibits`;
  const stop = STOPS.get(id);
  if (stop === undefined) {
    const index = ISLANDS.findIndex(({ slug }) => slug === id);
    return `at ${id} — island ${index + 1}, ${ISLANDS[index]!.title}`;
  }
  return `at ${id} — ${stop.island.title} › ${stop.exhibit.title} (${stop.number}) · rev ${told(id).rev}`;
}

function body(id: string | null): string[] {
  if (id === null) {
    const first = ['type', 'paragraph', 'shapes']
      .map((slug) => ISLANDS.find((one) => one.slug === slug) ?? ISLANDS[0]!)
      .map(({ slug, exhibits }) => `${slug}/${exhibits[0]!.slug}`);
    return [
      `islands: ${ISLANDS.map(({ slug, exhibits }) => `${slug} (${exhibits.length})`).join(', ')}`,
      `good first stops: ${[...new Set(first)].join(', ')}`,
      'next: ask what they are building, then find their words, or focus an island to list its exhibits',
    ];
  }
  const stop = STOPS.get(id);
  if (stop === undefined) {
    const index = ISLANDS.findIndex(({ slug }) => slug === id);
    const { about, exhibits } = ISLANDS[index]!;
    const beside = [ISLANDS[index - 1], ISLANDS[index + 1]].filter((one) => one !== undefined).map(({ slug }) => slug);
    return [
      cut(about, 160),
      `exhibits: ${exhibits.map(({ slug }) => `${id}/${slug}`).join(', ')}`,
      `near: ${beside.join(', ')} · up: ""`,
      `next: focus("${id}/${exhibits[0]!.slug}")`,
    ];
  }
  const one = told(id);
  const at = order.indexOf(id);
  const fault = focused() === id ? site()?.error() : undefined;
  const board = `board: ${one.code.split('\n').length} lines for ${one.framework}, ${one.edited ? 'edited' : 'the exhibit’s own'}${one.writable ? '' : ', shown but not run here'}`;
  return [
    `${one.title}: ${one.summary}`,
    params(one),
    ...(id === BAKER
      ? [`baker: ${baked().said}. Only the person can choose a font: the panel is on their screen.`]
      : []),
    fault === undefined
      ? board
      : `${board} · NOT RUNNING, line ${spot(told(id, 'three').code, fault.at).line}: ${fault.message}`,
    `near: ← ${order.at(at - 1)} · → ${order[(at + 1) % order.length]} · up: ${stop.island.slug}`,
    `next: describe(detail="guide"), set_params, or focus("${order[(at + 1) % order.length]}")`,
  ];
}

const here = (): string =>
  `${head(focused())} · ${document.hidden ? 'tab in the background' : site()?.settled() === false ? 'moving' : 'at rest'}`;

// ---------------------------------------------------------------------------------------------------------------
// What an agent may ask.

/** The place a name stands for, or why it stands for none. */
function find(given: unknown, exhibit: boolean): { id: string | null } | Out {
  if ((given === undefined || given === null) && (!exhibit || focused() !== null)) return { id: focused() };
  if (given === undefined || given === null)
    return fail('bad_argument', 'no exhibit is in view, and none was named.', 'give place, such as "type/tracking".');
  const id = String(given)
    .trim()
    .replaceAll(/^\/+|\/+$/gu, '');
  if (id === '' || id === 'home')
    return exhibit
      ? fail('not_an_exhibit', 'the whole plan has no values or code.', 'name an exhibit, such as "type/tracking".')
      : { id: null };
  if (!places.has(id)) {
    const close = [...places.keys()]
      .filter((one) => one.includes(id) || id.includes(one.split('/').at(-1)!))
      .slice(0, 8);
    return fail(
      'unknown_place',
      `there is no place "${cut(id, 60)}".`,
      close.length > 0
        ? `did you mean ${close.join(', ')}? Or focus("") and look for the list of islands.`
        : `islands are ${ISLANDS.map(({ slug }) => slug).join(', ')}; describe one to list its exhibits.`,
    );
  }
  if (exhibit && !STOPS.has(id))
    return fail(
      'not_an_exhibit',
      `"${id}" is an island; values and code belong to exhibits.`,
      `describe("${id}") lists its exhibits.`,
    );
  return { id };
}

/** Waits for the view to stop moving. False when it did not, as in a tab nobody is looking at. */
async function rest(): Promise<boolean> {
  if (document.hidden) return false;
  // The move begins a moment after it is asked for.
  await sleep(150);
  for (const began = performance.now(); site()?.settled() === false; await sleep(50))
    if (performance.now() - began > 5000) return false;
  return true;
}
const frames = async (count: number): Promise<void> => {
  for (let at = 0; at < count; at += 1)
    await Promise.race([new Promise((done) => requestAnimationFrame(done)), sleep(400)]);
};
/**
 * When a value, the code or the library was last changed. The page writes its address a quarter of a second after
 * such a change, for the place it was at then; going elsewhere sooner would be undone by that.
 */
let touched = -Infinity;
const touch = <T>(result: T): T => {
  touched = performance.now();
  return result;
};
async function goTo(id: string | null): Promise<void> {
  if (focused() === id) return;
  const since = performance.now() - touched;
  if (since < 300) await sleep(300 - since);
  site()!.focus(id);
  await rest();
}

/** Refuses a change to an exhibit the visitor altered after the agent last saw it. */
function stale(id: string, rev: unknown): Out | undefined {
  const one = told(id);
  const expected = typeof rev === 'number' ? rev : (known?.exhibits.get(id)?.rev ?? one.rev);
  if (one.rev === expected) return undefined;
  return fail(
    'stale_rev',
    `${id} is at rev ${one.rev}, not ${expected}: it was changed after you last saw it. Now: ${params(one)}; code ${one.edited ? 'edited' : 'the exhibit’s own'}.`,
    `tell the person what you see, and if the change is still wanted call again with rev ${one.rev}.`,
  );
}

export interface Entry {
  readonly kind: string;
  readonly signature: string;
  readonly doc: string;
  readonly members: readonly { readonly name: string; readonly signature: string; readonly doc: string }[];
  readonly source?: string;
}
/** Words too common to tell one place from another. */
const DULL = new Set(
  'the and for how can with what why does not this that from into are you your use using add get make text glyph'.split(
    ' ',
  ),
);
/** Where to see micro itself, once its own pages are published beside this site. */
const itself = (live: string): string =>
  LIVE ? `See micro itself at ${location.origin}${live}` : 'micro is not released yet, so its own pages are not up.';
/** What the site publishes for agents, fetched once when first asked for. */
const fetched = new Map<string, Promise<unknown>>();
function got(path: string, as: 'text'): Promise<string>;
function got(path: string, as: 'json'): Promise<unknown>;
function got(path: string, as: 'text' | 'json'): Promise<unknown> {
  let made = fetched.get(path);
  if (made === undefined) {
    made = fetch(`${HOME}${path}`).then((response) => {
      if (!response.ok) throw new Error(`${path} is not published`);
      return as === 'text' ? response.text() : response.json();
    });
    fetched.set(path, made);
    made.catch(() => fetched.delete(path));
  }
  return made;
}

const OPS: Record<string, (given: Record<string, unknown>) => Out | Promise<Out>> = {
  look: () => ({ ok: true, text: [here(), ...body(focused())].join('\n') }),

  async focus({ place, framework }) {
    if (typeof place !== 'string')
      return fail(
        'bad_argument',
        'focus needs place.',
        'give place: "" for the whole plan, "type", or "type/tracking".',
      );
    const found = find(place ?? '', false);
    if ('ok' in found) return found;
    const blocked = focused() === found.id && framework === undefined ? undefined : busy();
    if (blocked !== undefined) return blocked;
    const problem = framework === undefined ? undefined : touch(site()!.use(String(framework)));
    if (problem !== undefined)
      return fail('bad_value', `${problem}.`, 'call again with one of those, or without framework.');
    await goTo(found.id);
    return { ok: true, text: [here(), ...body(found.id)].join('\n') };
  },

  async describe({ place, detail = 'summary', framework }) {
    const found = find(place, false);
    if ('ok' in found) return found;
    const { id } = found;
    const stop = id === null ? undefined : STOPS.get(id);
    if (id === null || stop === undefined)
      return { ok: true, about: id, text: [head(id).replace(/^at /u, ''), ...body(id)].join('\n') };
    if (
      framework !== undefined &&
      !['three', 'react', 'vue', 'typegpu', 'pixi', 'pixi-react'].includes(String(framework))
    )
      return fail(
        'bad_value',
        `there is no code for "${cut(String(framework), 30)}".`,
        'framework is one of three, react, vue, typegpu, pixi, pixi-react.',
      );
    const one = told(id, framework === undefined ? undefined : String(framework));
    const shows = framework === undefined ? one.framework : String(framework);
    const top = `${id} — ${stop.island.title} › ${one.title} (${stop.number}) · rev ${one.rev}`;
    if (detail === 'params')
      return {
        ok: true,
        text: [
          top,
          ...(one.params.length === 0 ? ['This exhibit has no values to change.'] : []),
          ...one.params.map(({ name, value, min, max, step, options, default: first }) =>
            options === undefined
              ? `${name} = ${value} · from ${min} to ${max} in steps of ${step} · starts at ${first}`
              : `${name} = ${value} · one of ${options.join(', ')} · starts at ${first}`,
          ),
          `next: set_params("${id}", {…})`,
        ].join('\n'),
      };
    if (detail === 'code')
      return {
        ok: true,
        text: [
          `${top} · code for ${one.live === undefined ? shows : 'micro'}${one.edited && shows === 'three' ? ', edited' : ''}${one.writable ? '' : ' · no Three.js version runs here, so write_code is refused'}`,
          '```tsx',
          one.code,
          '```',
          ...(one.excerpt !== undefined && one.excerpt !== one.code
            ? ['the board shows a few of these lines until it is opened or written to']
            : []),
          one.frameworks.length > 0
            ? `also written for: ${one.frameworks.filter((other) => other !== shows).join(', ')} (describe with framework, or focus with framework to turn the boards)`
            : one.live === undefined
              ? 'the same code serves every library'
              : `this is code for micro; the board stands for it. ${itself(one.live)}`,
          !one.writable
            ? 'next: set_params still works here'
            : shows === 'three'
              ? `next: write_code("${id}", code) with the whole new code; null puts the exhibit’s own back`
              : `next: write_code edits the three version, the one that runs: describe("${id}", detail="code", framework="three")`,
        ].join('\n'),
      };
    if (detail === 'file')
      return {
        ok: true,
        text: [
          `${top} · a whole file for ${one.live === undefined ? shows : 'micro'}: imports, fonts, setup and loop`,
          '```tsx',
          one.file ?? one.code,
          '```',
          'This is for the person to take away. The board runs only the sample inside it: describe with detail "code" for that.',
        ].join('\n'),
      };
    if (detail === 'guide') {
      // What lies below the exhibit is published with the site, one small page each.
      const page = await got(`/agent/${id}.md`, 'text').catch(() => '');
      const part = (name: string): string =>
        new RegExp(`## ${name}\\n\\n([\\s\\S]*?)(?=\\n## |\\nRelated: |$)`, 'u').exec(page)?.[1]?.trim() ?? '';
      const related = (/^Related: (.+)$/mu.exec(page)?.[1] ?? '').split(', ').filter((other) => STOPS.has(other));
      return {
        ok: true,
        about: id,
        next: [
          ...related
            .slice(0, 3)
            .map((other) => ({ say: `go to the related ${other}`, op: 'focus', args: { place: other } })),
          { say: 'read the whole code on the board', op: 'describe', args: { place: id, detail: 'code' } },
        ],
        text: cut(
          [
            top,
            `good for: ${one.use}`,
            `know first: ${one.note}`,
            part('More'),
            part('Read on') === '' ? '' : `read on (GitHub):\n${part('Read on')}`,
            one.documents.length > 0 ? `uses: ${one.documents.join(', ')} — read(name) gives any of them` : '',
            related.length > 0 ? `related: ${related.join(', ')}` : '',
          ]
            .filter((line) => line !== '')
            .join('\n'),
          1500,
        ),
      };
    }
    return {
      ok: true,
      text: [
        top,
        `${one.title}: ${one.summary}`,
        `good for: ${one.use}`,
        ...(one.live === undefined ? [] : [`the board stands for micro. ${itself(one.live)}`]),
        params(one),
        'next: detail "guide" for what to know and where to read on, "params" for ranges, "code" to edit, "file" for a whole example',
      ].join('\n'),
    };
  },

  /** A question in the person's words, to the places, pages and names that answer it. */
  async find({ q }) {
    const words = String(q ?? '')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 2 && !DULL.has(word))
      .slice(0, 12);
    if (words.length === 0)
      return fail('bad_value', 'q is a question or a few words.', 'call again with what the person asked.');
    const rows = (await got('/agent/find.json', 'json')) as readonly (readonly [string, string, string, string])[];
    const pairs = words.slice(1).map((word, at) => `${words[at]} ${word}`);
    const scored = rows
      .map((row) => {
        const [kind, address, title, about] = row;
        const [name, where, rest] = [title, address.replace(/^https?:\/\/\S+\//u, ''), about].map(
          (part) =>
            ` ${part
              .toLowerCase()
              .split(/[^\p{L}\p{N}]+/u)
              .join(' ')} `,
        );
        let score = 0;
        // Whole words, with a plural let through; words that stand together in the question count again together.
        const has = (part: string, word: string): boolean => part.includes(` ${word} `) || part.includes(` ${word}s `);
        for (const word of words)
          score += (has(name!, word) ? 3 : 0) + (has(where!, word) ? 2 : 0) + (has(rest!, word) ? 1 : 0);
        for (const pair of pairs) score += name!.includes(` ${pair}`) || rest!.includes(` ${pair}`) ? 4 : 0;
        return { row, score: kind === 'place' ? score * 1.5 : score };
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score);
    const best = (kind: string, most: number) =>
      scored
        .filter(({ row }) => row[0] === kind)
        .slice(0, most)
        .map(({ row }) => row);
    const [found, pages, names] = [best('place', 3), best('guide', 2), best('api', 2)];
    if (found.length + pages.length + names.length === 0)
      return fail(
        'nothing_found',
        `nothing here matches "${cut(words.join(' '), 60)}".`,
        'try other words, or focus("") and look for the islands.',
      );
    return {
      ok: true,
      about: found[0]?.[1] ?? null,
      next: [
        ...found.map(([, id, title]) => ({ say: `go to ${title} (${id})`, op: 'focus', args: { place: id } })),
        ...names
          .slice(0, 1)
          .map(([, address]) => ({ say: `read about ${address}`, op: 'read', args: { name: address } })),
        ...found.slice(0, 1).map(([, id]) => ({
          say: `read what to know about ${id}`,
          op: 'describe',
          args: { place: id, detail: 'guide' },
        })),
      ],
      text: [
        ...found.map(([, id, title, about]) => `place ${id} — ${title}: ${cut(about, 90)}`),
        ...pages.map(([, address, title]) => `guide ${title}: ${address}`),
        ...names.map(([, address, , about]) => `api ${address}${about === '' ? '' : ` — ${cut(about, 70)}`}`),
        `next: focus("${found[0]?.[1] ?? ''}") to show it, or read(name) for an API name`,
      ].join('\n'),
    };
  },

  /** One name of the library: its signature, its comment, its members, and where its source is. */
  async read({ name }) {
    const asked = String(name ?? '').trim();
    const all = (await got('/agent/api.json', 'json')) as Readonly<Record<string, Entry>>;
    const [whole, member] = asked.includes('#')
      ? [asked.split('.')[0]!, asked.split('.')[1]]
      : [asked.split('.')[0]!, asked.split('.')[1]];
    const keys = Object.keys(all);
    const key =
      all[whole] !== undefined
        ? whole
        : (keys.find((one) => one.endsWith(`#${whole}`)) ??
          keys.find((one) => one.toLowerCase().endsWith(`#${whole.toLowerCase()}`)));
    if (key === undefined) {
      const close = keys
        .filter((one) => one.toLowerCase().includes(whole.toLowerCase().replace(/^.*#/u, '')))
        .slice(0, 8);
      return fail(
        'unknown_name',
        `the library exports no "${cut(asked, 60)}".`,
        close.length > 0 ? `did you mean ${close.join(', ')}?` : 'find the words instead.',
      );
    }
    const entry = all[key]!;
    const part = member === undefined ? undefined : entry.members.find((one) => one.name === member);
    return {
      ok: true,
      about: focused(),
      next: [],
      text: cut(
        [
          `${key}${part === undefined ? '' : `.${part.name}`} · ${entry.kind}`,
          '```ts',
          cut(part?.signature ?? entry.signature, 500),
          '```',
          cut(part?.doc ?? entry.doc, 500),
          part === undefined && entry.members.length > 0
            ? `members: ${cut(entry.members.map((one) => one.name).join(', '), 300)} — read("${key}.<member>") for one`
            : '',
          entry.source === undefined ? 'source: not published yet' : `source (GitHub): ${entry.source}`,
        ]
          .filter((line) => line !== '')
          .join('\n'),
        1600,
      ),
    };
  },

  async set_params({ place, values, rev }) {
    const found = find(place, true);
    if ('ok' in found) return found;
    const id = found.id!;
    const blocked = busy() ?? stale(id, rev);
    if (blocked !== undefined) return blocked;
    if (typeof values !== 'object' || values === null)
      return fail(
        'bad_value',
        'values is an object of names and new values.',
        `describe("${id}", detail="params") lists them.`,
      );
    await goTo(id);
    const before = told(id);
    const problem = touch(site()!.set(id, values as Record<string, unknown>));
    if (problem !== undefined)
      return fail(
        'bad_value',
        `${problem}. Nothing was changed.`,
        `describe("${id}", detail="params") gives every name and range.`,
      );
    const after = told(id);
    const changed = after.params
      .filter((param, at) => param.value !== before.params[at]!.value)
      .map((param) => {
        const asked = (values as Record<string, unknown>)[param.name];
        const was = before.params.find((one) => one.name === param.name)!.value;
        return `${param.name} ${was} → ${param.value}${typeof asked === 'number' && asked !== param.value ? ` (asked ${asked}, held to its range and step)` : ''}`;
      });
    await frames(2);
    const fault = site()!.error();
    return {
      ok: true,
      text: [
        `ok · ${id} rev ${after.rev}`,
        changed.length > 0 ? `changed: ${changed.join(', ')}` : 'nothing changed: the values were already so',
        params(after),
        ...(fault === undefined ? [] : [`the board is not running: ${fault.message}`]),
      ].join('\n'),
    };
  },

  async write_code({ place, code, rev }) {
    const found = find(place, true);
    if ('ok' in found) return found;
    const id = found.id!;
    const before = told(id);
    if (!before.writable)
      return fail(
        'not_writable',
        `${id} has no Three.js code that runs on this page; its board is shown, not run.`,
        'change its values with set_params, or pick an exhibit whose board runs.',
      );
    if (code !== null && typeof code !== 'string')
      return fail('bad_value', 'code is the whole new code as a string, or null.', 'call again with code.');
    const blocked = busy() ?? stale(id, rev);
    if (blocked !== undefined) return blocked;
    await goTo(id);
    const previous = places.get(id)!.get(Edited)!.code;
    const problem = touch(site()!.write(id, code ?? undefined));
    if (problem !== undefined)
      return fail('bad_value', `${problem}. Nothing was changed.`, 'shorten the code and call again.');
    if (document.hidden)
      return {
        ok: true,
        text: `ok · ${id} rev ${told(id).rev}\nwritten, but the tab is in the background, so it has not run yet: ask the person to bring it forward, then call look.`,
      };
    await frames(3);
    const fault = focused() === id ? site()!.error() : undefined;
    if (fault !== undefined) {
      const { line, column, text } = spot(told(id, 'three').code, fault.at);
      touch(site()!.write(id, previous));
      await frames(2);
      return {
        ok: false,
        text: [
          `error: code_error — line ${line}, column ${column}: ${fault.message}`,
          `  ${line} | ${cut(text, 160)}`,
          `The board was put back as it was (rev ${told(id).rev}).`,
          `next: fix that line and call write_code again; describe("${id}", detail="code") shows code that runs.`,
        ].join('\n'),
      };
    }
    const after = told(id);
    return {
      ok: true,
      text: [
        `ok · ${id} rev ${after.rev}`,
        code === null
          ? 'the exhibit’s own code is back on the board and runs'
          : `the board runs your ${told(id, 'three').code.split('\n').length} lines of Three.js`,
        params(after),
      ].join('\n'),
    };
  },

  async steps({ steps }) {
    if (!Array.isArray(steps) || steps.length === 0 || steps.length > 12)
      return fail('bad_value', 'steps is a list of 1 to 12 steps.', 'call again with fewer.');
    const lines: string[] = [];
    let last: Out = { ok: true, text: '' };
    for (const [at, step] of (steps as Record<string, unknown>[]).entries()) {
      const tool = String(step['tool']);
      if (tool === 'wait') {
        await sleep(Math.min(5, Math.max(0, Number(step['seconds']) || 0)) * 1000);
        last = { ok: true, text: 'waited' };
      } else if (
        tool === 'steps' ||
        tool === 'screenshot' ||
        tool === 'find' ||
        tool === 'read' ||
        OPS[tool] === undefined
      )
        last = fail(
          'bad_value',
          `"${cut(tool, 30)}" is not a step.`,
          'steps are focus, set_params, write_code, describe, look and wait.',
        );
      else last = await OPS[tool](step);
      lines.push(
        `${at + 1}. ${tool}${step['place'] === undefined ? '' : ` ${String(step['place']) || '""'}`}: ${cut(last.text.split('\n')[0]!, 110)}`,
      );
      known = seen = now();
      if (!last.ok) {
        lines.push(`stopped at step ${at + 1} of ${steps.length}; the steps before it were done.`);
        break;
      }
    }
    return { ok: last.ok, text: [...lines, '', last.text].join('\n') };
  },

  async screenshot() {
    if (document.hidden)
      return fail(
        'tab_hidden',
        'the tab is in the background, where nothing is drawn.',
        'ask the person to bring it forward, then try again.',
      );
    const canvas = document.querySelector('canvas');
    if (canvas === null) return fail('no_picture', 'the page has not drawn yet.', 'call look, then try again.');
    // Asked for from outside a frame, this runs after the page has drawn the next one and before it is handed on.
    const picture = await Promise.race([
      new Promise<string>((done) =>
        requestAnimationFrame(() => {
          const scale = Math.min(1, 1024 / canvas.width);
          const small = document.createElement('canvas');
          small.width = Math.round(canvas.width * scale);
          small.height = Math.round(canvas.height * scale);
          small.getContext('2d')!.drawImage(canvas, 0, 0, small.width, small.height);
          done(small.toDataURL('image/jpeg', 0.8));
        }),
      ),
      sleep(3000).then(() => ''),
    ]);
    if (picture.length < 2000)
      return fail('no_picture', 'no frame could be read.', 'call look instead, or try once more.');
    return { ok: true, text: here(), image: picture.slice(picture.indexOf(',') + 1) };
  },
};

/** Counts what agents have asked, so that putting the page somewhere can tell it has been overtaken. */
let asked = 0;
/** Does one thing an agent asked, and says in words how it went. */
export async function run(op: string, given: unknown): Promise<Out> {
  for (
    const began = performance.now();
    site() === undefined || !document.documentElement.hasAttribute('data-ready');
    await sleep(100)
  )
    if (performance.now() - began > 6000)
      return fail('not_ready', 'the page is still loading.', 'call look in a few seconds.');
  asked += 1;
  const todo = OPS[op];
  if (todo === undefined)
    return fail('unknown_command', `this page does not know "${cut(op, 30)}".`, 'ask the person to reload the page.');
  known = seen;
  const did = visitor();
  const args = typeof given === 'object' && given !== null ? (given as Record<string, unknown>) : {};
  let out: Out;
  try {
    out = await todo(args);
  } catch (error) {
    out = fail(
      'page_error',
      cut(error instanceof Error ? error.message : String(error), 200),
      'call look; if it keeps failing, ask the person to reload the page.',
    );
  }
  seen = now();
  if (out.about === undefined) {
    const named = typeof args['place'] === 'string' ? args['place'].trim().replaceAll(/^\/+|\/+$/gu, '') : undefined;
    out.about = op === 'describe' && named !== undefined && places.has(named) ? named : focused();
  }
  return did.length === 0 ? out : { ...out, text: `${did.join('\n')}\n${out.text}` };
}

/** What is on screen, said without telling the agent anything it is then held to: for an address anyone may read. */
export const glance = (): string =>
  site() === undefined || !document.documentElement.hasAttribute('data-ready')
    ? 'the page is still loading'
    : [here(), ...body(focused())].join('\n');

const spread = ({ min, max, step }: { min?: number; max?: number; step?: number }): number[] =>
  min === undefined || max === undefined
    ? []
    : [0, 1, 2, 3, 4].map((at) => {
        const raw = min + ((max - min) * at) / 4;
        return Number(
          (step === undefined || step === 0 ? raw : min + Math.round((raw - min) / step) * step).toFixed(6),
        );
      });

/** The few things most worth doing next about a place. An answer that knows better says so itself. */
export function links(id: string | null): Link[] {
  const go = (place: string, say = `go to ${place === '' ? 'the whole plan' : place}`): Link => ({
    say,
    op: 'focus',
    args: { place },
  });
  if (id === null) {
    const first = ['type', 'paragraph', 'shapes'].flatMap((slug) => ISLANDS.find((one) => one.slug === slug) ?? []);
    return [
      ...first.map(({ slug, exhibits }) =>
        go(`${slug}/${exhibits[0]!.slug}`, `start at ${exhibits[0]!.title} (${slug}/${exhibits[0]!.slug})`),
      ),
      ...first.slice(0, 2).map(({ slug, title }) => go(slug, `list the island ${title}`)),
    ];
  }
  const stop = STOPS.get(id);
  if (stop === undefined) {
    const index = ISLANDS.findIndex(({ slug }) => slug === id);
    const beside = ISLANDS[(index + 1) % ISLANDS.length]!;
    return [
      // Every exhibit of the section: an agent that can only open addresses has no other way to them.
      ...ISLANDS[index]!.exhibits.map(({ slug, title }) => go(`${id}/${slug}`, `go to ${title} (${id}/${slug})`)),
      go(beside.slug, `list the next island, ${beside.title}`),
    ];
  }
  const one = told(id);
  const at = order.indexOf(id);
  const [param] = one.params;
  const other =
    param === undefined ? undefined : (param.options ?? spread(param)).findLast((value) => value !== param.value);
  return [
    ...(focused() === id ? [] : [go(id)]),
    { say: 'read what to know and where to read on', op: 'describe', args: { place: id, detail: 'guide' } },
    ...(other === undefined
      ? []
      : [
          {
            say: `set ${param!.name} to ${other}`,
            op: 'set_params',
            args: { place: id, values: { [param!.name]: other }, rev: one.rev },
          },
        ]),
    one.edited
      ? { say: "put the exhibit's own code back", op: 'write_code', args: { place: id, code: null, rev: one.rev } }
      : { say: 'read the whole code on the board', op: 'describe', args: { place: id, detail: 'code' } },
    go(order[(at + 1) % order.length]!, `go on to ${order[(at + 1) % order.length]}`),
    go(stop.island.slug, `list the island ${stop.island.title}`),
  ].slice(0, 5);
}
// ---------------------------------------------------------------------------------------------------------------
// Where the agent left the page, so a page that reloads or joins can be put the same way.

export interface Where {
  readonly place: string | null;
  readonly framework: string;
  /** Every exhibit that is not as it starts: its values, and its code if that was written. */
  readonly changes: Readonly<Record<string, { readonly values: Values; readonly code?: string }>>;
}
const changed = (): Where['changes'] =>
  Object.fromEntries(
    [...STOPS].flatMap(([id, { exhibit }]) => {
      const { values, code } = places.get(id)!.get(Edited)!;
      const moved = exhibit.params.some((param) => values[param.name] !== param.value);
      return moved || code !== undefined ? [[id, { values, ...(code === undefined ? {} : { code }) }]] : [];
    }),
  );
export const where = (): Where => ({ place: focused(), framework: view.framework, changes: changed() });

/** Puts the page as it is described. What is already so is left alone. */
export async function put(to: Where): Promise<void> {
  for (
    const began = performance.now();
    site() === undefined || !document.documentElement.hasAttribute('data-ready');
    await sleep(100)
  )
    if (performance.now() - began > 20_000) return;
  const page = site()!;
  const same = (): boolean => {
    const now = where();
    return (
      now.place === to.place &&
      now.framework === to.framework &&
      JSON.stringify(now.changes) === JSON.stringify(to.changes)
    );
  };
  // The page puts itself by its address, a moment after the address changes, and that can undo what is set here
  // too soon. So it is set, left to come to rest, and set again if it did not hold.
  const began = asked;
  // Anything an agent asks meanwhile comes first: this stops rather than pull the page back.
  for (let tries = 0; tries < 4 && began === asked && !same(); tries += 1) {
    if (to.place !== focused() && (to.place === null || places.has(to.place))) {
      page.focus(to.place);
      await sleep(400);
    }
    const before = changed();
    for (const id of new Set([...Object.keys(before), ...Object.keys(to.changes)])) {
      const stop = STOPS.get(id);
      if (stop === undefined) continue;
      const want = to.changes[id];
      const values = want?.values ?? Object.fromEntries(stop.exhibit.params.map((param) => [param.name, param.value]));
      const now = places.get(id)!.get(Edited)!;
      if (Object.keys(values).some((name) => now.values[name] !== values[name])) touch(page.set(id, values));
      if (now.code !== want?.code) touch(page.write(id, want?.code));
    }
    // Last, since writing code turns the boards to Three.js.
    if (to.framework !== view.framework) touch(page.use(to.framework));
    await sleep(500);
  }
  seen = known = undefined;
}
