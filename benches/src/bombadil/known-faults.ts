// Faults of Glyph this suite found that are not fixed yet. While one is listed, the page avoids exactly what triggers
// it and counts how often it came up, so the run can reach the next fault. Every run prints both. `--strict`, which a
// release needs, runs with none. An entry whose reduced test passes ends the run.
import type { RendererName } from './contract';

interface Known {
  readonly renderers: readonly RendererName[];
  readonly engine?: 'flat';
  readonly avoids: string;
  /** Its reduced test in `bombadil/faults`, which must fail while the fault is listed. Without one, a run must meet it. */
  readonly test?: string;
}

const EVERY = ['three', 'typegpu', 'pixi3d'] as const;

export const KNOWN_FAULTS = {
  'rtl-space-break': {
    renderers: EVERY,
    test: 'rtl-space-break',
    avoids: 'a line with right-to-left letters did not break at a space that shaping reaches across',
  },
  'marked-space-hangs': {
    renderers: EVERY,
    test: 'marked-space',
    avoids: 'a space with a mark on it hung outside the column like a bare one',
  },
  'empty-line-left-out': {
    renderers: EVERY,
    test: 'empty-line-left-out',
    avoids: 'a line limit left out an empty last line, and the layout did not count it',
  },
  'flow-without-width': {
    renderers: EVERY,
    test: 'flow-without-width',
    avoids: 'lines in regions were not aligned to their region, because the text has no width',
  },
  'word-over-box': {
    renderers: EVERY,
    test: 'word-over-box',
    avoids: 'a word wider than every place beside a box ran over the box, and did not go below it',
  },
  'exact-gap': {
    renderers: EVERY,
    test: 'exact-gap',
    avoids: 'a line did not go into a gap between two boxes that is exactly as high as the line',
  },
  'kerned-word-never-breaks': {
    renderers: EVERY,
    test: 'kerned-word-never-breaks',
    avoids: 'a word too long for its line was not broken where shaping reaches across, as between kerned letters',
  },
  'rtl-space-side': {
    renderers: EVERY,
    test: 'rtl-space-side',
    avoids:
      'in a right-to-left paragraph of Latin letters the space that ends a line hung at the right, or a tab did not turn',
  },
  'invisible-names-cluster': {
    renderers: EVERY,
    test: 'invisible-names-cluster',
    avoids:
      'a glyph behind characters that draw nothing named one of them as its first character after an edit or in a new text only',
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
