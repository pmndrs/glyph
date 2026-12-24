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
  /** Property 3: the caret lands one unit after the place that was asked for. */
  'caret-drift': 'selection',
  /** Property 3: a hit answers with the next grapheme. */
  'hit-drift': 'caret',
  /** Property 7: the first glyph of a text is reported missing. */
  'lost-letter': 'fonts',
  /** Property 8: the first white space of a text has ink. */
  'boxed-space': 'spaces',
  /** Every line but the first stands half a pixel low. */
  'low-line': 'places',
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

export function plantedFault(name: string | null): Fault | undefined {
  if (name === null || name === '') return undefined;
  if (!Object.hasOwn(FAULTS, name)) throw new Error(`unknown fault ${name}`);
  return name as Fault;
}
