/** What the `GlyphProvider` of every React entry shares. This module must not import a renderer or its React binding. */
import { Suspense, createElement, useState, type ReactElement, type ReactNode } from 'react';

import { resolveFontFace, type FontFace } from '../../font-face.js';
import { GlyphFontError } from '../../loader.js';
import {
  declareProviderFontFaces,
  sameProviderFontFaceTable,
  type ProviderFontFaceTable,
} from '../provider-font-faces.js';

import { GlyphFontErrorBoundary } from './error-boundaries.js';
import { Retention } from './retention.js';

export const emptyFontFaces: ReadonlyMap<string, FontFace> = new Map();

/** Throws when a provider's `handle` or `fontFaces` is not the one it mounted with. */
export function useImmutableProvider(handle: unknown, fontFaces: ProviderFontFaceTable | undefined): void {
  const [initial] = useState(() => ({ handle, fontFaces }));
  if (handle !== initial.handle || !sameProviderFontFaceTable(fontFaces, initial.fontFaces)) {
    throw new Error('GlyphProvider handle and fontFaces are immutable; remount the provider to replace them');
  }
}

/** Wraps a provider's children in the Suspense and font error boundaries its props ask for. */
export function withProviderBoundaries(
  children: ReactElement,
  {
    fontFaces,
    fallback,
    errorFallback,
  }: {
    readonly fontFaces: ProviderFontFaceTable | undefined;
    readonly fallback: ReactNode;
    readonly errorFallback: ReactNode | ((error: GlyphFontError, dismiss: () => void) => ReactNode);
  },
): ReactElement {
  const content =
    fontFaces === undefined && fallback === undefined
      ? children
      : createElement(Suspense, { fallback: fallback ?? null }, children);
  return errorFallback === undefined
    ? content
    : createElement(GlyphFontErrorBoundary, { fallback: errorFallback }, content);
}

export interface ProviderFontFaces {
  readonly byName: ReadonlyMap<string, FontFace>;
  readonly disposed: boolean;
  /** Keeps the faces for a provider that has rendered with them and not committed yet. */
  readonly expectMount: () => void;
  readonly retain: () => () => void;
}

const noProviderFontFaces: ProviderFontFaces = {
  byName: emptyFontFaces,
  disposed: false,
  expectMount: () => undefined,
  retain: () => () => undefined,
};
// A render React abandons before it commits never retains its faces; the table's collection disposes them.
const providerFontFaceFinalizer = new FinalizationRegistry<readonly FontFace[]>((owned) => {
  for (const face of owned) face.dispose();
});

/**
 * What one React entry declared for each table object. Each entry keeps its own: a table handed from one entry's provider
 * to the other's could be released before it is retained again.
 */
export type DeclaredFontFaces = WeakMap<ProviderFontFaceTable, ProviderFontFaces>;

/**
 * One declaration per table object, so StrictMode's second render and a remount reuse the faces. Called once per mounting
 * provider, which retains them when it commits.
 */
export function providerFontFaces(
  declared: DeclaredFontFaces,
  table: ProviderFontFaceTable | undefined,
): ProviderFontFaces {
  if (table === undefined) return noProviderFontFaces;
  let resource = declared.get(table);
  if (resource === undefined || resource.disposed) {
    resource = declareFontFaces(table);
    declared.set(table, resource);
  }
  resource.expectMount();
  return resource;
}

function declareFontFaces(table: ProviderFontFaceTable): ProviderFontFaces {
  const { byName, owned } = declareProviderFontFaces(table);
  let disposed = false;
  const retention = new Retention(() => {
    disposed = true;
    providerFontFaceFinalizer.unregister(byName);
    for (const face of owned) face.dispose();
  });
  providerFontFaceFinalizer.register(table, owned, byName);
  return Object.freeze({
    byName,
    get disposed(): boolean {
      return disposed;
    },
    expectMount: () => retention.expectMount(),
    retain(): () => void {
      if (disposed) throw new Error('GlyphProvider cannot retain disposed fontFaces');
      return retention.retain();
    },
  });
}

/** The face a `font` prop names: a provider alias, else a live FontFace family. */
export function namedFontFace(name: string, fontFaces: ReadonlyMap<string, FontFace>): FontFace {
  const face = fontFaces.get(name) ?? resolveFontFace(name);
  if (face === undefined) {
    throw new GlyphFontError('FONT_FACE_NOT_FOUND', `FontFace ${JSON.stringify(name)} is not defined`);
  }
  return face;
}
