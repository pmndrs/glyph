// Builds the harness once per shaper with the shipped shaper's flags and prints sizes.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import {
  shaperBuildEnvironment,
  shaperCargoArguments,
  shaperOptimizationArguments,
} from '../../../scripts/support/shaper-build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../../../..');
const output = join(here, 'target/modules');
mkdirSync(output, { recursive: true });
const arms = process.argv.length > 2 ? process.argv.slice(2) : ['core', 'vm', 'program', 'harfrust', 'simple'];
for (const arm of arms) {
  const target = join(here, 'target', arm);
  const args = shaperCargoArguments(true);
  args[args.indexOf('rust/shaper/Cargo.toml')] = join(here, 'Cargo.toml');
  args[args.indexOf('simd128')] = `simd128,${arm}`;
  execFileSync('cargo', [...args, '--quiet'], {
    cwd: here,
    env: { ...process.env, ...shaperBuildEnvironment(root, target, true), RUSTFLAGS: '' },
    stdio: 'inherit',
  });
  const file = join(output, `${arm}.wasm`);
  execFileSync(
    join(root, 'packages/glyph/node_modules/.bin/wasm-opt'),
    [
      join(target, 'wasm32-unknown-unknown/release/shaper_vm_bench.wasm'),
      ...shaperOptimizationArguments(true),
      '-o',
      file,
    ],
    { stdio: 'inherit' },
  );
  const bytes = readFileSync(file);
  const brotli = brotliCompressSync(bytes, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
  });
  console.log(arm, bytes.length, gzipSync(bytes, { level: 9 }).length, brotli.length);
}
