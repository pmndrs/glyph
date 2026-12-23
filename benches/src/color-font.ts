/**
 * Writes a TrueType font with `COLR` version 1 and `CPAL` tables from color glyph descriptions, so that the browser's
 * own font code draws the picture Glyph is compared with. Glyph `index` is the character `U+E000 + index`.
 */
import { path } from '@pmndrs/glyph/shape';
import {
  COMPOSITE_MODES,
  type ColorCommand,
  type ColorGlyphDescription,
  type ColorPaint,
  type ColorStop,
} from '@pmndrs/glyph/color';

/** Coordinates are written this much finer, so that rounding to whole font units does not show. */
const FINE = 16;
const TEXT_COLOR = 0xffff;
const FIRST_CHARACTER = 0xe000;

type Affine = readonly [number, number, number, number, number, number];
type Bytes = number[];

const u16 = (value: number): Bytes => [(value >> 8) & 255, value & 255];
const u24 = (value: number): Bytes => [(value >> 16) & 255, (value >> 8) & 255, value & 255];
const u32 = (value: number): Bytes => [(value >>> 24) & 255, (value >> 16) & 255, (value >> 8) & 255, value & 255];
const whole = (value: number): number => {
  if (Math.abs(value) > 0x7fff) throw new RangeError(`${value} does not fit a font coordinate`);
  return Math.round(value);
};
const units = (value: number): Bytes => u16(whole(value * FINE));
const f2dot14 = (value: number): Bytes => u16(whole(value * 0x4000));
const fixed = (value: number): Bytes => u32(Math.round(value * 0x1_0000));

function inverse([a, b, c, d, e, f]: Affine): Affine {
  const k = 1 / (a * d - b * c);
  return [d * k, -b * k, -c * k, a * k, (c * f - d * e) * k, (b * e - a * f) * k];
}

class ColorTable {
  readonly colors: string[] = [];
  readonly layers: Bytes[] = [];
  readonly #firstOutline: number;

  constructor(firstOutline: number) {
    this.#firstOutline = firstOutline;
  }

  #entry(color: ColorStop['color']): Bytes {
    if ('text' in color) return [...u16(TEXT_COLOR), ...f2dot14(color.text)];
    const bytes = color
      .slice(0, 3)
      .map((channel) => Math.round(channel * 255))
      .join();
    if (!this.colors.includes(bytes)) this.colors.push(bytes);
    return [...u16(this.colors.indexOf(bytes)), ...f2dot14(color[3])];
  }

  #paint(paint: ColorPaint): Bytes {
    if (paint.kind === 'solid') return [2, ...this.#entry(paint.color)];
    const line = [
      ['pad', 'repeat', 'reflect'].indexOf(paint.extend ?? 'pad'),
      ...u16(paint.stops.length),
      ...paint.stops.flatMap(({ offset, color }) => [...f2dot14(offset), ...this.#entry(color)]),
    ];
    const numbers =
      paint.kind === 'sweep'
        ? [
            ...paint.geometry.slice(0, 2).flatMap(units),
            ...paint.geometry.slice(2).flatMap((turn) => f2dot14(turn * 2 - 1)),
          ]
        : paint.geometry.flatMap(units);
    const format = { linear: 4, radial: 6, sweep: 8 }[paint.kind];
    return transformed(paint.transform, [format, ...u24(4 + numbers.length), ...numbers, ...line]);
  }

  /** What is inside a transformed outline, itself untransformed. */
  #inside(outline: number, transform: Affine | undefined, content: Bytes): Bytes {
    const placed = transform === undefined ? content : transformed(inverse(transform), content);
    return transformed(transform, [10, ...u24(6), ...u16(this.#firstOutline + outline), ...placed]);
  }

  /** The paint of a list of commands up to the pop that ends it. */
  list(commands: Iterator<ColorCommand>): Bytes {
    let drawn: Bytes[] = [];
    for (let next = commands.next(); next.done !== true && next.value.do !== 'pop'; next = commands.next()) {
      const command = next.value;
      if (command.do === 'fill') {
        const paint = this.#paint(command.paint);
        drawn.push(command.outline === undefined ? paint : this.#inside(command.outline, command.transform, paint));
      } else if (command.do === 'clip') {
        if (command.evenOdd === true) throw new Error('a font glyph has no even-odd rule');
        drawn.push(this.#inside(command.outline, command.transform, this.list(commands)));
      } else if (command.do === 'group') {
        const source = this.list(commands);
        const below = this.#stack(drawn);
        const mode = COMPOSITE_MODES.indexOf(command.mode);
        drawn = [[32, ...u24(8), mode, ...u24(8 + source.length), ...source, ...below]];
      }
    }
    return this.#stack(drawn);
  }

  #stack(drawn: readonly Bytes[]): Bytes {
    if (drawn.length === 1) return drawn[0]!;
    // A fully transparent solid stands for a layer in which nothing is drawn yet.
    if (drawn.length === 0) return [2, ...this.#entry([0, 0, 0, 0])];
    const first = this.layers.length;
    this.layers.push(...drawn);
    return [1, drawn.length, ...u32(first)];
  }
}

function transformed(matrix: Affine | undefined, content: Bytes): Bytes {
  if (matrix === undefined) return content;
  const [a, b, c, d, e, f] = matrix;
  return [12, ...u24(31), ...u24(7), ...[a, b, c, d, e * FINE, f * FINE].flatMap(fixed), ...content];
}

function outlineGlyph(d: string): Bytes {
  const { segments, contourEnds } = path(d);
  const points = Array.from({ length: segments.length / 6 }, (_, index) =>
    [0, 1, 2, 3].map((part) => whole(segments[index * 6 + part]! * FINE)),
  ).flatMap(([x, y, controlX, controlY]) => [
    { x: x!, y: y!, on: 1 },
    { x: controlX!, y: controlY!, on: 0 },
  ]);
  const xs = points.map(({ x }) => x);
  const ys = points.map(({ y }) => y);
  const steps = (values: number[]) => values.flatMap((value, index) => u16(whole(value - (values[index - 1] ?? 0))));
  return [
    ...u16(contourEnds.length),
    ...[Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].flatMap(u16),
    ...[...contourEnds].flatMap((end) => u16(end * 2 - 1)),
    ...u16(0),
    ...points.map(({ on }) => on),
    ...steps(xs),
    ...steps(ys),
  ];
}

const padded = (bytes: Bytes): Bytes => [...bytes, ...Array<number>((4 - (bytes.length % 4)) % 4).fill(0)];

/** `extra` adds tables, or takes one away where it is undefined. Core Text wants `own`, an outline under each glyph, to draw its `sbix` image. */
export function colorFont(
  glyphs: readonly ColorGlyphDescription[],
  outlines: readonly string[],
  extra: Readonly<Record<string, Bytes | undefined>> = {},
  own?: string,
): ArrayBuffer {
  const em = glyphs[0]!.unitsPerEm * FINE;
  const total = 1 + glyphs.length + outlines.length;
  const table = new ColorTable(1 + glyphs.length);
  const paints = glyphs.map((glyph) => table.list(glyph.commands[Symbol.iterator]()));

  const bases: Bytes = [...u32(glyphs.length)];
  let at = 4 + glyphs.length * 6;
  for (const [index, paint] of paints.entries()) {
    bases.push(...u16(index + 1), ...u32(at));
    at += paint.length;
  }
  for (const paint of paints) for (const byte of paint) bases.push(byte);
  const layers: Bytes = [...u32(table.layers.length)];
  at = 4 + table.layers.length * 4;
  for (const layer of table.layers) {
    layers.push(...u32(at));
    at += layer.length;
  }
  for (const layer of table.layers) for (const byte of layer) layers.push(byte);
  const boxes = glyphs.flatMap(({ bounds, clipBox }, index) =>
    clipBox === true ? [{ bounds, glyph: index + 1 }] : [],
  );
  const clips: Bytes = [
    1,
    ...u32(boxes.length),
    ...boxes.flatMap(({ glyph }, index) => [...u16(glyph), ...u16(glyph), ...u24(5 + boxes.length * 7 + index * 9)]),
    ...boxes.flatMap(({ bounds }) => [1, ...bounds.flatMap(units)]),
  ];
  const HEADER = 34;
  const colr = [
    ...u16(1),
    ...u16(0),
    ...u32(0),
    ...u32(0),
    ...u16(0),
    ...u32(HEADER),
    ...u32(HEADER + bases.length),
    ...u32(HEADER + bases.length + layers.length),
    ...u32(0),
    ...u32(0),
    ...bases,
    ...layers,
    ...clips,
  ];
  const cpal = [
    ...[0, table.colors.length, 1, table.colors.length].flatMap(u16),
    ...u32(14),
    ...u16(0),
    ...table.colors.flatMap((color) => {
      const [red, green, blue] = color.split(',').map(Number);
      return [blue!, green!, red!, 255];
    }),
  ];

  const shapes = [
    [],
    ...glyphs.map(() => (own === undefined ? [] : padded(outlineGlyph(own)))),
    ...outlines.map((d) => padded(outlineGlyph(d))),
  ];
  const loca: Bytes = [];
  let offset = 0;
  for (const shape of shapes) {
    loca.push(...u32(offset));
    offset += shape.length;
  }
  loca.push(...u32(offset));
  const box = [0, -em / 2, em, em].flatMap((value) => u16(value));
  const names = [1, 2, 3, 4, 6].map((id) => ({ id, text: id === 2 ? 'Regular' : 'GlyphColorProof' }));
  const strings = names.map(({ text }) => [...text].flatMap((letter) => u16(letter.charCodeAt(0))));
  const tables: Record<string, Bytes | undefined> = {
    COLR: colr,
    CPAL: cpal,
    'OS/2': [
      ...[4, em, 400, 5, 0, ...Array<number>(10).fill(em / 10), 0].flatMap(u16),
      ...Array<number>(10).fill(0),
      ...Array<number>(16).fill(0),
      ...[...'NONE'].map((letter) => letter.charCodeAt(0)),
      ...[0x40, FIRST_CHARACTER, FIRST_CHARACTER + glyphs.length - 1, em, 0, 0, em, em / 4].flatMap(u16),
      ...Array<number>(8).fill(0),
      ...[em / 2, em / 2, 0, 32, 1].flatMap(u16),
    ],
    cmap: [
      ...[0, 1, 3, 10].flatMap(u16),
      ...u32(12),
      ...[12, 0].flatMap(u16),
      ...[28, 0, 1, FIRST_CHARACTER, FIRST_CHARACTER + glyphs.length - 1, 1].flatMap(u32),
    ],
    glyf: shapes.flat(),
    head: [
      ...[0x10000, 0x10000, 0, 0x5f0f3cf5].flatMap(u32),
      ...[0, em].flatMap(u16),
      ...Array<number>(16).fill(0),
      ...box,
      ...[0, 8, 2, 1, 0].flatMap(u16),
    ],
    hhea: [...u32(0x10000), ...[em, 0, 0, em, 0, 0, em, 1, 0, 0, 0, 0, 0, 0, 0, total].flatMap(u16)],
    // The left bearing is the outline's own left edge, or the outline would be moved to it.
    hmtx: shapes.flatMap((shape) => [...u16(em), ...(shape.length === 0 ? u16(0) : shape.slice(2, 4))]),
    loca,
    maxp: [...u32(0x10000), ...[total, 1000, 10, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0].flatMap(u16)],
    name: [
      ...[0, names.length, 6 + names.length * 12].flatMap(u16),
      ...names.flatMap(({ id }, index) =>
        [3, 1, 0x409, id, strings[index]!.length, strings.slice(0, index).flat().length].flatMap(u16),
      ),
      ...strings.flat(),
    ],
    post: [...u32(0x30000), ...Array<number>(28).fill(0)],
    ...extra,
  };

  const tags = Object.keys(tables)
    .filter((tag) => tables[tag] !== undefined)
    .sort();
  const search = 16 * 2 ** Math.floor(Math.log2(tags.length));
  const directory: Bytes = [
    ...u32(0x10000),
    ...[tags.length, search, Math.log2(search / 16), tags.length * 16 - search].flatMap(u16),
  ];
  const body: Bytes = [];
  for (const tag of tags) {
    const bytes = padded(tables[tag]!);
    let sum = 0;
    for (let index = 0; index < bytes.length; index += 4) {
      sum =
        (sum +
          bytes[index]! * 0x100_0000 +
          bytes[index + 1]! * 0x1_0000 +
          bytes[index + 2]! * 256 +
          bytes[index + 3]!) >>>
        0;
    }
    directory.push(...[...tag].map((letter) => letter.charCodeAt(0)));
    directory.push(...u32(sum), ...u32(12 + tags.length * 16 + body.length), ...u32(tables[tag]!.length));
    for (const byte of bytes) body.push(byte);
  }
  return new Uint8Array([...directory, ...body]).buffer;
}

/** The glyph drawn by the browser's font code over nothing, `size` pixels to the em box. */
export function drawWithFont(family: string, index: number, size: number, text = '#000'): OffscreenCanvas {
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext('2d')!;
  context.font = `${size}px ${family}`;
  context.fillStyle = text;
  // The em box of the fixtures reaches 0.85 em above the baseline.
  context.fillText(String.fromCodePoint(FIRST_CHARACTER + index), 0, size * 0.85);
  return canvas;
}
