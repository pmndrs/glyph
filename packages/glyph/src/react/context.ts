/** The provider context and the default handle of `@pmndrs/glyph/react`, shared by its components and font hooks. */
import { useStore } from '@react-three/fiber';
import { createContext, use, useInsertionEffect, type Context } from 'react';

import type { FontFace } from '../font-face.js';
import { glyph } from '../glyph.js';
import { createDefaultHandle, type DefaultHandle } from '../internal/default-handle.js';
import { emptyFontFaces } from '../internal/react/provider.js';
import { Retention } from '../internal/react/retention.js';
import { ThreeConfig, type ThreeHandle, type ThreeRoot } from '../three.js';

export interface GlyphReactContext {
  readonly handle: ThreeHandle;
  readonly root: ThreeRoot;
  readonly fontFaces: ReadonlyMap<string, FontFace>;
}

export const GlyphHandleContext: Context<GlyphReactContext | undefined> = createContext<GlyphReactContext | undefined>(
  undefined,
);
const defaultThreeHandleName = '@pmndrs/glyph/react:default';
type R3fRootStore = ReturnType<typeof useStore>;
export interface DefaultGlyphContextResource {
  readonly context: GlyphReactContext;
  readonly retain: () => () => void;
}
const defaultContexts = new WeakMap<R3fRootStore, DefaultGlyphContextResource>();
const defaultRootNames = new WeakMap<R3fRootStore, string>();
const defaultRootFinalizer = new FinalizationRegistry<ThreeRoot>((root) => {
  try {
    root.dispose();
  } catch {
    // A finalizer is only an abandoned-render safety net; explicit React cleanup owns correctness.
  }
});
let nextDefaultRootId = 1;
/** The handle of texts and hooks under no provider. */
export const defaultThreeHandle: DefaultHandle<ThreeHandle> = createDefaultHandle(() =>
  glyph.handle(defaultThreeHandleName, ThreeConfig),
);

/** What descendant texts and hooks draw through: the nearest provider's context, else the canvas's default root. */
export function useSelectedGlyphContext(): GlyphReactContext {
  const store = useStore();
  const provided = use(GlyphHandleContext);
  const handle = provided === undefined ? use(defaultThreeHandle.load()) : undefined;
  const resource = handle === undefined ? undefined : defaultGlyphContext(store, handle);
  useHold(resource?.retain);
  if (provided !== undefined) return provided;
  if (resource === undefined) throw new Error('R3F default Glyph context was not created');
  return resource.context;
}

/**
 * Holds what `retain` retains from the commit that mounts the component until it unmounts. Only an insertion effect
 * lasts that long: a Suspense boundary ends the layout effects of the tree it hides, and an `Activity` the passive ones
 * too, while both keep its texts.
 */
export function useHold(retain: (() => () => void) | undefined): void {
  useInsertionEffect(() => retain?.(), [retain]);
}

export function defaultGlyphContext(store: R3fRootStore, handle: ThreeHandle): DefaultGlyphContextResource {
  assertUsableHandle(handle);
  const existing = defaultContexts.get(store);
  if (existing !== undefined && existing.context.handle === handle && !existing.context.root.disposed) return existing;
  let rootName = defaultRootNames.get(store);
  if (rootName === undefined) {
    rootName = `@pmndrs/glyph/react:root:${nextDefaultRootId}`;
    nextDefaultRootId += 1;
    defaultRootNames.set(store, rootName);
  }
  const context = Object.freeze({ handle, root: handle(rootName), fontFaces: emptyFontFaces });
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    defaultRootFinalizer.unregister(resource);
    context.root.dispose();
  };
  const retention = new Retention(dispose);
  const resource: DefaultGlyphContextResource = Object.freeze({
    context,
    retain(): () => void {
      if (disposed) throw new Error('R3F cannot retain a disposed default Glyph root');
      return retention.retain();
    },
  });
  defaultRootFinalizer.register(store, context.root, resource);
  defaultContexts.set(store, resource);
  return resource;
}

export function assertUsableHandle(handle: ThreeHandle): void {
  if (handle.disposed) throw new Error('R3F cannot construct Text or TextGroup from a disposed Three handle');
}

export function assertUsableRoot(root: ThreeRoot): void {
  if (root.disposed) throw new Error('R3F cannot construct Text or TextGroup from a disposed Three root');
}
