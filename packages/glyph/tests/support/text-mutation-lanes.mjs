/** Differential harness: an edited node must be semantically indistinguishable from one built fresh from the same content. Geometry lanes remain bit-exact; lifecycle-local identity and placement-slot numbers are validated by their own authorities. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import * as fc from 'fast-check';

import { glyph, span, txt } from '@pmndrs/glyph';
import { slugSchema } from '@pmndrs/glyph/core';
import { loadFont } from '../../dist/loader.js';
import { ThreeConfig } from '@pmndrs/glyph/three';
import * as THREE from 'three/webgpu';

// The identity lane is named by the codec contract that packs it, not by a literal here.
import { PLACEMENT_SLOT_BUFFER_ID, STABLE_GLYPH_BUFFER_ID, TRANSFORM_BUFFER_ID } from '../../dist/three/codec.js';
import { assertCommitted } from './three-render.mjs';

export const IDENTITY_LANE = `_pmndrsGlyph_${STABLE_GLYPH_BUFFER_ID}`;
export const PLACEMENT_SLOT_LANE = `_pmndrsGlyph_${PLACEMENT_SLOT_BUFFER_ID}`;
const SLUG_GLYPH_LANE = `_pmndrsGlyph_${slugSchema.buffers.glyph.id}`;
const SLUG_PLACEMENT_SLOT_COMPONENT = 1;
const TRANSFORM_INDEX_LANE = `_pmndrsGlyph_${TRANSFORM_BUFFER_ID}`;
const TRANSFORM_TABLE = '_pmndrsGlyphTransforms';

export const fixtures = new URL('../../../../benches/fixtures/rendering/', import.meta.url);

/** Node's default 30s per-test budget cannot cover baking a font plus a full edit sequence. */
export const timeout = 5 * 60 * 1_000;
let nextMountedHandle = 1;

await glyph.init();

/** One immutable font per fixture, cached for the file's lifetime — loading per test would retain dozens of runtimes and re-bake identical rasters for no added coverage. */
export function createFontCache(specs) {
  const loaded = new Map();
  return {
    async load(name) {
      const cached = loaded.get(name);
      if (cached !== undefined) return cached;
      const spec = specs[name];
      if (spec === undefined) throw new Error(`no fixture named ${name}`);
      const bytes = await readFile(new URL(spec.file, fixtures));
      const font = await loadFont(
        {
          baked: { bytes: bytes, ownership: 'copy' },
        },
        spec.raster,
      );
      loaded.set(name, font);
      return font;
    },
    dispose() {
      for (const font of loaded.values()) font.dispose();
      loaded.clear();
    },
  };
}

/** Build a group holding one Text node per authored paragraph. */
export function mount(font, paragraphs) {
  const handle = glyph.handle(`three:test:mutation-lanes:${String(nextMountedHandle)}`, ThreeConfig);
  nextMountedHandle += 1;
  const scene = new THREE.Scene();
  const group = handle.createTextGroup();
  scene.add(group);
  const nodes = paragraphs.map(({ position, properties }) => {
    const node = handle.createText({ font, ...structuralProperties(properties) });
    if (position !== undefined) node.position.set(...position);
    group.add(node);
    return node;
  });
  scene.updateMatrixWorld(true);
  return { group, handle, nodes, scene };
}

export function unmount(mounted) {
  for (const node of mounted.nodes) node.dispose();
  mounted.group.dispose();
  mounted.handle.dispose();
}

/** Re-author every node in a mounted scene and re-synchronize. */
export function edit(mounted, font, paragraphs) {
  for (const [index, { properties }] of paragraphs.entries()) {
    mounted.nodes[index].set({ font, ...structuralProperties(properties) });
  }
  mounted.scene.updateMatrixWorld(true);
}

/** Translate test-corpus range records into structural public input before touching Text. */
function structuralProperties(properties) {
  const { spans, ...rest } = properties;
  if (!Array.isArray(spans) || spans.length === 0) return rest;
  const source = properties.text;
  if (typeof source !== 'string') throw new TypeError('mutation-lane span fixtures require string text');
  const values = [];
  let cursor = 0;
  for (const range of spans) {
    if (range.start > cursor) values.push(source.slice(cursor, range.start));
    values.push(span(range.style)`${source.slice(range.start, range.end)}`);
    cursor = range.end;
  }
  if (cursor < source.length) values.push(source.slice(cursor));
  const strings = Array.from({ length: values.length + 1 }, () => '');
  strings.raw = strings;
  return { ...rest, text: txt(strings, ...values) };
}

/** Every draw shares one retained buffer per lane, addressing its own run via `pmndrsGlyphRunStart` — read from `start`, not the array head. Only `instanceCount` records are read; capacity beyond it may hold anything. */
export function lanes(mounted) {
  const draws = [];
  mounted.scene.traverse((object) => {
    if (object.userData.pmndrsGlyphRunStart === undefined) return;
    const geometry = object.geometry;
    if (geometry === undefined) return;
    const instances = geometry.instanceCount;
    const start = object.userData.pmndrsGlyphRunStart;
    const attributes = {};
    for (const [name, attribute] of Object.entries(geometry.attributes ?? {})) {
      // Per-vertex attributes describe the unit quad, not the run, so they carry no edit state.
      if (!(attribute instanceof THREE.InstancedBufferAttribute)) continue;
      if (name === TRANSFORM_TABLE) continue;
      const width = attribute.itemSize ?? 1;
      attributes[name] = [...attribute.array].slice(start * width, (start + instances) * width);
    }
    const transformAttribute = geometry.getAttribute(TRANSFORM_TABLE);
    draws.push({
      attributes,
      instances,
      start,
      transformTable: transformAttribute === undefined ? undefined : [...transformAttribute.array],
    });
  });
  draws.sort((left, right) => left.start - right.start);
  const rootInverse = new THREE.Matrix4().copy(mounted.group.matrixWorld).invert();
  const relative = new THREE.Matrix4();
  const paragraphs = mounted.nodes.map((node) => {
    const layout = node.glyphs();
    const measured = node.measure();
    relative.multiplyMatrices(rootInverse, node.matrixWorld);
    return {
      glyphCount: measured?.glyphCount,
      glyphIds: [...(layout?.glyphIds ?? [])],
      glyphStableIds: [...(layout?.glyphStableIds ?? [])],
      lineCount: measured?.lineCount,
      matrix: [...new Float32Array(relative.elements)],
      x: [...(layout?.x ?? [])],
      y: [...(layout?.y ?? [])],
    };
  });
  const identityOwners = new Map();
  for (const [paragraph, entry] of paragraphs.entries()) {
    for (const identity of entry.glyphStableIds) identityOwners.set(identity, paragraph);
  }
  return {
    draws,
    // Record slots are allocated across the whole group in paragraph order, so the identity a
    // draw's slot must carry is read out of this concatenation by `pmndrsGlyphRunStart`.
    identities: paragraphs.flatMap((entry) => entry.glyphStableIds),
    identityOwners,
    paragraphs,
  };
}

/** Lifecycle-local identity, transform, and placement-slot lanes are validated by their own authorities. Every geometry lane must match exactly. */
export function assertMatchesFreshBuild(font, mounted, paragraphs, context) {
  const fresh = mount(font, paragraphs);
  try {
    const want = lanes(fresh);
    const got = lanes(mounted);

    assert.equal(got.paragraphs.length, want.paragraphs.length, `${context}: paragraph count`);
    for (const [index, entry] of got.paragraphs.entries()) {
      const expected = want.paragraphs[index];
      const where = `${context}: paragraph ${index}`;
      assertCommitted(mounted.nodes[index], `${where}: renderer publication failed`);
      assert.equal(entry.glyphCount, expected.glyphCount, `${where} glyph count`);
      assert.equal(entry.lineCount, expected.lineCount, `${where} line count`);
      assert.deepEqual(entry.glyphIds, expected.glyphIds, `${where} glyph ids`);
      assert.deepEqual(entry.x, expected.x, `${where} glyph x origins`);
      assert.deepEqual(entry.y, expected.y, `${where} glyph y origins`);
      assert.equal(entry.glyphStableIds.length, expected.glyphStableIds.length, `${where} stable id lane length`);
    }

    assert.equal(got.draws.length, want.draws.length, `${context}: draw count`);
    for (const [index, draw] of got.draws.entries()) {
      const expected = want.draws[index];
      assert.equal(draw.instances, expected.instances, `${context}: draw ${index} instanceCount`);
      assert.deepEqual(
        Object.keys(draw.attributes).sort(),
        Object.keys(expected.attributes).sort(),
        `${context}: draw ${index} attribute set`,
      );
      for (const name of Object.keys(draw.attributes)) {
        if (name === IDENTITY_LANE) {
          // Held to the engine's own committed identities rather than to the fresh build's.
          assert.deepEqual(
            identityPositions(got, draw, `${context}: draw ${index} edited`),
            identityPositions(want, expected, `${context}: draw ${index} fresh`),
            `${context}: draw ${index} packed ${name} against committed identities`,
          );
          continue;
        }
        if (name === TRANSFORM_INDEX_LANE) {
          assertTransformBindings(got, draw, `${context}: draw ${index} edited`);
          assertTransformBindings(want, expected, `${context}: draw ${index} fresh`);
          continue;
        }
        if (name === PLACEMENT_SLOT_LANE) {
          assert.equal(
            draw.attributes[name].length,
            expected.attributes[name].length,
            `${context}: draw ${index} packed ${name} length`,
          );
          continue;
        }
        if (name === SLUG_GLYPH_LANE) {
          assertEqualExceptComponent(
            draw.attributes[name],
            expected.attributes[name],
            2,
            SLUG_PLACEMENT_SLOT_COMPONENT,
            `${context}: draw ${index} packed ${name}`,
          );
          continue;
        }
        // The packed lane. This is what the GPU samples, and the only lane that caught the defect.
        assert.deepEqual(draw.attributes[name], expected.attributes[name], `${context}: draw ${index} packed ${name}`);
      }
    }
  } finally {
    unmount(fresh);
  }
}

/** Three packs Slug's lifecycle-local placement slot into the glyph lane's second component; the glyph row stays exact. */
function assertEqualExceptComponent(actual, expected, width, omitted, where) {
  assert.equal(actual.length, expected.length, `${where} length`);
  for (let index = 0; index < actual.length; index += 1) {
    if (index % width === omitted) continue;
    assert.equal(actual[index], expected[index], `${where} scalar ${index}`);
  }
}

/** Resolve renderer-local transform ids through each scene's own matrix table. */
function assertTransformBindings(scene, draw, where) {
  const transformIds = draw.attributes[TRANSFORM_INDEX_LANE];
  const identities = draw.attributes[IDENTITY_LANE];
  const table = draw.transformTable;
  assert.ok(transformIds !== undefined, `${where}: missing packed ${TRANSFORM_INDEX_LANE}`);
  assert.ok(identities !== undefined, `${where}: missing packed ${IDENTITY_LANE}`);
  assert.ok(table !== undefined, `${where}: missing ${TRANSFORM_TABLE}`);
  assert.equal(transformIds.length, identities.length, `${where}: transform and identity lane length`);
  for (const [record, transformId] of transformIds.entries()) {
    const owner = scene.identityOwners.get(identities[record]);
    assert.notEqual(owner, undefined, `${where}: record ${record} has no committed text owner`);
    const offset = transformId * 16;
    assert.ok(offset <= table.length - 16, `${where}: transform ${transformId} is outside its retained table`);
    assert.deepEqual(
      table.slice(offset, offset + 16),
      scene.paragraphs[owner].matrix,
      `${where}: packed ${TRANSFORM_INDEX_LANE} record ${record} resolves to its text transform`,
    );
  }
}

/** Resolves each slot's identity to its index in the scene's own committed identity list — directly comparable between builds despite identities differing across edits, and unaffected by non-rendering glyphs (e.g. a space) that consume an identity but no record slot. */
function identityPositions(scene, draw, where) {
  const identities = draw.attributes[IDENTITY_LANE];
  assert.equal(
    new Set(scene.identities).size,
    scene.identities.length,
    `${where} packed ${IDENTITY_LANE}: committed identities must be unique across the group for a slot to resolve to one glyph`,
  );
  return identities.map((identity) => {
    const position = scene.identities.indexOf(identity);
    assert.notEqual(
      position,
      -1,
      `${where} packed ${IDENTITY_LANE}: a record slot holds identity ${identity}, which the engine did not commit`,
    );
    return position;
  });
}

/** Assert a paragraph actually shaped what it was handed, so a green run is not a green blank. */
export function assertShaped(mounted, context, { minimumGlyphs = 1 } = {}) {
  for (const [index, node] of mounted.nodes.entries()) {
    assertCommitted(node, `${context}: paragraph ${index} reported ${node.commitState().status}`);
    const measured = node.measure();
    assert.notEqual(measured, undefined, `${context}: paragraph ${index} lost its committed layout metrics`);
    assert.equal(measured.missingGlyphCount, 0, `${context}: paragraph ${index} produced .notdef glyphs`);
    assert.ok(
      measured.glyphCount >= minimumGlyphs,
      `${context}: paragraph ${index} shaped ${measured.glyphCount} glyphs, expected at least ${minimumGlyphs}`,
    );
  }
}

/**
 * Edit histories for `paragraphs` paragraphs: at every step each takes one splice, which cuts a range between two of the
 * caller's offsets and puts up to three units there. Unbiased, so a passing run spreads edits over the whole text.
 */
export function spliceHistories(units, paragraphs) {
  const splice = fc.noBias(
    fc.record({ at: fc.nat(), cut: fc.nat(), insert: fc.array(fc.constantFrom(...units), { maxLength: 3 }) }),
  );
  return fc.array(fc.tuple(...Array.from({ length: paragraphs }, () => splice)), {
    minLength: 6,
    maxLength: 12,
    size: 'max',
  });
}

/** `text` after one splice between `offsets`. An edit that changes nothing exercises no path, so it deletes instead. */
export function spliced(text, offsets, { at, cut, insert }) {
  const start = offsets[at % offsets.length];
  const reachable = offsets.filter((offset) => offset >= start);
  const next = text.slice(0, start) + insert.join('') + text.slice(reachable[cut % reachable.length]);
  return next === text ? text.slice(0, Math.max(0, text.length - 1)) : next;
}

/** Deterministic 32-bit PRNG (mulberry32). Seeded sequences make a failure exactly reproducible. */
export function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}
