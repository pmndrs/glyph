import babel from '@rolldown/plugin-babel';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { readFile } from 'node:fs/promises';
import { defineConfig, defaultClientConditions } from 'vite';

export default defineConfig({
  resolve: { conditions: ['source', ...defaultClientConditions] },
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    {
      name: 'font-license',
      async generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'font-notices.txt',
          source: await readFile(new URL('./assets/Inter-LICENSE.txt', import.meta.url), 'utf8'),
        });
      },
    },
  ],
  build: { target: 'es2022' },
});
