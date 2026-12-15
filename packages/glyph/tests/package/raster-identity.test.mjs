import assert from 'node:assert/strict';
import test from 'node:test';

import { canonicalJson } from '../../dist/internal/raster-identity.js';

test('rejects inputs outside the I-JSON domain before hashing', () => {
  assert.throws(() => canonicalJson({ value: Number.NaN }), /finite numbers/);
  assert.throws(() => canonicalJson({ value: Number.POSITIVE_INFINITY }), /finite numbers/);
  assert.throws(() => canonicalJson({ value: '\ud800' }), /unpaired high surrogate/);
  assert.throws(() => canonicalJson({ '\ud800': true }), /unpaired high surrogate/);
  assert.throws(() => canonicalJson({ value: undefined }), /not a JSON value/);
  assert.throws(() => canonicalJson(new Date(0)), /plain JSON objects/);
  assert.throws(() => canonicalJson(new Map()), /plain JSON objects/);

  const cycle = {};
  cycle.self = cycle;
  assert.throws(() => canonicalJson(cycle), /must not contain a cycle/);

  let nested = null;
  for (let depth = 0; depth <= 256; depth += 1) nested = [nested];
  assert.throws(() => canonicalJson(nested), /maximum JSON nesting depth/);
});
