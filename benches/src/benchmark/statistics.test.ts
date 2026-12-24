import { describe, expect, it } from 'vitest';
import { median, percentile } from './statistics';

describe('benchmark statistics', () => {
  it('takes the middle sample, or the mean of the middle two, without mutating the samples', () => {
    const values = [8, 2, 4, 6];
    expect(median(values)).toBe(5);
    expect(values).toEqual([8, 2, 4, 6]);
    expect(median([9, 1, 5])).toBe(5);
    expect(median([])).toBe(0);
  });

  it('uses nearest-rank percentiles of the sorted samples, clamped to their ends', () => {
    const values = [30, 10, 50, 20, 40];
    expect([0, 0.5, 0.6, 0.95, 2].map((ratio) => percentile(values, ratio))).toEqual([10, 30, 30, 50, 50]);
    expect(values).toEqual([30, 10, 50, 20, 40]);
    expect(percentile([], 0.95)).toBe(0);
  });
});
