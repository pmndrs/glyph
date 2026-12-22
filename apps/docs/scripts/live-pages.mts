import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

/** Pages that run on their own beside this site: each folder here is served under /live/<island>/. */
const FOLDERS = { micro: process.env['MICRO_DEMOS'] } as const;

/**
 * Carries the built demos of what cannot run on this page into every build. Without the folder named the site is
 * whole, and only the links to them are left out.
 */
export function livePages(): Plugin {
  const found = Object.entries(FOLDERS).filter(
    ([, from]) => from !== undefined && existsSync(join(from, 'index.html')),
  );
  return {
    name: 'glyph-live-pages',
    config: () => ({ define: { 'import.meta.env.VITE_LIVE': JSON.stringify(String(found.length > 0)) } }),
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
