// Shared by dump-shaders.mjs and browser-check.mjs: argument parsing, a static
// server with an import map for the project's three, and a headless Chrome.

import { createServer } from 'node:http';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function parseArguments(defaults, usage) {
  const options = { ...defaults };
  let entry = null;
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (!arg.startsWith('--')) entry = arg;
    else if (typeof defaults[arg.slice(2)] === 'boolean') options[arg.slice(2)] = true;
    else options[arg.slice(2)] = argv[++index];
  }
  if (!entry || !['webgpu', 'webgl', 'both'].includes(options.backend)) {
    console.error(`usage: ${usage}`);
    process.exit(2);
  }
  options.entry = resolve(entry);
  options.projectDir = resolve(options.dir);
  options.backends = options.backend === 'both' ? ['webgpu', 'webgl'] : [options.backend];
  return options;
}

function findUp(start, relative) {
  for (let dir = start; ; dir = dirname(dir)) {
    const candidate = join(dir, relative);
    if (existsSync(candidate)) return candidate;
    if (dirname(dir) === dir) return null;
  }
}

export function findThree(projectDir) {
  const root = findUp(projectDir, join('node_modules', 'three'));
  if (!root) {
    console.error(`no node_modules/three found above ${projectDir}`);
    process.exit(2);
  }
  return { root, version: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version };
}

async function loadPlaywright(projectDir, explicit) {
  const candidates = [];
  if (explicit) candidates.push(resolve(explicit));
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
  '.ts': 'text/javascript',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
};

const pageHtml = (size) => `<!doctype html><meta charset="utf-8">
<canvas id="c" width="${size}" height="${size}" style="width:${size}px;height:${size}px"></canvas>
<canvas id="reference" width="${size}" height="${size}" style="width:${size}px;height:${size}px"></canvas>
<script type="importmap">{"imports":{
"three":"/three/build/three.module.js",
"three/webgpu":"/three/build/three.webgpu.js",
"three/tsl":"/three/build/three.tsl.js",
"three/addons/":"/three/examples/jsm/",
"three/examples/jsm/":"/three/examples/jsm/"}}</script>`;

// Specifiers resolve as a bundler resolves them: 'three' is the classic build with WebGLRenderer, 'three/webgpu'
// the node build; both share three.core.js, so core classes are the same objects.
// Serves "/" (a canvas and the import map), "/three/**" (the project's three)
// and "/entry/**" (the entry's directory; .ts files have their types stripped).
export async function serve({ threeRoot, entryDir, size = 64 }) {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (path === '/') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(pageHtml(size));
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
    let body = readFileSync(file);
    if (extname(file) === '.ts') {
      if (typeof stripTypeScriptTypes !== 'function') {
        response.writeHead(500);
        response.end('this Node cannot strip TypeScript types; pass a JavaScript entry');
        return;
      }
      body = stripTypeScriptTypes(body.toString('utf8'));
    }
    response.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream' });
    response.end(body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

// Headless, never a visible window. Uses the installed Chrome; does not download a browser.
export async function launchChrome({ projectDir, playwright, chrome }) {
  const chromium = await loadPlaywright(projectDir, playwright);
  return chromium.launch({
    headless: true,
    ...(chrome ? { executablePath: chrome } : { channel: 'chrome' }),
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=default'],
  });
}

// Opens a fresh page and records console errors and uncaught exceptions.
export async function openPage(browser, origin) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const problems = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(String(error)));
  await page.goto(origin);
  return { page, problems, close: () => context.close() };
}
