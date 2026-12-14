import babel from '@rolldown/plugin-babel';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig, defaultClientConditions } from 'vite';

import { fontLicenses } from '../feature-tour-shared/vite.ts';

export default defineConfig({
  resolve: { conditions: ['source', ...defaultClientConditions] },
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), fontLicenses()],
  build: { target: 'es2022' },
});
