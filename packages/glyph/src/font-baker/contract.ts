import { textShaperAbi } from '../generated/text-shaper-abi.js';

export const FONT_BAKER_VERSION = '0.0.0' as const;
/** The version of the shaping program in a font file. The runtime reads no other. */
export const FONT_PROGRAM_VERSION: typeof textShaperAbi.versions.program = textShaperAbi.versions.program;
export const FONT_FORMAT_VERSION = 0 as const;
