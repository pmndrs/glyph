export type GlyphActivation = 'pointer' | 'viewport';

export type GlyphLeaseTarget<Key> = Readonly<{
  key: Key;
  distance: number;
  ratio: number;
}>;

/** Who holds a lease now, and how much nearer the centre a challenger must be to take it. */
export type GlyphLeaseHolders<Key> = Readonly<{
  held: ReadonlySet<Key>;
  margin: number;
}>;

/**
 * Tracks pointer intent separately from viewport measurement.
 *
 * Viewport pages lease the targets nearest the viewport centre. Dense galleries
 * lease only targets the reader has engaged, newest first, so merely scrolling
 * past many cards does not repeatedly construct and discard Three scenes.
 *
 * A viewport lease is sticky. With more targets in view than there are leases, two of
 * them are equally far from the centre at some scroll position, and a page resting
 * there, or moving a pixel either way, would hand the lease back and forth and mount
 * a scene each time. A holder is therefore ranked as if it were `margin` nearer, so it
 * keeps its lease until another target is clearly nearer.
 */
export class GlyphLeasePolicy<Key> {
  #engaged = new Map<Key, number>();

  engage(key: Key, now: number): void {
    this.#engaged.set(key, now);
  }

  forget(key: Key): void {
    this.#engaged.delete(key);
  }

  retain(keys: Iterable<Key>): void {
    const retained = new Set(keys);
    for (const key of this.#engaged.keys()) if (!retained.has(key)) this.#engaged.delete(key);
  }

  clear(): void {
    this.#engaged.clear();
  }

  rank(
    targets: readonly GlyphLeaseTarget<Key>[],
    activation: GlyphActivation,
    priorityKey?: Key,
    holders?: GlyphLeaseHolders<Key>,
  ): readonly (readonly [Key, number])[] {
    const reach = ({ key, distance }: GlyphLeaseTarget<Key>) =>
      holders?.held.has(key) === true ? distance - holders.margin : distance;
    const candidates = activation === 'pointer' ? targets.filter(({ key }) => this.#engaged.has(key)) : [...targets];
    candidates.sort((a, b) => {
      const priority = Number(b.key === priorityKey) - Number(a.key === priorityKey);
      if (priority !== 0) return priority;
      if (activation === 'pointer') {
        const recency = (this.#engaged.get(b.key) ?? 0) - (this.#engaged.get(a.key) ?? 0);
        if (recency !== 0) return recency;
      }
      return reach(a) - reach(b) || b.ratio - a.ratio;
    });
    return candidates.map(({ key }, index) => [key, candidates.length - index] as const);
  }
}
