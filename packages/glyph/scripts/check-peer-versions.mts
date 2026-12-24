/* @workflow {
  "name": "glyph:peer-check",
  "summary": "Check published declarations, shaders and React lifecycles against minimum peers, or the workspace's own peers, in an isolated install.",
  "requirements": "Workspace dependencies and network access. --workspace-peers installs the peer versions this workspace develops against instead of the declared floors. Optional --three, --fiber, --react and --typegpu exact versions override either. --browser also requires Playwright Chromium and verifies custom WebGPURenderer rendering; add --software-gpu to render it with SwiftShader. --prebuilt reuses an existing packages/glyph/dist from this checkout instead of building it.",
  "writes": "Builds Glyph unless --prebuilt and creates an ignored .cache/peer-versions consumer, which is removed on exit; never changes workspace dependencies or lockfile."
} */
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkReactBrowser } from './support/react-browser-check.mts';

const workspace = fileURLToPath(new URL('../../../', import.meta.url));
const source = join(workspace, 'packages/glyph');
const exampleSource = join(workspace, 'packages/glyph-example-raster');
const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
const exampleManifest = JSON.parse(await readFile(join(exampleSource, 'package.json'), 'utf8'));
const { values } = parseArgs({
  options: {
    three: { type: 'string' },
    fiber: { type: 'string' },
    react: { type: 'string' },
    typegpu: { type: 'string' },
    browser: { type: 'boolean', default: false },
    prebuilt: { type: 'boolean', default: false },
    'workspace-peers': { type: 'boolean', default: false },
    'software-gpu': { type: 'boolean', default: false },
  },
});
const versions = Object.fromEntries(
  Object.entries(manifest.peerDependencies as Record<string, string>).map(([name, range]) => [
    name,
    range.split(' ')[0]?.replace(/^>=/, ''),
  ]),
);
// The workspace's installed peers are the versions it develops and tests against: the newest Three and the pinned
// React Three Fiber prerelease. A peer the workspace does not install keeps its floor.
if (values['workspace-peers']) {
  for (const name of Object.keys(versions)) {
    const installed = await readFile(join(source, 'node_modules', name, 'package.json'), 'utf8').catch(
      (error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
        throw error;
      },
    );
    if (installed !== null) versions[name] = JSON.parse(installed).version;
  }
}
for (const [option, name] of Object.entries({
  three: 'three',
  fiber: '@react-three/fiber',
  react: 'react',
  typegpu: 'typegpu',
})) {
  const override = values[option as 'three' | 'fiber' | 'react' | 'typegpu'];
  if (override !== undefined) versions[name] = override;
}

async function run(command: string, args: string[], cwd: string, env = process.env): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', env });
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`))));
  });
}

const cache = join(workspace, '.cache/peer-versions');
await mkdir(cache, { recursive: true });
const consumer = await mkdtemp(join(cache, 'consumer-'));
const glyph = join(consumer, 'packages/glyph');
const example = join(consumer, 'packages/glyph-example-raster');
try {
  if (!values.prebuilt) await run('pnpm', ['--filter', '@pmndrs/glyph', 'build'], workspace);
  await Promise.all([mkdir(glyph, { recursive: true }), mkdir(example, { recursive: true })]);
  for (const name of ['bin', 'src', 'dist', 'tests'])
    await cp(join(source, name), join(glyph, name), { recursive: true });
  for (const name of [
    'tsconfig.json',
    'tsconfig.types.json',
    'tsconfig.slug-shaders.json',
    'tsconfig.dist-peer-declarations.json',
  ]) {
    await cp(join(source, name), join(glyph, name));
  }
  for (const name of ['src', 'tests']) await cp(join(exampleSource, name), join(example, name), { recursive: true });
  for (const name of ['tsconfig.json', 'tsconfig.build.json']) await cp(join(exampleSource, name), join(example, name));
  await cp(join(workspace, 'tsconfig.base.json'), join(consumer, 'tsconfig.base.json'));
  await symlink(join(workspace, 'benches'), join(consumer, 'benches'), 'dir');
  await symlink(join(workspace, 'apps'), join(consumer, 'apps'), 'dir');
  await writeFile(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  // @pixi/react 9.0.0 still declares @pixi/3d ^0.1.0, which strict peers refuse beside the 0.2 this package needs.
  // The rule names that one edge, so every other unmet peer still fails the install. Delete it once a release admits 0.2.
  await writeFile(
    join(consumer, 'pnpm-workspace.yaml'),
    [
      'packages:',
      '  - packages/glyph',
      '  - packages/glyph-example-raster',
      'minimumReleaseAge: 0',
      'peerDependencyRules:',
      '  allowedVersions:',
      "    '@pixi/react@9.0.0>@pixi/3d': '>=0.2.0 <0.3'",
      '',
    ].join('\n'),
  );
  // The consumers run the prebuilt `dist`, which the TypeGPU build plugin has already compiled. The plugin's own
  // `typegpu` peer follows the workspace toolchain, not the floors under test, so it stays out of the consumer.
  const withoutBuildPlugin = (dependencies: Record<string, string>): Record<string, string> =>
    Object.fromEntries(Object.entries(dependencies).filter(([name]) => name !== 'unplugin-typegpu'));
  await writeFile(
    join(glyph, 'package.json'),
    JSON.stringify(
      {
        ...manifest,
        devDependencies: {
          ...withoutBuildPlugin(manifest.devDependencies),
          ...versions,
          'react-dom': versions.react,
          '@types/react': `${versions.react?.split('.').slice(0, 2).join('.')}.0`,
          // v9's test renderer has an independent release sequence from Fiber.
          '@react-three/test-renderer': versions['@react-three/fiber']?.startsWith('9.')
            ? '9.1.1'
            : versions['@react-three/fiber'],
        },
      },
      null,
      2,
    ),
  );
  await writeFile(
    join(example, 'package.json'),
    JSON.stringify(
      {
        ...exampleManifest,
        devDependencies: {
          ...withoutBuildPlugin(exampleManifest.devDependencies),
          three: versions.three,
          typegpu: versions.typegpu,
        },
      },
      null,
      2,
    ),
  );
  console.log('Checking peer versions:', versions, '\nConsumer:', consumer);
  await run('pnpm', ['install', '--ignore-scripts', '--no-frozen-lockfile', '--strict-peer-dependencies'], consumer);
  for (const project of ['tsconfig.slug-shaders.json', 'tsconfig.types.json', 'tsconfig.dist-peer-declarations.json']) {
    await run('pnpm', ['exec', 'tsc', '-p', project, '--noEmit'], glyph);
  }
  await run('pnpm', ['exec', 'tsc', '-p', 'tsconfig.json', '--noEmit'], example);
  // React exports `Activity` since 19.2.
  const activity = Number(versions.react?.split('.')[1]) >= 2 ? ['tests/integration/react-activity.test.mjs'] : [];
  await run(
    process.execPath,
    [
      '--test',
      'tests/package/slug-shader-source.test.mjs',
      'tests/package/typegpu-bitmap.test.mjs',
      'tests/package/typegpu-bitmap-parity.test.mjs',
      'tests/package/typegpu-three-authority.test.mjs',
      'tests/integration/three-shader.test.mjs',
      // The workspace tests run on the newest Three; this is where the r185/r186 storage-release path runs.
      'tests/integration/three-v1.test.mjs',
      'tests/integration/react-lease-lifecycle.test.mjs',
      ...activity,
      'tests/integration/react-init-retry.test.mjs',
      'tests/integration/react-init-app-retry.test.mjs',
      'tests/integration/text-mutation-span-alignment.test.mjs',
    ],
    glyph,
    { ...process.env, PMNDRS_GLYPH_R3F_ENTRY: 'root' },
  );
  const fiberV10 = versions['@react-three/fiber']?.startsWith('10.') === true;
  const entries = fiberV10 ? ['root', 'webgpu'] : ['root'];
  if (entries.includes('webgpu')) {
    await run(
      process.execPath,
      [
        '--test',
        'tests/integration/react-lease-lifecycle.test.mjs',
        ...activity,
        'tests/integration/react-init-retry.test.mjs',
        'tests/integration/react-init-app-retry.test.mjs',
        'tests/integration/text-mutation-span-alignment.test.mjs',
      ],
      glyph,
      { ...process.env, PMNDRS_GLYPH_R3F_ENTRY: 'webgpu' },
    );
  }
  if (values.browser) {
    await checkReactBrowser(glyph, entries, fiberV10 ? 'renderer' : 'gl', values['software-gpu']);
  }
} finally {
  await rm(consumer, { recursive: true, force: true });
}
