// What the Bombadil page tells the specification: plain JSON on `window.glyphBombadil.state`.
import type { ParagraphLayout, TextFlow, TextStyle } from '@pmndrs/glyph';
import type { Question } from './lines';

export type RendererName = 'three' | 'typegpu' | 'pixi3d';
export type Backend = 'webgpu' | 'webgl2';
export type Format = 'slug' | 'bitmap' | 'msdf';
export type FontOrder = 'latin' | 'arabic' | 'indic' | 'bengali' | 'cjk' | 'hangul';

export interface SpanModel {
  readonly start: number;
  readonly end: number;
  readonly style: TextStyle;
}

/** Everything a text is made of. Two texts made from equal models must look the same, whatever happened before. */
export interface TextModel {
  readonly id: number;
  readonly text: string;
  readonly spans: readonly SpanModel[];
  readonly format: Format;
  readonly order: FontOrder;
  readonly style: TextStyle;
  readonly layout: ParagraphLayout;
  readonly width: number | null;
  /** The regions the text runs through and what it runs around, or absent for a plain column. */
  readonly flow?: TextFlow;
  readonly x: number;
  readonly y: number;
}
export type TextPatch = Partial<Omit<TextModel, 'id'>>;

/** One concrete change. A log of these, split into frames, repeats a run without Bombadil and without the seed. */
export type Op =
  | { readonly op: 'add'; readonly model: TextModel }
  | { readonly op: 'remove'; readonly id: number }
  | {
      readonly op: 'replace';
      readonly id: number;
      readonly start: number;
      readonly end: number;
      readonly insert: string;
    }
  | { readonly op: 'set'; readonly id: number; readonly patch: TextPatch }
  | { readonly op: 'read'; readonly id: number }
  | { readonly op: 'select'; readonly id: number; readonly anchor: number; readonly focus: number }
  | { readonly op: 'clear' }
  /** Disposes the handle with all its texts, restores the first canvas size, and makes everything again. */
  | { readonly op: 'recreate' }
  | { readonly op: 'resize'; readonly width: number; readonly height: number }
  | { readonly op: 'scroll'; readonly y: number }
  | { readonly op: 'refuse'; readonly id: number; readonly input: RefusedInput }
  | { readonly op: 'layout-throws'; readonly id: number }
  | { readonly op: 'trap'; readonly after: number };
export type RefusedInput = 'font-size' | 'width' | 'max-lines' | 'inside-grapheme' | 'out-of-range';

export interface Activity {
  readonly wasmCalls: number;
  readonly uploads: number;
  readonly uploadBytes: number;
}
export interface Resources {
  readonly buffers: number;
  readonly bufferBytes: number;
  readonly textures: number;
  readonly textureBytes: number;
  readonly wasmBytes: number;
}

export interface PageState {
  readonly ready: boolean;
  /** The page itself could not go on. */
  readonly fatal: string | null;
  /** Frames asked for and frames finished; they are equal when the page is idle. */
  readonly requested: number;
  readonly finished: number;
  /** Unfixed faults of Glyph whose trigger this run avoids, and how often each came up. */
  readonly known: Readonly<Record<string, number>>;
  /** The formats this run draws with. */
  readonly formats: readonly Format[];
  /** Publications the flat engine drew instead of the retained one, or null when it was not asked to. */
  readonly flat: number | null;
  /**
   * What the comparison of two engines leaves out, because a known fault of today's one shows in it: texts drawn and
   * left out, once for each frame, by reason too; frames compared, those without some of their texts, and those without any text left.
   */
  readonly leftOut: {
    readonly compared: number;
    readonly drawn: number;
    readonly texts: number;
    /** Compared where Chromium ends the lines. */
    readonly byChromium: number;
    /** Different texts that were compared and whose line ends Chromium was asked for. */
    readonly asked: number;
    /** Those where it has others than today's engine: doubted by the suite, and not doubted, with the first few of these. */
    readonly doubted: number;
    readonly undoubted: number;
    /** Frames with a pixel that today's engine turns on or off too when its texts move by a thousandth of a pixel. */
    readonly unsteady: number;
    readonly undoubtedTexts: readonly string[];
    /** Such texts of the last frame, with a hard break where Chromium ends a line. */
    readonly latest: readonly TextModel[];
    readonly reasons: Readonly<Record<string, number>>;
    readonly frames: number;
    readonly empty: number;
  };
  /** 2 when the fresh copies are drawn by another engine than the scene. */
  readonly engines: 1 | 2;
  readonly ops: number;
  readonly texts: number;
  readonly layout: {
    readonly compared: number;
    /** The first difference that is not a position: glyphs, clusters, lines, fonts. */
    readonly structure: string | null;
    /** The largest difference of any position or size, in pixels, and where it is. */
    readonly delta: number;
    readonly where: string | null;
  };
  readonly pixels: {
    readonly checks: number;
    readonly lit: number;
    readonly different: number;
    readonly channel: number;
    readonly where: string | null;
    /** Compared frames that were not equal to the fresh one, and the largest difference of any of them. */
    readonly inexact: number;
    readonly largest: number;
  };
  readonly caret: { readonly checked: number; readonly problem: string | null };
  /** Texts with a missing glyph, and the first that a loaded font could have drawn. */
  readonly fonts: { readonly checked: number; readonly problem: string | null };
  /** White-space glyphs seen, and the first that is drawn or takes no room. */
  readonly spaces: { readonly checked: number; readonly problem: string | null };
  /** What `lines.ts` asked of single layouts, and the first broken answer to each question. */
  readonly lines: Readonly<Record<Question, { readonly checked: number; readonly problem: string | null }>>;
  readonly selection: {
    readonly id: number;
    readonly anchor: number;
    readonly focus: number;
    readonly units: number;
    readonly onBoundary: boolean;
  } | null;
  readonly errors: {
    readonly uncaught: readonly string[];
    readonly gpu: readonly string[];
    readonly unexpected: readonly string[];
  };
  readonly failures: { readonly provoked: number; readonly problem: string | null };
  readonly idle: Activity & { readonly checks: number };
  readonly released: {
    readonly checks: number;
    /** What the first release left, once every font and pipeline had been used, and what the latest one left. */
    readonly first: Resources | null;
    readonly latest: Resources | null;
  };
}

export interface BombadilPage {
  readonly state: PageState;
  readonly log: readonly (readonly Op[])[];
  /** Runs one named page action; its details come from the page's own seed. Resolves when its frame is checked. */
  act(name: string): Promise<void>;
  /** Applies logged frames, one after another. */
  replay(frames: readonly (readonly Op[])[]): Promise<PageState>;
  readonly actions: readonly string[];
}

declare global {
  interface Window {
    glyphBombadil: BombadilPage;
  }
}
