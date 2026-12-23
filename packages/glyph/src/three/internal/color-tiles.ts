import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

import type { ColorProgram } from '../../color/atlas.js';
import { isPicture, TILE_MARGIN, TILE_SIZE, type ColorGlyphTable } from '../../color/glyph-table.js';
import { GlyphError } from '../../glyph-error.js';
import { reportUncaught } from '../../render-failures.js';
import { TEXEL } from '../../shape/encode.js';
import { AtlasGrid, SHAPE_ATLAS_WIDTH } from '../../shape/atlas.js';
import { colorGlyph } from '../../shaders/tsl/color.js';

const FIRST_SIZE = 512;
/** 256 tiles, 22 MB with mipmaps. */
const MAX_SIZE = 2048;
/** For pictures alone, which have nothing else to be drawn from: 1024 tiles, 85 MB with mipmaps, on each page. */
const MAX_PICTURE_SIZE = 4096;
const PAGE_TILES = (MAX_PICTURE_SIZE / TILE_SIZE) ** 2;
/** Four times as many pictures as Unicode has emoji, in 1.4 GB. A device holds at least 256 pages if it has the memory. */
const MAX_PAGES = 16;
/** How many pictures are resized on one canvas, 2048 texels square. */
const SHEET_PICTURES = 256;
const INSTANCE_NUMBERS = 16;

type Grid = AtlasGrid<Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>>;

/** A grid as a texture. One that has grown is another texture, because the pass being drawn may still read the old. */
export class GridTexture {
  texture: THREE.DataTexture;
  readonly #grid: Pick<Grid, 'data' | 'lines'>;
  readonly #format: THREE.PixelFormat;
  #lines: number;

  constructor(grid: Pick<Grid, 'data' | 'lines'>, format: THREE.PixelFormat) {
    this.#grid = grid;
    this.#format = format;
    this.#lines = grid.lines;
    this.texture = this.#create();
  }

  update(): void {
    if (this.#lines !== this.#grid.lines) {
      this.#lines = this.#grid.lines;
      disposeLater(this.texture);
      this.texture = this.#create();
    }
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }

  #create(): THREE.DataTexture {
    const { data, lines } = this.#grid;
    const type = data instanceof Float32Array ? THREE.FloatType : THREE.UnsignedIntType;
    const texture = new THREE.DataTexture(data, SHAPE_ATLAS_WIDTH, lines, this.#format, type);
    texture.needsUpdate = true;
    return texture;
  }
}

/** Rendering is synchronous, so by the next task the pass that may use it has been handed to the GPU. */
function disposeLater(resource: { dispose(): void }): void {
  setTimeout(() => resource.dispose());
}

/** The textures of a font's color glyphs, the same for every renderer. */
export class ColorFontTextures {
  readonly glyphs: ColorGlyphTable;
  readonly index: GridTexture;
  readonly rows: GridTexture;
  readonly table: GridTexture;
  readonly headers: GridTexture;
  readonly curves: GridTexture;
  #revision = 0;

  constructor(glyphs: ColorGlyphTable) {
    this.glyphs = glyphs;
    const { atlas, index, rows } = glyphs;
    this.index = new GridTexture({ data: index, lines: index.length / SHAPE_ATLAS_WIDTH }, THREE.RedIntegerFormat);
    this.rows = new GridTexture(rows, THREE.RGBAFormat);
    this.table = new GridTexture(atlas.table, THREE.RGBAFormat);
    this.headers = new GridTexture(atlas.headers, THREE.RedIntegerFormat);
    this.curves = new GridTexture(atlas.curves, THREE.RGBAIntegerFormat);
  }

  update(): void {
    if (this.#revision === this.glyphs.revision) return;
    this.#revision = this.glyphs.revision;
    for (const texture of [this.index, this.rows, this.table, this.headers, this.curves]) texture.update();
  }

  dispose(): void {
    for (const texture of [this.index, this.rows, this.table, this.headers, this.curves]) texture.dispose();
  }
}

interface Tile {
  readonly font: FontTiles;
  readonly row: number;
  readonly cell: number;
  used: number;
}

/** Where one font's tiles lie in one renderer's texture. */
export class FontTiles {
  readonly font: ColorFontTextures;
  readonly places: AtlasGrid<Float32Array<ArrayBuffer>> = new AtlasGrid(TEXEL, (length) => new Float32Array(length));
  readonly texture: GridTexture;
  readonly tiles: (Tile | undefined)[] = [];
  /** The decoded pictures of rows on their way to a tile. */
  readonly pictures: (ImageBitmap | 'decoding' | undefined)[] = [];
  readonly scene: THREE.Scene = new THREE.Scene();
  readonly material: THREE.NodeMaterial;
  readonly geometry: THREE.InstancedBufferGeometry = new THREE.InstancedBufferGeometry();

  constructor(font: ColorFontTextures) {
    this.font = font;
    this.texture = new GridTexture(this.places, THREE.RGBAFormat);
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3));
    this.geometry.setIndex([0, 2, 1, 0, 3, 2]);
    this.setInstances([new Float32Array(INSTANCE_NUMBERS)]);
    const resources = [font.table, font.headers, font.curves].map(({ texture }) => TSL.texture(texture, TSL.vec2(0)));
    this.material = tileMaterial(resources[0]!, resources[1]!, resources[2]!, () => {
      for (const [index, source] of [font.table, font.headers, font.curves].entries()) {
        resources[index]!.value = source.texture;
      }
    });
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  /** {@link INSTANCE_NUMBERS} per tile: its place in clip space, the corners it shows, its program and its bounds. */
  setInstances(instances: readonly Float32Array[]): void {
    const data = new Float32Array(instances.length * INSTANCE_NUMBERS);
    for (const [index, instance] of instances.entries()) data.set(instance, index * INSTANCE_NUMBERS);
    const buffer = new THREE.InstancedInterleavedBuffer(data, INSTANCE_NUMBERS);
    for (const [name, offset] of [
      ['cell', 0],
      ['area', 4],
      ['program', 8],
      ['bounds', 12],
    ] as const) {
      this.geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, 4, offset));
    }
    this.geometry.instanceCount = instances.length;
  }

  place(row: number, texel: readonly [number, number, number, number]): void {
    this.places.reserve(Math.max(row + 1 - this.places.used, 0));
    this.places.used = Math.max(this.places.used, row + 1);
    this.places.data.set(texel, row * TEXEL);
    this.texture.update();
  }

  /** Decodes a row's picture. A failure is reported once, naming the glyph, which stays blank. */
  async decode(row: number): Promise<void> {
    this.pictures[row] = 'decoding';
    const { key } = this.font.glyphs.programs[row]!.image!;
    const bytes = this.font.glyphs.source.image!(key);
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
    this.texture.dispose();
    this.material.dispose();
    this.geometry.dispose();
  }
}

/**
 * The tiles of every color font one renderer draws: squares of 128 texels in one array texture that doubles from 512 to
 * 2048 texels and then gives the tile longest unseen to the next glyph. A glyph that finds all of them in use by the pass
 * being drawn stays without one, and its layers are run instead. A picture has none, so for pictures the texture grows on
 * to 4096 texels and then by pages.
 */
export class ColorTiles {
  target: THREE.RenderTarget = tileTarget(FIRST_SIZE, 1);
  readonly #fonts = new Map<ColorFontTextures, FontTiles>();
  readonly #cells: (Tile | undefined)[] = [];
  readonly #shaders: Record<'paints' | 'pictures', 'idle' | 'compiling' | 'ready'> = {
    paints: 'idle',
    pictures: 'idle',
  };
  #pictures: PictureCopies | undefined;
  #refused = false;
  readonly #camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  readonly #pending = new Set<Promise<void>>();

  font(font: ColorFontTextures): FontTiles {
    let tiles = this.#fonts.get(font);
    if (tiles === undefined) this.#fonts.set(font, (tiles = new FontTiles(font)));
    return tiles;
  }

  /** Resolves once every shader that glyphs drawn so far have asked for has compiled. */
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.all(this.#pending);
  }

  /** Runs a compilation in a task of its own, because a pass is being drawn now, and after those already asked for. */
  compile(renderer: THREE.Renderer, target: THREE.RenderTarget | null, start: () => Promise<unknown>): Promise<void> {
    const before = [...this.#pending];
    // A pipeline depends on the target's formats, not on the target, which its owner may dispose of meanwhile.
    const like = target?.clone() ?? null;
    like?.setSize(1, 1);
    const run = async (): Promise<void> => {
      await new Promise((resolve) => setTimeout(resolve));
      await Promise.allSettled(before);
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(like);
      const compiled = start();
      renderer.setRenderTarget(previous);
      await compiled;
      like?.dispose();
    };
    return this.#track(run());
  }

  #track(work: Promise<void>): Promise<void> {
    const pending = work.finally(() => this.#pending.delete(pending));
    this.#pending.add(pending);
    return pending;
  }

  /** Compiles the shaders that draw tiles, the first time each is needed. */
  prepare(
    renderer: THREE.Renderer,
    font: FontTiles,
    needs: { readonly paints: boolean; readonly pictures: boolean },
  ): void {
    const shaders = this.#shaders;
    const start = (name: 'paints' | 'pictures', scene: () => THREE.Scene) => {
      if (!needs[name] || shaders[name] !== 'idle') return;
      shaders[name] = 'compiling';
      void this.compile(renderer, this.target, () => renderer.compileAsync(scene(), this.#camera)).then(() => {
        shaders[name] = 'ready';
      });
    };
    start('paints', () => font.scene);
    start('pictures', () => (this.#pictures ??= new PictureCopies()).scene);
  }

  /** Makes the tiles of these rows ready for the pass, but for those whose shader or picture is not. */
  use(renderer: THREE.Renderer, font: FontTiles, rows: readonly number[], pass: number): void {
    const { programs } = font.font.glyphs;
    const paints: number[] = [];
    const pictures: number[] = [];
    for (const row of rows) {
      const tile = font.tiles[row];
      if (tile !== undefined) tile.used = pass;
      else if (!isPicture(programs[row]!)) paints.push(row);
      else if (font.pictures[row] === undefined) this.#track(font.decode(row));
      else if (font.pictures[row] !== 'decoding') pictures.push(row);
    }
    const missing = [
      ...(this.#shaders.pictures === 'ready' ? pictures : []),
      ...(this.#shaders.paints === 'ready' ? paints : []),
    ];
    if (missing.length === 0) return;
    const drawn: Tile[] = [];
    const before = this.target;
    const held = this.#cells.some((tile) => tile !== undefined);
    for (const row of missing) {
      const picture = isPicture(programs[row]!);
      const most = picture ? MAX_PICTURE_SIZE : MAX_SIZE;
      let cell = this.#cell(pass, most);
      if (cell === undefined && this.#grow(most, picture ? MAX_PAGES : 1)) cell = this.#cell(pass, most);
      if (cell === undefined) {
        if (picture && !this.#refused) {
          this.#refused = true;
          const failure = `more than ${MAX_PAGES * PAGE_TILES} different color pictures are drawn at once`;
          reportUncaught(new GlyphError('resource-limit', `${failure}; the rest are left out`));
        }
        // Paints that follow pictures without room have none either.
        break;
      }
      const tile: Tile = { font, row, cell, used: pass };
      this.#cells[cell] = tile;
      font.tiles[row] = tile;
      drawn.push(tile);
    }
    if (this.target !== before) {
      if (held) this.#keep(renderer, before);
      disposeLater(before);
    }
    if (drawn.length > 0) this.#draw(renderer, drawn);
  }

  dispose(): void {
    for (const font of this.#fonts.values()) font.dispose();
    this.#fonts.clear();
    this.#pictures?.dispose();
    this.target.dispose();
  }

  release(font: ColorFontTextures): void {
    const tiles = this.#fonts.get(font);
    if (tiles === undefined) return;
    this.#fonts.delete(font);
    for (const tile of tiles.tiles) if (tile !== undefined) this.#cells[tile.cell] = undefined;
    tiles.dispose();
  }

  #cell(pass: number, most: number): number | undefined {
    const count = (this.target.width / TILE_SIZE) ** 2 * this.target.depth;
    let oldest: Tile | undefined;
    for (let cell = 0; cell < count; cell += 1) {
      const tile = this.#cells[cell];
      if (tile === undefined) return cell;
      if (tile.used !== pass && (oldest === undefined || tile.used < oldest.used)) oldest = tile;
    }
    if (oldest === undefined || this.target.width < most) return undefined;
    oldest.font.tiles[oldest.row] = undefined;
    oldest.font.release(oldest.row);
    oldest.font.place(oldest.row, [0, 0, 0, 0]);
    this.#cells[oldest.cell] = undefined;
    return oldest.cell;
  }

  /** Makes a larger texture unless this is the largest. A target takes no memory until something is drawn to it. */
  #grow(most: number, pages: number): boolean {
    const { width, depth } = this.target;
    if (width < most) this.target = tileTarget(width * 2, 1);
    else if (depth < pages) this.target = tileTarget(width, depth + 1);
    else return false;
    return true;
  }

  /** Copies the tiles of `before` into the texture that takes its place, where they have the same cells. */
  #keep(renderer: THREE.Renderer, before: THREE.RenderTarget): void {
    const { texture } = this.target;
    const { width, height, depth } = before;
    texture.mipmapsAutoUpdate = false;
    // Drawing makes a target; `initRenderTarget` would write to the context of the pass that is being drawn.
    this.#render(renderer, 0, [new THREE.Scene()]);
    // WebGL keeps the rows of a target from the bottom up.
    const top = renderer.coordinateSystem === THREE.WebGLCoordinateSystem ? this.target.height - height : 0;
    for (let page = 0; page < depth; page += 1) {
      const from = new THREE.Box3(new THREE.Vector3(0, 0, page), new THREE.Vector3(width, height, page + 1));
      renderer.copyTextureToTexture(before.texture, texture, from, new THREE.Vector3(0, top, page));
    }
    texture.mipmapsAutoUpdate = true;
  }

  /** Draws over a page. A new one is transparent. */
  #render(renderer: THREE.Renderer, page: number, scenes: Iterable<THREE.Scene>): void {
    const previous = renderer.getRenderTarget();
    const [face, level] = [renderer.getActiveCubeFace(), renderer.getActiveMipmapLevel()];
    const { autoClear } = renderer;
    renderer.setRenderTarget(this.target, page);
    renderer.autoClear = false;
    for (const scene of scenes) renderer.render(scene, this.#camera);
    renderer.setRenderTarget(previous, face, level);
    renderer.autoClear = autoClear;
  }

  #draw(renderer: THREE.Renderer, tiles: readonly Tile[]): void {
    const pages = Map.groupBy(tiles, ({ cell }) => Math.floor(cell / PAGE_TILES));
    for (const [page, drawn] of pages) this.#drawPage(renderer, page, drawn);
  }

  #drawPage(renderer: THREE.Renderer, page: number, tiles: readonly Tile[]): void {
    this.#render(renderer, page, this.#scenes(page, tiles));
    for (const { font, row } of tiles) font.release(row);
  }

  /** The scenes that draw these tiles of a page, each to be drawn before the next is asked for. */
  *#scenes(page: number, tiles: readonly Tile[]): Generator<THREE.Scene> {
    const size = this.target.width;
    const copies: PictureCopy[] = [];
    for (const font of new Set(tiles.map((tile) => tile.font))) {
      const instances: Float32Array[] = [];
      for (const { font: owner, row, cell } of tiles) {
        if (owner !== font) continue;
        const program = font.font.glyphs.programs[row]!;
        const { corner, scale, area } = placement(program, cell % PAGE_TILES);
        const [left, top] = corner.map((texel) => (Math.floor(texel / TILE_SIZE) * TILE_SIZE * 2) / size - 1);
        const across = (TILE_SIZE * 2) / size;
        font.place(row, [corner[0]!, corner[1]!, scale, page + 1]);
        const { address, count, flags, bounds, image } = program;
        const place = [left!, -top!, across, -across] as const;
        if (image === undefined)
          instances.push(Float32Array.of(...place, ...area, address, count, flags, 0, ...bounds));
        else {
          copies.push({
            place,
            picture: font.pictures[row] as ImageBitmap,
            width: (bounds[2] - bounds[0]) * scale,
            height: (bounds[3] - bounds[1]) * scale,
            mirrored: image.mirrored,
          });
        }
      }
      if (instances.length === 0) continue;
      font.setInstances(instances);
      yield font.scene;
    }
    for (let first = 0; first < copies.length; first += SHEET_PICTURES) {
      yield this.#pictures!.show(copies.slice(first, first + SHEET_PICTURES));
    }
  }
}

interface PictureCopy {
  /** The cell in clip space. */
  readonly place: readonly [number, number, number, number];
  readonly picture: ImageBitmap;
  /** Texels of the tile it fills. */
  readonly width: number;
  readonly height: number;
  readonly mirrored: boolean;
}

/** Brings pictures into tiles: resized side by side on a canvas by the browser, then copied from it texel by texel. */
class PictureCopies {
  readonly scene: THREE.Scene = new THREE.Scene();
  readonly #geometry = new THREE.InstancedBufferGeometry();
  readonly #sheet: THREE.TextureNode;
  readonly #material = new THREE.NodeMaterial();

  constructor() {
    this.#geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3));
    this.#geometry.setIndex([0, 2, 1, 0, 3, 2]);
    this.#setInstances(new Float32Array(8), 1);
    const blank = new OffscreenCanvas(TILE_SIZE, TILE_SIZE);
    // Without a context a canvas has nothing that could be uploaded.
    blank.getContext('2d');
    this.#sheet = TSL.texture(sheetTexture(blank), TSL.vec2(0));
    const cell = TSL.attribute<'vec4'>('cell', 'vec4');
    const corner = TSL.positionGeometry.xy;
    const material = this.#material;
    material.vertexNode = TSL.vec4(cell.xy.add(corner.mul(cell.zw)), 0, 1);
    const texel = TSL.varying(TSL.attribute<'vec4'>('origin', 'vec4').xy.add(corner.mul(TILE_SIZE)));
    material.fragmentNode = TSL.textureLoad(this.#sheet, TSL.ivec2(texel));
    material.depthTest = material.depthWrite = false;
    material.blending = THREE.NoBlending;
    material.side = THREE.DoubleSide;
    const mesh = new THREE.Mesh(this.#geometry, material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  /** The scene that draws these copies. */
  show(copies: readonly PictureCopy[]): THREE.Scene {
    const columns = Math.min(copies.length, 16);
    const canvas = new OffscreenCanvas(columns * TILE_SIZE, Math.ceil(copies.length / columns) * TILE_SIZE);
    const context = canvas.getContext('2d')!;
    context.imageSmoothingQuality = 'high';
    const data = new Float32Array(copies.length * 8);
    for (const [index, { place, picture, width, height, mirrored }] of copies.entries()) {
      const [x, y] = [(index % columns) * TILE_SIZE, Math.floor(index / columns) * TILE_SIZE];
      data.set([...place, x, y, 0, 0], index * 8);
      context.setTransform(mirrored ? -1 : 1, 0, 0, 1, x + TILE_MARGIN + (mirrored ? width : 0), y + TILE_MARGIN);
      context.drawImage(picture, 0, 0, width, height);
    }
    disposeLater(this.#sheet.value);
    this.#sheet.value = sheetTexture(canvas);
    this.#setInstances(data, copies.length);
    return this.scene;
  }

  #setInstances(data: Float32Array, count: number): void {
    const buffer = new THREE.InstancedInterleavedBuffer(data, 8);
    this.#geometry.setAttribute('cell', new THREE.InterleavedBufferAttribute(buffer, 4, 0));
    this.#geometry.setAttribute('origin', new THREE.InterleavedBufferAttribute(buffer, 4, 4));
    this.#geometry.instanceCount = count;
  }

  dispose(): void {
    this.#sheet.value.dispose();
    this.#material.dispose();
    this.#geometry.dispose();
  }
}

function sheetTexture(canvas: OffscreenCanvas): THREE.Texture {
  const texture = new THREE.Texture(canvas);
  texture.flipY = false;
  texture.premultiplyAlpha = true;
  texture.generateMipmaps = false;
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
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

function placement({ bounds }: ColorProgram, cell: number) {
  const [xMin, yMin, xMax, yMax] = bounds;
  const scale = (TILE_SIZE - TILE_MARGIN * 2) / Math.max(xMax - xMin, yMax - yMin, 1e-6);
  const [x, y] = cellOrigin(cell);
  const margin = TILE_MARGIN / scale;
  return {
    corner: [x + TILE_MARGIN, y + TILE_MARGIN],
    scale,
    /** What the whole cell shows, from its upper left corner to its lower right. */
    area: [xMin - margin, yMax + margin, xMin - margin + TILE_SIZE / scale, yMax + margin - TILE_SIZE / scale],
  };
}

function tileTarget(size: number, pages: number): THREE.RenderTarget {
  const target = new THREE.RenderTarget(size, size, {
    depth: pages,
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    colorSpace: THREE.NoColorSpace,
  });
  // One shader reads any number of pages, one included.
  target.texture.isArrayTexture = true;
  target.texture.anisotropy = 4;
  return target;
}

function tileMaterial(
  table: THREE.TextureNode,
  headers: THREE.TextureNode,
  curves: THREE.TextureNode,
  refresh: () => void,
): THREE.NodeMaterial {
  const cell = TSL.attribute<'vec4'>('cell', 'vec4');
  const area = TSL.attribute<'vec4'>('area', 'vec4');
  const flat = (node: THREE.Node<'vec4'>) =>
    (TSL.varying(node) as unknown as { setInterpolation(type: string): THREE.Node<'vec4'> }).setInterpolation('flat');
  const program = flat(TSL.attribute<'vec4'>('program', 'vec4').add(TSL.vec4(objectHook(refresh), 0, 0, 0)));
  const corner = TSL.positionGeometry.xy;
  const material = new THREE.NodeMaterial();
  material.vertexNode = TSL.vec4(cell.xy.add(corner.mul(cell.zw)), 0, 1);
  const point = TSL.varying(TSL.mix(area.xy, area.zw, corner));
  material.fragmentNode = TSL.Fn(() =>
    colorGlyph(
      {
        address: TSL.int(program.x),
        count: TSL.int(program.y),
        flags: TSL.int(program.z),
        bounds: flat(TSL.attribute<'vec4'>('bounds', 'vec4')),
        text: TSL.vec3(0),
      },
      point,
      { table, headers, curves } as unknown as Parameters<typeof colorGlyph>[2],
    ),
  )();
  material.depthTest = material.depthWrite = false;
  material.blending = THREE.NoBlending;
  material.side = THREE.DoubleSide;
  return material;
}

/** A zero that runs something for each object, before the textures of its draw are bound. */
export function objectHook(run: (frame: THREE.NodeFrame) => void): THREE.Node<'float'> {
  const node = TSL.uniform(0) as unknown as THREE.Node<'float'> & {
    updateBeforeType: string;
    updateBefore(frame: THREE.NodeFrame): boolean | undefined;
  };
  node.updateBeforeType = THREE.NodeUpdateType.OBJECT;
  node.updateBefore = (frame) => {
    run(frame);
    return undefined;
  };
  return node;
}
