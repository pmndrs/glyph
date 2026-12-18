import type { BakeWarning } from '../bake.js';
import { FontBakeError, type FontBakeCore, type PreparedFontReport, type UnicodeRange } from '../font-baker/index.js';
import { normalizeLayoutFeatures, preparationSelection } from './font-selection.js';

/** The bytes a bake shapes and rasterizes, and how they were prepared. */
export interface BakeSource {
  readonly bytes: Uint8Array;
  readonly preparation?: PreparedFontReport;
  readonly warning?: BakeWarning;
}

/**
 * What a bake that named layout features does with a face that cannot be subset. `'fail'` is a bake of one named
 * font: it cannot have the selection it asked for. `'keep-whole'` is a discovery bake, whose features are named once
 * for every font of a project: the whole face carries every feature, so it is kept as it is and the bake says so.
 */
export type UnsubsettableFacePolicy = 'fail' | 'keep-whole';

const NO_FONT = new Uint8Array(0);

/**
 * Prepares a bake's source. Skera 0.5.1 cannot serialize the layout tables of some very large faces (Noto Sans CJK's
 * whole BMP overflows its GSUB). A bake that named neither Unicode ranges nor layout features then keeps the source as
 * it is, every feature and glyph with it, and says so; so does one that named only layout features under
 * `'keep-whole'`. A bake that named Unicode ranges, or layout features under `'fail'`, fails, since it cannot have
 * what it asked for. Freshness checks call this too, so they mirror the bake exactly.
 */
export function prepareBakeSource(
  baker: Pick<FontBakeCore, 'prepare'>,
  source: Uint8Array,
  fontFaceIndex: number,
  unicodeRanges: readonly UnicodeRange[] | undefined,
  layoutFeatures: readonly string[] | undefined,
  unsubsettableFace: UnsubsettableFacePolicy = 'fail',
): BakeSource {
  const selection = preparationSelection(fontFaceIndex, unicodeRanges, layoutFeatures);
  try {
    const prepared = baker.prepare({ source, selection });
    return { bytes: prepared.bytes, preparation: prepared.report };
  } catch (error) {
    const keepsWhole =
      unicodeRanges === undefined && (layoutFeatures === undefined || unsubsettableFace === 'keep-whole');
    if (!keepsWhole || !(error instanceof FontBakeError) || error.reason !== 'SUBSETTING_FAILED') throw error;
    const selected =
      selection.layoutFeatures === undefined ? '' : ` instead of the selection ${selection.layoutFeatures.join(',')}`;
    return {
      bytes: source,
      warning: {
        code: 'LAYOUT_FEATURES_KEPT',
        message: `${error.message}; the bake keeps every layout feature and glyph of this font${selected}`,
      },
    };
  }
}

/**
 * Validates layout feature tokens for a bake of fonts not read yet and returns them normalized. The baker owns the
 * rule that a feature script shaping needs cannot be removed, and checks a selection before it reads the font, so
 * preparing no font with the tokens applies that rule: the selection is refused with `INVALID_SELECTION`, or it is
 * accepted and the missing font is the failure.
 */
export function bakeableLayoutFeatures(
  baker: Pick<FontBakeCore, 'prepare'>,
  layoutFeatures: readonly string[],
): readonly string[] {
  const normalized = normalizeLayoutFeatures(layoutFeatures);
  try {
    baker.prepare({ source: NO_FONT, selection: preparationSelection(0, undefined, normalized) });
  } catch (error) {
    if (!(error instanceof FontBakeError) || error.reason !== 'INVALID_FONT') throw error;
  }
  return normalized;
}
