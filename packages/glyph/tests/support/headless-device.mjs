const nothing = () => ({ dispose: () => undefined });

/** The parts of an engine that keeps nothing and draws nothing: for tests of text that never look at a draw. */
export const headlessDevice = Object.freeze({
  resource: nothing,
  buffer: nothing,
  write: () => undefined,
  draw: nothing,
  order: () => undefined,
});
