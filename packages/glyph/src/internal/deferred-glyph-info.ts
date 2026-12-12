import type { LayoutBox, ParagraphLayoutSummary, ParagraphLineMetrics } from '../layout.js';

export interface LineGlyphInfo {
  readonly glyphStart: number;
  readonly glyphCount: number;
  readonly inkBounds: LayoutBox | undefined;
}

/**
 * The positioned info of one measurement: what a summary-only read leaves out because the engine answered it
 * from flow layout and left positioning owed. The paragraph totals are decoded with the record; the per-line info,
 * which only a reader of `lines` needs, are decoded on first demand.
 */
export class GlyphInfo {
  readonly glyphCount: number;
  readonly missingGlyphCount: number;
  readonly inkBounds: LayoutBox | undefined;
  #lines: readonly LineGlyphInfo[] | (() => readonly LineGlyphInfo[]);

  /** `lines`: the per-line info, or how to decode it on first demand. */
  constructor(
    glyphCount: number,
    missingGlyphCount: number,
    inkBounds: LayoutBox | undefined,
    lines: readonly LineGlyphInfo[] | (() => readonly LineGlyphInfo[]),
  ) {
    this.glyphCount = glyphCount;
    this.missingGlyphCount = missingGlyphCount;
    this.inkBounds = inkBounds;
    this.#lines = lines;
  }

  get lines(): readonly LineGlyphInfo[] {
    if (typeof this.#lines === 'function') this.#lines = this.#lines();
    return this.#lines;
  }
}

/** The eager part of a summary whose glyph info is deferred. */
export type MeasuredSummaryFields = Omit<
  ParagraphLayoutSummary,
  'glyphCount' | 'missingGlyphCount' | 'inkBounds' | 'lines'
>;
export type MeasuredLineFields = Omit<ParagraphLineMetrics, 'glyphStart' | 'glyphCount' | 'inkBounds'>;

/**
 * The glyph info of one measurement read, computed on first read when the read left it deferred.
 *
 * A summary answers for the text as it was measured. Its owner binds a resolver that positions the measured
 * preparation on demand, and resolves every outstanding measurement of a paragraph before the engine prepares that
 * paragraph again, so a later read of this info never sees a newer preparation. Once resolved the info is plain
 * data and the resolver, with everything it reached, is released; the engine keeps no generation for it.
 *
 * It also records whether the caller read any of it through the summary: the owner positions the next read up
 * front for a caller that does, so that caller pays one engine call per read rather than two.
 */
export class DeferredGlyphInfo {
  #resolver: (() => GlyphInfo) | undefined;
  #info: GlyphInfo | undefined;
  #lost: Error | undefined;
  #read = false;

  /** Info a read already carried: nothing is deferred, but reads of it are still observed. */
  static answered(info: GlyphInfo): DeferredGlyphInfo {
    const answered = new DeferredGlyphInfo();
    answered.#info = info;
    return answered;
  }

  get pending(): boolean {
    return this.#info === undefined && this.#lost === undefined;
  }

  /** Whether a caller read glyph info through the summary. */
  get read(): boolean {
    return this.#read;
  }

  /** Called by the owner when it adopts the summary. */
  bind(resolver: () => GlyphInfo): void {
    if (this.pending) this.#resolver = resolver;
  }

  /** Fills the info from a positioned measurement of the same preparation. */
  settle(info: GlyphInfo): void {
    if (!this.pending) return;
    this.#info = info;
    this.#resolver = undefined;
  }

  /** The info as a caller's read of the summary sees it. */
  readBySummary(): GlyphInfo {
    this.#read = true;
    return this.resolve();
  }

  /** Positions now, through the bound resolver, if nothing has filled the info yet. */
  resolve(): GlyphInfo {
    if (this.#info !== undefined) return this.#info;
    if (this.#lost !== undefined) throw this.#lost;
    const resolver = this.#resolver;
    if (resolver === undefined) throw new Error('a deferred layout summary was read before its text adopted it');
    this.settle(resolver());
    return this.#info!;
  }

  /**
   * Records that the preparation this info describes no longer exists and cannot be positioned. Reached only when
   * an engine failure discarded the root before anything read the info.
   */
  lose(error: Error): void {
    if (!this.pending) return;
    this.#lost = error;
    this.#resolver = undefined;
  }
}

/** The line metrics of one summary, decoded on the first read of its `lines`. */
export class SummaryLines {
  #lines: readonly ParagraphLineMetrics[] | undefined;
  #fields: readonly MeasuredLineFields[] | (() => readonly MeasuredLineFields[]) | undefined;

  /** `fields`: the lines' metrics, or how to decode them on first demand. */
  constructor(fields: readonly MeasuredLineFields[] | (() => readonly MeasuredLineFields[])) {
    this.#fields = fields;
  }

  /** The lines, with info as plain data once known and as accessors while it is still owed. */
  materialize(info: DeferredGlyphInfo): readonly ParagraphLineMetrics[] {
    if (this.#lines !== undefined) return this.#lines;
    const fields = typeof this.#fields === 'function' ? this.#fields() : this.#fields!;
    this.#fields = undefined;
    if (info.pending) {
      this.#lines = Object.freeze(fields.map((line) => deferredLine(line, info)));
    } else {
      const answered = info.resolve().lines;
      this.#lines = Object.freeze(fields.map((line, index) => Object.freeze({ ...line, ...answered[index]! })));
    }
    return this.#lines;
  }
}

/** The positioned info a full summary carries. */
export function glyphInfoOf(summary: ParagraphLayoutSummary): GlyphInfo {
  const deferred = deferredSummaries.get(summary);
  if (deferred !== undefined) return deferred.info.resolve();
  return new GlyphInfo(summary.glyphCount, summary.missingGlyphCount, summary.inkBounds, () =>
    summary.lines.map((line) => ({
      glyphStart: line.glyphStart,
      glyphCount: line.glyphCount,
      inkBounds: line.inkBounds,
    })),
  );
}

interface DeferredSummaryParts {
  readonly info: DeferredGlyphInfo;
  readonly lines: SummaryLines;
}

const deferredSummaries = new WeakMap<ParagraphLayoutSummary, DeferredSummaryParts>();

/** The info behind a summary a measurement read produced, or `undefined` for a summary of plain data. */
export function deferredGlyphInfo(summary: ParagraphLayoutSummary): DeferredGlyphInfo | undefined {
  return deferredSummaries.get(summary)?.info;
}

/** Line info share one accessor shape: the getters read the line's info through `this`. */
const lineInfoOwner = new WeakMap<object, DeferredGlyphInfo>();

function lineInfo(line: object): LineGlyphInfo {
  const info = lineInfoOwner.get(line)!;
  return info.readBySummary().lines[(line as ParagraphLineMetrics).index]!;
}

const lineInfoDescriptors: PropertyDescriptorMap = {
  glyphStart: {
    enumerable: true,
    get(this: object) {
      return lineInfo(this).glyphStart;
    },
  },
  glyphCount: {
    enumerable: true,
    get(this: object) {
      return lineInfo(this).glyphCount;
    },
  },
  inkBounds: {
    enumerable: true,
    get(this: object) {
      return lineInfo(this).inkBounds;
    },
  },
};

function deferredLine(fields: MeasuredLineFields, info: DeferredGlyphInfo): ParagraphLineMetrics {
  // The eager fields are the reader's own object; the deferred ones are shared accessors on it.
  const line = Object.defineProperties(fields, lineInfoDescriptors) as ParagraphLineMetrics;
  lineInfoOwner.set(line, info);
  return Object.freeze(line);
}

/**
 * A summary whose glyph count, missing-glyph count, ink and lines are computed on first read. Reading glyph info
 * positions the measured preparation if nothing has yet; every other field is the flow's answer.
 */
export function deferredSummary(
  fields: MeasuredSummaryFields,
  lines: SummaryLines,
  info: DeferredGlyphInfo,
): ParagraphLayoutSummary {
  const summary: ParagraphLayoutSummary = Object.freeze({
    ...fields,
    get glyphCount(): number {
      return info.readBySummary().glyphCount;
    },
    get missingGlyphCount(): number {
      return info.readBySummary().missingGlyphCount;
    },
    get inkBounds(): LayoutBox | undefined {
      return info.readBySummary().inkBounds;
    },
    // A rebuilt summary shares its line array, as a spread copy of an eager summary does.
    get lines(): readonly ParagraphLineMetrics[] {
      return lines.materialize(info);
    },
  });
  deferredSummaries.set(summary, { info, lines });
  return summary;
}

/**
 * Rebuilds a summary with replaced eager fields, keeping deferred info deferred: spreading a deferred summary would
 * read its info and position the paragraph.
 */
export function withSummaryFields(
  summary: ParagraphLayoutSummary,
  fields: Partial<MeasuredSummaryFields>,
): ParagraphLayoutSummary {
  const parts = deferredSummaries.get(summary);
  if (parts === undefined) return Object.freeze({ ...summary, ...fields });
  const eager: Record<string, unknown> = {};
  for (const key of Object.keys(summary) as (keyof ParagraphLayoutSummary)[]) {
    if (key === 'glyphCount' || key === 'missingGlyphCount' || key === 'inkBounds' || key === 'lines') continue;
    eager[key] = summary[key];
  }
  return deferredSummary({ ...(eager as MeasuredSummaryFields), ...fields }, parts.lines, parts.info);
}
