import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createServer, request as ask, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { build } from 'vite';

// node scripts/live.mts   Builds the site again whenever a file is saved and has every open page reload where it is.
// Only the built page is served, so its address may be shared without sharing the source or this machine's files.
const root = fileURLToPath(new URL('..', import.meta.url));
const out = process.env['OUT'] ?? join(root, 'dist-live');
const port = Number(process.env['PORT'] ?? 4860);
/** Where the site sits on its host. */
const HOME = (process.env['SITE_BASE'] ?? '/docs/').replace(/\/$/u, '');
/** Where the relay for agents listens. Its addresses are passed on to it, so page and relay share one origin. */
const relay = Number(process.env['RELAY_PORT'] ?? 4871);
const RELAYED = /^\/(?:glyph\/(?:mcp|ws|s)|relay)(?:\/|$|\?)/u;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.ttf': 'font/ttf',
};
const FRESH = { 'cache-control': 'no-store, no-transform' };
/** A built file has its contents in its name, so a browser that has it never asks again. */
const KEPT = { 'cache-control': 'public, max-age=31536000, immutable, no-transform' };
/** How long saving must rest before open pages reload: they are blank for a moment each time. */
const QUIET = 4000;
const pack = promisify(gzip);
const packed = new Map<string, Promise<Buffer>>();
// A quick tunnel passes no event streams, so an open page asks and is answered when there is something new. It reloads
// only once the reader has been still for a while, and holds the last picture until the new page has drawn its own.
const RELOAD = `<script>(async()=>{
let hand=0;for(const e of ['pointerdown','wheel','keydown'])addEventListener(e,()=>{hand=Date.now()},{capture:true,passive:true});
const wait=(ms)=>new Promise(f=>setTimeout(f,ms));
let v='';for(;;){try{
const r=await fetch('/__live?v='+v,{cache:'no-store'});if(!r.ok)throw 0;const n=await r.text();
if(v&&n!==v){
for(const from=Date.now();Date.now()-hand<6000&&Date.now()-from<60000;)await wait(500);
try{sessionStorage.setItem('still',await Promise.race([window.glyphSite.still(),wait(1500).then(()=>'')]))}catch{}
return location.reload()}
v=n}catch{await wait(1000)}}})()</script>`;
const HOLD = `<script>(()=>{const s=sessionStorage.getItem('still');sessionStorage.removeItem('still');if(!s)return;
const c=document.createElement('style');c.textContent='#root{background:#0d0d0d url('+s+') center/cover}';document.head.append(c);
const o=new MutationObserver(()=>{if(document.documentElement.hasAttribute('data-ready')){o.disconnect();setTimeout(()=>c.remove(),600)}});
o.observe(document.documentElement,{attributes:true})})()</script>`;

/** Names what is built now: the page lists its files, and their names follow their contents. */
const built = (): string =>
  createHash('sha256')
    .update(readFileSync(join(out, 'index.html')))
    .digest('hex')
    .slice(0, 16);
let version = '';
let rest: ReturnType<typeof setTimeout> | undefined;
const waiting = new Set<ServerResponse>();
const answer = (): void => {
  for (const response of waiting) response.end(version);
  waiting.clear();
};

const watcher = (await build({
  root,
  base: `${HOME}/`,
  logLevel: 'warn',
  build: { outDir: out, emptyOutDir: false, watch: {} },
})) as unknown as {
  on(
    event: 'event',
    heard: (event: { code: string; duration?: number; error?: Error; result?: { close(): Promise<void> } }) => void,
  ): void;
};
watcher.on('event', (event) => {
  if (event.code === 'ERROR')
    console.log(`${new Date().toLocaleTimeString()} not built: ${event.error?.message.slice(0, 400)}`);
  if (event.code === 'BUNDLE_END') {
    console.log(`${new Date().toLocaleTimeString()} built in ${event.duration} ms`);
    clearTimeout(rest);
    rest = setTimeout(
      () => {
        const next = built();
        if (next === version) return;
        version = next;
        console.log(`${new Date().toLocaleTimeString()} pages reload`);
        answer();
      },
      version === '' ? 0 : QUIET,
    );
  }
  void event.result?.close();
});

const pass = (request: IncomingMessage, response: ServerResponse): void => {
  const onward = ask(
    { host: '127.0.0.1', port: relay, path: request.url, method: request.method, headers: request.headers },
    (answered) => {
      response.writeHead(answered.statusCode!, answered.headers);
      answered.pipe(response);
    },
  );
  // The longest a relay may hold a call is well under this, so past it the relay has stopped.
  onward.setTimeout(40_000, () => onward.destroy(new Error('no answer')));
  onward.on('error', () => {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain' });
    response.end('The relay is not running.');
  });
  request.pipe(onward);
};

const server = createServer((request, response) => {
  if (RELAYED.test(request.url!)) return pass(request, response);
  const url = new URL(request.url!, 'http://x');
  if (url.pathname === '/__live') {
    response.writeHead(200, { ...FRESH, 'content-type': 'text/plain' });
    if (url.searchParams.get('v') !== version) return void response.end(version);
    waiting.add(response);
    const over = setTimeout(() => (waiting.delete(response), response.end(version)), 25_000);
    return void response.on('close', () => (clearTimeout(over), waiting.delete(response)));
  }
  if (version === '') return void response.writeHead(503, { ...FRESH, 'retry-after': '2' }).end('Building.');
  if (url.pathname !== HOME && !url.pathname.startsWith(`${HOME}/`))
    return void response.writeHead(302, { ...FRESH, location: `${HOME}/` }).end();
  const asked = url.pathname.slice(HOME.length);
  const path = join(out, normalize(decodeURIComponent(asked)));
  const asset = extname(path) !== '' && path.startsWith(out);
  if (!asset) {
    response.writeHead(200, { ...FRESH, 'content-type': TYPES['.html'] });
    return void response.end(
      readFileSync(join(out, 'index.html'), 'utf8')
        .replace('</head>', `${HOLD}</head>`)
        .replace('</body>', `${RELOAD}</body>`),
    );
  }
  if (statSync(path, { throwIfNoEntry: false })?.isFile() !== true) return void response.writeHead(404, FRESH).end();
  const kept = asked.startsWith('/assets/') ? KEPT : FRESH;
  const head = { ...kept, 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', vary: 'accept-encoding' };
  if (kept === FRESH || !/\bgzip\b/u.test(request.headers['accept-encoding'] ?? '')) {
    response.writeHead(200, head);
    return void response.end(readFileSync(path));
  }
  const body = packed.get(path) ?? pack(readFileSync(path));
  packed.set(path, body);
  void body.then((bytes) => response.writeHead(200, { ...head, 'content-encoding': 'gzip' }).end(bytes));
});
server.on('upgrade', (request, socket, head) => {
  if (!RELAYED.test(request.url!)) return void socket.destroy();
  const onward = connect(relay, '127.0.0.1', () => {
    const lines = request.rawHeaders.reduce(
      (all, one, index) => all + (index % 2 === 0 ? `${one}: ` : `${one}\r\n`),
      '',
    );
    onward.write(`${request.method} ${request.url} HTTP/1.1\r\n${lines}\r\n`);
    onward.write(head);
    onward.pipe(socket).pipe(onward);
  });
  onward.on('error', () => socket.destroy());
  socket.on('error', () => onward.destroy());
});
server.on('clientError', (_, socket) => socket.destroy());
server.listen(port, '127.0.0.1', () => console.log(`live on http://127.0.0.1:${port}`));
