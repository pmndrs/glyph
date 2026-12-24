import { isMainModule, runNativeCargo, runNode, runPnpm } from './support/command.mts';
import { type GlyphLane, glyphLanes, runGlyphTestLane, selectedGlyphLanes } from './test.mts';

const rustCrates = [
  'bitmap-baker',
  'font-baker',
  'glyph-outline',
  'mtsdf-admission',
  'mtsdf-baker',
  'mtsdf-core',
  'mtsdf-fontations',
  'raster-artifact',
  'shaper',
  'shaper-vm',
  'shaper-vm/oracle',
  'slug-baker',
  'slug-core',
  'slug-fontations',
  'unicode',
  'wasm-abi',
  'zstd-decoder',
] as const;

// The parity crate is repository-owned code beside the vendored HarfRust fork. The fork itself keeps upstream's
// formatting and lint configuration and is checked there, not here.
const rustManifests = [
  ...rustCrates.map((crate) => `rust/${crate}/Cargo.toml`),
  '../../vendor/harfrust-parity/Cargo.toml',
];

/** Code that Cargo leaves out unless it is asked for. */
const lintFeatures: Readonly<Record<string, string>> = {
  'rust/shaper/Cargo.toml': 'std,oracle,flat',
  'rust/shaper-vm/Cargo.toml': 'oracle-aat',
};

/**
 * Each lane's tests, then its static gates: `build` owns the TypeScript and declaration gates, which read the emitted
 * `dist`, and `rust` owns rustfmt and Clippy. `node` has no static gate of its own.
 */
export async function runGlyphCheckLane(lane: GlyphLane): Promise<void> {
  await runGlyphTestLane(lane);
  if (lane === 'build') await runGlyphTypeScriptStaticCheck();
  if (lane === 'rust') await runGlyphRustStaticCheck();
}

export async function runGlyphCheck(lanes: readonly GlyphLane[] = glyphLanes): Promise<void> {
  for (const lane of lanes) await runGlyphCheckLane(lane);
}

export async function runGlyphStaticCheck(): Promise<void> {
  await runGlyphTypeScriptStaticCheck();
  await runGlyphRustStaticCheck();
}

async function runGlyphTypeScriptStaticCheck(): Promise<void> {
  await runNode('node_modules/typescript/bin/tsc', ['-p', 'tsconfig.json', '--noEmit']);
  await runNode('node_modules/typescript/bin/tsc', ['-p', 'tsconfig.slug-shaders.json', '--noEmit']);
  // Emitted public declarations must survive strict consumers: stripInternal can orphan a
  // symbol that source-level checks never see. Peer-bound React and TypeGPU leaves are
  // exercised separately against dist with dependency declaration checking disabled: the
  // pinned peers currently contain TypeScript 7 declaration errors outside this package.
  await runNode('node_modules/typescript/bin/tsc', ['-p', 'tsconfig.dist-declarations.json']);
  await runNode('node_modules/typescript/bin/tsc', ['-p', 'tsconfig.dist-peer-declarations.json']);
  await runPnpm(['exec', 'oxlint', '--deny-warnings', '.']);
  await runPnpm(['exec', 'oxfmt', '--check', '.']);
}

async function runGlyphRustStaticCheck(): Promise<void> {
  // The Rust crates carried 42 rustfmt diffs and 18 Clippy findings before this gate
  // existed, because nothing ran either. The fuzz crate is excluded: it is pinned to its
  // own dated nightly for cargo-fuzz and does not share this toolchain.
  for (const manifest of rustManifests) {
    await runNativeCargo(['fmt', '--manifest-path', manifest, '--', '--check']);
  }
  // The layout oracle's Wasm probe, which no other check builds.
  await runNativeCargo([
    ...['check', '--manifest-path', 'rust/shaper/Cargo.toml', '--locked', '--lib'],
    ...['--target', 'wasm32-unknown-unknown', '--no-default-features', '--features', 'simd128,oracle'],
  ]);
  // Clippy shares the tests' target directory, so each dependency is checked once for all crates.
  for (const manifest of rustManifests) {
    const features = lintFeatures[manifest];
    await runNativeCargo([
      ...['clippy', '--manifest-path', manifest, '--locked', '--all-targets'],
      ...(features ? ['--features', features] : []),
      ...['--', '-D', 'warnings'],
    ]);
  }
}

if (isMainModule(import.meta.url)) {
  Promise.resolve()
    .then(() => runGlyphCheck(selectedGlyphLanes(process.argv.slice(2))))
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    });
}
