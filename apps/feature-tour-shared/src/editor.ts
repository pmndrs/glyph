// A caret and a selection over one text, built only from the text's own queries. Every integration's retained text
// answers the same queries, so this editor is the same code for each of them.
import type {
  LayoutBox,
  LayoutPoint,
  TextCaret,
  TextDirection,
  TextMovement,
  TextPosition,
  TextRange,
  TextUnit,
} from '@pmndrs/glyph';

/** The editing queries of a retained text, as PixiJS 3D and TypeGPU texts both answer them. */
export interface EditableText {
  caret(position: TextPosition): TextCaret;
  hitTest(point: LayoutPoint): TextPosition;
  move(position: TextPosition, direction: TextDirection, unit: TextUnit, goalX?: number): TextMovement;
  boundary(position: TextPosition, unit: TextUnit): TextRange;
  rangeRects(start: number, end: number): readonly LayoutBox[];
  replace(start: number, end: number, insert: string): void;
}

export interface Editor {
  /** The caret: the end of the selection that moves. */
  readonly focus: TextPosition;
  /** The end of the selection that stays; equal to `focus` when nothing is selected. */
  readonly anchor: TextPosition;
  readonly selection: TextRange;
  /** Moves the caret; `extend` keeps the anchor, so the range between them is selected. */
  move(direction: TextDirection, unit: TextUnit, extend?: boolean): void;
  /** Puts the caret at the stop nearest a point in the text's own coordinates. */
  pointTo(point: LayoutPoint, extend?: boolean): void;
  /** Selects the word, sentence or line under the caret. */
  select(unit: TextUnit): void;
  /** Replaces the selection, or inserts at the caret. Shape before reading the caret again. */
  insert(text: string): void;
  /** Deletes the selection, or the grapheme before the caret. */
  deleteBackward(): void;
  /** Where to draw the caret and the selection, in the text's own coordinates. Read after `glyph.shape()`. */
  geometry(): { readonly caret: LayoutBox; readonly selection: readonly LayoutBox[] };
}

export function createEditor(text: EditableText, start = 0): Editor {
  let anchor: TextPosition = { offset: start, affinity: 'downstream' };
  let focus = anchor;
  // The column an up or down move aims for, kept while the caret only moves vertically.
  let goalX: number | undefined;

  const selection = (): TextRange => ({
    start: Math.min(anchor.offset, focus.offset),
    end: Math.max(anchor.offset, focus.offset),
  });
  const place = (position: TextPosition, extend: boolean): void => {
    focus = position;
    if (!extend) anchor = position;
  };

  return {
    get focus() {
      return focus;
    },
    get anchor() {
      return anchor;
    },
    get selection() {
      return selection();
    },
    move(direction, unit, extend = false) {
      const vertical = direction === 'up' || direction === 'down';
      const moved = text.move(focus, direction, unit, vertical ? goalX : undefined);
      goalX = vertical ? moved.goalX : undefined;
      place(moved.position, extend);
    },
    pointTo(point, extend = false) {
      goalX = undefined;
      place(text.hitTest(point), extend);
    },
    select(unit) {
      goalX = undefined;
      const range = text.boundary(focus, unit);
      anchor = { offset: range.start, affinity: 'downstream' };
      focus = { offset: range.end, affinity: 'upstream' };
    },
    insert(inserted) {
      const range = selection();
      text.replace(range.start, range.end, inserted);
      goalX = undefined;
      place({ offset: range.start + inserted.length, affinity: 'upstream' }, false);
    },
    deleteBackward() {
      let range = selection();
      if (range.start === range.end) {
        const before = text.move(focus, 'backward', 'grapheme').position.offset;
        range = { start: before, end: focus.offset };
      }
      text.replace(range.start, range.end, '');
      goalX = undefined;
      place({ offset: range.start, affinity: 'downstream' }, false);
    },
    geometry() {
      const range = selection();
      return {
        caret: text.caret(focus).rect,
        selection: range.start === range.end ? [] : text.rangeRects(range.start, range.end),
      };
    },
  };
}
