import { GlyphError, GlyphInputError } from '../../glyph-error.js';

/**
 * Vue renders a component again whenever its parent does, so a prop that is not valid input would throw on every render
 * until it is corrected. Runs `use` unless it threw for these same inputs the last time; returns whether it ran.
 */
export function createInputAttempts(): (inputs: readonly unknown[], use: () => void) => boolean {
  let refused: readonly unknown[] | undefined;
  return (inputs, use) => {
    if (refused?.every((value, index) => Object.is(value, inputs[index]))) return false;
    refused = inputs;
    try {
      use();
    } catch (error) {
      // An engine that stopped, or a layout phase in progress, says nothing about the inputs: the next render tries again.
      if (error instanceof GlyphError && !(error instanceof GlyphInputError)) refused = undefined;
      throw error;
    }
    refused = undefined;
    return true;
  };
}
