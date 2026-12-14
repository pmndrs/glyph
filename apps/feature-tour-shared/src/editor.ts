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

/** The editing queries of a retained text, as every integration's text answers them. */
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

/**
 * An editable text whose string a framework's state owns: the queries go to the text mounted now, and `replace` to
 * the state, which renders the new string into that text.
 */
export function controlledText(mounted: () => EditableText, replace: EditableText['replace']): EditableText {
  return {
    caret: (position) => mounted().caret(position),
    hitTest: (point) => mounted().hitTest(point),
    move: (position, direction, unit, goalX) => mounted().move(position, direction, unit, goalX),
    boundary: (position, unit) => mounted().boundary(position, unit),
    rangeRects: (start, end) => mounted().rangeRects(start, end),
    replace,
  };
}

/** Width of the drawn caret. */
const CARET_WIDTH = 2;

/**
 * The rectangles an integration fills for the editor, moved to where the text's paragraph box starts: the selection,
 * then the caret as a bar centred on its stop. Read after the text is shaped.
 */
export function editorMarks(
  editor: Editor,
  origin: LayoutPoint,
): { readonly caret: LayoutBox; readonly selection: readonly LayoutBox[] } {
  const { caret, selection } = editor.geometry();
  return {
    caret: {
      x: origin.x + caret.x - CARET_WIDTH / 2,
      y: origin.y + caret.y,
      width: CARET_WIDTH,
      height: caret.height,
    },
    selection: selection.map((box) => ({ ...box, x: origin.x + box.x, y: origin.y + box.y })),
  };
}
