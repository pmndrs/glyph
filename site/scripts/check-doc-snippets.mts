/* @workflow {
  "name": "site:check-snippets",
  "summary": "Typecheck every ts/tsx fence under site/docs against the workspace @pmndrs/glyph source.",
  "requirements": "Workspace dependencies.",
  "writes": "site/.cache/doc-snippets"
} */

import { spawnSync } from 'node:child_process';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const docs = join(site, 'docs');
// One staging directory per run, so two checks at once do not delete each other's modules.
const staging = join(site, '.cache', 'doc-snippets', String(process.pid));
const ambient = join(site, 'scripts', 'snippet-ambient.d.ts');

/**
 * Hosts the site does not depend on itself: the TypeGPU, PixiJS 3D and Vue guides import them beside
 * `@pmndrs/glyph`. They resolve to the copies the package is typechecked with, so a snippet and the package source it
 * reaches see one `typegpu` and one `pixi.js`.
 */
const packageModules = resolve(site, '../packages/glyph/node_modules');
const HOST_MODULES = [
  'typegpu',
  '@typegpu/three',
  'unplugin-typegpu',
  'pixi.js',
  '@pixi/3d',
  'vue',
  '@tresjs/core',
] as const;
const hostPaths = Object.fromEntries(
  HOST_MODULES.flatMap((name) => [
    [name, [join(packageModules, name)]],
    [`${name}/*`, [join(packageModules, name, '*')]],
  ]),
);

/**
 * A documentation snippet that does not compile is a defect, not a doc. Every
 * fenced `ts`/`tsx` block under `site/docs` becomes one module and is
 * typechecked against the workspace `@pmndrs/glyph` source, so a published API
 * change breaks this check rather than the reader. Mark a fence `ts ignore` or
 * `tsx ignore` to exclude a deliberately partial example.
 */
const FENCE = /^```(tsx?)([^\n]*)\n([\s\S]*?)^```/gm;

interface Snippet {
  readonly file: string;
  readonly line: number;
  readonly module: string;
  readonly code: string;
}

async function mdxFiles(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await mdxFiles(path)));
    else if (entry.name.endsWith('.mdx')) found.push(path);
  }
  return found.sort();
}

function extract(file: string, source: string): Snippet[] {
  const snippets: Snippet[] = [];
  for (const match of source.matchAll(FENCE)) {
    const [, language = 'ts', meta = '', code = ''] = match;
    if (meta.includes('ignore')) continue;
    const line = source.slice(0, match.index).split('\n').length;
    const stem = relative(docs, file).replaceAll(/[^a-z0-9]+/gi, '-');
    snippets.push({ file, line, module: `${stem}-${line}.${language}`, code });
  }
  return snippets;
}

// Pass paths under site/docs (files or folders) to check only those; none checks everything.
const only = process.argv
  .slice(2)
  .filter((argument) => argument !== '--')
  .map((argument) => resolve(site, argument));
const files = (await mdxFiles(docs)).filter(
  (file) => only.length === 0 || only.some((path) => file === path || file.startsWith(`${path}/`)),
);
const snippets = (await Promise.all(files.map(async (file) => extract(file, await readFile(file, 'utf8'))))).flat();

if (snippets.length === 0) {
  console.info('No ts/tsx documentation snippets found under site/docs.');
  process.exit(0);
}

await rm(staging, { force: true, recursive: true });
await mkdir(staging, { recursive: true });
await Promise.all(
  snippets.map((snippet) =>
    // Every fence is an isolated example, not one shared script scope. The
    // module marker also permits top-level await in focused loading examples.
    writeFile(join(staging, snippet.module), `${snippet.code}\nexport {};\n`),
  ),
);
await writeFile(join(staging, 'ambient.d.ts'), await readFile(ambient, 'utf8'));

// Snippets are illustrative, so an unused local or parameter is not a defect;
// an unresolved import or a wrong call shape is exactly what this must catch.
const tsconfig = join(staging, 'tsconfig.json');
await writeFile(
  tsconfig,
  `${JSON.stringify(
    {
      extends: '../../../tsconfig.json',
      compilerOptions: {
        noEmit: true,
        noUnusedLocals: false,
        noUnusedParameters: false,
        // Snippets rarely import a Node builtin themselves, and without one
        // nothing pulls @types/node in for the package sources they reach.
        types: ['vite/client', 'node'],
        paths: hostPaths,
      },
      include: ['*.ts', '*.tsx'],
    },
    null,
    2,
  )}\n`,
);

const result = spawnSync('tsc', ['-p', tsconfig], { cwd: site, encoding: 'utf8', shell: true });
if (result.status === 0) {
  await rm(staging, { force: true, recursive: true });
  console.info(`Typechecked ${snippets.length} documentation snippet(s) against @pmndrs/glyph.`);
  process.exit(0);
}

// Map every diagnostic back to the MDX file and the line its fence starts on.
const byModule = new Map(snippets.map((snippet) => [snippet.module, snippet]));
for (const line of `${result.stdout ?? ''}${result.stderr ?? ''}`.trim().split('\n')) {
  const match = /^(?<module>[^\s(]+)\((?<row>\d+),(?<column>\d+)\)(?<rest>.*)$/.exec(line);
  const snippet = match?.groups === undefined ? undefined : byModule.get(match.groups['module']!.split('/').at(-1)!);
  if (snippet === undefined) {
    console.error(line);
    continue;
  }
  const row = snippet.line + Number(match!.groups!['row']);
  console.error(`${relative(site, snippet.file)}(${row},${match!.groups!['column']})${match!.groups!['rest']}`);
}
await rm(staging, { force: true, recursive: true });
process.exit(1);
