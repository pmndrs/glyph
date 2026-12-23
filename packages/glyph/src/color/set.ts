/** The records, outlines and images of a color font as one block of bytes: what a baked font carries. */
import { GlyphError } from '../glyph-error.js';
import {
  COMMAND_CLIP,
  COMMAND_FILL,
  COMMAND_WORDS,
  OUTLINE_EVERYTHING,
  RECORD_HEADER_WORDS,
  RECORD_IMAGE,
  RECORD_PAINTS,
  type ColorGlyphSource,
} from './record.js';

const MAGIC = 0x524c_4347;
const VERSION = 0;
const HEADER_WORDS = 5;
/** A key, the byte its content starts at and its length in bytes. */
const ENTRY_WORDS = 3;

/** Collects every glyph below `glyphCount` that has a record, with the outlines and images the records name. */
export function encodeColorSet(source: ColorGlyphSource, glyphCount: number): Uint8Array<ArrayBuffer> {
  const sections = [
    new Map<number, Uint8Array>(),
    new Map<number, Uint8Array>(),
    new Map<number, Uint8Array>(),
  ] as const;
  const [records, outlines, images] = sections;
  const bytesOf = ({ buffer, byteOffset, byteLength }: ArrayBufferView) =>
    new Uint8Array(buffer, byteOffset, byteLength);
  for (let glyph = 0; glyph < glyphCount; glyph += 1) {
    const record = source.glyph(glyph);
    if (record === undefined) continue;
    records.set(glyph, bytesOf(record));
    if (record[0] === RECORD_IMAGE) {
      const key = record[7]!;
      if (source.image === undefined)
        throw new GlyphError('artifact-invalid', `color glyph ${glyph} names an image of a font without images`);
      if (!images.has(key)) images.set(key, bytesOf(source.image(key)));
    }
    for (const key of outlinesOf(record)) if (!outlines.has(key)) outlines.set(key, bytesOf(source.outline(key)));
  }
  return joinSections(sections);
}

/** The keys of the outlines that a record names. */
function outlinesOf(record: Uint32Array): readonly number[] {
  const keys: number[] = [];
  if (record[0] === RECORD_IMAGE) keys.push(record[8]!);
  else if (record[0] === RECORD_PAINTS) {
    for (let index = 0; index < record[7]!; index += 1) {
      const at = RECORD_HEADER_WORDS + index * COMMAND_WORDS;
      const code = record[at]! & 0xff;
      if (code === COMMAND_FILL || code === COMMAND_CLIP) keys.push(record[at + 1]!);
    }
  }
  return keys.filter((key) => key !== OUTLINE_EVERYTHING);
}

function joinSections(sections: readonly ReadonlyMap<number, Uint8Array>[]): Uint8Array<ArrayBuffer> {
  const entries = sections.reduce((sum, section) => sum + section.size, 0);
  const aligned = (length: number) => Math.ceil(length / 4) * 4;
  let at = (HEADER_WORDS + entries * ENTRY_WORDS) * 4;
  const length = sections.reduce(
    (sum, section) => [...section.values()].reduce((total, content) => total + aligned(content.length), sum),
    at,
  );
  const bytes = new Uint8Array(length);
  const words = new Uint32Array(bytes.buffer);
  words.set([MAGIC, VERSION, ...sections.map(({ size }) => size)]);
  let entry = HEADER_WORDS;
  for (const section of sections) {
    for (const [key, content] of section) {
      words.set([key, at, content.length], entry);
      bytes.set(content, at);
      entry += ENTRY_WORDS;
      at += aligned(content.length);
    }
  }
  return bytes;
}

/** Reads what {@link encodeColorSet} wrote; the bytes must stay unchanged while the result is used. */
export function colorSetSource(input: Uint8Array): Required<ColorGlyphSource> & { readonly glyphs: Iterable<number> } {
  // Typed arrays over words need aligned bytes, which a view into a file does not promise.
  const bytes = input.byteOffset % 4 === 0 ? input : input.slice();
  const invalid = () => new GlyphError('artifact-invalid', 'the color glyphs of a baked font are damaged');
  if (bytes.length < HEADER_WORDS * 4) throw invalid();
  const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length >> 2);
  if (words[0] !== MAGIC || words[1] !== VERSION) throw invalid();
  let entry = HEADER_WORDS;
  const [records, outlines, images] = [words[2]!, words[3]!, words[4]!].map((count) => {
    if (entry + count * ENTRY_WORDS > words.length) throw invalid();
    const section = new Map<number, readonly [number, number]>();
    for (let index = 0; index < count; index += 1, entry += ENTRY_WORDS) {
      const [key, at, length] = words.subarray(entry, entry + ENTRY_WORDS) as unknown as [number, number, number];
      if (at % 4 !== 0 || at + length > bytes.length) throw invalid();
      section.set(key, [at, length]);
    }
    return section;
  }) as unknown as [Section, Section, Section];
  const content = (section: Section, key: number) => {
    const found = section.get(key);
    if (found === undefined) throw invalid();
    return [bytes.buffer as ArrayBuffer, bytes.byteOffset + found[0], found[1]] as const;
  };
  return {
    glyphs: records.keys(),
    glyph(glyph) {
      if (!records.has(glyph)) return undefined;
      const [buffer, at, length] = content(records, glyph);
      return new Uint32Array(buffer, at, length >> 2);
    },
    outline(key) {
      const [buffer, at, length] = content(outlines, key);
      return new Float32Array(buffer, at, length >> 2);
    },
    image: (key) => new Uint8Array(...content(images, key)),
  };
}

type Section = ReadonlyMap<number, readonly [at: number, length: number]>;
