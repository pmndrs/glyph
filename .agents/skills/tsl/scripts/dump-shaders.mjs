#!/usr/bin/env node
// Build a TSL material or compute node in headless Chrome and write the WGSL
// (WebGPU backend) and GLSL (WebGL 2 fallback) that three generated for it.
//
//   node dump-shaders.mjs entry.js [--dir projectDir] [--export name]
//        [--backend webgpu|webgl|both] [--out outDir]
//        [--playwright path/to/playwright-core] [--chrome path/to/chrome]
//
// entry.js is a browser ES module that imports from 'three/webgpu', 'three/tsl'
// or 'three/addons/...'. Its export (default, or the one named by --export) is
// a material, a compute node, an Object3D with a material, or a function
// ({ THREE, renderer }) => one of those (it may be async).
//
// The script fails (exit code 1) when the requested backend was not the one
// that ran, or when the build logged an error. It needs playwright-core (or
// playwright) and a Chrome with WebGPU; it does not download a browser.

import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { findThree, launchChrome, openPage, parseArguments, serve } from './lib/harness.mjs';

const options = parseArguments(
  { dir: '.', export: 'default', backend: 'both', out: null, playwright: null, chrome: null },
  'dump-shaders.mjs entry.js [--dir projectDir] [--export name] [--backend webgpu|webgl|both] [--out dir] [--playwright path] [--chrome path]',
);
const { entry } = options;
const three = findThree(options.projectDir);
const server = await serve({ threeRoot: three.root, entryDir: dirname(entry) });

// Runs in the page. Returns the shader text and the backend that really ran.
async function build({ entryUrl, exportName, forceWebGL }) {
  const THREE = await import('three/webgpu');
  const renderer = new THREE.WebGPURenderer({ canvas: document.getElementById('c'), forceWebGL });
  await renderer.init();
  const backend = renderer.backend.isWebGPUBackend === true ? 'webgpu' : 'webgl';

  const module = await import(entryUrl);
  if (!(exportName in module))
    throw new Error(`entry has no export "${exportName}" (found: ${Object.keys(module).join(', ')})`);
  let subject = module[exportName];
  if (typeof subject === 'function' && subject.isNode !== true) subject = await subject({ THREE, renderer });

  if (subject?.isComputeNode === true) {
    renderer.compute(subject);
    // Not a public API: the node builder state is the only place the compute source is kept.
    const state = renderer._nodes.getForCompute(subject);
    return { backend, shaders: { compute: state.computeShader } };
  }

  let object = subject;
  if (subject?.isMaterial === true) object = new THREE.Mesh(new THREE.BoxGeometry(), subject);
  if (object?.isObject3D !== true || object.material === undefined) {
    throw new Error('the export must be a material, a compute node, or an Object3D with a material');
  }
  const scene = new THREE.Scene();
  scene.add(object);
  scene.add(new THREE.DirectionalLight());
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 10);
  camera.position.z = 3;
  const { vertexShader, fragmentShader } = await renderer.debug.getShaderAsync(scene, camera, object);
  renderer.render(scene, camera);
  return { backend, shaders: { vertex: vertexShader, fragment: fragmentShader } };
}

const browser = await launchChrome(options);

let failed = false;
try {
  console.log(`three ${three.version}  entry ${entry}  export ${options.export}`);
  for (const requested of options.backends) {
    const { page: tab, problems, close } = await openPage(browser, server.origin);
    let result = null;
    try {
      result = await tab.evaluate(build, {
        entryUrl: `/entry/${basename(entry)}`,
        exportName: options.export,
        forceWebGL: requested === 'webgl',
      });
      // Pipeline validation errors are reported asynchronously through the console.
      await tab.evaluate(() => new Promise((done) => setTimeout(done, 250)));
    } catch (error) {
      problems.push(String(error.message ?? error).split('\n')[0]);
    }
    await close();

    if (result && result.backend !== requested) {
      problems.push(`requested the ${requested} backend but ${result.backend} ran (silent fallback)`);
    }
    if (result) {
      const extension = result.backend === 'webgpu' ? 'wgsl' : 'glsl';
      for (const [stage, code] of Object.entries(result.shaders)) {
        const lines = code.split('\n').length;
        if (options.out) {
          mkdirSync(resolve(options.out), { recursive: true });
          const name = `${basename(entry, extname(entry))}.${result.backend}.${stage}.${extension}`;
          writeFileSync(join(resolve(options.out), name), code);
          console.log(`${requested}: wrote ${join(resolve(options.out), name)} (${lines} lines)`);
        } else {
          console.log(`\n===== ${result.backend} ${stage} (${lines} lines) =====\n${code}`);
        }
      }
    }
    for (const problem of problems) console.log(`${requested}: ERROR ${problem}`);
    if (problems.length) failed = true;
  }
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
