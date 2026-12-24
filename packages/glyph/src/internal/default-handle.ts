import { glyph, isGlyphStarting } from '../glyph.js';

import { Attempt } from './retry.js';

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

/** The handle is never handed to an application, so nothing disposes it. */
export function createDefaultHandle<Handle>(create: () => Handle): DefaultHandle<Handle> {
  let handle: Handle | undefined;
  let fulfilled: ReadyPromise<Handle> | undefined;
  let attempt: Attempt<Handle> | undefined;

  const ready = (): Handle | undefined => {
    if (handle === undefined && glyph.initialized) handle = create();
    return handle;
  };

  const load = (): Promise<Handle> => {
    const available = ready();
    // React's `use` reads a thenable already marked fulfilled synchronously, so components always reach `use` (as a
    // render that suspended here must when React replays it) and a ready handle never suspends.
    if (available !== undefined) return (fulfilled ??= markFulfilled(Promise.resolve(available), available));
    // Joining the application's own attempt is not a retry: nothing new starts.
    if (attempt !== undefined && !attempt.retryRequested && !(attempt.failed && isGlyphStarting())) {
      return attempt.promise;
    }
    const promise = glyph.init().then(() => ready()!);
    // The replay of a render that suspended on this promise reads the same one, now fulfilled: `use` expects the
    // thenable it suspended on. Registered first, so it runs ahead of React's own reaction.
    void promise.then(
      (value) => {
        fulfilled = markFulfilled(promise, value);
      },
      () => undefined,
    );
    attempt = new Attempt(promise);
    return promise;
  };

  return { ready, load };
}

function markFulfilled<Handle>(promise: Promise<Handle>, value: Handle): ReadyPromise<Handle> {
  return Object.assign(promise, { status: 'fulfilled', value } as const);
}
