import { parseSync } from 'vite';

/** The first and last line, counted from nought. */
export type Lines = [from: number, to: number];
type Span = readonly [start: number, end: number];

/** What may stand alone in an excerpt. */
const WHOLE = new Set([
  'VariableDeclaration',
  'ExpressionStatement',
  'ReturnStatement',
  'ForOfStatement',
  'ForStatement',
  'IfStatement',
  'JSXElement',
]);
/** Options that say a whole feature by themselves, so what they are given to can be left out. */
const PARTS = new Set(['flow', 'regions', 'exclusions']);
const SCRIPT = '<script setup>\n';

interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly key?: { readonly name?: string };
  readonly name?: unknown;
}

function statements(source: string, from: number): Span[] {
  const found: Span[] = [];
  const go = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(go);
    if (typeof node !== 'object' || node === null) return;
    const { type, start, end, key, name } = node as Node;
    const part =
      type === 'Property' ? key?.name : type === 'JSXAttribute' ? (name as { name?: string }).name : undefined;
    if (WHOLE.has(type) || (part !== undefined && PARTS.has(part))) found.push([from + start, from + end]);
    Object.values(node).forEach(go);
  };
  go(parseSync('a.tsx', source).program.body);
  return found;
}

/** The statements and elements of a sample. A Vue template is no program, so its tags are matched by hand. */
function wholes(code: string, vue: boolean): Span[] {
  if (!vue) return statements(code, 0);
  const opened = code.indexOf(SCRIPT);
  const closed = code.indexOf('</script>');
  const found = opened < 0 ? [] : statements(code.slice(opened + SCRIPT.length, closed), opened + SCRIPT.length);
  const open: { name: string; start: number }[] = [];
  for (const tag of code.matchAll(/<(\/?)([A-Z]\w*|template)((?:"[^"]*"|[^">])*?)(\/?)>/gu)) {
    if (tag.index < closed) continue;
    const end = tag.index + tag[0].length;
    if (tag[4] === '/') found.push([tag.index, end]);
    else if (tag[1] === '') open.push({ name: tag[2]!, start: tag.index });
    else {
      const { name, start } = open.pop()!;
      if (name !== 'template') found.push([start, end]);
    }
  }
  for (const { index, 0: whole, 1: value } of code.matchAll(/:flow="([^"]*)"/gu)) {
    found.push([index, index + whole.length]);
    // The value is an expression, so in brackets it is a program whose parts can stand alone as they do elsewhere.
    for (const [start, end] of statements(`(${value})`, index + ':flow="'.length - 1))
      if (end - start < value!.length) found.push([start, end]);
  }
  return found;
}

/** The lines that show the feature: the smallest whole things that name it, and one for each value to be dragged. */
export function excerpt(
  code: string,
  vue: boolean,
  show: RegExp | undefined,
  params: readonly string[],
): readonly Lines[] {
  const all = wholes(code, vue);
  const holds = ([start, end]: Span, at: number): boolean => start <= at && at < end;
  const kept = new Set<Span>();
  const keep = (at: number): void => {
    const around = all.filter((span) => holds(span, at)).sort((a, b) => a[1] - a[0] - (b[1] - b[0]));
    if (around[0] !== undefined) kept.add(around[0]);
  };
  if (show !== undefined) for (const { index } of code.matchAll(show)) keep(index);
  for (const name of params) {
    const uses = [...code.matchAll(new RegExp(`\\$${name}\\b`, 'gu'))].map(({ index }) => index);
    const seen = uses.some((at) => [...kept].some((span) => holds(span, at)));
    if (uses.length > 0 && !seen) keep(uses[0]!);
  }
  const lines = code.split('\n');
  const lineOf = (at: number): number => code.slice(0, at).split('\n').length - 1;
  const joined: Lines[] = [];
  const ranges = [...kept].map(([start, end]): Lines => [lineOf(start), lineOf(end - 1)]);
  for (const [from, to] of ranges.sort((a, b) => a[0] - b[0])) {
    const last = joined.at(-1);
    const touches = last !== undefined && lines.slice(last[1] + 1, from).every((line) => line === '');
    if (touches) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  return joined.length === 0 ? [[0, lines.length - 1]] : joined;
}
