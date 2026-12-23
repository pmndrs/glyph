/** Reads the color bitmaps of a font: `sbix`, and `CBDT` with its `CBLC`. */
import { GlyphError } from '../glyph-error.js';
import {
  OUTLINE_EVERYTHING,
  RECORD_HEADER_WORDS,
  RECORD_IMAGE,
  RECORD_MIRRORED,
  type ColorGlyphSource,
} from './record.js';

/** Text larger than this shows a strike enlarged. It is what fills a tile. */
const PIXELS_PER_EM = 120;
/** Pixels across or down an image, read before it is decoded. */
const MAX_IMAGE = 1024;

/** A place in the font: where a glyph's data starts and ends. */
type Span = readonly [start: number, end: number];

interface Strike {
  readonly pixelsPerEm: number;
  /** The glyph's data, or undefined when the strike has none. */
  span(glyph: number): Span | undefined;
}

/** A glyph's picture in pixels, y up, from `origin`. */
interface Picture {
  readonly left: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array;
  readonly mirrored: boolean;
  /** In font units, from the glyph's origin. */
  readonly origin: readonly [x: number, y: number];
  /** Names the bytes: the glyph that holds them. */
  readonly key: number;
}

/** The bitmap glyphs of a font, from the smallest strike that is large enough, or undefined when it has none. */
export function readBitmapFont(
  bytes: Uint8Array,
  fontFaceIndex: number,
  glyphCount: number,
): Required<ColorGlyphSource> | undefined {
  const font = new Font(bytes, fontFaceIndex);
  const picture = font.has('sbix')
    ? sbixPictures(font, glyphCount)
    : font.has('CBDT') && font.has('CBLC')
      ? bitmapPictures(font)
      : undefined;
  if (picture === undefined) return undefined;
  const unitsPerEm = font.u16(font.table('head')[0] + 18);
  const images = new Map<number, Uint8Array>();
  return {
    glyph(glyph) {
      const found = picture(glyph);
      if (found === undefined) return undefined;
      const { pixelsPerEm, left, bottom, width, height, mirrored, key, origin } = found;
      images.set(key, found.bytes);
      const record = new Uint32Array(RECORD_HEADER_WORDS);
      const floats = new Float32Array(record.buffer);
      const units = unitsPerEm / pixelsPerEm;
      record[0] = RECORD_IMAGE;
      const [x, y] = [origin[0] + left * units, origin[1] + bottom * units];
      floats.set([unitsPerEm, x, y, x + width * units, y + height * units], 1);
      record.set([mirrored ? RECORD_MIRRORED : 0, key, OUTLINE_EVERYTHING], 6);
      floats[10] = pixelsPerEm;
      return record;
    },
    outline() {
      throw new GlyphError('artifact-invalid', 'a bitmap font names no outlines');
    },
    image(key) {
      const image = images.get(key) ?? picture(key)?.bytes;
      if (image === undefined) throw new GlyphError('artifact-invalid', `the font has no image ${key}`);
      return image;
    },
  };
}

/** Big-endian reads that refuse to leave the font. */
class Font {
  readonly bytes: Uint8Array;
  readonly #view: DataView;
  readonly #tables = new Map<string, Span>();

  constructor(bytes: Uint8Array, fontFaceIndex: number) {
    this.bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const start = this.tag(0) === 'ttcf' ? this.u32(12 + fontFaceIndex * 4) : 0;
    const count = this.u16(start + 4);
    for (let index = 0; index < count; index += 1) {
      const at = start + 12 + index * 16;
      const from = this.u32(at + 8);
      this.#tables.set(this.tag(at), [from, from + this.u32(at + 12)]);
    }
  }

  has(tag: string): boolean {
    return this.#tables.has(tag);
  }

  table(tag: string): Span {
    const found = this.#tables.get(tag);
    if (found === undefined || found[1] > this.bytes.length) throw damaged(`its ${tag} table is missing or cut short`);
    return found;
  }

  #within(at: number, length: number): number {
    if (at < 0 || at + length > this.bytes.length) throw damaged('a table points outside it');
    return at;
  }

  tag(at: number): string {
    return String.fromCharCode(...this.bytes.subarray(this.#within(at, 4), at + 4));
  }
  u8(at: number): number {
    return this.#view.getUint8(this.#within(at, 1));
  }
  i8(at: number): number {
    return this.#view.getInt8(this.#within(at, 1));
  }
  u16(at: number): number {
    return this.#view.getUint16(this.#within(at, 2));
  }
  i16(at: number): number {
    return this.#view.getInt16(this.#within(at, 2));
  }
  u32(at: number): number {
    return this.#view.getUint32(this.#within(at, 4));
  }
  slice([start, end]: Span): Uint8Array {
    return this.bytes.subarray(this.#within(start, Math.max(end - start, 0)), end);
  }
}

const damaged = (reason: string) =>
  new GlyphError('artifact-invalid', `the font's color bitmaps cannot be read: ${reason}`);
const refused = (glyph: number, reason: string) =>
  new GlyphError('format-unavailable', `color glyph ${glyph} ${reason}`);

type Pictures = (glyph: number) => (Picture & { readonly pixelsPerEm: number }) | undefined;

/** The strikes that have the glyph, the nearest that is not smaller than wanted first, then the largest of the rest. */
function chosen(strikes: readonly Strike[], glyph: number): (Strike & { readonly at: Span }) | undefined {
  let best: (Strike & { readonly at: Span }) | undefined;
  for (const strike of strikes) {
    const { pixelsPerEm } = strike;
    if (
      best !== undefined &&
      (best.pixelsPerEm >= PIXELS_PER_EM
        ? pixelsPerEm < PIXELS_PER_EM || pixelsPerEm >= best.pixelsPerEm
        : pixelsPerEm <= best.pixelsPerEm)
    )
      continue;
    const at = strike.span(glyph);
    if (at !== undefined) best = { pixelsPerEm, span: strike.span, at };
  }
  return best;
}

function sbixPictures(font: Font, glyphCount: number): Pictures {
  const [start] = font.table('sbix');
  if ((font.u16(start + 2) & 2) !== 0) {
    throw new GlyphError(
      'format-unavailable',
      'the font asks for outlines over its sbix images, which are not drawn yet',
    );
  }
  const strikes = Array.from({ length: font.u32(start + 4) }, (_, index): Strike => {
    const strike = start + font.u32(start + 8 + index * 4);
    return {
      pixelsPerEm: font.u16(strike),
      span(glyph) {
        if (glyph >= glyphCount) return undefined;
        const [from, to] = [font.u32(strike + 4 + glyph * 4), font.u32(strike + 8 + glyph * 4)];
        return to > from ? [strike + from, strike + to] : undefined;
      },
    };
  });
  return (glyph) => {
    const strike = chosen(strikes, glyph);
    if (strike === undefined) return undefined;
    const { pixelsPerEm } = strike;
    let [at, key, mirrored] = [strike.at, glyph, false];
    const [left, bottom] = [font.i16(at[0]), font.i16(at[0] + 2)];
    let type = font.tag(at[0] + 4);
    // `flip` is Apple's own: the picture of another glyph, mirrored left to right.
    if (type === 'dupe' || type === 'flip') {
      mirrored = type === 'flip';
      key = font.u16(at[0] + 8);
      const other = strike.span(key);
      if (other === undefined) throw refused(glyph, `repeats glyph ${key}, which has no image`);
      at = other;
      type = font.tag(at[0] + 4);
    }
    const bytes = font.slice([at[0] + 8, at[1]]);
    if (type !== 'png ' && type !== 'jpg ') throw refused(glyph, `is an sbix graphic of type "${type}"`);
    return {
      ...imageSize(glyph, bytes),
      pixelsPerEm,
      left,
      bottom,
      bytes,
      mirrored,
      key,
      origin: outlineCorner(font, glyph),
    };
  };
}

/**
 * The lower left corner of the glyph's `glyf` outline, from which Core Text and FreeType place its `sbix` image; the
 * specification names the glyph's origin instead. The two are the same in fonts whose outlines are empty.
 */
function outlineCorner(font: Font, glyph: number): readonly [x: number, y: number] {
  if (!font.has('glyf') || !font.has('loca')) return [0, 0];
  const [glyf] = font.table('glyf');
  const [loca] = font.table('loca');
  const long = font.u16(font.table('head')[0] + 50) === 1;
  const place = (index: number) => (long ? font.u32(loca + index * 4) : font.u16(loca + index * 2) * 2);
  const at = place(glyph);
  if (place(glyph + 1) <= at) return [0, 0];
  // An outline is moved so that its left edge lies at its left side bearing.
  const measured = font.u16(font.table('hhea')[0] + 34);
  const [hmtx] = font.table('hmtx');
  const bearing = glyph < measured ? hmtx + glyph * 4 + 2 : hmtx + measured * 4 + (glyph - measured) * 2;
  return [font.i16(bearing), font.i16(glyf + at + 4)];
}

function bitmapPictures(font: Font): Pictures {
  const [start] = font.table('CBLC');
  const [data] = font.table('CBDT');
  interface Subtable {
    readonly first: number;
    readonly last: number;
    readonly at: number;
  }
  const strikes = Array.from({ length: font.u32(start + 4) }, (_, index) => {
    const strike = start + 8 + index * 48;
    const list = start + font.u32(strike);
    const subtables = Array.from({ length: font.u32(strike + 8) }, (_entry, entry): Subtable => {
      const at = list + entry * 8;
      return { first: font.u16(at), last: font.u16(at + 2), at: list + font.u32(at + 4) };
    });
    /** Where the glyph's data lies, in which format, and where its measures are when the data has none. */
    const find = (glyph: number) => {
      const subtable = subtables.find(({ first, last }) => glyph >= first && glyph <= last);
      if (subtable === undefined) return undefined;
      const { at, first } = subtable;
      const [indexFormat, format, offset] = [font.u16(at), font.u16(at + 2), data + font.u32(at + 4)];
      const nth = glyph - first;
      const between = (from: number, to: number, measures?: number) =>
        to > from ? { format, span: [offset + from, offset + to] as Span, measures } : undefined;
      switch (indexFormat) {
        case 1:
          return between(font.u32(at + 8 + nth * 4), font.u32(at + 12 + nth * 4));
        case 3:
          return between(font.u16(at + 8 + nth * 2), font.u16(at + 10 + nth * 2));
        case 2: {
          const size = font.u32(at + 8);
          return between(size * nth, size * (nth + 1), at + 12);
        }
        case 4: {
          const count = font.u32(at + 8);
          for (let pair = 0; pair < count; pair += 1) {
            const entry = at + 12 + pair * 4;
            if (font.u16(entry) === glyph) return between(font.u16(entry + 2), font.u16(entry + 6));
          }
          return undefined;
        }
        case 5: {
          const size = font.u32(at + 8);
          const count = font.u32(at + 20);
          for (let place = 0; place < count; place += 1) {
            if (font.u16(at + 24 + place * 2) === glyph) return between(size * place, size * (place + 1), at + 12);
          }
          return undefined;
        }
        default:
          throw refused(glyph, `is listed by a CBLC index of format ${indexFormat}`);
      }
    };
    return {
      pixelsPerEm: font.u8(strike + 45),
      across: font.u8(strike + 44),
      find,
      span: (glyph: number) => find(glyph)?.span,
    };
  });
  return (glyph) => {
    const best = chosen(strikes, glyph);
    if (best === undefined) return undefined;
    const strike = strikes.find(({ span }) => span === best.span)!;
    const { format, span, measures } = strike.find(glyph)!;
    if (format !== 17 && format !== 18 && format !== 19) throw refused(glyph, `is a CBDT image of format ${format}`);
    if (strike.across !== strike.pixelsPerEm) throw refused(glyph, 'has a strike whose pixels are not square');
    if (format === 19 && measures === undefined) throw refused(glyph, 'has a CBDT image without measures');
    // Small and large measures start alike: height, width, left edge, upper edge.
    const from = format === 19 ? measures! : span[0];
    const at = span[0] + (format === 17 ? 5 : format === 18 ? 8 : 0);
    const bytes = font.slice([at + 4, at + 4 + font.u32(at)]);
    const size = imageSize(glyph, bytes);
    return {
      ...size,
      pixelsPerEm: strike.pixelsPerEm,
      left: font.i8(from + 2),
      bottom: font.i8(from + 3) - size.height,
      bytes,
      mirrored: false,
      origin: [0, 0],
      key: glyph,
    };
  };
}

/** The size a PNG or JPEG states, so that nothing of an unreasonable size is ever decoded. */
function imageSize(glyph: number, bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let size: { width: number; height: number } | undefined;
  if (bytes.length > 24 && view.getUint32(0) === 0x8950_4e47) {
    size = { width: view.getUint32(16), height: view.getUint32(20) };
  } else if (bytes.length > 4 && view.getUint16(0) === 0xffd8) {
    for (let at = 2; at + 9 < bytes.length; at += 2 + view.getUint16(at + 2)) {
      const marker = view.getUint16(at);
      if (marker < 0xff01) break;
      // A frame header: `C0` to `CF`, but for three that are tables.
      if (marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker)) {
        size = { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
        break;
      }
    }
  }
  if (size === undefined || size.width === 0 || size.height === 0) {
    throw refused(glyph, 'holds an image that is neither PNG nor JPEG');
  }
  if (size.width > MAX_IMAGE || size.height > MAX_IMAGE) {
    throw refused(glyph, `holds an image of ${size.width} by ${size.height} pixels; ${MAX_IMAGE} is the limit`);
  }
  return size;
}

/** Whether the font has color layers, which come before its bitmaps. */
export function hasColorLayers(bytes: Uint8Array, fontFaceIndex: number): boolean {
  return new Font(bytes, fontFaceIndex).has('COLR');
}
