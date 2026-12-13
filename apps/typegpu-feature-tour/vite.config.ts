import { readFile } from 'node:fs/promises';
import { defineConfig, defaultClientConditions } from 'vite';
import typegpu from 'unplugin-typegpu/vite';

const assets = new URL('../feature-tour-shared/assets/', import.meta.url);
const licenses = ['inter-LICENSE.txt', 'amiri-OFL.txt', 'noto-sans-devanagari-OFL.txt'];

export default defineConfig({
  resolve: { conditions: ['source', ...defaultClientConditions] },
  plugins: [
    typegpu(),
    {
      name: 'font-licenses',
      async generateBundle() {
        const notices = await Promise.all(
          licenses.map(async (name) => `${name}\n\n${await readFile(new URL(name, assets), 'utf8')}`),
        );
        this.emitFile({ type: 'asset', fileName: 'font-notices.txt', source: notices.join('\n\n') });
      },
    },
  ],
  build: { target: 'es2022' },
});
