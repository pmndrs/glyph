import { glyph, isGlyphStarting } from '../glyph.js';

import { AttemptFailure } from './retry.js';

/** The handle a framework entry makes for components that name none. It starts Glyph itself. */
export interface DefaultHandle<Handle> {
  /** The handle, once any `glyph.init()` has succeeded. */
  ready(): Handle | undefined;
  /**
   * The handle after `glyph.init()`. A failed initialization keeps its promise, so every render rethrows it, as React's
   * `use` needs, and starts nothing. A requested retry, or the application's own `glyph.init()`, replaces it.
   */
  load(): Promise<Handle>;
}

type ReadyPromise<Handle> = Promise<Handle> & { readonly status: 'fulfilled'; readonly value: Handle };

/** `disposed` runs when an application disposed the handle, before the next one is made. */
export function createDefaultHandle<Handle extends { readonly disposed: boolean }>(
  create: () => Handle,
  disposed?: () => void,
): DefaultHandle<Handle> {
  let handle: Handle | undefined;
  let fulfilled: ReadyPromise<Handle> | undefined;
  let attempt: { readonly promise: Promise<Handle>; readonly failure: AttemptFailure } | undefined;

  const ready = (): Handle | undefined => {
    if (handle?.disposed === true) {
      handle = undefined;
      attempt = undefined;
      disposed?.();
    }
    if (handle === undefined && glyph.initialized) handle = create();
    return handle;
  };

  const load = (): Promise<Handle> => {
    const available = ready();
    if (available !== undefined) {
      // React's `use` reads a thenable already marked fulfilled synchronously, so components always reach `use` (as a
      // render that suspended here must when React replays it) and a ready handle never suspends.
      if (fulfilled?.value !== available) fulfilled = markFulfilled(Promise.resolve(available), available);
      return fulfilled;
    }
    // Joining the application's own attempt is not a retry: nothing new starts.
    if (attempt !== undefined && !attempt.failure.retryRequested && !(attempt.failure.failed && isGlyphStarting())) {
      return attempt.promise;
    }
    const failure = new AttemptFailure();
    const promise = glyph.init().then(() => {
      const initialized = ready();
      if (initialized === undefined) throw new Error('Glyph initialization completed without an engine');
      return initialized;
    });
    // The replay of a render that suspended on this promise reads the same one, now fulfilled: `use` expects the
    // thenable it suspended on. Registered first, so it runs ahead of React's own reaction.
    void promise.then(
      (value) => {
        if (attempt?.promise === promise) fulfilled = markFulfilled(promise, value);
      },
      () => failure.record(),
    );
    attempt = { promise, failure };
    return promise;
  };

  return { ready, load };
}

function markFulfilled<Handle>(promise: Promise<Handle>, value: Handle): ReadyPromise<Handle> {
  return Object.assign(promise, { status: 'fulfilled', value } as const);
}
