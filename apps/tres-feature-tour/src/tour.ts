import type { Font, bitmap, msdf, slug } from '@pmndrs/glyph';
import { createRegistry, layoutTour, type FontTable } from '@pmndrs/glyph-feature-tour-shared';
import { createWaveMaterial } from '@pmndrs/glyph-feature-tour-shared/three';

/** Vue and Three draw every panel: spans, decorations and flow regions are all props of `Text`. */
export const layout = layoutTour(['spans', 'decorations', 'flow']);

export type TourFont = Font<typeof bitmap | typeof msdf | typeof slug>;
export type Fonts = FontTable<TourFont>;

/** Every mounted text, under its key. */
export const registry = createRegistry();
/** The material of the per-glyph panel and the uniform its time is written to. */
export const wave = createWaveMaterial();
