import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { createServer, request as ask } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

// A build of the site and a relay of its own, for a proof that nobody else's saving can disturb: the site is built
// once into .relay/site, served from a port the system picks, and a second relay (4873) is told that origin.
const root = fileURLToPath(new URL('..', import.meta.url));
const site = join(root, '../docs');
const out = join(root, '.relay/site');
const port = 4873;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.glb': 'model/gltf-binary',
};
const HOME = '/docs';
const RELAYED = /^\/(?:glyph\/(?:mcp|ws|s)|relay)(?:\/|$|\?)/u;

export async function own(build = true): Promise<{ readonly base: string; stop(): void }> {
  if (build)
    execFileSync(
      join(site, 'node_modules/.bin/vite'),
      ['build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'],
      {
        cwd: site,
        stdio: 'inherit',
      },
    );
  const server = createServer((request, response) => {
    if (RELAYED.test(request.url!)) {
      const onward = ask(
        { host: '127.0.0.1', port, path: request.url, method: request.method, headers: request.headers },
        (answered) => {
          response.writeHead(answered.statusCode!, answered.headers);
          answered.pipe(response);
        },
      );
      onward.on('error', () => response.writeHead(502).end());
      return void request.pipe(onward);
    }
    const { pathname } = new URL(request.url!, 'http://x');
    if (!pathname.startsWith(`${HOME}/`)) return void response.writeHead(302, { location: `${HOME}/` }).end();
    const path = join(out, normalize(decodeURIComponent(pathname.slice(HOME.length))));
    const file = extname(path) !== '' && path.startsWith(out) ? path : join(out, 'index.html');
    if (statSync(file, { throwIfNoEntry: false })?.isFile() !== true) return void response.writeHead(404).end();
    response
      .writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'cache-control': 'no-store',
      })
      .end(readFileSync(file));
  });
  server.on('upgrade', (request, socket, head) => {
    const onward = connect(port, '127.0.0.1', () => {
      const lines = request.rawHeaders.reduce((all, one, at) => all + (at % 2 === 0 ? `${one}: ` : `${one}\r\n`), '');
      onward.write(`${request.method} ${request.url} HTTP/1.1\r\n${lines}\r\n`);
      onward.write(head);
      onward.pipe(socket).pipe(onward);
    });
    onward.on('error', () => socket.destroy());
    socket.on('error', () => onward.destroy());
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}${HOME}`;
  const env = { ...process.env, PORT: String(port) };
  const script = join(root, 'scripts/relay.mts');
  execFileSync(process.execPath, [script, 'stop'], { env });
  execFileSync(process.execPath, [script, 'start'], { env: { ...env, SITES: JSON.stringify({ glyph: [base] }) } });
  return {
    base,
    stop() {
      execFileSync(process.execPath, [script, 'stop'], { env });
      server.close();
      server.closeAllConnections();
    },
  };
}
