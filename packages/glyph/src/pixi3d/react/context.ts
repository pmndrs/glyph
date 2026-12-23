/** The provider context and the default handle of `@pmndrs/glyph/pixi3d/react`, shared by `Text` and the font hooks. */
import { createContext, use, useEffect, useLayoutEffect, type Context } from 'react';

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
const defaultHandleName = '@pmndrs/glyph/pixi3d/react:default';
/** The handle of texts and hooks under no provider. */
export const defaultHandle: DefaultHandle<Pixi3DHandle> = createDefaultHandle(() =>
  glyph.handle(defaultHandleName, Pixi3DConfig),
);

/** The root descendant texts and hooks draw through: the nearest provider's, else the default handle. */
export function useSelectedRoot(): Pixi3DRoot {
  return use(GlyphContext)?.root ?? use(defaultHandle.load());
}

/**
 * Holds what `retain` retains while the component is mounted. A Suspense boundary that hides the component ends its layout
 * effects, and the last other user can leave before its passive effects run, so both hold. An insertion effect would do
 * alone, but the React renderer inside `@pixi/react` 9 never ends one in a tree that is removed while hidden.
 */
export function useHold(retain: () => () => void): void {
  useLayoutEffect(() => retain(), [retain]);
  useEffect(() => retain(), [retain]);
}
