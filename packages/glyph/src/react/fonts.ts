import { createUseFont, type UseFont } from '../internal/react/font-hooks.js';
import type { GlyphHandleFonts } from '../config/glyph.js';
import { threeHandleFonts } from '../three/internal/handle-access.js';
import type { ThreeHandle } from '../three.js';

import { defaultThreeHandle, useHold, useSelectedGlyphContext } from './context.js';

export type { UseFont } from '../internal/react/font-hooks.js';

/** Kept once read, because a disposed handle no longer names its store while its components may still render. */
const handleFonts = new WeakMap<ThreeHandle, GlyphHandleFonts>();

function fontsOf(handle: ThreeHandle): GlyphHandleFonts {
  let fonts = handleFonts.get(handle);
  if (fonts === undefined) {
    fonts = threeHandleFonts(handle);
    handleFonts.set(handle, fonts);
  }
  return fonts;
}

/** Load one FontFace through the selected Three handle and hold its `Font` while the component is mounted. */
export const useFont: UseFont = createUseFont({
  defaultHandle: defaultThreeHandle,
  fontsOf,
  useSelectedFonts: () => fontsOf(useSelectedGlyphContext().handle),
  useHold,
});
