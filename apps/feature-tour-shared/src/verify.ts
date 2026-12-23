// The checks both feature tours pass: each panel's layout facts from the text's own queries, and the pixels the
// integration drew for it. An integration supplies its texts and one captured frame per requested time.
import type { GlyphLayoutInspection, LayoutBox, ParagraphLayoutSummary } from '@pmndrs/glyph';

import {
  BODY,
  COLUMN_GAP,
  EDITING_TEXT,
  FLOW_DISC,
  MOTION_LABELS,
  OVERFLOW_BOX,
  WAVE,
  counterText,
  motionPose,
  palette,
  reflowWidth,
  specs,
  type Panel,
  type PanelId,
  type Rect,
  type TextSpec,
  type TourLayout,
} from './content';
import type { EditableText, Editor } from './editor';

export interface TourText extends EditableText {
  measure(): ParagraphLayoutSummary;
  glyphs(): GlyphLayoutInspection;
}
/** A text and the canvas position of its paragraph box's top-left corner. */
export interface PlacedText {
  readonly text: TourText;
  readonly x: number;
  readonly y: number;
}
export interface TourUnderTest {
  readonly layout: TourLayout;
  /** The text registered under a key of `content.ts`; throws for a key the tour did not create. */
  text(key: string): PlacedText;
  /** The editor of `editing/field`. */
  readonly editor: Editor;
  /** The source string of `rich/body`, for a tour that shows the panel. */
  readonly richText?: string;
  /**
   * Sets every animation to `seconds`, shapes, draws one frame and returns it: opaque RGBA rows from the top, one
   * pixel per layout unit, `layout.width` by `layout.height`.
   */
  capture(seconds: number): Promise<Uint8Array>;
}

type Rgb = readonly [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as unknown as Rgb;
const PANEL_COLOR = rgb(palette.panel);
const CANVAS_COLOR = rgb(palette.canvas);
/** A channel this far from the panel colour is ink: above the blend of a 10% covered edge pixel of dim text. */
const INK = 24;

type Hue = 'red' | 'blue' | 'amber' | 'green';
const hues: Record<Hue, (r: number, g: number, b: number) => boolean> = {
  red: (r, g, b) => r > g + 70 && r > b + 70,
  blue: (r, g, b) => b > r + 70 && b > g + 50,
  amber: (r, g, b) => r > b + 100 && g > b + 60 && r > g + 20,
  green: (r, g, b) => g > r + 70 && g > b + 50,
};

class Frame {
  constructor(
    readonly pixels: Uint8Array,
    readonly width: number,
    readonly height: number,
  ) {
    if (pixels.length !== width * height * 4) {
      throw new Error(`capture returned ${String(pixels.length)} bytes for ${String(width)}x${String(height)}`);
    }
  }
  /** Calls `visit` for every pixel whose centre is inside the rectangle. */
  each(rect: Rect, visit: (r: number, g: number, b: number, x: number, y: number) => void): void {
    const left = Math.max(0, Math.ceil(rect.x - 0.5));
    const top = Math.max(0, Math.ceil(rect.y - 0.5));
    const right = Math.min(this.width, Math.ceil(rect.x + rect.width - 0.5));
    const bottom = Math.min(this.height, Math.ceil(rect.y + rect.height - 0.5));
    for (let y = top; y < bottom; y += 1) {
      for (let x = left; x < right; x += 1) {
        const at = (y * this.width + x) * 4;
        visit(this.pixels[at]!, this.pixels[at + 1]!, this.pixels[at + 2]!, x, y);
      }
    }
  }
  count(rect: Rect, test: (r: number, g: number, b: number) => boolean): number {
    let total = 0;
    this.each(rect, (r, g, b) => {
      if (test(r, g, b)) total += 1;
    });
    return total;
  }
  ink(rect: Rect): number {
    return this.count(rect, isInk);
  }
  /** Coverage summed over the rectangle: how far each pixel is from the panel colour, as a fraction of full ink. */
  mass(rect: Rect): number {
    let total = 0;
    this.each(rect, (r, g, b) => {
      total += distance(r, g, b, PANEL_COLOR) / 255;
    });
    return total;
  }
  /** The box of the ink pixels inside the rectangle, in pixel edges. */
  inkBox(rect: Rect): Rect | undefined {
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    this.each(rect, (r, g, b, x, y) => {
      if (!isInk(r, g, b)) return;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    });
    return left === Infinity ? undefined : { x: left, y: top, width: right - left, height: bottom - top };
  }
  differing(other: Frame, rect: Rect): number {
    let total = 0;
    this.each(rect, (r, g, b, x, y) => {
      const at = (y * this.width + x) * 4;
      if (
        Math.abs(r - other.pixels[at]!) > 8 ||
        Math.abs(g - other.pixels[at + 1]!) > 8 ||
        Math.abs(b - other.pixels[at + 2]!) > 8
      ) {
        total += 1;
      }
    });
    return total;
  }
}

function distance(r: number, g: number, b: number, from: Rgb): number {
  return Math.max(Math.abs(r - from[0]), Math.abs(g - from[1]), Math.abs(b - from[2]));
}
function isInk(r: number, g: number, b: number): boolean {
  return distance(r, g, b, PANEL_COLOR) > INK;
}
const near =
  (hex: string, tolerance = 28) =>
  (r: number, g: number, b: number): boolean =>
    distance(r, g, b, rgb(hex)) <= tolerance;
const grow = (rect: Rect, by: number): Rect => ({
  x: rect.x - by,
  y: rect.y - by,
  width: rect.width + by * 2,
  height: rect.height + by * 2,
});
const offset = (box: LayoutBox, placed: { x: number; y: number }): Rect => ({
  x: placed.x + box.x,
  y: placed.y + box.y,
  width: box.width,
  height: box.height,
});

function fail(where: string, message: string): never {
  throw new Error(`${where}: ${message}`);
}
function expect(condition: boolean, where: string, message: string): asserts condition {
  if (!condition) fail(where, message);
}

/**
 * Pixels a drawn edge may sit from the layout's ink edge: one for the antialiased edge pixel the ink threshold
 * drops or keeps, one for a glyph quad that starts between pixels.
 */
const EDGE = 2;
/** Clear space the content keeps around every text, so a search this far out finds only that text's ink. */
const SEARCH = 5;

/** Holds the drawn ink of a text to the ink box its layout reports, grown by what its style paints outside it. */
function expectInkAtLayout(frame: Frame, tour: TourUnderTest, key: string, style: TextSpec['style'] = {}): Rect {
  const placed = tour.text(key);
  const ink = placed.text.measure().inkBounds;
  if (ink === undefined) fail(key, 'the layout reports no ink');
  const outline = style.outline?.width ?? 0;
  const [shadowX, shadowY] = style.shadow?.offset ?? [0, 0];
  const expected: Rect = {
    x: placed.x + ink.x - outline + Math.min(0, shadowX),
    y: placed.y + ink.y - outline + Math.min(0, shadowY),
    width: ink.width + outline * 2 + Math.abs(shadowX),
    height: ink.height + outline * 2 + Math.abs(shadowY),
  };
  const drawn = frame.inkBox(grow(expected, SEARCH));
  if (drawn === undefined) fail(key, 'nothing was drawn where the layout places its ink');
  const edges: readonly (readonly [string, number, number])[] = [
    ['left', drawn.x, expected.x],
    ['top', drawn.y, expected.y],
    ['right', drawn.x + drawn.width, expected.x + expected.width],
    ['bottom', drawn.y + drawn.height, expected.y + expected.height],
  ];
  for (const [edge, actual, wanted] of edges) {
    expect(
      Math.abs(actual - wanted) <= EDGE,
      key,
      `drawn ${edge} edge ${actual.toFixed(1)} is not the layout's ${wanted.toFixed(1)} (within ${String(EDGE)} px)`,
    );
  }
  return expected;
}

type Check = (context: {
  readonly tour: TourUnderTest;
  readonly panel: Panel;
  readonly frame: Frame;
  capture(seconds: number): Promise<Frame>;
}) => void | Promise<void>;

const checks: Record<PanelId, Check> = {
  formats({ tour, frame }) {
    // The same glyphs at the same size cover the same area whichever format draws them.
    const mass = (['bitmap', 'msdf', 'slug'] as const).map((format) => {
      const key = `formats/${format}`;
      const placed = tour.text(key);
      return frame.mass(grow(offset(placed.text.measure().inkBounds!, placed), 2));
    });
    const spread = Math.max(...mass) / Math.min(...mass);
    expect(spread < 1.1, 'formats', `ink coverage differs ${spread.toFixed(3)}x between the raster formats`);
  },

  paragraph({ tour, frame }) {
    const placed = tour.text('paragraph/justify');
    const { lines, lineCount } = placed.text.measure();
    expect(lineCount >= 4, 'paragraph/justify', `expected a paragraph of several lines, got ${String(lineCount)}`);
    for (const line of lines) {
      const ink = line.inkBounds!;
      const drawn = frame.inkBox(grow(offset(ink, placed), 1));
      if (drawn === undefined) fail('paragraph/justify', `line ${String(line.index)} was not drawn`);
      const right = drawn.x + drawn.width - placed.x;
      if (line.index < lineCount - 1) {
        // A justified line's last glyph ends at the margin, less the glyph's own side bearing.
        expect(right > BODY.width - 4, 'paragraph/justify', `line ${String(line.index)} ends at ${right.toFixed(1)}`);
      } else {
        expect(right < BODY.width * 0.9, 'paragraph/justify', 'the last line was stretched to the margin');
      }
    }
    const center = tour.text('paragraph/center').text.measure().inkBounds!;
    expect(
      Math.abs(center.x + center.width / 2 - BODY.width / 2) < 1.5,
      'paragraph/center',
      `ink is centred on ${(center.x + center.width / 2).toFixed(1)}`,
    );
    const end = tour.text('paragraph/end').text.measure().inkBounds!;
    expect(end.x + end.width > BODY.width - 3, 'paragraph/end', 'ink does not reach the end margin');
  },

  columns({ tour, frame }) {
    const placed = tour.text('columns/body');
    const summary = placed.text.measure();
    const glyphs = placed.text.glyphs();
    expect(!summary.overflowed, 'columns/body', 'the copy does not fit its two columns');
    const gutter = { left: (BODY.width - COLUMN_GAP) / 2, right: (BODY.width + COLUMN_GAP) / 2 };
    let second = 0;
    for (let index = 0; index < glyphs.glyphCount; index += 1) {
      if (glyphs.glyphInkWidths[index]! === 0) continue;
      const left = glyphs.glyphInkX[index]!;
      const right = left + glyphs.glyphInkWidths[index]!;
      expect(right <= gutter.left + 0.5 || left >= gutter.right - 0.5, 'columns/body', 'a glyph is in the gutter');
      if (left >= gutter.right - 0.5) second += 1;
    }
    expect(second > 20, 'columns/body', `only ${String(second)} glyphs reached the second column`);
    const strip = { x: placed.x + gutter.left + 2, y: placed.y, width: COLUMN_GAP - 4, height: BODY.height };
    expect(frame.ink(strip) === 0, 'columns/body', 'ink was drawn in the gutter between the columns');
  },

  overflow({ tour, frame }) {
    const sequences: string[] = [];
    for (const name of ['ellipsis', 'clip'] as const) {
      const key = `overflow/${name}`;
      const placed = tour.text(key);
      const summary = placed.text.measure();
      expect(summary.overflowed, key, 'the paragraph does not report that text did not fit');
      expect(summary.contentHeight > OVERFLOW_BOX, key, 'contentHeight is not the height all of the text needs');
      const fits = Math.floor(OVERFLOW_BOX / summary.lines[0]!.lineHeight);
      expect(summary.lineCount === fits, key, `${String(summary.lineCount)} lines drawn, ${String(fits)} fit`);
      // Nothing is drawn past the box: the strip between it and the next paragraph stays empty.
      const below = { x: placed.x, y: placed.y + OVERFLOW_BOX + 1, width: BODY.width, height: 14 };
      expect(frame.ink(below) === 0, key, 'ink was drawn below the fixed-height box');
      sequences.push(placed.text.glyphs().glyphIds.join(','));
    }
    expect(sequences[0] !== sequences[1], 'overflow/ellipsis', 'draws the same glyphs as the clipped paragraph');
    const lines = tour.text('overflow/lines').text.measure();
    expect(lines.lineCount === 2 && lines.overflowed, 'overflow/lines', 'maxLines did not hold the text to two lines');
  },

  effects({ tour, frame }) {
    const region = (key: string): Rect => {
      const placed = tour.text(key);
      return grow(offset(placed.text.measure().inkBounds!, placed), SEARCH);
    };
    const outline = region('effects/outline');
    const shadow = region('effects/shadow');
    const opacity = region('effects/opacity');
    expect(frame.count(outline, hues.red) > 300, 'effects/outline', 'no outline colour around the glyphs');
    expect(frame.count(outline, near(palette.ink)) > 300, 'effects/outline', 'the outline covers the fill');
    expect(frame.count(shadow, hues.blue) > 150, 'effects/shadow', 'no shadow colour beside the glyphs');
    expect(frame.count(shadow, near(palette.ink)) > 300, 'effects/shadow', 'the shadow covers the fill');
    expect(frame.count(opacity, hues.red) + frame.count(opacity, hues.blue) === 0, 'effects/opacity', 'has an effect');
    // 40% of the ink colour over the panel: no pixel is brighter than the blend.
    const blend = rgb(palette.ink).map((channel, at) => channel * 0.4 + PANEL_COLOR[at]! * 0.6);
    let brightest = 0;
    frame.each(opacity, (r) => {
      brightest = Math.max(brightest, r);
    });
    expect(
      Math.abs(brightest - blend[0]!) < 24,
      'effects/opacity',
      `brightest red is ${String(brightest)}, the 40% blend is ${blend[0]!.toFixed(0)}`,
    );
    const spaced = tour.text('effects/spacing').text.glyphs();
    const spacing = specs.find((spec) => spec.key === 'effects/spacing')!.style.letterSpacing!;
    for (let index = 0; index + 1 < spaced.glyphCount; index += 1) {
      const step = spaced.x[index + 1]! - spaced.x[index]!;
      expect(
        Math.abs(step - spaced.glyphAdvances[index]! - spacing) < 0.01 || step > spacing,
        'effects/spacing',
        `glyph ${String(index)} advances ${step.toFixed(2)}`,
      );
    }
  },

  scripts({ tour }) {
    for (const name of ['arabic', 'devanagari', 'mixed']) {
      const summary = tour.text(`scripts/${name}`).text.measure();
      expect(summary.missingGlyphCount === 0, `scripts/${name}`, 'a character has no glyph in its font');
    }
    const arabic = tour.text('scripts/arabic').text;
    expect(
      arabic.glyphs().glyphBidiLevels.every((level) => level % 2 === 1),
      'scripts/arabic',
      'a glyph did not resolve right to left',
    );
    const ink = arabic.measure().inkBounds!;
    expect(ink.x + ink.width > BODY.width - 4, 'scripts/arabic', 'a right-to-left paragraph starts at the right');
    const levels = tour.text('scripts/mixed').text.glyphs().glyphBidiLevels;
    expect(
      levels.some((level) => level % 2 === 1) && levels.some((level) => level % 2 === 0),
      'scripts/mixed',
      'the line does not hold both directions',
    );
    // Visual order: a line's glyphs are stored left to right, through the right-to-left run.
    const mixed = tour.text('scripts/mixed').text.glyphs();
    for (let index = 0; index + 1 < mixed.glyphCount; index += 1) {
      expect(mixed.x[index + 1]! >= mixed.x[index]! - 0.01, 'scripts/mixed', 'glyphs are not in visual order');
    }
  },

  async editing({ tour, capture }) {
    const key = 'editing/field';
    const placed = tour.text(key);
    const { editor } = tour;
    const caretRect = (): Rect => offset(editor.geometry().caret, placed);
    const caretDrawn = (frame: Frame): number => frame.count(grow(caretRect(), 2), near(palette.caret));

    let frame = await capture(0);
    expect(editor.focus.offset === 0, key, 'the editor does not start at the beginning');
    expect(caretDrawn(frame) > 8, key, 'the caret is not drawn at the start of the text');

    // Forward by a word, then select the word under the caret.
    const start = caretRect().x;
    editor.move('forward', 'word');
    editor.move('forward', 'grapheme');
    expect(caretRect().x > start, key, 'the caret did not move forward');
    editor.select('word');
    const word = EDITING_TEXT.slice(editor.selection.start, editor.selection.end);
    expect(word === 'this', key, `the second word selected as "${word}"`);
    frame = await capture(0);
    const rects = editor.geometry().selection;
    expect(rects.length === 1, key, `one word on one line is ${String(rects.length)} rectangles`);
    const highlight = offset(rects[0]!, placed);
    const filled = frame.count(highlight, near(palette.selection)) + frame.count(highlight, isInk);
    expect(filled > highlight.width * highlight.height * 0.9, key, 'the selection rectangle is not filled');
    expect(frame.count(highlight, near(palette.selection)) > 100, key, 'the selection colour is not drawn');

    // Typing replaces the selection, and the paragraph is laid out again.
    const before = placed.text.glyphs().glyphCount;
    editor.insert('every');
    frame = await capture(0);
    expect(placed.text.glyphs().glyphCount === before + 1, key, 'replacing "this" with "every" adds one glyph');
    expect(editor.focus.offset === editor.selection.end, key, 'the caret is not after the inserted text');
    expect(caretDrawn(frame) > 8, key, 'the caret is not drawn after the inserted text');
    const center = editor.geometry().caret;
    const hit = placed.text.hitTest({ x: center.x, y: center.y + center.height / 2 });
    expect(hit.offset === editor.focus.offset, key, 'hit testing the caret does not return its offset');

    // Down a line keeps the column; backspace removes one grapheme.
    const column = editor.geometry().caret;
    editor.move('down', 'line');
    const lower = editor.geometry().caret;
    expect(lower.y > column.y, key, 'moving down a line did not change the line');
    expect(Math.abs(lower.x - column.x) < 12, key, 'moving down a line did not keep the column');
    const length = placed.text.glyphs().glyphCount;
    editor.deleteBackward();
    await capture(0);
    expect(placed.text.glyphs().glyphCount === length - 1, key, 'backspace did not remove one glyph');
  },

  async live({ tour, capture, panel }) {
    const key = 'live/reflow';
    const placed = tour.text(key);
    const wide = await capture(0);
    const wideLines = placed.text.measure().lineCount;
    expectInkAtLayout(wide, tour, key);
    const counter = tour.text('live/counter').text.glyphs().glyphIds.join(',');
    const narrow = await capture(4);
    const summary = placed.text.measure();
    expect(reflowWidth(4) < reflowWidth(0), key, 'the content does not narrow the paragraph');
    expect(summary.lineCount > wideLines, key, 'a narrower paragraph did not take more lines');
    expect(summary.inkBounds!.x + summary.inkBounds!.width <= reflowWidth(4) + 1, key, 'ink passes the new width');
    expectInkAtLayout(narrow, tour, key);
    expect(tour.text('live/counter').text.glyphs().glyphIds.join(',') !== counter, key, 'the counter did not change');
    expect(counterText(0) !== counterText(4), key, 'the content does not change the counter');
    expect(wide.differing(narrow, panel) > 500, key, 'the frames of two widths are the same');
  },

  async motion({ tour, capture, panel }) {
    const frames = [await capture(0), await capture(1)];
    for (let index = 0; index < MOTION_LABELS; index += 1) {
      const key = `motion/${String(index)}`;
      expect(tour.text(key).text.glyphs().glyphCount === 7, key, 'a moved label was shaped again as other text');
    }
    for (const [at, seconds] of [0, 1].entries()) {
      // Every label draws near its pose: a turned label swings at most its own width around its corner.
      for (let index = 0; index < MOTION_LABELS; index += 1) {
        const pose = motionPose(index, seconds);
        const around = { x: panel.body.x + pose.x - 24, y: panel.body.y + pose.y - 24, width: 108, height: 66 };
        expect(frames[at]!.ink(around) > 20, `motion/${String(index)}`, `not drawn at ${String(seconds)} s`);
      }
    }
    expect(frames[0]!.differing(frames[1]!, panel) > 2000, 'motion', 'the labels did not move between frames');
  },

  async glyphInfo({ tour, capture, panel }) {
    const key = 'glyphInfo/wave';
    const placed = tour.text(key);
    const first = await capture(0);
    const ink = placed.text.measure().inkBounds!;
    const drawn = first.inkBox(panel.body);
    if (drawn === undefined) fail(key, 'nothing was drawn');
    // Thirteen glyphs 0.7 rad apart span more than a full turn, so some ride near each extreme of the wave.
    expect(
      drawn.height > ink.height + WAVE.amplitude,
      key,
      `drawn ${String(drawn.height)} px tall: the glyphs did not move apart from a ${ink.height.toFixed(0)} px line`,
    );
    expect(Math.abs(drawn.x - (placed.x + ink.x)) <= EDGE, key, 'the wave moved the glyphs sideways');
    expect(first.count(panel.body, hues.amber) > 80, key, 'no glyph took the first colour');
    expect(first.count(panel.body, hues.blue) > 80, key, 'no glyph took the second colour');
    const later = await capture(0.5);
    expect(first.differing(later, panel.body) > 500, key, 'the wave did not move with time');
    expect(placed.text.glyphs().glyphCount === 13, key, 'the effect changed the layout');
  },

  rich({ tour, frame }) {
    const key = 'rich/body';
    const placed = tour.text(key);
    const summary = placed.text.measure();
    expect(summary.missingGlyphCount === 0, key, 'a span has no glyph in its font');
    expectInkAtLayout(frame, tour, key);
    const region = grow(offset(summary.inkBounds!, placed), SEARCH);
    for (const hue of ['amber', 'green', 'red'] as const) {
      expect(frame.count(region, hues[hue]) > 40, key, `no ${hue} span was drawn`);
    }
    const sizes = new Set(placed.text.glyphs().glyphFontSizes);
    expect(sizes.size >= 2, key, 'every span has the same size');
    // A decoration is one solid run of pixels as wide as the text it decorates.
    for (const [word, hue] of [
      ['underlined', 'green'],
      ['struck through', 'red'],
    ] as const) {
      const text = tour.richText;
      if (text === undefined) fail(key, 'the tour does not expose richText');
      const start = text.indexOf(word);
      const rects = placed.text.rangeRects(start, start + word.length);
      expect(rects.length === 1, key, `"${word}" is on ${String(rects.length)} lines`);
      const box = offset(rects[0]!, placed);
      let longest = 0;
      for (let y = Math.floor(box.y); y < box.y + box.height + 4; y += 1) {
        let run = 0;
        frame.each({ x: box.x, y, width: box.width, height: 1 }, (r, g, b) => {
          run = hues[hue](r, g, b) ? run + 1 : 0;
          longest = Math.max(longest, run);
        });
      }
      expect(longest > box.width * 0.9, key, `"${word}" has no line as wide as its text (${String(longest)} px)`);
    }
  },

  flow({ tour, frame }) {
    const key = 'flow/body';
    const placed = tour.text(key);
    const summary = placed.text.measure();
    expect(summary.lineCount > 8, key, 'the copy did not fill the region');
    // No ink inside the disc: the square inscribed in it, less the margin of an antialiased edge.
    const half = FLOW_DISC.radius * Math.SQRT1_2 - 2;
    const inside = {
      x: placed.x + FLOW_DISC.x - half,
      y: placed.y + FLOW_DISC.y - half,
      width: half * 2,
      height: half * 2,
    };
    expect(frame.ink(inside) === 0, key, 'text was drawn inside the shape it flows around');
    const band = { y: placed.y + FLOW_DISC.y - 20, height: 40 };
    const left = { ...band, x: placed.x, width: FLOW_DISC.x - FLOW_DISC.radius };
    const right = { ...band, x: placed.x + FLOW_DISC.x + FLOW_DISC.radius, width: FLOW_DISC.x - FLOW_DISC.radius };
    expect(frame.ink(left) > 100 && frame.ink(right) > 100, key, 'lines do not continue on both sides of the shape');
  },
};

export interface TourReport {
  readonly panels: readonly PanelId[];
  readonly texts: number;
}

/** Runs every check of the panels the tour shows. Throws an `Error` naming the first text or panel that fails. */
export async function verifyTour(tour: TourUnderTest): Promise<TourReport> {
  const { layout } = tour;
  const capture = async (seconds: number): Promise<Frame> =>
    new Frame(await tour.capture(seconds), layout.width, layout.height);
  const frame = await capture(0);

  // The same time drawn twice is the same frame: nothing animates on its own clock. One step of a channel is blending
  // that rounds differently, as PixiJS on WebGL2 does in one pixel of its first frames.
  const again = await capture(0);
  expect(
    frame.pixels.every((value, at) => Math.abs(value - (again.pixels[at] ?? Number.NaN)) <= 1),
    'tour',
    'two frames of one time differ',
  );

  // Nothing is drawn outside the panels.
  const inPanel = (x: number, y: number): boolean =>
    layout.panels.some(
      (panel) => x >= panel.x && x < panel.x + panel.width && y >= panel.y && y < panel.y + panel.height,
    );
  let stray = 0;
  frame.each({ x: 0, y: 0, width: layout.width, height: layout.height }, (r, g, b, x, y) => {
    if (!inPanel(x, y) && distance(r, g, b, CANVAS_COLOR) > 8) stray += 1;
  });
  expect(stray === 0, 'tour', `${String(stray)} pixels were drawn outside the panels`);

  // Every plain text is drawn where its layout says its ink is.
  let texts = 0;
  const shown = new Set(layout.panels.map((panel) => panel.id));
  for (const spec of specs) {
    if (!shown.has(spec.panel)) continue;
    expectInkAtLayout(frame, tour, spec.key, spec.style);
    texts += 1;
  }
  for (const panel of layout.panels) {
    const title = frame.ink({ x: panel.x, y: panel.y, width: panel.width, height: panel.body.y - panel.y });
    expect(title > 40, panel.id, 'the panel title was not drawn');
    await checks[panel.id]({ tour, panel, frame, capture });
  }
  return { panels: layout.panels.map((panel) => panel.id), texts };
}
