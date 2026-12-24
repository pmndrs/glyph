import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type * as GlyphPackage from '@pmndrs/glyph';

import { bakeBitmapFixture, fixtureSources } from '../bake-fixture.ts';
import { consumerImportModule } from '../../../scripts/support/package-labs-dependencies.mts';

/** One installed consumer of the artifact under test: its Glyph runtime, ready to load fonts. */
export interface Consumer {
  /** Imports a module as an application in this consumer would: its own peers and Glyph's public `exports` map. */
  import<Module>(specifier: string): Promise<Module>;
  readonly glyph: typeof GlyphPackage.glyph;
  /** A Bitmap Inter face from fresh bytes, loaded before it returns; the caller disposes it. */
  loadFont(): Promise<GlyphFont>;
}

function bitmapFace(
  { bitmap, glyph }: Pick<typeof GlyphPackage, 'bitmap' | 'glyph'>,
  fontBytes: Uint8Array<ArrayBuffer>,
) {
  return glyph.fontFace(new Blob([fontBytes], { type: 'model/gltf-binary' }), {
    format: bitmap({ strikes: [16] }),
  });
}

export type GlyphFont = ReturnType<typeof bitmapFace>;

const consumers = new Map<string, Promise<Consumer>>();

/**
 * Opens the consumer the runner installed for this artifact. `GLYPH_LABS_PACKAGE_ROOT` names the pinned-peer consumer;
 * `GLYPH_LABS_FIBER_V9_PACKAGE_ROOT` names the same artifact installed beside React Three Fiber 9.
 */
export function openConsumer(line: 'pinned' | 'fiber-v9'): Promise<Consumer> {
  const variable = line === 'pinned' ? 'GLYPH_LABS_PACKAGE_ROOT' : 'GLYPH_LABS_FIBER_V9_PACKAGE_ROOT';
  const packageRoot = process.env[variable];
  if (packageRoot === undefined) {
    throw new Error(
      `${variable} must identify an installed @pmndrs/glyph package; run the adapters suite through Labs`,
    );
  }
  let opened = consumers.get(packageRoot);
  if (opened === undefined) {
    opened = open(packageRoot);
    consumers.set(packageRoot, opened);
  }
  return opened;
}

async function open(packageRoot: string): Promise<Consumer> {
  // The runner installs the artifact at <consumer>/node_modules/@pmndrs/glyph and writes the import module beside it.
  const consumerRoot = resolve(packageRoot, '../../..');
  const { importFromConsumer } = (await import(pathToFileURL(resolve(consumerRoot, consumerImportModule)).href)) as {
    importFromConsumer(specifier: string): Promise<unknown>;
  };
  const load = <Module>(specifier: string) => importFromConsumer(specifier) as Promise<Module>;
  const glyphPackage = await load<typeof GlyphPackage>('@pmndrs/glyph');
  const { glyph } = glyphPackage;
  // The Wasm runtime is a process singleton: every timed row runs after it initializes, cold rows included.
  await glyph.init();
  const fontBytes = await bakeBitmapFixture(packageRoot, fixtureSources.inter);
  return {
    import: load,
    glyph,
    async loadFont() {
      const face = bitmapFace(glyphPackage, fontBytes);
      await face.load();
      return face;
    },
  };
}
