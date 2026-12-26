/**
 * Core consumers install offline and without the workspace lock, so they pin what a newer release could move off the
 * version the frozen lock provisions: suspend-react's React peer and ajv's `fast-deep-equal`.
 */
export function installedCoreDependencies(glyph: string) {
  return {
    '@pmndrs/glyph': glyph,
    react: '19.2.8',
    'fast-deep-equal': '3.1.3',
  } as const;
}

/** Runtime dependencies needed by every isolated installed-package Labs consumer. */
export function installedPackageDependencies(glyph: string) {
  return {
    ...installedCoreDependencies(glyph),
    three: '0.187.0',
    typegpu: '0.12.12',
  } as const;
}

/**
 * The React Three Fiber line an `adapters` consumer installs. `pinned` is the workspace's Fiber and test renderer;
 * `v9` is the package's declared Fiber 9 minimum with the v9 test renderer, whose releases are numbered separately.
 */
export type AdapterFiberLine = 'pinned' | 'v9';

const adapterFibers = {
  pinned: { '@react-three/fiber': '10.0.0-alpha.6', '@react-three/test-renderer': '10.0.0-alpha.6' },
  v9: { '@react-three/fiber': '9.7.0', '@react-three/test-renderer': '9.1.1' },
} as const satisfies Record<AdapterFiberLine, Record<string, string>>;

/**
 * Framework peers for the `adapters` suite, identical for baseline and candidate. Every line installs the same React,
 * Three and TypeGPU as the other suites; the pinned line adds Vue, Tres and the happy-dom host Tres mounts into.
 */
export function installedAdapterDependencies(glyph: string, fiber: AdapterFiberLine) {
  return {
    ...installedPackageDependencies(glyph),
    ...adapterFibers[fiber],
    ...(fiber === 'pinned' ? { vue: '3.5.46', '@tresjs/core': '5.12.0', 'happy-dom': '21.0.4' } : {}),
  };
}

/**
 * Written into every installed consumer. A bench imports through it, so `@pmndrs/glyph/react`, `vue` and every
 * peer resolve from that consumer with Node's ESM conditions and the package's public `exports` map, exactly as an
 * application importing them would, and never from the benchmark workspace.
 */
export const consumerImportModule = 'labs-consumer-import.mjs';
export const consumerImportSource = 'export const importFromConsumer = (specifier) => import(specifier);\n';
