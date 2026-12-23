/** Builds every arm of the engine benches, natively and as Wasm, and proves that they shape the same. See README.md. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import {
  shaperBuildEnvironment,
  shaperCargoArguments,
  shaperOptimizationArguments,
} from '../../packages/glyph/scripts/support/shaper-build.mjs';
import { reproducibleRustEnvironment } from '../../packages/glyph/scripts/support/reproducible-rust-env.mjs';
import { workloads } from './texts.ts';

const { values } = parseArgs({
  options: {
    vm: { type: 'string' },
    harfbuzz: { type: 'string' },
    flat: { type: 'string' },
    variable: { type: 'string' },
    axis: { type: 'string', default: 'wght' },
    from: { type: 'string', default: '300' },
    to: { type: 'string', default: '800' },
    name: { type: 'string' },
  },
});
if (values.vm === undefined || values.harfbuzz === undefined) {
  throw new Error('--vm names a git revision with rust/shaper-vm, and --harfbuzz a directory of HarfBuzz source');
}

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const cache = join(here, '../.cache/labs-engine');
const harness = join(here, 'harness');
const wasmOpt = join(root, 'packages/glyph/node_modules/.bin/wasm-opt');
const run = (command: string, cargoArguments: readonly string[], options: object = {}) =>
  execFileSync(command, cargoArguments, { stdio: 'inherit', ...options });

const commit = execFileSync('git', ['rev-parse', '--verify', `${values.vm}^{commit}`], { cwd: root })
  .toString()
  .trim();
const checkout = join(cache, 'vm', commit.slice(0, 12));
const crate = join(checkout, 'harness');
mkdirSync(crate, { recursive: true });
// Unpacked anew each time, with the time of now (`-m`): the revisions share their target folders, and Cargo takes sources
// older than the last build of another revision for built.
const unpacked = join(crate, 'source');
rmSync(unpacked, { recursive: true, force: true });
mkdirSync(unpacked);
const archive = execFileSync(
  'git',
  ['archive', commit, 'packages/glyph/rust/shaper-vm', 'packages/glyph/scripts/support', 'vendor/harfrust'],
  { cwd: root, maxBuffer: 1 << 30 },
);
run('tar', ['-x', '-m', '-C', unpacked], { input: archive, stdio: ['pipe', 'inherit', 'inherit'] });
for (const file of ['Cargo.toml', 'Cargo.lock']) copyFileSync(join(harness, file), join(crate, file));
cpSync(join(harness, 'src'), join(crate, 'src'), { recursive: true });

const shapers: Record<string, { native: string; wasm: string }> = {};
for (const arm of ['vm', 'shipped', 'harfrust']) shapers[arm] = buildRust(arm);
shapers.harfbuzz = buildHarfBuzz(resolve(values.harfbuzz));

const programs: Record<string, string> = {};
const fonts = new Map(Object.values(workloads).map(({ font, sfnt }) => [font, sfnt]));
if (values.variable !== undefined) fonts.set('variable', resolve(values.variable));
for (const [font, sfnt] of fonts) {
  programs[font] = join(checkout, `${font}.program`);
  run(
    'cargo',
    [
      'run',
      '--quiet',
      '--release',
      '--manifest-path',
      join(crate, 'source/packages/glyph/rust/shaper-vm/Cargo.toml'),
      '--features',
      'compiler',
      '--example',
      'compile-font',
      '--',
      sfnt,
      join(checkout, 'unused.bin'),
      programs[font],
    ],
    {
      env: { ...process.env, CARGO_TARGET_DIR: join(cache, 'target/compiler') },
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  );
}

const flat = values.flat === undefined ? undefined : buildFlat(resolve(values.flat));

const addon = join(cache, 'native.node');
run('clang', [
  '-O2',
  '-bundle',
  '-undefined',
  'dynamic_lookup',
  '-I',
  join(dirname(dirname(process.execPath)), 'include/node'),
  join(harness, 'native.c'),
  '-o',
  addon,
]);

const { variable } = values;
const description = `${JSON.stringify(
  {
    vm: commit,
    addon,
    shapers,
    programs,
    flat,
    variable: variable && {
      sfnt: resolve(variable),
      axis: values.axis,
      from: Number(values.from),
      to: Number(values.to),
    },
  },
  null,
  2,
)}\n`;
writeFileSync(join(cache, 'arms.json'), description);
// Kept under a name too, for `compare.mts`.
writeFileSync(join(cache, `arms-${values.name ?? commit.slice(0, 12)}.json`), description);
await import('./check.mts');

function buildRust(arm: string): { native: string; wasm: string } {
  const output = arm === 'vm' ? checkout : join(cache, 'reference');
  mkdirSync(output, { recursive: true });
  const target = join(cache, 'target', arm);
  const native = join(output, `${arm}.dylib`);
  const wasm = join(output, `${arm}.wasm`);
  run('cargo', ['build', '--quiet', '--release', '--features', arm], {
    cwd: crate,
    env: { ...reproducibleRustEnvironment(root), CARGO_TARGET_DIR: target },
  });
  copyFileSync(join(target, 'release/libengine_harness.dylib'), native);

  const cargoArguments = shaperCargoArguments(true).filter((argument: string) => argument !== '--locked');
  cargoArguments[cargoArguments.indexOf('rust/shaper/Cargo.toml')] = join(crate, 'Cargo.toml');
  cargoArguments[cargoArguments.indexOf('simd128')] = arm;
  run('cargo', [...cargoArguments, '--quiet'], { cwd: crate, env: shaperBuildEnvironment(root, target, true) });
  const linked = join(target, 'wasm32-unknown-unknown/release/engine_harness.wasm');
  run(wasmOpt, [linked, ...shaperOptimizationArguments(true), '-o', wasm]);
  return { native, wasm };
}

/** The shipped shaper module with the flat engine beside today's, from a built worktree. */
function buildFlat(tree: string): { revision: string; session: string; wasm: string } {
  const revision = execFileSync('git', ['describe', '--always', '--dirty', '--exclude', '*'], { cwd: tree })
    .toString()
    .trim();
  const target = join(cache, 'target/flat', basename(tree));
  const wasm = join(cache, `flat-${revision}.wasm`);
  const cargoArguments = shaperCargoArguments(true);
  cargoArguments[cargoArguments.indexOf('simd128')] = 'simd128,flat';
  run('cargo', [...cargoArguments, '--quiet'], {
    cwd: join(tree, 'packages/glyph'),
    env: shaperBuildEnvironment(tree, target, true),
  });
  const linked = join(target, 'wasm32-unknown-unknown/release/pmndrs_glyph_shaper.wasm');
  run(wasmOpt, [linked, ...shaperOptimizationArguments(true), '-o', wasm]);
  return { revision, session: join(tree, 'packages/glyph/scripts/support/raw-engine-session.mjs'), wasm };
}

/** HarfBuzz as one unit at `-O3`: Apple's compiler for this machine, and Zig's Clang with its C library for Wasm. */
function buildHarfBuzz(source: string): { native: string; wasm: string } {
  const version = readFileSync(join(source, 'src/hb-version.h'), 'utf8').match(/HB_VERSION_STRING "([^"]+)"/)![1]!;
  const output = join(cache, 'reference');
  mkdirSync(output, { recursive: true });
  const unit = join(harness, 'hb.cc');
  const shared = [
    '-std=c++17',
    '-O3',
    '-DNDEBUG',
    '-DHB_NO_GETENV',
    '-fno-exceptions',
    '-fno-rtti',
    '-fno-threadsafe-statics',
    '-fvisibility=hidden',
    '-fvisibility-inlines-hidden',
    '-I',
    join(source, 'src'),
  ];
  const key = createHash('sha256').update(readFileSync(unit)).update(shared.join(' ')).digest('hex').slice(0, 8);
  const native = join(output, `harfbuzz-${version}-${key}.dylib`);
  const wasm = join(output, `harfbuzz-${version}-${key}.wasm`);
  if (!existsSync(native)) {
    run('clang++', [...shared, '-DHAVE_PTHREAD', '-dynamiclib', unit, '-o', native]);
  }
  if (!existsSync(wasm)) {
    const linked = `${wasm}.linked`;
    const names = ['reserve', 'create', 'destroy', 'place', 'run', 'checksum'];
    run(
      'zig',
      [
        'c++',
        '-target',
        'wasm32-wasi',
        '-mcpu=generic+simd128+bulk_memory+nontrapping_fptoint+sign_ext',
        '-mexec-model=reactor',
        ...shared,
        '-DHB_NO_MT',
        ...names.map((name) => `-Wl,--export=${name}`),
        unit,
        '-o',
        linked,
      ],
      { env: { ...process.env, ZIG_GLOBAL_CACHE_DIR: join(cache, 'zig'), ZIG_LOCAL_CACHE_DIR: join(cache, 'zig') } },
    );
    run(wasmOpt, [linked, '--strip-debug', '--enable-sign-ext', ...shaperOptimizationArguments(true), '-o', wasm]);
    rmSync(linked);
  }
  return { native, wasm };
}
