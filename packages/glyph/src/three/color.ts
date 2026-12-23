/** Color fonts in Three.js text. Importing this registers them; without it nothing of theirs is loaded. */
import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

import { ColorGlyphTable, hasTile, isFlat } from '../color/glyph-table.js';
import { colorSetSource } from '../color/set.js';
import type { PortableBufferPayload } from '../config/resources.js';
import { color, colorCodec } from '../raster/color.js';
import { colorTextShader, type TslColorTextResources } from '../shaders/tsl/color-text.js';
import { ColorFontTextures, ColorTiles, objectHook } from './internal/color-tiles.js';
import { registerThreeRasterProgram, type ThreeRasterMaterialContext } from './raster-program.js';

export { registerColorFontReader, type ColorFontReader, type ColorFontRequest } from '../color/reader.js';
export { color, type ColorOptions } from '../raster/color.js';

const fonts = new WeakMap<Uint8Array, ColorFontTextures>();
const tilesOf = new WeakMap<THREE.Renderer, ColorTiles>();
/** Materials whose shader runs layers itself, for glyphs larger than their tile. */
const magnifying = new WeakSet<THREE.Material>();

/** Resolves once this renderer can draw color glyphs that need tiles; the next frame shows them. */
export function colorGlyphsReady(renderer: THREE.Renderer): Promise<void> {
  return rendererTiles(renderer).settled();
}

function rendererTiles(renderer: THREE.Renderer): ColorTiles {
  let tiles = tilesOf.get(renderer);
  if (tiles === undefined) tilesOf.set(renderer, (tiles = new ColorTiles()));
  return tiles;
}

function fontTextures({ bytes }: PortableBufferPayload): ColorFontTextures {
  let font = fonts.get(bytes);
  if (font === undefined) {
    const source = colorSetSource(bytes);
    let last = 0;
    for (const glyph of source.glyphs) last = Math.max(last, glyph);
    fonts.set(bytes, (font = new ColorFontTextures(new ColorGlyphTable(source, last + 1))));
  }
  return font;
}

interface Admitted {
  readonly array: ArrayLike<number>;
  readonly version: number;
  readonly start: number;
  readonly count: number;
  /** Rows of glyphs that show a tile. */
  readonly tiled: readonly number[];
}

function createMaterial(context: ThreeRasterMaterialContext): THREE.NodeMaterial {
  const font = fontTextures(context.namedResources.get('set') as PortableBufferPayload);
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
    tiles: TSL.texture(new THREE.Texture()),
  };
  const tilesSize = TSL.uniform(1);
  const seen = new WeakMap<THREE.Object3D, Admitted>();
  let material: THREE.NodeMaterial;
  let layersNeeded = false;

  const hook = objectHook((frame) => {
    const { object, renderer } = frame as unknown as { object: THREE.Mesh; renderer: THREE.Renderer };
    const pass = (frame as unknown as { renderId: number }).renderId;
    const start = (object.userData.pmndrsGlyphRunStart as number | undefined) ?? 0;
    const count = (object.geometry as THREE.InstancedBufferGeometry).instanceCount;
    let admitted = seen.get(object);
    if (
      admitted?.array !== glyphs.array ||
      admitted.version !== glyphs.version ||
      admitted.start !== start ||
      admitted.count !== count
    ) {
      const tiled = new Set<number>();
      const stride = glyphs.itemSize;
      for (let instance = start; instance < start + count; instance += 1) {
        const row = font.glyphs.row(glyphs.array[instance * stride]!);
        if (row < 0) continue;
        const program = font.glyphs.programs[row]!;
        if (hasTile(program)) tiled.add(row);
        if (!isFlat(program)) layersNeeded = true;
      }
      admitted = { array: glyphs.array, version: glyphs.version, start, count, tiled: [...tiled] };
      seen.set(object, admitted);
      font.update();
    }
    const cache = rendererTiles(renderer);
    const own = cache.font(font);
    if (layersNeeded) {
      cache.use(renderer, own, admitted.tiled, pass);
      magnify(renderer, frame.camera!, frame.scene!, object, material, cache);
    }
    for (const name of ['index', 'rows', 'table', 'headers', 'curves'] as const) nodes[name].value = font[name].texture;
    nodes.places.value = own.texture.texture;
    nodes.tiles.value = cache.target.texture;
    tilesSize.value = cache.target.width;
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
    (built) => magnifying.has(built),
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
  material.customProgramCacheKey = () => `${programKey()}:${magnifying.has(material)}`;
  return material;
}

const upgrading = new WeakSet<THREE.Material>();

/** Compiles, beside the frames that go on, the shader that draws glyphs larger than their tile, then changes to it. */
function magnify(
  renderer: THREE.Renderer,
  camera: THREE.Camera,
  scene: THREE.Scene,
  mesh: THREE.Mesh,
  material: THREE.NodeMaterial,
  tiles: ColorTiles,
): void {
  if (upgrading.has(material)) return;
  upgrading.add(material);
  const larger = material.clone();
  magnifying.add(larger);
  const programKey = material.customProgramCacheKey;
  larger.customProgramCacheKey = () => programKey().replace(/false$/, 'true');
  const twin = new THREE.Mesh(mesh.geometry, larger);
  twin.userData = mesh.userData;
  twin.matrixAutoUpdate = twin.matrixWorldAutoUpdate = false;
  twin.matrixWorld.copy(mesh.matrixWorld);
  twin.frustumCulled = false;
  void tiles
    .compile(renderer, renderer.getRenderTarget(), () => renderer.compileAsync(twin, camera, scene))
    .then(() => {
      magnifying.add(material);
      material.needsUpdate = true;
      // Kept until frames that use the new shader have taken it over.
      setTimeout(() => larger.dispose(), 1000);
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
