import { isAbsolute, relative, sep } from 'node:path';

import { reproducibleRustEnvironment } from './reproducible-rust-env.mjs';

// A shipped module's panic handler discards its message and traps, so every byte that formats
// one is unobservable. `-Cpanic=immediate-abort` makes each panic site trap in place, and
// `-Zbuild-std` rebuilds `core` and `alloc` the same way; together they remove the formatting
// code, the message strings and the source locations. Both are unstable, so this one Cargo
// invocation runs the repository-pinned compiler with `RUSTC_BOOTSTRAP=1` instead of switching
// to a nightly toolchain: the artifact is then built by the same rustc that runs the native
// tests, and `rust-toolchain.toml` supplies the `rust-src` component `-Zbuild-std` needs.
const immediateAbortRustFlags = ['-Zunstable-options', '-Cpanic=immediate-abort'];
const rebuiltStandardLibrary = '-Zbuild-std=core,alloc';

/** The Zstandard decoder uses this too: 4.3 kB gzip, against 5.1 kB with ordinary panics. */
export function immediateAbortEnvironment(workspaceRoot, targetDirectory, rustFlags = []) {
  const environment = reproducibleRustEnvironment(workspaceRoot);
  return {
    ...environment,
    CARGO_TARGET_DIR: targetDirectory,
    RUSTC_BOOTSTRAP: '1',
    CARGO_ENCODED_RUSTFLAGS: [environment.CARGO_ENCODED_RUSTFLAGS, ...rustFlags, ...immediateAbortRustFlags].join(
      '\u001f',
    ),
  };
}

export function shaperBuildEnvironment(workspaceRoot, targetDirectory, simd) {
  return immediateAbortEnvironment(workspaceRoot, targetDirectory, [
    '-C',
    `target-feature=${simd ? '+simd128' : '-simd128'}`,
  ]);
}

export const zstdDecoderCargoArguments = [
  'build',
  '--manifest-path',
  'rust/zstd-decoder/Cargo.toml',
  '--target',
  'wasm32-unknown-unknown',
  '--release',
  '--locked',
  rebuiltStandardLibrary,
];

export function shaperCargoArguments(simd) {
  return [
    'build',
    '--manifest-path',
    'rust/shaper/Cargo.toml',
    '--target',
    'wasm32-unknown-unknown',
    '--release',
    '--locked',
    rebuiltStandardLibrary,
    '--no-default-features',
    ...(simd ? ['--features', 'simd128'] : []),
  ];
}

// The shaper's final pass runs at `-O3`, not the `-Oz` the bakers keep. On the same Rust input the
// two are equal speed and `-O3` gzips 753 bytes smaller (7,473 raw bytes larger), so the size level
// buys nothing here. `-O4` is 2-4% slower on the engine lanes, and dropping the one-caller inlining
// cap costs about 6 kB gzip and 8-15% on a cold first frame. Evidence: the shaper-build-flags-2026-11
// decision.
export function shaperOptimizationArguments(simd) {
  return [
    '--enable-bulk-memory',
    '--enable-nontrapping-float-to-int',
    ...(simd ? ['--enable-simd'] : []),
    '--one-caller-inline-max-function-size=0',
    '--merge-similar-functions',
    '-O3',
    '--merge-similar-functions',
    '-O3',
  ];
}

export function assertDiagnosticOutputOutsideDist(distributionDirectory, output) {
  const path = relative(distributionDirectory, output);
  if (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)) {
    throw new Error('--output must be outside the shipped dist directory');
  }
}
