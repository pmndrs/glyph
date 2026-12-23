import assert from 'node:assert/strict';
import test from 'node:test';
import { constants, zstdCompressSync } from 'node:zlib';

import { unzstdRaster } from '../../dist/internal/raster-unzstd.js';

/** Every part of a frame the decoder has a branch for, as `describe` names them. */
const PARTS = [
  ...['size 0', 'size 1', 'size 2', 'size 4', 'window', 'checksum'],
  ...['raw block', 'repeated block', 'compressed block'],
  ...['raw literals', 'repeated literals', 'tree of nibbles', 'tree of codes', 'earlier tree', '1 stream', '4 streams'],
  ...['no sequences', '1-byte count', '2-byte count', '3-byte count'],
  ...['literal lengths', 'offsets', 'match lengths'].flatMap((table) =>
    ['default', 'one symbol', 'described', 'earlier'].map((mode) => `${mode} ${table}`),
  ),
];

test('the Zstandard decoder agrees with libzstd on every part of a frame', async () => {
  const seen = new Set();
  for (const { data, parameters } of samples()) {
    const frame = compress(data, parameters);
    describe(frame, seen);
    const decoded = await unzstdRaster(frame, data.length, 'sample');
    assert.equal(Buffer.compare(decoded, data), 0, JSON.stringify([data.length, parameters]));
  }
  assert.deepEqual([...seen].sort(), [...PARTS].sort());
});

test('a damaged Zstandard frame is refused, or still holds the same data', async () => {
  const random = generator(0x5eed);
  const { ZSTD_c_checksumFlag, ZSTD_c_contentSizeFlag } = constants;
  const refuses = (bytes, length) => assert.rejects(unzstdRaster(bytes, length, 'sample'), refusal);
  let refused = 0;
  for (const { data, parameters } of samples()) {
    if (data.length > 20_000) continue;
    const frame = compress(data, { ...parameters, [ZSTD_c_checksumFlag]: 1 });
    await refuses(frame.subarray(0, random(frame.length)), data.length);
    await refuses(Buffer.concat([frame, Buffer.from([random(256)])]), data.length);
    for (let round = 0; round < 12; round += 1) {
      const bytes = Buffer.from(frame);
      // Half of the damage goes to the start, where the headers and tables are.
      for (let edits = 1 + random(3); edits > 0; edits -= 1) {
        bytes[random(random(2) === 0 ? Math.min(64, bytes.length) : bytes.length)] = random(256);
      }
      const decoded = await unzstdRaster(bytes, data.length, 'sample').catch((error) => {
        // A trap would be another kind of error.
        assert.ok(refusal(error), String(error));
        refused += 1;
      });
      if (decoded !== undefined) assert.equal(Buffer.compare(decoded, data), 0);
    }
    // Neither its size nor its checksum tells the decoder that this one holds another amount of data.
    const plain = compress(data, { ...parameters, [ZSTD_c_checksumFlag]: 0, [ZSTD_c_contentSizeFlag]: 0 });
    for (const bytes of [frame, plain]) {
      await refuses(bytes, data.length + 1);
      if (data.length > 0) await refuses(bytes, data.length - 1);
    }
    // The same frame, naming the dictionary 1.
    const at = (frame[4] & 32) === 0 ? 6 : 5;
    const dictionary = Buffer.concat([frame.subarray(0, at), Buffer.from([1]), frame.subarray(at)]);
    dictionary[4] |= 1;
    await refuses(dictionary, data.length);
  }
  assert.ok(refused > 1000, `${refused} refused`);
});

function refusal(error) {
  return error instanceof TypeError && error.message.startsWith('invalid compressed sample');
}

/** One frame: Node writes a second, empty one after a frame that exactly fills its output chunk. */
function compress(data, params) {
  return zstdCompressSync(data, { chunkSize: data.length + 4096, params });
}

/** A deterministic source of integers below `limit`. */
function generator(seed) {
  let state = seed;
  return (limit) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % limit;
  };
}

function* samples() {
  const random = generator(0x9e3779b9);
  const { ZSTD_c_compressionLevel, ZSTD_c_checksumFlag, ZSTD_c_contentSizeFlag, ZSTD_c_windowLog, ZSTD_c_minMatch } =
    constants;
  const lengths = [0, 1, 2, 7, 40, 200, 255, 256, 300, 1500, 9000, 66_000, 300_000];
  for (const length of lengths) {
    for (const symbols of [1, 2, 9, 60, 256]) {
      // Literals of a skewed alphabet, with matches of every distance and length between them.
      for (const matches of [0, 1, 4]) {
        const data = new Uint8Array(length);
        for (let at = 0; at < length; ) {
          if (at > 0 && random(5) < matches) {
            const distance = 1 + random(Math.min(at, [4, 60, 70_000][random(3)]));
            for (let left = 3 + random([6, 60, 2000][random(3)]); left > 0 && at < length; left -= 1, at += 1) {
              data[at] = data[at - distance];
            }
          } else {
            data[at] = random(1 + random(symbols));
            at += 1;
          }
        }
        yield {
          data,
          parameters: {
            [ZSTD_c_compressionLevel]: [-5, 1, 3, 9, 19][random(5)],
            [ZSTD_c_checksumFlag]: random(2),
            [ZSTD_c_contentSizeFlag]: Number(random(4) > 0),
            ...(random(4) === 0 ? { [ZSTD_c_windowLog]: 12 } : {}),
          },
        };
      }
    }
  }
  // Data that does not compress, in lengths whose frame and output together end at, before and after the end of a page
  // of memory: nothing may be read past it.
  for (let length = 32_752; length < 32_768; length += 1) {
    yield { data: Uint8Array.from({ length }, () => random(256)), parameters: { [ZSTD_c_checksumFlag]: 1 } };
  }
  // Text of three-byte words: 1000 of them make more than 32,512 sequences in one block, and with 30 the offsets of one
  // block suit the next.
  for (const count of [30, 1000]) {
    const words = Array.from({ length: count }, () => [random(256), random(256), random(256)]);
    yield {
      data: Uint8Array.from(Array.from({ length: 120_000 }, () => words[random(count)]).flat()),
      parameters: { [ZSTD_c_compressionLevel]: 19, [ZSTD_c_minMatch]: 3 },
    };
  }
  // Every literal after the first block is the same byte, between pieces of that block.
  const noise = Array.from({ length: 131_072 }, () => random(256));
  const pieces = Array.from({ length: 3000 }, () => {
    const start = random(100_000);
    return [0xaa, ...noise.slice(start, start + 30)];
  });
  yield { data: Uint8Array.from([...noise, ...pieces.flat()]), parameters: { [ZSTD_c_compressionLevel]: 19 } };
}

/** Adds the parts a valid frame is made of to `seen`. */
function describe(frame, seen) {
  const descriptor = frame[4];
  const single = (descriptor & 32) !== 0;
  if (!single) seen.add('window');
  if ((descriptor & 4) !== 0) seen.add('checksum');
  const size = [single ? 1 : 0, 2, 4, 8][descriptor >> 6];
  seen.add(`size ${size}`);
  let at = 5 + (single ? 0 : 1) + size;
  for (let last = false; !last; ) {
    const header = frame.readUIntLE(at, 3);
    const type = (header >> 1) & 3;
    last = (header & 1) !== 0;
    at += 3;
    seen.add(['raw block', 'repeated block', 'compressed block'][type]);
    if (type === 2) describeBlock(frame, at, seen);
    at += type === 1 ? 1 : header >> 3;
  }
}

function describeBlock(frame, start, seen) {
  let at = start;
  const kind = frame[at] & 3;
  const format = (frame[at] >> 2) & 3;
  if (kind < 2) {
    const width = [1, 2, 1, 3][format];
    const size = Math.floor(frame.readUIntLE(at, width) / (width === 1 ? 8 : 16));
    seen.add(['raw literals', 'repeated literals'][kind]);
    at += width + (kind === 0 ? size : 1);
  } else {
    const [width, bits] = [
      [3, 10],
      [3, 10],
      [4, 14],
      [5, 18],
    ][format];
    const compressed = Math.floor(frame.readUIntLE(at, width) / 2 ** (4 + bits));
    at += width;
    seen.add(format === 0 ? '1 stream' : '4 streams');
    seen.add(kind === 3 ? 'earlier tree' : frame[at] < 128 ? 'tree of codes' : 'tree of nibbles');
    at += compressed;
  }
  const count = frame[at];
  if (count === 0) {
    seen.add('no sequences');
    return;
  }
  const width = count < 128 ? 1 : count < 255 ? 2 : 3;
  seen.add(`${width}-byte count`);
  for (const [table, shift] of [
    ['literal lengths', 6],
    ['offsets', 4],
    ['match lengths', 2],
  ]) {
    seen.add(`${['default', 'one symbol', 'described', 'earlier'][(frame[at + width] >> shift) & 3]} ${table}`);
  }
}
