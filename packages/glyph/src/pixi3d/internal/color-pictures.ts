/** The pictures of a color font in PixiJS 3D: one array texture that every renderer uploads for itself. */
import { BufferImageSource, Texture } from 'pixi.js';

import { TILE_SIZE } from '../../color/glyph-table.js';
import { MAX_PAGES, pictureSheets, tilePlacement, type PictureCopy, type TiledFont } from '../../color/tiles.js';
import { GlyphError } from '../../glyph-error.js';
import { reportUncaught } from '../../render-failures.js';

const COLUMNS = 32;
const WIDTH = COLUMNS * TILE_SIZE;
const PAGE_PICTURES = COLUMNS * COLUMNS;
/** Texels in a row of pictures. */
const ROW_TEXELS = WIDTH * TILE_SIZE;

const pending = new Set<Promise<void>>();

/** Resolves once every picture asked for so far is ready, for all roots. */
export async function picturesSettled(): Promise<void> {
  while (pending.size > 0) await Promise.all(pending);
}

/**
 * Pictures side by side in rows of 32, which a texture that doubles in height and then adds pages never moves. Text
 * here keeps its meshes from frame to frame without telling when it is seen, so a picture stays as long as its font.
 */
export class ColorPictures {
  texture: Texture;
  /** Rows of pictures on each page, and the pages. */
  #rows = 1;
  #pages = 1;
  #bytes: Uint8Array<ArrayBuffer> = new Uint8Array(ROW_TEXELS * 4);
  #used = 0;
  #refused = false;
  #disposed = false;
  readonly #font: TiledFont;
  readonly #changed: (replaced: boolean) => void;

  /** `changed` hears when places have changed, and whether the texture is another one. */
  constructor(font: TiledFont, changed: (replaced: boolean) => void) {
    this.#font = font;
    this.#changed = changed;
    this.texture = this.#create();
  }

  get size(): readonly [number, number] {
    return [WIDTH, this.#rows * TILE_SIZE];
  }

  /** Brings the pictures of these rows, which have not been asked for before, into the texture once they are decoded. */
  add(rows: readonly number[]): void {
    const work = Promise.all(rows.map((row) => this.#font.decode(row)))
      .then(() => this.#show(rows))
      .catch(reportUncaught)
      .finally(() => pending.delete(work));
    pending.add(work);
  }

  dispose(): void {
    this.#disposed = true;
    this.texture.destroy(true);
  }

  #show(rows: readonly number[]): void {
    const { pictures, glyphs } = this.#font;
    if (this.#disposed) {
      for (const row of rows) this.#font.release(row);
      return;
    }
    // One whose picture cannot be decoded has been reported, and stays blank.
    const decoded = rows.filter((row) => typeof pictures[row] === 'object');
    const room = MAX_PAGES * PAGE_PICTURES - this.#used;
    if (decoded.length > room) this.#refuse(decoded.splice(Math.max(room, 0)));
    if (decoded.length === 0) return;
    const first = this.#used;
    this.#used += decoded.length;
    const replaced = this.#reserve();
    const copies = decoded.map((row, index): PictureCopy => {
      const cell = first + index;
      const program = glyphs.programs[row]!;
      const origin = [(cell % COLUMNS) * TILE_SIZE, Math.floor((cell % PAGE_PICTURES) / COLUMNS) * TILE_SIZE] as const;
      const { corner, scale } = tilePlacement(program, origin);
      this.#font.place(row, [...corner, scale, Math.floor(cell / PAGE_PICTURES) + 1]);
      const [xMin, yMin, xMax, yMax] = program.bounds;
      const picture = pictures[row] as ImageBitmap;
      pictures[row] = undefined;
      return {
        place: [cell, 0, 0, 0],
        picture,
        width: (xMax - xMin) * scale,
        height: (yMax - yMin) * scale,
        mirrored: program.image!.mirrored,
      };
    });
    for (const { canvas, instances, count } of pictureSheets(copies, true)) {
      const { data, width } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      for (let index = 0; index < count; index += 1) {
        const [cell, , , , x, y] = instances.subarray(index * 8) as unknown as number[];
        this.#write(cell!, data, width, x!, y!);
      }
    }
    if (replaced) {
      const before = this.texture;
      this.texture = this.#create();
      this.#changed(true);
      before.destroy(true);
      return;
    }
    const start = Math.floor(first / COLUMNS) * ROW_TEXELS;
    (this.texture.source as BufferImageSource).update(start, Math.ceil(this.#used / COLUMNS) * ROW_TEXELS);
    this.#changed(false);
  }

  #refuse(rows: readonly number[]): void {
    for (const row of rows) this.#font.release(row);
    if (this.#refused) return;
    this.#refused = true;
    const failure = `more than ${MAX_PAGES * PAGE_PICTURES} different color pictures of one font are drawn`;
    reportUncaught(new GlyphError('resource-limit', `${failure}; the rest are left out`));
  }

  /** Makes room for the pictures in use; true when the texture has to be another one. */
  #reserve(): boolean {
    const [rows, pages] = [this.#rows, this.#pages];
    while (this.#rows < COLUMNS && this.#used > this.#rows * COLUMNS) this.#rows *= 2;
    this.#pages = Math.max(pages, Math.ceil(this.#used / PAGE_PICTURES));
    if (this.#rows === rows && this.#pages === pages) return false;
    const bytes = new Uint8Array(this.#rows * this.#pages * ROW_TEXELS * 4);
    bytes.set(this.#bytes);
    this.#bytes = bytes;
    return true;
  }

  /** Copies one picture from a sheet, multiplied by its alpha, which PixiJS does not do for an array of textures. */
  #write(cell: number, data: Uint8ClampedArray, width: number, x: number, y: number): void {
    const column = (cell % COLUMNS) * TILE_SIZE;
    const top = Math.floor(cell / COLUMNS) * TILE_SIZE;
    for (let line = 0; line < TILE_SIZE; line += 1) {
      let from = ((y + line) * width + x) * 4;
      let to = ((top + line) * WIDTH + column) * 4;
      for (const end = from + TILE_SIZE * 4; from < end; from += 4, to += 4) {
        const alpha = data[from + 3]!;
        for (let channel = 0; channel < 3; channel += 1) {
          this.#bytes[to + channel] = Math.round((data[from + channel]! * alpha) / 255);
        }
        this.#bytes[to + 3] = alpha;
      }
    }
  }

  #create(): Texture {
    const label = 'glyph color pictures';
    const source = new BufferImageSource({
      resource: this.#bytes,
      width: WIDTH,
      height: this.#rows * TILE_SIZE,
      arrayLayerCount: this.#pages,
      // One page would be taken for a texture without pages, which the shader's slot rejects.
      viewDimension: '2d-array',
      format: 'rgba8unorm',
      autoGenerateMipmaps: true,
      scaleMode: 'linear',
      mipmapFilter: 'linear',
      maxAnisotropy: 4,
      alphaMode: 'no-premultiply-alpha',
      label,
    });
    return new Texture({ source, label });
  }
}
