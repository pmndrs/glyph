import { isMainModule, runNativeCargo, runNode, runNodeTests } from './support/command.mts';
import { runHarfrustForkTests } from './test-harfrust-fork.mts';

const completeRustTargets = [
  { manifest: 'rust/bitmap-baker/Cargo.toml' },
  { manifest: 'rust/font-baker/Cargo.toml', features: 'subsetting' },
  { manifest: 'rust/shaper/Cargo.toml' },
  { manifest: 'rust/slug-baker/Cargo.toml' },
] as const;

const libraryRustManifests = [
  // raster-artifact defines fingerprint128 and every domain seed. Its tests were linted but
  // never executed until it was listed here.
  'rust/raster-artifact/Cargo.toml',
  'rust/glyph-outline/Cargo.toml',
  // The vendored unicode-segmentation: its trie is proved against its own range tables.
  '../../vendor/unicode-segmentation/Cargo.toml',
  'rust/mtsdf-core/Cargo.toml',
  'rust/mtsdf-baker/Cargo.toml',
  'rust/mtsdf-admission/Cargo.toml',
  'rust/slug-core/Cargo.toml',
  'rust/slug-fontations/Cargo.toml',
  'rust/wasm-abi/Cargo.toml',
] as const;

export async function runGlyphTest(): Promise<void> {
  await runNode('scripts/migrate-read-glyphs.mts', ['--test']);
  await runNode('scripts/migrate-split.mts', ['--test']);
  await runNode('scripts/unicode.mts', ['check-data']);
  await runNode('scripts/build.mjs');
  // The PixiJS 3D entry ships TypeGPU shaders resolved to strings; prove they match the shader library just built.
  await runNode('scripts/generate-pixi3d-shaders.mjs', ['--check']);
  await runNode('node_modules/typescript/bin/tsc', ['-p', 'tsconfig.types.json']);
  await runNode('scripts/bundle-registration-smoke.mjs');
  for (const target of completeRustTargets) {
    await runNativeCargo([
      'test',
      '--manifest-path',
      target.manifest,
      '--locked',
      ...('features' in target ? ['--features', target.features] : []),
    ]);
  }
  for (const manifest of libraryRustManifests) {
    await runNativeCargo(['test', '--manifest-path', manifest, '--lib', '--locked']);
  }
  await runHarfrustForkTests();
  await runNode('scripts/test-mtsdf-core-wasm.mjs');
  await runNode('scripts/generate-mtsdf-oracle-evidence.mjs', ['--check']);
  await runNode('scripts/repin-font-manifests.mjs', ['--check']);
  await runNode('scripts/sync-unicode-test-data.mjs', ['--check']);
  await runNodeTests(['tests/package/*.test.mjs', 'tests/integration/*.test.mjs']);
  await runNodeTests(['tests/fuzz/*.test.mjs']);
  await runNodeTests(['tests/font-baker/integration/*.test.mjs']);
  await runNodeTests(['tests/font-baker/fuzz/*.test.mjs']);
  await runNodeTests(['tests/font-baker/e2e/*.test.mjs']);
}

if (isMainModule(import.meta.url)) {
  runGlyphTest().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  });
}
