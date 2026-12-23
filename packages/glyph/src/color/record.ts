/** The record of one color glyph: `.agents/docs/planning/color-glyph-contract.md` defines every word. */
import { GlyphInputError } from '../glyph-error.js';
import { STOP_STRIDE, type Affine } from '../shape/paint.js';

export const RECORD_PAINTS = 1;
export const RECORD_IMAGE = 2;
export const RECORD_HEADER_WORDS = 12;
export const COMMAND_WORDS = 10;
export const PAINT_WORDS = 16;
/** The bounds are a clip box the font states. */
export const RECORD_CLIP_BOX = 1;

/** The image is mirrored left to right inside its bounds. */
export const RECORD_MIRRORED = 2;

export const COMMAND_FILL = 1;
export const COMMAND_CLIP = 2;
export const COMMAND_GROUP = 3;
export const COMMAND_POP = 4;
export const COMMAND_EVEN_ODD = 0x100;
/** The outline key that names everything inside the bounds. */
export const OUTLINE_EVERYTHING = 0xffff_ffff;

/** `COLR`'s composite modes, in its order. */
export const COMPOSITE_MODES = [
  'clear',
  'source',
  'destination',
  'source-over',
  'destination-over',
  'source-in',
  'destination-in',
  'source-out',
  'destination-out',
  'source-atop',
  'destination-atop',
  'xor',
  'plus',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'multiply',
  'hue',
  'saturation',
  'color',
  'luminosity',
] as const;
export type CompositeMode = (typeof COMPOSITE_MODES)[number];

/** A stop's offset and its sRGB-encoded color with alpha, or the text's own color at an alpha. */
export interface ColorStop {
  readonly offset: number;
  readonly color: readonly [number, number, number, number] | { readonly text: number };
}

export type ColorPaint =
  | { readonly kind: 'solid'; readonly color: ColorStop['color'] }
  | {
      readonly kind: 'linear' | 'radial' | 'sweep';
      readonly extend?: 'pad' | 'repeat' | 'reflect';
      readonly geometry: readonly number[];
      readonly transform?: Affine;
      readonly stops: readonly ColorStop[];
    };

export type ColorCommand =
  | {
      readonly do: 'fill';
      /** Omitted, everything inside the bounds. */
      readonly outline?: number;
      readonly evenOdd?: boolean;
      readonly transform?: Affine;
      readonly paint: ColorPaint;
    }
  | { readonly do: 'clip'; readonly outline: number; readonly evenOdd?: boolean; readonly transform?: Affine }
  | { readonly do: 'group'; readonly mode: CompositeMode }
  | { readonly do: 'pop' };

export interface ColorGlyphDescription {
  readonly unitsPerEm: number;
  readonly bounds: readonly [xMin: number, yMin: number, xMax: number, yMax: number];
  readonly clipBox?: boolean;
  readonly commands: readonly ColorCommand[];
}

/** What a font instance answers for its color glyphs. A key names an outline or an image of that instance. */
export interface ColorGlyphSource {
  /** The glyph's record, or undefined when the font gives it no color. */
  glyph(glyph: number): Uint32Array | undefined;
  outline(key: number): Float32Array;
  image?(key: number): Uint8Array;
}

const COMMANDS = { fill: COMMAND_FILL, clip: COMMAND_CLIP, group: COMMAND_GROUP, pop: COMMAND_POP };
const KINDS = ['solid', 'linear', 'radial', 'sweep'];
const EXTENDS = ['pad', 'repeat', 'reflect'];
const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** Writes the record of a glyph described by hand, as an SVG drawing or a test does; a font program writes its own. */
export function colorGlyphRecord(glyph: ColorGlyphDescription): Uint32Array {
  const paints: ColorPaint[] = [];
  for (const command of glyph.commands) if (command.do === 'fill') paints.push(command.paint);
  const stops = paints.flatMap((paint) => (paint.kind === 'solid' ? [{ offset: 0, color: paint.color }] : paint.stops));
  const paintsAt = RECORD_HEADER_WORDS + glyph.commands.length * COMMAND_WORDS;
  const stopsAt = paintsAt + paints.length * PAINT_WORDS;
  const words = new Uint32Array(stopsAt + stops.length * STOP_STRIDE);
  const floats = new Float32Array(words.buffer);
  words[0] = RECORD_PAINTS;
  floats[1] = glyph.unitsPerEm;
  floats.set(glyph.bounds, 2);
  words[6] = glyph.clipBox === true ? RECORD_CLIP_BOX : 0;
  words.set([glyph.commands.length, paints.length, stops.length], 7);
  let paint = 0;
  for (const [index, command] of glyph.commands.entries()) {
    writeCommand(words, floats, RECORD_HEADER_WORDS + index * COMMAND_WORDS, command, paint);
    if (command.do === 'fill') paint += 1;
  }
  let firstStop = 0;
  for (const [index, each] of paints.entries()) {
    firstStop += writePaint(words, floats, paintsAt + index * PAINT_WORDS, each, firstStop);
  }
  for (const [index, stop] of stops.entries()) writeStop(words, floats, stopsAt + index * STOP_STRIDE, stop);
  return words;
}

function writeCommand(
  words: Uint32Array,
  floats: Float32Array,
  at: number,
  command: ColorCommand,
  paint: number,
): void {
  words[at] = COMMANDS[command.do];
  if (command.do === 'pop') return;
  if (command.do === 'group') {
    const mode = COMPOSITE_MODES.indexOf(command.mode);
    if (mode < 0) throw new GlyphInputError(['mode'], `"${command.mode}" is not a composite mode`);
    words[at + 2] = mode;
    return;
  }
  if (command.evenOdd === true) words[at]! += COMMAND_EVEN_ODD;
  words[at + 1] = command.outline ?? OUTLINE_EVERYTHING;
  if (command.do === 'fill') words[at + 2] = paint;
  floats.set(command.transform ?? IDENTITY, at + 4);
}

/** Returns how many stops the paint has. */
function writePaint(
  words: Uint32Array,
  floats: Float32Array,
  at: number,
  paint: ColorPaint,
  firstStop: number,
): number {
  const kind = KINDS.indexOf(paint.kind);
  if (paint.kind === 'solid') {
    words.set([kind, firstStop, 1], at);
    floats.set(IDENTITY, at + 10);
    return 1;
  }
  words.set([kind + EXTENDS.indexOf(paint.extend ?? 'pad') * 0x100, firstStop, paint.stops.length], at);
  floats.set(paint.geometry, at + 4);
  floats.set(paint.transform ?? IDENTITY, at + 10);
  return paint.stops.length;
}

function writeStop(words: Uint32Array, floats: Float32Array, at: number, { offset, color }: ColorStop): void {
  floats[at] = offset;
  if ('text' in color) {
    words[at + 1] = 1;
    floats[at + 5] = color.text;
  } else floats.set(color, at + 2);
}
