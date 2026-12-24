import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';

import { agentFiles } from './scripts/agent-plugin.mjs';
import { bakeWorker } from './scripts/bake-worker.mjs';
import { livePages } from './scripts/live-pages.mjs';

export default defineConfig({
  // Where the site sits on its host. SITE_BASE moves it, to `/` for one with a host of its own.
  base: process.env['SITE_BASE'] ?? '/docs/',
  // The library's own source, with one copy of what this app upgrades.
  resolve: {
    conditions: ['source', ...defaultClientConditions],
    dedupe: ['three', 'react', 'react-dom', '@react-three/fiber'],
  },
  // What an agent reads with no page open is made with every build.
  plugins: [react(), agentFiles(), livePages(), bakeWorker()],
  // The baker sends for each format on its own, so its worker is a module with parts.
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      // The phone page is written by the plugin above, so its script keeps one name.
      input: { index: 'index.html', connect: 'src/connect.ts' },
      output: { entryFileNames: ({ name }) => (name === 'connect' ? 'agent/connect.js' : 'assets/[name]-[hash].js') },
    },
  },
  server: { port: 5190 },
});
