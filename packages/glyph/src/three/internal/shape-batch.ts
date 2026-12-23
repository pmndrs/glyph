import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

import { ShapeAtlas, SHAPE_ATLAS_WIDTH, type AtlasGrid } from '../../shape/atlas.js';
import { PaintTable } from '../../shape/gradient.js';
import { STROKE_RECORD_TEXELS } from '../../shape/encode.js';
import { SHAPE_STATE_TEXELS } from '../../shape/state.js';
import { reportUncaught } from '../../render-failures.js';
import type { TslShapeInstance, TslShapeResources, TslShapeShaderOutput } from '../../shaders/shared/shape-tsl.js';
import type { ShapeMaterial } from '../shape-material.js';
import type { SceneShape } from '../shape-scene.js';
import { objectShadowFlags, setDrawShadowFlags } from './shadow-flags.js';

/** Shapes one draw holds at most: enough to batch well, few enough that a draw's bound still culls. */
const CHUNK_SHAPES = 256;
const STATE_WORDS = SHAPE_STATE_TEXELS * 4;
/** Shapes on one line of a draw's states. */
const LINE_SHAPES = 32;
/** State texels per line. */
const STATES_WIDTH = SHAPE_STATE_TEXELS * LINE_SHAPES;

/** Builds the nodes that draw a batch's shapes: the TSL shader, or the TypeGPU one. */
export type ShapeShader = (instance: TslShapeInstance, resources: TslShapeResources) => TslShapeShaderOutput;

export interface PlacedShape {
  readonly shape: SceneShape;
  /** The shape's placement in the batch's space. */
  readonly matrix: THREE.Matrix4;
  /** False while the shape or an ancestor inside the batch is invisible. */
  visible: boolean;
}

/**
 * Draws shapes in order with as few draws as their materials allow. Shapes are split in order into chunks, each one
 * mesh: Three culls a chunk by its own bound for every camera, so moving a camera uploads nothing, and changing a shape
 * uploads its chunk's states alone.
 */
export class ShapeBatch {
  readonly object: THREE.Object3D = new THREE.Object3D();
  readonly #chunks: ShapeChunk[] = [];
  readonly #shader: ShapeShader;
  /** What Three sorts every draw of the batch by; see {@link ShapeDraw}. */
  readonly #sphere = new THREE.Sphere();
  #layout = -1;

  constructor(shader: ShapeShader) {
    this.#shader = shader;
    this.object.name = '@pmndrs/glyph:shapes';
    this.object.matrixAutoUpdate = false;
  }

  get draws(): number {
    return this.#chunks.length;
  }

  /**
   * Brings the draws up to date with `shapes`, listed back to front. Entries are owned by the caller and must keep
   * their identity while the shape stays. `owner` is the object the batch draws for: its `renderOrder` places the whole
   * batch among the other objects of the scene.
   */
  update(shapes: readonly PlacedShape[], owner: THREE.Object3D): void {
    const kept = this.#layout === atlas.layout ? this.#unchanged(shapes) : 0;
    this.#layout = atlas.layout;
    if (kept < this.#chunks.length || (this.#chunks.at(-1)?.end ?? 0) < shapes.length) this.#split(shapes, kept);
    let moved = false;
    for (const chunk of this.#chunks) {
      if (chunk.write(shapes)) moved = true;
      chunk.mesh.renderOrder = owner.renderOrder;
      chunk.mesh.frustumCulled &&= owner.frustumCulled;
    }
    if (!moved) return;
    batchBounds.makeEmpty();
    for (const { mesh } of this.#chunks) batchBounds.union(mesh.geometry.boundingBox!);
    batchBounds.getBoundingSphere(this.#sphere);
  }

  /** How many leading draws are still what splitting the shapes now would give. */
  #unchanged(shapes: readonly PlacedShape[]): number {
    const changed = this.#chunks.findIndex(
      (chunk) => !chunk.holds(shapes) || (chunk.end < shapes.length && chunk.accepts(shapes[chunk.end]!.shape)),
    );
    return changed < 0 ? this.#chunks.length : changed;
  }

  dispose(): void {
    for (const chunk of this.#chunks) chunk.dispose();
    this.#chunks.length = 0;
    this.object.removeFromParent();
  }

  /** Splits the shapes after the first `kept` draws again. */
  #split(shapes: readonly PlacedShape[], kept: number): void {
    let index = kept;
    let start = kept === 0 ? 0 : this.#chunks[kept - 1]!.end;
    while (start < shapes.length) {
      const first = shapes[start]!.shape;
      let end = start + 1;
      while (end < shapes.length && end - start < CHUNK_SHAPES && drawnAlike(shapes[end]!.shape, first)) end += 1;
      let chunk = this.#chunks[index];
      if (chunk === undefined) {
        chunk = new ShapeChunk(this.#shader, this.#sphere);
        this.#chunks.push(chunk);
        this.object.add(chunk.mesh);
      }
      chunk.assign(shapes, start, end);
      start = end;
      index += 1;
    }
    for (const chunk of this.#chunks.splice(index)) chunk.dispose();
    // Meshes made here join the graph after its traversal.
    this.object.updateMatrixWorld(true);
  }
}

const batchBounds = new THREE.Box3();

/** Whether one draw can hold both shapes. */
function drawnAlike(left: SceneShape, right: SceneShape): boolean {
  return left.properties.material === right.properties.material && left.layers.mask === right.layers.mask;
}

/**
 * A draw's mesh, which the material it shares with other draws reads its states from.
 *
 * Three sorts transparent meshes by the depth of their geometry's sphere, and meshes of one depth by their age. The
 * draws of a batch share that sphere, so they stay in order from every side, and each is culled by a sphere of its own.
 */
class ShapeDraw extends THREE.Mesh<
  THREE.InstancedBufferGeometry,
  THREE.NodeMaterial,
  THREE.Object3DEventMap & { dispose: object }
> {
  readonly boundingSphere: THREE.Sphere = new THREE.Sphere();

  constructor(
    public states: THREE.DataTexture,
    geometry: THREE.InstancedBufferGeometry,
    material: THREE.NodeMaterial,
  ) {
    super(geometry, material);
  }
}

/** What a draw last wrote for one of its shapes. A shape may be written by several draws in turn, so each remembers. */
class Slot {
  revision = -1;
  outlines = -1;
  visible = false;
  casts = false;
  readonly matrix = new THREE.Matrix4();
  readonly box = new THREE.Box3();
}

function statesTexture(states: Float32Array<ArrayBuffer>): THREE.DataTexture {
  return gridTexture(states, Math.min(STATES_WIDTH, states.length / 4), THREE.RGBAFormat, THREE.FloatType);
}

/** One draw: consecutive shapes of one material on the same layers. */
class ShapeChunk {
  readonly mesh: ShapeDraw;
  start = 0;
  end = 0;
  readonly #shapes: SceneShape[] = [];
  readonly #slots: Slot[] = [];
  #states: Float32Array<ArrayBuffer>;
  #material: ShapeMaterial | undefined;
  #layers = 0;
  /** Whether any shape has had a gradient since the draw was given its shapes. */
  #gradients = false;
  #instances = new Uint32Array(0);
  readonly #shader: ShapeShader;
  #fresh = true;

  constructor(shader: ShapeShader, sphere: THREE.Sphere) {
    this.#shader = shader;
    this.#states = new Float32Array(STATE_WORDS);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0], 3));
    geometry.setIndex([0, 1, 2, 2, 1, 3]);
    geometry.boundingSphere = sphere;
    geometry.boundingBox = new THREE.Box3();
    this.mesh = new ShapeDraw(statesTexture(this.#states), geometry, materialOf(undefined, shader, false));
    this.mesh.name = '@pmndrs/glyph:shape-draw';
    this.mesh.matrixAutoUpdate = false;
    // Picking goes through each Shape, which knows its outline.
    this.mesh.raycast = () => undefined;
  }

  /** Whether the draw still shows the same shapes in the same places, whatever their outlines. */
  holds(shapes: readonly PlacedShape[]): boolean {
    if (this.end > shapes.length) return false;
    for (let index = this.start; index < this.end; index += 1) {
      const { shape } = shapes[index]!;
      if (shape !== this.#shapes[index - this.start] || !this.#draws(shape)) return false;
    }
    return true;
  }

  accepts(shape: SceneShape): boolean {
    return this.end - this.start < CHUNK_SHAPES && this.#draws(shape);
  }

  #draws(shape: SceneShape): boolean {
    return shape.properties.material === this.#material && shape.layers.mask === this.#layers;
  }

  assign(shapes: readonly PlacedShape[], start: number, end: number): void {
    const { layers, properties } = shapes[start]!.shape;
    const { material } = properties;
    this.start = start;
    this.end = end;
    this.#reserve(end - start);
    this.#shapes.length = 0;
    for (let index = start; index < end; index += 1) this.#shapes.push(shapes[index]!.shape);
    this.#listInstances();
    this.#gradients = this.#shapes.some((shape) => shape.gradients);
    this.mesh.material = materialOf(material, this.#shader, this.#gradients);
    this.#material = material;
    this.mesh.layers.mask = this.#layers = layers.mask;
    this.#fresh = true;
  }

  /** Makes room for the states of `count` shapes: one, or whole lines. */
  #reserve(count: number): void {
    while (this.#slots.length < count) this.#slots.push(new Slot());
    if (count * STATE_WORDS <= this.#states.length) return;
    const lines = Math.ceil(Math.min(CHUNK_SHAPES, (this.#states.length / STATE_WORDS) * 2, count * 2) / LINE_SHAPES);
    this.#states = new Float32Array(Math.max(lines, Math.ceil(count / LINE_SHAPES)) * LINE_SHAPES * STATE_WORDS);
    // A texture cannot change size in place.
    this.mesh.states.dispose();
    this.mesh.states = statesTexture(this.#states);
  }

  #listInstances(): void {
    const instances: number[] = [];
    for (const [index, shape] of this.#shapes.entries()) {
      this.#slots[index]!.outlines = shape.outlines;
      for (const part of shape.parts) {
        const records = atlas.records(shape.path, part);
        if (records === undefined) continue;
        const stride = part === 'fill' ? 0 : STROKE_RECORD_TEXELS;
        for (let record = 0; record < records.count; record += 1) {
          instances.push(records.address + record * stride, index * 2 + (part === 'fill' ? 0 : 1));
        }
      }
    }
    this.#writeInstances(instances);
  }

  #writeInstances(instances: readonly number[]): void {
    const { geometry } = this.mesh;
    if (instances.length > this.#instances.length) {
      this.#instances = new Uint32Array(Math.max(instances.length, this.#instances.length * 2));
      // An attribute cannot grow in place, so the geometry's GPU buffers are released with it.
      geometry.dispose();
      const attribute = new THREE.InstancedBufferAttribute(this.#instances, 2);
      geometry.setAttribute('shapeInstance', attribute);
    }
    this.#instances.set(instances);
    geometry.instanceCount = instances.length / 2;
    const attribute = geometry.getAttribute('shapeInstance') as THREE.InstancedBufferAttribute | undefined;
    if (attribute !== undefined) attribute.needsUpdate = true;
    this.mesh.visible = instances.length > 0;
  }

  /** Writes the draw's flags and the states that changed; answers whether any did, and its bound with it. */
  write(shapes: readonly PlacedShape[]): boolean {
    if (this.#shapes.some((shape, index) => shape.outlines !== this.#slots[index]!.outlines)) this.#listInstances();
    let changed = this.#fresh;
    let flags = 0;
    let culled = this.#material?.frustumCulled ?? true;
    for (let index = this.start; index < this.end; index += 1) {
      const { shape, matrix, visible } = shapes[index]!;
      const offset = index - this.start;
      const slot = this.#slots[offset]!;
      const casts = shape.castShadow;
      flags |= visible ? objectShadowFlags(shape) : 0;
      culled &&= shape.frustumCulled && !shape.screenWidth;
      const same =
        slot.revision === shape.revision &&
        slot.visible === visible &&
        slot.casts === casts &&
        slot.matrix.equals(matrix);
      if (same && !this.#fresh) continue;
      slot.revision = shape.revision;
      slot.visible = visible;
      slot.casts = casts;
      slot.matrix.copy(matrix);
      shape.writeState(this.#states, offset * STATE_WORDS, matrix, visible);
      if (visible) shape.inkBounds(slot.box).applyMatrix4(matrix);
      else slot.box.makeEmpty();
      changed = true;
      if (!shape.gradients || this.#gradients) continue;
      this.#gradients = true;
      this.mesh.material = materialOf(this.#material, this.#shader, true);
    }
    setDrawShadowFlags(this.mesh, flags);
    this.mesh.frustumCulled = culled;
    if (!changed) return false;
    this.#fresh = false;
    this.mesh.states.needsUpdate = true;
    const bounds = this.mesh.geometry.boundingBox!.makeEmpty();
    for (let offset = 0; offset < this.end - this.start; offset += 1) bounds.union(this.#slots[offset]!.box);
    bounds.getBoundingSphere(this.mesh.boundingSphere).radius += this.#material?.boundsPadding ?? 0;
    return true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    // The material outlives the draw, so Three is told to let go of the draw itself.
    this.mesh.dispatchEvent({ type: 'dispose' });
    this.mesh.geometry.dispose();
    this.mesh.states.dispose();
  }
}

/** Every outline any shape shows, shared by all scenes and renderers of the page as Three shares a texture. */
export const atlas: ShapeAtlas = new ShapeAtlas();
/** Their gradients, shared alike. */
export const paints: PaintTable = new PaintTable();

interface AtlasTextures {
  readonly table: THREE.DataTexture;
  readonly headers: THREE.DataTexture;
  readonly curves: THREE.DataTexture;
  readonly paints: THREE.DataTexture;
}

let textures: AtlasTextures | undefined;
let uploaded = -1;
let uploadedPaints = -1;

function atlasTextures(): AtlasTextures {
  textures ??= {
    table: gridTexture(atlas.table.data, SHAPE_ATLAS_WIDTH, THREE.RGBAFormat, THREE.FloatType),
    headers: gridTexture(atlas.headers.data, SHAPE_ATLAS_WIDTH, THREE.RedIntegerFormat, THREE.UnsignedIntType),
    curves: gridTexture(atlas.curves.data, SHAPE_ATLAS_WIDTH, THREE.RGBAIntegerFormat, THREE.UnsignedIntType),
    paints: gridTexture(paints.grid.data, SHAPE_ATLAS_WIDTH, THREE.RGBAFormat, THREE.FloatType),
  };
  return textures;
}

/** Schedules the upload of outlines and gradients encoded since the last call. */
export function syncAtlas(): void {
  if (uploadedPaints !== paints.revision) {
    uploadedPaints = paints.revision;
    syncGrid(atlasTextures().paints, paints.grid);
  }
  if (uploaded === atlas.revision) return;
  uploaded = atlas.revision;
  const current = atlasTextures();
  syncGrid(current.table, atlas.table);
  syncGrid(current.headers, atlas.headers);
  syncGrid(current.curves, atlas.curves);
}

function syncGrid(
  texture: THREE.DataTexture,
  grid: AtlasGrid<Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>>,
): void {
  if (texture.image.data !== grid.data) {
    // A texture cannot change size in place: release the GPU copy and let the next frame rebuild it.
    texture.dispose();
    texture.image = { data: grid.data, width: SHAPE_ATLAS_WIDTH, height: grid.lines };
  }
  texture.needsUpdate = true;
}

function gridTexture(
  data: Float32Array | Uint32Array,
  width: number,
  format: THREE.PixelFormat,
  type: THREE.TextureDataType,
): THREE.DataTexture {
  const channels = format === THREE.RedIntegerFormat ? 1 : 4;
  const texture = new THREE.DataTexture(
    data as Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>,
    width,
    data.length / channels / width,
    format,
    type,
  );
  texture.colorSpace = THREE.NoColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

/** The materials of one shader, with gradients or without: the default one, and each definition's. */
interface Materials {
  standard?: THREE.NodeMaterial;
  readonly defined: WeakMap<ShapeMaterial, THREE.NodeMaterial>;
}
const materials = new WeakMap<ShapeShader, Record<'plain' | 'gradients', Materials>>();

/**
 * The Three material of every draw of a definition: one for draws whose shapes all have one color, whose shader knows
 * nothing of gradients, and one for the others. Three generates and compiles a shader per material, which takes
 * milliseconds, so a draw that comes or goes must not bring one of its own.
 */
function materialOf(
  definition: ShapeMaterial | undefined,
  shader: ShapeShader,
  gradients: boolean,
): THREE.NodeMaterial {
  let kinds = materials.get(shader);
  if (kinds === undefined) {
    kinds = { plain: { defined: new WeakMap() }, gradients: { defined: new WeakMap() } };
    materials.set(shader, kinds);
  }
  const kind = gradients ? kinds.gradients : kinds.plain;
  if (definition === undefined) return (kind.standard ??= createMaterial(undefined, shader, gradients));
  let made = kind.defined.get(definition);
  if (made === undefined) kind.defined.set(definition, (made = createDefinedMaterial(definition, shader, gradients)));
  return made;
}

/**
 * A definition whose `create` throws draws nothing. Batches are built inside the Scene's traversal, where a throw would
 * leave Three's renderer drawing into its internal output target, so the exception is reported once instead.
 */
function createDefinedMaterial(definition: ShapeMaterial, shader: ShapeShader, gradients: boolean): THREE.NodeMaterial {
  try {
    return createMaterial(definition, shader, gradients);
  } catch (error) {
    reportUncaught(error);
    const nothing = new THREE.NodeMaterial();
    nothing.visible = false;
    return nothing;
  }
}

/** What the states of a draw are read through until the first draw is met. */
let noStates: THREE.DataTexture | undefined;

function createMaterial(
  material: ShapeMaterial | undefined,
  shapeShader: ShapeShader,
  gradients: boolean,
): THREE.NodeMaterial {
  noStates ??= statesTexture(new Float32Array(STATE_WORDS));
  const states = TSL.texture(noStates);
  states.onObjectUpdate(({ object }) => {
    if (object instanceof ShapeDraw) states.value = object.states;
  });
  const instance = TSL.attribute('shapeInstance', 'uvec2') as unknown as THREE.Node<'uvec2'>;
  const { table, headers, curves, paints: colors } = atlasTextures();
  const shader = shapeShader(
    { record: instance.x, shape: instance.y },
    {
      table,
      headers,
      curves,
      ...(gradients ? { paints: colors } : {}),
      atlasWidth: SHAPE_ATLAS_WIDTH,
      states,
      statesWidth: STATES_WIDTH,
      viewport: TSL.viewportSize,
    },
  );
  const createDefaultMaterial = () => {
    const created = new THREE.MeshBasicNodeMaterial({
      depthWrite: false,
      // One pass draws both faces: a flat shape has no back to sort behind its front.
      forceSinglePass: true,
      side: THREE.DoubleSide,
      transparent: true,
    });
    created.positionNode = shader.position;
    created.colorNode = shader.color;
    created.opacityNode = shader.opacity;
    return created;
  };
  const created = material === undefined ? createDefaultMaterial() : material.create({ shader, createDefaultMaterial });
  // A shadow map holds depth, so a pixel casts or does not: where at least half of it is covered by opaque paint.
  created.maskShadowNode ??= shader.casts
    .and(shader.coverage.greaterThanEqual(0.5))
    .and(shader.alpha.greaterThanEqual(0.5));
  return created;
}
