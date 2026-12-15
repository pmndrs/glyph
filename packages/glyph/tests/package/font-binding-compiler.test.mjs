import assert from 'node:assert/strict';
import test from 'node:test';

import { compileFontBinding, emptyFontBindingTable, schemaFieldTable } from '../../dist/internal/font-binding.js';

const MISSING_RESOURCE = 0xffff_ffff;
const MAX_U16 = 0xffff;

function countingTable(rows, names, value) {
  const calls = [];
  const readers = Object.fromEntries(
    names.map((name) => [
      name,
      (row) => {
        calls.push(`${name}:${row}`);
        return typeof value === 'function' ? value(row) : value;
      },
    ]),
  );
  return { table: schemaFieldTable(names, rows, readers), calls };
}

function validDescriptor() {
  const glyphF32 = countingTable(3, ['bearingX'], () => 0.1);
  const strikeU32 = countingTable(3, ['page'], (row) => row);
  const resourceF32 = countingTable(2, ['opacity'], 0.25);
  return {
    descriptor: {
      techniqueId: 7,
      programVariant: 2,
      glyphCount: 3,
      strikes: [0],
      resources: [
        { key: 'alpha', id: 11, generation: 1, kind: 2, reference: 91 },
        { key: 'beta', id: 12, generation: 1, kind: 1, reference: 92 },
      ],
      resourceIndex: (row) => (row === 2 ? MISSING_RESOURCE : row),
      glyphF32: glyphF32.table,
      glyphU32: emptyFontBindingTable(3),
      strikeF32: emptyFontBindingTable(3),
      strikeU32: strikeU32.table,
      resourceF32: resourceF32.table,
      resourceU32: emptyFontBindingTable(2),
    },
    readers: { glyphF32: glyphF32.calls, strikeU32: strikeU32.calls, resourceF32: resourceF32.calls },
  };
}

test('every numeric width and category is rejected with a named error', () => {
  const cases = [
    [['techniqueId', -1], /techniqueId must be a u32/],
    [['techniqueId', 1.5], /techniqueId must be a u32/],
    [['techniqueId', Number.NaN], /techniqueId must be a u32/],
    [['techniqueId', 2 ** 32], /techniqueId must be a u32/],
    [['techniqueId', 0], /reserved zero technique/],
    [['programVariant', -1], /programVariant must be a u16/],
    [['programVariant', 2.5], /programVariant must be a u16/],
    [['programVariant', MAX_U16 + 1], /programVariant must be a u16/],
    [['programVariant', Number.NaN], /programVariant must be a u16/],
    [['glyphCount', 0], /glyphCount must be positive/],
    [['glyphCount', -2], /glyphCount must be a u32/],
    [['glyphCount', 1.5], /glyphCount must be a u32/],
    [['glyphCount', MAX_U16 + 1], /exceeds the u16 wire maximum/],
    [['strikes', []], /strikes must contain between/],
    [['strikes', [-4]], /strikes\[0\] ppem must be a u32/],
    [['strikes', [16.5]], /strikes\[0\] ppem must be a u32/],
    [['strikes', [Number.NaN]], /strikes\[0\] ppem must be a u32/],
    [['strikes', [2 ** 32]], /strikes\[0\] ppem must be a u32/],
    [['strikes', [0, 16]], /sole scalable strike/],
    [['strikes', [16, 16]], /strictly increase/],
    [['strikes', [32, 16]], /strictly increase/],
    [['strikes', new Array(MAX_U16 + 1).fill(16)], /strikes must contain between/],
    [['resources', []], /resources must contain between/],
    [
      ['resources', new Array(MAX_U16 + 1).fill({ id: 1, generation: 1, kind: 1, reference: 1 })],
      /resources must contain between/,
    ],
    [['resources', 'nope'], /resources must be an array/],
    [
      ['resources', [{ id: 0, generation: 1, kind: 1, reference: 1 }]],
      /resources\[0\]\.id must not be the reserved zero identity/,
    ],
    [
      ['resources', [{ id: 1, generation: 0, kind: 1, reference: 1 }]],
      /resources\[0\]\.generation must not be the reserved zero generation/,
    ],
    [
      ['resources', [{ id: 1, generation: 1, kind: 0, reference: 1 }]],
      /resources\[0\]\.kind 0 must be between 1 and 32/,
    ],
    [
      ['resources', [{ id: 1, generation: 1, kind: 33, reference: 1 }]],
      /resources\[0\]\.kind 33 must be between 1 and 32/,
    ],
    [['resources', [{ id: 1, generation: 1, kind: -1, reference: 1 }]], /resources\[0\]\.kind must be a u16/],
    [['resources', [{ id: 1, generation: 1, kind: 1.5, reference: 1 }]], /resources\[0\]\.kind must be a u16/],
    [['resources', [{ id: 1, generation: 1, kind: 1, reference: -1 }]], /resources\[0\]\.reference must be a u32/],
    [['resources', [{ id: 1.5, generation: 1, kind: 1, reference: 1 }]], /resources\[0\]\.id must be a u32/],
    [
      [
        'resources',
        [
          { id: 5, generation: 1, kind: 1, reference: 1 },
          { id: 5, generation: 1, kind: 1, reference: 2 },
        ],
      ],
      /resources\[1\]\.id 5 must strictly increase/,
    ],
    [
      [
        'resources',
        [
          { id: 9, generation: 1, kind: 1, reference: 1 },
          { id: 4, generation: 1, kind: 1, reference: 2 },
        ],
      ],
      /resources\[1\]\.id 4 must strictly increase/,
    ],
    [['resources', ['x']], /resources\[0\] must be an object/],
    [['resourceIndex', undefined], /resourceIndex must be a function/],
  ];
  for (const [[field, value], pattern] of cases) {
    const { descriptor } = validDescriptor();
    descriptor[field] = value;
    assert.throws(() => compileFontBinding(descriptor), pattern, `${field} = ${String(value)}`);
  }
});

test('resource indexes outside the declared table are rejected by row', () => {
  const domainFailures = [
    [-1, /resourceIndex\(0\) must be a u32/],
    [1.5, /resourceIndex\(0\) must be a u32/],
    [Number.NaN, /resourceIndex\(0\) must be a u32/],
    [2 ** 32, /resourceIndex\(0\) must be a u32/],
    [2, /resourceIndex\(0\) selected resource 2 outside the 2 declared resources/],
    [MISSING_RESOURCE + 1, /resourceIndex\(0\) must be a u32/],
  ];
  for (const [selected, pattern] of domainFailures) {
    const { descriptor } = validDescriptor();
    descriptor.resourceIndex = () => selected;
    assert.throws(() => compileFontBinding(descriptor), pattern, `resourceIndex returning ${String(selected)}`);
  }
  const { descriptor } = validDescriptor();
  descriptor.resourceIndex = (row) => (row === 1 ? 9 : 0);
  assert.throws(() => compileFontBinding(descriptor), /resourceIndex\(1\) selected resource 9/);
});

test('f32 tables reject nonfinite values and doubles that overflow after fround, naming field and row', () => {
  for (const value of [Number.NaN, Infinity, -Infinity]) {
    const { descriptor } = validDescriptor();
    descriptor.glyphF32 = schemaFieldTable(['bearingX'], 3, { bearingX: (row) => (row === 1 ? value : 0) });
    const failure = (() => {
      try {
        compileFontBinding(descriptor);
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    assert.ok(failure instanceof TypeError, `glyphF32 bearingX ${String(value)} must throw a TypeError`);
    assert.match(failure.message, /glyphF32\.bearingX row 1 produced a nonfinite value/);
  }

  const { descriptor } = validDescriptor();
  descriptor.resourceF32 = schemaFieldTable(['opacity'], 2, { opacity: () => Number.MAX_VALUE });
  assert.throws(
    () => compileFontBinding(descriptor),
    /resourceF32\.opacity row 0 produced .*, which is not a finite f32/,
  );
});

test('incorrect row domains are rejected for all six tables', () => {
  for (const name of ['glyphF32', 'glyphU32', 'strikeF32', 'strikeU32', 'resourceF32', 'resourceU32']) {
    const { descriptor } = validDescriptor();
    descriptor[name] = { ...descriptor[name], rows: descriptor[name].rows + 1 };
    assert.throws(
      () => compileFontBinding(descriptor),
      new RegExp(`${name} declares .* rows but this binding needs`),
      name,
    );
  }
});

test('excessive field counts and non-function readers are rejected', () => {
  const { descriptor } = validDescriptor();
  descriptor.glyphU32 = schemaFieldTable(
    Array.from({ length: 33 }, (_, index) => `f${index}`),
    3,
    Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`f${index}`, () => 0])),
  );
  assert.throws(() => compileFontBinding(descriptor), /glyphU32 has more than 32 fields/);

  const other = validDescriptor().descriptor;
  other.strikeF32 = { rows: 3, fields: [() => 0, null] };
  assert.throws(() => compileFontBinding(other), /strikeF32 field 1 must be a function/);
});
