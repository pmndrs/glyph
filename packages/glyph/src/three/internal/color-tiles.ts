import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

import type { ColorProgram } from '../../color/atlas.js';
import { TILE_MARGIN, TILE_SIZE, type ColorGlyphTable } from '../../color/glyph-table.js';
import { TEXEL } from '../../shape/encode.js';
import { AtlasGrid, SHAPE_ATLAS_WIDTH } from '../../shape/atlas.js';
import { colorGlyph } from '../../shaders/tsl/color.js';

const FIRST_SIZE = 512;
/** 256 tiles, 22 MB with mipmaps. */
const MAX_SIZE = 2048;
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

  dispose(): void {
    this.texture.dispose();
    this.material.dispose();
    this.geometry.dispose();
  }
}

/**
 * The tiles of every color font one renderer draws: squares of 128 texels in one texture that doubles from 512 to 2048
 * texels and then gives the tile longest unseen to the next glyph. A glyph that finds all of them in use by the pass
 * being drawn stays without one, and its layers are run instead.
 */
export class ColorTiles {
  target: THREE.RenderTarget = tileTarget(FIRST_SIZE);
  readonly #fonts = new Map<ColorFontTextures, FontTiles>();
  readonly #cells: (Tile | undefined)[] = [];
  #state: 'idle' | 'compiling' | 'ready' = 'idle';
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
      await Promise.all(before);
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(like);
      const compiled = start();
      renderer.setRenderTarget(previous);
      await compiled;
      like?.dispose();
    };
    const pending = run().finally(() => this.#pending.delete(pending));
    this.#pending.add(pending);
    return pending;
  }

  /** Compiles the shader that draws tiles, the first time one is needed. */
  prepare(renderer: THREE.Renderer, font: FontTiles): void {
    if (this.#state !== 'idle') return;
    this.#state = 'compiling';
    void this.compile(renderer, this.target, () => renderer.compileAsync(font.scene, this.#camera)).then(() => {
      this.#state = 'ready';
    });
  }

  /** Makes the tiles of these rows ready for the pass, unless the shader that draws them is still compiling. */
  use(renderer: THREE.Renderer, font: FontTiles, rows: readonly number[], pass: number): void {
    if (this.#state !== 'ready') return;
    const missing: number[] = [];
    for (const row of rows) {
      const tile = font.tiles[row];
      if (tile === undefined) missing.push(row);
      else tile.used = pass;
    }
    if (missing.length === 0) return;
    const drawn: Tile[] = [];
    let grew = false;
    for (const row of missing) {
      const cell = this.#cell(pass);
      if (cell === undefined) {
        if (this.target.width >= MAX_SIZE) break;
        this.#grow();
        grew = true;
      }
      const taken = cell ?? this.#cell(pass)!;
      const tile: Tile = { font, row, cell: taken, used: pass };
      this.#cells[taken] = tile;
      font.tiles[row] = tile;
      drawn.push(tile);
    }
    this.#draw(renderer, grew ? this.#cells.filter((tile) => tile !== undefined) : drawn, grew);
  }

  dispose(): void {
    for (const font of this.#fonts.values()) font.dispose();
    this.#fonts.clear();
    this.target.dispose();
  }

  release(font: ColorFontTextures): void {
    const tiles = this.#fonts.get(font);
    if (tiles === undefined) return;
    this.#fonts.delete(font);
    for (const tile of tiles.tiles) if (tile !== undefined) this.#cells[tile.cell] = undefined;
    tiles.dispose();
  }

  #cell(pass: number): number | undefined {
    const count = (this.target.width / TILE_SIZE) ** 2;
    let oldest: Tile | undefined;
    for (let cell = 0; cell < count; cell += 1) {
      const tile = this.#cells[cell];
      if (tile === undefined) return cell;
      if (tile.used !== pass && (oldest === undefined || tile.used < oldest.used)) oldest = tile;
    }
    if (oldest === undefined || this.target.width < MAX_SIZE) return undefined;
    oldest.font.tiles[oldest.row] = undefined;
    oldest.font.place(oldest.row, [0, 0, 0, 0]);
    this.#cells[oldest.cell] = undefined;
    return oldest.cell;
  }

  #grow(): void {
    disposeLater(this.target);
    this.target = tileTarget(this.target.width * 2);
  }

  #draw(renderer: THREE.Renderer, tiles: readonly Tile[], clear: boolean): void {
    const size = this.target.width;
    const previous = renderer.getRenderTarget();
    const { autoClear } = renderer;
    renderer.setRenderTarget(this.target);
    renderer.autoClear = clear;
    for (const font of new Set(tiles.map((tile) => tile.font))) {
      font.setInstances(
        tiles
          .filter((tile) => tile.font === font)
          .map(({ row, cell }) => {
            const program = font.font.glyphs.programs[row]!;
            const { corner, scale, area } = placement(program, cell);
            const [left, top] = corner.map((texel) => (Math.floor(texel / TILE_SIZE) * TILE_SIZE * 2) / size - 1);
            const across = (TILE_SIZE * 2) / size;
            font.place(row, [corner[0]!, corner[1]!, scale, 1]);
            const { address, count, flags } = program;
            return Float32Array.of(left!, -top!, across, -across, ...area, address, count, flags, 0, ...program.bounds);
          }),
      );
      renderer.render(font.scene, this.#camera);
      renderer.autoClear = false;
    }
    renderer.setRenderTarget(previous);
    renderer.autoClear = autoClear;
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

function tileTarget(size: number): THREE.RenderTarget {
  const target = new THREE.RenderTarget(size, size, {
    depthBuffer: false,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    colorSpace: THREE.NoColorSpace,
  });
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
