import assert from 'node:assert/strict';
import test from 'node:test';
import { bitmapDescriptor } from '../../dist/internal/bitmap-contract.js';

test('rejects every invalid runtime strike form', () => {
  for (const strikes of [[], [0], [-1], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY], [1023]]) {
    assert.throws(() => bitmapDescriptor({ strikes }), /bitmap strikes/);
  }
  assert.throws(() => bitmapDescriptor({ strikes: [16, 16] }), /duplicated/);
  assert.throws(() => bitmapDescriptor({}), /strikes tuple/);
  assert.throws(() => bitmapDescriptor(null), /strikes tuple/);
});
