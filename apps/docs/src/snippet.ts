/**
 * The code on an island's board, run as data. It is a small, honest subset of TypeScript with elements: declarations,
 * functions, `for`, `if`, literals, arithmetic, calls, tagged templates. Nothing outside the names it is given can be
 * reached or changed, and what it makes is bounded, so a visitor or an agent may write anything here.
 */
export interface Element {
  readonly type: string;
  readonly props: Readonly<Record<string, unknown>>;
  readonly children: readonly unknown[];
}
export type Scope = Record<string, unknown>;
type Run = (scope: Scope) => unknown;
/** Hands back a box when it returns. */
type Step = (scope: Scope, draw: Draw) => { readonly returned: unknown } | undefined;
/** What code may assign to: the properties these objects already have. */
export const open = new WeakSet<object>();
type Draw = (element: Element) => void;

/** Names the place in the source, so a mistake can be pointed at. */
export class SnippetError extends Error {
  constructor(
    message: string,
    readonly at: number,
  ) {
    super(message);
  }
}
/** Thrown while something awaited has not arrived. */
export class Pending {
  constructor(readonly promise: Promise<unknown>) {}
}

interface Awaited_ {
  value?: unknown;
  error?: unknown;
  done: boolean;
  promise: Promise<unknown>;
}

const FORBIDDEN = new Set([
  'constructor',
  'prototype',
  '__proto__',
  'caller',
  'callee',
  'arguments',
  'call',
  'apply',
  'bind',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);
const MAX_STEPS = 400_000;
/** The longest list and the longest string code may make. One step can multiply two of them, so both stay small. */
const MAX_LIST = 4000;
const MAX_TEXT = 10_000;
/** How long one run may take, in milliseconds: a few steps can each ask for a lot. */
const MAX_TIME = 400;
let steps = 0;
let until = 0;
const count = (at: number): void => {
  if ((steps += 1) > MAX_STEPS || ((steps & 63) === 0 && performance.now() > until))
    throw new SnippetError('this runs for too long', at);
};
/** Starts the allowance of one run, or of one call of what a run left behind. */
export const begin = (): void => {
  steps = 0;
  tally = 0;
  until = performance.now() + MAX_TIME;
};
/** How much one run may make in all, in letters and list items: small pieces add up when they are kept. */
const MAX_MADE = 8_000_000;
/** How much one call, sum or element may be handed to go through: lists that share their parts are short to write and endless to spell out. */
const MAX_WEIGHT = 100_000;
let tally = 0;
const bounded = (value: unknown, at: number): unknown => {
  const long = typeof value === 'string';
  if (!long && !Array.isArray(value)) return value;
  if (long && value.length > MAX_TEXT) throw new SnippetError(`a string here holds ${MAX_TEXT} letters at most`, at);
  if (!long && value.length > MAX_LIST) throw new SnippetError(`a list here holds ${MAX_LIST} things at most`, at);
  if ((tally += value.length) > MAX_MADE) throw new SnippetError('this makes too much', at);
  return value;
};
/** Objects the code wrote out itself. What the page hands over is its own business, and may point back at itself. */
const written = new WeakSet<object>();
/** Refuses what would take too long to go through, counting a part once for every way it is reached. */
function weigh(values: readonly unknown[], at: number): void {
  let left = MAX_WEIGHT;
  const todo = [...values];
  while (todo.length > 0) {
    const value = todo.pop();
    if ((left -= typeof value === 'string' ? 1 + (value.length >> 4) : 1) < 0)
      throw new SnippetError('that is too much to go through at once', at);
    if (typeof value !== 'object' || value === null) continue;
    if (Array.isArray(value)) for (const one of value) todo.push(one);
    else if (written.has(value)) for (const one of Object.values(value)) todo.push(one);
  }
}
/** A value about to be read as a number or as text. */
const light = (value: unknown, at: number): unknown => {
  if (typeof value === 'object' && value !== null) weigh([value], at);
  return value;
};
/** The first of what something hands out: as many as asked for, or no more than a list may hold. */
function some(given: unknown, at: number, most?: number): unknown[] {
  const all: unknown[] = [];
  if ((Array.isArray(given) || typeof given === 'string') && most === undefined && given.length > MAX_LIST)
    throw new SnippetError(`a list here holds ${MAX_LIST} things at most`, at);
  for (const one of given as Iterable<unknown>) {
    if (all.length >= (most ?? MAX_LIST)) {
      if (most === undefined) throw new SnippetError(`a list here holds ${MAX_LIST} things at most`, at);
      break;
    }
    all.push(one);
  }
  return all;
}
/** Functions the code itself wrote. Everything inside them is checked as it runs, so what they are handed need not be. */
const ours = new WeakSet<object>();
const methods = (kind: object): Set<unknown> =>
  new Set(
    Object.getOwnPropertyNames(kind)
      .filter((name) => name !== 'constructor')
      .map((name) => Object.getOwnPropertyDescriptor(kind, name)!.value as unknown)
      .filter((value) => typeof value === 'function'),
  );
const OF_TEXT = methods(String.prototype);
const OF_LISTS = methods(Array.prototype);
const { repeat, padStart, padEnd, replace, replaceAll, match, matchAll, search } = String.prototype;
/** Each turns text into a pattern, and a pattern can take for ever to match. */
const PATTERNS = new Set<unknown>([match, matchAll, search]);
/** Empties whatever hands out items one by one into a list, however many there are. */
const drained = (Object.getPrototypeOf(Object.getPrototypeOf([].values())) as { toArray?: unknown }).toArray;

class Parser {
  at = 0;
  readonly #awaited = new Map<number, Awaited_>();
  usesTime = false;
  /** Sets what the expression read last names, when that is a property. */
  assigns: ((scope: Scope, value: unknown) => void) | undefined;

  constructor(readonly source: string) {}

  fail(message: string, at = this.at): never {
    throw new SnippetError(message, at);
  }
  space(): void {
    for (;;) {
      const found = /^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)/u.exec(this.source.slice(this.at));
      if (found === null) return;
      this.at += found[0].length;
    }
  }
  peek(text: string): boolean {
    this.space();
    return this.source.startsWith(text, this.at);
  }
  take(text: string): boolean {
    if (!this.peek(text)) return false;
    this.at += text.length;
    return true;
  }
  need(text: string): void {
    if (!this.take(text)) this.fail(`expected ${text}`);
  }
  word(): string | undefined {
    this.space();
    const found = /^[A-Za-z_$][\w$]*/u.exec(this.source.slice(this.at));
    if (found === null) return undefined;
    this.at += found[0].length;
    return found[0];
  }
  keyword(text: string): boolean {
    this.space();
    if (!new RegExp(`^${text}\\b`, 'u').test(this.source.slice(this.at))) return false;
    this.at += text.length;
    return true;
  }

  program(): Step {
    const lines: Step[] = [];
    for (this.space(); this.at < this.source.length; this.space()) lines.push(this.statement(true));
    return (scope, draw) => {
      begin();
      return inOrder(lines, scope, draw);
    };
  }

  statement(top = false): Step {
    const start = this.at;
    if (this.keyword('import')) {
      const end = this.source.indexOf(';', this.at);
      this.at = end < 0 ? this.source.length : end + 1;
      return () => undefined;
    }
    if (this.keyword('const') || this.keyword('let')) {
      const bind = this.pattern();
      this.need('=');
      const value = this.expression();
      this.take(';');
      return (scope) => void bind(scope, value(scope));
    }
    if (this.keyword('function')) {
      const name = this.word() ?? this.fail('expected a name');
      if (name === 'frame' || name === 'onPointerMove') this.usesTime = true;
      const made = this.body(this.parameters(), start);
      return (scope) => void (scope[name] = made(scope));
    }
    if (this.keyword('return')) {
      const value = this.peek(';') || this.peek('}') ? () => undefined : this.expression();
      this.take(';');
      return (scope) => ({ returned: value(scope) });
    }
    if (this.keyword('if')) {
      this.need('(');
      const test = this.expression();
      this.need(')');
      const yes = this.block();
      const no = this.keyword('else') ? this.block() : undefined;
      return (scope, draw) => (test(scope) ? yes(scope, draw) : no?.(scope, draw));
    }
    if (this.keyword('for')) return this.loop(start);
    // Elements stand one after another as they do inside a parent, and braces hold what makes more of them.
    const braced = top && this.take('{');
    if (!braced && this.peek('<')) {
      const value = this.element();
      this.take(';');
      return (scope, draw) => void draw(value(scope) as Element);
    }
    const value = this.expression();
    if (!braced && this.assigns !== undefined) {
      const { assigns } = this;
      if (this.peek('=') && !this.peek('==')) {
        this.at += 1;
        const given = this.expression();
        this.take(';');
        return (scope) => void assigns(scope, given(scope));
      }
    }
    if (braced) this.need('}');
    this.take(';');
    return (scope, draw) => {
      const made = value(scope);
      if (typeof made === 'object') for (const one of [made].flat(3)) if (isElement(one)) draw(one);
      return undefined;
    };
  }

  /** `for (const x of list)` and `for (let i = 0; i < n; i += 1)`. */
  loop(start: number): Step {
    this.need('(');
    if (!this.keyword('const') && !this.keyword('let')) this.fail('expected const or let');
    const bind = this.pattern();
    if (this.keyword('of')) {
      const list = this.expression();
      this.need(')');
      const body = this.block();
      return (scope, draw) => {
        for (const one of list(scope) as Iterable<unknown>) {
          count(start);
          const inner = Object.create(scope) as Scope;
          bind(inner, one);
          const left = body(inner, draw);
          if (left !== undefined) return left;
        }
        return undefined;
      };
    }
    this.need('=');
    const from = this.expression();
    this.need(';');
    const test = this.expression();
    this.need(';');
    const name = this.word() ?? this.fail('expected a name');
    const by = this.take('++') ? () => 1 : (this.need('+='), this.expression());
    this.need(')');
    const body = this.block();
    return (scope, draw) => {
      const inner = Object.create(scope) as Scope;
      for (bind(inner, from(scope)); test(inner); inner[name] = Number(inner[name]) + Number(by(inner))) {
        count(start);
        const left = body(Object.create(inner) as Scope, draw);
        if (left !== undefined) return left;
      }
      return undefined;
    };
  }

  block(): Step {
    if (!this.take('{')) return this.statement();
    const lines: Step[] = [];
    while (!this.take('}')) {
      if (this.at >= this.source.length) this.fail('this block is not closed');
      lines.push(this.statement());
      this.space();
    }
    return (scope, draw) => inOrder(lines, Object.create(scope) as Scope, draw);
  }

  parameters(): ((scope: Scope, value: unknown) => void)[] {
    const params: ((scope: Scope, value: unknown) => void)[] = [];
    this.need('(');
    while (!this.take(')')) {
      params.push(this.pattern());
      this.take(',');
    }
    return params;
  }
  /** What follows the parameters: a block, or one expression. */
  body(params: readonly ((scope: Scope, value: unknown) => void)[], start: number): Run {
    const block = this.peek('{') ? this.block() : undefined;
    const value = block === undefined ? this.expression() : undefined;
    return (scope) => {
      const called = (...given: unknown[]): unknown => {
        count(start);
        const inner = Object.create(scope) as Scope;
        params.forEach((bind, index) => bind(inner, given[index]));
        return block === undefined ? value!(inner) : block(inner, () => undefined)?.returned;
      };
      ours.add(called);
      return called;
    };
  }

  /** A name, `{ a, b: c }` or `[a, b]`. */
  pattern(): (scope: Scope, value: unknown) => void {
    if (this.take('{')) {
      const parts: [string, (scope: Scope, value: unknown) => void][] = [];
      while (!this.take('}')) {
        const key = this.word() ?? this.fail('expected a name');
        parts.push([key, this.take(':') ? this.pattern() : (scope, value) => void (scope[key] = value)]);
        this.take(',');
      }
      return (scope, value) => parts.forEach(([key, bind]) => bind(scope, read(value, key, 0)));
    }
    if (this.take('[')) {
      const parts: ((scope: Scope, value: unknown) => void)[] = [];
      while (!this.take(']')) {
        // A bare comma passes over one.
        if (this.take(',')) {
          parts.push(() => undefined);
          continue;
        }
        parts.push(this.pattern());
        this.take(',');
      }
      return (scope, value) => {
        const all = some(value, 0, parts.length);
        parts.forEach((bind, index) => bind(scope, all[index]));
      };
    }
    const name = this.word() ?? this.fail('expected a name');
    return (scope, value) => void (scope[name] = value);
  }

  expression(): Run {
    const arrow = this.arrow();
    if (arrow !== undefined) return arrow;
    const test = this.binary(0);
    if (this.peek('?') && !this.peek('?.') && !this.peek('??')) {
      this.at += 1;
      const yes = this.expression();
      this.need(':');
      const no = this.expression();
      return (scope) => (test(scope) ? yes(scope) : no(scope));
    }
    return test;
  }

  arrow(): Run | undefined {
    const start = this.at;
    this.space();
    let params: ((scope: Scope, value: unknown) => void)[] = [];
    if (/^\((?:[^()]|\([^()]*\))*\)\s*=>/u.test(this.source.slice(this.at))) params = this.parameters();
    else if (/^[A-Za-z_$][\w$]*\s*=>/u.test(this.source.slice(this.at))) params.push(this.pattern());
    else {
      this.at = start;
      return undefined;
    }
    this.need('=>');
    return this.body(params, start);
  }

  binary(level: number): Run {
    if (level === LEVELS.length) return this.unary();
    let left = this.binary(level + 1);
    for (;;) {
      this.space();
      const operator = LEVELS[level]!.find((one) => this.source.startsWith(one, this.at));
      if (operator === undefined || ((operator === '*' || operator === '&') && this.source[this.at + 1] === operator))
        return left;
      const at = this.at;
      this.at += operator.length;
      const right = this.binary(level + 1);
      this.assigns = undefined;
      const before = left;
      const act = OPERATORS[operator]!;
      left = (scope) =>
        bounded(
          act(
            () => light(before(scope), at),
            () => light(right(scope), at),
          ),
          at,
        );
    }
  }

  unary(): Run {
    if (this.keyword('await')) {
      const at = this.at;
      const value = this.unary();
      return (scope) => {
        let held = this.#awaited.get(at);
        if (held === undefined) {
          const made: Awaited_ = { done: false, promise: Promise.resolve(value(scope)) };
          made.promise = made.promise.then(
            (got) => void Object.assign(made, { value: got, done: true }),
            (error: unknown) => void Object.assign(made, { error, done: true }),
          );
          this.#awaited.set(at, made);
          held = made;
        }
        if (!held.done) throw new Pending(held.promise);
        if (held.error !== undefined) throw held.error;
        return held.value;
      };
    }
    this.space();
    const sign = /^(?:-(?!-)|!|\+(?!\+))/u.exec(this.source.slice(this.at))?.[0];
    if (sign === undefined) return this.postfix();
    this.at += 1;
    const value = this.unary();
    const at = this.at;
    if (sign === '-') return (scope) => -Number(light(value(scope), at));
    return sign === '!' ? (scope) => !value(scope) : (scope) => Number(light(value(scope), at));
  }

  postfix(): Run {
    const start = this.at;
    // `new Name(...)` is only what the scope offers to be made.
    const made = this.keyword('new');
    let value = this.primary();
    let owner: Run | undefined;
    let key: Run | undefined;
    for (;;) {
      const at = this.at;
      if (this.take('?.') || this.take('.')) {
        const optional = this.source.slice(at, this.at).includes('?');
        const name = this.word() ?? this.fail('expected a name after the dot');
        if (FORBIDDEN.has(name)) this.fail(`${name} is not available here`, at);
        const from = value;
        owner = from;
        key = () => name;
        value = (scope) => {
          const base = from(scope);
          return optional && base == null ? undefined : read(base, name, at);
        };
      } else if (this.source[this.at] === '[') {
        this.at += 1;
        const index = this.expression();
        this.need(']');
        const from = value;
        owner = from;
        key = index;
        value = (scope) => read(from(scope), index(scope), at);
      } else if (this.source[this.at] === '(') {
        this.at += 1;
        const given = this.list(')');
        const [target, base, name] = [value, owner, key];
        owner = key = undefined;
        value = (scope) => {
          count(at);
          const self = base?.(scope);
          const call = name === undefined ? target(scope) : read(self, name(scope), at);
          if (typeof call !== 'function')
            throw new SnippetError(`${this.source.slice(start, at)} is not a function`, at);
          const values = given(scope);
          if (ours.has(call)) return made ? Reflect.construct(call, values) : Reflect.apply(call, self, values);
          guard(call, self, values, at);
          const result = bounded(made ? Reflect.construct(call, values) : Reflect.apply(call, self, values), at);
          // A list is looked at again after a call on it, which may have made it longer.
          if (Array.isArray(self) && self.length > MAX_LIST)
            throw new SnippetError(`a list here holds ${MAX_LIST} things at most`, at);
          return result;
        };
      } else if (this.source[this.at] === '`') {
        const { strings, values } = this.template();
        const tag = value;
        const raw = Object.assign([...strings], { raw: strings });
        value = (scope) => {
          count(at);
          const call = tag(scope);
          if (typeof call !== 'function')
            throw new SnippetError(`${this.source.slice(start, at)} is not a function`, at);
          const all = values.map((one) => one(scope));
          if (!ours.has(call)) weigh(all, at);
          return bounded((call as (...given: unknown[]) => unknown)(raw, ...all), at);
        };
      } else {
        const [target, name, end] = [owner, key, this.at];
        this.assigns =
          target === undefined || name === undefined
            ? undefined
            : (scope, given) => {
                const object = target(scope);
                const which = String(light(name(scope), start));
                if (typeof object !== 'object' || object === null || !open.has(object) || !Object.hasOwn(object, which))
                  throw new SnippetError(`${this.source.slice(start, end)} cannot be set here`, start);
                (object as Record<string, unknown>)[which] = given;
              };
        return value;
      }
    }
  }

  list(end: string): (scope: Scope) => unknown[] {
    const parts: { spread: boolean; value: Run }[] = [];
    while (!this.take(end)) {
      const spread = this.take('...');
      parts.push({ spread, value: this.expression() });
      if (!this.take(',') && !this.peek(end)) this.fail(`expected , or ${end}`);
    }
    const at = this.at;
    return (scope) =>
      bounded(
        parts.flatMap(({ spread, value }) => (spread ? some(value(scope), at) : [value(scope)])),
        at,
      ) as unknown[];
  }

  template(): { strings: string[]; values: Run[] } {
    this.at += 1;
    const strings = [''];
    const values: Run[] = [];
    for (;;) {
      const letter = this.source[this.at];
      if (letter === undefined) this.fail('this template is not closed');
      this.at += 1;
      if (letter === '`') return { strings, values };
      if (letter === '\\') strings[strings.length - 1] += this.escape();
      else if (letter === '$' && this.source[this.at] === '{') {
        this.at += 1;
        values.push(this.expression());
        this.need('}');
        strings.push('');
      } else strings[strings.length - 1] += letter;
    }
  }

  primary(): Run {
    this.space();
    const at = this.at;
    const rest = this.source.slice(at);
    const letter = rest[0];
    if (letter === undefined) this.fail('the code stops short');
    const number = /^(?:0x[\da-f]+|(?:\d[\d_]*)?\.?\d+(?:e[+-]?\d+)?)/iu.exec(rest);
    if (number !== null) {
      this.at += number[0].length;
      const value = Number(number[0].replaceAll('_', ''));
      return () => value;
    }
    if (letter === "'" || letter === '"') return this.text(letter);
    if (letter === '`') {
      const { strings, values } = this.template();
      return (scope) =>
        bounded(
          strings.reduce((all, one, index) => all + String(light(values[index - 1]!(scope), at)) + one),
          at,
        );
    }
    if (letter === '(') {
      this.at += 1;
      const value = this.expression();
      this.need(')');
      return value;
    }
    if (letter === '[') {
      this.at += 1;
      return this.list(']');
    }
    if (letter === '{') return this.object();
    if (letter === '<') return this.element();
    const name = this.word();
    if (name === undefined) this.fail(`did not expect ${letter}`);
    if (name === 'true' || name === 'false') return () => name === 'true';
    if (name === 'null') return () => null;
    if (name === 'undefined') return () => undefined;
    if (name === 'time' || name === 'pointer' || name === 'baked') this.usesTime = true;
    return (scope) => {
      if (!(name in scope)) throw new SnippetError(`${name} is not defined`, at);
      return scope[name];
    };
  }

  /** What a backslash stands for, once it has been read. */
  escape(): string {
    const [all, hex] = /^u([\da-f]{4})/iu.exec(this.source.slice(this.at, this.at + 5)) ?? [];
    if (all === undefined) return escaped(this.source[this.at++]!);
    this.at += all.length;
    return String.fromCharCode(Number.parseInt(hex!, 16));
  }

  text(quote: string): Run {
    this.at += 1;
    let made = '';
    for (;;) {
      const letter = this.source[this.at++];
      if (letter === undefined || letter === '\n') this.fail('this string is not closed');
      if (letter === quote) return () => made;
      made += letter === '\\' ? this.escape() : letter;
    }
  }

  object(): Run {
    this.need('{');
    const parts: ((scope: Scope, into: Record<string, unknown>) => void)[] = [];
    while (!this.take('}')) {
      if (this.take('...')) {
        const value = this.expression();
        parts.push((scope, into) => void Object.assign(into, value(scope)));
      } else {
        this.space();
        const at = this.at;
        const quoted = this.source[at] === "'" || this.source[at] === '"';
        const key = quoted ? String(this.text(this.source[at]!)({})) : (this.word() ?? this.fail('expected a name'));
        if (FORBIDDEN.has(key)) this.fail(`${key} is not available here`, at);
        const value = this.take(':') ? this.expression() : (scope: Scope) => scope[key];
        parts.push((scope, into) => void (into[key] = value(scope)));
      }
      if (!this.take(',') && !this.peek('}')) this.fail('expected , or }');
    }
    return (scope) => {
      const made: Record<string, unknown> = {};
      for (const part of parts) part(scope, made);
      written.add(made);
      return made;
    };
  }

  element(): Run {
    const start = this.at;
    this.need('<');
    const type = this.source[this.at] === '>' ? '' : (this.word() ?? this.fail('expected an element name'));
    const props: ((scope: Scope, into: Record<string, unknown>) => void)[] = [];
    while (!this.peek('>') && !this.peek('/>')) {
      if (this.take('{')) {
        this.need('...');
        const value = this.expression();
        this.need('}');
        props.push((scope, into) => void Object.assign(into, value(scope)));
        continue;
      }
      this.space();
      const found = /^[A-Za-z][\w-]*/u.exec(this.source.slice(this.at))?.[0] ?? this.fail('expected a property');
      this.at += found.length;
      if (!this.take('=')) props.push((_, into) => void (into[found] = true));
      else if (this.peek('"') || this.peek("'")) {
        const value = this.text(this.source[this.at]!);
        props.push((scope, into) => void (into[found] = value(scope)));
      } else {
        this.need('{');
        if (found === 'ref') {
          const name = this.word() ?? this.fail('ref takes a name');
          props.push((_, into) => void (into['ref'] = name));
        } else {
          const value = this.expression();
          props.push((scope, into) => void (into[found] = value(scope)));
        }
        this.need('}');
      }
    }
    const children: Run[] = [];
    if (!this.take('/>')) {
      this.need('>');
      while (!this.source.startsWith('</', this.at)) {
        const letter = this.source[this.at];
        if (letter === undefined) this.fail(`<${type}> is not closed`, start);
        if (letter === '{') {
          this.at += 1;
          children.push(this.expression());
          this.need('}');
        } else if (letter === '<') children.push(this.element());
        else {
          const text = /^[^<{]+/u.exec(this.source.slice(this.at))![0];
          this.at += text.length;
          const trimmed = text
            .replace(/\s*\n\s*/gu, '\n')
            .replace(/^\n|\n$/gu, '')
            .replaceAll('\n', ' ');
          if (trimmed !== '') children.push(() => trimmed);
        }
      }
      this.need('</');
      const close = this.source[this.at] === '>' ? '' : this.word();
      if (close !== type) this.fail(`expected </${type}>`);
      this.need('>');
    }
    return (scope) => {
      const made: Record<string, unknown> = {};
      for (const prop of props) prop(scope, made);
      // Children are worked out when they are drawn, so one may measure what was drawn before it.
      written.add(made);
      weigh([made], start);
      return {
        element: true,
        type,
        props: made,
        children: children.map((child) => () => light(child(scope), start)),
      };
    };
  }
}

type Lazy = () => unknown;
const LEVELS = [
  ['??', '||'],
  ['&&'],
  ['&'],
  ['===', '!=='],
  ['<=', '>=', '<', '>'],
  ['+', '-'],
  ['*', '/', '%'],
  ['**'],
] as const;
const OPERATORS: Record<string, (a: Lazy, b: Lazy) => unknown> = {
  '??': (a, b) => a() ?? b(),
  '||': (a, b) => a() || b(),
  '&&': (a, b) => a() && b(),
  '&': (a, b) => Number(a()) & Number(b()),
  '===': (a, b) => a() === b(),
  '!==': (a, b) => a() !== b(),
  '<=': (a, b) => Number(a()) <= Number(b()),
  '>=': (a, b) => Number(a()) >= Number(b()),
  '<': (a, b) => Number(a()) < Number(b()),
  '>': (a, b) => Number(a()) > Number(b()),
  '+': (a, b) => (a() as number) + (b() as number),
  '-': (a, b) => Number(a()) - Number(b()),
  '*': (a, b) => Number(a()) * Number(b()),
  '/': (a, b) => Number(a()) / Number(b()),
  '%': (a, b) => Number(a()) % Number(b()),
  '**': (a, b) => Number(a()) ** Number(b()),
};
const escaped = (letter: string): string => ({ n: '\n', t: '\t' })[letter] ?? letter;
const isElement = (value: unknown): value is Element =>
  typeof value === 'object' && value !== null && (value as { element?: boolean }).element === true;

/** Refuses a call into the page's own functions that could take or make more than a run is allowed. */
function guard(call: unknown, self: unknown, given: readonly unknown[], at: number): void {
  const refuse = (why: string): never => {
    throw new SnippetError(why, at);
  };
  if (PATTERNS.has(call) || call === String.raw || (drained !== undefined && call === drained))
    refuse('that is not available here');
  // A method lifted off a string or a list and put on something else would go by that thing's own word for its length.
  if (OF_TEXT.has(call) && typeof self !== 'string') refuse('that belongs on a string');
  if (OF_LISTS.has(call) && !Array.isArray(self)) refuse('that belongs on a list');
  weigh(typeof self === 'object' && self !== null ? [self, ...given] : given, at);
  let long = 0;
  if (typeof self === 'string') {
    if (call === repeat) long = self.length * Number(given[0]);
    else if (call === padStart || call === padEnd) long = Number(given[0]);
    else if ((call === replace || call === replaceAll) && typeof given[1] !== 'function')
      long = (self.length + 1) * (String(given[1]).length + 1);
  } else if (Array.isArray(self) && call === Array.prototype.join)
    long = self.length * (given[0] === undefined ? 1 : String(given[0]).length);
  if (long > MAX_TEXT) refuse(`a string here holds ${MAX_TEXT} letters at most`);
}
function inOrder(lines: readonly Step[], scope: Scope, draw: Draw): { readonly returned: unknown } | undefined {
  for (const line of lines) {
    const left = line(scope, draw);
    if (left !== undefined) return left;
  }
  return undefined;
}

function read(value: unknown, given: unknown, at: number): unknown {
  // Settled once: an object could name something else the second time it is asked.
  const key = typeof given === 'number' ? given : String(light(given, at));
  if (FORBIDDEN.has(String(key))) throw new SnippetError(`${key} is not available here`, at);
  if (value == null) throw new SnippetError(`cannot read ${key} of ${value}`, at);
  return (value as Record<string | number, unknown>)[key];
}

export interface Program {
  readonly usesTime: boolean;
  /** Whether it makes objects and adds them, rather than writing elements. */
  readonly imperative: boolean;
  /** Runs it once, line by line, so a line may measure what the one before it drew. An element's children are functions. */
  run(scope: Scope, draw: Draw): void;
}

export function compile(source: string): Program {
  const parser = new Parser(source);
  const run = parser.program();
  return { usesTime: parser.usesTime, imperative: /\bscene\.add\(/u.test(source), run };
}
export { isElement };
