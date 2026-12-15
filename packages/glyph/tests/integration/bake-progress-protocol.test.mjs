import assert from 'node:assert/strict';
import test from 'node:test';

import { isBakeProgressMessage } from '../../dist/internal/bake-progress-protocol.js';

test('bake progress protocol rejects impossible and unknown progress', () => {
  assert.equal(
    isBakeProgressMessage({
      type: 'bake-progress-v0',
      id: 1,
      stage: 'raster',
      phase: 'rasterizing',
      completed: 101,
      total: 100,
    }),
    false,
  );
  assert.equal(
    isBakeProgressMessage({
      type: 'bake-progress-v0',
      id: 1,
      stage: 'shader',
      phase: 'rasterizing',
      completed: 1,
      total: 2,
    }),
    false,
  );
});
