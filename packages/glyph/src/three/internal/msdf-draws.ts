import type * as THREE from 'three/webgpu';

import type { TslMsdfEffects } from '../../shaders/tsl/index.js';
import { msdfSchema } from '../../raster/msdf.js';
import { UnreadRecords, drawnRecords, type RetainedBuffer } from './host-buffer.js';
import type { MaterialRealization } from './render-state.js';
import type { RetainedMsdfAtlas } from './renderer-resources.js';

const atlasByMaterial = new WeakMap<THREE.Material, RetainedMsdfAtlas>();

/** Records which atlas every draw of `material` samples. */
export function registerMsdfAtlasUse(material: THREE.NodeMaterial, atlas: RetainedMsdfAtlas): void {
  atlasByMaterial.set(material, atlas);
}

/**
 * The materials one default MSDF draw can render with, one per combination of effects its instances use.
 *
 * Composing an outline and a shadow costs every fragment their interpolated inputs even when no glyph has either.
 * The draw therefore renders with the graph that composes exactly the effects present in its instance range, and
 * moves to another graph when an edit or a paint change adds or removes one.
 */
interface MsdfEffectVariants {
  material(effects: TslMsdfEffects): THREE.NodeMaterial;
}

/**
 * What the publication pass reads for one MSDF draw. The lanes belong to the draw, not its material: a material
 * outlives the buffers it was built over, while a draw is rebuilt whenever its buffers are replaced.
 */
interface MsdfDrawState {
  readonly atlas: RetainedMsdfAtlas;
  /** The technique's effect lane; its fourth value is the instance's glyph table row. */
  readonly glyphs: UnreadRecords;
  readonly effects: EffectsInUse;
  readonly variants: MsdfEffectVariants | undefined;
}

const variantsByComplete = new WeakMap<THREE.Material, MsdfEffectVariants>();

/**
 * Makes `complete` (the graph composing both effects) the owner of lazily built specializations. They are disposed
 * with it, so the publication's material lifetime rules keep covering every variant.
 */
export function registerMsdfEffectVariants(
  complete: THREE.NodeMaterial,
  create: (effects: TslMsdfEffects) => THREE.NodeMaterial,
): void {
  const specialized = new Map<number, THREE.NodeMaterial>();
  complete.addEventListener('dispose', () => {
    for (const material of specialized.values()) material.dispose();
    specialized.clear();
  });
  variantsByComplete.set(complete, {
    material(effects) {
      if (effects.outline && effects.shadow) return complete;
      const key = (effects.outline ? 1 : 0) | (effects.shadow ? 2 : 0);
      let material = specialized.get(key);
      if (material === undefined) {
        material = create(effects);
        specialized.set(key, material);
      }
      return material;
    },
  });
}

/** Remembers a new MSDF draw's lanes and materials; it may later render with a specialization of `material`. */
export function attachMsdfDrawState(
  mesh: THREE.Mesh,
  material: THREE.Material,
  lanes: ReadonlyMap<RetainedBuffer['codecBufferId'], RetainedBuffer>,
): void {
  const atlas = atlasByMaterial.get(material);
  const glyphs = lanes.get(msdfSchema.buffers.effect.id);
  const colors = lanes.get(msdfSchema.buffers.effectColor.id);
  if (atlas === undefined || glyphs === undefined || colors === undefined) return;
  const state: MsdfDrawState = {
    atlas,
    glyphs: new UnreadRecords(glyphs),
    effects: new EffectsInUse(colors),
    variants: variantsByComplete.get(material),
  };
  mesh.userData.pmndrsGlyphMsdf = state;
}

/**
 * Brings the renderer in line with what a publication just committed.
 *
 * Materials adopted by successor buffers are pointed at them. Then, for each MSDF draw, the atlas cells of the glyphs
 * written into it are made resident before the frame that first shows them, and the draw renders with the graph for
 * the effects in its range. A draw reads only the records it has not read yet.
 */
export function syncMsdfDraws(draws: readonly THREE.Mesh[], materials: ReadonlyMap<string, MaterialRealization>): void {
  for (const realization of materials.values()) bindSuccessorStorage(realization);
  for (const mesh of draws) {
    const state = mesh.userData.pmndrsGlyphMsdf as MsdfDrawState | undefined;
    if (state === undefined) continue;
    const [start, end] = drawnRecords(mesh);
    const { buffer } = state.glyphs;
    const unread = state.glyphs.take(start, end);
    for (let index = 0; index < unread.length; index += 2) {
      state.atlas.use(buffer.array as Float32Array, unread[index]!, unread[index + 1]!, buffer.vectorWidth);
    }
    if (state.variants !== undefined) mesh.material = state.variants.material(state.effects.in(start, end));
  }
}

function bindSuccessorStorage(realization: MaterialRealization): void {
  if (realization.pendingStorage === undefined) return;
  for (const [node, attribute] of realization.pendingStorage) node.value = attribute;
  delete realization.pendingStorage;
}

/**
 * Which effects the records of one draw use. Each record's answer is kept, so that a written record takes back its old
 * one and an effect is known to be gone without a look at the rest.
 */
class EffectsInUse {
  /** The packed `[outline, shadow]` color lane; an alpha byte of zero means the effect is absent. */
  readonly #colors: UnreadRecords;
  /** Per record of the run: bit 0 an outline, bit 1 a shadow. */
  #flags = new Uint8Array(0);
  #start = 0;
  #end = 0;
  #outlines = 0;
  #shadows = 0;

  constructor(colors: RetainedBuffer) {
    this.#colors = new UnreadRecords(colors);
  }

  in(start: number, end: number): TslMsdfEffects {
    const { array, vectorWidth } = this.#colors.buffer;
    // Records that left the run take their answers along; a run that moved is read again whole.
    for (let record = start === this.#start ? end : this.#start; record < this.#end; record += 1) {
      this.#put(record - this.#start, 0);
    }
    this.#start = start;
    this.#end = end;
    if (this.#flags.length < end - start) {
      const flags = new Uint8Array(Math.max(end - start, this.#flags.length * 2));
      flags.set(this.#flags);
      this.#flags = flags;
    }
    const unread = this.#colors.take(start, end);
    for (let index = 0; index < unread.length; index += 2) {
      for (let record = unread[index]!; record < unread[index + 1]!; record += 1) {
        const offset = record * vectorWidth;
        const outline = array[offset]! >>> 24 === 0 ? 0 : 1;
        this.#put(record - start, outline | (array[offset + 1]! >>> 24 === 0 ? 0 : 2));
      }
    }
    return { outline: this.#outlines !== 0, shadow: this.#shadows !== 0 };
  }

  #put(at: number, flags: number): void {
    const old = this.#flags[at]!;
    if (old === flags) return;
    this.#flags[at] = flags;
    this.#outlines += (flags & 1) - (old & 1);
    this.#shadows += (flags >> 1) - (old >> 1);
  }
}
