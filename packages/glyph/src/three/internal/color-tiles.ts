import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

import { TILE_SIZE, type ColorGlyphTable } from '../../color/glyph-table.js';
import {
  INSTANCE_NUMBERS,
  pictureSheets,
  TileCells,
  TiledFont,
  type PictureSheet,
  type TilePage,
} from '../../color/tiles.js';
import { type AtlasGrid, SHAPE_ATLAS_WIDTH } from '../../shape/atlas.js';
import { colorGlyph } from '../../shaders/tsl/color.js';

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
  disposed = false;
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
    this.disposed = true;
    for (const texture of [this.index, this.rows, this.table, this.headers, this.curves]) texture.dispose();
  }
}

/** Where one font's tiles lie in one renderer's texture. */
export class FontTiles extends TiledFont {
  readonly font: ColorFontTextures;
  readonly texture: GridTexture;
  readonly scene: THREE.Scene = new THREE.Scene();
  readonly material: THREE.NodeMaterial;
  readonly geometry: THREE.InstancedBufferGeometry = new THREE.InstancedBufferGeometry();
  #shown = 0;

  constructor(font: ColorFontTextures) {
    super(font.glyphs);
    this.font = font;
    this.texture = new GridTexture(this.places, THREE.RGBAFormat);
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], 3));
    this.geometry.setIndex([0, 2, 1, 0, 3, 2]);
    this.setInstances(new Float32Array(INSTANCE_NUMBERS));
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

  setInstances(data: Float32Array<ArrayBuffer>): void {
    const buffer = new THREE.InstancedInterleavedBuffer(data, INSTANCE_NUMBERS);
    for (const [name, offset] of [
      ['cell', 0],
      ['area', 4],
      ['program', 8],
      ['bounds', 12],
    ] as const) {
      this.geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, 4, offset));
    }
    this.geometry.instanceCount = data.length / INSTANCE_NUMBERS;
  }

  /** Brings the places into the texture. */
  update(): void {
    if (this.#shown === this.revision) return;
    this.#shown = this.revision;
    this.texture.update();
  }

  override dispose(): void {
    super.dispose();
    this.texture.dispose();
    this.material.dispose();
    this.geometry.dispose();
  }
}

/** The tiles of every color font one renderer draws, in one array texture. */
export class ColorTiles {
  readonly #cells = new TileCells<FontTiles>();
  target: THREE.RenderTarget = tileTarget(this.#cells.size, this.#cells.pages);
  readonly #fonts = new Map<ColorFontTextures, FontTiles>();
  readonly #shaders: Record<'paints' | 'pictures', 'idle' | 'compiling' | 'ready'> = {
    paints: 'idle',
    pictures: 'idle',
  };
  #pictures: PictureCopies | undefined;
  readonly #camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  readonly #pending = new Set<Promise<void>>();

  font(font: ColorFontTextures): FontTiles {
    let tiles = this.#fonts.get(font);
    if (tiles === undefined) {
      for (const each of this.#fonts.keys()) if (each.disposed) this.#release(each);
      this.#fonts.set(font, (tiles = new FontTiles(font)));
    }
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
    const held = !this.#cells.empty;
    const ready = { paints: this.#shaders.paints === 'ready', pictures: this.#shaders.pictures === 'ready' };
    const pages = this.#cells.use(font, rows, pass, ready, (work) => void this.#track(work));
    // Another font's tile may have given up its cell.
    for (const each of this.#fonts.values()) each.update();
    const before = this.target;
    const { size, pages: depth } = this.#cells;
    if (size !== before.width || depth !== before.depth) {
      this.target = tileTarget(size, depth);
      if (held) this.#keep(renderer, before);
      disposeLater(before);
    }
    for (const page of pages) this.#render(renderer, page.page, this.#scenes(font, page));
  }

  dispose(): void {
    for (const font of this.#fonts.values()) font.dispose();
    this.#fonts.clear();
    this.#pictures?.dispose();
    this.target.dispose();
  }

  #release(font: ColorFontTextures): void {
    const tiles = this.#fonts.get(font)!;
    this.#fonts.delete(font);
    this.#cells.release(tiles);
    tiles.dispose();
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

  /** The scenes that draw these tiles, each to be drawn before the next is asked for. */
  *#scenes(font: FontTiles, { paints, pictures }: TilePage): Generator<THREE.Scene> {
    if (paints.length > 0) {
      font.setInstances(paints);
      yield font.scene;
    }
    for (const sheet of pictureSheets(pictures)) yield this.#pictures!.show(sheet);
  }
}

/** Copies sheets of pictures into tiles, texel by texel. */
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

  /** The scene that draws a sheet into its cells. */
  show({ canvas, instances, count }: PictureSheet): THREE.Scene {
    disposeLater(this.#sheet.value);
    this.#sheet.value = sheetTexture(canvas);
    this.#setInstances(instances, count);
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
