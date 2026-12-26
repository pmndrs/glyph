import { describe, expect, it } from 'vitest';

import {
  FRAME_TIME_SAMPLE_FRAMES,
  FRAME_TIME_WARMUP_FRAMES,
  sampleAnimationPerformance,
  sampleFrameTimes,
  summarizeDurations,
  summarizeFrameTimes,
  type AnimationFrameTarget,
} from './frame-time';

/** Delivers one authored timestamp per requested frame and fails on a request past the last. */
function scriptedFrames(timestamps: number[]): AnimationFrameTarget {
  return {
    requestAnimationFrame(callback) {
      const timestamp = timestamps.shift();
      if (timestamp === undefined) throw new Error('frame sampler requested an unexpected frame');
      queueMicrotask(() => callback(timestamp));
      return timestamps.length;
    },
  };
}

describe('frame-time sampling', () => {
  it('summarizes consecutive frame intervals with one shared schema', () => {
    expect(summarizeFrameTimes(new Float64Array([10, 20, 30, 40]))).toEqual({
      framesPerSecond: 40,
      maxMs: 40,
      meanMs: 25,
      p50Ms: 20,
      p95Ms: 40,
      sampleCount: 4,
    });
  });

  it('excludes warm-up intervals from a fixed-size sample', async () => {
    let warmupCompletions = 0;
    const target = scriptedFrames([0, 4, 9, 19, 31]);

    const sample = await sampleFrameTimes(target, {
      onWarmupComplete: () => {
        warmupCompletions += 1;
      },
      warmupFrames: 2,
      sampleFrames: 2,
    });

    expect([...sample.frameTimesMs]).toEqual([10, 12]);
    expect(sample.summary.sampleCount).toBe(2);
    expect(warmupCompletions).toBe(1);
  });

  it('rejects empty and invalid samples', () => {
    expect(() => summarizeFrameTimes(new Float64Array())).toThrow(RangeError);
    expect(() => summarizeFrameTimes(new Float64Array([0]))).toThrow(RangeError);
    expect(() => summarizeFrameTimes(new Float64Array([16, -1]))).toThrow('frame times must be positive');
    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => summarizeFrameTimes(new Float64Array([16, invalid]))).toThrow('nonnegative and finite');
    }
    expect(() => summarizeDurations(new Float64Array([-1]))).toThrow('nonnegative and finite');
    expect(() => summarizeDurations(new Float64Array())).toThrow('duration sample must not be empty');
    expect(summarizeDurations(new Float64Array([2, 0])).p50Ms).toBe(0);
  });

  it('rejects frame counts it cannot sample before requesting a frame', async () => {
    const target = scriptedFrames([]);
    for (const sampleFrames of [0, -1, 1.5, Number.NaN]) {
      await expect(sampleFrameTimes(target, { sampleFrames })).rejects.toThrow(
        'sample frame count must be a positive safe integer',
      );
      await expect(
        sampleAnimationPerformance(target, () => Promise.resolve(new Float64Array()), { sampleFrames }),
      ).rejects.toThrow('sample frame count must be a positive safe integer');
    }
    for (const warmupFrames of [-1, 1.5, Number.NaN]) {
      await expect(sampleFrameTimes(target, { warmupFrames })).rejects.toThrow(
        'warm-up frame count must be a nonnegative safe integer',
      );
    }
  });

  it('samples every interval without warm-up and the shared frame counts by default', async () => {
    expect([
      ...(await sampleFrameTimes(scriptedFrames([0, 7]), { sampleFrames: 1, warmupFrames: 0 })).frameTimesMs,
    ]).toEqual([7]);

    const intervals = FRAME_TIME_WARMUP_FRAMES + FRAME_TIME_SAMPLE_FRAMES;
    const timestamps = Array.from({ length: intervals + 1 }, (_, index) => index * 8);
    const sample = await sampleFrameTimes(scriptedFrames(timestamps));
    expect(sample.summary).toMatchObject({ sampleCount: FRAME_TIME_SAMPLE_FRAMES, meanMs: 8 });
    expect(timestamps).toEqual([]);
  });

  it('rejects when warm-up work throws or the CPU capture has another length', async () => {
    await expect(
      sampleFrameTimes(scriptedFrames([0, 4]), {
        sampleFrames: 1,
        warmupFrames: 0,
        onWarmupComplete: () => {
          throw new Error('capture refused');
        },
      }),
    ).rejects.toThrow('capture refused');

    await expect(
      sampleAnimationPerformance(scriptedFrames([0, 4, 9]), () => Promise.resolve(new Float64Array([2])), {
        sampleFrames: 2,
        warmupFrames: 0,
      }),
    ).rejects.toThrow('CPU frame capture returned 1 of 2 samples');
  });

  it('aligns one fixed-size CPU capture with the measured frame window', async () => {
    const target = scriptedFrames([0, 4, 9, 19, 31]);
    const requested: number[] = [];

    const sample = await sampleAnimationPerformance(
      target,
      (sampleFrames) => {
        requested.push(sampleFrames);
        return Promise.resolve(new Float64Array([2, 3]));
      },
      { warmupFrames: 2, sampleFrames: 2 },
    );

    expect(requested).toEqual([2]);
    expect([...sample.frameTimesMs]).toEqual([10, 12]);
    expect(sample.cpuTime).toMatchObject({ meanMs: 2.5, sampleCount: 2 });
  });
});
