/**
 * Reads the `COLR` tables of real fonts, versions 0 and 1, into color glyph records for the proofs, until the shaping VM
 * does. Only the default place on a font's axes: variation deltas are left out.
 */
import {
  colorGlyphRecord,
  COMPOSITE_MODES,
  type ColorCommand,
  type ColorGlyphSource,
  type ColorPaint,
  type ColorStop,
} from '@pmndrs/glyph/color';

type Affine = readonly [number, number, number, number, number, number];
type Box = readonly [number, number, number, number];
interface Point {
  readonly x: number;
  readonly y: number;
  readonly on: boolean;
}

const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];
const TEXT_COLOR = 0xffff;
/** Outline keys past any glyph id name the clip boxes of glyphs drawn inside others. */
const BOX_KEYS = 0x1_0000;

export interface ColrFont extends ColorGlyphSource {
  readonly glyphCount: number;
  /** The characters that have a color glyph, with its id. */
  readonly characters: readonly (readonly [character: number, glyph: number])[];
}

const multiply = (l: Affine, r: Affine): Affine => [
  l[0] * r[0] + l[2] * r[1],
  l[1] * r[0] + l[3] * r[1],
  l[0] * r[2] + l[2] * r[3],
  l[1] * r[2] + l[3] * r[3],
  l[0] * r[4] + l[2] * r[5] + l[4],
  l[1] * r[4] + l[3] * r[5] + l[5],
];
const around = ([a, b, c, d]: readonly [number, number, number, number], x: number, y: number): Affine => [
  ...([a, b, c, d] as const),
  x - a * x - c * y,
  y - b * x - d * y,
];

/** Undefined for a font without a `COLR` table. */
export function readColrFont(source: Uint8Array, palette = 0): ColrFont | undefined {
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  const u16 = (at: number) => view.getUint16(at);
  const i16 = (at: number) => view.getInt16(at);
  const u24 = (at: number) => view.getUint32(at - 1) & 0xff_ffff;
  const u32 = (at: number) => view.getUint32(at);
  const f2dot14 = (at: number) => i16(at) / 0x4000;
  const fixed = (at: number) => view.getInt32(at) / 0x1_0000;
  const tables = new Map<string, number>();
  for (let index = 0; index < u16(4); index += 1) {
    const at = 12 + index * 16;
    tables.set(String.fromCharCode(...source.subarray(at, at + 4)), u32(at + 8));
  }
  const [colr, cpal] = [tables.get('COLR'), tables.get('CPAL')];
  if (colr === undefined || cpal === undefined) return undefined;
  const [head, loca, glyf] = [tables.get('head')!, tables.get('loca')!, tables.get('glyf')!];
  const [unitsPerEm, longOffsets] = [u16(head + 18), u16(head + 50) === 1];
  const glyphCount = u16(tables.get('maxp')! + 4);

  const color = (entry: number, alpha: number): ColorStop['color'] => {
    if (entry === TEXT_COLOR) return { text: alpha };
    const at = cpal + u32(cpal + 8) + (u16(cpal + 12 + palette * 2) + entry) * 4;
    const [blue, green, red, own] = source.subarray(at, at + 4) as unknown as [number, number, number, number];
    return [red / 255, green / 255, blue / 255, (own / 255) * alpha];
  };

  const contours = (glyph: number, depth = 0): Point[][] => {
    const offset = (index: number) => (longOffsets ? u32(loca + index * 4) : u16(loca + index * 2) * 2);
    if (offset(glyph) === offset(glyph + 1)) return [];
    let at = glyf + offset(glyph);
    const count = i16(at);
    at += 10;
    if (count < 0) {
      if (depth > 8) throw new Error(`glyph ${glyph} is made of itself`);
      const all: Point[][] = [];
      for (let flags = 0x20; (flags & 0x20) !== 0; ) {
        flags = u16(at);
        const part = u16(at + 2);
        if ((flags & 2) === 0) throw new Error(`glyph ${glyph} places a part by its points`);
        const wide = (flags & 1) !== 0;
        const [dx, dy] = wide ? [i16(at + 4), i16(at + 6)] : [view.getInt8(at + 4), view.getInt8(at + 5)];
        at += wide ? 8 : 6;
        let matrix = [1, 0, 0, 1];
        if ((flags & 8) !== 0) matrix = [f2dot14(at), 0, 0, f2dot14(at)];
        else if ((flags & 0x40) !== 0) matrix = [f2dot14(at), 0, 0, f2dot14(at + 2)];
        else if ((flags & 0x80) !== 0) matrix = [0, 2, 4, 6].map((byte) => f2dot14(at + byte));
        at += (flags & 8) !== 0 ? 2 : (flags & 0x40) !== 0 ? 4 : (flags & 0x80) !== 0 ? 8 : 0;
        const [a, b, c, d] = matrix as [number, number, number, number];
        for (const contour of contours(part, depth + 1)) {
          all.push(contour.map(({ x, y, on }) => ({ x: a * x + c * y + dx, y: b * x + d * y + dy, on })));
        }
      }
      return all;
    }
    const ends = Array.from({ length: count }, (_, index) => u16(at + index * 2));
    at += count * 2;
    at += 2 + u16(at);
    const points = (ends.at(-1) ?? -1) + 1;
    const flags: number[] = [];
    while (flags.length < points) {
      const flag = source[at++]!;
      flags.push(flag);
      if ((flag & 8) !== 0) for (let left = source[at++]!; left > 0; left -= 1) flags.push(flag);
    }
    const axis = (short: number, same: number): number[] => {
      let value = 0;
      return flags.map((flag) => {
        if ((flag & short) !== 0) value += (flag & same) !== 0 ? source[at++]! : -source[at++]!;
        else if ((flag & same) === 0) {
          value += i16(at);
          at += 2;
        }
        return value;
      });
    };
    const [xs, ys] = [axis(2, 16), axis(4, 32)];
    return ends.map((end, index) =>
      Array.from({ length: end - (ends[index - 1] ?? -1) }, (_, step) => {
        const point = (ends[index - 1] ?? -1) + 1 + step;
        return { x: xs[point]!, y: ys[point]!, on: (flags[point]! & 1) !== 0 };
      }),
    );
  };

  const [metrics, metricCount] = [tables.get('hmtx')!, u16(tables.get('hhea')! + 34)];
  const leftBearing = (glyph: number) =>
    i16(metrics + (glyph < metricCount ? glyph * 4 + 2 : metricCount * 2 + glyph * 2));

  const boxes: Box[] = [];
  const outline = (key: number): Float32Array => {
    if (key >= BOX_KEYS) {
      const [left, bottom, right, top] = boxes[key - BOX_KEYS]!;
      const corners = [left, bottom, right, bottom, right, top, left, top];
      return Float32Array.from(
        [0, 1, 2, 3].flatMap((side) => {
          const [x, y] = [corners[side * 2]!, corners[side * 2 + 1]!];
          const [toX, toY] = [corners[(side * 2 + 2) % 8]!, corners[(side * 2 + 3) % 8]!];
          return [x, y, (x + toX) / 2, (y + toY) / 2, toX, toY];
        }),
      );
    }
    const segments: number[] = [];
    const drawn = contours(key);
    // Rasterizers move an outline so that its box starts at the glyph's left side bearing.
    const xMin = Math.min(...drawn.flat().map(({ x }) => x));
    const shift = leftBearing(key) - xMin;
    for (const outlined of drawn) {
      if (outlined.length < 2) continue;
      const contour = outlined.map((point) => ({ ...point, x: point.x + shift }));
      const full = contour.flatMap((point, index): Point[] => {
        const next = contour[(index + 1) % contour.length]!;
        return point.on || next.on
          ? [point]
          : [point, { x: (point.x + next.x) / 2, y: (point.y + next.y) / 2, on: true }];
      });
      const first = full.findIndex(({ on }) => on);
      const ring = [...full.slice(first), ...full.slice(0, first + 1)];
      for (let index = 0; index + 1 < ring.length; index += 1) {
        const from = ring[index]!;
        let to = ring[index + 1]!;
        let control = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        if (!to.on) {
          control = to;
          index += 1;
          to = ring[index + 1]!;
        }
        segments.push(from.x, from.y, control.x, control.y, to.x, to.y);
      }
    }
    return Float32Array.from(segments);
  };

  const versionOne = u16(colr) === 1;
  const records = new Map<number, readonly [first: number, count: number]>();
  for (let index = 0; index < u16(colr + 2); index += 1) {
    const at = colr + u32(colr + 4) + index * 6;
    records.set(u16(at), [u16(at + 2), u16(at + 4)]);
  }
  const paints = new Map<number, number>();
  const clips: { readonly first: number; readonly last: number; readonly at: number }[] = [];
  const [bases, layers, clipList] = versionOne ? [14, 18, 22].map((at) => u32(colr + at)) : [0, 0, 0];
  if (bases !== 0) {
    const list = colr + bases!;
    for (let index = 0; index < u32(list); index += 1) {
      paints.set(u16(list + 4 + index * 6), list + u32(list + 6 + index * 6));
    }
  }
  if (clipList !== 0) {
    const list = colr + clipList!;
    for (let index = 0; index < u32(list + 1); index += 1) {
      const at = list + 5 + index * 7;
      clips.push({ first: u16(at), last: u16(at + 2), at: list + u24(at + 4) });
    }
  }
  const clipBox = (glyph: number): Box | undefined => {
    const clip = clips.find(({ first, last }) => glyph >= first && glyph <= last);
    return clip && ([1, 3, 5, 7].map((byte) => i16(clip.at + byte)) as unknown as Box);
  };

  /** The matrix of a transforming paint, or undefined for another. */
  const matrixOf = (at: number): Affine | undefined => {
    // A variable paint is the one before it with a place in the table of deltas at its end.
    const format = source[at]! & ~1;
    const center = (byte: number) => [i16(at + byte), i16(at + byte + 2)] as const;
    const turned = (angle: number) => {
      const [cos, sin] = [Math.cos(angle * Math.PI), Math.sin(angle * Math.PI)];
      return [cos, sin, -sin, cos] as const;
    };
    const skewed = (x: number, y: number) => [1, Math.tan(y * Math.PI), -Math.tan(x * Math.PI), 1] as const;
    if (format < 12 || format > 30) return undefined;
    const [first, second] = [f2dot14(at + 4), f2dot14(at + 6)];
    if (format === 12) {
      const matrix = at + u24(at + 4);
      return [0, 4, 8, 12, 16, 20].map((byte) => fixed(matrix + byte)) as unknown as Affine;
    }
    if (format === 14) return [1, 0, 0, 1, ...center(4)];
    if (format === 16) return [first, 0, 0, second, 0, 0];
    if (format === 18) return around([first, 0, 0, second], ...center(8));
    if (format === 20) return [first, 0, 0, first, 0, 0];
    if (format === 22) return around([first, 0, 0, first], ...center(6));
    if (format === 24) return [...turned(first), 0, 0];
    if (format === 26) return around(turned(first), ...center(6));
    if (format === 28) return [...skewed(first, second), 0, 0];
    return around(skewed(first, second), ...center(8));
  };

  /** A solid or gradient under any number of transforms, or undefined for what draws more. */
  const fillOf = (at: number, transform: Affine): ColorPaint | undefined => {
    const matrix = matrixOf(at);
    if (matrix !== undefined) return fillOf(at + u24(at + 1), multiply(transform, matrix));
    const variable = (source[at]! & 1) === 1;
    const format = source[at]! & ~1;
    if (format === 2) return { kind: 'solid', color: color(u16(at + 1), f2dot14(at + 3)) };
    if (format !== 4 && format !== 6 && format !== 8) return undefined;
    const line = at + u24(at + 1);
    const stride = variable ? 10 : 6;
    const numbers = (count: number) => Array.from({ length: count }, (_, index) => i16(at + 4 + index * 2));
    const stops = Array.from({ length: u16(line + 1) }, (_, index): ColorStop => {
      const stop = line + 3 + index * stride;
      return { offset: f2dot14(stop), color: color(u16(stop + 2), f2dot14(stop + 4)) };
    }).sort((a, b) => a.offset - b.offset);
    return {
      kind: format === 4 ? 'linear' : format === 6 ? 'radial' : 'sweep',
      extend: (['pad', 'repeat', 'reflect'] as const)[source[line]!]!,
      geometry: format === 8 ? [...numbers(2), (f2dot14(at + 8) + 1) / 2, (f2dot14(at + 10) + 1) / 2] : numbers(6),
      transform,
      stops,
    };
  };

  const commandsOf = (at: number, transform: Affine, depth = 0): ColorCommand[] => {
    if (depth > 64) throw new Error('a paint contains itself');
    const inner = (paint: number, matrix = transform) => commandsOf(paint, matrix, depth + 1);
    const own = fillOf(at, transform);
    if (own !== undefined) return [{ do: 'fill', paint: own }];
    const matrix = matrixOf(at);
    if (matrix !== undefined) return inner(at + u24(at + 1), multiply(transform, matrix));
    switch (source[at]) {
      case 1: {
        const list = colr + layers!;
        return Array.from({ length: source[at + 1]! }, (_, index) =>
          inner(list + u32(list + 4 + (u32(at + 2) + index) * 4)),
        ).flat();
      }
      case 10: {
        const [child, glyph] = [at + u24(at + 1), u16(at + 4)];
        const paint = fillOf(child, transform);
        if (paint !== undefined) return [{ do: 'fill', outline: glyph, transform, paint }];
        return [{ do: 'clip', outline: glyph, transform }, ...inner(child), { do: 'pop' }];
      }
      case 11: {
        const glyph = u16(at + 1);
        const paint = paints.get(glyph);
        const drawn = paint === undefined ? layersOf(glyph, transform) : inner(paint);
        const box = clipBox(glyph);
        if (box === undefined) return drawn;
        boxes.push(box);
        return [{ do: 'clip', outline: BOX_KEYS + boxes.length - 1, transform }, ...drawn, { do: 'pop' }];
      }
      case 32:
        return [
          { do: 'group', mode: 'source-over' },
          ...inner(at + u24(at + 5)),
          { do: 'group', mode: COMPOSITE_MODES[source[at + 4]!]! },
          ...inner(at + u24(at + 1)),
          { do: 'pop' },
          { do: 'pop' },
        ];
      default:
        throw new Error(`paint format ${source[at]} is not known`);
    }
  };

  const layersOf = (glyph: number, transform = IDENTITY): ColorCommand[] => {
    const [first, count] = records.get(glyph) ?? [0, 0];
    return Array.from({ length: count }, (_, index) => {
      const at = colr + u32(colr + 8) + (first + index) * 4;
      return {
        do: 'fill',
        outline: u16(at),
        transform,
        paint: { kind: 'solid', color: color(u16(at + 2), 1) },
      } as const;
    });
  };

  /** What the outlines of the commands reach. */
  const extent = (commands: readonly ColorCommand[]): Box => {
    let box: Box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const command of commands) {
      if (!('outline' in command) || command.outline === undefined) continue;
      const points = outline(command.outline);
      const [a, b, c, d, e, f] = command.transform ?? IDENTITY;
      for (let index = 0; index < points.length; index += 2) {
        const [x, y] = [points[index]!, points[index + 1]!];
        const [toX, toY] = [a * x + c * y + e, b * x + d * y + f];
        box = [Math.min(box[0], toX), Math.min(box[1], toY), Math.max(box[2], toX), Math.max(box[3], toY)];
      }
    }
    return box[0] > box[2] ? [0, 0, 0, 0] : box;
  };

  const characters: (readonly [number, number])[] = [];
  const reach = (character: number, id: number) => {
    if (paints.has(id) || records.has(id)) characters.push([character, id]);
  };
  const cmap = tables.get('cmap')!;
  const maps = Array.from({ length: u16(cmap + 2) }, (_, index) => cmap + u32(cmap + 8 + index * 8));
  // The map with all of Unicode holds what the one for its first plane does.
  const map = maps.find((at) => u16(at) === 12) ?? maps.find((at) => u16(at) === 4);
  if (map === undefined) throw new Error('the font has no character map of format 4 or 12');
  if (u16(map) === 12) {
    for (let group = map + 16; group < map + 16 + u32(map + 12) * 12; group += 12) {
      const [first, last, glyph] = [u32(group), u32(group + 4), u32(group + 8)];
      for (let character = first; character <= last; character += 1) reach(character, glyph + character - first);
    }
  } else {
    const segments = u16(map + 6);
    for (let end = map + 14; end < map + 14 + segments; end += 2) {
      const [start, delta, range] = [1, 2, 3].map((part) => end + part * segments + 2) as [number, number, number];
      for (let character = u16(start); character <= u16(end) && character < 0xffff; character += 1) {
        const id = u16(range) === 0 ? character : u16(range + u16(range) + (character - u16(start)) * 2);
        if (id !== 0) reach(character, (id + u16(delta)) & 0xffff);
      }
    }
  }

  return {
    glyphCount,
    characters,
    outline,
    glyph(id) {
      const paint = paints.get(id);
      if (paint === undefined && !records.has(id)) return undefined;
      const commands = paint === undefined ? layersOf(id) : commandsOf(paint, IDENTITY);
      const box = paint === undefined ? undefined : clipBox(id);
      return colorGlyphRecord({ unitsPerEm, bounds: box ?? extent(commands), clipBox: box !== undefined, commands });
    },
  };
}
