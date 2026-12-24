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
  'joiner-emoji-font': {
    renderers: EVERY,
    test: 'joiner-emoji-font',
    avoids: 'a letter before a joiner and an emoji was drawn as the missing glyph, although a loaded font has it',
  },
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
  'invisible-hides-break': {
    renderers: EVERY,
    test: 'invisible-hides-break',
    avoids: 'a word was broken inside, not at the space before it, because a direction mark came after that space',
  },
  'space-starts-line': {
    renderers: EVERY,
    test: 'space-starts-line',
    avoids: 'a line started with a space, after a line that ended where no break is allowed',
  },
  'justified-end-at-left': {
    renderers: EVERY,
    test: 'justified-end',
    avoids: 'the last line of a justified right-to-left paragraph stood at the left',
  },
  'ellipsis-ignores-indent': {
    renderers: EVERY,
    test: 'ellipsis-indent',
    avoids: 'the ellipsis of an indented first line stood outside the column',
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
  'invisible-takes-spacing': {
    renderers: EVERY,
    test: 'invisible-spacing',
    avoids: 'an invisible character took letter spacing',
  },
  'mixed-beside-box': {
    renderers: EVERY,
    test: 'mixed-beside-box',
    avoids:
      'a left-to-right word that follows a box in a right-to-left line had its letters in reverse order or in the box',
  },
  'wide-line-start': {
    renderers: EVERY,
    test: 'wide-line-start',
    avoids: 'a line that is too wide left its column at the edge where it starts',
  },
  'indent-past-place': {
    renderers: EVERY,
    test: 'indent-past-place',
    avoids:
      'the first letter after an indent stood in a box, because the indent is wider than the place before the box',
  },
  'word-over-box': {
    renderers: EVERY,
    test: 'word-over-box',
    avoids: 'a word wider than every place beside a box ran over the box, and did not go below it',
  },
  'wide-space-takes-room': {
    renderers: EVERY,
    test: 'wide-space-takes-room',
    avoids: 'a word went to the next line because the ideographic, em or other wide space after it did not fit',
  },
  'exact-gap': {
    renderers: EVERY,
    test: 'exact-gap',
    avoids: 'a line did not go into a gap between two boxes that is exactly as high as the line',
  },
  'mark-joins-tab': {
    renderers: EVERY,
    test: 'mark-joins-tab',
    avoids: 'a mark after a tab had the cluster of the tab, although it is a character of its own',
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
