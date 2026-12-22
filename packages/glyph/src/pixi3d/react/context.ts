/** The provider context and the default handle of `@pmndrs/glyph/pixi3d/react`, shared by `Text` and the font hooks. */
import { createContext, use, type Context } from 'react';

import type { FontFace } from '../../font-face.js';
import { glyph } from '../../glyph.js';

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
let defaultHandleValue: Pixi3DHandle | undefined;
let defaultHandlePromise: Promise<Pixi3DHandle> | undefined;
/** The default-handle promise that rejected, kept so components keep throwing it until an explicit reset. */
let failedDefaultHandle: Promise<Pixi3DHandle> | undefined;
let defaultHandleReady:
  | (Promise<Pixi3DHandle> & { readonly status: 'fulfilled'; readonly value: Pixi3DHandle })
  | undefined;

export function initializedDefaultHandle(): Pixi3DHandle | undefined {
  if (defaultHandleValue?.disposed === true) {
    defaultHandleValue = undefined;
    defaultHandlePromise = undefined;
  }
  if (defaultHandleValue !== undefined) return defaultHandleValue;
  if (!glyph.initialized) return undefined;
  defaultHandleValue = glyph.handle(defaultHandleName, Pixi3DConfig);
  return defaultHandleValue;
}

/**
 * The default handle, after `glyph.init()`. A failed initialization keeps its promise, so every render rethrows it
 * until `forgetFailedDefaultHandle()` or the application's own successful `glyph.init()`.
 */
export function defaultHandle(): Promise<Pixi3DHandle> {
  const ready = initializedDefaultHandle();
  if (ready !== undefined) {
    // React's `use` reads a thenable already marked fulfilled synchronously, so a ready handle never suspends.
    if (defaultHandleReady?.value !== ready) {
      defaultHandleReady = Object.assign(Promise.resolve(ready), { status: 'fulfilled', value: ready } as const);
    }
    return defaultHandleReady;
  }
  if (defaultHandlePromise !== undefined) return defaultHandlePromise;
  const pending = glyph.init().then(() => {
    const initialized = initializedDefaultHandle();
    if (initialized === undefined) throw new Error('Glyph initialization completed without an engine');
    return initialized;
  });
  defaultHandlePromise = pending;
  // The replay of a render that suspended on this promise reads the same one, now fulfilled: `use` expects the
  // thenable it suspended on. Registered first, so it runs ahead of React's own reaction.
  void pending.then(
    (value) => {
      if (defaultHandlePromise === pending)
        defaultHandleReady = Object.assign(pending, { status: 'fulfilled', value } as const);
    },
    () => {
      if (defaultHandlePromise === pending) failedDefaultHandle = pending;
    },
  );
  return pending;
}

/** Lets the next render start a new initialization attempt after the default handle's attempt failed. */
export function forgetFailedDefaultHandle(): void {
  if (failedDefaultHandle !== undefined && defaultHandlePromise === failedDefaultHandle) {
    defaultHandlePromise = undefined;
  }
  failedDefaultHandle = undefined;
}

/** The root descendant texts and hooks draw through: the nearest provider's, else the default handle. */
export function useSelectedRoot(): Pixi3DRoot {
  return use(GlyphContext)?.root ?? use(defaultHandle());
}
