import assert from 'node:assert/strict';
import { test } from 'node:test';

import { load } from '../scripts/knowledge.mjs';
import { first } from '../src/agent/guide.js';
import { idOf } from '../src/router.js';

test('the public site omits held micro routes and agent content', () => {
  assert.equal(idOf('/micro'), null);
  assert.equal(idOf('/micro/size'), null);
  assert.equal(idOf('/project/install'), 'project/install');

  const { nodes, pictures, problems } = load();
  assert.deepEqual(problems, []);
  assert.equal(nodes['micro/size'], undefined);
  assert.equal(pictures['micro'], undefined);
  assert.doesNotMatch(
    first(
      'static',
      (place) => `/docs/${place}`,
      () => '',
    ),
    /\bmicro\b/u,
  );
});
