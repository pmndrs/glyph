// Build configuration every tour shares. A tour's `vite.config.ts` imports this file by relative path.
import { readFile } from 'node:fs/promises';
import type { Plugin } from 'vite';

const assets = new URL('./assets/', import.meta.url);
const licenses = ['inter-LICENSE.txt', 'amiri-OFL.txt', 'noto-sans-devanagari-OFL.txt'];

/** Emits `font-notices.txt`, the licenses of the three baked fonts, with a tour's build. */
export function fontLicenses(): Plugin {
  return {
    name: 'font-licenses',
    async generateBundle() {
      const notices = await Promise.all(
        licenses.map(async (name) => `${name}\n\n${await readFile(new URL(name, assets), 'utf8')}`),
      );
      this.emitFile({ type: 'asset', fileName: 'font-notices.txt', source: notices.join('\n\n') });
    },
  };
}
