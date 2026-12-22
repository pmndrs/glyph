import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'vite';

import { STOPS } from '../src/islands/index.js';
import { excerpt, type Lines } from './excerpt.mjs';

// tsx scripts/samples.mts   Writes every exhibit's code for every framework to src/samples.json, from the one it is
// written in. A file samples/<island>/<exhibit>.<framework>.txt takes the place of what would be made here.
const { format } = (await import(new URL('../../../node_modules/oxfmt/dist/index.js', import.meta.url).href)) as {
  format(name: string, code: string, options: object): Promise<{ code: string; errors: unknown[] }>;
};
const root = fileURLToPath(new URL('..', import.meta.url));
const FRAMEWORKS = ['three', 'react', 'vue', 'typegpu', 'pixi', 'pixi-react'] as const;
type Framework = (typeof FRAMEWORKS)[number];
/** What a framework cannot do, in words a reader is shown. */
class Missing extends Error {}

type Ast = { type: string; start: number; end: number; [key: string]: any };
interface Expr {
  readonly node: Ast;
  readonly source: string;
}
interface Drawn {
  readonly kind: 'element';
  readonly tag: string;
  readonly props: ReadonlyMap<string, Expr>;
  readonly content: string | undefined;
  readonly reads: readonly Expr[];
  readonly inside: readonly Item[];
}
interface List {
  readonly kind: 'list';
  /** `count` when it only counts, else what is gone through. */
  readonly count: Expr | undefined;
  readonly over: Expr | undefined;
  readonly item: string | undefined;
  readonly index: string | undefined;
  readonly body: Drawn;
}
interface Const {
  readonly kind: 'const';
  readonly names: readonly string[];
  readonly target: string;
  readonly value: Expr;
}
type Item = Drawn | List | Const;

/** Adjacent elements are no program, so each statement of the snippet is read alone. They start at the first column. */
function chunks(code: string): string[] {
  const out: string[] = [];
  let open = false;
  for (const line of code.split('\n')) {
    const starts = /^(?:<[A-Za-z>]|\{|const |import |[a-z]\w*[.(])/u.test(line);
    if (starts || !open) out.push(line);
    else out[out.length - 1] += `\n${line}`;
    open = true;
  }
  return out.map((one) => one.trim()).filter((one) => one !== '');
}
const walk = (
  node: unknown,
  see: (node: Ast, above: readonly Ast[]) => boolean | void,
  above: readonly Ast[] = [],
): void => {
  if (Array.isArray(node)) return node.forEach((one) => walk(one, see, above));
  if (typeof node !== 'object' || node === null || typeof (node as Ast).type !== 'string') return;
  const here = node as Ast;
  if (see(here, above) === false) return;
  for (const [key, value] of Object.entries(here)) if (key !== 'type') walk(value, see, [...above, here]);
};
const isName = (node: Ast, above: readonly Ast[]): boolean => {
  const parent = above.at(-1);
  if (node.type !== 'Identifier') return false;
  if (parent?.type === 'MemberExpression' && parent['property'] === node && !parent['computed']) return false;
  return !(parent?.type === 'Property' && parent['key'] === node && !parent['shorthand']);
};
function namesIn(expr: Expr): Set<string> {
  const found = new Set<string>();
  walk(expr.node, (node, above) => void (isName(node, above) && found.add(node['name'] as string)));
  return found;
}
/** The expression with some of its names written another way. */
function rename(expr: Expr, to: (name: string) => string | undefined): string {
  const base = expr.node.start;
  const edits: [number, number, string][] = [];
  walk(expr.node, (node, above) => {
    if (!isName(node, above)) return;
    const now = to(node['name'] as string);
    if (now === undefined) return;
    const parent = above.at(-1);
    const short = parent?.type === 'Property' && parent['shorthand'];
    edits.push([node.start - base, node.end - base, short ? `${node['name']}: ${now}` : now]);
  });
  let text = expr.source;
  const done = new Set<number>();
  for (const [start, end, now] of edits.sort((a, b) => b[0] - a[0])) {
    if (done.has(start)) continue;
    done.add(start);
    text = text.slice(0, start) + now + text.slice(end);
  }
  return text;
}

function read(code: string): Item[] {
  return chunks(code).map((chunk) => {
    const wrapped = chunk.startsWith('{') ? `<>${chunk}</>` : chunk;
    const { program, errors } = parseSync('a.tsx', wrapped, { lang: 'tsx' } as never) as unknown as {
      program: Ast;
      errors: { message: string }[];
    };
    if (errors.length > 0) throw new Error(`${errors[0]!.message} in\n${chunk}`);
    const expr = (node: Ast): Expr => {
      while (node.type === 'ParenthesizedExpression') node = node['expression'];
      return { node, source: wrapped.slice(node.start, node.end) };
    };
    const statement = program['body'][0] as Ast;
    if (statement.type === 'VariableDeclaration') {
      const [one] = statement['declarations'];
      const names: string[] = [];
      walk(one.id, (node, above) => void (isName(node, above) && names.push(node['name'])));
      return {
        kind: 'const',
        names,
        target: wrapped.slice(one.id.start, one.id.end),
        value: expr(one.init),
      } satisfies Const;
    }
    let value = statement['expression'] as Ast;
    if (value.type === 'JSXFragment') value = value['children'][0].expression;
    return item(value);

    function item(node: Ast): Drawn | List {
      while (node.type === 'ParenthesizedExpression') node = node['expression'];
      if (node.type === 'JSXElement') return element(node);
      if (node.type !== 'CallExpression') throw new Error(`cannot translate ${wrapped.slice(node.start, node.end)}`);
      const { callee, arguments: given } = node as Ast & { callee: Ast; arguments: Ast[] };
      const make = given.at(-1)!;
      const params = make['params'] as Ast[];
      const named = (at: number): string | undefined =>
        params[at] === undefined ? undefined : wrapped.slice(params[at].start, params[at].end);
      const body = item(make['body']) as Drawn;
      const from = wrapped.slice(callee.start, callee.end);
      if (from === 'Array.from' && given[0]!.type === 'ObjectExpression')
        return {
          kind: 'list',
          count: expr(given[0]!['properties'][0].value),
          over: undefined,
          item: undefined,
          index: named(1),
          body,
        };
      const over = from === 'Array.from' ? given[0]! : callee['object'];
      return { kind: 'list', count: undefined, over: expr(over), item: named(0), index: named(1), body };
    }
    function element(node: Ast): Drawn {
      const props = new Map<string, Expr>();
      for (const attribute of node['openingElement'].attributes as Ast[]) {
        const { value: given } = attribute as Ast & { value: Ast | null };
        const text = (source: string): Expr => ({
          node: { type: 'Literal', start: 0, end: source.length, value: source },
          source,
        });
        props.set(
          attribute['name'].name,
          given === null
            ? text('true')
            : given.type === 'JSXExpressionContainer'
              ? expr(given['expression'])
              : text(`'${given['value']}'`),
        );
      }
      const parts: string[] = [];
      const reads: Expr[] = [];
      const inside: Item[] = [];
      for (const child of node['children'] as Ast[]) {
        if (child.type === 'JSXText') {
          const words = (child['value'] as string)
            .trim()
            .split(/\s*\n\s*/u)
            .join(' ');
          if (words !== '') parts.push(`'${words.replaceAll("'", "\\'")}'`);
        } else if (child.type === 'JSXElement') inside.push(element(child));
        else {
          let holds = false;
          walk(child['expression'], (one) => void (holds ||= one.type === 'JSXElement'));
          if (holds) inside.push(item(child['expression']));
          else {
            const made = expr(child['expression']);
            parts.push(made.source);
            reads.push(made);
          }
        }
      }
      return {
        kind: 'element',
        tag: node['openingElement'].name.name,
        props,
        content: parts.length === 0 ? undefined : parts.join(' + '),
        reads,
        inside,
      };
    }
  });
}

const isMaterial = (value: Expr): boolean => /^define(?:Text|Shape)Material\(/u.test(value.source);
/** Names whose value is new in every frame, or read from something already drawn. */
function spread(items: readonly Item[], from: Iterable<string>): Set<string> {
  const all = new Set(from);
  for (const one of items)
    // In a material `time` is a node and stays one.
    if (one.kind === 'const' && !isMaterial(one.value) && [...namesIn(one.value)].some((name) => all.has(name)))
      one.names.forEach((name) => all.add(name));
  return all;
}
const uses = (expr: Expr | undefined, names: ReadonlySet<string>): boolean =>
  expr !== undefined && [...namesIn(expr)].some((name) => names.has(name));
const elements = (items: readonly Item[]): Drawn[] =>
  items.flatMap((one) =>
    one.kind === 'const' ? [] : one.kind === 'list' ? elements([one.body]) : [one, ...elements(one.inside)],
  );

/** What an angle or a height is on a page whose y points down. */
function negate({ node, source }: Expr): string {
  const slice = (one: Ast): string => source.slice(one.start - node.start, one.end - node.start);
  const inner = (one: Ast): Expr => ({ node: one, source: slice(one) });
  if (node.type === 'Literal') return Number(node['value']) === 0 ? '0' : `-${source}`;
  if (node.type === 'UnaryExpression' && node['operator'] === '-') return slice(node['argument']);
  if (node.type === 'BinaryExpression' && ['*', '/'].includes(node['operator'])) {
    const left = node['left'] as Ast;
    if (left.type === 'UnaryExpression' || left.type === 'BinaryExpression')
      return `${negate(inner(left))} ${node['operator']} ${slice(node['right'])}`;
  }
  if (
    node.type === 'BinaryExpression' &&
    ['+', '-'].includes(node['operator']) &&
    ['UnaryExpression', 'BinaryExpression', 'Literal'].includes(node['left'].type)
  )
    return `${negate(inner(node['left']))} ${node['operator'] === '+' ? '-' : '+'} ${slice(node['right'])}`;
  return node.type === 'Identifier' || node.type === 'MemberExpression' || node.type === 'CallExpression'
    ? `-${source}`
    : `-(${source})`;
}
const triple = (expr: Expr | undefined): Expr[] | undefined =>
  expr === undefined
    ? undefined
    : expr.node.type === 'ArrayExpression'
      ? (expr.node['elements'] as Ast[]).map((node) => ({
          node,
          source: expr.source.slice(node.start - expr.node.start, node.end - expr.node.start),
        }))
      : undefined;

/** Styles stacked in a list, as one object, for the entries that take one. */
const stacked = (prop: string, value: Expr): string =>
  (prop === 'style' || prop === 'layout') && value.node.type === 'ArrayExpression'
    ? `{ ${triple(value)!
        .map(({ source }) => (source.startsWith('{') ? source.slice(1, -1).trim() : `...${source}`))
        .join(', ')} }`
    : value.source;

const PLACE = new Set([
  'position',
  'rotation',
  'scale',
  'visible',
  'castShadow',
  'ref',
  'key',
  'renderOrder',
  'batching',
]);
interface Target {
  readonly update: string;
  readonly root: string;
  make(drawn: Drawn, given: readonly [string, string][]): string;
  place(name: string, drawn: Drawn, only: (expr: Expr) => boolean): string[];
  /** Placement that is given with the rest rather than set afterwards. */
  own?(drawn: Drawn): [string, string][];
  add(parent: string, child: string): string | undefined;
}
const record = (given: readonly [string, string][]): string =>
  `{ ${given.map(([name, value]) => (name === value ? name : `${name}: ${value}`)).join(', ')} }`;
const nodePlace =
  (add: 'three' | 'pixi') =>
  (name: string, { props, tag }: Drawn, only: (expr: Expr) => boolean): string[] => {
    const out: string[] = [];
    const set = (prop: string): void => {
      const value = props.get(prop);
      if (value === undefined || !only(value)) return;
      out.push(
        `${name}.${prop}.set(${
          triple(value)
            ?.map((one) => one.source)
            .join(', ') ?? `...${value.source}`
        });`,
      );
    };
    set('position');
    set('rotation');
    const scale = props.get('scale');
    if (scale !== undefined && only(scale))
      out.push(add === 'three' ? `${name}.scale.setScalar(${scale.source});` : `${name}.scale.set(${scale.source});`);
    for (const prop of ['visible', 'castShadow'] as const) {
      const value = props.get(prop);
      if (value === undefined || !only(value) || tag === 'directionalLight') continue;
      if (prop === 'castShadow' && add === 'pixi') throw new Missing('Text casts no shadows in PixiJS 3D.');
      out.push(`${name}.${prop} = ${value.source};`);
    }
    return out;
  };
const TARGETS: Record<'three' | 'pixi' | 'typegpu', Target> = {
  three: {
    update: 'set',
    root: 'scene',
    make({ tag, props }, given) {
      if (tag === 'Text') return `three.createText(${record(given)})`;
      if (tag === 'Shape') return `new Shape(${record(given)})`;
      if (tag === 'Svg') return `new Svg(${props.get('source')!.source})`;
      if (tag === 'ShapeGroup') return 'new ShapeGroup()';
      if (tag === 'directionalLight') return 'new DirectionalLight()';
      const group = ['batching', 'renderOrder'].flatMap((name) =>
        props.has(name) ? [[name, props.get(name)!.source] as [string, string]] : [],
      );
      if (tag === 'TextGroup') return `three.createTextGroup(${group.length === 0 ? '' : record(group)})`;
      throw new Error(`no ${tag} in Three.js`);
    },
    place(name, drawn, only) {
      const light = drawn.tag === 'directionalLight' ? [`${name}.castShadow = true;`] : [];
      return [...light, ...nodePlace('three')(name, drawn, only)];
    },
    add: (parent, child) => `${parent}.add(${child});`,
  },
  pixi: {
    update: 'update',
    root: 'view.root',
    make({ tag, props }, given) {
      if (tag === 'Text') return `pixi3d.createText(${record(given)})`;
      if (tag === 'Shape') return `new Pixi3DShape(${record(given)})`;
      if (tag === 'Svg') return `new Pixi3DSvg(${props.get('source')!.source})`;
      if (tag === 'ShapeGroup' || tag === 'TextGroup') return 'new Container3D()';
      throw new Missing('Text casts no shadows in PixiJS 3D.');
    },
    place: nodePlace('pixi'),
    add: (parent, child) => `${parent}.addChild(${child});`,
  },
  typegpu: {
    update: 'update',
    root: '',
    make({ tag, props }, given) {
      if (tag === 'Text') return `surface.createText(${record(given)})`;
      if (tag === 'Shape') return `shapes.createShape(${record(given)})`;
      if (tag === 'Svg') {
        const scale = props.get('scale')?.source;
        return `shapes.createSvg(${props.get('source')!.source}${scale === undefined ? '' : `, { transform: [${scale}, 0, 0, ${scale}, 0, 0] }`})`;
      }
      throw new Missing('A TypeGPU surface has no scene, so it has no lights and no shadows.');
    },
    place: () => [],
    own({ tag, props }) {
      if (props.has('castShadow'))
        throw new Missing('A TypeGPU surface has no scene, so it has no lights and no shadows.');
      const at = triple(props.get('position'));
      const [x, y] = [at?.[0]?.source ?? '0', at?.[1] === undefined ? '0' : negate(at[1])];
      const scale = props.get('scale')?.source;
      const shown: [string, string][] =
        props.has('visible') && tag === 'Shape' ? [['visible', props.get('visible')!.source]] : [];
      if (tag === 'Text') return at === undefined ? [] : [['position', `[${x}, ${y}]`]];
      if (at === undefined && scale === undefined) return shown;
      return [...shown, ['transform', `[${scale ?? 1}, 0, 0, ${scale ?? 1}, ${x}, ${y}]`]];
    },
    add: () => undefined,
  },
};

function imperative(items: readonly Item[], id: 'three' | 'pixi' | 'typegpu'): string {
  const target = TARGETS[id];
  const moving = spread(items, ['time', 'pointer']);
  const lines: string[] = [];
  const frame: string[] = [];
  const taken = new Set([
    'scene',
    'surface',
    'shapes',
    'three',
    'view',
    'pixi3d',
    ...items.flatMap((one) => (one.kind === 'const' ? one.names : [])),
  ]);
  const name = (tag: string, wanted: string | undefined): string => {
    const base =
      wanted ??
      {
        Text: 'text',
        Shape: 'shape',
        Svg: 'drawing',
        ShapeGroup: 'group',
        TextGroup: 'group',
        directionalLight: 'sun',
      }[tag]!;
    let made = base;
    for (let k = 2; taken.has(made); k += 1) made = `${base}${k}`;
    taken.add(made);
    return made;
  };
  for (const { props } of elements(items)) if (props.has('ref')) taken.delete(props.get('ref')!.source);

  const given = (drawn: Drawn, only: (expr: Expr) => boolean, all: boolean): [string, string][] => {
    const out: [string, string][] = [];
    if (drawn.tag === 'Text' && all) out.push(['font', drawn.props.get('font')?.source ?? 'inter']);
    if (drawn.content !== undefined && (all ? true : drawn.reads.some(only))) out.push(['text', drawn.content]);
    for (const [prop, value] of drawn.props)
      if (!PLACE.has(prop) && prop !== 'font' && prop !== 'source' && (all || only(value)))
        out.push([prop, id === 'three' ? value.source : stacked(prop, value)]);
    return [
      ...out,
      ...(all ||
      (target.own !== undefined &&
        ['position', 'scale'].some((prop) => drawn.props.has(prop) && only(drawn.props.get(prop)!)))
        ? (target.own?.(drawn) ?? [])
        : []),
    ];
  };
  const moves = (drawn: Drawn, here: ReadonlySet<string>): boolean =>
    [...drawn.props.values(), ...drawn.reads].some((expr) => uses(expr, here));
  /** Its lines, and what it is called when it had to have a name. */
  const draw = (
    drawn: Drawn,
    parent: string,
    here: ReadonlySet<string>,
    keep: boolean,
  ): { lines: string[]; name: string | undefined; frame: string[] } => {
    const still = (expr: Expr): boolean => !uses(expr, here);
    const animated = moves(drawn, here);
    if (drawn.props.has('material') && id !== 'three')
      throw new Missing(
        id === 'pixi' ? 'PixiJS 3D takes its own materials.' : 'Colour a TypeGPU surface in transformColor.',
      );
    const all = given(drawn, still, true);
    // Something that moves starts where it is at time 0 and is changed from there.
    const start = (text: string): string => text.replaceAll(/\btime\b/gu, '0');
    const groups = drawn.tag === 'TextGroup' || drawn.tag === 'ShapeGroup';
    if (groups && id === 'typegpu') {
      const inner = drawn.inside.map((one) => put(one, '', here));
      return { lines: inner.flatMap((one) => one.lines), name: undefined, frame: inner.flatMap((one) => one.frame) };
    }
    const mover = (prop: string): boolean => drawn.props.has(prop) && !still(drawn.props.get(prop)!);
    const made = target.make(
      drawn,
      all
        .filter(
          ([prop]) =>
            prop === 'path' || !(mover(prop) || (prop === 'transform' && (mover('position') || mover('scale')))),
        )
        .map(([prop, value]) => [prop, animated ? start(value) : value]),
    );
    const called =
      keep || animated || groups || target.place('x', drawn, () => true).length > 0 || drawn.props.has('ref')
        ? name(drawn.tag, drawn.props.get('ref')?.source)
        : undefined;
    const add = target.add(parent, called ?? made);
    const out =
      called === undefined
        ? [add ?? `${made};`]
        : [`const ${called} = ${made};`, ...target.place(called, drawn, still), ...(add === undefined ? [] : [add])];
    const each: string[] = [];
    if (animated) {
      const changes = given(drawn, (expr) => !still(expr), false);
      if (changes.length > 0) each.push(`${called}.${target.update}(${record(changes)});`);
      each.push(...target.place(called!, drawn, (expr) => !still(expr)));
    }
    if (groups)
      for (const one of drawn.inside) {
        const inner = put(one, called!, here);
        out.push(...inner.lines);
        each.push(...inner.frame);
      }
    return { lines: out, name: called, frame: each };
  };
  const put = (one: Drawn | List, parent: string, here: ReadonlySet<string>): { lines: string[]; frame: string[] } => {
    if (one.kind === 'element') return draw(one, parent, here, false);
    const { body, count, over, item, index } = one;
    if (over !== undefined && uses(over, here))
      throw new Error('a list that is new in every frame needs a sample of its own');
    const animated = moves(body, here);
    const used = (named: string): boolean =>
      [...body.props].some(([prop, expr]) => prop !== 'key' && uses(expr, new Set([named]))) ||
      body.reads.some((expr) => uses(expr, new Set([named])));
    const inner = draw(body, parent, here, animated);
    const through = over?.source.replace(/^Array\.from\((.*)\)$/su, '$1');
    if (animated) {
      const many = name(body.tag, `${inner.name}s`);
      const at = index ?? (item === 'i' ? 'row' : 'i');
      const from =
        count === undefined
          ? `${over!.source}.map((${item}, ${at}) => {`.replace(
              `(${item}, ${at})`,
              used(at) ? `(${item}, ${at})` : `(${item})`,
            )
          : `Array.from({ length: ${count.source} }, (_, ${at}) => {`;
      return {
        lines: [`const ${many} = ${from}`, ...inner.lines, `return ${inner.name};`, '});'],
        frame: [
          `${many}.forEach((${inner.name}, ${index ?? (item === undefined ? at : item === 'i' ? 'i' : at)}) => {`,
          ...inner.frame,
          '});',
        ],
      };
    }
    taken.delete(inner.name ?? '');
    const head =
      count !== undefined
        ? `for (let ${index} = 0; ${index} < ${count.source}; ${index} += 1) {`
        : index !== undefined && used(index)
          ? `for (const [${index}, ${item}] of ${through}.entries()) {`
          : `for (const ${item} of ${through}) {`;
    return { lines: [head, ...inner.lines, '}'], frame: [] };
  };
  for (const one of items) {
    if (one.kind === 'const') {
      const line = `const ${one.target} = ${one.value.source};`;
      if (one.names.some((each) => moving.has(each))) frame.push(line);
      if (!one.names.some((each) => moving.has(each))) lines.push(line, '');
      continue;
    }
    const made = put(one, target.root, moving);
    lines.push(...made.lines, '');
    frame.push(...made.frame);
  }
  // What is first drawn from a moving value needs that value once before the first frame.
  const early = items.filter((one): one is Const => one.kind === 'const' && one.names.some((each) => moving.has(each)));
  if (
    early.some(({ names }) => lines.some((line) => names.some((each) => new RegExp(`\\b${each}\\b`, 'u').test(line))))
  )
    throw new Error('something drawn from a moving value needs a sample of its own');
  if (frame.length > 0) lines.push('function frame(time) {', ...frame, '}');
  return lines.join('\n');
}

function react(items: readonly Item[], id: 'react' | 'pixi-react'): string {
  const pixi = id === 'pixi-react';
  const moving = spread(items, ['time']);
  const refs = new Set(elements(items).flatMap(({ props }) => (props.has('ref') ? [props.get('ref')!.source] : [])));
  const measured = spread(items, refs);
  const frame: string[] = [];
  const holds: string[] = [];
  let count = 0;
  const print = (one: Drawn | List, key?: string): string => {
    if (one.kind === 'list') {
      const { body, count: n, over, item, index } = one;
      const at = index ?? (item === 'i' ? 'row' : 'i');
      if (over !== undefined && uses(over, moving))
        throw new Error('a list that is new in every frame needs a sample of its own');
      if (moves(body)) throw new Error('a list whose parts move needs a sample of its own');
      const head =
        n === undefined
          ? `${over!.source}.map((${item}, ${at}) => (`
          : `Array.from({ length: ${n.source} }, (_, ${at}) => (`;
      return `{${head}${print(body, at)}))}`;
    }
    const { tag, props, inside, content, reads } = one;
    if (pixi && (props.has('castShadow') || tag === 'directionalLight'))
      throw new Missing('Text casts no shadows in PixiJS 3D.');
    if (pixi && props.has('material')) throw new Missing('PixiJS 3D takes its own materials.');
    const here = [...props];
    const parts: string[] = [];
    if (key !== undefined && !props.has('key')) parts.push(`key={${key}}`);
    const changes: string[] = [];
    if (tag === 'Text' && !props.has('font'))
      here.unshift(['font', { node: { type: 'Identifier', start: 0, end: 5, name: 'inter' }, source: 'inter' }]);
    for (const [prop, value] of here) {
      if (uses(value, moving)) {
        const at = triple(value);
        if (prop === 'position') changes.push(`.position.set(${at!.map(({ source }) => source).join(', ')});`);
        else changes.push(`.${pixi ? 'update' : 'set'}({ ${prop}: ${value.source} });`);
        continue;
      }
      if (pixi && (prop === 'batching' || prop === 'renderOrder') && tag === 'TextGroup') continue;
      if (prop === 'ref') parts.push(`ref={set${value.source[0]!.toUpperCase()}${value.source.slice(1)}}`);
      else if (pixi && (prop === 'position' || prop === 'rotation'))
        parts.push(
          `${prop}={{ ${triple(value)!
            .map(({ source }, axis) => (source === 'xyz'[axis] ? source : `${'xyz'[axis]}: ${source}`))
            .join(', ')} }}`,
        );
      else if (value.node.type === 'Literal' && value.source.startsWith("'") && value.node.start === 0)
        parts.push(`${prop}="${value.source.slice(1, -1)}"`);
      else parts.push(value.source === 'true' ? prop : `${prop}={${pixi ? stacked(prop, value) : value.source}}`);
    }
    if (reads.some((expr) => uses(expr, moving))) throw new Error('moving words need a sample of their own');
    if (changes.length > 0) {
      const name = `${{ Text: 'text', Shape: 'shape' }[tag] ?? 'node'}${(count += 1) === 1 ? '' : count}`;
      holds.push(`const ${name} = useRef(null);`);
      parts.unshift(`ref={${name}}`);
      frame.push(...changes.map((change) => `${name}.current${change}`));
    }
    const shownTag = pixi && (tag === 'ShapeGroup' || tag === 'TextGroup') ? 'pixiContainer3D' : tag;
    const plain = content !== undefined && reads.length === 0 ? content.slice(1, -1).replaceAll("\\'", "'") : undefined;
    const body = [
      ...(content === undefined ? [] : [plain ?? `{${content}}`]),
      ...inside.map((each) => print(each as Drawn)),
    ].join('\n');
    return `<${shownTag} ${parts.join(' ')}${body === '' ? ' />' : `>${body}</${shownTag}>`}`;
  };
  const moves = (drawn: Drawn): boolean => [...drawn.props.values(), ...drawn.reads].some((expr) => uses(expr, moving));
  const top: string[] = [];
  const before: string[] = [];
  const body: string[] = [];
  const marks: { consts: string[]; body: string[] } = { consts: [], body: [] };
  const waits = (one: Item): boolean =>
    one.kind === 'const'
      ? one.names.some((name) => measured.has(name))
      : one.kind === 'list'
        ? uses(one.over, measured) || waits(one.body)
        : [...one.props].some(([prop, expr]) => prop !== 'ref' && uses(expr, measured)) ||
          one.reads.some((expr) => uses(expr, measured));
  for (const one of items) {
    if (one.kind === 'const') {
      const line = `const ${one.target} = ${one.value.source};`;
      if (one.names.some((name) => moving.has(name))) before.push(line);
      else if (waits(one)) marks.consts.push(line);
      else top.push(line);
    } else if (waits(one)) marks.body.push(print(one));
    else body.push(print(one));
  }
  const clock = pixi
    ? `useTick(({ lastTime }) => {\nconst time = lastTime / 1000;`
    : `useFrame(({ elapsed: time }) => {`;
  const ticking = [...holds, ...(frame.length > 0 ? [`${clock}\n${[...before, ...frame].join('\n')}\n});`] : [])];
  const inMarks = marks.body.length > 0 && ticking.length > 0;
  const wrap = (parts: string[]): string =>
    parts.length === 1 && parts[0]!.startsWith('<') ? parts[0]! : `<>${parts.join('\n')}</>`;
  const out = [...top];
  const states = [...refs].filter((name) => measured.size > 0 && name !== '');
  if (marks.body.length > 0) {
    body.push(`{${states[0]} && <Marks ${states.map((name) => `${name}={${name}}`).join(' ')} />}`);
    const inner = [...(inMarks ? ticking : []), ...marks.consts, `return ${wrap(marks.body)};`];
    out.push(`function Marks({ ${states.join(', ')} }) {\n${inner.join('\n')}\n}`);
  }
  const hooks =
    marks.body.length > 0
      ? states.map((name) => `const [${name}, set${name[0]!.toUpperCase()}${name.slice(1)}] = useState(null);`)
      : [];
  out.push(
    `export function Example() {\n${[...hooks, ...(inMarks ? [] : ticking), `return ${wrap(body)};`].join('\n')}\n}`,
  );
  return out.join('\n\n');
}

function vue(items: readonly Item[]): string {
  const moving = spread(items, ['time']);
  const refs = [
    ...new Set(elements(items).flatMap(({ props }) => (props.has('ref') ? [props.get('ref')!.source] : []))),
  ];
  const measured = spread(items, refs);
  const script: string[] = [];
  const inside: string[] = [];
  const held: string[] = [];
  const handed = new Map<string, string>();
  const kebab = (name: string): string => name.replaceAll(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
  const quoted = (text: string): string => text.replaceAll('"', '&quot;');
  /** An expression as the template may write it: what is read from a drawn text is worked out in the script. */
  const say = (expr: Expr, as: string): string => {
    if (![...namesIn(expr)].some((name) => refs.includes(name)))
      return rename(expr, (name) =>
        measured.has(name) && !refs.includes(name) ? (hold(name, name), `marks.${name}`) : undefined,
      );
    let name = as;
    for (let k = 2; handed.has(name) && handed.get(name) !== expr.source; k += 1) name = `${as}${k}`;
    hold(name, expr.source);
    return `marks.${name}`;
  };
  const hold = (name: string, source: string): void => {
    if (handed.has(name)) return;
    handed.set(name, source);
    held.push(name === source ? name : `${name}: ${source}`);
  };
  const waits = (one: Drawn | List): boolean =>
    one.kind === 'list'
      ? uses(one.over, measured) || waits(one.body)
      : [...one.props].some(([prop, expr]) => prop !== 'ref' && uses(expr, measured)) ||
        one.reads.some((expr) => uses(expr, measured));
  const print = (one: Drawn | List, extra: string[] = []): string => {
    if (one.kind === 'list') {
      const at = one.index ?? (one.item === 'i' ? 'row' : 'i');
      const loop =
        one.over === undefined
          ? `(_, ${at}) in ${one.count!.source}`
          : `(${one.item}, ${at}) in ${say(one.over, 'items')}`;
      return print(one.body, [`v-for="${quoted(loop)}"`, `:key="${at}"`]);
    }
    const { tag, props, content, reads, inside: within } = one;
    if (/`.*\$\{span/su.test(content ?? '')) throw new Error('spans are nested elements in Vue');
    const parts = [...extra];
    if (tag === 'Text' && !props.has('font')) parts.push(':font="inter"');
    for (const [prop, value] of props) {
      const name = prop === 'style' ? 'text-style' : kebab(prop);
      if (prop === 'key') continue;
      if (prop === 'ref') parts.push(`ref="${value.source}"`);
      else if (value.source === 'true') parts.push(name);
      else if (/^'[^']*'$/u.test(value.source) && value.node.type === 'Literal')
        parts.push(`${name}="${value.source.slice(1, -1)}"`);
      else parts.push(`:${name}="${quoted(say(value, prop))}"`);
    }
    const shown = tag === 'directionalLight' ? 'TresDirectionalLight' : tag;
    const words =
      content === undefined
        ? ''
        : reads.length === 0
          ? content.slice(1, -1).replaceAll("\\'", "'")
          : `{{ ${say(reads[0]!, 'label')} }}`;
    const body = [words, ...within.map((each) => print(each as Drawn))].join('\n');
    return `<${shown} ${parts.join(' ')}${body.trim() === '' ? ' />' : `>${body}</${shown}>`}`;
  };
  const still: string[] = [];
  const later: string[] = [];
  for (const one of items) {
    if (one.kind !== 'const') {
      (waits(one) ? later : still).push(print(one));
      continue;
    }
    if (one.names.some((name) => moving.has(name))) {
      if (one.names.length > 1) throw new Error('several moving names at once need a sample of their own');
      const given = rename(one.value, (name) => (moving.has(name) ? `${name}.value` : undefined));
      script.push(`const ${one.target} = computed(() => ${given.startsWith('{') ? `(${given})` : given});`);
    } else if (one.names.some((name) => measured.has(name))) inside.push(`const ${one.target} = ${one.value.source};`);
    else script.push(`const ${one.target} = ${one.value.source};`);
  }
  if (
    items.some((one) =>
      one.kind === 'const'
        ? !isMaterial(one.value) && uses(one.value, moving)
        : (one.kind === 'list' && uses(one.over, moving)) ||
          elements([one]).some((each) => [...each.props.values(), ...each.reads].some((expr) => uses(expr, moving))),
    )
  )
    script.unshift(
      'const time = shallowRef(0);\nuseLoop().onBeforeRender(({ elapsed }) => {\ntime.value = elapsed;\n});',
    );
  if (later.length > 0) {
    const [first] = refs;
    script.push(
      `const ${first}Ref = useTemplateRef('${first}');`,
      `const marks = computed(() => {\nconst ${first} = ${first}Ref.value?.instance;\nif (!${first}) return undefined;\n${inside.join('\n')}\nreturn { ${held.join(', ')} };\n});`,
    );
  }
  const template = [...still, ...(later.length === 0 ? [] : [`<template v-if="marks">${later.join('\n')}</template>`])];
  return `${script.length === 0 ? '' : `<script setup>\n${script.join('\n\n')}\n</script>\n\n`}<template>\n${template.join('\n')}\n</template>`;
}

/**
 * Code that takes a text apart is written for Three.js, and every step of it has its place: the text is made, placed,
 * added, shaped, split and hidden, and what is left moves the letters. React and Vue draw the text and do the rest.
 */
function apart(code: string, id: Framework): string {
  if (id === 'three') return code;
  if (id === 'typegpu')
    throw new Missing('TypeGPU text is not split. Move its letters in transformPosition, with glyphInfo on.');
  if (id === 'pixi' || id === 'pixi-react') throw new Missing('PixiJS 3D text has no matrix for each letter.');
  const { program } = parseSync('a.ts', code, { lang: 'ts' } as never) as unknown as { program: Ast };
  const slice = (node: Ast): string => code.slice(node.start, node.end);
  const props: [string, string][] = [];
  const top: string[] = [];
  let words = '';
  let body = '';
  const STEPS = ['scene.add(word)', 'glyph.shape()', 'scene.add(letters)', 'word.visible = false', 'const [letters] ='];
  for (const node of program['body'] as Ast[]) {
    const text = slice(node);
    if (STEPS.some((step) => text.startsWith(step))) continue;
    if (text.startsWith('const word =')) {
      for (const one of node['declarations'][0].init.arguments[0].properties as Ast[]) {
        const name = slice(one['key']);
        if (name === 'text') words = one['value'].value ?? `{${slice(one['value'])}}`;
        else props.push([name, slice(one['value'])]);
      }
    } else if (/^word\.(?:position|rotation)\.set\(/u.test(text))
      props.push([text.split('.')[1]!, `[${(node['expression'].arguments as Ast[]).map(slice).join(', ')}]`]);
    else if (text.startsWith('function frame(')) body = code.slice(node['body'].start + 1, node['body'].end - 1);
    else top.push(text);
  }
  if (id === 'react')
    return `${top.join('\n')}

function Letters({ word }) {
  const [letters] = useState(() => {
    glyph.shape();
    return word.split()[0];
  });
  useFrame(({ elapsed: time }) => {${body}});
  return <primitive object={letters} />;
}

export function Example() {
  const [word, setWord] = useState(null);
  return <>
    <Text ref={setWord} visible={!word} ${props.map(([name, value]) => `${name}={${value}}`).join(' ')}>${words}</Text>
    {word && <Letters word={word} />}
  </>;
}`;
  const bound = props.map(
    ([name, value]) => `:${name === 'style' ? 'text-style' : name}="${value.replaceAll('"', '&quot;')}"`,
  );
  return `<script setup>
${top.join('\n')}
const text = useTemplateRef('text');
const copy = shallowRef(null);

useLoop().onBeforeRender(({ elapsed: time }) => {
  const word = text.value?.instance;
  if (!word) return;
  if (!copy.value) {
    glyph.shape();
    [copy.value] = word.split();
  }
  const letters = copy.value;
  ${body}
});
</script>

<template>
<Text ref="text" :visible="!copy" ${bound.join(' ')}>${words}</Text>
<primitive v-if="copy" :object="copy" />
</template>`;
}

const style = {
  printWidth: 60,
  objectWrap: 'collapse',
  singleQuote: true,
  semi: true,
  trailingComma: 'all',
  htmlWhitespaceSensitivity: 'ignore',
};
async function tidy(code: string, framework: Framework): Promise<string> {
  const name = framework === 'vue' ? 'a.vue' : 'a.tsx';
  // A parameter in quotes is a string with a name in it, and that is left alone.
  const { code: done, errors } = await format(name, code, style);
  if (errors.length > 0 || done.trim() === '') throw new Error(`${JSON.stringify(errors)} in\n${code}`);
  return done.trim().replaceAll(/\n{3,}/gu, '\n\n');
}

export interface Sample {
  readonly code?: string;
  /** Which lines of it the board shows: those about the feature. */
  readonly show?: readonly Lines[];
  readonly missing?: string;
}
type Samples = Record<string, Partial<Record<Framework, Sample>>>;
if (import.meta.filename === process.argv[1]) {
  const samples: Samples = {};
  const failed: string[] = [];
  for (const [id, { exhibit }] of STOPS) {
    const mine: Partial<Record<Framework, Sample>> = {};
    for (const framework of FRAMEWORKS) {
      const own = `${root}samples/${id}.${framework}.txt`;
      if (existsSync(own)) {
        const code = readFileSync(own, 'utf8').trim();
        mine[framework] = code.startsWith('missing: ')
          ? { missing: code.slice(9) }
          : { code: await tidy(code, framework) };
        continue;
      }
      // Code that is for one program, or for none of these, is the same whoever reads it.
      if (exhibit.demo !== undefined) continue;
      try {
        const made = /\bword\.split\(\)/u.test(exhibit.code) ? apart(exhibit.code, framework) : undefined;
        // Code that makes its objects itself is Three.js as it stands.
        const own = framework === 'three' && /\bscene\.add\(/u.test(exhibit.code) ? exhibit.code : made;
        const items = own === undefined ? read(exhibit.code) : [];
        const code =
          own ??
          (framework === 'react' || framework === 'pixi-react'
            ? react(items, framework)
            : framework === 'vue'
              ? vue(items)
              : imperative(items, framework));
        mine[framework] = { code: await tidy(code, framework) };
      } catch (error) {
        if (error instanceof Missing) mine[framework] = { missing: error.message };
        else failed.push(`${id} ${framework}: ${(error as Error).message.split('\n').slice(0, 3).join(' ')}`);
      }
    }
    const names = exhibit.params.map(({ name }) => name);
    for (const framework of FRAMEWORKS) {
      const code = mine[framework]?.code;
      if (code !== undefined) mine[framework] = { code, show: excerpt(code, framework === 'vue', exhibit.show, names) };
    }
    samples[id] = mine;
  }
  writeFileSync(`${root}src/samples.json`, `${JSON.stringify(samples, null, 1)}\n`);
  const made = Object.values(samples).flatMap((one) => Object.values(one));
  console.log(
    `${made.filter(({ code }) => code !== undefined).length} samples, ${made.filter(({ missing }) => missing !== undefined).length} said to be missing, ${failed.length} not made`,
  );
  for (const one of failed) console.log('  ', one);
}
