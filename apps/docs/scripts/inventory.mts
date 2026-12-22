import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';

// Reads the library's own entry points and writes down every name they export: what it is, its signature and its comment.
const root = resolve(import.meta.dirname, '../../../packages/glyph');
const { parseSync } = createRequire(`${root}/package.json`)('oxc-parser') as typeof import('oxc-parser');

export interface Entry {
  readonly name: string;
  readonly from: string;
  readonly kind: 'function' | 'class' | 'constant' | 'type' | 'namespace';
  readonly doc: string;
  readonly signature: string;
  readonly source: string;
  /** What an options object or a class holds, each with its own comment. */
  readonly members: readonly Member[];
}
export interface Member {
  readonly name: string;
  readonly signature: string;
  readonly doc: string;
}
interface Found extends Omit<Entry, 'name' | 'from'> {}
type Node = Record<string, any>;

const files = new Map<string, { text: string; body: Node[]; comments: Node[] }>();
const load = (file: string) => {
  let made = files.get(file);
  if (made === undefined) {
    const text = readFileSync(file, 'utf8');
    const { program, comments } = parseSync(file, text) as unknown as { program: { body: Node[] }; comments: Node[] };
    files.set(file, (made = { text, body: program.body, comments }));
  }
  return made;
};
const locate = (from: string, to: string): string | undefined => {
  if (!to.startsWith('.')) return undefined;
  const base = resolve(dirname(from), to).replace(/\.js$/u, '');
  for (const end of ['.ts', '.tsx']) {
    try {
      readFileSync(base + end);
      return base + end;
    } catch {}
  }
  throw new Error(`${from} imports ${to}, which is not there`);
};

/** The documentation comment that stands right before something. */
function comment(file: string, node: Node): string {
  const { text, comments } = load(file);
  const before = comments.findLast((c) => c.end <= node.start && /^\s*$/u.test(text.slice(c.end, node.start)));
  return before?.type === 'Block' && before.value.startsWith('*')
    ? before.value
        .replace(/^\*+/u, '')
        .replace(/^\s*\* ?/gmu, '')
        .trim()
    : '';
}

/** The public parts of an interface, an object type or a class, wherever in a type they are written. */
function membersOf(file: string, node: Node): Member[] {
  const { text } = load(file);
  const found: Member[] = [];
  const take = (one: Node): void => {
    const name = one.key?.name ?? one.key?.value;
    if (typeof name !== 'string' || one.key.type === 'PrivateIdentifier' || one.computed === true) return;
    if (one.accessibility === 'private' || one.accessibility === 'protected' || one.kind === 'constructor') return;
    const body = one.value?.body?.start ?? (one.type === 'PropertyDefinition' ? one.value?.start : undefined);
    const signature = text
      .slice(one.start, body ?? one.end)
      .replace(/\s+/gu, ' ')
      .replace(/[\s={;,]+$/u, '');
    found.push({ name, signature: signature.slice(0, 600), doc: comment(file, one) });
  };
  const go = (type: Node | undefined): void => {
    if (type === undefined || type === null) return;
    if (type.type === 'TSTypeLiteral') type.members.forEach(take);
    else if (type.type === 'TSIntersectionType' || type.type === 'TSUnionType') type.types.forEach(go);
    else if (type.type === 'TSParenthesizedType') go(type.typeAnnotation);
    else if (type.type === 'TSTypeReference') type.typeArguments?.params.forEach(go);
  };
  if (node.type === 'TSInterfaceDeclaration' || node.type === 'ClassDeclaration') node.body.body.forEach(take);
  if (node.type === 'TSTypeAliasDeclaration') go(node.typeAnnotation);
  return found;
}

function describe(file: string, node: Node, outer: Node, onlyType: boolean): Found {
  const { text } = load(file);
  const doc = comment(file, outer);
  const end = node.type === 'ClassDeclaration' ? node.body.start : (node.body?.start ?? node.end);
  const signature = text.slice(node.start, end).replace(/\s+/gu, ' ').trim().slice(0, 1200);
  const line = text.slice(0, node.start).split('\n').length;
  const kinds: Record<string, Entry['kind']> = {
    FunctionDeclaration: 'function',
    TSDeclareFunction: 'function',
    ClassDeclaration: 'class',
    TSInterfaceDeclaration: 'type',
    TSTypeAliasDeclaration: 'type',
  };
  const whole = kinds[node.type] === 'type' ? text.slice(node.start, node.end) : signature;
  return {
    kind: onlyType ? 'type' : (kinds[node.type] ?? 'constant'),
    doc,
    signature: whole.slice(0, 2400),
    source: `${relative(root, file)}:${line}`,
    members: membersOf(file, node),
  };
}

/** Follows a name to where it is written. */
function find(file: string, name: string, onlyType = false): Found | undefined {
  const { body } = load(file);
  for (const statement of body) {
    const made = statement.type === 'ExportNamedDeclaration' ? (statement.declaration ?? undefined) : statement;
    if (made?.id?.name === name) return describe(file, made, statement, onlyType);
    if (made?.type === 'VariableDeclaration')
      for (const one of made.declarations) if (one.id.name === name) return describe(file, one, statement, onlyType);
    if (statement.type === 'ExportNamedDeclaration')
      for (const one of statement.specifiers) {
        if (one.exported.name !== name) continue;
        const type = onlyType || statement.exportKind === 'type' || one.exportKind === 'type';
        const to = statement.source && locate(file, statement.source.value);
        if (statement.source && to === undefined)
          return {
            kind: type ? 'type' : 'constant',
            doc: `From ${statement.source.value}.`,
            signature: name,
            source: relative(root, file),
            members: [],
          };
        if (to) return find(to, one.local.name, type);
        if (one.local.name !== name) return find(file, one.local.name, type);
      }
    if (statement.type === 'ExportAllDeclaration' && !statement.exported) {
      const to = locate(file, statement.source.value);
      const found = to && names(to).has(name) ? find(to, name, onlyType) : undefined;
      if (found) return found;
    }
  }
  for (const statement of body)
    if (statement.type === 'ImportDeclaration')
      for (const one of statement.specifiers)
        if (one.local.name === name) {
          const to = locate(file, statement.source.value);
          return to && one.imported ? find(to, one.imported.name, onlyType) : undefined;
        }
  return undefined;
}

function names(file: string): Set<string> {
  const all = new Set<string>();
  for (const statement of load(file).body) {
    if (statement.type === 'ExportNamedDeclaration') {
      const made = statement.declaration;
      if (made?.id) all.add(made.id.name);
      for (const one of made?.declarations ?? []) all.add(one.id.name);
      for (const one of statement.specifiers) all.add(one.exported.name);
    } else if (statement.type === 'ExportAllDeclaration') {
      const to = locate(file, statement.source.value);
      if (to) for (const name of names(to)) all.add(name);
    }
  }
  return all;
}

const { exports: map, name: pack } = JSON.parse(readFileSync(`${root}/package.json`, 'utf8'));
const written = resolve(import.meta.dirname, '../src/api.json');
const all: Entry[] = [];
for (const [path, target] of Object.entries<any>(map)) {
  if (target === null || path.includes('*') || typeof target === 'string' || !/\.tsx?$/u.test(target.source ?? ''))
    continue;
  const file = resolve(root, target.source);
  for (const name of [...names(file)].sort()) {
    const found = find(file, name);
    if (found === undefined) throw new Error(`${path} exports ${name}, which could not be followed`);
    all.push({ name, from: pack + path.slice(1), ...found });
  }
}
writeFileSync(written, `[\n${all.map((one) => JSON.stringify(one)).join(',\n')}\n]\n`);
const count = new Map<string, Map<string, number>>();
for (const { from, kind } of all) {
  const row = count.get(from) ?? new Map();
  count.set(from, row.set(kind, (row.get(kind) ?? 0) + 1));
}
for (const [from, row] of count) console.log(from.padEnd(34), [...row].map(([kind, n]) => `${n} ${kind}`).join(', '));
