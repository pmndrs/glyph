#!/usr/bin/env node
// Run a check module against a real WebGPURenderer in headless Chrome, on the
// WebGPU backend, the WebGL 2 fallback, or both, and fail on anything three
// reported.
//
//   node browser-check.mjs check.js [--dir projectDir] [--backend webgpu|webgl|both]
//        [--size 64] [--allow-warnings] [--playwright path/to/playwright-core] [--chrome path/to/chrome]
//
// check.js (or .ts, types are stripped) is a browser ES module that imports
// from 'three/webgpu', 'three/tsl', 'three/addons/...' and relative files. Its
// default export is called once per backend:
//
//   export default async ({ THREE, renderer, canvas, backend, readPixels, referenceCanvas }) => {
//     renderer.render(scene, camera);
//     const { centre } = readPixels({ centre: [32, 32] }); // canvas RGBA, top-left origin; call right after render
//     return { ok: centre[0] > 200, centre };             // `ok: false` fails the run
//   };
//
// `renderer` is initialised and its backend already asserted. For a comparison
// with the classic renderer, import { WebGLRenderer } from 'three', draw into
// `referenceCanvas` and read it with readPixels(points, referenceCanvas). The run fails
// (exit code 1) when: the backend that ran is not the one requested, three
// logged an error or a warning, renderer.onError or onDeviceLost fired, the
// module threw, or it returned { ok: false }. The result is printed as JSON.

import { basename, dirname } from 'node:path';
import { findThree, launchChrome, openPage, parseArguments, serve } from './lib/harness.mjs';

const options = parseArguments(
  { dir: '.', backend: 'both', size: '64', 'allow-warnings': false, playwright: null, chrome: null },
  'browser-check.mjs check.js [--dir projectDir] [--backend webgpu|webgl|both] [--size 64] [--allow-warnings] [--playwright path] [--chrome path]',
);
const three = findThree(options.projectDir);
const size = Number(options.size);
const server = await serve({ threeRoot: three.root, entryDir: dirname(options.entry), size });

// Runs in the page.
async function run({ entryUrl, requested, allowWarnings }) {
  const THREE = await import('three/webgpu');
  const problems = [];
  // three reports shader, pipeline and TSL problems through this wrapper instead of throwing.
  THREE.setConsoleFunction((type, message, ...params) => {
    const text = `${message} ${params.map(String).join(' ')}`.trim();
    if (type === 'error' || (type === 'warn' && !allowWarnings)) problems.push(`${type}: ${text}`);
    console[type === 'error' ? 'info' : type](text);
  });

  const canvas = document.getElementById('c');
  const renderer = new THREE.WebGPURenderer({ canvas, forceWebGL: requested === 'webgl' });
  const defaultLost = renderer.onDeviceLost;
  renderer.onDeviceLost = (info) => {
    problems.push(`device lost: ${info.message}`);
    defaultLost.call(renderer, info);
  };
  renderer.onError = (info) => problems.push(`uncaptured: ${info?.message ?? info}`);
  await renderer.init();
  const backend = renderer.backend.isWebGPUBackend === true ? 'webgpu' : 'webgl';
  if (backend !== requested) problems.push(`requested the ${requested} backend but ${backend} ran (silent fallback)`);

  const copy = document.createElement('canvas');
  const context = copy.getContext('2d', { willReadFrequently: true });
  const readPixels = (points, source = canvas) => {
    copy.width = source.width;
    copy.height = source.height;
    context.clearRect(0, 0, copy.width, copy.height);
    context.drawImage(source, 0, 0);
    const out = {};
    for (const [name, [x, y]] of Object.entries(points)) out[name] = Array.from(context.getImageData(x, y, 1, 1).data);
    return out;
  };

  let result = null;
  try {
    const module = await import(entryUrl);
    if (typeof module.default !== 'function') throw new Error('the check module needs a default export function');
    const referenceCanvas = document.getElementById('reference');
    result = (await module.default({ THREE, renderer, canvas, backend, readPixels, referenceCanvas })) ?? null;
  } catch (error) {
    problems.push(`threw: ${error?.message ?? error}`);
  }

  // Validation results arrive after the work was submitted.
  if (renderer.backend.device) await renderer.backend.device.queue.onSubmittedWorkDone();
  await new Promise((done) => setTimeout(done, 100));
  return { revision: THREE.REVISION, backend, problems, result };
}

const browser = await launchChrome(options);
let failed = false;
try {
  for (const requested of options.backends) {
    const { page, problems, close } = await openPage(browser, server.origin);
    let report = { backend: null, problems: [], result: null };
    try {
      report = await page.evaluate(run, {
        entryUrl: `/entry/${basename(options.entry)}`,
        requested,
        allowWarnings: options['allow-warnings'],
      });
    } catch (error) {
      problems.push(String(error.message ?? error).split('\n')[0]);
    }
    await close();
    const all = [...new Set([...report.problems, ...problems])];
    if (report.result && report.result.ok === false) all.push('the check returned { ok: false }');
    const pass = all.length === 0;
    if (!pass) failed = true;
    console.log(
      JSON.stringify(
        { three: three.version, requested, backend: report.backend, pass, problems: all, result: report.result },
        null,
        2,
      ),
    );
  }
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
