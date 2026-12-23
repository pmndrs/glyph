/**
 * Reads flat color glyphs of a TrueType font at its default instance: `COLR` version 0 layers, and of version 1 the
 * paints a syntax highlighter uses. Anything else throws. It stands in for the shaping VM until that reads `COLR`.
 */
import { path } from '@pmndrs/glyph/shape';
import { colorGlyphRecord, COMPOSITE_MODES, type ColorCommand, type ColorGlyphSource } from '@pmndrs/glyph/color';

const TEXT_COLOR = 0xffff;

type Point = readonly [x: number, y: number, on: boolean];

export function readFlatColorFont(bytes: Uint8Array, palette = 0, version: 0 | 1 = 1): ColorGlyphSource {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at);
  const i16 = (at: number) => view.getInt16(at);
  const u32 = (at: number) => view.getUint32(at);
  const u24 = (at: number) => u32(at - 1) & 0xff_ffff;
  const tables = new Map<string, number>();
  for (let index = 0; index < u16(4); index += 1) {
    const at = 12 + index * 16;
    tables.set(String.fromCharCode(...bytes.subarray(at, at + 4)), u32(at + 8));
  }
  const table = (tag: string) => {
    const at = tables.get(tag);
    if (at === undefined) throw new Error(`the font has no ${tag} table`);
    return at;
  };
  const [colr, cpal, head, loca, glyf] = ['COLR', 'CPAL', 'head', 'loca', 'glyf'].map(table) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const unitsPerEm = u16(head + 18);
  const long = u16(head + 50) === 1;
  const place = (glyph: number) => glyf + (long ? u32(loca + glyph * 4) : u16(loca + glyph * 2) * 2);

  const contours = (glyph: number): Point[][] => {
    let at = place(glyph);
    if (at === place(glyph + 1)) return [];
    const count = i16(at);
    at += 10;
    if (count < 0) return composite(at);
    const ends = Array.from({ length: count }, (_, index) => u16(at + index * 2));
    at += count * 2;
    at += 2 + u16(at);
    const total = (ends.at(-1) ?? -1) + 1;
    const flags: number[] = [];
    while (flags.length < total) {
      const flag = bytes[at++]!;
      flags.push(flag);
      if ((flag & 8) !== 0) for (let repeat = bytes[at++]!; repeat > 0; repeat -= 1) flags.push(flag);
    }
    const axis = (short: number, same: number) => {
      let value = 0;
      return flags.map((flag) => {
        if ((flag & short) !== 0) value += (flag & same) !== 0 ? bytes[at++]! : -bytes[at++]!;
        else if ((flag & same) === 0) {
          value += i16(at);
          at += 2;
        }
        return value;
      });
    };
    const [xs, ys] = [axis(2, 16), axis(4, 32)];
    return ends.map((end, index) =>
      Array.from({ length: end - (ends[index - 1] ?? -1) }, (_, offset): Point => {
        const point = (ends[index - 1] ?? -1) + 1 + offset;
        return [xs[point]!, ys[point]!, (flags[point]! & 1) !== 0];
      }),
    );
  };

  const composite = (start: number): Point[][] => {
    const result: Point[][] = [];
    let [at, flags] = [start, 32];
    while ((flags & 32) !== 0) {
      flags = u16(at);
      const glyph = u16(at + 2);
      if ((flags & 2) === 0) throw new Error('composite glyphs placed by points are not read');
      const words = (flags & 1) !== 0;
      const [dx, dy] = words ? [i16(at + 4), i16(at + 6)] : [view.getInt8(at + 4), view.getInt8(at + 5)];
      at += words ? 8 : 6;
      let matrix = [1, 0, 0, 1];
      const next = () => i16((at += 2) - 2) / 0x4000;
      if ((flags & 8) !== 0) {
        const scale = next();
        matrix = [scale, 0, 0, scale];
      } else if ((flags & 64) !== 0) matrix = [next(), 0, 0, next()];
      else if ((flags & 128) !== 0) matrix = [next(), next(), next(), next()];
      const [a, b, c, d] = matrix as [number, number, number, number];
      for (const contour of contours(glyph)) {
        result.push(contour.map(([x, y, on]): Point => [a * x + c * y + dx, b * x + d * y + dy, on]));
      }
    }
    return result;
  };

  const outline = (glyph: number): Float32Array =>
    path((pen) => {
      for (const contour of contours(glyph)) {
        const between = ([ax, ay]: Point, [bx, by]: Point): Point => [(ax + bx) / 2, (ay + by) / 2, true];
        const first = contour.findIndex(([, , on]) => on);
        const start = first < 0 ? between(contour[0]!, contour.at(-1)!) : contour[first]!;
        const rest = first < 0 ? contour : [...contour.slice(first + 1), ...contour.slice(0, first)];
        pen.moveTo(start[0], start[1]);
        for (const [index, point] of rest.entries()) {
          const after = rest[index + 1] ?? start;
          if (point[2]) pen.lineTo(point[0], point[1]);
          else {
            const end = after[2] ? after : between(point, after);
            pen.quadTo(point[0], point[1], end[0], end[1]);
          }
        }
        pen.close();
      }
    }).segments;

  const colors = cpal + u32(cpal + 8) + u16(cpal + 12 + palette * 2) * 4;
  const color = (index: number, alpha: number) => {
    if (index === TEXT_COLOR) return { text: alpha };
    const at = colors + index * 4;
    return [bytes[at + 2]! / 255, bytes[at + 1]! / 255, bytes[at]! / 255, (bytes[at + 3]! / 255) * alpha] as const;
  };

  const commands = (at: number): ColorCommand[] => {
    const format = bytes[at]!;
    if (format === 2 || format === 3) {
      return [{ do: 'fill', paint: { kind: 'solid', color: color(u16(at + 1), i16(at + 3) / 0x4000) } }];
    }
    if (format === 10) {
      return [{ do: 'clip', outline: u16(at + 4) }, ...commands(at + u24(at + 1)), { do: 'pop' }];
    }
    if (format === 32) {
      const source = commands(at + u24(at + 1));
      return [
        ...commands(at + u24(at + 5)),
        { do: 'group', mode: COMPOSITE_MODES[bytes[at + 4]!]! },
        ...source,
        { do: 'pop' },
      ];
    }
    throw new Error(`COLR paint format ${format} is not read`);
  };

  const listed = new Map<number, () => ColorCommand[]>();
  if (version === 1 && u16(colr) >= 1) {
    const list = colr + u32(colr + 14);
    for (let index = 0; index < u32(list); index += 1) {
      const at = list + 4 + index * 6;
      listed.set(u16(at), () => commands(list + u32(at + 2)));
    }
  } else {
    for (let index = 0; index < u16(colr + 2); index += 1) {
      const at = colr + u32(colr + 4) + index * 6;
      const layers = colr + u32(colr + 8) + u16(at + 2) * 4;
      listed.set(u16(at), () =>
        Array.from({ length: u16(at + 4) }, (_, layer): ColorCommand => {
          const own = layers + layer * 4;
          return { do: 'fill', outline: u16(own), paint: { kind: 'solid', color: color(u16(own + 2), 1) } };
        }),
      );
    }
  }
  return {
    outline,
    glyph(glyph) {
      const list = listed.get(glyph);
      const at = place(glyph);
      if (list === undefined && at === place(glyph + 1)) return undefined;
      // A glyph the color table does not name is its own outline in the text's color.
      const drawn = list?.() ?? [{ do: 'fill', outline: glyph, paint: { kind: 'solid', color: { text: 1 } } }];
      const edges = drawn.flatMap((command) => {
        if (command.do === 'group' || command.do === 'pop' || command.outline === undefined) return [];
        const from = place(command.outline);
        return from === place(command.outline + 1) ? [] : [[0, 1, 2, 3].map((edge) => i16(from + 2 + edge * 2))];
      });
      if (edges.length === 0) return undefined;
      const edge = (index: number, of: (...values: number[]) => number) => of(...edges.map((box) => box[index]!));
      return colorGlyphRecord({
        unitsPerEm,
        bounds: [edge(0, Math.min), edge(1, Math.min), edge(2, Math.max), edge(3, Math.max)],
        commands: drawn as ColorCommand[],
      });
    },
  };
}
