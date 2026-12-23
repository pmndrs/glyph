/** Color fonts in Three.js text. Importing this registers them; without it nothing of theirs is loaded. */
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

import { ColorGlyphTable, hasTile, isPicture, isSingle } from '../color/glyph-table.js';
import { colorSetSource } from '../color/set.js';
import type { PortableBufferPayload } from '../config/resources.js';
import { color, colorCodec } from '../raster/color.js';
import { colorTextShader, type TslColorTextResources } from '../shaders/tsl/color-text.js';
import { ColorFontTextures, ColorTiles, objectHook, type FontTiles } from './internal/color-tiles.js';
import { renderListeners } from './internal/render-listeners.js';
import { registerThreeRasterProgram, type ThreeRasterMaterialContext } from './raster-program.js';

export { registerColorFontReader, type ColorFontReader, type ColorFontRequest } from '../color/reader.js';
export { color, type ColorOptions } from '../raster/color.js';

/** The fonts that materials draw from, each with how many do. */
const fonts = new Map<Uint8Array, { readonly font: ColorFontTextures; uses: number }>();
const tilesOf = new WeakMap<THREE.Renderer, ColorTiles>();
/** Materials whose shader draws more than glyphs of one outline in one color. */
const complete = new WeakSet<THREE.Material>();

/** Resolves once this renderer has compiled what the color glyphs drawn so far need; the next frame shows them. */
export function colorGlyphsReady(renderer: THREE.Renderer): Promise<void> {
  return rendererTiles(renderer).settled();
}

function rendererTiles(renderer: THREE.Renderer): ColorTiles {
  let tiles = tilesOf.get(renderer);
  if (tiles === undefined) tilesOf.set(renderer, (tiles = new ColorTiles()));
  return tiles;
}

/** The textures of a font for one more material, until `release`. */
function holdFont({ bytes }: PortableBufferPayload): { readonly font: ColorFontTextures; release(): void } {
  let held = fonts.get(bytes);
  if (held === undefined) {
    const source = colorSetSource(bytes);
    let last = 0;
    for (const glyph of source.glyphs) last = Math.max(last, glyph);
    held = { font: new ColorFontTextures(new ColorGlyphTable(source, last + 1)), uses: 0 };
    fonts.set(bytes, held);
  }
  const own = held;
  const { font } = own;
  own.uses += 1;
  return {
    font,
    release() {
      own.uses -= 1;
      // A text that takes this one's place in the same task goes on with the font, and the GPU may still read it.
      setTimeout(() => {
        if (own.uses > 0 || font.disposed) return;
        fonts.delete(bytes);
        font.dispose();
      });
    },
  };
}

interface Admitted {
  readonly array: ArrayLike<number>;
  readonly version: number;
  readonly start: number;
  readonly count: number;
  readonly step: number;
  /** Rows of glyphs that show a tile. */
  readonly tiled: readonly number[];
}

function createMaterial(context: ThreeRasterMaterialContext): THREE.NodeMaterial {
  const { font, release } = holdFont(context.namedResources.get('set') as PortableBufferPayload);
  const lane = (name: 'place' | 'color' | 'glyph') => context.namedBuffers.get(name)!.attribute;
  const [places, colors, glyphs] = [lane('place'), lane('color'), lane('glyph')];
  const read = <Type extends 'vec4' | 'uvec2'>(attribute: THREE.StorageInstancedBufferAttribute, type: Type) =>
    TSL.storage(attribute, type, attribute.count).setPBO(true).element(context.instance);

  const empty = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  empty.needsUpdate = true;
  // With coordinates of its own, a texture node leaves out the texture's matrix.
  const texture = (value: THREE.Texture) => TSL.texture(value, TSL.vec2(0));
  const nodes = {
    index: texture(font.index.texture),
    rows: texture(font.rows.texture),
    table: texture(font.table.texture),
    headers: texture(font.headers.texture),
    curves: texture(font.curves.texture),
    places: texture(empty),
    tiles: TSL.texture(new THREE.DataArrayTexture(null, 1, 1, 1)),
  };
  const tilesSize = TSL.uniform(1);
  const seen = new WeakMap<THREE.Object3D, Admitted>();
  let material: THREE.NodeMaterial;
  let othersSeen = false;
  /** Which kinds of tile glyphs have asked for. */
  const needs = { paints: false, pictures: false };

  /** Reads which glyphs the mesh draws, when they have changed. */
  const admit = (object: THREE.Mesh): Admitted => {
    const start = (object.userData.pmndrsGlyphRunStart as number | undefined) ?? 0;
    const count = (object.geometry as THREE.InstancedBufferGeometry).instanceCount;
    let admitted = seen.get(object);
    if (
      admitted?.array !== glyphs.array ||
      admitted.version !== glyphs.version ||
      admitted.start !== start ||
      admitted.count !== count ||
      admitted.step !== font.glyphs.step
    ) {
      const tiled = new Set<number>();
      const stride = glyphs.itemSize;
      for (let instance = start; instance < start + count; instance += 1) {
        const row = font.glyphs.row(glyphs.array[instance * stride]!);
        if (row < 0) continue;
        const program = font.glyphs.programs[row]!;
        if (hasTile(program)) {
          tiled.add(row);
          needs[isPicture(program) ? 'pictures' : 'paints'] = true;
        }
        if (!isSingle(program)) othersSeen = true;
      }
      admitted = {
        array: glyphs.array,
        version: glyphs.version,
        start,
        count,
        step: font.glyphs.step,
        tiled: [...tiled],
      };
      seen.set(object, admitted);
      font.update();
    }
    return admitted;
  };
  const show = (cache: ColorTiles, own: FontTiles) => {
    for (const name of ['index', 'rows', 'table', 'headers', 'curves'] as const) nodes[name].value = font[name].texture;
    nodes.places.value = own.texture.texture;
    nodes.tiles.value = cache.target.texture;
    tilesSize.value = cache.target.width;
  };
  /** Asks for the shaders the mesh needs. */
  const ask = (renderer: THREE.Renderer, scene: THREE.Object3D, camera: THREE.Camera, mesh: THREE.Mesh) => {
    const cache = rendererTiles(renderer);
    compileStage(false, renderer, camera, scene as THREE.Scene, mesh, material, cache);
    if (!othersSeen) return;
    cache.prepare(renderer, cache.font(font), needs);
    compileStage(true, renderer, camera, scene as THREE.Scene, mesh, material, cache);
  };

  const hook = objectHook((frame) => {
    const { object, renderer } = frame as unknown as { object: THREE.Mesh; renderer: THREE.Renderer };
    const { tiled } = admit(object);
    const cache = rendererTiles(renderer);
    const own = cache.font(font);
    ask(renderer, frame.scene!, frame.camera!, object);
    if (othersSeen) cache.use(renderer, own, tiled, (frame as unknown as { renderId: number }).renderId);
    show(cache, own);
  });

  const place = read(places, 'vec4');
  // Three gives a program only the way from paragraph space to the object's; a matrix is that way at three points.
  const at = (x: number, y: number) => TSL.vec4(context.transformPosition(TSL.vec3(x, y, 0)), 1);
  const projection = TSL.cameraProjectionMatrix.mul(TSL.modelViewMatrix);
  const [zero, right, up] = [at(0, 0), at(1, 0), at(0, 1)].map((point) => projection.mul(point).toVar());
  const viewport = TSL.uniform(new THREE.Vector2(1, 1)).onRenderUpdate(({ renderer }, self) =>
    renderer?.getDrawingBufferSize(self.value),
  );
  const shader = colorTextShader(
    {
      origin: place.xy,
      fontSize: place.z,
      color: read(colors, 'vec4'),
      glyph: read(glyphs, 'uvec2').x.add(TSL.uint(hook)),
    },
    {
      ...(nodes as unknown as Omit<TslColorTextResources, 'tilesSize' | 'modelViewProjection' | 'viewport'>),
      tilesSize,
      viewport,
      modelViewProjection: TSL.mat4(right!.sub(zero!), up!.sub(zero!), TSL.vec4(0), zero!) as THREE.Node<'mat4'>,
    },
    (built) => complete.has(built),
  );
  const position = context.transformPosition(shader.position);
  const createDefaultMaterial = () => {
    const created = new THREE.MeshBasicNodeMaterial({
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      transparent: true,
    });
    created.positionNode = position;
    created.colorNode = shader.color;
    created.opacityNode = shader.opacity;
    return created;
  };
  material =
    (context.material?.create({
      root: context.root,
      kind: 'glyph',
      format: color.id,
      outputs: new Map<string, THREE.Node>([
        ['position', position],
        ['color', shader.color],
        ['opacity', shader.opacity],
      ]),
      position,
      createDefaultMaterial,
    } as never) as THREE.NodeMaterial | undefined) ?? createDefaultMaterial();
  const programKey = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => `${programKey()}:${complete.has(material)}`;
  waiting.set(material, {
    visible: material.visible,
    ask(renderer, scene, camera, mesh) {
      admit(mesh);
      const cache = rendererTiles(renderer);
      show(cache, cache.font(font));
      ask(renderer, scene, camera, mesh);
    },
  });
  material.visible = false;
  const onDispose = () => {
    material.removeEventListener('dispose', onDispose);
    waiting.delete(material);
    release();
  };
  material.addEventListener('dispose', onDispose);
  return material;
}

interface Waiting {
  /** What the material's own visibility was before it had a shader. */
  readonly visible: boolean;
  ask(renderer: THREE.Renderer, scene: THREE.Object3D, camera: THREE.Camera, mesh: THREE.Mesh): void;
}

/** Materials without a shader yet. They are invisible, so that no renderer compiles one while a frame waits. */
const waiting = new Map<THREE.Material, Waiting>();
renderListeners.add((renderer, scene, camera) => {
  if (waiting.size === 0) return;
  scene.traverseVisible((object) => {
    const { material } = object as THREE.Mesh;
    if (material !== undefined && !Array.isArray(material))
      waiting.get(material)?.ask(renderer as unknown as THREE.Renderer, scene, camera, object as THREE.Mesh);
  });
});

const asked = new WeakMap<THREE.Material, Set<boolean>>();

/** Compiles a shader beside the frames that go on, then changes to it, so that no other text waits for it. */
function compileStage(
  whole: boolean,
  renderer: THREE.Renderer,
  camera: THREE.Camera,
  scene: THREE.Scene,
  mesh: THREE.Mesh,
  material: THREE.NodeMaterial,
  tiles: ColorTiles,
): void {
  let before = asked.get(material);
  if (before === undefined) asked.set(material, (before = new Set()));
  if (before.has(whole)) return;
  before.add(whole);
  const copy = material.clone();
  copy.visible = true;
  if (whole) complete.add(copy);
  const programKey = material.customProgramCacheKey;
  copy.customProgramCacheKey = () => programKey().replace(/[^:]*$/, String(whole));
  const twin = new THREE.Mesh(mesh.geometry, copy);
  twin.userData = mesh.userData;
  twin.matrixAutoUpdate = twin.matrixWorldAutoUpdate = false;
  twin.matrixWorld.copy(mesh.matrixWorld);
  twin.frustumCulled = false;
  void tiles
    .compile(renderer, renderer.getRenderTarget(), () => renderer.compileAsync(twin, camera, scene))
    .then(() => {
      const held = waiting.get(material);
      if (held !== undefined) {
        waiting.delete(material);
        material.visible = held.visible;
      }
      if (whole) complete.add(material);
      material.needsUpdate = true;
      // Kept until frames that use the new shader have taken it over.
      setTimeout(() => copy.dispose(), 1000);
    });
}

registerThreeRasterProgram({
  codec: colorCodec,
  variant: {
    id: 'tsl',
    language: 'tsl',
    buffers: {
      place: { scalar: 'f32', vectorWidth: 4 },
      color: { scalar: 'f32', vectorWidth: 4 },
      glyph: { scalar: 'u32', vectorWidth: 2 },
    },
    resources: { set: { kind: 'buffer' } },
    outputs: { color: 'vec3', opacity: 'float' },
    geometry: { kind: 'synthetic-quad' },
    createMaterial,
  },
});
