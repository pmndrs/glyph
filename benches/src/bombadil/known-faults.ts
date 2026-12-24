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
  'joiner-emoji-font': {
    renderers: EVERY,
    avoids: 'a letter before a joiner and an emoji was drawn as the missing glyph, although a loaded font has it',
  },
  'rtl-space-break': {
    renderers: EVERY,
    avoids: 'a line with right-to-left letters did not break at a space that shaping reaches across',
  },
  'marked-space-hangs': {
    renderers: EVERY,
    avoids: 'a space with a mark on it hung outside the column like a bare one',
  },
  'invisible-hides-break': {
    renderers: EVERY,
    avoids: 'a word was broken inside, not at the space before it, because a direction mark came after that space',
  },
  'space-starts-line': {
    renderers: EVERY,
    avoids: 'a line started with a space, after a line that ended where no break is allowed',
  },
  'justified-end-at-left': {
    renderers: EVERY,
    avoids: 'the last line of a justified right-to-left paragraph stood at the left',
  },
  'ellipsis-ignores-indent': {
    renderers: EVERY,
    avoids: 'the ellipsis of an indented first line stood outside the column',
  },
  'empty-line-left-out': {
    renderers: EVERY,
    avoids: 'a line limit left out an empty last line, and the layout did not count it',
  },
  'flow-without-width': {
    renderers: EVERY,
    avoids: 'lines in regions were not aligned to their region, because the text has no width',
  },
  'invisible-takes-spacing': {
    renderers: EVERY,
    avoids: 'an invisible character took letter spacing',
  },
  'space-shifts-word': {
    renderers: EVERY,
    avoids: 'a space at the end of a right-to-left line moved the left-to-right word before it into a box',
  },
  'rtl-leaves-at-right': {
    renderers: EVERY,
    avoids: 'a right-to-left line that is too wide left its column at the right, where it starts',
  },
  'exact-gap': {
    renderers: EVERY,
    avoids: 'a line did not go into a gap between two boxes that is exactly as high as the line',
  },
  'mark-joins-tab': {
    renderers: EVERY,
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
