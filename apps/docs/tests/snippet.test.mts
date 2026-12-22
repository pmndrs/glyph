import assert from 'node:assert/strict';
import { test } from 'node:test';

import { begin, compile, open, type Scope } from '../src/snippet.js';

const scope = (): Scope =>
  Object.assign(Object.create(null) as Scope, {
    Math,
    JSON,
    Array: {
      from: (source: ArrayLike<unknown>, make?: (value: unknown, index: number) => unknown) =>
        Array.from(source, make ?? ((one) => one)),
    },
    out: [] as unknown[],
  });
const run = (source: string, given = scope()): unknown[] => {
  begin();
  compile(source).run(given, () => undefined);
  return given['out'] as unknown[];
};
const refuses = (source: string, says: RegExp): void => void assert.throws(() => run(source), says);

test('runs the parts of the language the samples are written in', () => {
  assert.deepEqual(run('for (const [i, x] of [4, 5].entries()) { out.push(i * x); }'), [0, 5]);
  assert.deepEqual(run('for (let i = 0; i < 6; i += 2) out.push(i);'), [0, 2, 4]);
  assert.deepEqual(
    run('function twice(x) { const y = x * 2; if (y > 5) { return 5; } return y; } out.push(twice(2), twice(9));'),
    [4, 5],
  );
  assert.deepEqual(run('const made = [1, 2].map((x) => { const y = x + 1; return y; }); out.push(...made);'), [2, 3]);
  assert.deepEqual(run('const { a, b: [, c] } = { a: 1, b: [2, 3] }; out.push(a, c);'), [1, 3]);
  assert.deepEqual(run('out.push(`${1 + 1} of ${"three"}`);'), ['2 of three']);
});
test('a name in a block is gone after it', () =>
  refuses('for (const x of [1]) { const y = x; } out.push(y);', /y is not defined/u));

test('constructors are out of reach however they are named', () => {
  refuses('[].constructor', /not available/u);
  refuses("['constructor'].map((k) => [][k])", /not available/u);
  refuses(
    "const n = [0]; const k = { toString: () => (n.push(1) > 2 ? 'constructor' : 'at') }; out.push([][k]); out.push([][k]); out.push([][k]);",
    /not available/u,
  );
  refuses("const { ['constructor']: c } = {};", /expected/u);
  refuses('const { constructor: c } = [];', /not available/u);
  refuses('({ __proto__: null })', /not available/u);
  refuses('[].at.call(1)', /not available/u);
  refuses("[]['__defineGetter__']", /not available/u);
});
test('only what is handed over open can be set, and only what it has', () => {
  const box = { x: 1 };
  open.add(box);
  run('box.x = 4;', Object.assign(scope(), { box }));
  assert.equal(box.x, 4);
  assert.throws(() => run('box.y = 4;', Object.assign(scope(), { box })), /cannot be set/u);
  refuses('Math.random = 3;', /cannot be set/u);
  refuses('out.length = 3;', /cannot be set/u);
  refuses("box['constructor'] = 3;", /not defined|cannot be set/u);
});
test('what it makes is bounded', () => {
  refuses("'x'.repeat(536870912)", /letters at most/u);
  refuses("''.padEnd(1000000000)", /letters at most/u);
  refuses("Array.from({ length: 40 }).reduce((all) => all + all, 'x')", /letters at most/u);
  refuses('Array.from({ length: 40 }).reduce((all) => `${all}${all}`, "x")', /letters at most/u);
  refuses('Array.from({ length: 40 }).reduce((all) => [...all, ...all], [1])', /things at most/u);
  refuses('Array.from({ length: 40 }).reduce((all) => all.concat(all), [1])', /things at most/u);
});
test('it stops, whatever it is told', () => {
  const began = performance.now();
  refuses('for (let i = 0; i < 1; i += 0) { out.at(0); }', /too long/u);
  refuses('const f = (x) => f(x); f(1);', /too long|call stack/u);
  refuses(
    "const long = 'ab'.repeat(4000); for (let i = 0; i < 1000000; i += 1) { long.split('').sort(); }",
    /too long|at most/u,
  );
  refuses(
    "const long = 'ab'.repeat(1500); for (let i = 0; i < 1000000; i += 1) { long.split('').sort(); }",
    /too long|too much/u,
  );
  assert.ok(performance.now() - began < 4000);
});
test('a mistake says where it is', () => {
  assert.throws(
    () => run('const a = 1;\nconst b = ;'),
    (error: { at?: number }) => error.at === 23,
  );
});

test('a method is named once, so the check and the call cannot be told different things', () => {
  refuses("const n = [0]; out.push('x'[n.push(1) > 2 ? 'at' : 'repeat'](536870000).length);", /letters at most/u);
});
test('lists that share their parts cannot be spelled out by one call', () => {
  const nest = 'const a = Array.from({ length: 2000 }, () => 1); const b = a.map(() => a); const c = b.map(() => b);';
  const began = performance.now();
  for (const spell of [
    'JSON.stringify(c)',
    'c.flat(3)',
    'c.join()',
    'c.toString()',
    'String(c)',
    '`${c}`',
    "c + ''",
    'c * 1',
    '-c',
    'c.sort()',
    'Math.max(...c)',
    '({})[c]',
    'out.push(<Text>{c}</Text>)',
    'out.push(<Text label={c} />)',
    'const loop = [1]; loop.push(loop); loop.flat(100000)',
  ])
    refuses(`${nest} ${spell};`, /too much to go through/u);
  assert.ok(performance.now() - began < 2000);
  // What an exhibit does with a list of points is still allowed.
  assert.equal(run('out.push(Array.from({ length: 2000 }, (_, i) => [i, i * 2]).flat().length);')[0], 4000);
});
test('text is never turned into a pattern, which could take for ever to match', () => {
  const began = performance.now();
  for (const call of ['match', 'matchAll', 'search'])
    refuses(`'${'a'.repeat(40)}!'.${call}('^(a+)+$');`, /not available/u);
  refuses(`'${'a'.repeat(40)}!'['match']('^(a+)+$');`, /not available/u);
  refuses("const long = 'ab'.repeat(5000); long.replaceAll('a', long);", /letters at most/u);
  refuses("const long = 'ab'.repeat(5000); long.replaceAll('', long);", /letters at most/u);
  refuses("const long = 'ab'.repeat(5000); Array.from({ length: 2000 }, () => 1).join(long);", /letters at most/u);
  assert.ok(performance.now() - began < 1000);
});
test('a tag on a template is a call like any other', () => {
  refuses('const tag = (parts) => tag`x`; tag`x`;', /too long|call stack/u);
  refuses("const n = [0]; const big = 'ab'.repeat(5000); ((parts, a, b) => a + b)`${big}${big}`;", /letters at most/u);
});

test('what is kept from call to call adds up to a limit too', (t) => {
  // With the clock stopped, only the size can end a run, however busy the machine is.
  t.mock.method(performance, 'now', () => 0);
  refuses(
    'const kept = []; for (let i = 0; i < 400000; i += 1) { kept.push(...Array.from({ length: 2000 })); }',
    /at most/u,
  );
  refuses(
    'const kept = Array.from({ length: 2000 }, () => []); for (const row of kept) { for (let i = 0; i < 4; i += 1) { row.push(Array.from({ length: 2000 })); } }',
    /too much/u,
  );
});
test('a method borrowed from a string or a list stays on one', () => {
  refuses('({ f: [].includes, length: 4294967295 }).f(1);', /belongs on a list/u);
  refuses("({ f: ''.repeat, toString: () => 'x' }).f(536870000);", /belongs on a string/u);
  refuses(
    "({ f: ''.match, toString: () => 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!' }).f('^(a+)+$');",
    /not available/u,
  );
  assert.throws(
    () => run('String.raw({ raw: { length: 4294967295 } });', Object.assign(scope(), { String })),
    /not available/u,
  );
  refuses('const [first] = [1, 2].values().toArray();', /not available/u);
  assert.deepEqual(
    run(
      'const [first, second] = [5, 6, 7].values(); out.push(first, second, String.raw`a${first}b`, String(7));',
      Object.assign(scope(), { String }),
    ),
    [5, 6, 'a5b', '7'],
  );
});
