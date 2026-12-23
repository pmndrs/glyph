import type { DataTexture, Node } from 'three/webgpu';
import { float, int, ivec2, min, textureLoad, uint, unpackHalf2x16 } from 'three/tsl';
import { loadUvec4, uintBitAnd, uintShiftRight } from './internal/three-compat.js';

const HEADER_REFERENCE_MASK = 0xffff;
const HEADER_COUNT_SHIFT = 16;

/** Maximum curves one fragment may evaluate from a hostile artifact. */
const MAX_SAFE_SLUG_BAND_CURVES = 512;

export interface SlugShaderPage {
  readonly headerTexture: DataTexture;
  readonly headerWidth: number;
  /** One `rgba32uint` texel per band entry: the curve's control points as `pack2x16float` words `[p0, p1, p2, 0]`. */
  readonly bandCurveTexture: DataTexture;
  readonly bandCurveWidth: number;
  /** Set by a page that packs its words another way; omitted, a page is packed as baked font artifacts are. */
  readonly packing?: SlugPagePacking;
}

export interface SlugPagePacking {
  /** One band entry word as a control point. */
  readonly point: (word: Node<'uint'>) => Node<'vec2'>;
  /** Low bits of a band header that hold the reference offset; the rest hold the curve count. */
  readonly offsetBits: number;
}

export interface SlugShaderCurve {
  readonly p0: Node<'vec2'>;
  readonly p1: Node<'vec2'>;
  readonly p2: Node<'vec2'>;
}

/** Unsigned division by a literal width, which compiles to a shift and a mask when the width is a power of two. */
function gridCoordinate(index: Node<'uint'>, width: number): Node<'ivec2'> {
  return ivec2(int(index.mod(uint(width))), int(index.div(uint(width))));
}

function namedUint(node: Node<'uint'>, name: string): Node<'uint'> {
  return node.toVar(name);
}

export function loadHeader(
  page: SlugShaderPage,
  index: Node<'uint'>,
  axis: 'horizontal' | 'vertical',
  suffix: string,
): Node<'uint'> {
  const namePrefix = axis === 'horizontal' ? 'slugHorizontal' : 'slugVertical';
  const texel: Node<'vec4'> = textureLoad(page.headerTexture, gridCoordinate(index, page.headerWidth));
  return namedUint(uint(texel.x), `${namePrefix}Header${suffix}`);
}

/** One band entry's curve, in one load. */
export function loadBandCurve(page: SlugShaderPage, entry: Node<'uint'>): SlugShaderCurve {
  const texel = loadUvec4(page.bandCurveTexture, gridCoordinate(entry, page.bandCurveWidth));
  const point = page.packing?.point ?? ((word: Node<'uint'>) => unpackHalf2x16(word) as unknown as Node<'vec2'>);
  return { p0: point(texel.x), p1: point(texel.y), p2: point(texel.z) };
}

export function bandCount(page: SlugShaderPage, header: Node<'uint'>): Node<'uint'> {
  if (page.packing !== undefined) return uintShiftRight(header, uint(page.packing.offsetBits));
  return uint(min(float(uintShiftRight(header, uint(HEADER_COUNT_SHIFT))), MAX_SAFE_SLUG_BAND_CURVES));
}

export function bandReferenceOffset(page: SlugShaderPage, header: Node<'uint'>): Node<'uint'> {
  const mask = page.packing === undefined ? HEADER_REFERENCE_MASK : 2 ** page.packing.offsetBits - 1;
  return uintBitAnd(header, uint(mask));
}
