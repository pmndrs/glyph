// One shape for the three renderers, made of their public APIs only. A stage is a Glyph handle, its root and its texts;
// the page keeps one for the text being edited and makes a new one for every fresh copy it compares with.
import {
  glyph,
  span,
  txt,
  type GlyphLayoutInspection,
  type ParagraphLayoutSummary,
  type slug,
  type TextEditingQueries,
  type TextFlow,
  type TextInput,
  type TextSpanFragment,
} from '@pmndrs/glyph';

import type { FontOrder, Format, TextModel, TextPatch } from './contract';
import type { Stack } from './fonts';

export type Queries = Omit<TextEditingQueries, 'beginReplace'>;

/** The members every renderer's text has under the same name. */
export interface GlyphText extends Queries {
  measure(): ParagraphLayoutSummary;
  glyphs(): GlyphLayoutInspection;
  replace(start: number, end: number, insert: string): void;
  dispose(): void;
}

export interface StageText {
  readonly object: GlyphText;
  /** States the given properties; an omitted one keeps its value. */
  update(properties: Partial<TextProperties>): void;
  place(x: number, y: number): void;
  /** Absent where the renderer has no layout callback (PixiJS 3D). */
  readonly onLayout?: (callback: (() => void) | undefined) => void;
  dispose(): void;
}

export interface Stage {
  add(properties: TextProperties, x: number, y: number): StageText;
  /** Publishes and draws one frame, and returns what that threw. */
  draw(scrollY: number): unknown[];
  /** Releases the handle and everything the renderer kept for it. */
  dispose(): void;
}

export interface StageRenderer {
  createStage(name: string): Stage;
  /** Tight RGBA rows, top first, of the last frame drawn. */
  read(): Promise<Uint8Array>;
  resize(width: number, height: number): void;
  readonly width: number;
  readonly height: number;
}

/** What `createText` and an update take in all three renderers. */
export interface TextProperties {
  readonly font: Stack;
  readonly text: TextInput<typeof slug>;
  readonly style: TextModel['style'];
  readonly layout: TextModel['layout'];
  readonly constraints: { readonly width?: { readonly mode: 'exact'; readonly size: number } };
  readonly flow?: TextFlow;
}

export type Stacks = (format: Format, order: FontOrder) => Stack;

function template(parts: readonly string[]): TemplateStringsArray {
  return Object.assign([...parts], { raw: [...parts] });
}

function formatted(model: Pick<TextModel, 'text' | 'spans'>): TextInput<typeof slug> {
  if (model.spans.length === 0) return model.text;
  const strings: string[] = [];
  const values: TextSpanFragment<never>[] = [];
  let from = 0;
  for (const { start, end, style } of model.spans) {
    strings.push(model.text.slice(from, start));
    values.push(span(style)(template([model.text.slice(start, end)])));
    from = end;
  }
  strings.push(model.text.slice(from));
  return txt<typeof slug>(template(strings), ...values);
}

const constraints = (width: number | null): TextProperties['constraints'] =>
  width === null ? {} : { width: { mode: 'exact', size: width } };

/** The width a text without one has on the flat engine. */
export const FLAT_WIDTH = 520;
let flat = false;
/** From now on texts are made of what the flat engine has: one text a root, `wrap`, and a width. */
export const limitToFlat = (): void => void (flat = true);
export const isFlat = (): boolean => flat;

export function properties(model: TextModel, stacks: Stacks): TextProperties {
  return {
    font: stacks(model.format, model.order),
    text: formatted(model),
    style: model.style,
    layout: flat ? { wrap: model.layout.wrap ?? 'word' } : model.layout,
    ...(flat || model.flow === undefined ? {} : { flow: model.flow }),
    constraints: constraints(flat ? (model.width ?? FLAT_WIDTH) : model.width),
  };
}

/** Only what `patch` names, taken from the model it was already applied to. */
export function patchedProperties(model: TextModel, patch: TextPatch, stacks: Stacks): Partial<TextProperties> {
  const all = properties(model, stacks);
  return {
    ...('format' in patch || 'order' in patch ? { font: all.font } : {}),
    ...('text' in patch || 'spans' in patch ? { text: all.text } : {}),
    ...('style' in patch ? { style: all.style } : {}),
    ...('layout' in patch ? { layout: all.layout } : {}),
    ...('flow' in patch && all.flow !== undefined ? { flow: all.flow } : {}),
    ...('width' in patch ? { constraints: all.constraints } : {}),
  };
}

export function attempt(errors: unknown[], work: () => void): void {
  try {
    work();
  } catch (error) {
    errors.push(error);
  }
}

/** Glyph's texts share one engine; a disposed stage leaves it at the next publication. */
export function publish(errors: unknown[]): void {
  attempt(errors, () => glyph.shape());
}
