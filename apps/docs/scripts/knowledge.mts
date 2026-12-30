import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ISLANDS, LIVE, STOPS } from '../src/islands/index.js';
import { indexSearch, type SearchRow } from '../src/search.js';
import type { Entry, Member } from './inventory.mjs';

// tsx scripts/knowledge.mts [folder]   What is known beyond the page: a few facts for each exhibit, the names it uses
// of the library, and where on GitHub to read on. Nothing that GitHub already has is copied. It fails on anything
// that points at nothing. With a folder it writes the two files the page looks things up in.
const root = fileURLToPath(new URL('..', import.meta.url));
const REPOSITORY = 'pmndrs/glyph';
const library = join(root, '../../packages/glyph');
const DOCS = 'site/docs/';
/** The longer pages to read on in, as they are at one commit: `scripts/pages.mts` writes down what they hold. */
const longer = JSON.parse(readFileSync(join(root, 'knowledge/pages.json'), 'utf8')) as {
  readonly commit: string;
  readonly pages: Readonly<Record<string, { title: string; about: string; sections: string[] }>>;
};

/** What an exhibit has below its three sentences. Kept by hand in knowledge/nodes/<island>.json, under its id. */
export interface Node {
  /** Questions people ask that this place answers, in their words. */
  readonly asks: readonly string[];
  /** Documentation to read on in, as `guides/layout/justify#bound-the-word-spaces`; the best comes first. */
  readonly pages: readonly string[];
  /** What it uses of the library: `#TextStyle.letterSpacing`, `three#Text`. */
  readonly api: readonly string[];
  /** Other exhibits worth going to from here. */
  readonly related: readonly string[];
  /** The facts most people need next, as short markdown. */
  readonly more?: string;
}
export interface Page {
  readonly title: string;
  readonly about: string;
  readonly sections: ReadonlySet<string>;
}
export interface Knowledge {
  readonly nodes: Readonly<Record<string, Node>>;
  readonly pages: ReadonlyMap<string, Page>;
  readonly api: ReadonlyMap<string, Entry>;
  /** What each place looks like, in words, for whoever does not see it: knowledge/pictures.json. */
  readonly pictures: Readonly<Record<string, string>>;
  /** What is wrong, in words. */
  readonly problems: readonly string[];
}
export interface Link {
  readonly title: string;
  readonly url: string;
}

export function load(): Knowledge {
  const problems: string[] = [];
  const pages = new Map(
    Object.entries(longer.pages).map(([id, page]): [string, Page] => [
      id,
      { ...page, sections: new Set(page.sections) },
    ]),
  );
  const api = new Map<string, Entry>();
  for (const entry of JSON.parse(readFileSync(join(root, 'src/api.json'), 'utf8')) as Entry[])
    api.set(`${entry.from.replace(/^@pmndrs\/glyph\/?/u, '')}#${entry.name}`, entry);

  const nodes: Record<string, Node> = {};
  for (const { slug: island } of ISLANDS) {
    const path = join(root, `knowledge/nodes/${island}.json`);
    if (existsSync(path)) Object.assign(nodes, JSON.parse(readFileSync(path, 'utf8')));
  }
  for (const id of STOPS.keys()) if (nodes[id] === undefined) problems.push(`${id} has nothing below its page`);
  for (const [id, node] of Object.entries(nodes)) {
    if (!STOPS.has(id)) problems.push(`${id} is not an exhibit`);
    if (node.asks.length < 2) problems.push(`${id} answers fewer than two questions`);
    if (node.more === undefined) problems.push(`${id} says nothing more than its page`);
    else if (node.more.length > 1000)
      problems.push(`${id} says too much more: ${node.more.length} letters, 1000 at most`);
    // micro is not released, so what it exports is not listed.
    if (node.api.length === 0 && !id.startsWith('micro/')) problems.push(`${id} names nothing of the library`);
    for (const one of node.pages) {
      const [page, part] = one.split('#');
      const found = pages.get(page!);
      if (found === undefined || (part !== undefined && !found.sections.has(part)))
        problems.push(`${id} leads to ${one}, which is not there`);
    }
    for (const one of node.related)
      if (!STOPS.has(one)) problems.push(`${id} is related to ${one}, which is not there`);
    for (const one of node.api)
      if (entryOf(api, one) === undefined) problems.push(`${id} uses ${one}, which is not exported`);
  }
  const pictures = JSON.parse(readFileSync(join(root, 'knowledge/pictures.json'), 'utf8')) as Record<string, string>;
  if (LIVE) Object.assign(pictures, JSON.parse(readFileSync(join(root, 'knowledge/micro-pictures.json'), 'utf8')));
  const drawn = ['home', ...ISLANDS.map((one) => one.slug), ...STOPS.keys()];
  for (const id of drawn) if ((pictures[id] ?? '') === '') problems.push(`${id} has no picture in words`);
  for (const [id, words] of Object.entries(pictures)) {
    if (!drawn.includes(id)) problems.push(`${id} has a picture in words, but is not a place`);
    if (words.length > 260) problems.push(`the picture of ${id} takes ${words.length} letters, 260 at most`);
  }
  return { nodes, pages, api, pictures, problems };
}

/** What `three#Text.measure` stands for. */
export function entryOf(
  api: Knowledge['api'],
  address: string,
): { readonly entry: Entry; readonly member?: Member } | undefined {
  const [, name, part] = /^([^.]*#[^.]+)(?:\.(.+))?$/u.exec(address) ?? [];
  const entry = name === undefined ? undefined : api.get(name);
  if (entry === undefined || part === undefined) return entry && { entry };
  const member = entry.members.find((one) => one.name === part);
  return member && { entry, member };
}

/** Where a page of the documentation is. The plain text of it costs a reader far less than GitHub's own page. */
export const pageAt = (address: string): string => {
  const [page] = address.split('#');
  return `https://raw.githubusercontent.com/${REPOSITORY}/${longer.commit}/${DOCS}${page}.mdx`;
};
/** Where an export is written on main, at the line it has here. */
export function sourceAt({ name, source }: Entry): string {
  const path = source.replace(/:\d+$/u, '');
  const line = readFileSync(join(library, path), 'utf8')
    .split('\n')
    .findIndex((one) => new RegExp(`\\b(?:function|class|interface|type|const) ${name}\\b`, 'u').test(one));
  return `https://github.com/${REPOSITORY}/blob/main/packages/glyph/${path}${line < 0 ? '' : `#L${line + 1}`}`;
}

/** Where to read on about an exhibit. The section to look for in a page is in its title. */
export function linksOf({ nodes, pages, api }: Knowledge, id: string): Link[] {
  const node = nodes[id];
  if (node === undefined) return [];
  const read = node.pages.map((one): Link => {
    const [page, part] = one.split('#');
    return { title: `${pages.get(page!)!.title}${part === undefined ? '' : `, section "${part}"`}`, url: pageAt(one) };
  });
  const source = node.api.map(
    (one): Link => ({
      title: `source of ${one.split('#')[1]!.split('.')[0]}`,
      url: sourceAt(entryOf(api, one)!.entry),
    }),
  );
  const all = [...read, ...source];
  return all.filter(({ url }, index) => all.findIndex((one) => one.url === url) === index);
}

export function filesOf({ nodes, pages, api }: Knowledge): Map<string, string> {
  const flat = (words: string): string => words.replaceAll(/\s+/gu, ' ').trim();
  const find: (readonly [SearchRow, string])[] = [
    ...[...STOPS].map(([id, { exhibit }]): readonly [SearchRow, string] => {
      const node = nodes[id];
      const uses = node?.api.map((one) => one.split('#')[1]!) ?? [];
      return [
        ['place', id, exhibit.title, exhibit.summary],
        flat([exhibit.use, ...(node?.asks ?? []), ...uses].join(' ')),
      ];
    }),
    ...[...pages].map(([id, { title, about }]): readonly [SearchRow, string] => [
      ['guide', pageAt(id), title, about],
      '',
    ]),
    ...[...api].map(([address, { name, doc }]): readonly [SearchRow, string] => [
      ['api', address, name, flat(doc).slice(0, 80)],
      '',
    ]),
  ];
  const entries = [...api].map(([address, entry]) => {
    const { kind, signature, doc, members } = entry;
    return [address, { kind, signature, doc, members, source: sourceAt(entry) }];
  });
  return new Map([
    [
      'agent/find.json',
      JSON.stringify(find.map(([row, related]) => [...row.slice(0, 3), flat([row[3], related].join(' '))])),
    ],
    ['agent/search.json', JSON.stringify(indexSearch(find))],
    ['agent/api.json', JSON.stringify(Object.fromEntries(entries))],
  ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const known = load();
  const [, , folder] = process.argv;
  const files = filesOf(known);
  if (folder !== undefined)
    for (const [name, written] of files) {
      const path = join(folder, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, written);
    }
  const about = known.problems.length > 40 ? [...known.problems.slice(0, 40), '…'] : known.problems;
  console.log(about.join('\n'));
  const sizes = [...files].map(([name, { length }]) => `${name} ${Math.round(length / 1024)} KB`).join(', ');
  console.log(
    `${Object.keys(known.nodes).length} of ${STOPS.size} exhibits, ${known.pages.size} pages, ${known.api.size} exports, ${sizes}, ${known.problems.length} problems`,
  );
  process.exitCode = known.problems.length > 0 ? 1 : 0;
}
