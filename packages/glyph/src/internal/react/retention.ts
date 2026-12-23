/**
 * Counts the mounted users of one resource and calls `unused` once the last has left. It waits a microtask first,
 * because StrictMode's effect replay releases and retains again within one commit.
 */
export class Retention {
  readonly #unused: () => void;
  #references = 0;
  #expected = false;
  #revision = 0;

  constructor(unused: () => void) {
    this.#unused = unused;
  }

  get held(): boolean {
    return this.#references !== 0;
  }

  /**
   * Keeps the resource for a component that has rendered with it and not committed yet, until the next `retain`: React can
   * hold a finished render back, and the last mounted user can leave meanwhile. A render React abandons keeps it too.
   */
  expectMount(): void {
    this.#expected = true;
  }

  retain(): () => void {
    this.#expected = false;
    this.#references += 1;
    this.#revision += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#references -= 1;
      const revision = ++this.#revision;
      queueMicrotask(() => {
        if (this.#references === 0 && !this.#expected && this.#revision === revision) this.#unused();
      });
    };
  }
}

/**
 * Subscribes a store whose value a hold settles while the component mounts: React compares the snapshot again after that
 * commit, and no later change needs a render.
 */
export const neverChanges = (): (() => void) => () => undefined;
