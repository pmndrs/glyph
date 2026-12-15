import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { glyph, bitmap } from '@pmndrs/glyph';
import * as stableThree from '@pmndrs/glyph/three';
import * as experimentalThree from '@pmndrs/glyph/three/typegpu';
import { createThreeTestHandle } from '../support/three-handle.mjs';

import { d } from 'typegpu';
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';
import { msdfPosition } from '../../dist/shaders/typegpu/msdf-shader.js';
import { compileNodeMaterialBackends } from '../support/node-material-shaders.mjs';
import { atlasTextureArray } from '../../dist/three/internal/portable-resource.js';
import { bitmapShader } from '../../dist/three/typegpu/internal/bitmap-shader.js';
import { decorationShader } from '../../dist/three/typegpu/internal/decoration-shader.js';
import { msdfShader } from '../../dist/three/typegpu/internal/msdf-shader.js';

test('MTSDF placement converts downward paragraph y to upward Three y', () => {
  assert.deepEqual(
    JSON.parse(JSON.stringify(msdfPosition(d.vec2f(13.5, 7.25), d.vec2f(21, 34), d.vec3f(0.25, 0.75, 0)))),
    [18.75, -32.75, 0],
  );
});

test('the Bitmap Three adapter samples its page at the Three boundary instead of passing it to a GLSL function', () => {
  // The renderer's own page: linear, so Three compiles the read to a filtered sample on both backends.
  const page = atlasTextureArray(new Uint8Array(4 * 4), 4, 4, 1, THREE.RedFormat);
  const output = bitmapShader(
    {
      origin: TSL.vec2(0),
      size: TSL.vec2(1),
      uvOrigin: TSL.vec2(0),
      uvSize: TSL.vec2(1),
      color: TSL.vec4(1),
      pageIndex: TSL.uint(0),
    },
    { page },
  );
  withMaterial(output, (mesh) => {
    const backends = compileNodeMaterialBackends(mesh);
    const { fragment } = backends.webgl2;
    assert.doesNotMatch(fragment, /texture_\w+</);
    assert.doesNotMatch(fragment, /bitmapPageCoverage\s*\(/);
    assert.equal(fragment.match(/\btexture\s*\(\s*\w+\s*,\s*vec3\s*\(/g)?.length, 1, 'one filtered layer sample');
    assert.doesNotMatch(fragment, /texelFetch\s*\(|textureSize\s*\(/);
    assert.equal(backends.webgpu.fragment.match(/\btextureSample\s*\(/g)?.length, 1, 'one filtered layer sample');
    assert.doesNotMatch(backends.webgpu.fragment, /textureLoad\s*\(|textureDimensions\s*\(/);
  });
  page.dispose();
});

test('the MTSDF Three adapter compiles the canonical TypeGPU functions on both backends', () => {
  const atlas = new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 4), 4, 4, 1);
  atlas.format = THREE.RGBAFormat;
  const output = msdfShader(msdfInstance(), { atlas, atlasWidth: 4, atlasHeight: 4, pixelRange: 4 });
  withMaterial(output, (mesh) => {
    const canonical = compileNodeMaterialBackends(mesh);
    mesh.material.colorNode = TSL.vec3(output.fillDistance, output.trueDistance, output.pixelRange);
    const composed = compileNodeMaterialBackends(mesh);
    for (const [backend, source] of Object.entries(composed)) {
      assert.match(source.fragment, backend === 'webgpu' ? /dpdx\s*\(/ : /dFdx\s*\(/);
      assert.match(source.fragment, backend === 'webgpu' ? /dpdy\s*\(/ : /dFdy\s*\(/);
      assert.match(source.fragment, backend === 'webgpu' ? /inverseSqrt\s*\(/ : /inversesqrt\s*\(/);
      assert.doesNotMatch(source.fragment, /fwidth\(/, 'MTSDF must retain its rotation-invariant derivative norm');
      if (backend === 'webgl2') assert.doesNotMatch(source.fragment, /\b(?:dpdx|dpdy|inverseSqrt)\s*\(/);
      for (const name of [
        'msdfPosition',
        'msdfAtlasCoordinate',
        'msdfClampedCoordinates',
        'msdfDistances',
        'msdfFillCoverage',
        'msdfOutlineCoverage',
        'msdfShadowCoverage',
        'msdfComposite',
      ]) {
        assert.equal(declarationCount(`${source.vertex}\n${source.fragment}`, name, backend), 1);
      }
      assert.equal((source.fragment.match(/\bmsdfDistances\(/g) ?? []).length, 2, 'reconstruct distances once');
      const textureCall =
        backend === 'webgpu'
          ? /\b(?:textureSample\w*|textureLoad)\s*\(/g
          : /\b(?:texture|textureLod|textureGrad|texelFetch)\s*\(/g;
      const canonicalSamples = (canonical[backend].fragment.match(textureCall) ?? []).length;
      assert.ok(canonicalSamples > 0);
      assert.equal((source.fragment.match(textureCall) ?? []).length, canonicalSamples, 'reuse atlas samples');
    }
  });
  atlas.dispose();
});

test('the MTSDF Three adapter composes only the effects a program asks for and trims with the library', () => {
  const atlas = new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 4), 4, 4, 1);
  atlas.format = THREE.RGBAFormat;
  const trim = { project: (position) => TSL.modelViewProjection.mul(0).add(TSL.vec4(position, 1)) };
  for (const effects of [
    { outline: false, shadow: false },
    { outline: true, shadow: false },
    { outline: false, shadow: true },
  ]) {
    const label = JSON.stringify(effects);
    const output = msdfShader(msdfInstance(), { atlas, atlasWidth: 4, atlasHeight: 4, pixelRange: 4, effects, trim });
    withMaterial(output, (mesh) => {
      for (const [backend, source] of Object.entries(compileNodeMaterialBackends(mesh))) {
        const program = `${source.vertex}\n${source.fragment}`;
        const declared = (name) => declarationCount(program, name, backend);
        assert.equal(declared('msdfFillCoverage'), 1, `${backend} ${label}`);
        assert.equal(declared('msdfTrimmedCell'), 1, `${backend} ${label}`);
        assert.equal(declared('msdfOutlineCoverage'), effects.outline ? 1 : 0, `${backend} ${label}`);
        assert.equal(declared('msdfShadowCoverage'), effects.shadow ? 1 : 0, `${backend} ${label}`);
        assert.equal(declared('msdfComposite'), effects.outline || effects.shadow ? 1 : 0, `${backend} ${label}`);
      }
    });
  }
  atlas.dispose();
});

test('the decoration Three adapter compiles the canonical TypeGPU functions on both backends', () => {
  const output = decorationShader({ rect: TSL.vec4(0, 0, 1, 1), packed: TSL.uvec2(0xffffffff, 0) });
  withMaterial(output, (mesh) => {
    for (const [backend, source] of Object.entries(compileNodeMaterialBackends(mesh))) {
      const program = `${source.vertex}\n${source.fragment}`;
      for (const name of ['decorationPosition', 'decorationPaint', 'srgbChannelToLinear']) {
        assert.equal(declarationCount(program, name, backend), 1);
      }
    }
  });
});

function msdfInstance() {
  return {
    origin: TSL.vec2(0),
    size: TSL.vec2(1),
    uvOrigin: TSL.vec2(0),
    uvSize: TSL.vec2(1),
    uvBounds: TSL.vec4(0, 0, 1, 1),
    fillColor: TSL.vec4(1),
    effectColor: TSL.uvec2(0xffffffff, 0),
    shadowOffset: TSL.vec2(0),
    outlineWidth: TSL.float(0),
    pageIndex: TSL.float(0),
  };
}

function withMaterial(output, body) {
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true });
  material.positionNode = output.position;
  material.colorNode = output.color;
  material.opacityNode = output.opacity;
  const geometry = new THREE.PlaneGeometry(1, 1);
  const mesh = new THREE.Mesh(geometry, material);
  try {
    body(mesh);
  } finally {
    geometry.dispose();
    material.dispose();
  }
}

function declarationCount(source, name, backend) {
  const declaration = backend === 'webgpu' ? `^fn ${name}\\(` : `^\\w+ ${name}\\(`;
  return (source.match(new RegExp(declaration, 'gm')) ?? []).length;
}

test('stable and experimental handles retain independent shader selection in one scene', async (t) => {
  assert.equal(experimentalThree.Text, stableThree.Text);
  assert.equal(experimentalThree.TextGroup, stableThree.TextGroup);
  const stable = await createThreeTestHandle(t, stableThree.ThreeConfig);
  const experimental = await createThreeTestHandle(t, experimentalThree.ThreeConfig);
  const font = glyph.fontFace(
    new Blob([
      await readFile(new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url)),
    ]),
    { format: bitmap({ strikes: [16] }) },
  );
  await font.load();
  t.after(() => font.dispose());
  const scene = new THREE.Scene();
  const stableText = stable.createText({ font, text: 'Stable' });
  const experimentalText = experimental.createText({ font, text: 'Experimental' });
  scene.add(stableText, experimentalText);
  scene.updateMatrixWorld();
  const draws = [];
  scene.traverse((object) => {
    if (object.isMesh) draws.push(object);
  });
  assert.equal(draws.length, 2);
  const programs = draws.map((mesh) => compileNodeMaterialBackends(mesh, { scene }).webgpu.vertex);
  assert.equal(programs.filter((source) => /fn bitmapQuadPosition\(/.test(source)).length, 1);
  experimental.dispose();
  stableText.text = 'Still stable';
  scene.updateMatrixWorld();
  assert.equal(stableText.commitState().status, 'committed');
  const remaining = [];
  scene.traverse((object) => {
    if (object.isMesh) remaining.push(object);
  });
  assert.equal(remaining.length, 1);
  assert.doesNotMatch(compileNodeMaterialBackends(remaining[0], { scene }).webgpu.vertex, /fn bitmapQuadPosition\(/);
});

test('stable and experimental Three configs share the custom material override contract', async (t) => {
  const font = glyph.fontFace(
    new Blob([
      await readFile(new URL('../../../../benches/fixtures/rendering/inter-bitmap-16.font.glb', import.meta.url)),
    ]),
    { format: bitmap({ strikes: [16] }) },
  );
  await font.load();
  t.after(() => font.dispose());
  const contracts = [];

  for (const [name, config] of [
    ['stable', stableThree.ThreeConfig],
    ['experimental', experimentalThree.ThreeConfig],
  ]) {
    const handle = await createThreeTestHandle(t, config);
    const seen = [];
    const material = stableThree.defineTextMaterial((context) => {
      const realized = context.createDefaultMaterial();
      if (context.kind === 'glyph') {
        realized.colorNode = TSL.vec3(context.shader.color.r, 0, context.shader.color.b);
        seen.push({ kind: context.format, shader: Object.keys(context.shader).sort() });
      } else {
        realized.colorNode = context.shader.color.mul(0.5);
        seen.push({ kind: context.kind, shader: Object.keys(context.shader).sort() });
      }
      return realized;
    });
    const scene = new THREE.Scene();
    const label = handle.createText({
      font,
      material,
      text: name,
      style: { decoration: { underline: true, color: '#ff0088' } },
    });
    scene.add(label);
    scene.updateMatrixWorld();

    assert.equal(label.commitState().status, 'committed');
    const draws = [];
    scene.traverse((object) => {
      if (object.isMesh) draws.push(object);
    });
    assert.equal(draws.length, 2, `${name} config must realize separate glyph and decoration draws`);
    assert.equal(new Set(draws.map((draw) => draw.material)).size, 2);
    contracts.push(seen.sort((left, right) => left.kind.localeCompare(right.kind)));
    label.dispose();
  }

  assert.deepEqual(contracts[1], contracts[0]);
});
