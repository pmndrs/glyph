// Pointer and keyboard input for the editing panel. It reads only DOM events and the shared editor, so every tour's
// canvas is wired by the same code.
import type { Rect } from './content';
import type { Editor } from './editor';

/** How far outside the field a press still places the caret. */
const SLOP = 8;
const ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const;

/**
 * Drives the editor from a focusable element that shows the tour `layoutWidth` units wide: a press inside `field`
 * (in layout units) places the caret, Shift extends, a double click selects a word, arrows move by grapheme or, with
 * Alt or Ctrl, by word, and typing replaces the selection. Listeners are removed when `signal` aborts.
 */
export function bindEditorInput(
  target: HTMLElement,
  editor: Editor,
  field: Rect,
  layoutWidth: number,
  signal: AbortSignal,
): void {
  target.addEventListener(
    'pointerdown',
    (event) => {
      const bounds = target.getBoundingClientRect();
      const scale = layoutWidth / bounds.width;
      const x = (event.clientX - bounds.left) * scale - field.x;
      const y = (event.clientY - bounds.top) * scale - field.y;
      if (x < -SLOP || y < -SLOP || x > field.width + SLOP || y > field.height + SLOP) return;
      editor.pointTo({ x, y }, event.shiftKey);
    },
    { signal },
  );
  target.addEventListener('dblclick', () => editor.select('word'), { signal });
  target.addEventListener(
    'keydown',
    (event) => {
      const unit = event.altKey || event.ctrlKey ? 'word' : 'grapheme';
      if (event.key in ARROWS) {
        const direction = ARROWS[event.key as keyof typeof ARROWS];
        editor.move(direction, direction === 'up' || direction === 'down' ? 'line' : unit, event.shiftKey);
      } else if (event.key === 'Backspace') editor.deleteBackward();
      else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) editor.insert(event.key);
      else return;
      event.preventDefault();
    },
    { signal },
  );
}
