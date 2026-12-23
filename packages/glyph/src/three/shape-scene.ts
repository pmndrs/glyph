/** Shapes as Three objects, with the shader that draws them handed in by the entry that names it. */
import * as THREE from 'three/webgpu';

import { encodeGradient, isGradient, ShapeGradients, type ShapeGradient, type ShapeInk } from '../shape/gradient.js';
import type { ShapePath } from '../shape/path.js';
import {
  changeStyle,
  createStyle,
  drawnParts,
  hasGradient,
  inkContains,
  sameOutlines,
  SHAPE_DEFAULTS,
  strokeReach,
  STYLE_WORDS,
  svgStyle,
  writeStyle,
  type ResolvedShapeStyle,
  type ShapePart,
  type ShapeStyle,
} from '../shape/style.js';
import { parseSvg, type SvgDocument } from '../shape/svg.js';
import type { ShapeMaterial } from './shape-material.js';
import { atlas, paints, ShapeBatch, syncAtlas, type PlacedShape, type ShapeShader } from './internal/shape-batch.js';

/** A color or a gradient, or null to leave the part undrawn. */
export type ShapePaint = THREE.ColorRepresentation | ShapeGradient<THREE.ColorRepresentation> | null;

export interface ShapeProperties extends ShapeStyle<THREE.ColorRepresentation> {
  /** Four numbers for the shape's material, which reads them as `shader.data`. */
  readonly data?: readonly [number, number, number, number];
  readonly material?: ShapeMaterial | undefined;
}

type Resolved = ResolvedShapeStyle<THREE.ColorRepresentation> & {
  readonly data: readonly [number, number, number, number];
  readonly material: ShapeMaterial | undefined;
};

const DEFAULTS: Omit<Resolved, 'path'> = {
  ...SHAPE_DEFAULTS,
  fill: 0xffffff,
  data: [0, 0, 0, 0],
  material: undefined,
};

/** What makes an entry's shapes its own: the shader of their draws, and the class its drawings are made of. */
export interface ShapeKit<Drawn extends SceneShape = SceneShape> {
  readonly shader: ShapeShader;
  create(properties: ShapeProperties): Drawn;
}

export class SceneShape extends THREE.Object3D {
  readonly isShape = true;
  /** @internal Counts what makes a draw write the shape's state again. */
  revision = 0;
  /** @internal Counts what makes a draw list its instances again: another path, or a part that appeared. */
  outlines = 0;
  readonly #kit: ShapeKit;
  #properties: Resolved;
  readonly #colors = { fill: new THREE.Color(), stroke: new THREE.Color() };
  readonly #gradients = new ShapeGradients(paints);
  #inks: { readonly fill: ShapeInk; readonly stroke: ShapeInk } = this.#colors;
  #batch: ShapeBatch | undefined;
  #placed: PlacedShape[] | undefined;
  #disposed = false;

  constructor(properties: ShapeProperties, kit: ShapeKit) {
    super();
    this.name = 'Shape';
    this.#kit = kit;
    this.#properties = createStyle<Resolved>(DEFAULTS, properties);
    const applyPaint = this.#readPaint(this.#properties);
    atlas.hold(this.path, this.parts);
    applyPaint();
  }

  get path(): ShapePath {
    return this.#properties.path;
  }
  /** What the shape draws now, defaults included. Its material is no Three material, so no `material` says it is. */
  get properties(): Resolved {
    return this.#properties;
  }

  /** Changes the named properties and keeps the rest; undefined restores a property's default. */
  set(properties: Partial<ShapeProperties>): this {
    if (this.#disposed) throw new Error('a disposed Shape cannot change');
    const previous = this.#properties;
    const resolved = changeStyle(previous, DEFAULTS, properties);
    if (resolved === previous) return this;
    const applyPaint = this.#readPaint(resolved);
    if (resolved.material !== previous.material || !sameOutlines(resolved, previous)) {
      // The new parts are held before the old ones go, so an unchanged path is never encoded twice.
      atlas.hold(resolved.path, drawnParts(resolved));
      for (const part of this.parts) atlas.release(this.path, part);
      this.#properties = resolved;
      this.outlines += 1;
    } else this.#properties = resolved;
    applyPaint();
    this.revision += 1;
    return this;
  }

  /** @internal */
  get parts(): readonly ShapePart[] {
    return drawnParts(this.#properties);
  }
  /** @internal */
  get gradients(): boolean {
    return hasGradient(this.#properties);
  }
  /** @internal A pixel-wide stroke reaches past any bound stated in scene units. */
  get screenWidth(): boolean {
    return this.#properties.stroke !== null && this.#properties.strokeUnits === 'pixel';
  }

  /** @internal */
  writeState(target: Float32Array, offset: number, matrix: THREE.Matrix4, visible: boolean): void {
    const m = matrix.elements;
    // Path y points down, so the second column is mirrored.
    // oxfmt-ignore
    target.set([
      m[0], -m[4], m[8], m[12],
      m[1], -m[5], m[9], m[13],
      m[2], -m[6], m[10], m[14],
    ], offset);
    const style = this.#properties;
    const { fill, stroke } = this.#inks;
    writeStyle(target, offset + PLACEMENT_WORDS, style, fill, stroke, visible, this.castShadow);
    target.set(style.data, offset + PLACEMENT_WORDS + STYLE_WORDS);
  }

  /**
   * The box of the ink in the object's own space: its fill and, in path units, its stroke. `Box3.setFromObject()` knows a
   * shape only by the draw it has after its first frame, and one in a group not at all.
   */
  inkBounds(target: THREE.Box3 = new THREE.Box3()): THREE.Box3 {
    const { bounds } = this.path;
    const reach = strokeReach(this.#properties);
    target.min.set(bounds.x - reach, -(bounds.y + bounds.height) - reach, 0);
    target.max.set(bounds.x + bounds.width + reach, -bounds.y + reach, 0);
    return target;
  }

  /**
   * Whether the shape covers a point of its own plane. A stroke counts as solid from end to end, whatever its dashes and
   * caps, and a pixel-wide one as a line without width.
   */
  containsPoint(x: number, y: number): boolean {
    return inkContains(this.#properties, x, -y);
  }

  override raycast(raycaster: THREE.Raycaster, intersects: THREE.Intersection[]): void {
    if (this.#disposed) return;
    inverse.copy(this.matrixWorld).invert();
    ray.copy(raycaster.ray).applyMatrix4(inverse);
    const distance = -ray.origin.z / ray.direction.z;
    if (!(distance >= 0) || !Number.isFinite(distance)) return;
    ray.at(distance, point);
    if (!this.containsPoint(point.x, point.y)) return;
    const world = point.clone().applyMatrix4(this.matrixWorld);
    const worldDistance = raycaster.ray.origin.distanceTo(world);
    if (worldDistance < raycaster.near || worldDistance > raycaster.far) return;
    intersects.push({
      distance: worldDistance,
      point: world,
      object: this,
      uv: new THREE.Vector2(point.x, -point.y),
    });
  }

  override updateMatrixWorld(force?: boolean): void {
    const grouped = this.#disposed || updatingGroup || owningGroup(this) !== undefined;
    if (grouped) {
      this.#batch?.dispose();
      this.#batch = undefined;
    } else {
      if (this.#batch === undefined) {
        this.#batch = new ShapeBatch(this.#kit.shader);
        this.#placed = [{ shape: this, matrix: new THREE.Matrix4(), visible: true }];
      }
      keepAttached(this, this.#batch);
    }
    super.updateMatrixWorld(force);
    if (this.#batch === undefined) return;
    this.#batch.update(this.#placed!, this);
    syncAtlas();
  }

  override copy(source: this, recursive?: boolean): this {
    copyWithoutBatch(source, source.#batch, (from) => super.copy(from, recursive));
    this.set(source.#properties);
    return this;
  }

  override clone(recursive?: boolean): this {
    const Drawn = this.constructor as new (properties: ShapeProperties) => this;
    return new Drawn(this.#properties).copy(this, recursive);
  }

  /** Releases the shape's outline and draw. It stays where it is in the scene, no longer drawn or hit by a ray. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#batch?.dispose();
    this.#batch = undefined;
    for (const part of this.parts) atlas.release(this.path, part);
    this.#gradients.dispose();
  }

  /** @internal */
  get disposed(): boolean {
    return this.#disposed;
  }

  /** Reads a style's colors and gradients, which may refuse them; calling the result takes them over. */
  #readPaint(style: Resolved): () => void {
    const paint = (part: ShapePart) => {
      const value = style[part];
      if (!isGradient<THREE.ColorRepresentation>(value)) {
        return () => {
          this.#gradients.clear(part);
          return value === null ? this.#colors[part] : this.#colors[part].set(value);
        };
      }
      const words = encodeGradient(value, encodedColor);
      return () => this.#gradients.set(part, words);
    };
    const [fill, stroke] = [paint('fill'), paint('stroke')];
    return () => {
      this.#inks = { fill: fill(), stroke: stroke() };
    };
  }
}

const read = new THREE.Color();
const encodedColor = (color: THREE.ColorRepresentation): ShapeInk => {
  const { r, g, b } = read.set(color).getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
  return { r, g, b };
};

/** The floats of a shape's state before its style: three rows of its placement. */
const PLACEMENT_WORDS = 12;

/** Puts a batch's draws back where `clear()` or a framework took them out. */
function keepAttached(owner: THREE.Object3D, batch: ShapeBatch): void {
  if (batch.object.parent !== owner) THREE.Object3D.prototype.add.call(owner, batch.object);
}

/** A batch belongs to the object that made it, so a copy starts without one and makes its own. */
function copyWithoutBatch<Source extends THREE.Object3D>(
  source: Source,
  batch: ShapeBatch | undefined,
  copy: (source: Source) => void,
): void {
  batch?.object.removeFromParent();
  copy(source);
  if (batch !== undefined) keepAttached(source, batch);
}

const inverse = new THREE.Matrix4();
const ray = new THREE.Ray();
const point = new THREE.Vector3();

/** Whether a group is updating what it holds right now. */
let updatingGroup = false;

/** The outermost ShapeGroup above an object that still draws, which draws it. */
function owningGroup(object: THREE.Object3D): SceneShapeGroup | undefined {
  let owner: SceneShapeGroup | undefined;
  for (let node = object.parent; node !== null; node = node.parent) {
    if (node instanceof SceneShapeGroup && !node.disposed) owner = node;
  }
  return owner;
}

export class SceneShapeGroup extends THREE.Object3D {
  readonly isShapeGroup = true;
  readonly #batch: ShapeBatch;
  #disposed = false;
  readonly #entries = new WeakMap<SceneShape, PlacedShape>();
  readonly #list: PlacedShape[] = [];

  constructor(kit: ShapeKit) {
    super();
    this.name = 'ShapeGroup';
    this.#batch = new ShapeBatch(kit.shader);
    keepAttached(this, this.#batch);
  }

  /** @internal */
  get disposed(): boolean {
    return this.#disposed;
  }

  /** @internal The children without the group's draws. */
  get contents(): THREE.Object3D[] {
    return this.children.filter((child) => child !== this.#batch.object);
  }

  /** How many draw calls the shapes take before culling. */
  get draws(): number {
    return this.#batch.draws;
  }

  override updateMatrixWorld(force?: boolean): void {
    if (this.#disposed) return super.updateMatrixWorld(force);
    keepAttached(this, this.#batch);
    // What it holds is told so, and need not look for its group each frame.
    const outer = updatingGroup;
    updatingGroup = true;
    try {
      super.updateMatrixWorld(force);
    } finally {
      updatingGroup = outer;
    }
    if (outer || owningGroup(this) !== undefined) {
      this.#batch.update([], this);
      return;
    }
    this.#list.length = 0;
    this.#collect(this, identity, true, 0);
    // The sort is stable, so equal orders keep the scene's.
    if (this.#list.some(({ shape }) => shape.renderOrder !== 0)) {
      this.#list.sort((left, right) => left.shape.renderOrder - right.shape.renderOrder);
    }
    this.#batch.update(this.#list, this);
    syncAtlas();
  }

  /** Placements are relative to the group, so moving the group writes nothing. */
  #collect(parent: THREE.Object3D, placement: THREE.Matrix4, visible: boolean, depth: number): void {
    for (const child of parent.children) {
      if (child === this.#batch.object) continue;
      const shown = visible && child.visible;
      if (child instanceof SceneShape && !child.disposed) {
        let entry = this.#entries.get(child);
        if (entry === undefined) {
          entry = { shape: child, matrix: new THREE.Matrix4(), visible: shown };
          this.#entries.set(child, entry);
        }
        entry.matrix.multiplyMatrices(placement, child.matrix);
        entry.visible = shown;
        this.#list.push(entry);
        if (child.children.length > 0) this.#collect(child, entry.matrix, shown, depth);
      } else if (child.children.length > 0) {
        const matrix = (scratch[depth] ??= new THREE.Matrix4()).multiplyMatrices(placement, child.matrix);
        this.#collect(child, matrix, shown, depth + 1);
      }
    }
  }

  override copy(source: this, recursive?: boolean): this {
    copyWithoutBatch(source, source.#batch, (from) => super.copy(from, recursive));
    return this;
  }

  /** Disposes the group's draws and every shape below it. They stay where they are in the scene, no longer drawn. */
  dispose(): void {
    this.#disposed = true;
    const shapes: SceneShape[] = [];
    this.traverse((object) => {
      if (object instanceof SceneShape) shapes.push(object);
    });
    for (const shape of shapes) shape.dispose();
    this.#batch.dispose();
  }
}

const identity = new THREE.Matrix4();
const scratch: THREE.Matrix4[] = [];

export interface SvgOptions {
  /** What `currentColor` paints. Default black. */
  readonly currentColor?: string;
  /** The material of every shape. */
  readonly material?: ShapeMaterial;
}

export class SceneSvg<Drawn extends SceneShape = SceneShape> extends SceneShapeGroup {
  readonly document: SvgDocument;
  /** Back to front. */
  readonly shapes: readonly Drawn[];
  readonly #byId = new Map<string, Drawn[]>();
  readonly #options: SvgOptions;

  constructor(source: string | SvgDocument, options: SvgOptions, kit: ShapeKit<Drawn>) {
    super(kit);
    this.#options = options;
    this.name = 'Svg';
    const { currentColor, material } = options;
    this.document =
      typeof source === 'string' ? parseSvg(source, currentColor === undefined ? {} : { currentColor }) : source;
    const { x, y } = this.document.viewBox;
    this.shapes = this.document.shapes.map((description) => {
      const shape = kit.create({ ...svgStyle(description), material });
      const [a, b, c, d, e, f] = description.transform;
      // Both the path's y and the document's point down; mirroring both leaves these signs.
      // oxfmt-ignore
      shape.matrix.set(
        a, -c, 0, e - x,
        -b, d, 0, y - f,
        0, 0, 1, 0,
        0, 0, 0, 1,
      );
      shape.matrix.decompose(shape.position, shape.quaternion, shape.scale);
      // A skew has no position, rotation and scale: such a shape keeps its matrix as written.
      const skewed = Math.abs(a * c + b * d) > 1e-6 * (a * a + b * b + c * c + d * d);
      if (skewed) shape.matrixAutoUpdate = false;
      if (description.id !== undefined) {
        shape.name = description.id;
        this.#byId.set(description.id, [...(this.#byId.get(description.id) ?? []), shape]);
      }
      this.add(shape);
      return shape;
    });
  }

  override copy(source: this, recursive = true): this {
    super.copy(source, false);
    if (!recursive) return this;
    // The shapes are the document's own, made with the drawing: what changed since is copied, and which are still
    // there, in what order and among which other objects, is the source's.
    const own = new Map(source.shapes.map((shape, index) => [shape as THREE.Object3D, this.shapes[index]!]));
    this.remove(...this.shapes);
    for (const [shape, copy] of own) copy.copy(shape as Drawn);
    for (const child of source.contents) this.add(own.get(child) ?? child.clone());
    return this;
  }

  override clone(recursive?: boolean): this {
    const Drawing = this.constructor as new (source: SvgDocument, options: SvgOptions) => this;
    return new Drawing(this.document, this.#options).copy(this, recursive);
  }

  /** The shapes of the element, or of the whole group, with this `id`. */
  byId(id: string): readonly Drawn[] {
    return this.#byId.get(id) ?? [];
  }
}
