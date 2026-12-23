/** The error boundaries of every React entry. This module must not import a renderer or its React binding. */
import { Component, type ReactNode } from 'react';

import { recoverGlyph } from '../../glyph.js';
import { GlyphFontError } from '../../loader.js';

import { requestRetry } from '../retry.js';

export interface GlyphErrorBoundaryProps {
  /** What to render instead of the failed subtree: canvas elements, or `null`. `reset` mounts the children again. */
  readonly fallback: ReactNode | ((error: unknown, reset: () => void) => ReactNode);
  readonly onError?: (error: unknown) => void;
  readonly children?: ReactNode;
}

/**
 * An error boundary to place inside the canvas or `<Application>`, around Text. It catches every error of the subtree it
 * wraps and renders `fallback` in its place: a refused prop, a failed font load, a failed `glyph.init()`. Without a
 * boundary inside the canvas such an error unmounts the whole canvas.
 *
 * Rendering again shows the same failure and starts nothing. `reset` mounts the children again and lets what failed be
 * tried once more: a `glyph.init()` that a component started, and every font a component asked for. An engine that
 * stopped is restarted first, with `fallback` shown until it answers. An application with its own boundary awaits
 * `glyph.init()`, and its fonts' `load()`, before it mounts the subtree again.
 */
export class GlyphErrorBoundary extends Component<
  GlyphErrorBoundaryProps,
  { readonly failure: { error: unknown } | undefined }
> {
  override state: { readonly failure: { error: unknown } | undefined } = { failure: undefined };

  /** The engine restart this boundary waits for, so that pressing `reset` again during it reports it once. */
  #recovery: Promise<void> | undefined;

  readonly #reset = (): void => {
    requestRetry();
    const recovery = recoverGlyph();
    if (recovery === undefined) {
      this.setState({ failure: undefined });
      return;
    }
    if (recovery === this.#recovery) return;
    this.#recovery = recovery;
    recovery.then(
      () => this.setState({ failure: undefined }),
      (error: unknown) => {
        this.setState({ failure: { error } });
        this.props.onError?.(error);
      },
    );
  };

  static getDerivedStateFromError(error: unknown): { readonly failure: { error: unknown } } {
    return { failure: { error } };
  }

  override componentDidCatch(error: unknown): void {
    this.props.onError?.(error);
  }

  override render(): ReactNode {
    const { failure } = this.state;
    if (failure === undefined) return this.props.children;
    return typeof this.props.fallback === 'function'
      ? this.props.fallback(failure.error, this.#reset)
      : this.props.fallback;
  }
}

interface GlyphFontErrorBoundaryProps {
  readonly fallback: ReactNode | ((error: GlyphFontError, dismiss: () => void) => ReactNode);
  readonly children?: ReactNode;
}

/** A provider's `errorFallback`: renders it for a `GlyphFontError` and passes every other error on. */
export class GlyphFontErrorBoundary extends Component<GlyphFontErrorBoundaryProps, { readonly error: unknown }> {
  override state: { readonly error: unknown } = { error: undefined };

  readonly #dismiss = (): void => {
    requestRetry();
    this.setState({ error: undefined });
  };

  static getDerivedStateFromError(error: unknown): { readonly error: unknown } {
    return { error };
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (error === undefined) return this.props.children;
    if (!(error instanceof GlyphFontError)) throw error;
    return typeof this.props.fallback === 'function' ? this.props.fallback(error, this.#dismiss) : this.props.fallback;
  }
}
