import { describe, expect, it } from 'vitest';

import { GlyphLeasePolicy, type GlyphLeaseTarget } from './lease-policy';

const targets: readonly GlyphLeaseTarget<string>[] = [
  { key: 'far', distance: 400, ratio: 1 },
  { key: 'centre', distance: 20, ratio: 0.8 },
  { key: 'near', distance: 80, ratio: 1 },
];

describe('GlyphLeasePolicy', () => {
  it('ranks visible viewport targets without requiring pointer intent', () => {
    const policy = new GlyphLeasePolicy<string>();

    expect(policy.rank(targets, 'viewport').map(([key]) => key)).toEqual(['centre', 'near', 'far']);
  });

  it('keeps a dense gallery idle until a target is engaged', () => {
    const policy = new GlyphLeasePolicy<string>();

    expect(policy.rank(targets, 'pointer')).toEqual([]);
    policy.engage('far', 10);
    policy.engage('near', 20);

    expect(policy.rank(targets, 'pointer').map(([key]) => key)).toEqual(['near', 'far']);
  });

  it('drops engagements once their proxies leave the viewport', () => {
    const policy = new GlyphLeasePolicy<string>();
    policy.engage('centre', 10);
    policy.engage('near', 20);

    policy.retain(['centre']);

    expect(policy.rank(targets, 'pointer').map(([key]) => key)).toEqual(['centre']);
  });

  it('keeps a viewport lease until another target is clearly nearer the centre', () => {
    const policy = new GlyphLeasePolicy<string>();
    const order = (above: number, below: number, held: readonly string[]) =>
      policy
        .rank(
          [
            { key: 'above', distance: above, ratio: 0.5 },
            { key: 'middle', distance: 10, ratio: 1 },
            { key: 'below', distance: below, ratio: 0.5 },
          ],
          'viewport',
          undefined,
          { held: new Set(held), margin: 100 },
        )
        .map(([key]) => key)
        .slice(0, 2);

    // Two leases, three targets. The page rests where `above` and `below` are equally far, and moves a few pixels.
    expect(order(400, 404, ['above', 'middle'])).toEqual(['middle', 'above']);
    expect(order(404, 400, ['above', 'middle'])).toEqual(['middle', 'above']);
    expect(order(460, 380, ['above', 'middle'])).toEqual(['middle', 'above']);
    // Only a target nearer by more than the margin takes the lease, and then it is the one that is kept.
    expect(order(520, 380, ['above', 'middle'])).toEqual(['middle', 'below']);
    expect(order(460, 400, ['below', 'middle'])).toEqual(['middle', 'below']);
    expect(order(400, 460, ['below', 'middle'])).toEqual(['middle', 'below']);
  });

  it('ranks by distance alone when nothing holds a lease', () => {
    const policy = new GlyphLeasePolicy<string>();
    const ranked = policy.rank(targets, 'viewport', undefined, { held: new Set(), margin: 100 });

    expect(ranked.map(([key]) => key)).toEqual(['centre', 'near', 'far']);
  });

  it('promotes a just-interacted target without losing stable leases', () => {
    const policy = new GlyphLeasePolicy<string>();
    policy.engage('centre', 20);
    policy.engage('near', 10);

    expect(policy.rank(targets, 'pointer', 'near').map(([key]) => key)).toEqual(['near', 'centre']);
  });
});
