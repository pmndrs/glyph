import assert from 'node:assert/strict';
import test from 'node:test';
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';
import { msdfShader } from '@pmndrs/glyph/shaders/tsl';
import { compileNodeMaterialBackends } from '../support/node-material-shaders.mjs';

const level = { data: new Uint8Array(16 * 16 * 4), width: 16, height: 16 };
const atlases = [
  { name: 'generated mipmaps', mipmapped: true, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter },
  { name: 'supplied mipmaps', mipmapped: true, mipmaps: [level, level], minFilter: THREE.LinearMipmapNearestFilter },
  { name: 'no mipmaps', mipmapped: false, minFilter: THREE.LinearFilter },
  { name: 'one supplied level', mipmapped: false, mipmaps: [level], minFilter: THREE.LinearMipmapLinearFilter },
  { name: 'unfiltered mipmaps', mipmapped: false, generateMipmaps: true, minFilter: THREE.LinearFilter },
];

for (const { name, mipmapped, ...settings } of atlases) {
  test(`MSDF minification takes four conditional samples suited to an atlas with ${name}`, (t) => {
    const atlas = new THREE.DataArrayTexture(level.data, 16, 16, 1);
    Object.assign(atlas, { magFilter: THREE.LinearFilter, ...settings });
    checkAtlas(t, atlas, mipmapped);
  });
}

function checkAtlas(t, atlas, mipmapped) {
  const geometry = new THREE.PlaneGeometry();
  t.after(() => {
    geometry.dispose();
    atlas.dispose();
  });
  const instance = {
    origin: TSL.vec2(0),
    size: TSL.vec2(1),
    uvOrigin: TSL.vec2(0),
    uvSize: TSL.vec2(1),
    uvBounds: TSL.vec4(0, 0, 1, 1),
    fillColor: TSL.vec4(1),
    effectColor: TSL.uvec2(0xffffffff, 0xffffffff),
    shadowOffset: TSL.vec2(0),
    outlineWidth: TSL.float(0.1),
    pageIndex: TSL.float(0),
  };
  for (const effects of [
    { outline: false, shadow: false },
    { outline: true, shadow: true },
  ]) {
    for (const minification of [undefined, true]) {
      const output = msdfShader(
        instance,
        { atlas, atlasWidth: 16, atlasHeight: 16, pixelRange: 4, effects },
        minification ? { minification } : undefined,
      );
      const material = new THREE.MeshBasicNodeMaterial({ transparent: true });
      t.after(() => material.dispose());
      material.positionNode = output.position;
      material.colorNode = output.color;
      material.opacityNode = output.opacity;
      const programs = compileNodeMaterialBackends(new THREE.Mesh(geometry, material));
      for (const [backend, { fragment }] of Object.entries(programs)) {
        assertSamples(backend, fragment, { minification, mipmapped, shadow: effects.shadow });
      }
    }
  }
}

function assertSamples(backend, fragment, { minification, mipmapped, shadow }) {
  const webgpu = backend === 'webgpu';
  const gradient = webgpu ? /\btextureSampleGrad\s*\(/g : /\btextureGrad\s*\(/g;
  const baseLevel = webgpu ? /\btextureSampleLevel\s*\(/g : /\btextureLod\s*\(/g;
  const samples = webgpu ? /\btextureSample\w*\s*\(/g : /\btexture(?:Lod|Grad)?\s*\(/g;
  const count = (minification ? 5 : 1) + Number(shadow);
  assert.equal(fragment.match(samples)?.length, count, backend);
  assert.equal(fragment.match(gradient)?.length ?? 0, minification && mipmapped ? count : 0, backend);
  if (minification) {
    const filtered = mipmapped ? gradient : baseLevel;
    assert.equal(fragment.match(filtered)?.length, count, backend);
    const gridBranch = fragment.match(/^([ \t]*)if .* > 0\.0 .*\{([\s\S]+?)^\1\}/m)?.[2];
    assert.equal(gridBranch?.match(filtered)?.length, 4, backend);
    // The outer tap offset, in screen pixels.
    assert.equal(gridBranch?.includes(mipmapped ? '0.375' : '0.5625'), true, backend);
  }
}
