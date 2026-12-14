// What every feature tour shows: the panel grid, the copy, and each text as data. Nothing here imports a renderer, so
// the four tours draw the same content and are held to the same checks.
import {
  span,
  txt,
  type Constraints,
  type FormattedText,
  type ParagraphLayout,
  type TextFlow,
  type TextFlowPoint,
  type TextStyle,
} from '@pmndrs/glyph';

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

/** The body of a panel the layout shows; throws for a panel it leaves out. */
export function panelBody(layout: TourLayout, id: PanelId): Rect {
  const panel = layout.panels.find((candidate) => candidate.id === id);
  if (panel === undefined) throw new Error(`The tour has no ${id} panel`);
  return panel.body;
}

/** Where a panel's title is drawn, relative to the panel. */
const TITLE = { x: PADDING, y: 14 } as const;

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
const REFLOW_ESSAY =
  'This paragraph is laid out again whenever its width changes. Words move between lines, the line count ' +
  'changes, and the renderer uploads only what the new layout needs.';
export const EDITING_TEXT = 'Edit this line: carets, words and selections come from the text.';
const FLOW_ESSAY = Array.from(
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

/** A spec's layout inputs as text options take them: an input the spec leaves out is absent, not `undefined`. */
export function specLayout(spec: TextSpec): { layout?: ParagraphLayout; constraints?: Constraints } {
  return {
    ...(spec.layout === undefined ? {} : { layout: spec.layout }),
    ...(spec.constraints === undefined ? {} : { constraints: spec.constraints }),
  };
}

/** Where a text's paragraph box starts on the page, in layout pixels from the top-left corner. */
export function specOrigin(layout: TourLayout, spec: Pick<TextSpec, 'panel' | 'x' | 'y'>): { x: number; y: number } {
  const body = panelBody(layout, spec.panel);
  return { x: body.x + spec.x, y: body.y + spec.y };
}

/** The texts that do not change and need no capability: each shown panel's title as `<panel>/title`, and its specs. */
export function plainSpecs(layout: TourLayout): readonly TextSpec[] {
  return layout.panels.flatMap((panel) => [
    row(
      'title',
      panel.id,
      panel.title,
      TITLE.y - BODY_TOP,
      { fontSize: 12, letterSpacing: 1.5, color: palette.dim },
      { x: TITLE.x - PADDING, layout: { wrap: 'none' } },
    ),
    ...specs.filter((spec) => spec.panel === panel.id),
  ]);
}

/** The faces a tour loads, by the font and the raster format a spec names. */
export type FontTable<Face> = { readonly [Font in FontKey]?: { readonly [Format in FormatKey]?: Face } };
/** The face a spec is drawn with; throws for a font and format the tour's assets do not bake together. */
export function pickFont<Face>(fonts: FontTable<Face>, spec: Pick<TextSpec, 'font' | 'format'>): Face {
  const face = fonts[spec.font]?.[spec.format];
  if (face === undefined) throw new Error(`The tour bakes no ${spec.format} face for ${spec.font}`);
  return face;
}

/** Width of the `live/reflow` paragraph: it narrows and widens once every eight seconds, widest at 0. */
export function reflowWidth(seconds: number): number {
  const narrow = 190;
  return Math.round(narrow + (BODY.width - narrow) * (0.5 + 0.5 * Math.cos((seconds * Math.PI) / 4)));
}
/** The `live/counter` text, which changes on every frame. */
export function counterText(seconds: number): string {
  return `Frame ${String(Math.round(seconds * 60)).padStart(5, '0')} · ${seconds.toFixed(2)} s`;
}

/** `editing/field` as it starts: the text the shared editor's caret and selection run over. */
export const fieldSpec: TextSpec = row(
  'field',
  'editing',
  EDITING_TEXT,
  0,
  { fontSize: 22 },
  {
    constraints: width(BODY.width),
  },
);

/** The two texts of the live panel at a time: a paragraph whose width changes and a counter whose string does. */
export function liveSpecs(seconds: number): { readonly reflow: TextSpec; readonly counter: TextSpec } {
  return {
    reflow: row(
      'reflow',
      'live',
      REFLOW_ESSAY,
      0,
      { fontSize: 14 },
      {
        format: 'slug',
        constraints: width(reflowWidth(seconds)),
      },
    ),
    counter: row(
      'counter',
      'live',
      counterText(seconds),
      180,
      { fontSize: 24, color: palette.amber },
      {
        format: 'bitmap',
        layout: { wrap: 'none' },
      },
    ),
  };
}

export const MOTION_LABELS = 48;
const MOTION_LABEL_WIDTH = 60;
const MOTION_LABEL_HEIGHT = 18;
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

/** A moving label at a time: `x` and `y` are its pose, and `angle` its turn in radians. */
export interface MotionSpec extends TextSpec {
  readonly angle: number;
}
/** Moving label `index` as `motion/<index>`, where `motionPose` puts it at `seconds`. */
export function motionSpec(index: number, seconds: number): MotionSpec {
  const { x, y, angle } = motionPose(index, seconds);
  return {
    ...row(
      String(index),
      'motion',
      `node ${String(index).padStart(2, '0')}`,
      y,
      { fontSize: 11 + (index % 4), color: [palette.ink, palette.amber, palette.green][index % 3]! },
      { x, format: (['msdf', 'slug', 'bitmap'] as const)[index % 3]!, layout: { wrap: 'none' } },
    ),
    angle,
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

/** `glyphInfo/wave`: the text whose glyphs the wave moves and colours. Its integration needs `glyphInfo`. */
export const waveSpec: TextSpec = row(
  'wave',
  'glyphInfo',
  'Wave by glyph',
  WAVE.y,
  { fontSize: WAVE.fontSize },
  {
    x: WAVE.x,
    layout: { wrap: 'none' },
  },
);

/** A run of a rich text: plain words, or words with the style their span adds to the paragraph's. */
export type Segment = string | { readonly text: string; readonly style: TextStyle };
/** A text cut into runs. `text` is the runs joined: the string its offsets and queries refer to. */
export interface SpanSpec extends TextSpec {
  readonly segments: readonly Segment[];
}
const spans = (spec: TextSpec, segments: readonly Segment[]): SpanSpec => ({
  ...spec,
  text: segments.map((segment) => (typeof segment === 'string' ? segment : segment.text)).join(''),
  segments,
});

/** The runs as one formatted text, for an integration whose texts take `txt` and `span`. */
export function formatSegments(segments: readonly Segment[]): FormattedText<never> {
  return segments.reduce<FormattedText<never>>(
    (text, segment) =>
      typeof segment === 'string' ? txt`${text}${segment}` : txt`${text}${span(segment.style)`${segment.text}`}`,
    txt``,
  );
}

/**
 * The rich panel. Spans change style inside one paragraph and decorations follow the text they belong to; a drop cap
 * is the paragraph's first letter at the size its span gives it, set beside the opening lines.
 */
export const richSpecs: { readonly body: SpanSpec; readonly cap: SpanSpec } = {
  body: spans(row('body', 'rich', '', 0, { fontSize: 15 }, { format: 'slug', constraints: width(BODY.width) }), [
    'Spans change ',
    { text: 'colour', style: { color: palette.amber } },
    ', ',
    { text: 'size', style: { fontSize: 24 } },
    ' and ',
    { text: 'spacing', style: { letterSpacing: 3, opacity: 0.55 } },
    ' inside one paragraph. A span can be ',
    { text: 'underlined', style: { color: palette.green, decoration: { underline: true } } },
    ' or ',
    { text: 'struck through', style: { color: palette.red, decoration: { lineThrough: true } } },
    '.',
  ]),
  cap: spans(
    row(
      'cap',
      'rich',
      '',
      112,
      { fontSize: 12.5 },
      {
        format: 'slug',
        layout: { dropCap: { lines: 3, marginInline: 4 } },
        constraints: width(BODY.width),
      },
    ),
    [
      { text: 'D', style: { fontSize: 46, color: palette.amber } },
      'rop caps come from the same paragraph: the first letter keeps the size and colour of its span, and the ' +
        'lines beside it are shortened to make room. Below the cap the lines return to the full width of the box.',
    ],
  ),
};

/** The disc `flow/body` runs around, relative to the paragraph. */
export const FLOW_DISC = { x: BODY.width / 2, y: BODY.height / 2, radius: 52 } as const;
const DISC_VERTICES = 32;

/** A text laid out through flow regions instead of its constraints. */
export interface FlowSpec extends TextSpec {
  readonly flow: TextFlow;
}
/** `flow/body`: one region the size of the panel body, with the disc cut out of it. */
export const flowSpec: FlowSpec = {
  ...row('body', 'flow', FLOW_ESSAY, 0, { fontSize: 11 }, { layout: { overflow: 'clip' } }),
  flow: {
    regions: [
      {
        key: 'body',
        shape: { kind: 'rectangle', bounds: [0, 0, BODY.width, BODY.height] },
        exclusions: [
          {
            key: 'disc',
            shape: {
              kind: 'polygon',
              vertices: Array.from({ length: DISC_VERTICES }, (_, index): TextFlowPoint => {
                const turn = (index / DISC_VERTICES) * Math.PI * 2;
                return [
                  FLOW_DISC.x + Math.cos(turn) * FLOW_DISC.radius,
                  FLOW_DISC.y + Math.sin(turn) * FLOW_DISC.radius,
                ];
              }),
            },
            wrapSide: 'both',
            marginInline: 4,
          },
        ],
      },
    ],
  },
};

/** Every text an integration with these panels creates: titles, plain specs, and the texts of the other panels. */
export function textCount(layout: TourLayout): number {
  const others: Partial<Record<PanelId, number>> = {
    editing: 1,
    live: 2,
    motion: MOTION_LABELS,
    glyphInfo: 1,
    rich: 2,
    flow: 1,
  };
  return layout.panels.reduce((total, panel) => total + (others[panel.id] ?? 0), plainSpecs(layout).length);
}
