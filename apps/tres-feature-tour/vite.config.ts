import templateCompilerOptions from '@tresjs/core/template-compiler-options';
import vue from '@vitejs/plugin-vue';
import { defineConfig, defaultClientConditions } from 'vite';

import { fontLicenses } from '../feature-tour-shared/vite.ts';

export default defineConfig({
  resolve: { conditions: ['source', ...defaultClientConditions] },
  // Tres tags are custom elements for the SFC compiler; otherwise Vue tries to resolve them as components.
  plugins: [vue(templateCompilerOptions), fontLicenses()],
  build: { target: 'es2022' },
});
