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

import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const options = { dir: '.', export: 'default', backend: 'both', out: null, playwright: null, chrome: null };
let entry = null;
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index++) {
  const arg = argv[index];
  if (arg.startsWith('--')) options[arg.slice(2)] = argv[++index];
  else entry = arg;
}
if (!entry || !['webgpu', 'webgl', 'both'].includes(options.backend)) {
  console.error(
    'usage: dump-shaders.mjs entry.js [--dir projectDir] [--export name] [--backend webgpu|webgl|both] [--out dir] [--playwright path] [--chrome path]',
  );
  process.exit(2);
}
entry = resolve(entry);
const projectDir = resolve(options.dir);

function findUp(start, relative) {
  for (let dir = start; ; dir = dirname(dir)) {
    const candidate = join(dir, relative);
    if (existsSync(candidate)) return candidate;
    if (dirname(dir) === dir) return null;
  }
}

const threeRoot = findUp(projectDir, join('node_modules', 'three'));
if (!threeRoot) {
  console.error(`no node_modules/three found above ${projectDir}`);
  process.exit(2);
}
const threeVersion = JSON.parse(readFileSync(join(threeRoot, 'package.json'), 'utf8')).version;

async function loadPlaywright() {
  const candidates = [];
  if (options.playwright) candidates.push(resolve(options.playwright));
  const require = createRequire(join(projectDir, 'noop.js'));
  for (const name of ['playwright-core', 'playwright']) {
    try {
      candidates.push(dirname(require.resolve(`${name}/package.json`)));
    } catch {}
  }
  for (const candidate of candidates) {
    const manifest = join(candidate, 'package.json');
    if (!existsSync(manifest)) continue;
    const main = JSON.parse(readFileSync(manifest, 'utf8')).main ?? 'index.js';
    const module = await import(pathToFileURL(join(candidate, main)).href);
    const chromium = module.chromium ?? module.default?.chromium;
    if (chromium) return chromium;
  }
  console.error('playwright-core was not found. Install it in the project or pass --playwright <package directory>.');
  process.exit(2);
}

const mime = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
};
const entryDir = dirname(entry);
const page = `<!doctype html><meta charset="utf-8"><canvas id="c" width="64" height="64"></canvas>
<script type="importmap">{"imports":{
"three":"/three/build/three.webgpu.js",
"three/webgpu":"/three/build/three.webgpu.js",
"three/tsl":"/three/build/three.tsl.js",
"three/addons/":"/three/examples/jsm/",
"three/examples/jsm/":"/three/examples/jsm/"}}</script>`;

const server = createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  if (path === '/') {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(page);
    return;
  }
  if (path === '/favicon.ico') {
    response.writeHead(204);
    response.end();
    return;
  }
  const [root, prefix] = path.startsWith('/three/') ? [threeRoot, '/three/'] : [entryDir, '/entry/'];
  const file = normalize(join(root, path.slice(prefix.length)));
  if (!path.startsWith(prefix) || !file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404);
    response.end('not found');
    return;
  }
  response.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream' });
  response.end(readFileSync(file));
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;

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

const chromium = await loadPlaywright();
const browser = await chromium.launch({
  headless: true,
  ...(options.chrome ? { executablePath: options.chrome } : { channel: 'chrome' }),
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=default'],
});

let failed = false;
try {
  const backends = options.backend === 'both' ? ['webgpu', 'webgl'] : [options.backend];
  console.log(`three ${threeVersion}  entry ${entry}  export ${options.export}`);
  for (const requested of backends) {
    const context = await browser.newContext();
    const tab = await context.newPage();
    const problems = [];
    tab.on('console', (message) => {
      if (message.type() === 'error') problems.push(message.text());
    });
    tab.on('pageerror', (error) => problems.push(String(error)));
    await tab.goto(origin);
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
    await context.close();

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
