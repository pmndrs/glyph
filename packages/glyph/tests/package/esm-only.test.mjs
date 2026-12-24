import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import * as glyph from '@pmndrs/glyph';

import { assertBundlerFindsWorkers } from '../support/bundled-workers.mjs';
import { readJavaScriptModuleClosure } from '../support/javascript-module-closure.mjs';

const manifestUrl = new URL('../../package.json', import.meta.url);
const graphOf = (...entries) =>
  readJavaScriptModuleClosure(entries.map((entry) => new URL(`../../dist/${entry}`, import.meta.url)));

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
          './zstd-decoder.wasm',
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
});

test('runtime baking is loaded on demand and keeps Node-only code out of the browser', async () => {
  const initialGraph = await graphOf('index.js', 'loader.js');
  assert.ok(
    [...initialGraph.dynamicImports].some((specifier) => specifier.endsWith('/runtime-bake.js')),
    'font loading must reach runtime baking through a dynamic import',
  );
  assert.deepEqual(
    initialGraph.paths.filter((path) =>
      /\/dist\/(?:runtime-bake[-.]|runtime-bakers\/|node\/|bakers\/|shaders\/|three(?:\/|\.js))|-worker|slug-shaders/.test(
        path,
      ),
    ),
    [],
    'the root loader graph must not statically reach runtime baking, Node, baker, shader or Three modules',
  );
  assert.deepEqual(
    [...initialGraph.staticImports].filter((specifier) => /^(?:node:|three(?:\/|$))/.test(specifier)),
    [],
    'the browser loader graph must not statically import Node built-ins or Three',
  );

  // Runtime bakes write version 0; compression is a Node bake option.
  const nodeOnly =
    /node:|\/dist\/node\/|font-baker\/validat|discovery|@babel\/|oxc-(?:parser|walker|resolver)|gltf-validator|ktx-parse|ajv|raster-compress/;
  const runtimeGraph = await graphOf('runtime-bake.js', 'internal/serial-worker-host.js');
  const workerGraph = await graphOf(
    'runtime-bake-worker.js',
    'runtime-bakers/msdf-worker.js',
    'runtime-bakers/slug-worker.js',
    'runtime-bakers/bitmap-worker.js',
  );
  for (const graph of [runtimeGraph, workerGraph]) {
    assert.deepEqual(
      [...graph.paths, ...graph.staticImports, ...graph.dynamicImports].filter((name) => nodeOnly.test(name)),
      [],
    );
  }
  assert.deepEqual(
    runtimeGraph.paths.filter((path) => path.endsWith('/compose-bake.js')),
    [],
    'composing an artifact belongs to the Worker',
  );
  assert.doesNotMatch(workerGraph.source, /\bimport\(/, 'Vite 6 and 7 refuse a worker that imports later');
  await assertBundlerFindsWorkers(new URL('../../dist/', import.meta.url));
  assert.ok(
    workerGraph.paths.some((path) => path.endsWith('/internal/compile-wasm-response.js')),
    'the runtime worker must load its baker Wasm through the shared loader',
  );
  const { fontBakerWasmUrl } = await import('../../dist/font-baker/wasm-url.js');
  assert.ok((await readFile(new URL(fontBakerWasmUrl))).byteLength > 0, 'the package-owned baker Wasm');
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
    const { paths } = await graphOf(entry);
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
    const { paths } = await graphOf(entry);
    assert.deepEqual(
      paths.filter((path) => text.test(path)),
      [],
      `${entry} must not load the text engine`,
    );
  }
});

test('each shape entry loads one shader language', async () => {
  for (const entry of ['three/shape.js', 'react/shape.js', 'vue/shape.js']) {
    for (const specifier of (await graphOf(entry)).staticImports) {
      assert.doesNotMatch(specifier, /^(?:typegpu|@typegpu\/)/, `${entry} must not import ${specifier}`);
    }
  }
  const { paths, staticImports } = await graphOf('three/typegpu/shape.js');
  assert.ok(staticImports.has('@typegpu/three'));
  assert.deepEqual(
    paths.filter((path) => path.includes('/dist/shaders/tsl/')),
    [],
    'the TypeGPU shapes must not load the TSL shader',
  );
  for (const specifier of (await graphOf('typegpu/shape.js')).staticImports) {
    assert.doesNotMatch(specifier, /^(?:three|@typegpu\/three)/, `typegpu/shape.js must not import ${specifier}`);
  }
  const pixi3d = await graphOf('pixi3d/shape.js');
  for (const specifier of pixi3d.staticImports) {
    assert.doesNotMatch(specifier, /^(?:typegpu|@typegpu|three|react)/, `pixi3d/shape.js must not import ${specifier}`);
  }
  assert.ok(
    pixi3d.paths.every((path) => !path.includes('/dist/shaders/')),
    'the PixiJS 3D shapes ship resolved shader strings',
  );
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
    const graph = await graphOf(entry);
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
