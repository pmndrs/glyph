import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, brotliCompressSync, constants, gunzipSync, gzip, gzipSync } from 'node:zlib';

import {
  bundleJavaScriptVariants,
  externalizeGlyphWasmPlugin,
  isGlyphPeerDependency,
  type JavaScriptBundle,
} from '../src/benchmark/vite-size-bundle.ts';
import {
  measureR3fHelloWorldProductionBundle,
  measureTresHelloWorldProductionBundle,
} from '../src/benchmark/production-app-size.ts';
import {
  measurePeerExternalizedPixi3DReactAdapter,
  measurePeerExternalizedReactAdapter,
  measurePeerExternalizedVueAdapter,
} from '../src/benchmark/framework-adapter-size.ts';

interface MeasuredEntry {
  readonly id: string;
  readonly label: string;
  readonly status: 'measured';
  readonly format: 'javascript' | 'wasm' | 'font-asset';
  readonly sha256: string;
  readonly rawBytes: number;
  readonly minifiedBytes: number;
  readonly gzipBytes: number;
  readonly brotliBytes: number;
}

interface UnavailableEntry {
  readonly id: string;
  readonly label: string;
  readonly status: 'unavailable';
  readonly reason: string;
}

type SizeEntry = MeasuredEntry | UnavailableEntry;

const workspace = fileURLToPath(new URL('../../', import.meta.url));
const diagnosticModuleFragments = ['/packages/glyph/dist/internal/raster-baker-profile'];
const diagnosticCodeFragments = [
  'createProfiledDirectRasterBakerFromInstance',
  'profiled MSDF baker',
  // Development-only guidance must not reach a production graph. These fragments come
  // from `if (DEV)` blocks in the package; the production define below folds them away,
  // so seeing one here means a diagnostic escaped its guard and every consumer is paying
  // for it.
  'disposing anyway during',
  'teardown continued after',
  'process.env.NODE_ENV',
];
const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

function reportMeasurement(message: string): void {
  process.stderr.write(`[package-size] ${message}\n`);
}

function assertGraphBoundary(
  label: string,
  graph: JavaScriptBundle,
  expectedDynamic: readonly string[],
  excludedInitial: readonly string[],
): void {
  const normalize = (modules: ReadonlySet<string>): string => [...modules].join('\n');
  const dynamic = normalize(graph.excludedDynamicModules);
  for (const fragment of expectedDynamic) {
    if (!dynamic.includes(fragment)) throw new Error(`${label} did not retain ${fragment} behind a dynamic import`);
  }
  for (const fragment of excludedInitial) {
    const matches = [...graph.includedModules].filter((module) => module.includes(fragment));
    if (matches.length > 0)
      throw new Error(`${label} pulled ${fragment} into its initial bundle graph:\n${matches.join('\n')}`);
  }
}

function assertThinJavaScriptGraph(label: string, graph: JavaScriptBundle, excludedCode: readonly string[]): void {
  for (const fragment of diagnosticModuleFragments) {
    const matches = [...graph.includedModules].filter((module) => module.includes(fragment));
    if (matches.length > 0) {
      throw new Error(
        `${label} pulled diagnostic-only module ${fragment} into its shipped graph:\n${matches.join('\n')}`,
      );
    }
  }
  const code = new TextDecoder().decode(graph.bytes);
  for (const fragment of [...diagnosticCodeFragments, ...excludedCode]) {
    if (code.includes(fragment)) throw new Error(`${label} contains excluded diagnostic code ${fragment}`);
  }
}

function compression(bytes: Uint8Array): Pick<MeasuredEntry, 'gzipBytes' | 'brotliBytes'> {
  return {
    gzipBytes: gzipSync(bytes, { level: 9 }).byteLength,
    brotliBytes: brotliCompressSync(bytes, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: 11,
      },
    }).byteLength,
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function measureJavaScript(
  id: string,
  label: string,
  entry: URL,
  includeDynamic = true,
  externalizeWasmAsset = false,
  externalizePeerDependencies = false,
  graphBoundary?: {
    readonly expectedDynamic: readonly string[];
    readonly excludedInitial: readonly string[];
  },
  excludedCode: readonly string[] = [],
): Promise<MeasuredEntry> {
  reportMeasurement(`measuring ${label}`);
  const { raw, minified } = await bundleJavaScriptVariants({
    entry: fileURLToPath(entry),
    includeDynamic,
    label: `${label} bundle`,
    workspace,
    ...(externalizePeerDependencies ? { external: isGlyphPeerDependency } : {}),
    ...(externalizeWasmAsset ? { plugins: [externalizeGlyphWasmPlugin()] } : {}),
  });
  if (graphBoundary !== undefined) {
    assertGraphBoundary(label, raw, graphBoundary.expectedDynamic, graphBoundary.excludedInitial);
    assertGraphBoundary(label, minified, graphBoundary.expectedDynamic, graphBoundary.excludedInitial);
  }
  assertThinJavaScriptGraph(label, raw, excludedCode);
  assertThinJavaScriptGraph(label, minified, excludedCode);
  reportMeasurement(`measured ${label}`);
  return {
    id,
    label,
    status: 'measured',
    format: 'javascript',
    sha256: sha256(minified.bytes),
    rawBytes: raw.bytes.byteLength,
    minifiedBytes: minified.bytes.byteLength,
    ...compression(minified.bytes),
  };
}

async function measureWasm(id: string, label: string, source: URL): Promise<MeasuredEntry> {
  const bytes = await readFile(source);
  const module = new WebAssembly.Module(bytes);
  const boundaryNames = [...WebAssembly.Module.imports(module), ...WebAssembly.Module.exports(module)].map(
    ({ name }) => name,
  );
  const diagnosticName = boundaryNames.find((name) => /profil|timing|clock|instant/i.test(name));
  if (diagnosticName !== undefined) {
    throw new Error(`${label} exposes diagnostic-only Wasm boundary ${diagnosticName}`);
  }
  return {
    id,
    label,
    status: 'measured',
    format: 'wasm',
    sha256: sha256(bytes),
    rawBytes: bytes.byteLength,
    minifiedBytes: bytes.byteLength,
    ...compression(bytes),
  };
}

async function measureFontAsset(
  id: string,
  label: string,
  source: URL,
  transport: 'identity' | 'gzip',
): Promise<MeasuredEntry> {
  const transferred = await readFile(source);
  const payload = transport === 'gzip' ? gunzipSync(transferred) : transferred;
  const [gzipBytes, brotliBytes] = await Promise.all([
    transport === 'gzip'
      ? Promise.resolve(transferred.byteLength)
      : gzipAsync(payload, { level: 9 }).then((compressed) => compressed.byteLength),
    brotliCompressAsync(payload, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
    }).then((compressed) => compressed.byteLength),
  ]);
  return {
    id,
    label,
    status: 'measured',
    format: 'font-asset',
    sha256: sha256(transferred),
    rawBytes: payload.byteLength,
    minifiedBytes: payload.byteLength,
    gzipBytes,
    brotliBytes,
  };
}

async function measureAdmittedMsdfGenerator(): Promise<MeasuredEntry> {
  const evidence = JSON.parse(
    await readFile(new URL('../../packages/glyph/rust/mtsdf-admission/evidence/size-v0.json', import.meta.url), 'utf8'),
  ) as {
    readonly optimizedBytes?: number;
    readonly optimizedSha256?: string;
    readonly gzipBytes?: number;
    readonly brotliBytes?: number;
  };
  if (
    evidence.optimizedBytes === undefined ||
    evidence.optimizedSha256 === undefined ||
    evidence.gzipBytes === undefined ||
    evidence.brotliBytes === undefined
  ) {
    throw new Error('admitted MSDF generator size evidence is incomplete');
  }
  return {
    id: 'mtsdf-generator-wasm',
    label: 'MSDF admitted generator kernel',
    status: 'measured',
    format: 'wasm',
    sha256: evidence.optimizedSha256,
    rawBytes: evidence.optimizedBytes,
    minifiedBytes: evidence.optimizedBytes,
    gzipBytes: evidence.gzipBytes,
    brotliBytes: evidence.brotliBytes,
  };
}

const coreJavaScript = await measureJavaScript(
  'browser-core',
  'Core JS',
  new URL('../size-entries/text-core.ts', import.meta.url),
  false,
  true,
  true,
  {
    expectedDynamic: ['/packages/glyph/dist/runtime-bake', '/packages/glyph/dist/internal/font-face-transfer-runtime'],
    excludedInitial: [
      '/packages/glyph/dist/runtime-bake',
      '/packages/glyph/dist/runtime-bake-worker',
      '/packages/glyph/dist/internal/font-face-transfer-runtime',
      '/packages/glyph/dist/react',
      '/packages/glyph/dist/vue',
      '/packages/glyph/dist/three',
      '/packages/glyph/dist/raster/bitmap',
      '/packages/glyph/dist/raster/msdf',
      '/packages/glyph/dist/raster/slug',
      '/packages/glyph/dist/bakers/msdf',
      '/packages/glyph/dist/node/',
      '/packages/glyph/dist/font-baker/index',
      '/packages/glyph/dist/font-baker/validator',
      '/packages/glyph/dist/font-baker/wasm-url',
    ],
  },
);
const textShaperWasm = await measureWasm(
  'text-shaper-wasm',
  'Shaper Wasm',
  new URL('../../packages/glyph/dist/text-shaper.wasm', import.meta.url),
);
const glyphConfig = await measureJavaScript(
  'glyph-config-js',
  'GlyphConfig integration DSL',
  new URL('../size-entries/text-core-subpath.ts', import.meta.url),
  false,
  true,
  true,
  {
    // The renderer-neutral config leaf closure must not pull any renderer integration.
    expectedDynamic: [],
    excludedInitial: [
      '/packages/glyph/dist/react',
      '/packages/glyph/dist/vue',
      '/packages/glyph/dist/three',
      '/packages/glyph/dist/shaders/tsl',
      '/packages/glyph/dist/three/',
      '/packages/glyph/dist/shaders/tsl/',
      '/packages/glyph/dist/pixi3d',
    ],
  },
);
const typegpuIntegration = await measureJavaScript(
  'typegpu-direct-renderer-js',
  'TypeGPU direct renderer JS',
  new URL('../size-entries/text-typegpu-integration.ts', import.meta.url),
  false,
  true,
  true,
  {
    expectedDynamic: [],
    excludedInitial: [
      '/packages/glyph/dist/react',
      '/packages/glyph/dist/vue',
      '/packages/glyph/dist/three',
      '/packages/glyph/dist/shaders/tsl',
      '/packages/glyph/dist/three/',
      '/packages/glyph/dist/shaders/tsl/',
      '/packages/glyph/dist/pixi3d',
    ],
  },
);
const pixi3dIntegration = await measureJavaScript(
  'pixi3d-renderer-js',
  'PixiJS 3D renderer JS',
  new URL('../size-entries/text-pixi3d-integration.ts', import.meta.url),
  false,
  true,
  true,
  {
    expectedDynamic: [],
    excludedInitial: [
      '/packages/glyph/dist/react',
      '/packages/glyph/dist/pixi3d/react',
      '/packages/glyph/dist/vue',
      '/packages/glyph/dist/three',
      '/packages/glyph/dist/typegpu',
      '/packages/glyph/dist/shaders/',
      '/packages/glyph/dist/three/',
    ],
  },
);
const threeRuntime = await measureJavaScript(
  'three-runtime-js',
  'Three.js adapter JS',
  new URL('../size-entries/three-runtime.ts', import.meta.url),
  false,
  true,
  true,
  {
    // Bake owns schema and Khronos validation. Rendering reads only the package extension
    // identity and the byte ranges needed to create safe typed-array views.
    expectedDynamic: ['/packages/glyph/dist/runtime-bake', '/packages/glyph/dist/internal/font-face-transfer-runtime'],
    excludedInitial: [
      '/packages/glyph/dist/runtime-bake',
      '/packages/glyph/dist/internal/font-face-transfer-runtime',
      '/packages/glyph/dist/font-baker/validator',
      '/node_modules/ajv/',
      '/node_modules/gltf-validator/',
    ],
  },
);
const reactRuntime = await measurePeerExternalizedReactAdapter(fileURLToPath(new URL('../../', import.meta.url)));
const vueRuntime = await measurePeerExternalizedVueAdapter(fileURLToPath(new URL('../../', import.meta.url)));
const pixi3dReactRuntime = await measurePeerExternalizedPixi3DReactAdapter(
  fileURLToPath(new URL('../../', import.meta.url)),
);
const threeTypeGpuRuntime = await measureJavaScript(
  'three-typegpu-runtime-js',
  'Three.js + TypeGPU adapter JS',
  new URL('../size-entries/three-typegpu-runtime.ts', import.meta.url),
  false,
  true,
  true,
  {
    expectedDynamic: ['/packages/glyph/dist/runtime-bake', '/packages/glyph/dist/internal/font-face-transfer-runtime'],
    excludedInitial: [
      '/packages/glyph/dist/runtime-bake',
      '/packages/glyph/dist/internal/font-face-transfer-runtime',
      '/packages/glyph/dist/font-baker/validator',
      '/packages/glyph/dist/shaders/tsl',
      '/node_modules/ajv/',
      '/node_modules/gltf-validator/',
    ],
  },
);
const [interBitmap, interMsdf, interSlug, iconsBitmap, iconsMsdf, iconsSlug] = await Promise.all([
  measureFontAsset(
    'font-inter-bitmap-16-32',
    'Inter font · Bitmap',
    new URL('../fixtures/rendering/inter-bitmap-16-32.font.glb', import.meta.url),
    'identity',
  ),
  measureFontAsset(
    'font-inter-mtsdf',
    'Inter font · MTSDF',
    new URL('../fixtures/rendering/inter-mtsdf.font.glb.gz', import.meta.url),
    'gzip',
  ),
  measureFontAsset(
    'font-inter-slug',
    'Inter font · Slug',
    new URL('../fixtures/rendering/inter-slug.font.glb.gz', import.meta.url),
    'gzip',
  ),
  measureFontAsset(
    'font-icons-bitmap-16-32',
    'Font Awesome icons · Bitmap',
    new URL('../fixtures/rendering/font-awesome-free-6.7.2-bitmap-16-32.font.glb', import.meta.url),
    'identity',
  ),
  measureFontAsset(
    'font-icons-mtsdf',
    'Font Awesome icons · MTSDF',
    new URL('../fixtures/rendering/font-awesome-free-6.7.2-mtsdf.font.glb.gz', import.meta.url),
    'gzip',
  ),
  measureFontAsset(
    'font-icons-slug',
    'Font Awesome icons · Slug',
    new URL('../fixtures/rendering/font-awesome-free-6.7.2-slug.font.glb.gz', import.meta.url),
    'gzip',
  ),
]);

const entries: SizeEntry[] = [
  glyphConfig,
  typegpuIntegration,
  pixi3dIntegration,
  coreJavaScript,
  textShaperWasm,
  threeRuntime,
  reactRuntime,
  vueRuntime,
  pixi3dReactRuntime,
  threeTypeGpuRuntime,
  await measureR3fHelloWorldProductionBundle(fileURLToPath(new URL('../../', import.meta.url))),
  await measureTresHelloWorldProductionBundle(fileURLToPath(new URL('../../', import.meta.url))),
  interBitmap,
  interMsdf,
  interSlug,
  iconsBitmap,
  iconsMsdf,
  iconsSlug,
  await measureJavaScript(
    'font-validator-js',
    'Font validator JS',
    new URL('../size-entries/font-validator.ts', import.meta.url),
    true,
    true,
  ),
  await measureJavaScript(
    'runtime-baker-host-js',
    'Runtime bake host JS',
    new URL('../size-entries/runtime-bake.ts', import.meta.url),
  ),
  await measureJavaScript(
    'runtime-baker-worker-js',
    'Runtime bake Worker JS',
    new URL('../../packages/glyph/dist/runtime-bake-worker.js', import.meta.url),
    false,
    true,
    false,
    {
      expectedDynamic: [
        '/packages/glyph/dist/bakers/bitmap',
        '/packages/glyph/dist/bakers/msdf',
        '/packages/glyph/dist/bakers/slug',
      ],
      excludedInitial: [
        '/packages/glyph/dist/font-baker/validator',
        '/node_modules/ajv/',
        '/node_modules/gltf-validator/',
      ],
    },
  ),
  await measureJavaScript(
    'bitmap-runtime-js',
    'Bitmap runtime JS graph',
    new URL('../size-entries/bitmap-runtime.ts', import.meta.url),
    false,
    true,
    true,
  ),
  await measureJavaScript(
    'mtsdf-runtime-js',
    'MSDF runtime JS graph',
    new URL('../size-entries/mtsdf-runtime.ts', import.meta.url),
    false,
    true,
    true,
  ),
  await measureJavaScript(
    'slug-runtime-js',
    'Slug runtime JS graph',
    new URL('../size-entries/slug-runtime.ts', import.meta.url),
    false,
    true,
    true,
  ),
  await measureWasm(
    'bitmap-baker-wasm',
    'Bitmap baker Wasm',
    new URL('../../packages/glyph/dist/bitmap-baker.wasm', import.meta.url),
  ),
  await measureJavaScript(
    'bitmap-baker-js',
    'Bitmap baker JS',
    new URL('../size-entries/bitmap-baker.ts', import.meta.url),
    false,
    true,
    false,
    undefined,
    ['performance.now'],
  ),
  await measureJavaScript(
    'mtsdf-generator-js',
    'MSDF generator host JS',
    new URL('../size-entries/mtsdf-generator.ts', import.meta.url),
  ),
  await measureAdmittedMsdfGenerator(),
  await measureWasm(
    'mtsdf-baker-wasm',
    'MTSDF baker Wasm',
    new URL('../../packages/glyph/dist/mtsdf-baker.wasm', import.meta.url),
  ),
  await measureJavaScript(
    'mtsdf-baker-js',
    'MTSDF baker JS',
    new URL('../size-entries/mtsdf-baker.ts', import.meta.url),
    false,
    true,
    false,
    undefined,
    ['performance.now'],
  ),
  await measureWasm(
    'slug-baker-wasm',
    'Slug baker Wasm',
    new URL('../../packages/glyph/dist/slug-baker.wasm', import.meta.url),
  ),
  await measureJavaScript(
    'slug-baker-js',
    'Slug baker JS',
    new URL('../size-entries/slug-baker.ts', import.meta.url),
    false,
    true,
    false,
    undefined,
    ['performance.now'],
  ),
  await measureJavaScript(
    'portable-baker-js',
    'Font baker JS',
    new URL('../size-entries/font-baker.ts', import.meta.url),
    false,
  ),
  await measureWasm(
    'portable-baker-wasm',
    'Font baker Wasm',
    new URL('../../packages/glyph/dist/font-baker.wasm', import.meta.url),
  ),
];

const report = {
  schemaVersion: 1,
  measurementHost: {
    platform: process.platform,
    architecture: process.arch,
  },
  entries,
};
const serialized = `${JSON.stringify(report, null, 2)}\n`;
// Sizes are pull-request review evidence: CI compares head against base and comments the delta. The
// committed report is only the benchmark harness's display snapshot, refreshed at release, so a plain
// run prints and never rewrites it — a feature branch that rewrote it would conflict with every other.
if (process.argv.includes('--write')) {
  await mkdir(new URL('../src/generated/', import.meta.url), { recursive: true });
  await writeFile(new URL('../src/generated/package-sizes.json', import.meta.url), serialized);
}
const outputArgument = process.argv.find((argument) => argument.startsWith('--output='));
if (outputArgument !== undefined) {
  const output = resolve(outputArgument.slice('--output='.length));
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, serialized);
}
process.stdout.write(serialized);
/* @workflow { "name": "release:size:generate", "args": ["--write"], "summary": "Refresh the benchmark harness package-size display snapshot during release preparation; feature branches never commit it.", "requirements": "Built runtime packages, the R3F hello-world production application, and Binaryen.", "writes": "benches/src/generated/package-sizes.json and stdout." } */

/* @workflow { "name": "benchmark:package-size", "summary": "Measure delivery surfaces without refreshing the release snapshot; --output=<path> saves an external report.", "requirements": "Built Glyph, R3F hello-world and Tres production outputs, plus Binaryen.", "writes": "stdout and the optional --output path." } */
