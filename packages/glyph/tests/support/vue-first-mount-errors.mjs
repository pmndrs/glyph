import { mountTres, nextTick } from './vue-tres-host.mjs';

import assert from 'node:assert/strict';
import { defineComponent, h, onErrorCaptured, shallowRef } from 'vue';

/** Takes the errors of what it holds, as an application's own wrapper does. */
export const Guard = defineComponent({
  props: { onCaught: { type: Function, default: () => undefined } },
  setup(props, { slots }) {
    onErrorCaptured((error) => {
      props.onCaught(error);
      return false;
    });
    return () => slots.default?.();
  },
});

/**
 * Objects are compared with `===`: a failed `assert.equal` prints both, and a Three.js scene takes gigabytes.
 *
 * An invalid prop on the first mount of a component: the error reaches the {@link Guard} that mounts with it once, with
 * Glyph's own message; what is mounted beside it stays; and the component mounts when the prop is corrected. `load`
 * finishes what the component waits for before it can mount.
 */
export async function assertVueFirstMountError(component, invalid, message, load) {
  // Later in a canvas that is up, then together with the canvas.
  for (const together of [false, true]) {
    if (together && load !== undefined) continue;
    const mounted = shallowRef(together);
    const props = shallowRef(invalid);
    const caught = [];
    let sibling;
    let instance;
    const ref = (value) => void (instance = value?.instance);
    const host = await mountTres(() => [
      h('TresGroup', { ref: (object) => void (sibling = object ?? sibling) }),
      mounted.value
        ? h(Guard, { onCaught: (error) => caught.push(error) }, () => component({ ...props.value, ref }))
        : null,
    ]);
    mounted.value = true;
    await nextTick();
    if (load !== undefined) {
      assert.deepEqual(caught, []);
      await load();
      await nextTick();
    }
    assert.deepEqual(host.errors, []);
    assert.equal(caught.length, 1);
    assert.match(caught[0].message, message);
    assert.ok(sibling.parent === host.scene, 'the sibling is still mounted');
    assert.ok(instance === undefined);
    props.value = { ...invalid, name: 'rendered again' };
    await nextTick();
    assert.equal(caught.length, 1, 'the same value throws once');
    props.value = {};
    await nextTick();
    assert.equal(caught.length, 1);
    assert.ok(instance.parent === host.scene, 'the corrected component mounts');
    await host.unmount();
  }
}

/**
 * An invalid prop on a mounted component throws once for the value, however often the component renders with it, and the
 * object stays. The same value throws again after a valid one.
 */
export async function assertVueUpdateError(component, invalid, message) {
  const props = shallowRef({});
  const caught = [];
  let instance;
  const host = await mountTres(() =>
    h(Guard, { onCaught: (error) => caught.push(error) }, () =>
      component({ ...props.value, ref: (value) => void (instance = value?.instance) }),
    ),
  );
  const render = async (next) => {
    props.value = next;
    await nextTick();
    return caught.length;
  };
  const mounted = instance;
  assert.ok(mounted.parent === host.scene);
  assert.equal(await render(invalid), 1);
  assert.match(caught[0].message, message);
  assert.equal(await render({ ...invalid, name: 'again' }), 1);
  assert.equal(await render({ ...invalid, name: 'and again' }), 1);
  assert.ok(instance === mounted, 'the object stays');
  assert.ok(mounted.parent === host.scene, 'the object stays in the scene');
  assert.equal(await render({}), 1);
  assert.equal(await render(invalid), 2);
  assert.deepEqual(host.errors, []);
  await host.unmount();
}
