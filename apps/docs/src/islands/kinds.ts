/** One number or word a visitor, a slider or an agent may change. */
export interface Param {
  readonly name: string;
  readonly value: number | string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly options?: readonly string[];
}

/** One feature or API: what it is, code that runs, and what of the library it documents. */
export interface Exhibit {
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  /** Give the demo the whole exhibit and keep its gallery prose to the definition. */
  readonly presentation?: 'specimen';
  /** What it is good for, in a sentence an agent can pass on. */
  readonly use: string;
  /** The one thing worth knowing before using it. */
  readonly note: string;
  readonly params: readonly Param[];
  /** What the board shows, with a `$name` wherever a parameter's value goes. */
  readonly code: string;
  /** Finds the lines that matter, in any framework: the board shows what holds them and leaves out the rest. */
  readonly show?: RegExp;
  /** What is drawn, where the board's code runs in another framework or at build time. */
  readonly demo?: string;
  /** The real thing running on its own, as a page of its sub-site: `index.html#city`. */
  readonly live?: string;
  /** Exports it documents: `three#Text` is `Text` from `@pmndrs/glyph/three`, `#glyph` is from the root. */
  readonly covers: string;
}

/** Related features, told in one place with one kind of drawing. */
export interface IslandData {
  readonly slug: string;
  readonly title: string;
  readonly about: string;
  readonly drawing: string;
  /** The front page of its sub-site. */
  readonly live?: string;
  readonly exhibits: readonly Exhibit[];
}

export const n = (name: string, value: number, min: number, max: number, step = 0.05): Param => ({
  name,
  value,
  min,
  max,
  step,
});
export const pick = (name: string, value: string, ...options: string[]): Param => ({ name, value, options });
