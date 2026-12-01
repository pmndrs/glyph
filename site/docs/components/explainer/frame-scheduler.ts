/**
 * Runs each step in a task of its own: the first now, each later one when `defer` runs it, and `done` after the
 * last.
 *
 * A step renders one scene into the surface every scene of a root shares and hands the frame to that scene's
 * proxy. Browsers resolve what a canvas holds per task: WebKit, asked to read a WebGPU canvas twice in one task,
 * answers the second read with the first frame. One scene per task leaves nothing of one scene's frame for the
 * next to be answered with. `examples/public/diagnostics/shared-surface.html` measures it.
 */
export function runInSeparateTasks(
  steps: readonly (() => void)[],
  defer: (run: () => void) => void,
  done: () => void,
): void {
  const run = (index: number) => {
    steps[index]?.();
    if (index + 1 < steps.length) defer(() => run(index + 1));
    else done();
  };
  run(0);
}
