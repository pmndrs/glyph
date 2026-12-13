import * as TSL from 'three/tsl';
import * as THREE from 'three/webgpu';

import type { CodecBufferDeclaration, CodecBufferDeclarations, TechniqueSchemaMetadata } from '../../config/schema.js';
import type { PortableResourceGroupPayload, PortableTextureArrayPayload } from '../../config/resources.js';
import { bitmapSchema, bitmap } from '../../raster/bitmap.js';
import { MSDF_GLYPH_TABLE_LAYER_STEP, msdfSchema } from '../../raster/msdf.js';
import { msdf } from '../../raster/msdf.js';
import { slugSchema } from '../../raster/slug.js';
import { slug } from '../../raster/slug.js';
import type { RetainedSlugPage, ThreeRendererResources } from './renderer-resources.js';
import { createMsdfAtlas, type RetainedMsdfAtlas } from './msdf-atlas.js';
import { slugGlyphRow } from './slug-glyph-table.js';
import { createSlugPage, registerSlugPageUse } from './slug-residency.js';
import { registerMsdfAtlasUse, registerMsdfEffectVariants } from './msdf-draws.js';
import type { TslMsdfEffects } from '../../shaders/tsl/index.js';
import type { SnappedDecorationPoints } from '../../shaders/tsl/bitmap-shader.js';
import { perGlyph } from '../../shaders/shared/msdf-quad-tsl.js';
import { atlasTextureArray } from './portable-resource.js';
import type { ThreeRootContext, ThreeTextMaterialContextMap } from '../material.js';
import type { ThreeRasterProgramBuffer } from '../raster-program.js';
import { decorationSchema, threeSystemBuffers } from '../codec.js';
import type { ThreeBufferBinding, ThreeResolvedMaterialBinding, ThreeResolvedResourceBinding } from '../schema.js';
import type { RetainedBuffer, ThreeBufferBindingId } from './host-buffer.js';
import { resourceGroup, textureArrayResource } from './portable-resource.js';
import { CAST_SHADOW, RECEIVE_SHADOW } from './shadow-flags.js';
import type {
  MaterialRealization,
  MaterialStorageNode,
  PreparationContext,
  RetainedResource,
  ThreeHostResource,
  TransformRealization,
} from './render-state.js';

type MaterialSelection = ThreeResolvedMaterialBinding | undefined;
type BuiltinMaterialContextKey = 'decoration' | 'pmndrs.bitmap' | 'pmndrs.msdf' | 'pmndrs.slug';
/** A built-in context before its stage-safe nodes; the open map's external augmentations are not built here. */
type RawMaterialContext = {
  [Key in BuiltinMaterialContextKey]: Omit<
    ThreeTextMaterialContextMap[Key],
    'paragraphPosition' | 'position' | 'glyphIndex' | 'glyphOrigin'
  >;
}[BuiltinMaterialContextKey];
/**
 * One draw's raw vertex graphs: the paragraph-local and final draw-local positions, and the draw's glyph info. A
 * glyph's index is its own; a decoration's runs from its first glyph's to its last along the rectangle.
 */
interface RawMaterialNodes {
  readonly paragraph: THREE.Node<'vec3'>;
  readonly draw: THREE.Node<'vec3'>;
  readonly glyph:
    | Readonly<{ index: THREE.Node<'uint'>; origin: THREE.Node<'vec2'> }>
    | Readonly<{ span: THREE.Node<'float'>; origin: THREE.Node<'vec2'> }>
    | undefined;
  /** The layers of the draw that cast a shadow: fill and outline, never the 2D drop shadow. */
  readonly ink: readonly InkLayer[];
  /** The shadow flags of each glyph's text, in a draw that texts share; a direct draw's mesh states its one text's. */
  readonly shadows: THREE.Node<'uint'> | undefined;
}
/** One layer of ink: how much of the fragment it covers, and the alpha it is painted with, each without the other. */
interface InkLayer {
  readonly coverage: THREE.Node<'float'>;
  readonly alpha: THREE.Node<'float'>;
}
/**
 * The lane behind a caller material's `glyphIndex` and `glyphOrigin`: origin x and y, then the index. A decoration
 * record's fourth float is the index of the last glyph its rectangle runs under.
 */
interface GlyphInfoLanes {
  readonly info: RetainedBuffer;
  readonly buffers: readonly RetainedBuffer[];
}

interface ThreeMaterialOwner {
  readonly renderObject: THREE.Object3D;
  readonly pixelSnapping?: boolean;
  readonly root?: ThreeRootContext;
  glyphStorage?(storageKey: string):
    | Readonly<{
        transforms: THREE.StorageInstancedBufferAttribute;
      }>
    | undefined;
}

interface ThreeMaterialRealizerOptions {
  readonly coordinator: ThreeRendererResources;
  readonly owner: ThreeMaterialOwner;
  readonly context: PreparationContext;
  readonly ownedMaterials: WeakSet<THREE.NodeMaterial>;
  readonly bindingId: (value: object) => number;
  /** Buffers the display list being realized still draws from; a material reading any of them cannot move on. */
  readonly liveBuffers: ReadonlySet<ThreeBufferBinding>;
}

/** Realizes program-specific Three materials and GPU resources inside one publication transaction. */
export class ThreeMaterialRealizer {
  readonly #coordinator: ThreeRendererResources;
  readonly #owner: ThreeMaterialOwner;
  readonly #context: PreparationContext;
  readonly #ownedMaterials: WeakSet<THREE.NodeMaterial>;
  readonly #bindingId: (value: object) => number;
  readonly #liveBuffers: ReadonlySet<ThreeBufferBinding>;

  constructor(options: ThreeMaterialRealizerOptions) {
    this.#coordinator = options.coordinator;
    this.#owner = options.owner;
    this.#context = options.context;
    this.#ownedMaterials = options.ownedMaterials;
    this.#bindingId = options.bindingId;
    this.#liveBuffers = options.liveBuffers;
  }

  key(material: MaterialSelection): string {
    if (material === undefined) return 'default:snap=0';
    const factory = material.material;
    return `${factory === undefined ? 'default' : `material:${this.#bindingId(factory)}`}:snap=${
      material.pixelSnapping ? 1 : 0
    }`;
  }

  decoration(
    buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
    selection: MaterialSelection,
    transform: TransformRealization,
  ): THREE.NodeMaterial {
    const rect = buffers.get(decorationSchema.buffers.rect.id);
    const packed = buffers.get(decorationSchema.buffers.packed.id);
    if (rect === undefined || packed === undefined) {
      throw new Error('decoration draw is missing its rectangle or packed Codec buffer');
    }
    const info = this.#glyphInfoLanes(buffers, selection);
    // A decoration follows the snapping of the glyphs it runs under, resolved exactly as their Bitmap draw resolves it,
    // and only a snapped one reads its line's baseline.
    const pixelSnapping = this.#owner.pixelSnapping ?? selection?.pixelSnapping ?? false;
    const baseline = pixelSnapping ? buffers.get(decorationSchema.buffers.baseline.id) : undefined;
    if (pixelSnapping && baseline === undefined)
      throw new Error('snapped decoration draw is missing its baseline lane');
    const lanes = materialBuffers(
      [rect, packed, ...(baseline === undefined ? [] : [baseline]), ...(info?.buffers ?? [])],
      transform,
    );
    const infoKey = info === undefined ? '' : `:info:${info.info.storageKey}`;
    const snapKey = baseline === undefined ? ':snap=false' : `:snap=true:${baseline.storageKey}`;
    const key = `decoration:${this.key(selection)}:${rect.storageKey}:${packed.storageKey}${infoKey}${snapKey}:${transformProgramKey(
      transform,
      this.#context.transformGeneration,
    )}`;
    const shape = `decoration:${this.key(selection)}${info === undefined ? '' : ':info'}${snapKey}:${this.#transformShape(transform)}`;
    const cached = this.#cached(key, shape, lanes);
    if (cached !== undefined) return cached;
    const instance = runInstance();
    const shaders = this.#coordinator.shaders;
    const shader = shaders.decorationShader({
      rect: storageVec4(rect, instance),
      packed: storageUvec2(packed, instance),
    });
    const { place: placeDraw, shadows } = this.#drawTransform(instance, buffers, transform);
    const position = placeDraw(shader.position);
    const snappedPosition =
      baseline === undefined ? undefined : snappedDecorationPoints(rect, baseline, instance, placeDraw);
    const material = this.#createMaterial(
      selection,
      {
        root: this.#root(selection),
        kind: 'decoration',
        shader,
        createDefaultMaterial: () => {
          const created = coverageMaterial(shader, position);
          if (snappedPosition !== undefined)
            created.vertexNode = shaders.pixelSnappedDecorationClipPosition(snappedPosition);
          return created;
        },
      },
      {
        paragraph: shader.position,
        draw: position,
        glyph: decorationInfo(info, instance),
        // A decoration rectangle is solid: its opacity is its paint alpha.
        ink: [{ coverage: TSL.float(1), alpha: shader.opacity }],
        shadows,
      },
    );
    this.#retain(key, material, undefined, lanes, transform.kind, shape);
    return material;
  }

  glyph(
    resource: RetainedResource,
    buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
    selection: MaterialSelection,
    transform: TransformRealization,
  ): THREE.NodeMaterial {
    const resolved = resource.resolved;
    if (resolved.format === bitmap.id) return this.#bitmap(resource, buffers, selection, transform);
    if (resolved.format === msdf.id) return this.#msdf(resource, buffers, selection, transform);
    if (resolved.format === slug.id) return this.#slug(resource, buffers, selection, transform);
    if (resolved.program !== undefined) {
      return this.#external(resource, { ...resolved, program: resolved.program }, buffers, selection, transform);
    }
    throw new Error('this Three command-buffer renderer does not recognize the draw technique');
  }

  #bitmap(
    resource: RetainedResource,
    buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
    selection: MaterialSelection,
    transform: TransformRealization,
  ): THREE.NodeMaterial {
    const part = schemaDrawBuffers(bitmapSchema, buffers, 'Bitmap');
    const required = [part.origin, part.size, part.uvOrigin, part.uvSize, part.color, part.page];
    const placement = this.#placementSources(buffers);
    const info = this.#glyphInfoLanes(buffers, selection);
    const retained = [...required, ...placement.buffers, ...(info?.buffers ?? [])];
    const lanes = materialBuffers(retained, transform);
    const key = this.#cacheKey('bitmap', resource, selection, retained, buffers, transform, [
      `snap=${String(this.#owner.pixelSnapping ?? selection?.pixelSnapping ?? false)}`,
    ]);
    const shape = this.#cacheShape('bitmap', resource, selection, retained, buffers, transform, [
      `snap=${String(this.#owner.pixelSnapping ?? selection?.pixelSnapping ?? false)}`,
    ]);
    const cached = this.#cached(key, shape, lanes);
    if (cached !== undefined) return cached;
    const atlas = textureArrayResource(resource.resolved, 'atlas', 'r8unorm', 'Bitmap');
    const instance = runInstance();
    const placementOffset = this.#placementOffset(instance, placement);
    const texture = this.#bitmapPages(resource.binding, atlas);
    const color = storageVec4(part.color, instance);
    const shader = this.#coordinator.shaders.bitmapShader(
      {
        origin: storageVec2(part.origin, instance).add(placementOffset),
        size: storageVec2(part.size, instance),
        uvOrigin: storageVec2(part.uvOrigin, instance),
        uvSize: storageVec2(part.uvSize, instance),
        color,
        pageIndex: storageUint(part.page, instance),
      },
      { page: texture },
      { pixelSnapping: this.#owner.pixelSnapping ?? selection?.pixelSnapping ?? false },
    );
    const { place, shadows } = this.#drawTransform(instance, buffers, transform);
    const position = place(shader.position);
    const material = this.#createMaterial(
      selection,
      {
        root: this.#root(selection),
        kind: 'glyph',
        format: bitmap.id,
        shader,
        createDefaultMaterial: () => bitmapMaterial(shader, position),
      },
      {
        paragraph: shader.position,
        draw: position,
        glyph: glyphInfo(info, instance, placementOffset),
        ink: [{ coverage: shader.coverage, alpha: color.a }],
        shadows,
      },
    );
    this.#retain(key, material, resource, lanes, transform.kind, shape);
    return material;
  }

  #msdf(
    resource: RetainedResource,
    buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
    selection: MaterialSelection,
    transform: TransformRealization,
  ): THREE.NodeMaterial {
    const part = schemaDrawBuffers(msdfSchema, buffers, 'MSDF');
    const required = [part.rect, part.color, part.effectColor, part.effect];
    const placement = this.#placementSources(buffers);
    const info = this.#glyphInfoLanes(buffers, selection);
    const retained = [...required, ...placement.buffers, ...(info?.buffers ?? [])];
    const lanes = materialBuffers(retained, transform);
    const key = this.#cacheKey('msdf', resource, selection, retained, buffers, transform);
    const shape = this.#cacheShape('msdf', resource, selection, retained, buffers, transform);
    const cached = this.#cached(key, shape, lanes);
    if (cached !== undefined) return cached;
    const atlas = this.#msdfAtlas(resource.binding, resourceGroup(resource.resolved, 'atlas', 'MSDF'));
    const instance = runInstance();
    const placementOffset = this.#placementOffset(instance, placement);
    const rect = storageVec4(part.rect, instance);
    const effect = storageVec4(part.effect, instance);
    // Atlas extent and field range are uniforms, not literals, so every MSDF font compiles to the same program.
    const metrics = TSL.uniform(atlas.metrics);
    const atlasSize = metrics.xy;
    // What every drawing of a glyph shares is read once per vertex from the font's glyph table.
    const glyph = TSL.int(effect.w);
    const cell = TSL.textureLoad(
      atlas.glyphs,
      TSL.ivec2(glyph.mod(TSL.int(atlas.glyphsWidth)), glyph.div(TSL.int(atlas.glyphsWidth))),
    );
    const layer = TSL.floor(cell.w.div(MSDF_GLYPH_TABLE_LAYER_STEP));
    const uvOrigin = cell.xy.div(atlasSize);
    const uvSize = TSL.vec2(cell.z, cell.w.sub(layer.mul(MSDF_GLYPH_TABLE_LAYER_STEP))).div(atlasSize);
    const { place, shadows } = this.#drawTransform(instance, buffers, transform);
    const modelViewProjection = TSL.cameraProjectionMatrix.mul(TSL.modelViewMatrix);
    const instanceNodes = {
      origin: rect.xy.add(placementOffset),
      size: rect.zw,
      uvOrigin,
      uvSize,
      uvBounds: TSL.vec4(uvOrigin, uvOrigin.add(uvSize)),
      fillColor: storageVec4(part.color, instance),
      effectColor: storageUvec2(part.effectColor, instance),
      shadowOffset: effect.xy.mul(metrics.w).mul(metrics.z).div(atlasSize),
      outlineWidth: effect.z.mul(metrics.w),
      pageIndex: layer,
    };
    const graph = (effects: TslMsdfEffects) => {
      const shader = this.#coordinator.shaders.msdfShader(instanceNodes, {
        atlas: atlas.texture,
        atlasWidth: metrics.x,
        atlasHeight: metrics.y,
        pixelRange: metrics.z,
        // A caller's material may draw anywhere in the cell (a glow from the true distance, say), so only the
        // default material, whose reach is known, gets trimmed quads.
        ...(selection?.material === undefined
          ? {
              trim: {
                project: (position: THREE.Node<'vec3'>) => modelViewProjection.mul(TSL.vec4(place(position), 1)),
              },
            }
          : {}),
        effects,
        singleChannel: atlas.singleChannel,
      });
      const ink: InkLayer[] = [{ coverage: shader.fillCoverage, alpha: instanceNodes.fillColor.a }];
      if (effects.outline) {
        // The outline's alpha is the top byte of its packed color, as the technique's `effectColor` lane packs it.
        // Read here, not through a shader library's decoder: this module serves both shader sets.
        const outlineAlpha = TSL.float(instanceNodes.effectColor.x.shiftRight(TSL.uint(24))).mul(1 / 255);
        ink.push({ coverage: shader.outlineCoverage, alpha: perGlyph(outlineAlpha) });
      }
      return { shader, position: place(shader.position), ink };
    };
    const { shader, position, ink } = graph({ outline: true, shadow: true });
    const material = this.#createMaterial(
      selection,
      {
        root: this.#root(selection),
        kind: 'glyph',
        format: msdf.id,
        shader,
        createDefaultMaterial: () => coverageMaterial(shader, position),
      },
      { paragraph: shader.position, draw: position, glyph: glyphInfo(info, instance, placementOffset), ink, shadows },
    );
    registerMsdfAtlasUse(material, atlas);
    // A caller's material is theirs to keep, so only the default material is exchanged for effect specializations.
    if (selection?.material === undefined) {
      registerMsdfEffectVariants(material, (effects) => {
        const variant = graph(effects);
        return shadowByText(castInk(coverageMaterial(variant.shader, variant.position), variant.ink), shadows);
      });
    }
    this.#retain(key, material, resource, lanes, transform.kind, shape);
    return material;
  }

  #slug(
    resource: RetainedResource,
    buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
    selection: MaterialSelection,
    transform: TransformRealization,
  ): THREE.NodeMaterial {
    const part = schemaDrawBuffers(slugSchema, buffers, 'Slug');
    const required = [part.rect, part.color, part.glyph];
    const placementTable = this.#placementTable();
    const info = this.#glyphInfoLanes(buffers, selection);
    const retained = [...required, placementTable, ...(info?.buffers ?? [])];
    const lanes = materialBuffers(retained, transform);
    const key = this.#cacheKey('slug', resource, selection, retained, buffers, transform);
    const shape = this.#cacheShape('slug', resource, selection, retained, buffers, transform);
    const cached = this.#cached(key, shape, lanes);
    if (cached !== undefined) return cached;
    const page = this.#slugPage(resource.binding, resourceGroup(resource.resolved, 'page', 'Slug'));
    const instance = runInstance();
    const rect = storageVec4(part.rect, instance);
    const glyph = storageUvec2(part.glyph, instance);
    const placementOffset = storageVec2(placementTable, glyph.y);
    // What every drawing of a glyph shares is read once per vertex from the page's glyph table; the fragment receives
    // it as varyings and reads no instance storage.
    const row = slugGlyphRow(page.glyphTable, glyph.x);
    const emSize = row.quad.zw;
    // Em units per layout unit. The quad is the em quad scaled by the font size, so either axis gives it; their sum
    // keeps a quad that is flat on one axis exact.
    const inverseScale = emSize.x.add(emSize.y).div(TSL.max(rect.z.add(rect.w), 1e-30));
    const starts = TSL.varying(row.starts);
    const counts = TSL.varying(row.counts);
    const indexed =
      transform.kind === 'indexed'
        ? indexedTransformNodes(transform.indices, this.#context.transformAttribute, instance)
        : undefined;
    const modelViewProjection =
      indexed === undefined
        ? TSL.cameraProjectionMatrix.mul(TSL.modelViewMatrix)
        : TSL.cameraProjectionMatrix.mul(TSL.modelViewMatrix).mul(indexed.matrix);
    const viewport = TSL.uniform(new THREE.Vector2(1, 1)).onRenderUpdate(({ renderer }, self) =>
      renderer?.getDrawingBufferSize(self.value),
    );
    const color = TSL.varying(storageVec4(part.color, instance));
    const shader = this.#coordinator.shaders.slugShader(
      {
        origin: rect.xy.add(placementOffset),
        size: rect.zw,
        emOrigin: row.quad.xy,
        emSize,
        bandTransform: TSL.varying(row.band),
        color,
        inverseScale,
        curveBaseTexel: starts.x,
        horizontalHeaderBase: starts.y,
        verticalHeaderBase: starts.z,
        referenceBase: starts.w,
        horizontalBandCount: counts.x,
        verticalBandCount: counts.y,
      },
      { page, viewport, modelViewProjection },
    );
    const glyphPosition = this.#glyphPosition(shader.position, instance, buffers);
    const position = indexed?.position(glyphPosition) ?? glyphPosition;
    const material = this.#createMaterial(
      selection,
      {
        root: this.#root(selection),
        kind: 'glyph',
        format: slug.id,
        shader,
        createDefaultMaterial: () => coverageMaterial(shader, position),
      },
      {
        paragraph: shader.position,
        draw: position,
        glyph: glyphInfo(info, instance, placementOffset),
        ink: [{ coverage: shader.coverage, alpha: color.a }],
        shadows: indexed?.shadows,
      },
    );
    registerSlugPageUse(material, page);
    this.#retain(key, material, resource, lanes, transform.kind, shape);
    return material;
  }

  #external(
    resource: RetainedResource,
    resolved: ThreeHostResource & { readonly program: NonNullable<ThreeHostResource['program']> },
    buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
    selection: MaterialSelection,
    transform: TransformRealization,
  ): THREE.NodeMaterial {
    const placement = this.#placementSources(buffers);
    const required = [...buffers.values(), ...placement.buffers];
    const key = this.#cacheKey('external', resource, selection, required, buffers, transform);
    const cached = this.#context.materials.get(key);
    if (cached !== undefined) return cached.material;
    const instance = runInstance();
    const placementOffset = this.#placementOffset(instance, placement);
    const { place, shadows } = this.#drawTransform(instance, buffers, transform);
    const namedBuffers = new Map<string, ThreeRasterProgramBuffer>();
    for (const [name, declaration] of Object.entries(resolved.program.schema.buffers)) {
      const source = buffers.get(declaration.id);
      if (source === undefined) throw new Error(`Three draw is missing declared Codec buffer "${name}"`);
      namedBuffers.set(name, {
        scalarType: source.scalarType,
        vectorWidth: source.vectorWidth,
        attribute: source.attribute,
      });
    }
    const material = this.#own(
      resolved.program.createMaterial({
        raster: resolved.program.raster,
        schema: resolved.program.schema,
        variantId: resolved.program.variant.id,
        language: resolved.program.variant.language,
        namedBuffers,
        namedResources: resolved.resources,
        outputTypes: resolved.program.variant.outputs,
        resourceName: resolved.resourceName,
        instance,
        material: selection?.material,
        root: this.#root(selection),
        transformPosition: (position) => place(position.add(TSL.vec3(placementOffset, 0))),
      }),
    );
    shadowByText(material, shadows);
    this.#retain(key, material, resource, materialBuffers(required, transform), transform.kind);
    return material;
  }

  #cacheKey(
    kind: string,
    resource: RetainedResource,
    material: MaterialSelection,
    required: readonly RetainedBuffer[],
    buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
    transform: TransformRealization,
    extra: readonly string[] = [],
  ): string {
    return [
      kind,
      this.#bindingId(resource.binding),
      this.key(material),
      ...extra,
      required.map((buffer) => `${buffer.codecBufferId}:${buffer.storageKey}`).join(','),
      glyphStorageProgramKey(buffers),
      transformProgramKey(transform, this.#context.transformGeneration),
    ].join(':');
  }

  /** The cache key with every buffer reduced to its lane: equal for a material and its successor after growth. */
  #cacheShape(
    kind: string,
    resource: RetainedResource,
    material: MaterialSelection,
    required: readonly RetainedBuffer[],
    buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
    transform: TransformRealization,
    extra: readonly string[] = [],
  ): string {
    return [
      kind,
      this.#bindingId(resource.binding),
      this.key(material),
      ...extra,
      required.map((buffer) => buffer.codecBufferId).join(','),
      // A detached branch's graph captures its per-glyph transform table, which no successor shares.
      this.#owner.glyphStorage === undefined ? 'glyph-storage:none' : glyphStorageProgramKey(buffers),
      this.#transformShape(transform),
    ].join(':');
  }

  #transformShape(transform: TransformRealization): string {
    return transform.kind === 'direct' ? 'direct' : `indexed:table:${this.#context.transformGeneration}`;
  }

  /**
   * The material for `key`, or one whose buffers were all replaced by successors.
   *
   * When instance storage outgrows its capacity the engine publishes new buffers under new identities. A material
   * that read the old ones, and that no draw of the new display list still needs for them, keeps its graph (and so
   * its shader modules and pipeline): its storage nodes are pointed at the successors when the publication commits.
   */
  #cached(key: string, shape: string, lanes: readonly RetainedBuffer[]): THREE.NodeMaterial | undefined {
    const exact = this.#context.materials.get(key);
    if (exact !== undefined) return exact.material;
    const requested = new Set(lanes.map(({ binding }) => binding));
    for (const [previousKey, previous] of this.#context.materials) {
      if (previous.shape !== shape || previous.storage === undefined) continue;
      // Lanes the successor shares are not replaced; every other one must have left the display list.
      if (previous.buffers.some((binding) => !requested.has(binding) && this.#liveBuffers.has(binding))) continue;
      const pendingStorage = successorStorage(previous.storage, lanes);
      if (pendingStorage === undefined) continue;
      this.#context.materials.delete(previousKey);
      this.#context.materials.set(key, {
        ...previous,
        buffers: lanes.map(({ binding }) => binding),
        pendingStorage,
      });
      return previous.material;
    }
    return undefined;
  }

  /**
   * The glyph-local to object-local map of one draw and, for a draw texts share, each glyph's shadow flags. Every use
   * shares the same storage reads: a storage node is a binding of its own, and a vertex stage has few.
   */
  #drawTransform(
    instance: THREE.Node<'uint'>,
    buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
    transform: TransformRealization,
  ): Readonly<{
    place: (position: THREE.Node<'vec3'>) => THREE.Node<'vec3'>;
    shadows: THREE.Node<'uint'> | undefined;
  }> {
    const glyph = this.#glyphTransform(instance, buffers);
    const indexed =
      transform.kind === 'indexed'
        ? indexedTransformNodes(transform.indices, this.#context.transformAttribute, instance)
        : undefined;
    return {
      place: (position) => {
        const placed = glyph === undefined ? position : glyph(position);
        return indexed === undefined ? placed : indexed.position(placed);
      },
      shadows: indexed?.shadows,
    };
  }

  #placementSources(
    buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
  ): Readonly<{ slots: RetainedBuffer; table: RetainedBuffer; buffers: readonly RetainedBuffer[] }> {
    const slots = buffers.get(threeSystemBuffers.placementSlot.id);
    if (slots === undefined || slots.scalarType !== 'u32' || slots.vectorWidth !== 1) {
      throw new Error('glyph draw is missing its placement-slot lane or session x/y table');
    }
    const table = this.#placementTable();
    return { slots, table, buffers: [slots, table] };
  }

  /** The glyph info lanes of a draw a caller's material renders, when its handle publishes it. */
  #glyphInfoLanes(
    buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
    selection: MaterialSelection,
  ): GlyphInfoLanes | undefined {
    if (selection?.material === undefined) return undefined;
    const info = buffers.get(threeSystemBuffers.glyphInfo.id);
    // A handle created without `glyphInfo` does not publish the lane.
    if (info === undefined) return undefined;
    return { info, buffers: [info] };
  }

  #placementTable(): RetainedBuffer {
    const table = this.#context.placementTable;
    if (table === undefined || table.scalarType !== 'f32' || table.vectorWidth !== 2) {
      throw new Error('glyph draw is missing its session x/y placement table');
    }
    return table;
  }

  #placementOffset(
    instance: THREE.Node<'uint'>,
    source: Readonly<{ slots: RetainedBuffer; table: RetainedBuffer }>,
  ): THREE.Node<'vec2'> {
    return storageVec2(source.table, storageUint(source.slots, instance));
  }

  #glyphPosition(
    position: THREE.Node<'vec3'>,
    instance: THREE.Node<'uint'>,
    buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
  ): THREE.Node<'vec3'> {
    return this.#glyphTransform(instance, buffers)?.(position) ?? position;
  }

  #glyphTransform(
    instance: THREE.Node<'uint'>,
    buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
  ): ((position: THREE.Node<'vec3'>) => THREE.Node<'vec3'>) | undefined {
    const stableIds = buffers.get(threeSystemBuffers.stableGlyphId.id);
    const retained = stableIds === undefined ? undefined : this.#owner.glyphStorage?.(glyphStorageKey(stableIds));
    if (retained === undefined) return undefined;
    return affinePosition(...tableColumns(transformStorage(retained.transforms), instance.mul(4)));
  }

  #bitmapPages(binding: ThreeResolvedResourceBinding, data: PortableTextureArrayPayload): THREE.DataArrayTexture {
    let lease = this.#context.bitmapTextures.get(binding);
    if (lease !== undefined) return lease.resource;
    lease = this.#coordinator.acquireTextureArrayResource(data, () =>
      atlasTextureArray(
        data.bytes,
        data.width,
        data.height,
        data.layers,
        THREE.RedFormat,
        this.#coordinator.bitmapFilter,
      ),
    );
    this.#context.newTextures.add(lease);
    this.#context.bitmapTextures.set(binding, lease);
    return lease.resource;
  }

  #msdfAtlas(binding: ThreeResolvedResourceBinding, group: PortableResourceGroupPayload): RetainedMsdfAtlas {
    let lease = this.#context.msdfAtlases.get(binding);
    if (lease !== undefined) return lease.resource;
    lease = this.#coordinator.acquireMsdfAtlasResource(group, () =>
      createMsdfAtlas(group, this.#coordinator.msdfSingleChannel),
    );
    this.#context.newTextures.add(lease);
    this.#context.msdfAtlases.set(binding, lease);
    return lease.resource;
  }

  #slugPage(binding: ThreeResolvedResourceBinding, data: PortableResourceGroupPayload): RetainedSlugPage {
    let lease = this.#context.slugPages.get(binding);
    if (lease !== undefined) return lease.resource;
    lease = this.#coordinator.acquireSlugPageResource(data, () => createSlugPage(data));
    this.#context.newTextures.add(lease);
    this.#context.slugPages.set(binding, lease);
    return lease.resource;
  }

  /**
   * The default material drives its raw vertex graphs directly and builds nothing more. A caller's factory receives
   * each position and glyph info as a stage-safe node, which any node of either stage may read any number of times.
   */
  #createMaterial(
    selection: MaterialSelection,
    context: RawMaterialContext,
    nodes: RawMaterialNodes,
  ): THREE.NodeMaterial {
    const factory = selection?.material;
    if (factory === undefined) {
      return this.#own(shadowByText(castInk(context.createDefaultMaterial(), nodes.ink), nodes.shadows));
    }
    const positions = {
      paragraphPosition: stageNode(nodes.paragraph, 'vec3'),
      position: stageNode(nodes.draw, 'vec3'),
    };
    const glyph = nodes.glyph;
    const glyphOrigin =
      glyph === undefined ? undefined : stageNode(TSL.vec3(glyph.origin.x, glyph.origin.y.negate(), 0), 'vec3');
    let created: THREE.NodeMaterial | undefined;
    if (context.kind === 'decoration') {
      const placed = { ...context, ...positions };
      created = factory.create(
        glyph === undefined || glyphOrigin === undefined || !('span' in glyph)
          ? withoutGlyphInfo(placed)
          : { ...placed, glyphIndex: stageNode(glyph.span, 'float'), glyphOrigin },
      );
    } else {
      const placed = { ...context, ...positions };
      created = factory.create(
        glyph === undefined || glyphOrigin === undefined || !('index' in glyph)
          ? withoutGlyphInfo(placed)
          : { ...placed, glyphIndex: stageNode(glyph.index, 'uint'), glyphOrigin },
      );
    }
    const material = this.#own(created ?? context.createDefaultMaterial());
    // A caller's material that states no shadow mask of its own casts its technique's ink from wherever it places it,
    // while the opacity it draws that ink with is at least half.
    if (material.maskShadowNode === null && material.maskNode === null) {
      // Upstream types `opacityNode` as an unparameterized `Node`; Three multiplies the drawn alpha by it as a float.
      const drawn = material.opacityNode as THREE.Node<'float'> | null;
      castInk(material, nodes.ink, drawn ?? undefined);
    }
    return shadowByText(material, nodes.shadows);
  }

  #root(selection: MaterialSelection): ThreeRootContext {
    return (
      selection?.root ??
      this.#owner.root ??
      Object.freeze({ name: undefined, scene: undefined, renderObject: this.#owner.renderObject })
    );
  }

  #own(material: THREE.NodeMaterial): THREE.NodeMaterial {
    if (material?.isNodeMaterial !== true)
      throw new TypeError('text material factory must return a Three NodeMaterial');
    if (this.#ownedMaterials.has(material) || this.#context.newMaterials.has(material)) {
      throw new TypeError('text material factory must return a fresh unowned NodeMaterial');
    }
    this.#context.newMaterials.add(material);
    return material;
  }

  #retain(
    key: string,
    material: THREE.NodeMaterial,
    resource: RetainedResource | undefined,
    buffers: readonly RetainedBuffer[],
    transformKind: TransformRealization['kind'],
    shape?: string,
  ): void {
    const storage = takeStorageNodes();
    this.#context.materials.set(key, {
      material,
      resource: resource?.binding,
      buffers: buffers.map(({ binding }) => binding),
      indexedTransform: transformKind === 'indexed',
      ...(shape === undefined ? {} : { shape, storage }),
    });
  }
}

const techniqueSchemas: ReadonlyMap<string, TechniqueSchemaMetadata> = new Map<string, TechniqueSchemaMetadata>([
  [bitmap.id, bitmapSchema],
  [msdf.id, msdfSchema],
  [slug.id, slugSchema],
]);

export function glyphOriginBuffer(resource: ThreeHostResource): CodecBufferDeclaration | undefined {
  const schema = resource.program?.schema ?? techniqueSchemas.get(resource.format);
  if (schema?.glyphOrigin === undefined) return undefined;
  return schema.buffers[schema.glyphOrigin.buffer];
}

export function glyphStorageKey(stableIds: RetainedBuffer): string {
  return stableIds.storageKey;
}

export function transformProgramKey(transform: TransformRealization, generation: number): string {
  return transform.kind === 'direct' ? 'direct' : `indexed:${transform.indices.storageKey}:table:${generation}`;
}

function schemaDrawBuffers<Buffers extends CodecBufferDeclarations>(
  schema: { readonly buffers: Buffers },
  buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>,
  label: string,
): { readonly [Name in keyof Buffers]: RetainedBuffer } {
  const resolved: Record<string, RetainedBuffer> = {};
  for (const [name, declaration] of Object.entries(schema.buffers)) {
    const buffer = buffers.get(declaration.id);
    if (buffer === undefined) throw new Error(`${label} draw is missing its "${name}" Codec buffer`);
    resolved[name] = buffer;
  }
  return resolved as { readonly [Name in keyof Buffers]: RetainedBuffer };
}

function runInstance(): THREE.Node<'uint'> {
  const runStart = TSL.uniform(0, 'uint').onObjectUpdate(
    ({ object }) => (object?.userData.pmndrsGlyphRunStart as number | undefined) ?? 0,
  );
  return TSL.instanceIndex.add(runStart);
}

/** Storage nodes created since the last realization was retained; realization is synchronous and not re-entrant. */
let createdStorageNodes: MaterialStorageNode[] = [];

function takeStorageNodes(): readonly MaterialStorageNode[] {
  const taken = createdStorageNodes;
  createdStorageNodes = [];
  return taken;
}

function storageLane<Type extends 'float' | 'vec2' | 'vec4' | 'uvec2' | 'uint'>(buffer: RetainedBuffer, type: Type) {
  const node = TSL.storage(buffer.attribute, type, buffer.attribute.count).setPBO(true);
  createdStorageNodes.push({ node, lane: buffer.codecBufferId });
  return node;
}

/**
 * The successor attribute for each storage node, or `undefined` when the graph cannot move: a lane has no successor,
 * or the node was compiled for WebGL2, where Three bakes a storage attribute into a texture at build time.
 */
function successorStorage(
  storage: readonly MaterialStorageNode[],
  lanes: readonly RetainedBuffer[],
): MaterialRealization['pendingStorage'] {
  const successors: (readonly [MaterialStorageNode['node'], THREE.StorageInstancedBufferAttribute])[] = [];
  for (const { node, lane } of storage) {
    const successor = lanes.find((buffer) => buffer.codecBufferId === lane);
    if (successor === undefined || 'pbo' in node.value) return undefined;
    successors.push([node, successor.attribute]);
  }
  return successors;
}

const storageVec2 = (buffer: RetainedBuffer, instance: THREE.Node<'uint'>): THREE.Node<'vec2'> =>
  storageLane(buffer, 'vec2').element(instance);
const storageVec4 = (buffer: RetainedBuffer, instance: THREE.Node<'uint'>): THREE.Node<'vec4'> =>
  storageLane(buffer, 'vec4').element(instance);
const storageUvec2 = (buffer: RetainedBuffer, instance: THREE.Node<'uint'>): THREE.Node<'uvec2'> =>
  storageLane(buffer, 'uvec2').element(instance);
const storageUint = (buffer: RetainedBuffer, instance: THREE.Node<'uint'>): THREE.Node<'uint'> =>
  storageLane(buffer, 'uint').element(instance);
const storageFloat = (buffer: RetainedBuffer, instance: THREE.Node<'uint'>): THREE.Node<'float'> =>
  storageLane(buffer, 'float').element(instance);

function glyphStorageProgramKey(buffers: ReadonlyMap<ThreeBufferBindingId, RetainedBuffer>): string {
  const stableIds = buffers.get(threeSystemBuffers.stableGlyphId.id);
  return stableIds === undefined ? 'glyph-storage:none' : `glyph-storage:${glyphStorageKey(stableIds)}`;
}

function materialBuffers(
  required: readonly RetainedBuffer[],
  transform: TransformRealization,
): readonly RetainedBuffer[] {
  const buffers = new Map(required.map((buffer) => [buffer.binding, buffer]));
  if (transform.kind === 'indexed') buffers.set(transform.indices.binding, transform.indices);
  return [...buffers.values()];
}

function indexedTransformNodes(
  indices: RetainedBuffer,
  transforms: THREE.StorageInstancedBufferAttribute,
  instance: THREE.Node<'uint'>,
) {
  const table = transformStorage(transforms);
  const [column0, column1, column2, column3] = tableColumns(table, storageUint(indices, instance).mul(4));
  return {
    // The first column of the affine map ends in a zero, which the table replaces with the text's shadow flags.
    matrix: TSL.mat4(TSL.vec4(column0.xyz, 0), column1, column2, column3),
    position: affinePosition(column0, column1, column2, column3),
    shadows: TSL.uint(column0.w),
  };
}

function transformStorage(transforms: THREE.StorageInstancedBufferAttribute) {
  return TSL.storage(transforms, 'vec4', transforms.count).setPBO(true);
}

type Column = THREE.Node<'vec4'>;

/** One column-major 4x4 stored as four consecutive vec4 records. */
function tableColumns(
  table: ReturnType<typeof transformStorage>,
  firstColumn: THREE.Node<'uint'>,
): readonly [Column, Column, Column, Column] {
  return [
    table.element(firstColumn),
    table.element(firstColumn.add(1)),
    table.element(firstColumn.add(2)),
    table.element(firstColumn.add(3)),
  ];
}

/** Places a position by the first three rows of a matrix: the fourth is never read, whatever its columns end in. */
function affinePosition(column0: Column, column1: Column, column2: Column, column3: Column) {
  return (position: THREE.Node<'vec3'>): THREE.Node<'vec3'> => {
    const local = TSL.vec4(position, 1);
    return column0.mul(local.x).add(column1.mul(local.y)).add(column2.mul(local.z)).add(column3.mul(local.w)).xyz;
  };
}

/**
 * A vertex graph (a position, or a per-glyph info read from instance storage) that is safe to read from either stage.
 *
 * The vertex stage reads the graph itself, so a material passing a position to `positionNode` compiles to the default
 * material's vertex program; a three.js `vertexStage()` varying there instead loses a TypeGPU-backed graph's
 * `positionLocal` on WebGL2. The fragment stage reads the graph's vertex-computed varying: the position of the
 * rasterized surface, interpolated from the corners actually drawn, rather than the graph re-run per fragment (where
 * Slug's graph would assign its coverage varying, an immutable fragment input, and an instance read has no instance).
 * Three interpolates an integer varying flat.
 */
class StageNode extends THREE.Node {
  readonly node: THREE.Node;
  readonly interpolated: THREE.Node;

  constructor(node: THREE.Node, type: 'vec3' | 'uint' | 'float') {
    super(type);
    this.node = node;
    this.interpolated = TSL.vertexStage(node);
  }

  #stageNode(builder: THREE.NodeBuilder): THREE.Node {
    // three 0.185.1 sets `NodeBuilder.shaderStage` while building each stage; @types/three 0.185.4 declares only a
    // stub of the builder, so the field is read untyped and compared, never trusted as a type.
    return Reflect.get(builder, 'shaderStage') === 'fragment' ? this.interpolated : this.node;
  }

  // Only the graph a stage reads is set up and analyzed there, so the vertex stage never builds the unused varying.
  override setup(): null {
    return null;
  }

  override analyze(builder: THREE.NodeBuilder): void {
    this.#stageNode(builder).build(builder, this);
  }

  override generate(builder: THREE.NodeBuilder, output?: string | null): string {
    return this.#stageNode(builder).build(builder, output) as string;
  }
}

function stageNode<Type extends 'vec3' | 'uint' | 'float'>(node: THREE.Node<Type>, type: Type): THREE.Node<Type> {
  // The wrapper builds whichever of two graphs of `type` its stage reads, so it is a node of that type.
  const staged: THREE.Node = new StageNode(node, type);
  return TSL.nodeObject(staged) as THREE.Node<Type>;
}

function unpublishedGlyphInfo(name: 'glyphIndex' | 'glyphOrigin'): TypeError {
  return new TypeError(
    `text material read ${name}, which its handle does not publish; create the handle with defineThreeConfig({ glyphInfo: true })`,
  );
}

/** A context of a handle that publishes no glyph info: reading either value says how to get it. */
function withoutGlyphInfo<Context extends object>(
  context: Context,
): Context & { readonly glyphIndex: never; readonly glyphOrigin: never } {
  return {
    ...context,
    get glyphIndex(): never {
      throw unpublishedGlyphInfo('glyphIndex');
    },
    get glyphOrigin(): never {
      throw unpublishedGlyphInfo('glyphOrigin');
    },
  };
}

/**
 * A decoration rectangle's info. Its record names the first and last glyph it runs under, and a line's glyphs are
 * indexed in the order they are drawn, so the index at a point of the rectangle is the mix of the two along its inline
 * axis: each end takes exactly its glyph's index. The unit quad's own `x` spans the rectangle from 0 to 1; it is read
 * from the geometry because Three reassigns `positionLocal` to the material's `positionNode` before it evaluates the
 * varying a fragment read goes through.
 */
function decorationInfo(lanes: GlyphInfoLanes | undefined, instance: THREE.Node<'uint'>): RawMaterialNodes['glyph'] {
  if (lanes === undefined) return undefined;
  const record = storageVec4(lanes.info, instance);
  return { span: TSL.mix(record.z, record.w, TSL.positionGeometry.x), origin: record.xy };
}

function glyphInfo(
  lanes: GlyphInfoLanes | undefined,
  instance: THREE.Node<'uint'>,
  placementOffset: THREE.Node<'vec2'>,
): RawMaterialNodes['glyph'] {
  if (lanes === undefined) return undefined;
  const record = storageVec4(lanes.info, instance);
  return { index: TSL.uint(record.z), origin: record.xy.add(placementOffset) };
}

/** The draw-space points a snapped decoration corner is placed from: its rectangle's block edges and its baseline. */
function snappedDecorationPoints(
  rect: RetainedBuffer,
  baseline: RetainedBuffer,
  instance: THREE.Node<'uint'>,
  placeDraw: (position: THREE.Node<'vec3'>) => THREE.Node<'vec3'>,
): SnappedDecorationPoints {
  // The unit quad's own corner: `positionLocal` is the placed position once the material's position node runs.
  const unit = TSL.positionGeometry;
  const box = storageVec4(rect, instance);
  const inline = box.x.add(unit.x.mul(box.z));
  return {
    top: placeDraw(TSL.vec3(inline, box.y.negate(), 0)),
    bottom: placeDraw(TSL.vec3(inline, box.y.add(box.w).negate(), 0)),
    baseline: placeDraw(TSL.vec3(inline, storageFloat(baseline, instance).negate(), 0)),
    bottomCorner: unit.y,
  };
}

/**
 * Sets what a text draw writes into a shadow map. Three's shadow pass draws a caster's quads with the caster's
 * position node and no blending, so without a mask every glyph casts its whole quad. A shadow map holds depth, not
 * opacity, so each fragment either casts or does not, by two separate tests:
 *
 * - shape: a layer covers at least half of the fragment, whatever it is painted with, so opacity never thins or
 *   fattens the outline of the shadow;
 * - alpha: that layer's paint alpha is at least 0.5, so a layer casts whole or not at all.
 *
 * `drawn` is the opacity a caller's material draws with. It is compared with half of the covering layers'
 * coverage, which is the same alpha test on what that material shows: `shader.opacity` scaled to a tenth casts
 * nothing, and coverage cancels out of the comparison. The node is compiled only by a shadow pass that draws the
 * material.
 */
function castInk<Material extends THREE.NodeMaterial>(
  material: Material,
  ink: readonly InkLayer[],
  drawn?: THREE.Node<'float'>,
): Material {
  let mask: THREE.Node<'bool'> | undefined;
  let coverage: THREE.Node<'float'> | undefined;
  for (const layer of ink) {
    const casts = layer.coverage.greaterThanEqual(0.5).and(layer.alpha.greaterThanEqual(0.5));
    mask = mask === undefined ? casts : mask.or(casts);
    coverage = coverage === undefined ? layer.coverage : coverage.add(layer.coverage);
  }
  if (mask !== undefined && coverage !== undefined) {
    material.maskShadowNode = drawn === undefined ? mask : mask.and(drawn.greaterThanEqual(coverage.mul(0.5)));
  }
  return material;
}

/**
 * Limits what a draw shared by several texts casts and receives to the glyphs of the texts that state it. Three
 * decides both per mesh: it draws a mesh into a shadow map when the mesh casts (or, under a variance map, receives),
 * and compiles shadow sampling into a lit material for a mesh that receives. The mesh carries the union of its texts'
 * flags, so the shadow mask keeps a glyph only when its own text is one Three would have drawn, and the shadow a lit
 * material receives is left at one for a glyph whose text does not receive. Neither node is compiled by a pass that
 * does not use it, so a scene without shadows compiles the programs it compiled before.
 */
function shadowByText<Material extends THREE.NodeMaterial>(
  material: Material,
  shadows: THREE.Node<'uint'> | undefined,
): Material {
  if (shadows === undefined) return material;
  const drawnIntoMaps = TSL.uniform(CAST_SHADOW, 'uint').onRenderUpdate(({ renderer }) =>
    renderer?.shadowMap.type === THREE.VSMShadowMap ? CAST_SHADOW | RECEIVE_SHADOW : CAST_SHADOW,
  );
  const casts = perGlyph(TSL.select(shadows.bitAnd(drawnIntoMaps).notEqual(TSL.uint(0)), 1, 0)).greaterThan(0.5);
  // Upstream types both masks as unparameterized nodes; Three discards on their negation, as booleans.
  const mask = (material.maskShadowNode ?? material.maskNode) as THREE.Node<'bool'> | null;
  material.maskShadowNode = mask === null ? casts : mask.and(casts);
  const receives = perGlyph(TSL.select(shadows.bitAnd(TSL.uint(RECEIVE_SHADOW)).notEqual(TSL.uint(0)), 1, 0));
  // Upstream types the hook as taking nothing. Three calls it with the light's shadow factor: a float, or a color
  // under transmitted shadows, which `mix` blends by component just the same.
  type ReceivedShadow = (shadow: THREE.Node<'float'>) => THREE.Node<'float'>;
  const received = material.receivedShadowNode as ReceivedShadow | null;
  const receiveByText: ReceivedShadow = (shadow) => TSL.mix(1, received === null ? shadow : received(shadow), receives);
  material.receivedShadowNode = receiveByText as unknown as () => THREE.Node;
  return material;
}

function bitmapMaterial(
  shader: Readonly<{ clipPosition: THREE.Node<'vec4'>; color: THREE.Node<'vec3'>; opacity: THREE.Node<'float'> }>,
  position: THREE.Node<'vec3'>,
): THREE.MeshBasicNodeMaterial {
  const material = baseTextMaterial();
  material.positionNode = position;
  material.vertexNode = shader.clipPosition;
  material.colorNode = shader.color;
  material.opacityNode = shader.opacity;
  return material;
}

function coverageMaterial(
  shader: Readonly<{ color: THREE.Node<'vec3'>; opacity: THREE.Node<'float'> }>,
  position: THREE.Node<'vec3'>,
): THREE.MeshBasicNodeMaterial {
  const material = baseTextMaterial();
  material.positionNode = position;
  material.colorNode = shader.color;
  material.opacityNode = shader.opacity;
  return material;
}

function baseTextMaterial(): THREE.MeshBasicNodeMaterial {
  return new THREE.MeshBasicNodeMaterial({
    blending: THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    // Three draws a transparent double-sided material twice (back faces, then front faces). Text quads are
    // coplanar and never depth-tested, so one pass with culling off produces the same pixels in half the draws.
    forceSinglePass: true,
    side: THREE.DoubleSide,
    transparent: true,
  });
}
