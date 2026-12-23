import type { GlyphError } from '../glyph-error.js';
import {
  COMMAND_CLIP,
  COMMAND_EVEN_ODD,
  COMMAND_FILL,
  COMMAND_GROUP,
  COMMAND_POP,
  COMMAND_WORDS,
  OUTLINE_EVERYTHING,
  RECORD_HEADER_WORDS,
} from './record.js';

/** Deeper than any tree a font needs, and shallow enough to walk. */
const MAX_PARSED_DEPTH = 64;
const SOURCE_OVER = 3;

/**
 * One color everywhere: red, green, blue and alpha multiplied by alpha, and how much of the text's own color is added.
 * The alpha counts both.
 */
export type FlatColor = readonly [red: number, green: number, blue: number, alpha: number, text: number];

/** A command with what it encloses. Only a fill whose paint is not one color keeps a paint's index. */
export interface ColorNode {
  readonly code: number;
  readonly outline: number;
  readonly evenOdd: boolean;
  readonly transform: ArrayLike<number>;
  readonly mode: number;
  readonly paint: number | FlatColor;
  readonly children: ColorNode[];
}

/**
 * Reads a record's commands as a tree in which whatever comes to one color is one color.
 *
 * Fonts whose colors follow an axis stack every candidate inside one outline and leave all but one transparent: seven
 * solids and six composites that amount to a single fill.
 */
export function foldCommands(
  words: Uint32Array,
  floats: Float32Array,
  commands: number,
  solid: (paint: number) => FlatColor | undefined,
  refused: (reason: string) => GlyphError,
): ColorNode[] {
  const root: ColorNode[] = [];
  const open: { node: ColorNode; into: ColorNode[] }[] = [];
  let into = root;
  for (let index = 0; index < commands; index += 1) {
    const at = RECORD_HEADER_WORDS + index * COMMAND_WORDS;
    const code = words[at]! & 0xff;
    if (code === COMMAND_POP) {
      const opened = open.pop();
      if (opened === undefined) throw refused('ends a clip or group it did not start');
      into = opened.into;
      close(into, opened.node);
      continue;
    }
    if (code !== COMMAND_FILL && code !== COMMAND_CLIP && code !== COMMAND_GROUP) {
      throw refused(`has an unknown command ${code}`);
    }
    const operand = words[at + 2]!;
    if (code === COMMAND_GROUP && operand > 27) throw refused(`has an unknown composite mode ${operand}`);
    const node: ColorNode = {
      code,
      outline: code === COMMAND_GROUP ? OUTLINE_EVERYTHING : words[at + 1]!,
      evenOdd: (words[at]! & COMMAND_EVEN_ODD) !== 0,
      transform: floats.subarray(at + 4, at + 10),
      mode: code === COMMAND_GROUP ? operand : SOURCE_OVER,
      paint: code === COMMAND_FILL ? (solid(operand) ?? operand) : 0,
      children: [],
    };
    if (code === COMMAND_FILL) add(into, node);
    else {
      if (open.length === MAX_PARSED_DEPTH) throw refused(`nests more than ${MAX_PARSED_DEPTH} clips and groups`);
      open.push({ node, into });
      into = node.children;
    }
  }
  if (open.length > 0) throw refused('leaves a clip or group open');
  return root;
}

/** The one color of a layer that holds nothing else; an empty layer is transparent. */
function flatColor(nodes: readonly ColorNode[]): FlatColor | undefined {
  if (nodes.length === 0) return [0, 0, 0, 0, 0];
  const [only] = nodes;
  return nodes.length === 1 && only!.outline === OUTLINE_EVERYTHING && typeof only!.paint === 'object'
    ? only!.paint
    : undefined;
}

function add(into: ColorNode[], node: ColorNode): void {
  if (typeof node.paint === 'object' && node.paint[3] === 0) return;
  const below = node.outline === OUTLINE_EVERYTHING && typeof node.paint === 'object' ? flatColor(into) : undefined;
  if (below === undefined) into.push(node);
  else into.splice(0, into.length, { ...node, paint: composite(node.paint as FlatColor, below, SOURCE_OVER)! });
}

const coversOnly = ({ mode }: ColorNode): boolean => mode === SOURCE_OVER;

/** Ends a clip or group: what it holds becomes one fill where that is the same. */
function close(into: ColorNode[], node: ColorNode): void {
  const color = flatColor(node.children);
  if (color === undefined) {
    const { children } = node;
    const only = children.length === 1 ? children[0]! : undefined;
    if (node.code === COMMAND_CLIP && only?.code === COMMAND_FILL && only.outline === OUTLINE_EVERYTHING) {
      into.push({ ...node, code: COMMAND_FILL, paint: only.paint, children: [] });
    } else if (node.code === COMMAND_GROUP && node.mode === SOURCE_OVER && children.every(coversOnly)) {
      // Covering is associative: the layers need none of their own.
      into.push(...children);
    } else into.push(node);
    return;
  }
  const fill = (paint: FlatColor): ColorNode => ({ ...node, code: COMMAND_FILL, paint, children: [] });
  if (node.mode === SOURCE_OVER) {
    add(into, fill(color));
    return;
  }
  const below = flatColor(into);
  const blended = below === undefined ? undefined : composite(color, below, node.mode);
  if (blended === undefined) into.push(node);
  else into.splice(0, into.length, fill(blended));
}

/** The modes that weigh both colors without looking at them; the others stay for the shader. */
function composite(source: FlatColor, below: FlatColor, mode: number): FlatColor | undefined {
  const [s, b] = [source[3], below[3]];
  const weights = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1 - s],
    [1 - b, 1],
    [b, 0],
    [0, s],
    [1 - b, 0],
    [0, 1 - s],
    [b, 1 - s],
    [1 - b, s],
    [1 - b, 1 - s],
  ][mode];
  if (weights === undefined) return undefined;
  return source.map((value, index) => value * weights[0]! + below[index]! * weights[1]!) as unknown as FlatColor;
}
