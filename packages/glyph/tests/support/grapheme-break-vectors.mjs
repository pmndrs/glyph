import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

const fixture = new URL('../fixtures/unicode-17.0.0/GraphemeBreakTest.txt.gz', import.meta.url);

/** How many vectors the authenticated Unicode 17 GraphemeBreakTest fixture holds. */
export const GRAPHEME_BREAK_VECTOR_COUNT = 766;

/**
 * The official Unicode 17 extended-grapheme vectors: each text with its expected boundaries as UTF-16
 * offsets, first and last included.
 */
export async function graphemeBreakVectors() {
  const contents = gunzipSync(await readFile(fixture)).toString('utf8');
  const vectors = [];
  for (const [index, source] of contents.split(/\r?\n/u).entries()) {
    const body = source.split('#', 1)[0]?.trim();
    if (!body) continue;
    const tokens = body.split(/\s+/u);
    const codePoints = [];
    const boundaries = [];
    let utf16Offset = 0;
    for (let cursor = 0; cursor < tokens.length; cursor += 2) {
      if (tokens[cursor] === '÷') boundaries.push(utf16Offset);
      const hexadecimal = tokens[cursor + 1];
      if (hexadecimal === undefined) break;
      const codePoint = Number.parseInt(hexadecimal, 16);
      codePoints.push(codePoint);
      utf16Offset += codePoint > 0xffff ? 2 : 1;
    }
    vectors.push({ line: index + 1, text: String.fromCodePoint(...codePoints), boundaries });
  }
  return vectors;
}
