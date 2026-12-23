// Faults of Glyph this suite found that are not fixed yet. While one is listed, the page avoids exactly what triggers
// it and counts how often it came up, so the run can reach the next fault. Every run prints both. `--strict`, which a
// release needs, runs with none. Delete an entry when its test in `bombadil/faults` passes.
import type { RendererName } from './contract';

interface Known {
  readonly renderers: readonly RendererName[];
  readonly engine?: 'flat';
  readonly avoids: string;
}

const EVERY = ['three', 'typegpu', 'pixi3d'] as const;

export const KNOWN_FAULTS = {
  'invisible-caret': {
    renderers: EVERY,
    avoids: 'a move passed over the caret stop beside a character no font draws, such as a joiner or a direction mark',
  },
  'joined-caret': {
    renderers: EVERY,
    avoids:
      'a move or a click missed a caret stop beside a mark without a letter, which the shaper had joined to its neighbour',
  },
  'joiner-emoji-caret': {
    renderers: EVERY,
    avoids:
      'a move or a click missed the caret stop of a joiner between a letter, mark or icon and an emoji, which the shaper had joined',
  },
  'joiner-emoji-font': {
    renderers: EVERY,
    avoids: 'a letter before a joiner and an emoji was drawn as the missing glyph, although a loaded font has it',
  },
  'conjunct-caret': {
    renderers: EVERY,
    avoids: 'the caret stopped inside a Kannada or Punjabi conjunct',
  },
  'tab-is-a-box': {
    renderers: EVERY,
    avoids: 'a tab was drawn as the missing glyph',
  },
  'flat-format-change': {
    renderers: ['three'],
    engine: 'flat',
    avoids: 'a text was made anew when its raster format changed, after which the flat engine refuses any change',
  },
  'viewport-upload': {
    renderers: ['typegpu'],
    avoids: 'an idle frame uploaded only the 8 bytes of the viewport',
  },
} as const satisfies Record<string, Known>;
export type KnownFault = keyof typeof KNOWN_FAULTS;

export const knownFaultsOf = (
  renderer: RendererName,
  engine: string | undefined,
  only?: readonly string[],
): KnownFault[] =>
  (Object.keys(KNOWN_FAULTS) as KnownFault[]).filter((name) => {
    const fault: Known = KNOWN_FAULTS[name];
    return (
      (only === undefined || only.includes(name)) &&
      fault.renderers.includes(renderer) &&
      (fault.engine === undefined || fault.engine === engine)
    );
  });
