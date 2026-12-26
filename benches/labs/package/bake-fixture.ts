import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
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
 *
 * Labs runs each case in a fresh process. When `GLYPH_LABS_FIXTURE_CACHE` names a directory, as the package runner does
 * for one run, the first process to ask writes the font there and the rest read it. Each installed package has its own
 * files. Without the directory every call bakes, so a rebuilt package never meets a font from an earlier build.
 */
export async function bakeBitmapFixture(...request: Parameters<typeof bake>): Promise<Uint8Array<ArrayBuffer>> {
  const cache = process.env.GLYPH_LABS_FIXTURE_CACHE;
  if (cache === undefined) return bake(...request);
  const [packageRoot, input, strikes = [16], options = {}] = request;
  const directory = join(cache, digest(packageRoot));
  const file = join(directory, `${digest(JSON.stringify([input.href, strikes, options]))}.font.glb`);
  try {
    return new Uint8Array(await readFile(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const bytes = await bake(...request);
  await mkdir(directory, { recursive: true });
  // A rename is atomic, so another process reads either nothing or the whole file.
  const partial = `${file}.${randomUUID()}`;
  await writeFile(partial, bytes);
  await rename(partial, file);
  return bytes;
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function bake(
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
