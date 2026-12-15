import assert from 'node:assert/strict';
import test from 'node:test';

import { codecProgram, f32 } from '../../dist/config/codec-program.js';
import { id } from '../../dist/config/codec.js';

const OPTIONS = { scope: 'glyph', bindingF32: ['bearingX'] };
const BUFFER = { id: id.buffer('test.codec-provenance/position'), scalar: 'f32', lanes: ['x', 'y'] };

/** A value from one program's input table means nothing in another — its input index could silently read a different field. Only scope-free constants may cross builders. */
test('storing another scope’s value throws instead of misreading inputs', () => {
  const first = codecProgram(OPTIONS);
  const second = codecProgram(OPTIONS);
  assert.throws(() => second.store(BUFFER, [first.semantics.inlineOrigin, second.semantics.blockOrigin]), /scope/);
});

test('combinators reject cross-scope operands at construction', () => {
  const first = codecProgram(OPTIONS);
  const second = codecProgram(OPTIONS);
  assert.throws(() => f32.mul(first.semantics.fontSize, second.semantics.fontSize), /scope/);
});

test('constants are scope-free and same-scope programs still compile', () => {
  const program = codecProgram(OPTIONS);
  const scale = f32.const(0.5);
  program.store(BUFFER, [
    f32.add(program.semantics.inlineOrigin, f32.mul(program.binding.bearingX, scale)),
    f32.mul(program.semantics.blockOrigin, scale),
  ]);
  const other = codecProgram(OPTIONS);
  other.store(BUFFER, [f32.mul(other.semantics.inlineOrigin, scale), scale]);
  assert.equal(program.compile().operations.length > 0, true);
  assert.equal(other.compile().operations.length > 0, true);
});
