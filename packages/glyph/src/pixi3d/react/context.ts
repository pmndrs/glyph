/** The provider context and the default handle of `@pmndrs/glyph/pixi3d/react`, shared by `Text` and the font hooks. */
import { createContext, use, type Context } from 'react';

import type { FontFace } from '../../font-face.js';
import { glyph } from '../../glyph.js';
import { createDefaultHandle, type DefaultHandle } from '../../internal/default-handle.js';

import { Pixi3DConfig, type Pixi3DHandle, type Pixi3DRoot } from '../config.js';

export interface GlyphReactContext {
  readonly root: Pixi3DRoot;
  readonly fontFaces: ReadonlyMap<string, FontFace>;
}

export const GlyphContext: Context<GlyphReactContext | undefined> = createContext<GlyphReactContext | undefined>(
  undefined,
);
export const emptyFontFaces: ReadonlyMap<string, FontFace> = new Map();
const defaultHandleName = '@pmndrs/glyph/pixi3d/react:default';
/** The handle of texts and hooks under no provider. */
export const defaultHandle: DefaultHandle<Pixi3DHandle> = createDefaultHandle(() =>
  glyph.handle(defaultHandleName, Pixi3DConfig),
);

/** The root descendant texts and hooks draw through: the nearest provider's, else the default handle. */
export function useSelectedRoot(): Pixi3DRoot {
  return use(GlyphContext)?.root ?? use(defaultHandle.load());
}
