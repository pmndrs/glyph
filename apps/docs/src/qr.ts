/**
 * A QR code as plain data, so anything may draw it: `rows[y][x]` is true where a module is dark. Bytes at error
 * level M, versions 1 to 10, which holds 213 bytes: more than an address needs.
 */
export interface Qr {
  readonly size: number;
  readonly rows: readonly (readonly boolean[])[];
}

/** For each version: error words per block, then how many blocks hold how many data words. */
const BLOCKS: readonly (readonly number[])[] = [
  [10, 1, 16],
  [16, 1, 28],
  [26, 1, 44],
  [18, 2, 32],
  [24, 2, 43],
  [16, 4, 27],
  [18, 4, 31],
  [22, 2, 38, 2, 39],
  [22, 3, 36, 2, 37],
  [26, 4, 43, 1, 44],
];
const ALIGN: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

// Arithmetic in the field the error words are worked out in.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let power = 0, value = 1; power < 255; power += 1) {
  EXP[power] = EXP[power + 255] = value;
  LOG[value] = power;
  value = (value * 2) ^ (value >= 128 ? 0x11d : 0);
}
const times = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!);

/** The error words that follow a block of data words. */
function errorWords(data: readonly number[], count: number): number[] {
  let divisor = [1];
  for (let power = 0; power < count; power += 1) {
    const next = Array.from({ length: divisor.length + 1 }, () => 0);
    divisor.forEach((term, at) => {
      next[at] = next[at]! ^ term;
      next[at + 1] = next[at + 1]! ^ times(term, EXP[power]!);
    });
    divisor = next;
  }
  const rest = Array.from({ length: count }, () => 0);
  for (const word of data) {
    const lead = word ^ rest.shift()!;
    rest.push(0);
    for (let at = 0; at < count; at += 1) rest[at] = rest[at]! ^ times(divisor[at + 1]!, lead);
  }
  return rest;
}

/** The remainder that guards the format and version bits. */
function guard(value: number, divisor: number, bits: number): number {
  let rest = value << bits;
  for (let at = 31 - Math.clz32(rest); at >= bits; at -= 1) if ((rest >> at) & 1) rest ^= divisor << (at - bits);
  return (value << bits) | rest;
}

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard a pattern is to read: runs, blocks, shapes that look like a finder, and an uneven share of dark. */
function penalty(grid: readonly boolean[][]): number {
  const size = grid.length;
  let total = 0;
  let dark = 0;
  for (let a = 0; a < size; a += 1)
    for (const line of [grid[a]!, grid.map((row) => row[a]!)]) {
      let run = 1;
      for (let b = 1; b <= size; b += 1) {
        if (b < size && line[b] === line[b - 1]) run += 1;
        else {
          if (run >= 5) total += run - 2;
          run = 1;
        }
      }
      const text = line.map((one) => (one ? '1' : '0')).join('');
      for (let b = 0; b + 11 <= size; b += 1) {
        const part = text.slice(b, b + 11);
        if (part === '10111010000' || part === '00001011101') total += 40;
      }
    }
  for (let y = 0; y < size; y += 1)
    for (let x = 0; x < size; x += 1) {
      if (grid[y]![x]) dark += 1;
      if (x + 1 < size && y + 1 < size) {
        const one = grid[y]![x];
        if (one === grid[y]![x + 1] && one === grid[y + 1]![x] && one === grid[y + 1]![x + 1]) total += 3;
      }
    }
  return total + Math.floor(Math.abs((dark * 20) / (size * size) - 10)) * 10;
}

export function qr(text: string): Qr {
  const bytes = [...new TextEncoder().encode(text)];
  const version = BLOCKS.findIndex(([, ...groups], index) => {
    let room = 0;
    for (let at = 0; at < groups.length; at += 2) room += groups[at]! * groups[at + 1]!;
    return bytes.length + (index + 1 >= 10 ? 3 : 2) <= room;
  });
  if (version < 0) throw new RangeError('that is more than a QR code here holds');
  const [errors, ...groups] = BLOCKS[version] as [number, ...number[]];
  const sizes: number[] = [];
  for (let at = 0; at < groups.length; at += 2) for (let n = 0; n < groups[at]!; n += 1) sizes.push(groups[at + 1]!);
  const room = sizes.reduce((sum, one) => sum + one, 0);

  // The words: what kind of data, how much, the data, an end mark, then filling.
  const bits: number[] = [];
  const put = (value: number, count: number): void => {
    for (let at = count - 1; at >= 0; at -= 1) bits.push((value >> at) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, version + 1 >= 10 ? 16 : 8);
  for (const byte of bytes) put(byte, 8);
  put(0, Math.min(4, room * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const words: number[] = [];
  for (let at = 0; at < bits.length; at += 8) words.push(Number.parseInt(bits.slice(at, at + 8).join(''), 2));
  for (let pad = 0; words.length < room; pad += 1) words.push(pad % 2 === 0 ? 0xec : 0x11);

  // Blocks are dealt out a word at a time, so a smudge costs each block a little rather than one block everything.
  const blocks: number[][] = [];
  for (let at = 0, from = 0; at < sizes.length; from += sizes[at]!, at += 1)
    blocks.push(words.slice(from, from + sizes[at]!));
  const guards = blocks.map((block) => errorWords(block, errors));
  const stream: number[] = [];
  for (let at = 0; at < Math.max(...sizes); at += 1)
    for (const block of blocks) if (at < block.length) stream.push(block[at]!);
  for (let at = 0; at < errors; at += 1) for (const one of guards) stream.push(one[at]!);

  const size = version * 4 + 21;
  const grid = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const fixed = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const mark = (x: number, y: number, dark: boolean): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    grid[y]![x] = dark;
    fixed[y]![x] = true;
  };
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ] as const)
    for (let dy = -4; dy <= 4; dy += 1)
      for (let dx = -4; dx <= 4; dx += 1) {
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        mark(cx + dx, cy + dy, ring !== 2 && ring !== 4);
      }
  const centres = ALIGN[version]!;
  for (const cy of centres)
    for (const cx of centres) {
      if (fixed[cy]![cx]) continue;
      for (let dy = -2; dy <= 2; dy += 1)
        for (let dx = -2; dx <= 2; dx += 1) mark(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  for (let at = 8; at < size - 8; at += 1) {
    if (!fixed[6]![at]) mark(at, 6, at % 2 === 0);
    if (!fixed[at]![6]) mark(6, at, at % 2 === 0);
  }
  mark(8, size - 8, true);
  // Room is kept for the format bits, which depend on the mask chosen last.
  for (let at = 0; at < 9; at += 1) {
    if (!fixed[8]![at]) mark(at, 8, false);
    if (!fixed[at]![8]) mark(8, at, false);
  }
  for (let at = 0; at < 8; at += 1) {
    mark(size - 1 - at, 8, false);
    mark(8, size - 1 - at, false);
  }
  if (version + 1 >= 7) {
    const told = guard(version + 1, 0x1f25, 12);
    for (let at = 0; at < 18; at += 1) {
      const dark = ((told >> at) & 1) === 1;
      mark(Math.floor(at / 3), size - 11 + (at % 3), dark);
      mark(size - 11 + (at % 3), Math.floor(at / 3), dark);
    }
  }

  // Data runs up and down in columns two wide, from the far corner, around whatever is fixed.
  const cells: [number, number][] = [];
  for (let right = size - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right -= 1;
    for (let step = 0; step < size; step += 1) {
      const y = up ? size - 1 - step : step;
      for (const x of [right, right - 1]) if (!fixed[y]![x]) cells.push([x, y]);
    }
  }
  cells.forEach(([x, y], at) => {
    grid[y]![x] = at < stream.length * 8 && ((stream[at >> 3]! >> (7 - (at & 7))) & 1) === 1;
  });

  let best: boolean[][] | undefined;
  let least = Infinity;
  for (const [number, mask] of MASKS.entries()) {
    const tried = grid.map((row) => [...row]);
    for (const [x, y] of cells) if (mask(x, y)) tried[y]![x] = !tried[y]![x];
    // Level M is 00, then the mask's number, guarded and scrambled so the bits are never all light.
    const told = guard(number, 0x537, 10) ^ 0x5412;
    for (let at = 0; at < 15; at += 1) {
      const dark = ((told >> at) & 1) === 1;
      // Once around the first finder, and once split between the other two.
      if (at < 6) tried[at]![8] = dark;
      else if (at < 8) tried[at + 1]![8] = dark;
      else if (at === 8) tried[8]![7] = dark;
      else tried[8]![14 - at] = dark;
      if (at < 8) tried[8]![size - 1 - at] = dark;
      else tried[size - 15 + at]![8] = dark;
    }
    const cost = penalty(tried);
    if (cost < least) [least, best] = [cost, tried];
  }
  return { size, rows: best! };
}
