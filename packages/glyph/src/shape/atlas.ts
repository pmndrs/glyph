import { GlyphError } from '../glyph-error.js';
import { encodeFill, encodeStroke, STROKE_RECORD_TEXELS, TEXEL, type FillEncoding } from './encode.js';
import type { ShapePath } from './path.js';

/** Texels per line of every atlas grid; shaders address it with this literal width. */
export const SHAPE_ATLAS_WIDTH = 1024;

/** The tallest texture every WebGPU device takes. */
export const MAX_LINES = 8192;

/** Words of a fill record that hold bases into the other grids. */
const HORIZONTAL_HEADERS = 8;
const VERTICAL_HEADERS = 9;
const CURVES = 10;

/** Where a path's fill or stroke records lie in the table. Addresses move when {@link ShapeAtlas.layout} changes. */
export interface ShapeRecords {
  /** The first record's texel. */
  readonly address: number;
  /** Records, each one instance: one for a fill, one per segment for a stroke. */
  readonly count: number;
}

type ShapePart = 'fill' | 'stroke';

interface Entry {
  address: number;
  readonly count: number;
  readonly records: Float32Array;
  readonly fill: FillEncoding | undefined;
  uses: number;
}

/** A linear grid of `words`-word texels that doubles its lines when it is full. */
export class AtlasGrid<Data extends Float32Array | Uint32Array> {
  data: Data;
  lines = 1;
  used = 0;
  readonly words: number;
  readonly #create: (length: number) => Data;

  constructor(words: number, create: (length: number) => Data) {
    this.words = words;
    this.#create = create;
    this.data = create(SHAPE_ATLAS_WIDTH * words);
  }

  fits(texels: number): boolean {
    return this.used + texels <= this.lines * SHAPE_ATLAS_WIDTH;
  }

  reserve(texels: number): void {
    if (this.fits(texels)) return;
    while (!this.fits(texels)) this.lines *= 2;
    const grown = this.#create(this.lines * SHAPE_ATLAS_WIDTH * this.words);
    grown.set(this.data);
    this.data = grown;
  }

  append(source: ArrayLike<number>): number {
    const base = this.used;
    this.data.set(source, base * this.words);
    this.used += source.length / this.words;
    return base;
  }
}

/**
 * Every outline the shapes of one renderer integration draw: a table of records, the fills' band headers and their
 * curves. A path is encoded once however many shapes show it, and stays encoded after its last shape leaves until the
 * space is needed; then what is unused is dropped and the rest moves together.
 */
export class ShapeAtlas {
  readonly table: AtlasGrid<Float32Array<ArrayBuffer>> = new AtlasGrid(TEXEL, (length) => new Float32Array(length));
  readonly headers: AtlasGrid<Uint32Array<ArrayBuffer>> = new AtlasGrid(1, (length) => new Uint32Array(length));
  readonly curves: AtlasGrid<Uint32Array<ArrayBuffer>> = new AtlasGrid(4, (length) => new Uint32Array(length));
  /** Changes whenever the grids' contents do: a renderer uploads them again. */
  revision = 0;
  /** Changes when records have moved: every address read before it is stale. */
  layout = 0;
  readonly #grids = [this.table, this.headers, this.curves] as const;
  #entries = { fill: new Map<ShapePath, Entry | null>(), stroke: new Map<ShapePath, Entry | null>() };

  /** Counts one more shape using parts of a path. When one cannot be encoded, none is held. */
  hold(path: ShapePath, parts: readonly ShapePart[]): void {
    for (const [index, part] of parts.entries()) {
      try {
        this.acquire(path, part);
      } catch (error) {
        for (const held of parts.slice(0, index)) this.release(path, held);
        throw error;
      }
    }
  }

  /** Counts one more shape using part of a path, encoding it if it is not resident. */
  acquire(path: ShapePath, part: ShapePart): void {
    let entry = this.#entries[part].get(path);
    if (entry === undefined) {
      entry = encode(path, part);
      if (entry !== null) this.#place(entry);
      this.#entries[part].set(path, entry);
    }
    if (entry !== null) entry.uses += 1;
  }

  release(path: ShapePath, part: ShapePart): void {
    const entry = this.#entries[part].get(path);
    if (entry === null) this.#entries[part].delete(path);
    else if (entry !== undefined) entry.uses -= 1;
  }

  /** The records of an acquired part; undefined when it draws nothing. */
  records(path: ShapePath, part: ShapePart): ShapeRecords | undefined {
    return this.#entries[part].get(path) ?? undefined;
  }

  #place(entry: Entry): void {
    this.#makeRoom(entry);
    const texels = texelsOf(entry);
    for (const [index, grid] of this.#grids.entries()) grid.reserve(texels[index]!);
    this.#append(entry);
    this.revision += 1;
  }

  /**
   * Drops what no shape uses when that is at least a quarter of all there is, or when a grid may not grow; otherwise the
   * grids grow instead. Moving everything costs as much as everything is large, so a small loss must not cause it.
   */
  #makeRoom(entry: Entry): void {
    const needed = texelsOf(entry);
    if (this.#grids.every((grid, index) => grid.fits(needed[index]!))) return;
    const unused = [0, 0, 0];
    for (const part of Object.values(this.#entries)) {
      for (const other of part.values()) {
        if (other?.uses !== 0) continue;
        for (const [index, texels] of texelsOf(other).entries()) unused[index]! += texels;
      }
    }
    const over = (spare: readonly number[]) =>
      this.#grids.some((grid, index) => grid.used - spare[index]! + needed[index]! > MAX_LINES * SHAPE_ATLAS_WIDTH);
    if (over(unused)) {
      throw new GlyphError(
        'resource-limit',
        'the shapes alive at once have more curves than one texture holds; dispose some, or simplify their paths',
      );
    }
    const words = (texels: (grid: AtlasGrid<Float32Array | Uint32Array>, index: number) => number) =>
      this.#grids.reduce((sum, grid, index) => sum + texels(grid, index) * grid.words, 0);
    if (over([0, 0, 0]) || words((_, index) => unused[index]!) * 4 >= words((grid) => grid.used)) this.#compact();
  }

  #append(entry: Entry): void {
    const { fill } = entry;
    entry.address = this.table.append(entry.records);
    if (fill === undefined) return;
    const headers = this.headers.append(fill.headers);
    const word = entry.address * TEXEL;
    this.table.data[word + HORIZONTAL_HEADERS] = headers;
    this.table.data[word + VERTICAL_HEADERS] = headers + fill.headers.length / 2;
    this.table.data[word + CURVES] = this.curves.append(fill.curves);
  }

  /** Drops what no shape uses and moves the rest together. */
  #compact(): void {
    this.table.used = this.headers.used = this.curves.used = 0;
    for (const part of Object.values(this.#entries)) {
      for (const [path, entry] of part) {
        if (entry === null) continue;
        if (entry.uses === 0) part.delete(path);
        else this.#append(entry);
      }
    }
    this.layout += 1;
  }
}

/** What an entry takes of the table, the headers and the curves. */
function texelsOf({ records, fill }: Entry): readonly [number, number, number] {
  return [records.length / TEXEL, fill?.headers.length ?? 0, (fill?.curves.length ?? 0) / 4];
}

function encode(path: ShapePath, part: ShapePart): Entry | null {
  if (part === 'fill') {
    const fill = encodeFill(path);
    return fill === undefined ? null : { address: 0, count: 1, records: fill.record, fill, uses: 0 };
  }
  const records = encodeStroke(path);
  if (records === undefined) return null;
  return { address: 0, count: records.length / (STROKE_RECORD_TEXELS * TEXEL), records, fill: undefined, uses: 0 };
}
