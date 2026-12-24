/* @workflow {
  "name": "glyph:mutate",
  "summary": "Mutation-test Glyph source modules against chosen node:test files: -- src/<module>.ts... tests/<file>.test.mjs... [fallow flags].",
  "requirements": "Built Glyph distribution and workspace dependencies. Each mutant reruns the chosen tests, so leave slow files out. Add --kill-matrix for per-test redundancy evidence.",
  "writes": "A temporary directory, removed on exit. --output-file <path> keeps the report."
} */

// The tests import `dist`, and fallow finds a module's tests only through imports of its source. So the run happens in a
// throwaway view of the workspace: `packages/glyph` copied with its test imports rewritten to `src`, the rest linked or copied.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, glob, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const workspaceRoot = join(packageRoot, '../..');
const copied = ['src', 'tests', 'dist', 'scripts', 'bin'];

const modules: string[] = [];
const tests: string[] = [];
const flags: string[] = [];
for (const argument of process.argv.slice(2)) {
  if (argument === '--') continue;
  if (argument.startsWith('src/')) modules.push(argument);
  else if (argument.startsWith('tests/')) tests.push(argument);
  else flags.push(argument);
}
if (modules.length === 0 || tests.length === 0) {
  throw new Error('Name at least one src/ module and one tests/ file');
}
for (const path of [...modules, ...tests]) {
  if (!existsSync(join(packageRoot, path))) throw new Error(`No such file: ${path}`);
}

/** Links the directories of `from` into `to` and copies its files, except the named entries. */
async function mirrorEntries(from: string, to: string, except: readonly string[]): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (except.includes(entry.name)) continue;
    // fallow refuses to read a config file that resolves outside its root, so files are copies.
    if (entry.isFile()) await cp(join(from, entry.name), join(to, entry.name));
    else await symlink(join(from, entry.name), join(to, entry.name));
  }
}

/** Points `dist/x.js` imports at `src/x.ts`, except for modules that only the bundler can transform. */
async function importSource(testsRoot: string): Promise<void> {
  for await (const name of glob('**/*.mjs', { cwd: testsRoot })) {
    const file = join(testsRoot, name);
    const source = await readFile(file, 'utf8');
    const rewritten: string[] = [];
    let end = 0;
    for (const match of source.matchAll(/(?<=(?:\.\.\/)+)dist\/([\w\-/.]+?)\.js(?=['"?`])/g)) {
      const target = join(packageRoot, 'src', `${match[1]}.ts`);
      if (!existsSync(target) || (await readFile(target, 'utf8')).includes("'use gpu'")) continue;
      rewritten.push(source.slice(end, match.index), `src/${match[1]}.ts`);
      end = match.index + match[0].length;
    }
    if (end > 0) await writeFile(file, rewritten.join('') + source.slice(end));
  }
}

async function run(command: string, arguments_: readonly string[], cwd: string, env: NodeJS.ProcessEnv) {
  return new Promise<number>((resolve, reject) => {
    const child = spawn(command, arguments_, { cwd, env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('close', (code) => resolve(code ?? 1));
  });
}

// fallow compares real paths, and macOS reaches its temporary directory through a link.
const view = await realpath(await mkdtemp(join(tmpdir(), 'pmndrs-glyph-mutate-')));
// The interrupt reaches fallow too; staying alive lets `finally` remove the view.
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {});
try {
  await mirrorEntries(workspaceRoot, view, ['packages', '.git', '.claude', '.fallowrc.jsonc']);
  await mirrorEntries(join(workspaceRoot, 'packages'), join(view, 'packages'), ['glyph']);
  const copy = join(view, 'packages/glyph');
  await mirrorEntries(packageRoot, copy, [...copied, 'package.json']);
  for (const name of copied) await cp(join(packageRoot, name), join(copy, name), { recursive: true });
  await importSource(join(copy, 'tests'));

  const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  // fallow reads the node:test file list from a literal `node --test` script.
  manifest.scripts.test = `node --test ${tests.join(' ')}`;
  await writeFile(join(copy, 'package.json'), JSON.stringify(manifest, null, 2));
  await writeFile(join(copy, '.fallowrc.jsonc'), '{ "mutation": { "runner": "node-test" } }\n');

  const hook = pathToFileURL(join(copy, 'scripts/support/source-hooks.mjs')).href;
  process.exitCode = await run(
    process.execPath,
    [
      join(workspaceRoot, 'node_modules/fallow/bin/fallow'),
      'mutation',
      ...modules,
      '--allow-dirty',
      ...(flags.includes('--concurrency') ? [] : ['--concurrency', '3']),
      ...flags,
    ],
    copy,
    {
      ...process.env,
      DO_NOT_TRACK: '1',
      FALLOW_TELEMETRY_DISABLED: '1',
      NODE_OPTIONS: `--disable-warning=ExperimentalWarning --import=${hook}`,
    },
  );
} finally {
  await rm(view, { recursive: true, force: true });
}
