/**
 * Compares two builds of the VM or of the renderer: `node compare.mts <base> <candidate> [labs arguments]`, each a name
 * that `build.mts` or `build-renderer.mts` gave.
 * Labs alternates the two in fresh processes, so what else the machine does falls on both.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [base, candidate, ...rest] = process.argv.slice(2);
if (base === undefined || candidate === undefined) throw new Error('name the base and the candidate');
const here = dirname(fileURLToPath(import.meta.url));
const cache = join(here, '../.cache/labs-engine');
const pair = mkdtempSync(join(cache, 'pair-'));
const turn = join(cache, 'measuring');
process.on('exit', () => rmSync(pair, { recursive: true, force: true }));

const [against, measured] = [
  ['base', base],
  ['candidate', candidate],
].map(([side, name]) => tree(side!, name!));
const labs = join(here, '../node_modules/.bin/labs');
await takeTurn();
const { status } = spawnSync(labs, [...rest, '--against', against!, '--candidate', measured!], {
  cwd: here,
  stdio: ['ignore', 'inherit', 'inherit'],
});
rmSync(turn);
process.exitCode = status ?? 1;

/** Two comparisons at once would time each other, so the second waits. A turn of a process that is gone counts for nothing. */
async function takeTurn(): Promise<void> {
  for (;;) {
    try {
      writeFileSync(turn, String(process.pid), { flag: 'wx' });
      return;
    } catch {
      const holder = existsSync(turn) ? Number(readFileSync(turn, 'utf8')) : 0;
      if (holder > 0 && !alive(holder)) rmSync(turn, { force: true });
      await sleep(1_000);
    }
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Labs compares two checkouts, so each side gets a small one with these benches and its own arms. */
function tree(side: string, name: string): string {
  const arms = join(cache, `arms-${name}.json`);
  const renderer = join(cache, `renderer-${name}`);
  if (!existsSync(arms) && !existsSync(renderer)) throw new Error(`nothing was built under the name ${name}`);
  const directory = join(pair, side);
  const suite = join(directory, 'benches/labs-engine');
  mkdirSync(join(directory, 'benches/.cache/labs-engine'), { recursive: true });
  mkdirSync(suite, { recursive: true });
  for (const file of readdirSync(here)) if (file.endsWith('.ts')) cpSync(join(here, file), join(suite, file));
  // The texts name fonts by their place beside the suite.
  cpSync(join(here, '../fixtures/fonts'), join(directory, 'benches/fixtures/fonts'), { recursive: true });
  const built = join(directory, 'benches/.cache/labs-engine');
  if (existsSync(arms)) cpSync(arms, join(built, 'arms.json'));
  if (existsSync(renderer)) cpSync(renderer, join(built, 'renderer'), { recursive: true });
  writeFileSync(join(directory, 'package.json'), '{ "private": true, "type": "module" }\n');
  writeFileSync(join(directory, 'ARM'), `${name}\n`);
  const git = (...arguments_: string[]) => {
    const result = spawnSync(
      'git',
      ['-c', 'user.name=labs', '-c', 'user.email=labs@localhost', '-c', 'commit.gpgsign=false', ...arguments_],
      { cwd: directory, encoding: 'utf8' },
    );
    if (result.status !== 0) throw new Error(result.stderr);
  };
  git('init', '--quiet', '--initial-branch', name.replaceAll(/[^\w.-]/g, '-'));
  git('add', '--all');
  git('commit', '--quiet', '--message', name);
  return directory;
}
