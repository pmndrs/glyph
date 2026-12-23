/**
 * Bundles the scenes of `renderer/entry.ts` against the Glyph of one worktree, which has to be built and installed:
 * `node build-renderer.mts <worktree> [name]`. See README.md.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import typegpu from 'unplugin-typegpu/vite';
import { build, defaultClientConditions } from 'vite';

const [worktree, given] = process.argv.slice(2);
if (worktree === undefined) throw new Error('name a worktree');
const tree = resolve(worktree);
const revision = execFileSync('git', ['describe', '--always', '--dirty', '--exclude', '*'], { cwd: tree })
  .toString()
  .trim();
const name = given ?? revision;
const here = dirname(fileURLToPath(import.meta.url));
const cache = join(here, '../.cache/labs-engine');
const output = join(cache, `renderer-${name}`);

await build({
  root: here,
  configFile: false,
  base: './',
  logLevel: 'warn',
  resolve: { conditions: ['source', ...defaultClientConditions] },
  plugins: [
    {
      name: 'packages-of-the-worktree',
      enforce: 'pre',
      resolveId(id, importer) {
        if (id.startsWith('worktree:')) return join(tree, id.slice('worktree:'.length));
        // Everything the scenes import by name comes from the worktree, Three and TypeGPU included.
        const named = !['.', '/', '\0'].some((start) => id.startsWith(start)) && importer?.startsWith(here) === true;
        return named ? this.resolve(id, join(tree, 'benches/src/main.tsx'), { skipSelf: true }) : undefined;
      },
    },
    typegpu(),
  ],
  build: {
    target: 'es2022',
    outDir: output,
    emptyOutDir: true,
    assetsInlineLimit: 0,
    minify: false,
    rollupOptions: {
      input: join(here, 'renderer/entry.ts'),
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'renderer.js' },
    },
  },
});
writeFileSync(join(output, 'revision.txt'), `${revision}\n`);
rmSync(join(cache, 'renderer'), { recursive: true, force: true });
cpSync(output, join(cache, 'renderer'), { recursive: true });
process.stdout.write(`${name}: ${output}\n`);
