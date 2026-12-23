import { Geometry3D, Box, type BaseMaterial3D } from '@pixi/3d';
import { Buffer, BufferImageSource, BufferUsage, Texture } from 'pixi.js';

import { ShapeAtlas, SHAPE_ATLAS_WIDTH, type AtlasGrid } from '../../shape/atlas.js';
import { encodeStroke, FILL_RECORD_TEXELS, STROKE_RECORD_TEXELS, TEXEL } from '../../shape/encode.js';
import { PaintTable } from '../../shape/gradient.js';
import type { ShapePath } from '../../shape/path.js';
import type { ShapePart } from '../../shape/style.js';

/** The curves every fill draws from. Stroke records hold all a stroke needs, so they live in vertices alone. */
const atlas = new ShapeAtlas();
const headers = gridTexture(atlas.headers, 1, 'glyph shape headers');
const curves = gridTexture(atlas.curves, 4, 'glyph shape curves');
/** The gradients of every shape. */
export const paints: PaintTable = new PaintTable();
const paintTexture = gridTexture(paints.grid, 4, 'glyph shape paints');
/** The textures a shape's material binds, by the names its bits give them. */
export const shapeTextures: Readonly<Record<string, Texture>> = {
  glyphShapeHeaders: headers.texture,
  glyphShapeCurves: curves.texture,
};
/** Those of a material whose shapes may have gradients. */
export const gradientTextures: Readonly<Record<string, Texture>> = {
  ...shapeTextures,
  glyphShapePaints: paintTexture.texture,
};

/** Corner and part, then a record: the vertex every outline shares. */
const CORNER_WORDS = 3;
const RECORD_WORDS = STROKE_RECORD_TEXELS * TEXEL;
const VERTEX_WORDS = CORNER_WORDS + RECORD_WORDS;
const RECORD_ATTRIBUTES = ['aShapeFirst', 'aShapeSecond', 'aShapeThird', 'aShapeOwn', 'aShapeOthers'];
const CORNERS = [0, 0, 1, 0, 1, 1, 0, 1];
const EMPTY = new Float32Array(0);

/** Floats per vertex of the style a drawing's vertices hold, in the order of {@link STYLE_ATTRIBUTES}. */
export const STYLE_VERTEX_WORDS = 24;
const STYLE_ATTRIBUTES = ['aShapeBasis', 'aShapeOrigin', 'aShapeFill', 'aShapeStroke', 'aShapeLine', 'aShapeDash'];

/** One path's fill or stroke. */
export interface Outline {
  readonly path: ShapePath;
  readonly part: ShapePart;
}

/** The quads of a list of outlines, in its order, whose vertices follow the atlas when its records move. */
export class ShapeOutlines {
  readonly geometry: Geometry3D;
  /** Quads of each outline. */
  readonly counts: readonly number[];
  /** The style of every vertex, for the shapes of a drawing. */
  readonly style: Buffer | undefined;
  readonly #outlines: readonly Outline[];
  readonly #vertices: Float32Array<ArrayBuffer>;

  constructor(outlines: readonly Outline[], styled: boolean) {
    this.#outlines = outlines;
    const fills = outlines.filter(({ part }) => part === 'fill');
    for (const [index, { path }] of fills.entries()) {
      try {
        atlas.acquire(path, 'fill');
      } catch (error) {
        for (const held of fills.slice(0, index)) atlas.release(held.path, 'fill');
        throw error;
      }
    }
    const records = outlines.map(({ path, part }) =>
      part === 'fill' ? fillRecord(path) : (encodeStroke(path) ?? EMPTY),
    );
    this.counts = records.map((words) => words.length / RECORD_WORDS);
    // PixiJS 3D takes no empty geometry: an outline of nothing is one quad whose corners are all the same.
    const quads = Math.max(
      this.counts.reduce((sum, count) => sum + count, 0),
      1,
    );
    this.#vertices = new Float32Array(quads * 4 * VERTEX_WORDS);
    let quad = 0;
    for (const [index, words] of records.entries()) {
      const isStroke = outlines[index]!.part === 'stroke' ? 1 : 0;
      for (let record = 0; record < words.length; record += RECORD_WORDS) {
        this.#write(quad, isStroke, words.subarray(record, record + RECORD_WORDS));
        quad += 1;
      }
    }
    const indices = new Uint32Array(quads * 6);
    // Counter-clockwise from +z once the shader has negated y.
    const corners = [0, 2, 1, 0, 3, 2];
    for (let index = 0; index < indices.length; index += 1) {
      indices[index] = Math.floor(index / 6) * 4 + corners[index % 6]!;
    }
    const buffer = vertexBuffer(this.#vertices);
    this.style = styled ? vertexBuffer(new Float32Array(quads * 4 * STYLE_VERTEX_WORDS)) : undefined;
    this.geometry = new Geometry3D({
      attributes: {
        aPosition: { buffer, format: 'float32x3', stride: VERTEX_WORDS * 4, offset: 0 },
        ...vec4Attributes(buffer, RECORD_ATTRIBUTES, VERTEX_WORDS, CORNER_WORDS),
        ...(this.style === undefined ? {} : vec4Attributes(this.style, STYLE_ATTRIBUTES, STYLE_VERTEX_WORDS, 0)),
      },
      indices,
      dynamic: styled,
      // The shader places the corners by the shape's style, so no box of the vertices bounds them. An empty one is
      // never culled.
      bounds3D: new Box(),
    });
    live.add(this);
    syncAtlas();
  }

  /** The atlas moved its records, which only a fill's vertices point into. */
  relocate(): void {
    let quad = 0;
    for (const [index, { path, part }] of this.#outlines.entries()) {
      if (part === 'fill' && this.counts[index] === 1) this.#write(quad, 0, fillRecord(path));
      quad += this.counts[index]!;
    }
    if (this.geometry.dynamic) this.geometry.attributes['aPosition']!.buffer.update();
    else this.geometry.unload();
  }

  destroy(): void {
    live.delete(this);
    this.geometry.destroy(true);
    for (const { path, part } of this.#outlines) if (part === 'fill') atlas.release(path, part);
  }

  #write(quad: number, isStroke: 0 | 1, record: Float32Array): void {
    for (let corner = 0; corner < 4; corner += 1) {
      const word = (quad * 4 + corner) * VERTEX_WORDS;
      this.#vertices.set([CORNERS[corner * 2]!, CORNERS[corner * 2 + 1]!, isStroke], word);
      this.#vertices.set(record, word + CORNER_WORDS);
    }
  }
}

const live = new Set<ShapeOutlines>();
/** Geometry shared by every lone shape that draws the same parts of one path, so PixiJS 3D instances them. */
const shared = new Map<ShapePath, Map<string, { readonly outlines: ShapeOutlines; uses: number }>>();

/** The geometry of one shape's parts. Give it back with {@link releaseOutlines}. */
export function acquireOutlines(path: ShapePath, parts: readonly ShapePart[]): Geometry3D {
  const key = parts.join();
  const variants = shared.get(path) ?? new Map<string, { readonly outlines: ShapeOutlines; uses: number }>();
  let entry = variants.get(key);
  if (entry === undefined) {
    const outlines = parts.map((part) => ({ path, part }));
    entry = { outlines: new ShapeOutlines(outlines, false), uses: 0 };
    variants.set(key, entry);
    shared.set(path, variants);
  }
  entry.uses += 1;
  return entry.outlines.geometry;
}

export function releaseOutlines(path: ShapePath, parts: readonly ShapePart[]): void {
  const variants = shared.get(path)!;
  const entry = variants.get(parts.join())!;
  entry.uses -= 1;
  if (entry.uses > 0) return;
  variants.delete(parts.join());
  if (variants.size === 0) shared.delete(path);
  entry.outlines.destroy();
}

const materials = new Set<BaseMaterial3D>();

/** Keeps the size of the atlas in a material, which its shader addresses the textures with. */
export function trackMaterial(material: BaseMaterial3D): void {
  materials.add(material);
  material.data['shapeLines'] = [atlas.headers.lines, atlas.curves.lines];
  if ('glyphShapePaints' in material.textures) material.data['shapePaintLines'] = paints.grid.lines;
}

let paintRevision = 0;

/** Uploads the gradients if any has changed. */
export function syncPaints(): void {
  if (paintRevision === paints.revision) return;
  paintRevision = paints.revision;
  if (paintTexture.update(true)) for (const material of materials) trackMaterial(material);
}

export function untrackMaterial(material: BaseMaterial3D): void {
  materials.delete(material);
}

let layout = atlas.layout;

/** Brings the textures, materials and vertices up to the atlas, which appends to its grids until it moves everything. */
function syncAtlas(): void {
  const moved = layout !== atlas.layout;
  layout = atlas.layout;
  const grown = [headers.update(moved), curves.update(moved)].includes(true);
  if (grown) for (const material of materials) trackMaterial(material);
  if (moved) for (const outlines of live) outlines.relocate();
}

/** A fill's record, padded to the length of a stroke's; empty when the path encloses nothing. */
function fillRecord(path: ShapePath): Float32Array {
  const address = atlas.records(path, 'fill')?.address;
  if (address === undefined) return EMPTY;
  const record = new Float32Array(RECORD_WORDS);
  record.set(atlas.table.data.subarray(address * TEXEL, (address + FILL_RECORD_TEXELS) * TEXEL));
  return record;
}

function vertexBuffer(data: Float32Array<ArrayBuffer>): Buffer {
  return new Buffer({ data, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST });
}

function vec4Attributes(buffer: Buffer, names: readonly string[], stride: number, start: number) {
  return Object.fromEntries(
    names.map((name, index) => [
      name,
      { buffer, format: 'float32x4' as const, stride: stride * 4, offset: (start + index * 4) * 4 },
    ]),
  );
}

/** A grid of u32 words as rgba8unorm texels, the one format PixiJS 3D's float-sampled material textures keep exact. */
function gridTexture(
  grid: AtlasGrid<Uint32Array<ArrayBuffer> | Float32Array<ArrayBuffer>>,
  words: number,
  label: string,
) {
  const texelsPerLine = SHAPE_ATLAS_WIDTH * words;
  const source = new BufferImageSource({
    resource: new Uint8Array(grid.data.buffer),
    width: texelsPerLine,
    height: grid.lines,
    format: 'rgba8unorm',
    scaleMode: 'nearest',
    autoGenerateMipmaps: false,
    alphaMode: 'no-premultiply-alpha',
    label,
  });
  let uploaded = 0;
  return {
    texture: new Texture({ source, label }),
    /** Uploads what is new; true when the texture now has more lines. */
    update(whole: boolean): boolean {
      const start = whole ? 0 : uploaded;
      uploaded = grid.used;
      const grown = source.height !== grid.lines;
      if (grown) {
        source.resource = new Uint8Array(grid.data.buffer);
        source.resize(texelsPerLine, grid.lines);
      }
      if (grown || start < grid.used) source.update(start * words, grid.used * words);
      return grown;
    },
  };
}
