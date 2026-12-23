/** Which glyph has which tile, and what is drawn into it: the part of the tile cache that no renderer changes. */
import { GlyphError } from '../glyph-error.js';
import { reportUncaught } from '../render-failures.js';
import { AtlasGrid } from '../shape/atlas.js';
import { TEXEL } from '../shape/encode.js';
import type { ColorProgram } from './atlas.js';
import { isPicture, TILE_MARGIN, TILE_SIZE, type ColorGlyphTable } from './glyph-table.js';

const FIRST_SIZE = 512;
/** 256 tiles, 22 MB with mipmaps. */
const MAX_SIZE = 2048;
/** For pictures alone, which have nothing else to be drawn from: 1024 tiles, 85 MB with mipmaps, on each page. */
const MAX_PICTURE_SIZE = 4096;
const PAGE_TILES = (MAX_PICTURE_SIZE / TILE_SIZE) ** 2;
/** Four times as many pictures as Unicode has emoji, in 1.4 GB. A device holds at least 256 pages if it has the memory. */
export const MAX_PAGES = 16;
/** How many pictures are resized on one canvas, 2048 texels square. */
const SHEET_PICTURES = 256;
const SHEET_COLUMNS = 16;
/** Numbers per tile that runs a program: its place in clip space, the corners it shows, its program and its bounds. */
export const INSTANCE_NUMBERS = 16;

interface Tile {
  readonly font: TiledFont;
  readonly row: number;
  readonly cell: number;
  used: number;
}

/** The tiles of one font's glyphs in one renderer. */
export class TiledFont {
  readonly glyphs: ColorGlyphTable;
  /** One texel per row: the tile's content corner in texels, texels per font unit, and its page plus 1 once it is drawn. */
  readonly places: AtlasGrid<Float32Array<ArrayBuffer>> = new AtlasGrid(TEXEL, (length) => new Float32Array(length));
  /** Changes with `places`. */
  revision = 0;
  readonly tiles: (Tile | undefined)[] = [];
  /** The step of the glyphs that the tiles show, and the pass that first saw it. */
  step: number;
  movedIn = -1;
  /** The decoded pictures of rows on their way to a tile. */
  readonly pictures: (ImageBitmap | 'decoding' | undefined)[] = [];

  constructor(glyphs: ColorGlyphTable) {
    this.glyphs = glyphs;
    this.step = glyphs.step;
  }

  place(row: number, texel: readonly [number, number, number, number]): void {
    this.places.reserve(Math.max(row + 1 - this.places.used, 0));
    this.places.used = Math.max(this.places.used, row + 1);
    this.places.data.set(texel, row * TEXEL);
    this.revision += 1;
  }

  /** Decodes a row's picture. A failure is reported once, naming the glyph, which stays blank. */
  async decode(row: number): Promise<void> {
    this.pictures[row] = 'decoding';
    const { key } = this.glyphs.programs[row]!.image!;
    const bytes = this.glyphs.source.image!(key);
    try {
      this.pictures[row] = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]));
    } catch (cause) {
      const failure = `the picture of color glyph ${key} cannot be decoded`;
      reportUncaught(new GlyphError('artifact-invalid', failure, { cause }));
    }
  }

  release(row: number): void {
    const picture = this.pictures[row];
    if (typeof picture !== 'object') return;
    picture.close();
    this.pictures[row] = undefined;
  }

  dispose(): void {
    for (const row of this.pictures.keys()) this.release(row);
  }
}

/** One page's share of the tiles to draw. */
export interface TilePage {
  readonly page: number;
  /** {@link INSTANCE_NUMBERS} for each tile that runs a program. */
  readonly paints: Float32Array<ArrayBuffer>;
  readonly pictures: readonly PictureCopy[];
}

/**
 * The cells of one renderer's tile texture: squares of 128 texels in a texture that doubles from 512 to 2048 texels and
 * then gives the tile longest unseen to the next glyph. A glyph that finds all of them in use by the pass being drawn
 * stays without one, and its layers are run instead. A picture has none, so for pictures the texture grows on to 4096
 * texels and then by pages.
 */
export class TileCells<Font extends TiledFont> {
  /** The texture's texels across, and its pages: its owner makes a new one when they have changed. */
  size: number = FIRST_SIZE;
  pages = 1;
  readonly #cells: (Tile | undefined)[] = [];
  #refused = false;

  get empty(): boolean {
    return this.#cells.every((tile) => tile === undefined);
  }

  /**
   * Marks the tiles of these rows as used by the pass and gives those without one a cell, but for those whose shader
   * or picture is not ready. Returns what has to be drawn into the texture; `track` hears of pictures being decoded.
   *
   * In the pass that finds a font moved, its glyphs have no tile and run their layers: while an axis moves, a tile would
   * be drawn, with all its mipmaps, for one frame.
   */
  use(
    font: Font,
    rows: readonly number[],
    pass: number,
    ready: { readonly paints: boolean; readonly pictures: boolean },
    track: (work: Promise<void>) => void,
  ): readonly TilePage[] {
    const { programs } = font.glyphs;
    if (font.step !== font.glyphs.step) this.#follow(font, pass);
    const paints: number[] = [];
    const pictures: number[] = [];
    for (const row of rows) {
      const tile = font.tiles[row];
      if (tile !== undefined) tile.used = pass;
      else if (!isPicture(programs[row]!)) paints.push(row);
      else if (font.pictures[row] === undefined) track(font.decode(row));
      else if (font.pictures[row] !== 'decoding') pictures.push(row);
    }
    const drawn: Tile[] = [];
    for (const row of [...(ready.pictures ? pictures : []), ...(ready.paints && font.movedIn !== pass ? paints : [])]) {
      const cell = this.#room(isPicture(programs[row]!), pass);
      // Paints that follow pictures without room have none either.
      if (cell === undefined) break;
      const tile: Tile = { font, row, cell, used: pass };
      this.#cells[cell] = tile;
      font.tiles[row] = tile;
      drawn.push(tile);
    }
    return [...Map.groupBy(drawn, ({ cell }) => Math.floor(cell / PAGE_TILES))].map(([page, tiles]) =>
      this.#page(font, page, tiles),
    );
  }

  /** Frees the cells of a font. */
  release(font: Font): void {
    for (const tile of font.tiles) if (tile !== undefined) this.#cells[tile.cell] = undefined;
  }

  #cell(pass: number, most: number): number | undefined {
    const count = (this.size / TILE_SIZE) ** 2 * this.pages;
    let oldest: Tile | undefined;
    for (let cell = 0; cell < count; cell += 1) {
      const tile = this.#cells[cell];
      if (tile === undefined) return cell;
      if (tile.used !== pass && (oldest === undefined || tile.used < oldest.used)) oldest = tile;
    }
    if (oldest === undefined || this.size < most) return undefined;
    this.#free(oldest);
    return oldest.cell;
  }

  /** A cell for one more tile, with a further page where that is allowed. Pictures without room are reported once. */
  #room(picture: boolean, pass: number): number | undefined {
    const most = picture ? MAX_PICTURE_SIZE : MAX_SIZE;
    let cell = this.#cell(pass, most);
    if (cell === undefined && this.#grow(most, picture ? MAX_PAGES : 1)) cell = this.#cell(pass, most);
    if (cell === undefined && picture && !this.#refused) {
      this.#refused = true;
      const failure = `more than ${MAX_PAGES * PAGE_TILES} different color pictures are drawn at once`;
      reportUncaught(new GlyphError('resource-limit', `${failure}; the rest are left out`));
    }
    return cell;
  }

  /** Gives back the tiles of a font that moved, but for its pictures. */
  #follow(font: Font, pass: number): void {
    const { programs, step } = font.glyphs;
    font.step = step;
    font.movedIn = pass;
    for (const [row, tile] of font.tiles.entries()) {
      if (tile !== undefined && !isPicture(programs[row]!)) this.#free(tile);
    }
  }

  #free({ font, row, cell }: Tile): void {
    font.tiles[row] = undefined;
    font.release(row);
    font.place(row, [0, 0, 0, 0]);
    this.#cells[cell] = undefined;
  }

  #grow(most: number, pages: number): boolean {
    if (this.size < most) this.size *= 2;
    else if (this.pages < pages) this.pages += 1;
    else return false;
    return true;
  }

  #page(font: Font, page: number, tiles: readonly Tile[]): TilePage {
    const { size } = this;
    const instances: number[] = [];
    const pictures: PictureCopy[] = [];
    for (const { row, cell } of tiles) {
      const program = font.glyphs.programs[row]!;
      const { corner, scale, area } = tilePlacement(program, cellOrigin(cell % PAGE_TILES));
      const [left, top] = corner.map((texel) => (Math.floor(texel / TILE_SIZE) * TILE_SIZE * 2) / size - 1);
      const across = (TILE_SIZE * 2) / size;
      font.place(row, [corner[0]!, corner[1]!, scale, page + 1]);
      const { address, count, flags, bounds, image } = program;
      const place = [left!, -top!, across, -across] as const;
      if (image === undefined) instances.push(...place, ...area, address, count, flags, 0, ...bounds);
      else {
        pictures.push({
          place,
          picture: font.pictures[row] as ImageBitmap,
          width: (bounds[2] - bounds[0]) * scale,
          height: (bounds[3] - bounds[1]) * scale,
          mirrored: image.mirrored,
        });
        font.pictures[row] = undefined;
      }
    }
    return { page, paints: Float32Array.from(instances), pictures };
  }
}

export interface PictureCopy {
  /** The cell in clip space. */
  readonly place: readonly [number, number, number, number];
  readonly picture: ImageBitmap;
  /** Texels of the tile it fills. */
  readonly width: number;
  readonly height: number;
  readonly mirrored: boolean;
}

/** Pictures resized side by side by the browser, to be copied into their cells texel by texel. */
export interface PictureSheet {
  readonly canvas: OffscreenCanvas;
  /** Eight numbers per picture: its cell in clip space, then its upper left corner on the canvas and two unused. */
  readonly instances: Float32Array<ArrayBuffer>;
  readonly count: number;
}

/** The sheets of these pictures, each painted when it is asked for, and the decoded pictures let go. */
export function* pictureSheets(pictures: readonly PictureCopy[], readable = false): Generator<PictureSheet> {
  for (let first = 0; first < pictures.length; first += SHEET_PICTURES) {
    const copies = pictures.slice(first, first + SHEET_PICTURES);
    const columns = Math.min(copies.length, SHEET_COLUMNS);
    const canvas = new OffscreenCanvas(columns * TILE_SIZE, Math.ceil(copies.length / columns) * TILE_SIZE);
    const context = canvas.getContext('2d', { willReadFrequently: readable })!;
    context.imageSmoothingQuality = 'high';
    const instances = new Float32Array(copies.length * 8);
    for (const [index, { place, picture, width, height, mirrored }] of copies.entries()) {
      const [x, y] = [(index % columns) * TILE_SIZE, Math.floor(index / columns) * TILE_SIZE];
      instances.set([...place, x, y, 0, 0], index * 8);
      context.setTransform(mirrored ? -1 : 1, 0, 0, 1, x + TILE_MARGIN + (mirrored ? width : 0), y + TILE_MARGIN);
      context.drawImage(picture, 0, 0, width, height);
      picture.close();
    }
    yield { canvas, instances, count: copies.length };
  }
}

/** Cells fill the first 512 texels square, then the rest of the first 1024, so that a larger texture moves none. */
function cellOrigin(cell: number): readonly [number, number] {
  let side = FIRST_SIZE / TILE_SIZE;
  if (cell < side * side) return [(cell % side) * TILE_SIZE, Math.floor(cell / side) * TILE_SIZE];
  while (cell >= (side * 2) ** 2) side *= 2;
  const rest = cell - side * side;
  // The right half of the old rows, then whole rows below them.
  if (rest < side * side) return [(side + (rest % side)) * TILE_SIZE, Math.floor(rest / side) * TILE_SIZE];
  const below = rest - side * side;
  return [(below % (side * 2)) * TILE_SIZE, (side + Math.floor(below / (side * 2))) * TILE_SIZE];
}

/** How a glyph lies in the tile whose upper left texel is `[x, y]`. */
export function tilePlacement(
  { bounds }: ColorProgram,
  [x, y]: readonly [number, number],
): {
  readonly corner: readonly [number, number];
  readonly scale: number;
  readonly area: readonly [number, number, number, number];
} {
  const [xMin, yMin, xMax, yMax] = bounds;
  const scale = (TILE_SIZE - TILE_MARGIN * 2) / Math.max(xMax - xMin, yMax - yMin, 1e-6);
  const margin = TILE_MARGIN / scale;
  return {
    corner: [x + TILE_MARGIN, y + TILE_MARGIN],
    scale,
    /** What the whole cell shows, from its upper left corner to its lower right. */
    area: [xMin - margin, yMax + margin, xMin - margin + TILE_SIZE / scale, yMax + margin - TILE_SIZE / scale],
  };
}
