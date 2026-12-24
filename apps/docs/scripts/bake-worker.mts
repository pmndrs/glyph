import type { Plugin } from 'vite';

const ENTRY = "new URL('../dist/runtime-bake-worker.js', import.meta.url)";

/**
 * Has the font baker's worker bundled. The library names it by an address of its own, which a bundler takes for a
 * single file to copy, and the parts that file loads would be left behind.
 */
export function bakeWorker(): Plugin {
  return {
    name: 'glyph-bake-worker',
    enforce: 'pre',
    transform: {
      filter: { id: /\/packages\/glyph\/src\/runtime-bake\.ts$/u },
      handler(code) {
        if (!code.includes(ENTRY)) this.error('runtime-bake.ts no longer names its worker this way');
        return {
          code: `import worker from './runtime-bake-worker.ts?worker&url';\n${code.replace(ENTRY, 'new URL(worker, import.meta.url)')}`,
          map: null,
        };
      },
    },
  };
}
