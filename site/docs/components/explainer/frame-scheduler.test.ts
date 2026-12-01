import { describe, expect, it } from 'vitest';

import { runInSeparateTasks } from './frame-scheduler';

describe('runInSeparateTasks', () => {
  it('runs the first step now and each later step in a task of its own, in order', () => {
    const log: string[] = [];
    const tasks: (() => void)[] = [];
    runInSeparateTasks(
      [() => log.push('cubes'), () => log.push('physics'), () => log.push('third')],
      (run) => tasks.push(run),
      () => log.push('done'),
    );

    // Only the first scene was rendered in the task that asked.
    expect(log).toEqual(['cubes']);
    expect(tasks).toHaveLength(1);

    tasks.shift()!();
    expect(log).toEqual(['cubes', 'physics']);
    expect(tasks).toHaveLength(1);

    tasks.shift()!();
    expect(log).toEqual(['cubes', 'physics', 'third', 'done']);
    expect(tasks).toHaveLength(0);
  });

  it('finishes at once when there is one step or none', () => {
    const log: string[] = [];
    const defer = () => {
      throw new Error('nothing to defer');
    };

    runInSeparateTasks([() => log.push('only')], defer, () => log.push('done'));
    runInSeparateTasks([], defer, () => log.push('empty'));

    expect(log).toEqual(['only', 'done', 'empty']);
  });
});
