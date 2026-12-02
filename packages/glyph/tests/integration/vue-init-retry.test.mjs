// Starts with Glyph uninitialized: the Vue default handle's own `glyph.init()` fails, and the application retries.
import { mountTres, nextTick } from '../support/vue-tres-host.mjs';
import { controlShaperRequests } from '../support/controlled-shaper-request.mjs';

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { h, shallowRef } from 'vue';
import { bitmap, glyph } from '@pmndrs/glyph';
import { Text as ThreeText } from '@pmndrs/glyph/three';
import { GlyphProvider, Text, preloadFont } from '@pmndrs/glyph/vue';

const fontBytes = await readFile(
  new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url),
);

test('Vue: a failed Glyph initialization is reported once, and glyph.init() with a remount retries it', async (t) => {
  assert.equal(glyph.initialized, false, 'this file must start before Glyph is initialized');
  const shaper = controlShaperRequests();
  t.after(() => shaper.restore());
  const face = glyph.fontFace(new Blob([fontBytes]), { format: bitmap({ strikes: [16] }) });
  t.after(() => face.dispose());
  const label = shallowRef('first');
  const texts = [];
  const scene = () =>
    h(GlyphProvider, null, {
      default: () => [
        h(Text, { font: face, ref: (component) => component && texts.push(component) }, () => `${label.value} one`),
        h(Text, { font: face, ref: (component) => component && texts.push(component) }, () => `${label.value} two`),
      ],
    });

  shaper.fail(true);
  const release = shaper.hold();
  const first = await mountTres(scene);
  t.after(() => first.unmount());
  assert.equal(shaper.requests, 1, 'the provider starts one attempt for both Text');
  const attempt = glyph.init();
  release();
  await attempt.catch(() => undefined);
  await nextTick();
  assert.deepEqual(
    first.errors.map((error) => error.message),
    ['simulated text shaper request failure'],
    'reported once',
  );

  label.value = 'second';
  await nextTick();
  assert.equal(shaper.requests, 1, 're-rendering starts no new attempt');
  assert.equal(first.errors.length, 1, 'and reports nothing new');
  const preloadConfig = { format: bitmap({ strikes: [16] }) };
  await assert.rejects(preloadFont(new Blob([fontBytes]), preloadConfig), /simulated text shaper request failure/);
  assert.equal(shaper.requests, 1, 'a preload after the failure rethrows it without a new attempt');
  await first.unmount();

  shaper.fail(false);
  await glyph.init();
  assert.equal(shaper.requests, 2, "the application's glyph.init() is the one new attempt");
  await face.load();
  texts.length = 0;
  const second = await mountTres(scene);
  t.after(() => second.unmount());
  await nextTick();
  assert.equal(second.errors.length, 0);
  const instances = texts.map((component) => component.instance).filter((value) => value !== undefined);
  assert.ok(instances.length >= 2 && instances.every((value) => value instanceof ThreeText), 'both Text mounted');
  assert.equal(shaper.requests, 2);
});
