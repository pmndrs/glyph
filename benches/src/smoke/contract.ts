/** What `benchmark:smoke` and the application it builds exchange through `window.smoke`. */
/** The text the app shows: as mounted, after a same-length edit, after a longer one. */
export type Step = 0 | 1 | 2;

export interface SmokeRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SmokeRow {
  readonly id: string;
  readonly text: string;
  /** The measured ink box in screenshot pixels. */
  readonly box: SmokeRect;
  readonly width: number;
  readonly glyphIds: readonly number[];
  /** The source offset of each glyph. */
  readonly clusters: readonly number[];
  /** Pen positions of the first and last source cluster, to read the run's direction. */
  readonly firstX: number;
  readonly lastX: number;
}

export interface SmokeState {
  readonly backend: { readonly name: 'webgpu' | 'webgl2'; readonly adapter: string };
  readonly rows: readonly SmokeRow[];
}

export interface SmokeInk {
  /** Lit pixels outside every row's padded box. */
  readonly outside: number;
  readonly rows: readonly {
    /** Fraction of the box that is lit. */
    readonly coverage: number;
    /** Distance from each box edge to the nearest lit pixel: left, top, right, bottom. */
    readonly gaps: readonly number[];
    readonly mask: readonly number[];
  }[];
}

export interface SmokeDriver {
  state(expected: Step): Promise<SmokeState>;
  edit(step: Step): void;
  /** Unmounts every Text and resolves once each disposed object refuses to be measured. */
  unmount(): Promise<void>;
  ink(png: string, rects: readonly SmokeRect[]): Promise<SmokeInk>;
}

declare global {
  interface Window {
    smoke: SmokeDriver;
  }
}
