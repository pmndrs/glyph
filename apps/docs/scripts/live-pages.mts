import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

/** Pages that run on their own beside this site: each folder here is served under /live/<island>/. */
const FOLDERS = { micro: process.env['MICRO_DEMOS'] } as const;
const found = Object.entries(FOLDERS).filter(([, from]) => from !== undefined && existsSync(join(from, 'index.html')));
export const hasLivePages = found.length > 0;

/**
 * Includes the built demos and their exhibits only when the demo folder is available.
 */
export function livePages(): Plugin {
  return {
    name: 'glyph-live-pages',
    config: () => ({ define: { __GLYPH_LIVE__: JSON.stringify(hasLivePages) } }),
    generateBundle() {
      for (const [island, from] of found)
        for (const name of readdirSync(from!, { recursive: true, encoding: 'utf8' })) {
          const path = join(from!, name);
          if (statSync(path).isFile())
            this.emitFile({ type: 'asset', fileName: `live/${island}/${name}`, source: readFileSync(path) });
        }
    },
  };
}
