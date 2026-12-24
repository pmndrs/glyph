// Faults planted on purpose, one per property, chosen with `?fault=`. A property that no fault can break proves
// nothing, so the suite is run against each of these and must fail.
export const FAULTS = {
  /** Property 1: the drawn text keeps its font size when its style changes. */
  'stale-style': 'layout',
  /** Property 1: an edit reaches the drawn text one unit late, as a wrong incremental edit would. */
  'late-edit': 'layout',
  /** Property 2: the drawn frame is one pixel off. */
  'shifted-frame': 'pixels',
  /** Property 2: one MSDF glyph is drawn a small part of a pixel off. */
  'nudged-glyph': 'pixels',
  /** Property 2: a removed text stays on screen. */
  'ghost-text': 'pixels',
  /** `flat.ts`: Chromium is said to end each line one character sooner than it does. */
  'moved-end': 'pixels',
  /** Property 3: the caret lands one unit after the place that was asked for. */
  'caret-drift': 'selection',
  /** Property 3: a hit answers with the next grapheme. */
  'hit-drift': 'caret',
  /** Property 7: the first glyph of a text is reported missing. */
  'lost-letter': 'fonts',
  /** Property 8: the first white space of a text has ink. */
  'boxed-space': 'spaces',
  /** `lines.ts`: letters look narrower than they are, so every line and every line-broken word seems to have room. */
  'early-break': 'full',
  'broken-word': 'words',
  /** `lines.ts`: the same, and the letters stand closer too. */
  'early-tear': 'torn',
  /** `lines.ts`: every letter is a pixel too far left; every line reaches half into what is below; or stands low. */
  'shifted-line': 'narrow',
  'line-in-box': 'boxes',
  'low-line': 'high',
  /** `lines.ts`: the same shift against the alignment, a content width or selection rectangles a pixel too small. */
  'misaligned-line': 'aligned',
  'narrow-content': 'sizes',
  'narrow-selection': 'selected',
  /** `lines.ts`: the last line ends a letter early, or a line starts with the space that hangs above it. */
  'early-end': 'limit',
  'space-at-start': 'starts',
  /** `lines.ts`: one word is drawn from its last letter to its first. */
  'reversed-word': 'ordered',
  /** Property 4 */
  'uncaught-error': 'errors',
  'rejected-promise': 'errors',
  'gpu-error': 'errors',
  /** Property 5: a refused update changes the text anyway. */
  'half-applied': 'layout',
  /** Property 5: a refused update reports nothing. */
  'silent-refusal': 'failures',
  /** Property 5: a text whose callback threw takes its neighbour along. */
  'spreading-failure': 'pixels',
  /** Property 6: every frame restates one text. */
  'busy-idle': 'idle',
  /** Property 6: a removed handle is never disposed. */
  'kept-handle': 'released',
  /** The page never finishes a frame. */
  stall: 'progress',
} as const satisfies Record<string, string>;
export type Fault = keyof typeof FAULTS;

/** The faults that show whether the comparison of two engines can fail; the first of them has no meaning without it. */
export const FAULTS_OF_COMPARISON: readonly Fault[] = ['moved-end', 'shifted-frame'];

/** Which of them `lines.ts` plants for each of its questions. */
export const FAULTS_OF_LINES = {
  full: 'early-break',
  words: 'broken-word',
  torn: 'early-tear',
  narrow: 'shifted-line',
  boxes: 'line-in-box',
  high: 'low-line',
  aligned: 'misaligned-line',
  sizes: 'narrow-content',
  selected: 'narrow-selection',
  limit: 'early-end',
  starts: 'space-at-start',
  ordered: 'reversed-word',
} as const satisfies Record<string, Fault>;

export function plantedFault(name: string | null): Fault | undefined {
  if (name === null || name === '') return undefined;
  if (!Object.hasOwn(FAULTS, name)) throw new Error(`unknown fault ${name}`);
  return name as Fault;
}
