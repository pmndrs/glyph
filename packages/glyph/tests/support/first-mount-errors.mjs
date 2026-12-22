/**
 * An invalid prop on the first mount of a React component: the error reaches a `GlyphErrorBoundary` once, with Glyph's
 * own message, and what is mounted beside the boundary stays.
 */
import assert from 'node:assert/strict';
import { createElement, Fragment, StrictMode, Suspense, use } from 'react';

import { GlyphErrorBoundary } from '@pmndrs/glyph/react';

function Gate({ opened, children }) {
  use(opened);
  return children;
}

/** `create` is the test renderer's, `invalid` the element under test and `message` what its error says. */
export async function assertFirstMountError(context, create, invalid, message) {
  context.mock.method(console, 'error', () => undefined);
  const mount = async (wrapper, gate) => {
    const caught = [];
    const shown = [];
    let sibling;
    const tree = createElement(
      wrapper,
      null,
      createElement(
        GlyphErrorBoundary,
        {
          fallback: (error) => {
            shown.push(error);
            return null;
          },
          onError: (error) => caught.push(error),
        },
        createElement(
          Suspense,
          { fallback: null },
          gate === undefined ? invalid : createElement(Gate, { opened: gate.promise }, invalid),
        ),
      ),
      createElement('group', { ref: (object) => void (sibling = object ?? sibling) }),
    );
    const renderer = await create(tree, { frameloop: 'never' });
    if (gate !== undefined) {
      assert.deepEqual(caught, [], 'nothing mounts while the boundary waits');
      gate.resolve();
      await renderer.update(tree);
    }
    const where = `${wrapper === StrictMode ? 'StrictMode' : 'plain'}${gate === undefined ? '' : ', suspended first'}`;
    assert.equal(caught.length, 1, where);
    assert.match(caught[0].message, message, where);
    assert.ok(
      shown.every((error) => message.test(error.message)),
      'the fallback is given no other error',
    );
    assert.notEqual(sibling?.parent ?? null, null, `${where}: the sibling is still mounted`);
    await renderer.unmount();
  };
  for (const wrapper of [Fragment, StrictMode]) {
    await mount(wrapper);
    await mount(wrapper, Promise.withResolvers());
  }
}
