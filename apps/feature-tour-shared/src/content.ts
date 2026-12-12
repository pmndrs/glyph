// What both feature tours show: the panel grid, the copy, and every text that is plain data. Nothing here imports a
// renderer, so the PixiJS 3D tour and the TypeGPU tour draw the same content and are held to the same checks.
import type { Constraints, ParagraphLayout, TextStyle } from '@pmndrs/glyph';

export type FontKey = 'sans' | 'arabic' | 'devanagari';
export type FormatKey = 'bitmap' | 'msdf' | 'slug';
/** What an integration must offer for a panel to be part of its tour. */
export type Capability = 'spans' | 'decorations' | 'flow';
export type PanelId =
  | 'formats'
  | 'paragraph'
  | 'columns'
  | 'overflow'
  | 'effects'
  | 'scripts'
  | 'editing'
  | 'live'
  | 'motion'
  | 'glyphInfo'
  | 'rich'
  | 'flow';

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
export interface Panel extends Rect {
  readonly id: PanelId;
  readonly title: string;
  /** Where the panel's texts are placed: the panel inside its padding and below its title. */
  readonly body: Rect;
}
export interface TourLayout {
  readonly width: number;
  readonly height: number;
  readonly panels: readonly Panel[];
}

/** sRGB colours. The checks tell them apart by their dominant channel, so each role keeps a distinct one. */
export const palette = {
  canvas: '#0d101b',
  panel: '#171b2d',
  ink: '#f2f4ff',
  dim: '#8088a8',
  amber: '#ffb000',
  red: '#ff2244',
  blue: '#2a5cff',
  green: '#20e070',
  selection: '#3a2a8c',
  caret: '#20e070',
} as const;

const COLUMNS = 3;
const GAP = 12;
const PANEL_WIDTH = 384;
const PANEL_HEIGHT = 280;
const PADDING = 16;
const BODY_TOP = 44;
/** Width and height of every panel's body. */
export const BODY = { width: PANEL_WIDTH - PADDING * 2, height: PANEL_HEIGHT - BODY_TOP - PADDING } as const;

const PANELS: readonly { id: PanelId; title: string; needs?: readonly Capability[] }[] = [
  { id: 'formats', title: 'RASTER FORMATS' },
  { id: 'paragraph', title: 'JUSTIFY AND ALIGN' },
  { id: 'columns', title: 'COLUMNS' },
  { id: 'overflow', title: 'OVERFLOW' },
  { id: 'effects', title: 'OUTLINE, SHADOW, OPACITY' },
  { id: 'scripts', title: 'SCRIPTS AND DIRECTION' },
  { id: 'editing', title: 'CARET AND SELECTION' },
  { id: 'live', title: 'LIVE REFLOW' },
  { id: 'motion', title: 'MOVING LABELS' },
  { id: 'glyphInfo', title: 'PER-GLYPH SHADER' },
  { id: 'rich', title: 'RICH SPANS AND DROP CAP', needs: ['spans', 'decorations'] },
  { id: 'flow', title: 'FLOW AROUND A SHAPE', needs: ['flow'] },
];

/** The grid of the panels an integration can show, three across, in the order above. */
export function layoutTour(capabilities: readonly Capability[]): TourLayout {
  const shown = PANELS.filter((panel) => (panel.needs ?? []).every((need) => capabilities.includes(need)));
  const panels = shown.map(({ id, title }, index): Panel => {
    const x = GAP + (index % COLUMNS) * (PANEL_WIDTH + GAP);
    const y = GAP + Math.floor(index / COLUMNS) * (PANEL_HEIGHT + GAP);
    return {
      id,
      title,
      x,
      y,
      width: PANEL_WIDTH,
      height: PANEL_HEIGHT,
      body: { x: x + PADDING, y: y + BODY_TOP, ...BODY },
    };
  });
  return {
    width: GAP + COLUMNS * (PANEL_WIDTH + GAP),
    height: GAP + Math.ceil(shown.length / COLUMNS) * (PANEL_HEIGHT + GAP),
    panels,
  };
}

/** Where a panel's title is drawn, relative to the panel. */
export const TITLE = {
  x: PADDING,
  y: 14,
  style: { fontSize: 12, letterSpacing: 1.5, color: palette.dim },
} as const;

/** A style every integration draws: decorations are left to the panels of the integrations that have them. */
export type PlainStyle = Omit<TextStyle, 'decoration'>;

/** One text that is the same call in every integration. `x` and `y` are relative to its panel's body. */
export interface TextSpec {
  readonly key: string;
  readonly panel: PanelId;
  readonly font: FontKey;
  readonly format: FormatKey;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly style: PlainStyle;
  readonly layout?: ParagraphLayout;
  readonly constraints?: Constraints;
}

const SPECIMEN = 'Sphinx of quartz';
const ESSAY =
  'Glyph shapes, breaks and positions a paragraph once, and every renderer draws the same glyph records. ' +
  'A justified paragraph stretches the spaces of each full line until both margins are straight, and leaves ' +
  'the last line at its natural width.';
const COLUMN_ESSAY =
  'Long copy reads better in short lines, so a paragraph can flow through columns inside one box. ' +
  'The first column fills to the bottom of the box before the second begins, without balancing the two. ' +
  'Both columns are one paragraph of one text: selection, carets and measurement run across the column ' +
  'break as they do across any other line break, and an edit in the first column moves words into the second.';
const OVERFLOW_ESSAY =
  'A box with a fixed height shows the lines that fit. The rest of this sentence exists only to be longer ' +
  'than the box, so that the last line that fits has to end early, in an ellipsis or at a clean edge, ' +
  'depending on the mode the paragraph asked for.';
export const REFLOW_ESSAY =
  'This paragraph is laid out again whenever its width changes. Words move between lines, the line count ' +
  'changes, and the renderer uploads only what the new layout needs.';
export const EDITING_TEXT = 'Edit this line: carets, words and selections come from the text.';
export const WAVE_TEXT = 'Wave by glyph';
export const FLOW_ESSAY = Array.from(
  { length: 6 },
  () =>
    'Text can flow through any region and around any shape inside it. Each line is cut where it meets the ' +
    'exclusion and continues on the other side. ',
).join('');

/** Inline space between the two columns of `columns/body`. */
export const COLUMN_GAP = 24;
/** Height of the `overflow/ellipsis` and `overflow/clip` boxes. */
export const OVERFLOW_BOX = 56;

const width = (size: number): Constraints => ({ width: { mode: 'exact', size } });
const row = (
  key: string,
  panel: PanelId,
  text: string,
  y: number,
  style: PlainStyle,
  rest: Partial<Pick<TextSpec, 'font' | 'format' | 'x' | 'layout' | 'constraints'>> = {},
): TextSpec => ({
  key: `${panel}/${key}`,
  panel,
  text,
  y,
  x: rest.x ?? 0,
  font: rest.font ?? 'sans',
  format: rest.format ?? 'msdf',
  style: { color: palette.ink, ...style },
  ...(rest.layout === undefined ? {} : { layout: rest.layout }),
  ...(rest.constraints === undefined ? {} : { constraints: rest.constraints }),
});
const note = (key: string, panel: PanelId, text: string, y: number): TextSpec =>
  row(key, panel, text, y, { fontSize: 11, color: palette.dim }, { layout: { wrap: 'none' } });

export const specs: readonly TextSpec[] = [
  // The same words at the same size through each raster format.
  note('bitmap-note', 'formats', 'bitmap: a baked 32 px strike, drawn 1:1', 0),
  row('bitmap', 'formats', SPECIMEN, 16, { fontSize: 32 }, { format: 'bitmap', layout: { wrap: 'none' } }),
  note('msdf-note', 'formats', 'msdf: a distance field, sharp at any size', 74),
  row('msdf', 'formats', SPECIMEN, 90, { fontSize: 32 }, { format: 'msdf', layout: { wrap: 'none' } }),
  note('slug-note', 'formats', 'slug: the outline curves, evaluated per pixel', 148),
  row('slug', 'formats', SPECIMEN, 164, { fontSize: 32 }, { format: 'slug', layout: { wrap: 'none' } }),

  row(
    'justify',
    'paragraph',
    ESSAY,
    0,
    { fontSize: 14 },
    { layout: { align: 'justify' }, constraints: width(BODY.width) },
  ),
  row(
    'center',
    'paragraph',
    'Centred between the margins',
    150,
    { fontSize: 16, color: palette.amber },
    { layout: { align: 'center' }, constraints: width(BODY.width) },
  ),
  row(
    'end',
    'paragraph',
    'Set against the end margin',
    184,
    { fontSize: 16, color: palette.green },
    { layout: { align: 'end' }, constraints: width(BODY.width) },
  ),

  row(
    'body',
    'columns',
    COLUMN_ESSAY,
    0,
    { fontSize: 12.5 },
    {
      layout: { columns: { count: 2, gap: COLUMN_GAP } },
      constraints: { width: { mode: 'exact', size: BODY.width }, height: { mode: 'exact', size: BODY.height } },
    },
  ),

  row(
    'ellipsis',
    'overflow',
    OVERFLOW_ESSAY,
    0,
    { fontSize: 14 },
    {
      layout: { overflow: 'ellipsis' },
      constraints: { width: { mode: 'exact', size: BODY.width }, height: { mode: 'exact', size: OVERFLOW_BOX } },
    },
  ),
  row(
    'clip',
    'overflow',
    OVERFLOW_ESSAY,
    80,
    { fontSize: 14, color: palette.amber },
    {
      layout: { overflow: 'clip' },
      constraints: { width: { mode: 'exact', size: BODY.width }, height: { mode: 'exact', size: OVERFLOW_BOX } },
    },
  ),
  row(
    'lines',
    'overflow',
    OVERFLOW_ESSAY,
    160,
    { fontSize: 14, color: palette.green },
    { layout: { maxLines: 2, overflow: 'ellipsis' }, constraints: width(BODY.width) },
  ),

  row(
    'outline',
    'effects',
    'Outline',
    0,
    { fontSize: 36, outline: { color: palette.red, width: 2 } },
    { layout: { wrap: 'none' }, x: 4 },
  ),
  row(
    'shadow',
    'effects',
    'Shadow',
    56,
    { fontSize: 36, shadow: { color: palette.blue, offset: [3, 3] } },
    { layout: { wrap: 'none' }, x: 4 },
  ),
  row('opacity', 'effects', 'Opacity 40%', 112, { fontSize: 36, opacity: 0.4 }, { layout: { wrap: 'none' }, x: 4 }),
  row('spacing', 'effects', 'SPACED', 170, { fontSize: 28, letterSpacing: 14 }, { layout: { wrap: 'none' }, x: 4 }),

  // Arabic resolves right to left, so its start margin is the right one.
  row(
    'arabic',
    'scripts',
    'السلام عليكم ورحمة الله',
    0,
    { fontSize: 26, language: 'ar' },
    { font: 'arabic', format: 'slug', constraints: width(BODY.width) },
  ),
  row(
    'devanagari',
    'scripts',
    'नमस्ते दुनिया, हिन्दी क्षत्रिय',
    76,
    { fontSize: 24, language: 'hi' },
    { font: 'devanagari', format: 'slug', layout: { wrap: 'none' } },
  ),
  row(
    'mixed',
    'scripts',
    'Glyph يدعم العربية and Latin',
    148,
    { fontSize: 22 },
    { font: 'arabic', format: 'slug', layout: { wrap: 'none' } },
  ),
];

/** Width of the `live/reflow` paragraph: it narrows and widens once every eight seconds, widest at 0. */
export function reflowWidth(seconds: number): number {
  const narrow = 190;
  return Math.round(narrow + (BODY.width - narrow) * (0.5 + 0.5 * Math.cos((seconds * Math.PI) / 4)));
}
/** The `live/counter` text, which changes on every frame. */
export function counterText(seconds: number): string {
  return `Frame ${String(Math.round(seconds * 60)).padStart(5, '0')} · ${seconds.toFixed(2)} s`;
}

export const MOTION_LABELS = 48;
const MOTION_LABEL_WIDTH = 60;
const MOTION_LABEL_HEIGHT = 18;
export function motionLabel(index: number): { text: string; format: FormatKey; style: PlainStyle } {
  return {
    text: `node ${String(index).padStart(2, '0')}`,
    format: (['msdf', 'slug', 'bitmap'] as const)[index % 3]!,
    style: { fontSize: 11 + (index % 4), color: [palette.ink, palette.amber, palette.green][index % 3]! },
  };
}
/** Top-left corner of a moving label, relative to the panel body, and its turn in radians. Stays inside the body. */
export function motionPose(index: number, seconds: number): { x: number; y: number; angle: number } {
  const phase = (index / MOTION_LABELS) * Math.PI * 2;
  const ring = 0.35 + 0.65 * ((index % 6) / 5);
  const turn = phase + seconds * (0.4 + (index % 5) * 0.12);
  const spanX = (BODY.width - MOTION_LABEL_WIDTH) / 2;
  const spanY = (BODY.height - MOTION_LABEL_HEIGHT) / 2;
  return {
    x: spanX + Math.cos(turn) * spanX * ring,
    y: spanY + Math.sin(turn) * spanY * ring,
    angle: Math.sin(turn) * 0.35,
  };
}

/** The per-glyph effect of `glyphInfo/wave`: glyph `index` rides a sine and blends between two colours. */
export const WAVE = {
  x: 20,
  y: 70,
  fontSize: 44,
  amplitude: 20,
  speed: 3,
  phase: 0.7,
  from: palette.amber,
  to: palette.blue,
} as const;

/** The disc `flow/body` runs around, relative to the paragraph. */
export const FLOW_DISC = { x: BODY.width / 2, y: BODY.height / 2, radius: 52 } as const;
