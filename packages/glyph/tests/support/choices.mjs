import * as fc from 'fast-check';

/**
 * Histories for a stateful harness. A step is the choices it may make, and shrinks to no step at all, so a failure
 * keeps only the steps it needs.
 */
export function choiceHistory({ setup, steps }) {
  const choices = (length) => fc.array(fc.nat(), { minLength: length, maxLength: length, size: 'max' });
  const step = choices(8);
  return fc.noBias(
    fc.record({
      setup: choices(setup),
      steps: fc.array(fc.option(step, { freq: 1_000 }), { minLength: steps, maxLength: steps, size: 'max' }),
    }),
  );
}

/** Reads recorded choices as fractions in [0, 1), in order. */
export function chooser(choices) {
  let index = 0;
  return () => (choices[index++ % choices.length] % 1_000_003) / 1_000_003;
}
