import fuzzysort from 'fuzzysort';

import { HOME } from './home.js';

export type SearchKind = 'place' | 'guide' | 'api';
export type SearchRow = readonly [kind: SearchKind, address: string, title: string, summary: string];
export interface SearchIndex {
  readonly rows: readonly SearchRow[];
  readonly names: Readonly<Record<string, readonly number[]>>;
  readonly terms: Readonly<Record<string, readonly (readonly [row: number, weight: number])[]>>;
}

const common = new Set(
  'about add and are between can could did does doing for from get give glyph had has have how into its just make much need not now only same should show some than that the their them then there these they this those through too use used using want was were what when where which while who why will with would you your text'.split(
    ' ',
  ),
);

function termsOf(text: string): string[] {
  return text
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 2 || /\d/u.test(word))
    .filter((word) => !common.has(word))
    .map((word) => (word.length > 4 && /[^suai]s$/u.test(word) ? word.slice(0, -1) : word));
}

/** Compile the postings once at build time. A word's best field wins within each row. */
export function indexSearch(documents: readonly (readonly [row: SearchRow, related: string])[]): SearchIndex {
  const terms = new Map<string, [number, number][]>();
  const names = new Map<string, number[]>();
  const rows = documents.map(([row, related], at) => {
    const [kind, address, title, summary] = row;
    const exactNames = new Set(kind === 'guide' ? [title.toLowerCase()] : [title.toLowerCase(), address.toLowerCase()]);
    for (const name of exactNames) {
      const matches = names.get(name);
      if (matches === undefined) names.set(name, [at]);
      else matches.push(at);
    }
    const weights = new Map<string, number>();
    const fields = [summary, related, address.replace(/^https?:\/\/[^/]+\//u, ''), title];
    for (const [field, value] of fields.entries()) {
      for (const word of termsOf(value)) weights.set(word, field + 1);
    }
    for (const [word, weight] of weights) {
      const posting = terms.get(word);
      if (posting === undefined) terms.set(word, [[at, weight]]);
      else posting.push([at, weight]);
    }
    return row;
  });
  return { rows, names: Object.fromEntries(names), terms: Object.fromEntries(terms) };
}

export function findDocs(index: SearchIndex, query: string, kind: SearchKind, limit: number): SearchRow[] {
  const words = [...new Set(termsOf(query.slice(0, 200)))];
  const name = query.trim().toLowerCase();
  const exactRows = new Set(Object.hasOwn(index.names, name) ? index.names[name] : []);
  const scores = new Map<number, number>();
  for (const row of exactRows) if (index.rows[row]![0] === kind) scores.set(row, 0);
  let vocabulary: string[] | undefined;
  for (const word of words) {
    const exact = Object.hasOwn(index.terms, word);
    const matches = exact
      ? [{ target: word, score: 1 }]
      : word.length < 4
        ? []
        : fuzzysort.go(word, (vocabulary ??= Object.keys(index.terms)), { threshold: 0.33, limit: 2 });
    const best = new Map<number, number>();
    for (const { target, score } of matches) {
      const postings = index.terms[target]!;
      const rarity = 1 + Math.log((index.rows.length + 1) / (postings.length + 1));
      for (const [row, weight] of postings) {
        if (index.rows[row]![0] !== kind) continue;
        const points = weight * rarity * (exact ? 1 : 0.45 + 0.35 * score);
        best.set(row, Math.max(best.get(row) ?? 0, points));
      }
    }
    for (const [row, points] of best) scores.set(row, (scores.get(row) ?? 0) + points);
  }
  return [...scores]
    .sort(([one, points], [two, other]) => Number(exactRows.has(two)) - Number(exactRows.has(one)) || other - points)
    .slice(0, limit)
    .map(([row]) => index.rows[row]!);
}

let index: Promise<SearchIndex> | undefined;
export function loadSearch(): Promise<SearchIndex> {
  index ??= fetch(`${HOME}/agent/search.json`)
    .then((response) => {
      if (!response.ok) throw new Error('Search index is unavailable.');
      return response.json() as Promise<SearchIndex>;
    })
    .catch((error: unknown) => {
      index = undefined;
      throw error;
    });
  return index;
}
