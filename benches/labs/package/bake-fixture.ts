import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const fontsRoot = new URL('../../fixtures/fonts/', import.meta.url);

/** The source fonts the package benches draw with. */
export const fixtureSources = {
  inter: new URL('inter-v4.1/Inter-Regular.ttf', fontsRoot),
  dotGothic: new URL('dot-gothic-16/DotGothic16-Regular.ttf', fontsRoot),
  fredoka: new URL('fredoka-issue-216/Fredoka-Regular.ttf', fontsRoot),
};

/**
 * Bakes a Bitmap font with the installed package under test, so that a baseline never reads a file written by a newer
 * baker. Call it outside every timed section.
 */
export async function bakeBitmapFixture(
  packageRoot: string,
  input: URL,
  strikes: readonly [number, ...number[]] = [16],
  options: {
    readonly outlines?: boolean;
    readonly unicodeRanges?: readonly { readonly start: number; readonly end: number }[];
  } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const [{ bakeFont }, { bitmapBaker }] = await Promise.all([
    import(pathToFileURL(resolve(packageRoot, 'dist/node/bake.js')).href) as Promise<
      typeof import('@pmndrs/glyph/bake')
    >,
    import(pathToFileURL(resolve(packageRoot, 'dist/bakers/bitmap.js')).href) as Promise<
      typeof import('@pmndrs/glyph/bakers/bitmap')
    >,
  ]);
  const directory = await mkdtemp(join(tmpdir(), 'glyph-labs-fixture-'));
  try {
    const output = join(directory, 'fixture.font.glb');
    await bakeFont({
      input,
      output,
      font: { fontFaceIndex: 0, ...(options.outlines === true ? { outlines: true } : {}) },
      ...(options.unicodeRanges === undefined ? {} : { unicodeRanges: options.unicodeRanges }),
      rasters: [{ baker: bitmapBaker, packaging: { artifact: 'embedded' }, options: { strikes: [...strikes] } }],
    });
    return new Uint8Array(await readFile(output));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
