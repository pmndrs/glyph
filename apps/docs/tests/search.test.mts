import assert from 'node:assert/strict';
import { test } from 'node:test';

import { filesOf, load } from '../scripts/knowledge.mjs';
import { findDocs, type SearchIndex } from '../src/search.js';

const index = JSON.parse(filesOf(load()).get('agent/search.json')!) as SearchIndex;

test('full questions rank the exhibit that answers the intent', () => {
  const questions = [
    ['The headline feels cramped. How do I spread the letters? Is that the same as kerning?', 'type/tracking'],
    [
      'I’m building a React Three Fiber product grid. Can I show two lines of a product title with an ellipsis?',
      'paragraph/max-lines',
    ],
    ['Can a paragraph wrap around a moving 3D object when the camera changes?', 'flow/project'],
  ] as const;
  for (const [question, expected] of questions) {
    assert.equal(findDocs(index, question, 'place', 3)[0]?.[1], expected, question);
  }
});

test('a typo can find an exhibit, and exact API names retain their own results', () => {
  assert.ok(findDocs(index, 'letter spcing', 'place', 3).some((row) => row[1] === 'type/tracking'));
  assert.equal(findDocs(index, 'projectTextFlowBounds', 'api', 2)[0]?.[1], 'three#projectTextFlowBounds');
  for (const name of ['three#Text', 'react#Text']) assert.equal(findDocs(index, name, 'api', 2)[0]?.[1], name);
  assert.equal(findDocs(index, 'Text', 'api', 2)[0]?.[2], 'Text');
  assert.equal(findDocs(index, 'castShadow', 'place', 3)[0]?.[1], 'ink/cast-shadow');
  assert.deepEqual(findDocs(index, 'how can I', 'place', 3), []);
});
