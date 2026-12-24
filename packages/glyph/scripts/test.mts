import { parseArgs } from 'node:util';

import { isMainModule, runNativeCargo, runNode, runNodeTests } from './support/command.mts';
import { runHarfrustForkTests } from './test-harfrust-fork.mts';

const completeRustTargets = [
  { manifest: 'rust/bitmap-baker/Cargo.toml' },
  { manifest: 'rust/font-baker/Cargo.toml', features: 'subsetting' },
  // The oracle feature enables the integration tests that hold incremental layout, caret and hit testing, font
  // fallback and ellipsis width against a cold layout.
  { manifest: 'rust/shaper/Cargo.toml', features: 'std,oracle' },
  { manifest: 'rust/slug-baker/Cargo.toml' },
] as const;

const libraryRustTargets = [
  { manifest: 'rust/glyph-outline/Cargo.toml' },
  // raster-artifact defines fingerprint128 and every domain seed. Its tests were linted but
  // never executed until it was listed here.
  { manifest: 'rust/raster-artifact/Cargo.toml' },
  // The vendored unicode-segmentation: its trie is proved against its own range tables.
  { manifest: '../../vendor/unicode-segmentation/Cargo.toml' },
  { manifest: 'rust/mtsdf-core/Cargo.toml' },
  // The phase-profiling test compiles only with its feature.
  { manifest: 'rust/mtsdf-baker/Cargo.toml', features: 'profiling' },
  // The font-evidence and fuzzing modules, and their tests, compile only with these.
  { manifest: 'rust/mtsdf-admission/Cargo.toml', features: 'full-font-evidence,fuzzing' },
  { manifest: 'rust/mtsdf-fontations/Cargo.toml' },
  { manifest: 'rust/slug-core/Cargo.toml' },
  { manifest: 'rust/slug-fontations/Cargo.toml' },
  { manifest: 'rust/wasm-abi/Cargo.toml' },
  { manifest: 'rust/zstd-decoder/Cargo.toml' },
] as const;

/**
 * The package gates in three lanes. `rust` needs only the checkout and `node` needs the `dist` that `build` writes, so
 * CI runs `rust` beside `build` and hands `dist` to `node`; a local run takes them in this order.
 */
export const glyphLanes = ['build', 'rust', 'node'] as const;
export type GlyphLane = (typeof glyphLanes)[number];

function isGlyphLane(value: string): value is GlyphLane {
  return (glyphLanes as readonly string[]).includes(value);
}

/** Builds `dist` and runs the gates that read only the source and that build. */
async function runGlyphBuildTests(): Promise<void> {
  await runNode('scripts/unicode.mts', ['check-data']);
  await runNode('scripts/sync-unicode-test-data.mjs', ['--check']);
  await runNode('scripts/build.mjs');
  // The PixiJS 3D entry ships TypeGPU shaders resolved to strings; prove they match the shader library just built.
  await runNode('scripts/generate-pixi3d-shaders.mjs', ['--check']);
  await runNode('node_modules/typescript/bin/tsc', ['-p', 'tsconfig.types.json']);
  await runNode('scripts/bundle-registration-smoke.mjs');
  // Tests that compare `dist` with raw Rust build output, which only this lane has.
  await runNodeTests(['tests/font-baker/build/*.test.mjs']);
}

function cargoTest(target: { manifest: string; features?: string }, selection: readonly string[] = []) {
  const features = target.features === undefined ? [] : ['--features', target.features];
  return runNativeCargo(['test', '--manifest-path', target.manifest, '--locked', ...selection, ...features]);
}

/** The native Rust tests. Every crate builds into one shared target directory, so common dependencies build once. */
async function runGlyphRustTests(): Promise<void> {
  for (const target of completeRustTargets) await cargoTest(target);
  for (const target of libraryRustTargets) await cargoTest(target, ['--lib']);
  await runHarfrustForkTests();
}

/**
 * The Node suites over the built `dist`. The font-baker end-to-end suite also runs a native Rust shaping oracle, and
 * the MTSDF kernel check builds its own Wasm.
 */
async function runGlyphNodeTests(): Promise<void> {
  await runNode('scripts/repin-font-manifests.mjs', ['--check']);
  // Builds the kernel-only MTSDF module and compares it with the generator in `dist`.
  await runNode('scripts/test-mtsdf-core-wasm.mjs');
  // One run, so the short suites overlap the long package suite instead of queueing behind it. Every file is its own
  // process either way.
  await runNodeTests([
    'tests/package/*.test.mjs',
    'tests/integration/*.test.mjs',
    'tests/fuzz/*.test.mjs',
    'tests/font-baker/integration/*.test.mjs',
    'tests/font-baker/fuzz/*.test.mjs',
    'tests/font-baker/e2e/*.test.mjs',
  ]);
}

export function runGlyphTestLane(lane: GlyphLane): Promise<void> {
  switch (lane) {
    case 'build':
      return runGlyphBuildTests();
    case 'rust':
      return runGlyphRustTests();
    case 'node':
      return runGlyphNodeTests();
  }
}

/** The lanes named by repeated `--lane <name>` options, in lane order, or every lane when none is named. */
export function selectedGlyphLanes(arguments_: readonly string[]): readonly GlyphLane[] {
  const { values } = parseArgs({
    args: arguments_.filter((argument) => argument !== '--'),
    options: { lane: { type: 'string', multiple: true } },
  });
  const named = values.lane ?? [];
  for (const lane of named) {
    if (!isGlyphLane(lane)) throw new Error(`Unknown lane ${lane}; choose ${glyphLanes.join(', ')}`);
  }
  return named.length === 0 ? glyphLanes : glyphLanes.filter((lane) => named.includes(lane));
}

export async function runGlyphTest(lanes: readonly GlyphLane[] = glyphLanes): Promise<void> {
  for (const lane of lanes) await runGlyphTestLane(lane);
}

if (isMainModule(import.meta.url)) {
  Promise.resolve()
    .then(() => runGlyphTest(selectedGlyphLanes(process.argv.slice(2))))
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 2;
    });
}
