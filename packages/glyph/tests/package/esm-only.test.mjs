import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import * as glyph from '@pmndrs/glyph';

import { readJavaScriptModuleClosure } from '../support/javascript-module-closure.mjs';

const manifestUrl = new URL('../../package.json', import.meta.url);

test('the published contract is ESM-only', async () => {
  const manifest = JSON.parse(await readFile(manifestUrl, 'utf8'));

  assert.equal(manifest.type, 'module');
  assert.equal(manifest.main, undefined);
  assert.equal(manifest.module, undefined);
  assert.equal(manifest.private, undefined);
  assert.deepEqual(manifest.repository, {
    type: 'git',
    url: 'git+https://github.com/pmndrs/glyph.git',
    directory: 'packages/glyph',
  });
  assert.deepEqual(manifest.publishConfig, {
    access: 'public',
    registry: 'https://registry.npmjs.org/',
  });
  assert.deepEqual(manifest.bin, { glyph: './bin/glyph.js' });
  assert.equal(manifest.dependencies['ktx-parse'], undefined);
  assert.equal(manifest.devDependencies['ktx-parse'], '1.1.0');
  assert.deepEqual(manifest.sideEffects, [
    './src/raster/bitmap.ts',
    './src/raster/msdf.ts',
    './src/raster/slug.ts',
    './src/pixi3d/internal/publication.ts',
    './dist/raster/bitmap.js',
    './dist/raster/msdf.js',
    './dist/raster/slug.js',
    './dist/pixi3d/internal/publication.js',
    './dist/internal/bitmap-*.js',
    './dist/internal/msdf-*.js',
    './dist/internal/slug-*.js',
  ]);
  assert.equal(manifest.exports['./internal/*'], null);
  assert.deepEqual(manifest.pmndrs, {
    glyph: { bitmap: './bakers/bitmap', msdf: './bakers/msdf', slug: './bakers/slug' },
  });
  for (const subpath of [
    './baker',
    './shaders/tsl',
    './shaders/typegpu',
    './three',
    './three/typegpu',
    './typegpu',
    './pixi3d',
    './pixi3d/react',
    './react',
    './shape',
    './three/shape',
    './three/typegpu/shape',
    './typegpu/shape',
    './pixi3d/shape',
    './three/color',
    './typegpu/color',
    './pixi3d/color',
    './react/shape',
    './core',
    './vue',
    './vue/*',
  ]) {
    assert.ok(subpath in manifest.exports, `${subpath} must remain a tree-shakeable package boundary`);
  }
  for (const blocked of [
    './internal/*',
    './generated/*',
    './font-baker/*',
    './three/internal/*',
    './three/handle',
    './three/schema',
    './three/typegpu/internal/*',
    './three/decorations',
    './three/glyph-measurement',
    './three/glyphs',
    './three/renderer-resources',
    './three/text',
    './raster/internal/*',
    './vue/internal/*',
    './shaders/tsl/internal/*',
    './shaders/tsl/slug/internal/*',
    './shaders/typegpu/internal/*',
    './shaders/typegpu/slug/internal/*',
  ]) {
    assert.equal(manifest.exports[blocked], null, `${blocked} must remain package-private`);
  }

  // The JSON ABI subpaths were replaced by typed module subpaths. Assert the removed names are gone
  // whatever target shape they might reappear with, since the resource allow-list below only sees strings.
  for (const removed of [
    './shaper-abi.json',
    './bitmap-abi.json',
    './mtsdf-abi.json',
    './slug-abi.json',
    './font-baker-abi.json',
  ]) {
    assert.ok(!(removed in manifest.exports), `${removed} was replaced by a typed subpath and must stay removed`);
  }

  // The typed ABI subpaths published struct offsets for pointer arithmetic and the validator subpaths
  // published bake-time artifact checks; neither had a consumer outside this package. The modules are still built
  // and packed — only the entry points are withdrawn, so a re-added name is a decision to make, not an
  // accident to ship. Public `/core` is the GlyphConfig integration surface a custom renderer builds on.
  for (const removed of [
    './text-shaper-abi',
    './bitmap-baker-abi',
    './mtsdf-baker-abi',
    './slug-baker-abi',
    './font-baker-abi',
    './bakers/bitmap/validate',
    './bakers/msdf/validate',
    './bakers/slug/validate',
    './tsl',
    './tsl/*',
    './shaders',
    './shaders/*',
    './shaders/tsl/*',
    './shaders/typegpu/*',
  ]) {
    assert.ok(!(removed in manifest.exports), `${removed} is deliberately unpublished and must stay unpublished`);
  }

  for (const [subpath, target] of Object.entries(manifest.exports)) {
    if (target === null) continue;
    if (typeof target === 'string') {
      assert.ok(
        [
          './package.json',
          './bitmap-baker.wasm',
          './mtsdf-baker.wasm',
          './slug-baker.wasm',
          './font-baker.wasm',
          './text-shaper.wasm',
        ].includes(subpath),
        `unexpected non-JavaScript resource export ${subpath}`,
      );
      assert.match(target, /^\.\/dist\/.*\.wasm$|^\.\/package\.json$/);
      continue;
    }

    assert.deepEqual(Object.keys(target).sort(), ['import', 'source', 'types']);
    assert.match(target.source, /^\.\/src\/.*\.ts$/);
    assert.deepEqual(target.types, { source: target.source, default: target.import.replace(/\.js$/, '.d.ts') });
    assert.match(target.import, /^\.\/dist\/.*\.js$/);
    assert.equal('require' in target, false);
  }
});

test('the public FontFace graph hides loader and mutable registration machinery', async () => {
  assert.equal('loadFont' in glyph, false);
  assert.equal('createFontLibrary' in glyph, false);
  assert.equal('defineFont' in glyph, false);
  assert.equal('FontLoader' in glyph, false);
  assert.equal('FontRegistry' in glyph, false);
  const [entry, runtimeWorker] = await Promise.all([
    readFile(new URL('../../dist/index.js', import.meta.url), 'utf8'),
    readFile(new URL('../../dist/runtime-bake-worker.js', import.meta.url), 'utf8'),
  ]);
  const initialGraph = await readJavaScriptModuleClosure([
    new URL('../../dist/index.js', import.meta.url),
    new URL('../../dist/loader.js', import.meta.url),
  ]);
  const runtimeGraph = await readJavaScriptModuleClosure([
    new URL('../../dist/runtime-bake.js', import.meta.url),
    new URL('../../dist/internal/serial-worker-host.js', import.meta.url),
  ]);
  const fontBakerWasmGraph = await readJavaScriptModuleClosure([
    new URL('../../dist/font-baker/wasm-url.js', import.meta.url),
  ]);
  assert.ok(
    [...initialGraph.dynamicImports].some((specifier) => specifier.endsWith('/runtime-bake.js')),
    'font loading must reach runtime baking through a dynamic import',
  );
  assert.ok(
    initialGraph.paths.every(
      (path) =>
        !path.endsWith('/runtime-bake.js') && !path.includes('/runtime-bakers/') && !path.endsWith('/font-baker.wasm'),
    ),
    'runtime baking must not be statically reachable from the root loader graph',
  );
  assert.ok(
    [...initialGraph.staticImports].every((specifier) => !specifier.startsWith('node:')),
    'the browser loader graph must not statically import Node built-ins',
  );
  assert.doesNotMatch(initialGraph.source, /new Worker/);
  assert.doesNotMatch(initialGraph.source, /(?:\.\/node\/|\.\/bakers\/)/);
  assert.doesNotMatch(initialGraph.source, /(?:shaders\/tsl|shaders\/typegpu|slug-shaders)/);
  assert.doesNotMatch(entry, /(?:three\/|three["'])/, 'core entry must not import Three');
  assert.match(runtimeGraph.source, /workerUrl:\s*new URL\(["'`]\.\.\/dist\/runtime-bake-worker\.js["'`]/);
  assert.match(runtimeGraph.source, /new Worker\(/);
  assert.match(runtimeGraph.source, /type:\s*["'`]module["'`]/);
  assert.match(runtimeWorker, /await fetch\(/, 'the runtime worker must fetch its baker Wasm');
  assert.match(
    fontBakerWasmGraph.source,
    /new URL\(["'`]\.\.\/\.\.\/dist\/font-baker\.wasm["'`],\s*import\.meta\.url\)/,
    'the runtime worker graph must address the package-owned baker Wasm',
  );
  assert.doesNotMatch(
    `${runtimeGraph.source}\n${runtimeWorker}`,
    /(?:node:|font-baker\/validate|compose-bake|discovery|@babel\/|oxc-(?:parser|walker|resolver)|gltf-validator|ktx-parse|ajv)/,
  );
  assert.ok((await readFile(new URL('../../dist/font-baker.wasm', import.meta.url))).byteLength > 0);
});

test('generic raster baker construction lives only on the dedicated baker subpath', async () => {
  assert.equal('defineRasterBaker' in glyph, false);
  assert.equal('rasterBake' in glyph, false);
  const baker = await import('@pmndrs/glyph/baker');
  assert.equal(typeof baker.defineRasterBaker, 'function');
  assert.equal(typeof baker.rasterBake, 'function');
});

test('stable Three and TSL imports do not load the experimental TypeGPU bridge', async () => {
  const stable = await readJavaScriptModuleClosure([
    new URL('../../dist/three.js', import.meta.url),
    new URL('../../dist/shaders/tsl/index.js', import.meta.url),
  ]);
  for (const specifier of stable.staticImports) {
    assert.doesNotMatch(specifier, /^(?:typegpu|@typegpu\/)/);
  }
  const experimental = await readJavaScriptModuleClosure([new URL('../../dist/three/typegpu.js', import.meta.url)]);
  assert.ok(experimental.staticImports.has('@typegpu/three'));
  assert.ok(
    experimental.paths.every((path) => !path.includes('/dist/shaders/tsl/')),
    'the TypeGPU-backed Three entry must not load the native TSL shader realization',
  );
});

test('shapes and text load without each other', async () => {
  const shape = /\/dist\/(?:.+\/)?shapes?[-./]/;
  for (const entry of [
    'index.js',
    'core.js',
    'three.js',
    'three/typegpu.js',
    'react/index.js',
    'vue.js',
    'typegpu.js',
    'pixi3d.js',
    'pixi3d/react.js',
    'shaders/tsl/index.js',
    'shaders/typegpu/index.js',
  ]) {
    const { paths } = await readJavaScriptModuleClosure([new URL(`../../dist/${entry}`, import.meta.url)]);
    assert.deepEqual(
      paths.filter((path) => shape.test(path)),
      [],
      `${entry} must not load the shape modules`,
    );
  }
  const text =
    /\/dist\/(?:glyph-engine|shaper|raster|loader|three\/text|generated\/|pixi3d\/(?:text|generated\/shaders))/;
  for (const entry of [
    'shape.js',
    'three/shape.js',
    'three/typegpu/shape.js',
    'typegpu/shape.js',
    'pixi3d/shape.js',
    'react/shape.js',
    'vue/shape.js',
  ]) {
    const { paths } = await readJavaScriptModuleClosure([new URL(`../../dist/${entry}`, import.meta.url)]);
    assert.deepEqual(
      paths.filter((path) => text.test(path)),
      [],
      `${entry} must not load the text engine`,
    );
  }
});

test('each shape entry loads one shader language', async () => {
  const modules = async (entry) => readJavaScriptModuleClosure([new URL(`../../dist/${entry}`, import.meta.url)]);
  for (const entry of ['three/shape.js', 'react/shape.js', 'vue/shape.js']) {
    for (const specifier of (await modules(entry)).staticImports) {
      assert.doesNotMatch(specifier, /^(?:typegpu|@typegpu\/)/, `${entry} must not import ${specifier}`);
    }
  }
  const { paths, staticImports } = await modules('three/typegpu/shape.js');
  assert.ok(staticImports.has('@typegpu/three'));
  assert.deepEqual(
    paths.filter((path) => path.includes('/dist/shaders/tsl/')),
    [],
    'the TypeGPU shapes must not load the TSL shader',
  );
  for (const specifier of (await modules('typegpu/shape.js')).staticImports) {
    assert.doesNotMatch(specifier, /^(?:three|@typegpu\/three)/, `typegpu/shape.js must not import ${specifier}`);
  }
  const pixi3d = await modules('pixi3d/shape.js');
  for (const specifier of pixi3d.staticImports) {
    assert.doesNotMatch(specifier, /^(?:typegpu|@typegpu|three|react)/, `pixi3d/shape.js must not import ${specifier}`);
  }
  assert.ok(
    pixi3d.paths.every((path) => !path.includes('/dist/shaders/')),
    'the PixiJS 3D shapes ship resolved shader strings',
  );
});

test('color fonts load only from the color entries, each with one shader language', async () => {
  const modules = async (entry) => readJavaScriptModuleClosure([new URL(`../../dist/${entry}`, import.meta.url)]);
  for (const entry of [
    'index.js',
    'core.js',
    'three.js',
    'three/typegpu.js',
    'react/index.js',
    'vue.js',
    'typegpu.js',
    'pixi3d.js',
    'three/shape.js',
    'typegpu/shape.js',
    'pixi3d/shape.js',
  ]) {
    assert.deepEqual(
      (await modules(entry)).paths.filter((path) =>
        /\/dist\/(?!shape\/)(?:.*\/)?color(?:\/|(?:-[a-z]+)*\.js$)/.test(path),
      ),
      [],
      `${entry} must not load the color modules`,
    );
  }
  for (const [entry, foreign] of [
    ['three/color.js', /^(?:typegpu|@typegpu|pixi\.js|@pixi)/],
    ['typegpu/color.js', /^(?:three|@typegpu\/three|pixi\.js|@pixi)/],
    ['pixi3d/color.js', /^(?:three|typegpu|@typegpu)/],
  ]) {
    for (const specifier of (await modules(entry)).staticImports) {
      assert.doesNotMatch(specifier, foreign, `${entry} must not import ${specifier}`);
    }
  }
});

test('only the PixiJS 3D entry loads PixiJS', async () => {
  const pixi = /^(?:pixi\.js|@pixi\/)/;
  for (const entry of [
    'index.js',
    'core.js',
    'three.js',
    'three/typegpu.js',
    'typegpu.js',
    'shaders/typegpu/index.js',
    'three/shape.js',
    'three/typegpu/shape.js',
    'typegpu/shape.js',
  ]) {
    const graph = await readJavaScriptModuleClosure([new URL(`../../dist/${entry}`, import.meta.url)]);
    for (const specifier of [...graph.staticImports, ...graph.dynamicImports]) {
      assert.doesNotMatch(specifier, pixi, `${entry} must not import ${specifier}`);
    }
    assert.ok(
      graph.paths.every((path) => !path.includes('/dist/pixi3d')),
      `${entry} must not load the PixiJS 3D integration`,
    );
  }
  const integration = await readJavaScriptModuleClosure([new URL('../../dist/pixi3d.js', import.meta.url)]);
  assert.ok(integration.staticImports.has('@pixi/3d'));
  assert.ok(integration.staticImports.has('pixi.js'));
  for (const specifier of integration.staticImports) {
    assert.doesNotMatch(specifier, /^(?:three(?:\/|$)|typegpu(?:\/|$)|@typegpu\/|react(?:\/|$)|@pixi\/react(?:\/|$))/);
  }
  assert.ok(
    integration.paths.every((path) => !path.includes('/dist/pixi3d/react')),
    'the PixiJS 3D entry must not load its React binding',
  );
  const binding = await readJavaScriptModuleClosure([new URL('../../dist/pixi3d/react.js', import.meta.url)]);
  assert.ok(binding.staticImports.has('@pixi/react'));
  assert.ok(binding.staticImports.has('react'));
  for (const specifier of binding.staticImports) {
    assert.doesNotMatch(specifier, /^(?:three(?:\/|$)|typegpu(?:\/|$)|@typegpu\/|@react-three\/)/);
  }
});
