/** The provider context and the default handle of `@pmndrs/glyph/pixi3d/react`, shared by `Text` and the font hooks. */
import * as pixiReact from '@pixi/react';
import { createContext, use, useEffect, useInsertionEffect, useLayoutEffect, type Context } from 'react';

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

// Older @pixi/react releases do not expose this capability, even with Activity available in React DOM.
const supportsActivity = Reflect.get(pixiReact, 'supportsActivity') === true;

/** Keeps a Pixi-owned resource alive while an Activity disconnects its layout and passive effects. */
export const useHostLifetimeEffect: typeof useEffect = supportsActivity ? useInsertionEffect : useEffect;

/** Holds provider faces and font leases for the lifetime of the component. */
export const useHold: typeof useLegacyHold = supportsActivity ? useActivityHold : useLegacyHold;

function useActivityHold(retain: () => () => void): void {
  useInsertionEffect(retain, [retain]);
}

function useLegacyHold(retain: () => () => void): void {
  // The older reconciler can skip insertion cleanup when it removes a Suspense-hidden tree.
  // The layout hold keeps the resource available until the passive hold starts.
  useLayoutEffect(retain, [retain]);
  useEffect(retain, [retain]);
}
