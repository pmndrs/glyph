import { AtlasGrid, SHAPE_ATLAS_WIDTH } from '../shape/atlas.js';
import { TEXEL } from '../shape/encode.js';
import { ColorAtlas, PROGRAM_IMAGE, PROGRAM_SINGLE, PROGRAM_TEXT, type ColorProgram } from './atlas.js';
import type { ColorGlyphSource } from './record.js';

/** Texels per glyph: its bounds, then `[program, count, flags, unitsPerEm]`. */
export const ROW_TEXELS = 2;
/** Texels across a tile, its margin included. */
export const TILE_SIZE = 128;
/** Texels kept clear around a glyph, so that no neighbour shows at the smallest mipmap level in use. */
export const TILE_MARGIN = 4;
/** The last mipmap level, at which a tile is 8 texels across. */
export const TILE_TOP_LEVEL = 4;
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
  /** Whether a glyph with a row is a picture. */
  pictures = false;
  source: ColorGlyphSource;
  /** Advances with every {@link move}. */
  step = 0;
  /** The step each row was encoded at. */
  readonly #steps: number[] = [];

  constructor(source: ColorGlyphSource, glyphCount: number) {
    this.source = source;
    this.atlas = new ColorAtlas(source);
    this.index = new Uint32Array(Math.ceil(glyphCount / SHAPE_ATLAS_WIDTH) * SHAPE_ATLAS_WIDTH);
  }

  /**
   * Goes to another instance of the font: another place on its axes or another palette. Glyphs keep their rows and are
   * encoded again when they are next asked for, which whoever draws them must do before the next frame.
   */
  move(source: ColorGlyphSource): void {
    this.source = source;
    this.atlas.move(source);
    this.#empty.clear();
    this.step += 1;
  }

  /** The row of a glyph, added the first time it is asked for, or -1 when it draws nothing. */
  row(glyph: number): number {
    const known = this.index[glyph]! - 1;
    if (known >= 0 && this.#steps[known] === this.step) return known;
    if (this.#empty.has(glyph)) return -1;
    const program = this.atlas.program(glyph);
    if (program === undefined) {
      this.#empty.add(glyph);
      // Its row stays its own, and has no extent now.
      if (known >= 0) this.rows.data.fill(0, known * ROW_TEXELS * TEXEL, (known + 1) * ROW_TEXELS * TEXEL);
      this.revision += 1;
      return -1;
    }
    const { address, count, flags, bounds, unitsPerEm } = program;
    const texels = [...bounds, address, count, flags, unitsPerEm];
    this.revision += 1;
    if (program.image !== undefined) this.pictures = true;
    if (known >= 0) {
      this.rows.data.set(texels, known * ROW_TEXELS * TEXEL);
      this.programs[known] = program;
      this.#steps[known] = this.step;
      return known;
    }
    this.rows.reserve(ROW_TEXELS);
    this.rows.append(texels);
    this.programs.push(program);
    this.#steps.push(this.step);
    this.index[glyph] = this.programs.length;
    return this.programs.length - 1;
  }
}

/** Drawn from its outline at any size. */
export const isSingle = ({ flags }: ColorProgram): boolean => (flags & PROGRAM_SINGLE) !== 0;

export const isPicture = ({ flags }: ColorProgram): boolean => (flags & PROGRAM_IMAGE) !== 0;

/** A tile holds one picture, so a glyph that shows the text's own color among others cannot have one. */
export const hasTile = (program: ColorProgram): boolean => !isSingle(program) && (program.flags & PROGRAM_TEXT) === 0;
