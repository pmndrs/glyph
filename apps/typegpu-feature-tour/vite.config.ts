import typegpu from 'unplugin-typegpu/vite';
import { defineConfig, defaultClientConditions } from 'vite';

import { fontLicenses } from '../feature-tour-shared/vite.ts';

export default defineConfig({
  resolve: { conditions: ['source', ...defaultClientConditions] },
  plugins: [typegpu(), fontLicenses()],
  build: { target: 'es2022' },
});
