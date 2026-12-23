import { AtlasGrid, SHAPE_ATLAS_WIDTH } from '../shape/atlas.js';
import { TEXEL } from '../shape/encode.js';
import {
  ColorAtlas,
  PROGRAM_GRADIENTS,
  PROGRAM_LAYERED,
  PROGRAM_SINGLE,
  PROGRAM_TEXT,
  type ColorProgram,
} from './atlas.js';
import type { ColorGlyphSource } from './record.js';

/** Texels per glyph: its bounds, then `[program, count, flags, unitsPerEm]`, the count negative unless it is flat. */
export const ROW_TEXELS = 2;
/** Texels across a tile, its margin included. */
export const TILE_SIZE = 128;
/** Texels kept clear around a glyph, so that no neighbour shows at the smallest mipmap level in use. */
export const TILE_MARGIN = 4;
/** The last mipmap level, at which a tile is 8 texels across. */
export const TILE_TOP_LEVEL = 4;
/** Single-color layers up to which a glyph is drawn from its outlines, not a tile. */
export const FLAT_LAYERS = 4;

/** The glyphs of one color font that have been drawn, with what every drawing of a glyph shares. */
export class ColorGlyphTable {
  readonly atlas: ColorAtlas;
  /** One word per glyph id: its row plus one. */
  readonly index: Uint32Array<ArrayBuffer>;
  readonly rows: AtlasGrid<Float32Array<ArrayBuffer>> = new AtlasGrid(TEXEL, (length) => new Float32Array(length));
  /** The program of each row. */
  readonly programs: ColorProgram[] = [];
  revision = 0;
  readonly #empty = new Set<number>();

  constructor(source: ColorGlyphSource, glyphCount: number) {
    this.atlas = new ColorAtlas(source);
    this.index = new Uint32Array(Math.ceil(glyphCount / SHAPE_ATLAS_WIDTH) * SHAPE_ATLAS_WIDTH);
  }

  /** The row of a glyph, added the first time it is asked for, or -1 when it draws nothing. */
  row(glyph: number): number {
    const known = this.index[glyph]!;
    if (known !== 0) return known - 1;
    if (this.#empty.has(glyph)) return -1;
    const program = this.atlas.program(glyph);
    if (program === undefined) {
      this.#empty.add(glyph);
      return -1;
    }
    const { address, count, flags, bounds, unitsPerEm } = program;
    this.rows.reserve(ROW_TEXELS);
    this.rows.append([...bounds, address, isFlat(program) ? count : -count, flags, unitsPerEm]);
    this.programs.push(program);
    this.index[glyph] = this.programs.length;
    this.revision += 1;
    return this.programs.length - 1;
  }
}

export const isSingle = ({ flags }: ColorProgram): boolean => (flags & PROGRAM_SINGLE) !== 0;

/** Drawn from its outlines at any size. */
export const isFlat = ({ count, flags }: ColorProgram): boolean =>
  (flags & (PROGRAM_LAYERED | PROGRAM_GRADIENTS)) === 0 && count <= FLAT_LAYERS;

/** A tile holds one picture, so a glyph that shows the text's own color among others cannot have one. */
export const hasTile = (program: ColorProgram): boolean => !isFlat(program) && (program.flags & PROGRAM_TEXT) === 0;
