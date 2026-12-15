import assert from 'node:assert/strict';
import test from 'node:test';

import { defineRasterResourceId, defineRasterFormat } from '@pmndrs/glyph/core';

function format(id) {
  return defineRasterFormat({
    id,
    kind: 'test',
    extension: 'TEST_raster',
    version: 0,
    textEffects: [],
    descriptor() {
      return {};
    },
    async decode() {
      return {};
    },
    dispose() {},
  });
}

test('portable raster identities reject empty strings at their definition boundary', () => {
  assert.throws(() => format(''), /raster format ID must not be empty/);
  assert.throws(() => defineRasterResourceId(''), /raster resource ID must not be empty/);
});

test('portable raster formats reject unknown or duplicate text effects', () => {
  const source = {
    id: 'test.effects',
    kind: 'test',
    extension: 'TEST_raster',
    version: 0,
    descriptor: () => ({}),
    async decode() {
      return {};
    },
    dispose() {},
  };
  assert.throws(() => defineRasterFormat({ ...source, textEffects: ['glow'] }), /not supported/);
  assert.throws(
    () => defineRasterFormat({ ...source, textEffects: ['outline', 'outline'] }),
    /must not contain duplicates/,
  );
});
