import { textShaperAbi } from '../generated/text-shaper-abi.js';
import type { GlyphOutlineView } from '../glyph-outline.js';
import type { BorrowedGlyph, BorrowedGlyphLayout, GlyphLayoutColumns } from '../layout.js';
import type { BorrowedLayoutPublication, PlanTransport } from './handle-state.js';

/** Decodes one glyph's outline into views that the next decode replaces. */
export type OutlineDecoder = (fontHandle: number, glyphId: number, target?: GlyphOutlineView) => GlyphOutlineView;

/** How many records a paragraph's borrows have read; the planner owns the paragraph's layout once all were. */
export interface BorrowDemand {
  recordReads: number;
}

/** A view the planner made for one `readGlyphs` call and expires when that call returns. */
export type BorrowedGlyphLayoutLoan = BorrowedGlyphLayoutView | InspectionBorrowedGlyphLayoutView;

export function createBorrowedGlyphLayout(
  transport: PlanTransport,
  publication: BorrowedLayoutPublication,
  decodeOutline: OutlineDecoder,
  demand: BorrowDemand,
): BorrowedGlyphLayoutLoan {
  const view = new BorrowedGlyphLayoutView(transport, publication, decodeOutline, demand);
  Object.freeze(view);
  return view;
}

export function createInspectionBorrowedGlyphLayout(
  inspection: GlyphLayoutColumns,
  decodeOutline: OutlineDecoder,
): BorrowedGlyphLayoutLoan {
  const view = new InspectionBorrowedGlyphLayoutView(inspection, decodeOutline);
  Object.freeze(view);
  return view;
}

/**
 * Ends a view's borrow: it lets go of everything it was lent, and every later access throws.
 *
 * The last expired view of each kind stays referenced here. V8 holds a class instance's hidden class weakly, and
 * views live only for one callback, so a major collection usually finds none; it then drops the hidden class and
 * with it the optimized code of every view method, which the next read has to warm up again. One retained view
 * that holds nothing keeps that code.
 */
export function expireBorrowedGlyphLayout(view: BorrowedGlyphLayoutLoan): void {
  if (view instanceof InspectionBorrowedGlyphLayoutView) {
    InspectionBorrowedGlyphLayoutView.expire(view);
    retainedViews.inspection = view;
  } else {
    BorrowedGlyphLayoutView.expire(view);
    retainedViews.borrowed = view;
  }
}

const retainedViews: { borrowed?: BorrowedGlyphLayoutView; inspection?: InspectionBorrowedGlyphLayoutView } = {};

function expired(): never {
  throw new Error('borrowed glyph layout has expired');
}

/** The font handle of glyph `index`, which the layout stores once per font slot. */
export function fontHandleAt(layout: GlyphLayoutColumns, index: number): number {
  const fontHandle = layout.fontHandles[layout.glyphFontSlots[index]!];
  if (fontHandle === undefined) throw new RangeError('borrowed layout glyph references a missing font slot');
  return fontHandle;
}

function assertGlyphIndex(index: number, glyphCount: number): void {
  if (!Number.isSafeInteger(index) || index < 0 || index >= glyphCount) {
    throw new RangeError('borrowed layout glyph index is outside its range');
  }
}

/** Records fetched by the first sequential miss after a single-record read; each further one quadruples it. */
const SEQUENTIAL_WINDOW_RECORDS = 32;

class BorrowedGlyphLayoutView implements BorrowedGlyphLayout {
  /** Undefined once the borrow has ended, like the three fields after it. */
  #transport: PlanTransport | undefined;
  #publication: BorrowedLayoutPublication | undefined;
  #decodeOutline: OutlineDecoder | undefined;
  #demand: BorrowDemand | undefined;
  /** The last fetched record range. No other paragraph can be borrowed during this one, so it stays as fetched. */
  #window: DataView | undefined;
  #windowStart = 0;
  #windowCount = 0;

  constructor(
    transport: PlanTransport,
    publication: BorrowedLayoutPublication,
    decodeOutline: OutlineDecoder,
    demand: BorrowDemand,
  ) {
    this.#transport = transport;
    this.#publication = publication;
    this.#decodeOutline = decodeOutline;
    this.#demand = demand;
  }

  static expire(view: BorrowedGlyphLayoutView): void {
    view.#transport = undefined;
    view.#publication = undefined;
    view.#decodeOutline = undefined;
    view.#demand = undefined;
    view.#window = undefined;
  }

  #recordRead(publication: BorrowedLayoutPublication): void {
    const demand = this.#demand;
    if (demand !== undefined && demand.recordReads < publication.glyphCount) demand.recordReads += 1;
  }

  get glyphCount(): number {
    return (this.#publication ?? expired()).glyphCount;
  }

  outlineAt(index: number, target?: GlyphOutlineView): GlyphOutlineView {
    const transport = this.#transport ?? expired();
    const publication = this.#publication ?? expired();
    const decodeOutline = this.#decodeOutline ?? expired();
    const base = this.#recordOffset(transport, publication, index);
    const view = this.#window!;
    const layout = textShaperAbi.layouts.borrowedGlyph;
    const outline = decodeOutline(
      view.getUint32(base + layout.fontHandle, true),
      view.getUint16(base + layout.glyphId, true),
      target,
    );
    this.#recordRead(publication);
    return outline;
  }

  glyphAt(index: number): BorrowedGlyph {
    const transport = this.#transport ?? expired();
    const publication = this.#publication ?? expired();
    const base = this.#recordOffset(transport, publication, index);
    const view = this.#window!;
    const layout = textShaperAbi.layouts.borrowedGlyph;
    const bidiLevel = view.getUint8(base + layout.bidiLevel);
    if (bidiLevel > 125) throw new RangeError('borrowed layout glyph has an invalid bidi level');
    const glyph = Object.freeze({
      stableId: view.getUint32(base + layout.stableId, true),
      fontHandle: view.getUint32(base + layout.fontHandle, true),
      glyphId: view.getUint16(base + layout.glyphId, true),
      cluster: view.getUint32(base + layout.cluster, true),
      bidiLevel,
      fontSize: view.getFloat32(base + layout.fontSize, true),
      x: view.getFloat32(base + layout.inlineOrigin, true),
      y: view.getFloat32(base + layout.blockOrigin, true),
      advance: view.getFloat32(base + layout.inlineAdvance, true),
      inkX: view.getFloat32(base + layout.inkInlineStart, true),
      inkY: view.getFloat32(base + layout.inkBlockStart, true),
      inkWidth: view.getFloat32(base + layout.inkInlineExtent, true),
      inkHeight: view.getFloat32(base + layout.inkBlockExtent, true),
      flags: view.getUint16(base + layout.flags, true),
    });
    this.#recordRead(publication);
    return glyph;
  }

  /**
   * Returns record `index`'s byte offset in the fetched window. One isolated read crosses for one record; a read
   * that continues where the window ended fetches a growing range, so a full scan is a handful of crossings.
   */
  #recordOffset(transport: PlanTransport, publication: BorrowedLayoutPublication, index: number): number {
    const size = textShaperAbi.layouts.borrowedGlyph.size;
    const start = this.#windowStart;
    const end = start + this.#windowCount;
    if (this.#window !== undefined && index >= start && index < end) {
      // An outline decode inside this borrow may have grown engine memory, which moves the range but keeps it.
      if (this.#window.buffer.byteLength === 0) {
        this.#window = transport.borrowParagraphGlyphs(publication, start, this.#windowCount);
      } else {
        transport.assertLayoutBorrowed(publication);
      }
      return (index - start) * size;
    }
    let count = 1;
    if (this.#window !== undefined && index === end) {
      count = Math.min(
        this.#windowCount === 1 ? SEQUENTIAL_WINDOW_RECORDS : this.#windowCount * 4,
        textShaperAbi.engine.borrowedGlyphCapacity,
        publication.glyphCount - index,
      );
    }
    this.#window = transport.borrowParagraphGlyphs(publication, index, count);
    this.#windowStart = index;
    this.#windowCount = count;
    return 0;
  }
}

class InspectionBorrowedGlyphLayoutView implements BorrowedGlyphLayout {
  /** Undefined once the borrow has ended, like the decoder. */
  #inspection: GlyphLayoutColumns | undefined;
  #decodeOutline: OutlineDecoder | undefined;

  constructor(inspection: GlyphLayoutColumns, decodeOutline: OutlineDecoder) {
    this.#inspection = inspection;
    this.#decodeOutline = decodeOutline;
  }

  static expire(view: InspectionBorrowedGlyphLayoutView): void {
    view.#inspection = undefined;
    view.#decodeOutline = undefined;
  }

  outlineAt(index: number, target?: GlyphOutlineView): GlyphOutlineView {
    const layout = this.#inspection ?? expired();
    const decodeOutline = this.#decodeOutline ?? expired();
    assertGlyphIndex(index, layout.glyphCount);
    return decodeOutline(fontHandleAt(layout, index), layout.glyphIds[index]!, target);
  }

  get glyphCount(): number {
    return (this.#inspection ?? expired()).glyphCount;
  }

  glyphAt(index: number): BorrowedGlyph {
    const layout = this.#inspection ?? expired();
    assertGlyphIndex(index, layout.glyphCount);
    return Object.freeze({
      stableId: layout.glyphStableIds[index]!,
      fontHandle: fontHandleAt(layout, index),
      glyphId: layout.glyphIds[index]!,
      cluster: layout.clusters[index]!,
      bidiLevel: layout.glyphBidiLevels[index]!,
      fontSize: layout.glyphFontSizes[index]!,
      x: layout.x[index]!,
      y: layout.y[index]!,
      advance: layout.glyphAdvances[index]!,
      inkX: layout.glyphInkX[index]!,
      inkY: layout.glyphInkY[index]!,
      inkWidth: layout.glyphInkWidths[index]!,
      inkHeight: layout.glyphInkHeights[index]!,
      flags: layout.glyphFlags[index]!,
    });
  }
}
