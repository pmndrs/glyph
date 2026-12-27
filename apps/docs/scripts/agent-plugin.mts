import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

import { hasLivePages } from './live-pages.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

/**
 * Adds to every build what an agent can read with no page open (scripts/agent.mts). It is made afresh each time, in
 * a process of its own, so a saved exhibit is in it; and the files it is made from are watched.
 */
export function agentFiles(): Plugin {
  let base = '/';
  return {
    name: 'glyph-agent-files',
    configResolved(config) {
      base = config.base;
    },
    buildStart() {
      for (const name of readdirSync(join(root, 'src/islands'))) this.addWatchFile(join(root, 'src/islands', name));
      for (const name of [
        'src/samples.json',
        'knowledge/pages.json',
        'knowledge/pictures.json',
        'knowledge/micro-pictures.json',
        'src/agent/tools.ts',
        'src/agent/hand.ts',
        'scripts/agent.mts',
        'scripts/connect-page.mts',
        'src/wordmark.ts',
        'scripts/knowledge.mts',
      ])
        this.addWatchFile(join(root, name));
    },
    generateBundle() {
      const made = JSON.parse(
        execFileSync(join(root, 'node_modules/.bin/tsx'), [join(root, 'scripts/agent.mts')], {
          cwd: root,
          env: { ...process.env, SITE_HOME: base.replace(/\/$/u, ''), VITE_LIVE: String(hasLivePages) },
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
        }),
      ) as Record<string, string>;
      for (const [fileName, source] of Object.entries(made)) this.emitFile({ type: 'asset', fileName, source });
      // The phone page is not one of the bundler's, so its font has a name of its own.
      this.emitFile({
        type: 'asset',
        fileName: 'agent/text.ttf',
        source: readFileSync(join(root, 'assets/page-text.ttf')),
      });
    },
  };
}
