import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { bitmap, createFontStack, glyph, slug } from '@pmndrs/glyph';
import { defineTextMaterial } from '@pmndrs/glyph/three';
import { boundTextFont } from '../../dist/three/text.js';

const fontUrl = new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url);
const iconSlugUrl = new URL(
  '../../../../benches/fixtures/rendering/font-awesome-free-6.7.2-slug.font.glb',
  import.meta.url,
);

export async function adapterFont({ pending = false } = {}) {
  const bytes = await readFile(fontUrl);
  const gate = Promise.withResolvers();
  class Source extends Blob {
    async arrayBuffer() {
      await gate.promise;
      return super.arrayBuffer();
    }
  }
  const face = glyph.fontFace(new Source([bytes]), { format: bitmap({ strikes: [16] }) });
  if (!pending) {
    gate.resolve();
    await face.load();
  }
  return { face, release: () => gate.resolve(), dispose: () => face.dispose() };
}

/** A loaded Slug icon face, for a fallback stack with the Bitmap Latin face. */
export async function adapterIconFont() {
  const face = glyph.fontFace(new Blob([await readFile(iconSlugUrl)], { type: 'model/gltf-binary' }), {
    format: slug,
  });
  await face.load();
  return { face, dispose: () => face.dispose() };
}

// Both adapters run exactly these assertions through their real framework renderer.
// The host only translates props, flushes the framework, and observes frame requests.
/** `inline(props, children)` builds one nested Text element in the adapter's framework. */
export function adapterBehavior(name, mount, inline) {
  test(`${name}: group material changes request an on-demand frame`, async () => {
    const font = await adapterFont();
    const first = defineTextMaterial((context) => context.createDefaultMaterial());
    const second = defineTextMaterial((context) => context.createDefaultMaterial());
    const props = { font: font.face, text: 'group', group: { material: first } };
    const host = await mount(props);
    try {
      host.resetFrameRequests();
      await host.update({ ...props, group: { material: second } });
      assert.equal(host.group.material, second);
      assert.ok(host.frameRequests > 0, 'an imperative group change must request a frame');
    } finally {
      await host.unmount();
      font.dispose();
    }
  });

  test(`${name}: replacing and removing paragraph props restores default state`, async () => {
    const font = await adapterFont();
    const material = defineTextMaterial((context) => context.createDefaultMaterial());
    const initial = {
      font: font.face,
      text: 'props',
      style: [{ fontSize: 16 }, false, { fontSize: 24, color: '#ff0000' }],
      layout: { align: 'center', wrap: 'none' },
      constraints: { width: { mode: 'exact', size: 200 } },
      rasterPixelRatio: 2,
      material,
    };
    const host = await mount(initial);
    const object = host.text;
    try {
      assert.deepEqual(object.style, { fontSize: 24, color: '#ff0000' });
      assert.equal(object.material, material);
      await host.update({ font: font.face, text: 'reset' });
      assert.equal(host.text, object);
      assert.equal(object.text, 'reset');
      assert.deepEqual(object.style, {});
      assert.deepEqual(object.layout, {});
      assert.deepEqual(object.constraints, {});
      assert.equal(object.rasterPixelRatio, 1);
      assert.equal(object.material, undefined);
      await host.update(initial);
      assert.deepEqual(object.style, { fontSize: 24, color: '#ff0000' });
      assert.equal(object.material, material);
    } finally {
      await host.unmount();
      font.dispose();
    }
    assert.equal(object.disposed, true);
  });

  test(`${name}: paragraph changes request an on-demand frame`, async () => {
    const font = await adapterFont();
    const initial = { font: font.face, text: 'before' };
    const host = await mount(initial);
    try {
      for (const changed of [
        { text: 'after' },
        { style: { fontSize: 24 } },
        { constraints: { width: { mode: 'exact', size: 120 } } },
      ]) {
        host.resetFrameRequests();
        await host.update({ ...initial, ...changed });
        assert.ok(host.frameRequests > 0, 'an imperative paragraph change must request a frame');
      }
    } finally {
      await host.unmount();
      font.dispose();
    }
  });

  test(`${name}: anchor presets remain shallow and measure tracks dynamic named references`, async () => {
    const font = await adapterFont();
    const initial = {
      font: font.face,
      text: 'baseline',
      constraints: [
        { width: { mode: 'exact', size: 200 }, anchor: { x: 'center', y: 'middle' } },
        { anchor: { y: 'first-baseline' } },
      ],
    };
    const host = await mount(initial);
    try {
      assert.deepEqual(host.text.constraints.anchor, { y: 'first-baseline' });
      const first = host.text.measure();
      assert.deepEqual(first.anchorOffset, { x: 0, y: -first.firstBaseline });
      await host.update({
        ...initial,
        text: 'two\nlines',
        constraints: { anchor: { x: 'center', y: 'last-baseline' } },
      });
      const next = host.text.measure();
      assert.equal(next.lineCount, 2);
      assert.deepEqual(next.anchorOffset, { x: -next.width / 2, y: -next.lastBaseline });
      await host.update({ font: font.face, text: 'reset' });
      assert.deepEqual(host.text.measure().anchorOffset, { x: 0, y: 0 });
    } finally {
      await host.unmount();
      font.dispose();
    }
  });

  test(`${name}: malformed PropertyList input throws at the framework update`, async () => {
    const font = await adapterFont();
    const initial = { font: font.face, text: 'invalid style' };
    const host = await mount(initial);
    try {
      await assert.rejects(
        () => host.update({ ...initial, style: 5 }),
        /Text style must be an object or property array/u,
      );
    } finally {
      await host.unmount();
      font.dispose();
    }
  });

  test(`${name}: loaded and pending font switches retain a live paragraph and release leases`, async () => {
    const first = await adapterFont();
    const second = await adapterFont();
    const pending = await adapterFont({ pending: true });
    const host = await mount({ font: first.face, text: 'first' });
    const object = host.text;
    try {
      const firstLease = object.font;
      await host.update({ font: second.face, text: 'second' });
      assert.equal(host.text, object);
      assert.equal(firstLease.disposed, true);
      const secondLease = object.font;
      await host.update({ font: pending.face, text: 'third' });
      assert.equal(object.disposed, false);
      assert.equal(secondLease.disposed, false);
      assert.equal(object.text, 'second', 'pending input must not publish a partial paragraph');
      pending.release();
      await host.settle(pending.face.load());
      assert.equal(host.text.text, 'third');
      assert.equal(host.text.disposed, false);
      assert.equal(host.text.font.disposed, false);
      if (host.text !== object) assert.equal(object.disposed, true);
      assert.equal(secondLease.disposed, true);
    } finally {
      pending.release();
      await host.unmount();
      first.dispose();
      second.dispose();
      pending.dispose();
    }
    assert.equal(object.disposed, true);
  });

  test(`${name}: a font stack of FontFace selections loads each face and the text leases their Fonts`, async () => {
    const latin = await adapterFont({ pending: true });
    const icons = await adapterIconFont();
    const stack = createFontStack(latin.face, icons.face);
    const host = await mount({ font: stack, text: 'Hello \uf0ac' });
    let object;
    try {
      assert.equal(host.text?.text, undefined, 'the text waits for every face in its stack');
      latin.release();
      await host.settle(latin.face.load());
      object = host.text;
      assert.equal(object.text, 'Hello \uf0ac');
      assert.equal(object.font, stack, 'text.font returns the stack it was given');
      const leased = boundTextFont(object).fonts;
      assert.deepEqual(
        leased.map((font) => font.raster),
        [bitmap, slug],
      );
      assert.equal(new Set(object.glyphs().glyphFontSlots.subarray(0, object.glyphs().glyphCount)).size, 2);

      await host.update({ font: stack, text: 'Hello again \uf0ac' });
      assert.equal(boundTextFont(object).fonts, leased, 'a re-render naming the same stack keeps its leases');
      await host.update({ font: latin.face, text: 'Hello' });
      assert.ok(
        leased.every((font) => font.disposed),
        'a font change releases the leases the stack took',
      );
      await host.update({ font: stack, text: 'Hello \uf0ac' });
      const relet = boundTextFont(object).fonts;
      await host.unmount();
      assert.ok(
        relet.every((font) => font.disposed),
        'unmounting releases the stack leases',
      );
      assert.equal(icons.face.disposed, false, 'a text never disposes the faces it names');
    } finally {
      latin.release();
      if (object?.disposed === false) await host.unmount();
      latin.dispose();
      icons.dispose();
    }
  });

  test(`${name}: a nested Text takes a FontFace or a face stack as its span font`, async () => {
    const latin = await adapterFont();
    const icons = await adapterIconFont();
    const host = await mount({ font: latin.face, text: ['plain ', inline({ font: icons.face }, '\uf0ac')] });
    try {
      const glyphs = host.text.glyphs();
      assert.equal(new Set(glyphs.glyphFontSlots.subarray(0, glyphs.glyphCount)).size, 2);
      await host.update({
        font: latin.face,
        text: ['plain ', inline({ font: createFontStack(icons.face, latin.face) }, '\uf0ac')],
      });
      const stacked = host.text.glyphs();
      assert.deepEqual(
        Array.from(stacked.glyphIds.subarray(0, stacked.glyphCount)),
        Array.from(glyphs.glyphIds.subarray(0, glyphs.glyphCount)),
      );
    } finally {
      await host.unmount();
      latin.dispose();
      icons.dispose();
    }
  });

  test(`${name}: a nested Text inherits the ligatures around it and can turn them on or off`, async () => {
    const font = await adapterFont();
    const nested = (outer, inner) => ({
      font: font.face,
      style: { fontSize: 16, ...outer },
      text: ['->', inline({ style: inner }, '->')],
    });
    const [on, off] = [{ ligatures: 'normal' }, { ligatures: 'none' }];
    const host = await mount(nested({}, {}));
    const ids = async (outer, inner) => {
      await host.update(nested(outer, inner));
      return Array.from(host.text.glyphs().glyphIds);
    };
    try {
      const parted = await ids({}, {});
      const joined = await ids(on, { features: [{ tag: 'kern', value: 0 }] });
      assert.notDeepEqual(joined, parted);
      assert.deepEqual(await ids(off, on), [...parted.slice(0, 2), ...joined.slice(-(joined.length / 2))]);
      assert.deepEqual(await ids(on, off), [...joined.slice(0, joined.length / 2), ...parted.slice(-2)]);
    } finally {
      await host.unmount();
      font.dispose();
    }
  });

  test(`${name}: a re-render with an identical paragraph snapshot does not request a frame`, async () => {
    const font = await adapterFont();
    const initial = {
      font: font.face,
      text: 'same',
      style: { fontSize: 16 },
      constraints: { width: { mode: 'exact', size: 200 } },
      flow: { regions: [{ key: 'main', shape: { kind: 'rectangle', bounds: [0, 0, 200, 100] } }] },
    };
    const host = await mount(initial);
    const object = host.text;
    const acceptedFlow = object.flow;
    const acceptedMeasurement = object.measure();
    try {
      host.resetFrameRequests();
      await host.update({ ...initial, style: { fontSize: 16 }, constraints: { width: { mode: 'exact', size: 200 } } });
      assert.equal(object.flow, acceptedFlow, 'an equivalent flow must reuse accepted state');
      assert.equal(object.measure(), acceptedMeasurement, 'an equivalent flow must retain the measurement cache');
      assert.equal(host.frameRequests, 0, 'an unchanged paragraph must not request a frame');
    } finally {
      await host.unmount();
      font.dispose();
    }
  });

  test(`${name}: equivalent PropertyList shapes do not republish paragraph state`, async () => {
    const font = await adapterFont();
    const initial = {
      font: font.face,
      text: 'same shape',
      style: { fontSize: 16 },
      constraints: { width: { mode: 'exact', size: 200 } },
    };
    const host = await mount(initial);
    const object = host.text;
    const acceptedStyle = object.style;
    const acceptedConstraints = object.constraints;
    try {
      host.resetFrameRequests();
      await host.update({
        ...initial,
        style: [false, { fontSize: 12 }, { fontSize: 16 }],
        constraints: [{ width: { mode: 'at-most', size: 100 } }, initial.constraints],
      });
      assert.equal(object.style, acceptedStyle, 'equivalent style must reuse accepted state');
      assert.equal(object.constraints, acceptedConstraints, 'equivalent constraints must reuse accepted state');
      assert.equal(host.frameRequests, 0, 'equivalent merged properties must not request a frame');
    } finally {
      await host.unmount();
      font.dispose();
    }
  });

  test(`${name}: presentation-only changes do not republish semantic text state`, async () => {
    const font = await adapterFont();
    const initial = { font: font.face, text: 'position', style: { fontSize: 16 } };
    const host = await mount(initial);
    const object = host.text;
    const acceptedStyle = object.style;
    const acceptedMeasurement = object.measure();
    try {
      await host.update({ ...initial, style: { fontSize: 16 }, position: [12, 24, 0] });
      assert.equal(host.text, object);
      assert.equal(object.position.x, 12);
      assert.equal(object.position.y, 24);
      assert.equal(object.style, acceptedStyle, 'object presentation must retain accepted style state');
      assert.equal(
        object.measure(),
        acceptedMeasurement,
        'object presentation must not invalidate paragraph semantics',
      );
    } finally {
      await host.unmount();
      font.dispose();
    }
  });

  test(`${name}: flow is paragraph state that survives unrelated updates and clears on removal`, async () => {
    const font = await adapterFont();
    const flow = { regions: [{ key: 'main', shape: { kind: 'rectangle', bounds: [0, 0, 200, 100] } }] };
    const initial = { font: font.face, text: 'flow', flow };
    const host = await mount(initial);
    const object = host.text;
    try {
      assert.deepEqual(object.flow, flow);
      await host.update({ ...initial, text: 'flow changed' });
      assert.equal(host.text, object);
      assert.deepEqual(object.flow, flow, 'an unrelated paragraph update must not clear flow');
      await host.update({ font: font.face, text: 'flow changed' });
      assert.equal(object.flow, undefined, 'removing the flow prop restores the default');
    } finally {
      await host.unmount();
      font.dispose();
    }
  });

  test(`${name}: removing group batching, material, and renderOrder restores the defaults`, async () => {
    const font = await adapterFont();
    const material = defineTextMaterial((context) => context.createDefaultMaterial());
    const initial = { font: font.face, text: 'group', group: { batching: 'group', material, renderOrder: 3 } };
    const host = await mount(initial);
    const group = host.group;
    try {
      assert.equal(group.batching, 'group');
      assert.equal(group.material, material);
      assert.equal(group.renderOrder, 3);
      host.resetFrameRequests();
      await host.update({ ...initial, group: {} });
      assert.equal(host.group, group, 'removing group props must not remount the group');
      assert.equal(group.batching, 'auto');
      assert.equal(group.material, undefined);
      assert.equal(group.renderOrder, 0);
      assert.ok(host.frameRequests > 0, 'a group change must request a frame');
      host.resetFrameRequests();
      await host.update({ ...initial, group: {} });
      assert.equal(host.frameRequests, 0, 'an unchanged group must not request a frame');
    } finally {
      await host.unmount();
      font.dispose();
    }
  });

  test(`${name}: nested property replacements publish new values without mutating prior state`, async () => {
    const font = await adapterFont();
    const initial = {
      font: font.face,
      text: 'snapshot',
      style: { fontSize: 16, decoration: { underline: true } },
      constraints: { width: { mode: 'exact', size: 200 } },
    };
    const host = await mount(initial);
    try {
      const oldStyle = host.text.style;
      const oldConstraints = host.text.constraints;
      await host.update({
        ...initial,
        style: { fontSize: 24, decoration: { underline: false } },
        constraints: { width: { mode: 'exact', size: 100 } },
      });
      assert.deepEqual(host.text.style, { fontSize: 24, decoration: { underline: false } });
      assert.equal(host.text.constraints.width.size, 100);
      assert.equal(oldStyle.fontSize, 16);
      assert.equal(oldStyle.decoration.underline, true);
      assert.equal(oldConstraints.width.size, 200);
    } finally {
      await host.unmount();
      font.dispose();
    }
  });
}
