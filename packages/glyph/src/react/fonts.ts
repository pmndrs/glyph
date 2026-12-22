import { createUseFont, type UseFont } from '../internal/react/font-hooks.js';
import { threeHandleFonts } from '../three/internal/handle-access.js';

import { defaultThreeHandle, useSelectedGlyphContext } from './context.js';

export type { UseFont } from '../internal/react/font-hooks.js';

/** Load one FontFace through the selected Three handle and hold its `Font` while the component is mounted. */
export const useFont: UseFont = createUseFont({
  defaultHandle: defaultThreeHandle,
  fontsOf: threeHandleFonts,
  useSelectedFonts: () => threeHandleFonts(useSelectedGlyphContext().handle),
});
