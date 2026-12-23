// Faults of Glyph this suite found that are not fixed yet. While one is listed, the page avoids exactly what triggers
// it and counts how often it came up, so the run can reach the next fault. Every run prints both. `--strict`, which a
// release needs, runs with none. Delete an entry when its test in `bombadil/faults` passes.
import type { RendererName } from './contract';

const EVERY = ['three', 'typegpu', 'pixi3d'] as const;

export const KNOWN_FAULTS = {
  'clipped-text-vanishes': {
    renderers: EVERY,
    avoids: 'an edit that takes a text cut by `maxLines` across 64 shaped glyphs also removes `maxLines`',
  },
  'crash-loses-text': {
    renderers: EVERY,
    avoids: 'the engine is not made to crash',
  },
  'invisible-caret': {
    renderers: EVERY,
    avoids: 'a move passed over the caret stop beside a character no font draws, such as a joiner or a direction mark',
  },
  'viewport-upload': {
    renderers: ['typegpu'],
    avoids: 'an idle frame uploaded only the 8 bytes of the viewport',
  },
} as const satisfies Record<string, { readonly renderers: readonly RendererName[]; readonly avoids: string }>;
export type KnownFault = keyof typeof KNOWN_FAULTS;

export const knownFaultsOf = (renderer: RendererName): KnownFault[] =>
  (Object.keys(KNOWN_FAULTS) as KnownFault[]).filter((name) =>
    (KNOWN_FAULTS[name].renderers as readonly RendererName[]).includes(renderer),
  );
