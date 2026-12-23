import { GlyphError } from '../glyph-error.js';
import { AtlasGrid, SHAPE_ATLAS_WIDTH } from '../shape/atlas.js';
import { encodeCurves, TEXEL, type FillEncoding } from '../shape/encode.js';
import { curveBounds, type ShapeBounds } from '../shape/path.js';
import { encodePaint, PAINT_SOLID, invertAffine, multiplyAffine, STOP_STRIDE, type Affine } from '../shape/paint.js';
import { foldCommands, type ColorNode, type FlatColor } from './fold.js';
import {
  COMMAND_FILL,
  COMMAND_POP,
  COMMAND_WORDS,
  OUTLINE_EVERYTHING,
  PAINT_WORDS,
  RECORD_CLIP_BOX,
  RECORD_IMAGE,
  RECORD_MIRRORED,
  RECORD_HEADER_WORDS,
  RECORD_PAINTS,
  type ColorGlyphSource,
} from './record.js';

export const COLOR_ATLAS_WIDTH: number = SHAPE_ATLAS_WIDTH;
/** Texels of one operation: see {@link ColorAtlas}. */
export const OPERATION_TEXELS = 6;
/** Clips and groups that may lie inside one another. */
export const MAX_DEPTH = 8;
const MAX_COMMANDS = 4096;
const MAX_STOPS = 256;
const MAX_LINES = 8192;

/** What the coverage of an operation comes from. */
export const COVER_NONZERO = 0;
export const COVER_EVEN_ODD = 1;
export const COVER_ALL = 2;

/** The program needs the layer stack; without it, operations are fills alone, listed front to back. */
export const PROGRAM_LAYERED = 1;
/** The finished glyph is cut off at its bounds, with antialiased edges. */
export const PROGRAM_CLIP_BOX = 2;
/** At least one paint is a gradient. Without this and layers, every operation is one color in one outline. */
export const PROGRAM_GRADIENTS = 4;
/** Somewhere it shows the text's own color. */
export const PROGRAM_TEXT = 8;
/** One outline in one color, which nothing trims: the commonest glyph, and drawn as ordinary text is. */
export const PROGRAM_SINGLE = 16;
/** A picture, which only a tile shows. */
export const PROGRAM_IMAGE = 32;

const NOWHERE = [1e30, 1e30, -1e30, -1e30] as const;
const EVERYWHERE = [-1e30, -1e30, 1e30, 1e30] as const;
/** Modes under which a source that covers nothing leaves the layer below as it was. */
const LEAVES_BACKDROP = new Set([2, 3, 4, 8, 9, 11, ...Array.from({ length: 16 }, (_, index) => index + 12)]);

/** A glyph made ready to draw. Its address holds until the atlas moves. */
export interface ColorProgram {
  readonly address: number;
  readonly count: number;
  readonly flags: number;
  /** In font units, y up. */
  readonly bounds: readonly [xMin: number, yMin: number, xMax: number, yMax: number];
  readonly unitsPerEm: number;
  readonly image?: { readonly key: number; readonly mirrored: boolean };
}

interface Outline {
  readonly encoding: FillEncoding;
  readonly bounds: ShapeBounds;
  readonly headers: number;
  readonly curves: number;
}

type Box = readonly [number, number, number, number];

interface Operation {
  box: Box;
  readonly code: number;
  /** A paint's address, or a composite mode. */
  readonly operand: number;
  /** The operation after the pop that ends this clip or group. */
  after: number;
  readonly cover: number;
  readonly outline: readonly number[];
}

const NO_OUTLINE = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] as const;

/**
 * The color glyphs of one font instance as the GPU reads them.
 *
 * The table holds each paint once per glyph and a program per glyph, of {@link OPERATION_TEXELS} texels per operation:
 * the box it touches; `[code, operand, after, cover]`; the matrix from the glyph to the outline's em square as
 * `[xx, yx, xy, yy]`; `[dx, dy, horizontalHeaders, verticalHeaders]`; the band transform; and
 * `[curves, horizontalBands, verticalBands, 0]`.
 */
export class ColorAtlas {
  readonly table: AtlasGrid<Float32Array<ArrayBuffer>> = new AtlasGrid(TEXEL, (length) => new Float32Array(length));
  readonly headers: AtlasGrid<Uint32Array<ArrayBuffer>> = new AtlasGrid(1, (length) => new Uint32Array(length));
  readonly curves: AtlasGrid<Uint32Array<ArrayBuffer>> = new AtlasGrid(4, (length) => new Uint32Array(length));
  /** Changes whenever the grids' contents do: a renderer uploads them again. */
  revision = 0;
  #source: ColorGlyphSource;
  readonly #programs = new Map<number, ColorProgram | undefined>();
  readonly #outlines = new Map<number, Outline | undefined>();

  constructor(source: ColorGlyphSource) {
    this.#source = source;
  }

  /** The glyph's program, encoded the first time it is asked for; undefined when it draws no layers. */
  program(glyph: number): ColorProgram | undefined {
    if (this.#programs.has(glyph)) return this.#programs.get(glyph);
    const record = this.#source.glyph(glyph);
    const program = record === undefined ? undefined : this.#encode(glyph, record);
    this.#programs.set(glyph, program);
    return program;
  }

  /** Goes to another instance of the font. Only the glyphs asked for from now on take space, so none is ever wasted. */
  move(source: ColorGlyphSource): void {
    this.#source = source;
    this.table.used = this.headers.used = this.curves.used = 0;
    this.#programs.clear();
    this.#outlines.clear();
  }

  #encode(glyph: number, words: Uint32Array): ColorProgram | undefined {
    const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
    if (words[0] === RECORD_IMAGE) return this.#image(glyph, words, floats);
    if (words[0] !== RECORD_PAINTS) throw refused(glyph, `has a record of kind ${words[0]}`);
    const [commands, paints, stops] = [words[7]!, words[8]!, words[9]!];
    const paintsAt = RECORD_HEADER_WORDS + commands * COMMAND_WORDS;
    const stopsAt = paintsAt + paints * PAINT_WORDS;
    if (commands > MAX_COMMANDS || words.length < stopsAt + stops * STOP_STRIDE) {
      throw refused(
        glyph,
        commands > MAX_COMMANDS ? `has more than ${MAX_COMMANDS} commands` : 'has a record cut short',
      );
    }
    let flags = (words[6]! & RECORD_CLIP_BOX) === 0 ? 0 : PROGRAM_CLIP_BOX;
    const bounds = Array.from(floats.subarray(2, 6)) as unknown as Box;
    const paintAddresses = new Map<number, number | undefined>();
    const paintAddress = (index: number): number | undefined => {
      if (paintAddresses.has(index)) return paintAddresses.get(index);
      const at = paintsAt + index * PAINT_WORDS;
      const [head, first, count] = [words[at]!, words[at + 1]!, words[at + 2]!];
      if (index >= paints || count === 0 || first + count > stops || (head & 0xff) > 3 || ((head >> 8) & 0xff) > 2) {
        throw refused(glyph, `has a paint ${index} that no kind of paint describes`);
      }
      if (count > MAX_STOPS) throw refused(glyph, `has a gradient of more than ${MAX_STOPS} stops`);
      const numbers = stopNumbers(words, floats, stopsAt + first * STOP_STRIDE, count);
      for (let stop = 0; stop < count; stop += 1) if (numbers[stop * STOP_STRIDE + 1] !== 0) flags |= PROGRAM_TEXT;
      const texels = encodePaint({
        kind: head & 0xff,
        extend: (head >> 8) & 0xff,
        premultiplied: head >> 16 === 1,
        geometry: floats.subarray(at + 4, at + 10),
        transform: floats.subarray(at + 10, at + 16),
        stops: numbers,
      });
      const address = texels === undefined ? undefined : this.#append(this.table, texels);
      paintAddresses.set(index, address);
      return address;
    };

    /** The color of a solid paint, or undefined for a gradient. */
    const solidColor = (index: number): FlatColor | undefined => {
      const at = paintsAt + index * PAINT_WORDS;
      if (index >= paints || (words[at]! & 0xff) !== PAINT_SOLID || words[at + 1]! >= stops) return undefined;
      const [, source, red, green, blue, alpha] = stopNumbers(words, floats, stopsAt + words[at + 1]! * STOP_STRIDE, 1);
      return source === 0 ? [red! * alpha!, green! * alpha!, blue! * alpha!, alpha!, 0] : [0, 0, 0, alpha!, alpha!];
    };
    const nodes = foldCommands(words, floats, commands, solidColor, (reason) => refused(glyph, reason));
    const operations: Operation[] = [];
    /** Appends what the nodes draw, in order, and returns the box it touches. */
    const emit = (list: readonly ColorNode[], depth: number): Box => {
      let touched: Box = NOWHERE;
      for (const node of list) {
        const placed = this.#place(node.outline, node.transform, node.evenOdd ? COVER_EVEN_ODD : COVER_NONZERO);
        if (node.code === COMMAND_FILL) {
          const { paint } = node;
          const solid = typeof paint === 'object';
          const operand = solid ? this.#solid(paint) : paintAddress(paint);
          if (operand === undefined || placed === undefined) continue;
          if (placed.cover === COVER_ALL) flags |= PROGRAM_CLIP_BOX;
          if (!solid) flags |= PROGRAM_GRADIENTS;
          else if (paint[4] !== 0) flags |= PROGRAM_TEXT;
          operations.push({ ...placed, code: COMMAND_FILL, operand, after: 0 });
          touched = union(touched, placed.box);
          continue;
        }
        if (depth === MAX_DEPTH) throw refused(glyph, `nests more than ${MAX_DEPTH} clips and groups`);
        flags |= PROGRAM_LAYERED;
        const start: Operation = {
          ...(placed ?? { box: NOWHERE, cover: COVER_ALL, outline: NO_OUTLINE }),
          code: node.code,
          operand: node.mode,
          after: 0,
        };
        operations.push(start);
        const inside = emit(node.children, depth + 1);
        operations.push({
          box: EVERYWHERE,
          code: COMMAND_POP,
          operand: node.mode,
          after: 0,
          cover: COVER_ALL,
          outline: NO_OUTLINE,
        });
        start.after = operations.length;
        // A group is skipped where nothing inside it draws, unless even an empty source changes the layer below.
        if (LEAVES_BACKDROP.has(node.mode)) start.box = intersection(start.box, inside);
        touched = union(touched, start.box);
      }
      return touched;
    };
    const inked = emit(nodes, 0);
    if (operations.length === 0) return undefined;
    // A clip box that nothing reaches past trims nothing.
    if (inked[0] >= bounds[0] && inked[1] >= bounds[1] && inked[2] <= bounds[2] && inked[3] <= bounds[3]) {
      flags &= ~PROGRAM_CLIP_BOX;
    }
    if (operations.length === 1 && (flags & ~PROGRAM_TEXT) === 0) flags |= PROGRAM_SINGLE;
    // Fills alone are drawn front to back, so that a pixel stops at the first opaque one.
    if ((flags & PROGRAM_LAYERED) === 0) operations.reverse();
    const texels = operations.flatMap(({ box, code, operand, after, cover, outline }) => [
      ...box,
      code,
      operand,
      after,
      cover,
      ...outline,
    ]);
    const address = this.#append(this.table, texels);
    this.revision += 1;
    return { address, count: operations.length, flags, bounds, unitsPerEm: floats[1]! };
  }

  #image(glyph: number, words: Uint32Array, floats: Float32Array): ColorProgram {
    if (words[8] !== OUTLINE_EVERYTHING) throw refused(glyph, 'asks for an outline over its image');
    this.revision += 1;
    return {
      address: 0,
      count: 0,
      flags: PROGRAM_IMAGE,
      bounds: Array.from(floats.subarray(2, 6)) as unknown as Box,
      unitsPerEm: floats[1]!,
      image: { key: words[7]!, mirrored: (words[6]! & RECORD_MIRRORED) !== 0 },
    };
  }

  #solid([red, green, blue, alpha, text]: FlatColor): number {
    return this.#append(this.table, [PAINT_SOLID, text, 0, 0, red, green, blue, alpha]);
  }

  /** Where an outline covers the glyph, or undefined where it covers nothing. */
  #place(
    key: number,
    transform: ArrayLike<number>,
    cover: number,
  ): Pick<Operation, 'box' | 'cover' | 'outline'> | undefined {
    if (key === OUTLINE_EVERYTHING) return { box: EVERYWHERE, cover: COVER_ALL, outline: NO_OUTLINE };
    const outline = this.#outline(key);
    const inverse = invertAffine(transform);
    if (outline === undefined || inverse === undefined) return undefined;
    const { record } = outline.encoding;
    const em: Affine = [record[13]!, 0, 0, record[13]!, record[14]!, record[15]!];
    return {
      box: transformedBox(outline.bounds, transform),
      cover,
      outline: [
        ...multiplyAffine(em, inverse),
        outline.headers,
        outline.headers + record[11]!,
        ...record.subarray(4, 8),
        outline.curves,
        record[11]!,
        record[12]!,
        0,
      ],
    };
  }

  #outline(key: number): Outline | undefined {
    if (this.#outlines.has(key)) return this.#outlines.get(key);
    const segments = this.#source.outline(key);
    const bounds = curveBounds(segments);
    const encoding = encodeCurves(segments, bounds);
    const outline =
      encoding === undefined
        ? undefined
        : {
            encoding,
            bounds,
            headers: this.#append(this.headers, encoding.headers),
            curves: this.#append(this.curves, encoding.curves),
          };
    this.#outlines.set(key, outline);
    return outline;
  }

  #append(grid: AtlasGrid<Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>>, words: ArrayLike<number>): number {
    const texels = words.length / grid.words;
    if (grid.used + texels > MAX_LINES * COLOR_ATLAS_WIDTH) {
      throw new GlyphError('resource-limit', 'the color glyphs drawn at once have more curves than one texture holds');
    }
    grid.reserve(texels);
    return grid.append(words);
  }
}

function refused(glyph: number, reason: string): GlyphError {
  return new GlyphError('artifact-invalid', `color glyph ${glyph} ${reason}`);
}

function stopNumbers(words: Uint32Array, floats: Float32Array, at: number, count: number): number[] {
  const numbers = Array.from(floats.subarray(at, at + count * STOP_STRIDE));
  for (let stop = 0; stop < count; stop += 1) numbers[stop * STOP_STRIDE + 1] = words[at + stop * STOP_STRIDE + 1]!;
  return numbers;
}

function union(left: Box, right: Box): Box {
  return [
    Math.min(left[0], right[0]),
    Math.min(left[1], right[1]),
    Math.max(left[2], right[2]),
    Math.max(left[3], right[3]),
  ];
}

/** One without extent comes out with its low corner past its high one, which no pixel lies in. */
function intersection(left: Box, right: Box): Box {
  return [
    Math.max(left[0], right[0]),
    Math.max(left[1], right[1]),
    Math.min(left[2], right[2]),
    Math.min(left[3], right[3]),
  ];
}

function transformedBox({ x, y, width, height }: ShapeBounds, matrix: ArrayLike<number>): Box {
  const [a, b, c, d, e, f] = Array.from(matrix) as unknown as Affine;
  const xs = [x, x + width].flatMap((px) => [y, y + height].map((py) => a * px + c * py + e));
  const ys = [x, x + width].flatMap((px) => [y, y + height].map((py) => b * px + d * py + f));
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
