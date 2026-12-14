// The texts a tour has created, by the keys of `content.ts`. An imperative integration fills it as it creates each
// text; a declarative one fills it as its components mount, and waits for `filled` before it is checked.
import type { PlacedText } from './verify';

export interface TextRegistry {
  readonly size: number;
  /** Registers a text and the canvas position of its paragraph box, replacing the entry of the same key. */
  set(key: string, placed: PlacedText): void;
  delete(key: string): void;
  /** The text registered under a key; throws for a key the tour did not create. */
  readonly text: (key: string) => PlacedText;
  /** Resolves when `count` texts are registered at once: every component of a tour of that many texts has mounted. */
  filled(count: number): Promise<void>;
}

export function createRegistry(): TextRegistry {
  const texts = new Map<string, PlacedText>();
  const waiting = new Set<{ readonly count: number; readonly resolve: () => void }>();
  return {
    get size() {
      return texts.size;
    },
    set(key, placed) {
      texts.set(key, placed);
      for (const waiter of waiting) {
        if (texts.size < waiter.count) continue;
        waiting.delete(waiter);
        waiter.resolve();
      }
    },
    delete(key) {
      texts.delete(key);
    },
    text(key) {
      const placed = texts.get(key);
      if (placed === undefined) throw new Error(`The tour has no text ${key}`);
      return placed;
    },
    filled(count) {
      if (texts.size >= count) return Promise.resolve();
      const { promise, resolve } = Promise.withResolvers<void>();
      waiting.add({ count, resolve });
      return promise;
    },
  };
}
