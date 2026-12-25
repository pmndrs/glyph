import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { glyph, msdf } from '@pmndrs/glyph';
import { definePixi3DConfig, glyphMsdfBit, Pixi3DTextMaterial } from '@pmndrs/glyph/pixi3d';
import {
  msdfAtlasSizeAccessor,
  msdfFragment,
  msdfMinifiedFragment,
  msdfPixelRangeAccessor,
  msdfSampleSlot,
} from '@pmndrs/glyph/shaders/typegpu';
import * as tslThree from '@pmndrs/glyph/three';
import * as typeGpuThree from '@pmndrs/glyph/three/typegpu';
import { defineTypeGpuConfig } from '@pmndrs/glyph/typegpu';
import tgpu, { d } from 'typegpu';
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';
import { msdfShader } from '@pmndrs/glyph/shaders/tsl';
import { compileNodeMaterialBackends } from '../support/node-material-shaders.mjs';
import { recordingDevice } from '../support/typegpu-recording-device.mjs';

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

// The `msdfMinification` config option: the same filter for the text each renderer draws itself.

const fontBytes = await readFile(
  new URL('../../../../apps/r3f-hello-world/assets/inter-latin.font.glb', import.meta.url),
);
await glyph.init();
const effects = {
  outline: { color: '#ff0000', width: 1 },
  shadow: { color: '#0000ff', offset: [1, 1] },
};
const styles = [
  { fontSize: 16 },
  { fontSize: 16, outline: effects.outline },
  { fontSize: 16, shadow: effects.shadow },
  { fontSize: 16, ...effects },
];
let handles = 0;

async function loadFace(t) {
  const face = glyph.fontFace(new Blob([fontBytes]), { format: msdf });
  await face.load();
  t.after(() => face.dispose());
  return face;
}

const anySample = /\b(?:textureSample\w*|texture|textureLod|textureGrad)\s*\(/g;
/** Samples that name their mip level: the only kind WGSL accepts in a branch that depends on the pixel. */
const explicitSample = /\b(?:textureSampleLevel|textureLod)\s*\(/g;
const count = (source, pattern) => source.match(pattern)?.length ?? 0;
const filterBranch = (fragment) =>
  fragment.match(/^([ \t]*)if \([^\n]*> 0(?:\.0|f)[^\n]*\{\n([\s\S]+?)^\1\}/m)?.[2] ?? '';

/** The atlas samples of one fragment shader, and those of them inside the filter's branch. */
function fragmentSamples(fragment) {
  return { total: count(fragment, anySample), branch: count(filterBranch(fragment), anySample) };
}

/** The compiled programs of one drawn Three text, per backend. */
async function threePrograms(t, three, options, style, custom) {
  const face = await loadFace(t);
  const material = custom && {
    create(context) {
      const own = new THREE.MeshBasicNodeMaterial({ transparent: true });
      own.positionNode = context.position;
      own.colorNode = context.shader.color;
      own.opacityNode = context.shader.opacity;
      return own;
    },
  };
  handles += 1;
  const config = three.defineThreeConfig({ ...options, ...(custom ? { material } : {}) });
  const handle = glyph.handle(`minification:three:${String(handles)}`, config);
  t.after(() => handle.dispose());
  const scene = new THREE.Scene();
  scene.add(handle.createText({ font: face, text: 'Hi', style }));
  scene.updateMatrixWorld();
  scene.onBeforeRender();
  const meshes = [];
  scene.traverseVisible((object) => object.isMesh && meshes.push(object));
  assert.equal(meshes.length, 1);
  return compileNodeMaterialBackends(meshes[0], { scene });
}

for (const [entry, three] of [
  ['/three', tslThree],
  ['/three/typegpu', typeGpuThree],
]) {
  test(`${entry} filters its default and custom MSDF materials only under msdfMinification`, async (t) => {
    for (const msdfAtlas of ['msdf', 'sdf']) {
      for (const custom of [false, true]) {
        for (const style of [styles[0], styles[3]]) {
          // A custom material draws the whole graph; the default one only the effects the text has.
          const shadow = custom || style.shadow !== undefined ? 1 : 0;
          const off = await threePrograms(t, three, { msdfAtlas, msdfMinification: false }, style, custom);
          const on = await threePrograms(t, three, { msdfAtlas, msdfMinification: true }, style, custom);
          const omitted = await threePrograms(t, three, { msdfAtlas }, style, custom);
          assert.deepEqual(fragmentSamples(omitted.webgpu.fragment), fragmentSamples(off.webgpu.fragment));
          for (const backend of ['webgpu', 'webgl2']) {
            const context = `${msdfAtlas} custom=${custom} ${backend}`;
            assert.deepEqual(fragmentSamples(off[backend].fragment), { total: 1 + shadow, branch: shadow }, context);
            // Four more samples than the unfiltered program on both backends.
            assert.equal(fragmentSamples(on[backend].fragment).total, 5 + shadow, context);
          }
          for (const backend of ['webgpu', 'webgl2']) {
            const { fragment } = on[backend];
            const branch = filterBranch(fragment);
            assert.equal(count(branch, anySample), 4, backend);
            assert.equal(count(branch, explicitSample), 4, backend);
            assert.equal(count(fragment, explicitSample), 5 + shadow, `${backend} reads one level throughout`);
            assert.doesNotMatch(branch, /\b(?:dpd[xy]|dFd[xy]|fwidth)\w*\s*\(/, backend);
          }
        }
      }
    }
  });
}

test('the public TypeGPU msdfMinifiedFragment adds four samples in a branch and leaves msdfFragment alone', () => {
  const source = tgpu
    .fn(
      [d.vec2f, d.u32],
      d.vec4f,
    )('(uv, page) { return textureSampleLevel(atlas, atlasSampler, uv, page, 0); }')
    .$name('sampleAtlas');
  const resolve = (fragment) =>
    tgpu.resolve([
      fragment
        .with(msdfAtlasSizeAccessor, d.vec2f(512))
        .with(msdfPixelRangeAccessor, d.f32(8))
        .with(msdfSampleSlot, source),
    ]);
  const plain = resolve(msdfFragment);
  const minified = resolve(msdfMinifiedFragment);
  const calls = (wgsl) => wgsl.match(/(?<!fn )\bsampleAtlas\(/g).length;
  assert.equal(calls(plain), 2);
  assert.doesNotMatch(plain, /msdfMinif/);
  assert.equal(calls(minified), 6);
  const branch = minified.match(/if \(\(weight > 0f\)\) \{([\s\S]+?)\n {2}\}/)[1];
  assert.equal(branch.match(/\bsampleAtlas\(/g).length, 4);
  assert.doesNotMatch(branch, /dpd[xy]/);
});

test('every built-in TypeGPU MSDF program filters only under msdfMinification', async (t) => {
  for (const glyphInfo of [false, true]) {
    for (const [index, style] of styles.entries()) {
      const modules = [];
      for (const msdfMinification of [undefined, true]) {
        const face = await loadFace(t);
        const device = recordingDevice();
        handles += 1;
        const handle = glyph.handle(
          `minification:typegpu:${String(handles)}`,
          defineTypeGpuConfig({ root: device.root, format: 'rgba8unorm', glyphInfo, msdfMinification }),
        );
        t.after(() => handle.dispose());
        handle.createText({ font: face, text: 'Hi', style });
        glyph.shape();
        handle.draw(device.pass, { width: 640, height: 240 });
        modules.push(device.modules);
      }
      const [off, on] = modules.map((programs) => programs.filter((code) => code.includes('@fragment')));
      const context = `style ${String(index)} info=${String(glyphInfo)}`;
      // The plain program is built with the resource; a styled text compiles its own beside it. Both must filter.
      assert.equal(on.length, index === 0 ? 1 : 2, context);
      assert.equal(off.length, on.length, context);
      for (const code of off) assert.doesNotMatch(code, /msdfMinif/, context);
      for (const code of on) {
        const branch = code.match(/if \(\(weight > 0f\)\) \{([\s\S]+?)\n {2}\}/)?.[1];
        assert.equal(branch?.match(/\bsampleAtlas\(/g).length, 4, context);
      }
    }
  }
});

test('PixiJS 3D draws MSDF text with the filtered bit only under msdfMinification', async (t) => {
  const bits = [];
  for (const msdfMinification of [false, true]) {
    const face = await loadFace(t);
    handles += 1;
    const handle = glyph.handle(`minification:pixi3d:${String(handles)}`, definePixi3DConfig({ msdfMinification }));
    t.after(() => handle.dispose());
    const material = new Pixi3DTextMaterial({
      create(context) {
        bits.push(context.bits[0]);
        return context.createDefaultMaterial();
      },
    });
    handle.createText({ font: face, material, text: 'Hi', style: { fontSize: 16 } });
    glyph.shape();
  }
  const [plain, minified] = bits;
  assert.equal(plain, glyphMsdfBit);
  assert.notEqual(minified.name, plain.name, 'PixiJS 3D keys its programs by bit name');
  for (const [header, material] of [
    [minified.gpu.header, minified.gpu.fragment.material],
    [minified.gl.fragment.header, minified.gl.fragment.material],
  ]) {
    assert.match(material, /glyphMsdfRenderMinified\(/);
    assert.equal(header.match(/(?<!vec4 )sampleGlyphMsdfAtlasDirect\(/g).length, 4);
  }
});

test('every config refuses an msdfMinification that is not a boolean', () => {
  const root = { createUniform: () => ({}), device: {} };
  for (const [name, define] of [
    ['ThreeConfig', (msdfMinification) => tslThree.defineThreeConfig({ msdfMinification })],
    ['ThreeConfig', (msdfMinification) => typeGpuThree.defineThreeConfig({ msdfMinification })],
    ['TypeGPU config', (msdfMinification) => defineTypeGpuConfig({ root, format: 'rgba8unorm', msdfMinification })],
    ['Pixi3D config', (msdfMinification) => definePixi3DConfig({ msdfMinification })],
  ]) {
    assert.throws(() => define('yes'), new RegExp(`${name} msdfMinification must be a boolean`));
  }
});
