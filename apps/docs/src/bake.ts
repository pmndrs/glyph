import { bitmap, glyph, GlyphError, msdf, slug, type FontFaceSelection, type RasterKey } from '@pmndrs/glyph';
import { bakeFontInWorker } from '@pmndrs/glyph/runtime-bake';

import letterUrl from '../assets/one-letter.ttf?url';
import { commandOf, contentsOf, featuresOf, rangesOf, sizesOf, type Wish } from './bake-file.js';
import { baked, forget, keep, tell } from './baked.js';
import { handle } from './lib.js';

type Raster = NonNullable<Parameters<typeof bakeFontInWorker>[0]['rasters']>[number];
type Format = typeof slug | typeof msdf | ReturnType<typeof bitmap>;
interface Asked {
  readonly name: string;
  readonly format: Format;
  readonly raster: Omit<Raster, 'rasterKey'>;
}

const identity = ({ kind, extension, version }: Omit<Raster, 'rasterKey' | 'descriptor'>) => ({
  kind,
  extension,
  version,
});
function formatsOf(wish: Wish): Asked[] {
  const all: Asked[] = [];
  // In the order the command line bakes them, so that its file is the same to the byte.
  if (wish.bitmap) {
    const strikes = sizesOf(wish.sizes);
    const format = bitmap({ strikes });
    all.push({
      name: 'Bitmap',
      format,
      raster: { ...identity(bitmap), descriptor: { ...bitmap.descriptor({ strikes }) } },
    });
  }
  if (wish.msdf)
    all.push({
      name: 'MSDF',
      format: msdf,
      raster: { ...identity(msdf), descriptor: { ...msdf.descriptor(undefined) } },
    });
  if (wish.slug)
    all.push({
      name: 'Slug',
      format: slug,
      raster: { ...identity(slug), descriptor: { ...slug.descriptor(undefined) } },
    });
  if (all.length === 0) throw new Error('Choose at least one format.');
  return all;
}

/** The largest font Glyph opens, in bytes. */
const LARGEST = 64 * 1024 * 1024;
const keys = new Map<string, Promise<RasterKey>>();
/**
 * The key the baker wants with each format. The library works it out and has no call that hands it over, but a font
 * it baked by itself tells its own: so it bakes one full stop in that format.
 */
function keyOf({ format, raster }: Asked): Promise<RasterKey> {
  const name = JSON.stringify(raster);
  let key = keys.get(name);
  if (key === undefined) {
    key = (async () => {
      const letter = new Blob([await (await fetch(letterUrl)).arrayBuffer()], { type: 'font/ttf' });
      const face = glyph.fontFace(letter, { format });
      try {
        await face.load();
        const [{ rasters }] = await face.clone();
        return rasters[0]!.rasterKey as RasterKey;
      } finally {
        face.dispose();
      }
    })();
    keys.set(name, key);
    key.catch(() => keys.delete(name));
  }
  return key;
}

/** Bakes a font in the worker and puts it on the page. What was there before is freed first. */
export async function bake(file: File, wish: Wish): Promise<void> {
  forget();
  const stop = new AbortController();
  const { signal } = stop;
  keep(() => stop.abort());
  let face: { load(): Promise<unknown>; dispose(): void } | undefined;
  try {
    const formats = formatsOf(wish);
    const [unicodeRanges, layoutFeatures] = [rangesOf(wish.ranges), featuresOf(wish.features)];
    tell({ at: 'baking', said: 'Starting the baker' });
    const rasters = await Promise.all(formats.map(async (one) => ({ ...one.raster, rasterKey: await keyOf(one) })));
    const source = new Uint8Array(await file.arrayBuffer());
    signal.throwIfAborted();
    // Each format counts its own glyphs from nothing, one format after another.
    let [index, last] = [0, 0];
    const made = await bakeFontInWorker({
      source,
      sourceUrl: 'memory://chosen-font',
      ...(unicodeRanges === undefined ? {} : { unicodeRanges }),
      ...(layoutFeatures === undefined ? {} : { layoutFeatures }),
      rasters,
      signal,
      onProgress({ phase, completed, total }) {
        if (phase === 'baking') tell({ part: 0.05, said: 'Reading the font' });
        if (phase === 'packaging') tell({ part: 1, said: 'Writing the file' });
        if (phase !== 'rasterizing') return;
        if (completed < last) index = Math.min(index + 1, formats.length - 1);
        last = completed;
        const done = completed / total;
        tell({
          part: 0.05 + (0.95 * (index + done)) / formats.length,
          said: `${formats[index]!.name} ${Math.floor(done * 100)}%`,
        });
      },
    });
    if (made.byteLength > LARGEST)
      throw new Error(
        `The baked font is ${Math.round(made.byteLength / 1e6)} MB, and Glyph opens ${Math.floor(LARGEST / 1e6)} MB at most. Name fewer characters, or choose Slug.`,
      );
    const bytes = new Uint8Array(made.buffer as ArrayBuffer, made.byteOffset, made.byteLength);
    const blob = new Blob([bytes], { type: 'model/gltf-binary' });
    const declared = glyph.fontFace(blob, { format: formats.map(({ format }) => format) as [Format, ...Format[]] });
    face = declared;
    await declared.load();
    signal.throwIfAborted();
    const name = `${file.name.replace(/\.[^.]+$/u, '')}.font.glb`;
    const url = URL.createObjectURL(blob);
    keep(() => {
      URL.revokeObjectURL(url);
      declared.dispose();
    });
    const selections = declared as unknown as Readonly<Record<string, FontFaceSelection>>;
    const fonts = formats.map(({ raster }) => selections[raster.kind]!);
    tell({
      at: 'ready',
      said: 'Ready',
      fonts,
      names: formats.map((one) => one.name),
      file: {
        name,
        command: commandOf(file.name, name, wish),
        url,
        holds: contentsOf(bytes),
      },
    });
    write(sampleOf(fonts[0]!));
  } catch (error) {
    face?.dispose();
    if (signal.aborted) return;
    forget();
    const why = error instanceof Error ? error.message : String(error);
    tell({
      at: 'failed',
      said: 'Not baked',
      why:
        error instanceof GlyphError ? `This font could not be baked. It may be damaged. The baker says: ${why}` : why,
    });
  }
}

/** Sets the text the font is shown with. */
export function write(text: string): void {
  const [font] = baked().fonts;
  tell({ text, missing: font === undefined ? 0 : missingIn(font, text) });
}
function missingIn(font: FontFaceSelection, text: string): number {
  const line = handle.createText({ font, text } as never);
  const { missingGlyphCount } = line.measure();
  line.dispose();
  return missingGlyphCount;
}
/** A word in each script the font has, so that it is met in its own. */
const SAMPLES = [
  'Hamburg',
  'مرحبا بالعالم',
  'नमस्ते दुनिया',
  'שלום',
  'สวัสดี',
  'Привет',
  'こんにちは',
  '한글',
  '你好',
  '0123',
];
const sampleOf = (font: FontFaceSelection): string =>
  SAMPLES.filter((one) => missingIn(font, one) === 0)
    .slice(0, 3)
    .join(' ');
