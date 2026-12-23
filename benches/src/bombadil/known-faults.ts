// Faults of Glyph this suite found that are not fixed yet. While one is listed, the page avoids exactly what triggers
// it, so the run can reach the next fault. Every run prints the list; `--strict` runs with none. Delete an entry when
// its test in `bombadil/faults` passes.
import type { Op, RendererName, TextModel } from './contract';

export const KNOWN_FAULTS = {
  'clipped-text-vanishes': {
    renderers: ['three', 'typegpu', 'pixi3d'],
    avoids: 'no text is cut: overflow is always "visible"',
  },
  'crash-loses-text': {
    renderers: ['three', 'typegpu', 'pixi3d'],
    avoids: 'the engine is never made to crash',
  },
  'invisible-caret': {
    renderers: ['three', 'typegpu', 'pixi3d'],
    avoids:
      'a move may pass over the caret stop beside a character no font draws, such as a joiner or a direction mark',
  },
  'viewport-upload': {
    renderers: ['typegpu'],
    avoids: 'one upload of 8 bytes in an idle frame is accepted',
  },
} as const satisfies Record<string, { readonly renderers: readonly RendererName[]; readonly avoids: string }>;
export type KnownFault = keyof typeof KNOWN_FAULTS;

export const knownFaultsOf = (renderer: RendererName): KnownFault[] =>
  (Object.keys(KNOWN_FAULTS) as KnownFault[]).filter((name) =>
    (KNOWN_FAULTS[name].renderers as readonly RendererName[]).includes(renderer),
  );

/** The operation without what triggers a known fault. */
export function avoid(op: Op, known: ReadonlySet<KnownFault>): Op {
  if (!known.has('clipped-text-vanishes')) return op;
  const visible = (layout: TextModel['layout']): TextModel['layout'] =>
    layout.overflow === 'clip' || layout.overflow === 'ellipsis' ? { ...layout, overflow: 'visible' } : layout;
  if (op.op === 'add') return { ...op, model: { ...op.model, layout: visible(op.model.layout) } };
  if (op.op === 'set' && op.patch.layout !== undefined) {
    return { ...op, patch: { ...op.patch, layout: visible(op.patch.layout) } };
  }
  return op;
}
