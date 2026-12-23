// What must hold of every page state. The Bombadil specification and the replay tool judge with the same rules.
import type { PageState, Resources } from '../src/bombadil/contract.ts';

/** Positions may differ from a fresh layout by less than this many pixels. */
export const POSITION_ROUNDING = 0.001;
/** A channel may differ from a fresh frame by this much of 255. */
export const PIXEL_ROUNDING = 0;

type Rule = (state: PageState) => string | null;

function growth(first: Resources, latest: Resources): string | null {
  for (const key of ['buffers', 'bufferBytes', 'textures', 'textureBytes'] as const) {
    if (latest[key] > first[key]) return `${key} went from ${String(first[key])} to ${String(latest[key])}`;
  }
  return null;
}

/** Each returns what is wrong, or `null`. */
export const RULES = {
  layout: ({ layout }) =>
    layout.structure ?? (layout.delta > POSITION_ROUNDING ? `${layout.where} (${String(layout.delta)})` : null),
  pixels: ({ pixels }) =>
    pixels.channel > PIXEL_ROUNDING ? `${String(pixels.different)} pixels differ, most at ${pixels.where}` : null,
  caret: ({ caret }) => caret.problem,
  selection: ({ selection }) =>
    selection === null || (selection.onBoundary && Math.max(selection.anchor, selection.focus) <= selection.units)
      ? null
      : `${String(selection.anchor)}..${String(selection.focus)} of ${String(selection.units)} units`,
  errors: ({ errors, fatal }) => fatal ?? [...errors.uncaught, ...errors.gpu, ...errors.unexpected][0] ?? null,
  failures: ({ failures }) => failures.problem,
  idle: ({ idle, known }) =>
    known.includes('viewport-upload') && idle.wasmCalls === 0 && idle.uploads <= 1 && idle.uploadBytes <= 8
      ? null
      : idle.wasmCalls === 0 && idle.uploads === 0
        ? null
        : `${String(idle.wasmCalls)} engine calls and ${String(idle.uploads)} uploads (${String(idle.uploadBytes)} bytes)`,
  released: ({ released: { first, latest } }) => (first === null || latest === null ? null : growth(first, latest)),
} as const satisfies Record<string, Rule>;
export type Property = keyof typeof RULES;

export function brokenProperties(state: PageState): { readonly property: Property; readonly detail: string }[] {
  return (Object.keys(RULES) as Property[]).flatMap((property) => {
    const detail = RULES[property](state);
    return detail === null ? [] : [{ property, detail }];
  });
}
