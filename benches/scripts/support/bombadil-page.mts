import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview, type PreviewServer } from 'vite';

import type { PageState } from '../../src/bombadil/contract.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

/** Builds the page once, so a run is not disturbed by a source file another task edits. */
export async function buildBombadilPage(directory: string): Promise<void> {
  await build({
    root,
    logLevel: 'warn',
    build: {
      outDir: directory,
      emptyOutDir: true,
      chunkSizeWarningLimit: 100_000,
      rolldownOptions: { input: join(root, 'bombadil.html') },
    },
  });
}

export interface ServedPage {
  readonly origin: string;
  /** Starts a new log file; every frame the page draws from now on is one line of it. */
  startLog(path: string): Promise<void>;
  /** The state after the last finished frame since `startLog`. */
  lastState(): PageState | undefined;
  close(): Promise<void>;
}

export async function serveBombadilPage(directory: string): Promise<ServedPage> {
  let log: string | undefined;
  let state: PageState | undefined;
  let writing: Promise<void> = Promise.resolve();
  const server: PreviewServer = await preview({
    root,
    logLevel: 'warn',
    build: { outDir: directory },
    preview: { host: '127.0.0.1', port: 0 },
    plugins: [
      {
        name: 'bombadil-log',
        configurePreviewServer(previewServer) {
          previewServer.middlewares.use('/__bombadil', (request, response) => {
            const chunks: Buffer[] = [];
            request.on('data', (chunk: Buffer) => chunks.push(chunk));
            request.on('end', () => {
              const body = Buffer.concat(chunks).toString('utf8');
              const path = log;
              if (request.url === '/state') state = JSON.parse(body) as PageState;
              else if (path !== undefined) writing = writing.then(() => appendFile(path, `${body}\n`));
              response.statusCode = 204;
              response.end();
            });
          });
        },
      },
    ],
  });
  const address = server.httpServer.address();
  if (address === null || typeof address === 'string') throw new Error('the page server has no TCP address');
  return {
    origin: `http://127.0.0.1:${String(address.port)}`,
    async startLog(path) {
      await writing;
      log = path;
      state = undefined;
      await writeFile(path, '');
    },
    lastState: () => state,
    async close() {
      await writing;
      await new Promise<void>((resolve) => server.httpServer.close(() => resolve()));
    },
  };
}
