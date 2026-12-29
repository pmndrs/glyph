/** What a visitor may ask of a bake, read from what they typed; and what is in the file that comes of it. */

/** Why a file cannot be baked, told from its first bytes, or nothing when it looks like a font. */
export function refusal(bytes: Uint8Array): string | undefined {
  const mark = String.fromCharCode(...bytes.subarray(0, 4));
  if (mark === 'wOFF' || mark === 'wOF2')
    return 'This is a WOFF file. Convert it to TTF or OTF first, then choose it again.';
  if (mark === 'glTF') return 'This font is baked already. Choose the TTF or OTF it was made from.';
  return ['\0\u0001\0\0', 'OTTO', 'true', 'ttcf'].includes(mark)
    ? undefined
    : 'This file is not a font. Choose a TTF or OTF file.';
}

const words = (text: string): string[] => text.split(/[\s,]+/u).filter((one) => one !== '');

/** `U+0020-007E, U+00E9` as ranges; nothing for the whole font. */
export function rangesOf(text: string): { start: number; end: number }[] | undefined {
  const ranges = words(text).map((one) => {
    const [, from, to = from] = /^U\+([\da-f]{1,6})(?:-(?:U\+)?([\da-f]{1,6}))?$/iu.exec(one) ?? [];
    const [start, end] = [Number.parseInt(from ?? '', 16), Number.parseInt(to ?? '', 16)];
    if (!(start <= end && end <= 0x10ffff))
      throw new Error(`“${one}” is not a range of characters. Write them like U+0020-007E, U+00E9.`);
    return { start, end };
  });
  return ranges.length === 0 ? undefined : ranges;
}

/** `smcp, -liga` as the words the baker takes; nothing for the usual set. */
export function featuresOf(text: string): string[] | undefined {
  const features = words(text);
  for (const [at, one] of features.entries())
    if (!(one === '*' && at === 0) && !/^[+-]?[\da-z]{4}$/iu.test(one))
      throw new Error(`“${one}” is not a feature. They have four letters: smcp adds one, -liga leaves one out.`);
  return features.length === 0 ? undefined : features;
}

/** `16, 32` as the sizes a bitmap font is drawn at, in pixels. */
export function sizesOf(text: string): [number, ...number[]] {
  const [first, ...rest] = new Set(words(text).map(Number));
  if (first === undefined) throw new Error('Name at least one bitmap size, such as 32.');
  for (const one of [first, ...rest])
    if (!(Number.isInteger(one) && one >= 1 && one <= 256))
      throw new Error('Bitmap sizes are whole numbers of pixels from 1 to 256, such as 16, 32.');
  return [first, ...rest];
}

const quoted = (word: string): string => (/^[\w./:=,+-]+$/u.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`);
const code = (point: number): string => point.toString(16).toUpperCase().padStart(4, '0');

/** What a visitor asks for, as they chose and typed it. */
export interface Wish {
  readonly slug: boolean;
  readonly msdf: boolean;
  readonly bitmap: boolean;
  readonly sizes: string;
  readonly ranges: string;
  readonly features: string;
}
/** The command that bakes the same file in a build. */
export function commandOf(input: string, output: string, wish: Wish): string {
  const [ranges, features] = [rangesOf(wish.ranges), featuresOf(wish.features)];
  return [
    'npx glyph bake',
    `--input ${quoted(input)}`,
    `--output ${quoted(output)}`,
    '--compression none',
    ...(wish.slug ? ['--slug'] : []),
    ...(wish.msdf ? ['--msdf'] : []),
    ...(wish.bitmap ? [`--bitmap ${sizesOf(wish.sizes).join(',')}`] : []),
    ...(ranges === undefined
      ? []
      : [`--unicodes ${ranges.map(({ start, end }) => `U+${code(start)}-${code(end)}`).join(',')}`]),
    ...(features === undefined ? [] : [`--layout-features ${quoted(features.join(','))}`]),
  ].join(' ');
}

export interface Contents {
  readonly bytes: number;
  readonly glyphs: number;
  /** How many bytes each part takes, under the name of the part. */
  readonly parts: readonly (readonly [name: string, bytes: number])[];
  /** Layout features the font has and the bake left out. */
  readonly dropped: readonly string[];
}
interface Gltf {
  readonly bufferViews: readonly { readonly byteLength: number }[];
  readonly extensions: Readonly<Record<string, unknown>> & {
    readonly PMNDRS_font: {
      readonly metrics: { readonly glyphCount: number };
      readonly layoutFeatures?: { readonly dropped?: readonly string[] };
    };
  };
}
const PARTS = [
  ['Shaping', 'PMNDRS_font'],
  ['Slug', 'PMNDRS_font_slug'],
  ['MSDF', 'PMNDRS_font_distance_field'],
  ['Bitmap', 'PMNDRS_font_bitmap'],
] as const;

/** What a baked font holds. It is a GLB, whose first part says in JSON what every other byte of it is for. */
export function contentsOf(glb: Uint8Array): Contents {
  const length = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
  const { bufferViews, extensions } = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))) as Gltf;
  const parts = PARTS.filter(([, name]) => name in extensions).map(([name, extension]) => {
    const used = new Set<number>();
    JSON.stringify(extensions[extension], (key, value: unknown) => {
      if (/bufferView$/iu.test(key) && typeof value === 'number') used.add(value);
      return value;
    });
    return [name, [...used].reduce((sum, view) => sum + bufferViews[view]!.byteLength, 0)] as const;
  });
  const { metrics, layoutFeatures } = extensions.PMNDRS_font;
  return { bytes: glb.byteLength, glyphs: metrics.glyphCount, parts, dropped: layoutFeatures?.dropped ?? [] };
}
