import type * as THREE from 'three/webgpu';

import type { TslMsdfEffects } from '../../shaders/tsl/index.js';
import { msdfSchema } from '../../raster/msdf.js';
import { EffectsInUse, UnreadRecords } from '../../raster/internal/written-records.js';
import { drawnRecords, type RetainedBuffer } from './host-buffer.js';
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
  material(effects: number): THREE.NodeMaterial;
}

/**
 * What the publication pass reads for one MSDF draw. The lanes belong to the draw, not its material: a material
 * outlives the buffers it was built over, while a draw is rebuilt whenever its buffers are replaced.
 */
interface MsdfDrawState {
  /** The technique's effect lane, whose fourth value is the instance's glyph table row, read by the draw's atlas. */
  readonly glyphs: UnreadRecords<Float32Array>;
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
      if (effects === 3) return complete;
      let material = specialized.get(effects);
      if (material === undefined) {
        material = create({ outline: (effects & 1) !== 0, shadow: (effects & 2) !== 0 });
        specialized.set(effects, material);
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
    glyphs: new UnreadRecords(glyphs, atlas),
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
    state.glyphs.read(start, end);
    if (state.variants !== undefined) mesh.material = state.variants.material(state.effects.in(start, end));
  }
}

function bindSuccessorStorage(realization: MaterialRealization): void {
  if (realization.pendingStorage === undefined) return;
  for (const [node, attribute] of realization.pendingStorage) node.value = attribute;
  delete realization.pendingStorage;
}
