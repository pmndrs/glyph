import { GlyphInputError } from '../glyph-error.js';
import { path, type ShapeFillRule, type ShapePath, type ShapePen } from './path.js';

export type ShapeCap = 'butt' | 'round' | 'square';
export type ShapeJoin = 'miter' | 'bevel' | 'round';

/** One painted path of an SVG drawing, with every inherited property and transform resolved. */
export interface SvgShape {
  /** The element's `id`, or that of the nearest group with one. */
  readonly id: string | undefined;
  /** The element's class names. */
  readonly classNames: readonly string[];
  readonly path: ShapePath;
  /** `[a, b, c, d, e, f]`, as SVG's `matrix()` writes it, from path units to the drawing's. */
  readonly transform: SvgTransform;
  /** A CSS color, or undefined where nothing is filled. */
  readonly fill: string | undefined;
  readonly fillOpacity: number;
  readonly fillRule: ShapeFillRule;
  /** A CSS color, or undefined where nothing is stroked. */
  readonly stroke: string | undefined;
  readonly strokeOpacity: number;
  readonly strokeWidth: number;
  /** The stroke keeps its width when the drawing is scaled (`vector-effect: non-scaling-stroke`). */
  readonly nonScalingStroke: boolean;
  readonly strokeCap: ShapeCap;
  readonly strokeJoin: ShapeJoin;
  readonly strokeMiterLimit: number;
  /** Dash and gap lengths, or undefined for a solid stroke. */
  readonly strokeDash: readonly [number, number] | undefined;
  readonly strokeDashOffset: number;
}

export type SvgTransform = readonly [number, number, number, number, number, number];

/** An SVG document as painted paths, back to front, in its own units with y down. */
export interface SvgDocument {
  readonly viewBox: Readonly<{ x: number; y: number; width: number; height: number }>;
  readonly shapes: readonly SvgShape[];
  /** The names of elements and paints the document uses that are not drawn, each once. */
  readonly unsupported: readonly string[];
}

/**
 * Reads the shapes of an SVG document: `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `g`, `use`
 * and nested `svg`, with presentation attributes, inline `style` and `transform`. Text, images, gradients, filters,
 * masks, clip paths and style sheets are not drawn; {@link SvgDocument.unsupported} names those that were met.
 * It needs no DOM, so it also runs in a worker or on a server.
 */
export function parseSvg(source: string, options: { readonly currentColor?: string } = {}): SvgDocument {
  const root = parseMarkup(source).children.find((element) => element.name === 'svg');
  if (root === undefined) throw new GlyphInputError(['svg'], 'the source has no <svg> element');
  const ids = new Map<string, Element>();
  indexIds(root, ids);
  const shapes: SvgShape[] = [];
  const unsupported = new Set<string>();
  const style: Style = { ...INITIAL, color: options.currentColor ?? 'black' };
  const walk: Walk = { ids, shapes, unsupported, using: new Set() };
  for (const child of root.children) draw(child, inherit(root, style, walk), IDENTITY, undefined, walk);
  const box = numbers(root.attributes.get('viewBox') ?? '');
  const viewBox =
    box.length === 4
      ? { x: box[0]!, y: box[1]!, width: box[2]!, height: box[3]! }
      : { x: 0, y: 0, width: length(root, 'width', 300), height: length(root, 'height', 150) };
  return { viewBox, shapes, unsupported: [...unsupported] };
}

interface Element {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: Element[];
}

interface Walk {
  readonly ids: ReadonlyMap<string, Element>;
  readonly shapes: SvgShape[];
  readonly unsupported: Set<string>;
  /** The elements being drawn through `use`, which may not reach themselves. */
  readonly using: Set<Element>;
}

/** Inherited properties by their SVG names, and the opacity that groups multiply. */
interface Style {
  readonly color: string;
  readonly opacity: number;
  readonly visible: boolean;
  readonly properties: ReadonlyMap<string, string>;
}

const INITIAL: Omit<Style, 'color'> = { opacity: 1, visible: true, properties: new Map() };
export const IDENTITY: SvgTransform = [1, 0, 0, 1, 0, 0];

const INHERITED = [
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-opacity',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
] as const;

const TAG =
  /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<![^>[]*(?:\[[\s\S]*?\])?[^>]*>|<(\/)?([\w:.-]+)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/)?>/g;
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function parseMarkup(source: string): Element {
  const document: Element = { name: '', attributes: new Map(), children: [] };
  const open = [document];
  for (const [, closing, name, attributes, empty] of source.matchAll(TAG)) {
    if (name === undefined) continue;
    if (closing !== undefined) {
      const index = open.findLastIndex((element) => element.name === name);
      if (index > 0) open.length = index;
      continue;
    }
    const element: Element = {
      name,
      attributes: new Map(
        [...attributes!.matchAll(ATTRIBUTE)].map(([, key, double, single]) => [key!, decode(double ?? single ?? '')]),
      ),
      children: [],
    };
    open.at(-1)!.children.push(element);
    if (empty === undefined) open.push(element);
  }
  return document;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(value: string): string {
  return value.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (whole, decimal, hex, name) => {
    if (decimal !== undefined) return String.fromCodePoint(Number(decimal));
    if (hex !== undefined) return String.fromCodePoint(Number.parseInt(hex, 16));
    return ENTITIES[name as string] ?? whole;
  });
}

function indexIds(element: Element, ids: Map<string, Element>): void {
  const id = element.attributes.get('id');
  if (id !== undefined && !ids.has(id)) ids.set(id, element);
  for (const child of element.children) indexIds(child, ids);
}

function inherit(element: Element, parent: Style, walk: Walk): Style {
  const declared = new Map(element.attributes);
  // An inline style outranks the presentation attribute of the same name.
  for (const declaration of (element.attributes.get('style') ?? '').split(';')) {
    const colon = declaration.indexOf(':');
    if (colon > 0) declared.set(declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim());
  }
  for (const name of ['clip-path', 'mask', 'filter']) {
    if ((declared.get(name) ?? 'none') !== 'none') walk.unsupported.add(name);
  }
  const properties = new Map(parent.properties);
  for (const name of INHERITED) {
    const value = declared.get(name);
    if (value !== undefined && value !== 'inherit') properties.set(name, value);
  }
  const vectorEffect = declared.get('vector-effect');
  // Not inherited: every element states its own.
  if (vectorEffect === undefined) properties.delete('vector-effect');
  else properties.set('vector-effect', vectorEffect);
  const visibility = declared.get('visibility');
  return {
    color: declared.get('color') ?? parent.color,
    opacity: parent.opacity * fraction(declared.get('opacity')),
    visible:
      declared.get('display') !== 'none' &&
      (visibility === undefined ? parent.visible : visibility !== 'hidden' && visibility !== 'collapse'),
    properties,
  };
}

const NOT_PAINTED = new Set(['defs', 'title', 'desc', 'metadata', 'symbol']);

function draw(element: Element, parent: Style, matrix: SvgTransform, group: string | undefined, walk: Walk): void {
  const { name, attributes } = element;
  if (NOT_PAINTED.has(name) || name.includes(':')) return;
  const style = inherit(element, parent, walk);
  // `display: none` hides a whole subtree, which `inherit` folds into visibility; nothing below can undo it.
  if (!style.visible) return;
  const transform = multiply(matrix, parseTransform(attributes.get('transform')));
  const id = attributes.get('id') ?? group;
  if (name === 'g' || name === 'a' || name === 'svg' || name === 'switch') {
    const inner =
      name === 'svg' ? multiply(transform, [1, 0, 0, 1, length(element, 'x', 0), length(element, 'y', 0)]) : transform;
    for (const child of element.children) draw(child, style, inner, id, walk);
    return;
  }
  if (name === 'use') {
    const reference = (attributes.get('href') ?? attributes.get('xlink:href') ?? '').replace(/^#/, '');
    const target = walk.ids.get(reference);
    if (target === undefined || walk.using.has(target)) return;
    walk.using.add(target);
    const placed = multiply(transform, [1, 0, 0, 1, length(element, 'x', 0), length(element, 'y', 0)]);
    if (target.name === 'symbol') {
      for (const child of target.children) draw(child, inherit(target, style, walk), placed, id, walk);
    } else draw(target, style, placed, id, walk);
    walk.using.delete(target);
    return;
  }
  const outline = elementPath(element);
  if (outline === undefined) {
    walk.unsupported.add(name);
    return;
  }
  if (outline.segments.length === 0) return;
  const shape = resolveShape(element, outline, transform, id, style, walk);
  if (shape.fill !== undefined || shape.stroke !== undefined) walk.shapes.push(shape);
}

function resolveShape(
  element: Element,
  outline: ShapePath,
  transform: SvgTransform,
  id: string | undefined,
  style: Style,
  walk: Walk,
): SvgShape {
  const property = (name: string, initial: string) => style.properties.get(name) ?? initial;
  const paint = (name: string, initial: string): string | undefined => {
    const value = property(name, initial);
    if (value === 'none' || value === 'transparent') return undefined;
    if (value === 'currentColor' || value === 'currentcolor') return style.color;
    if (!value.startsWith('url(')) return value;
    walk.unsupported.add('gradient');
    // The first stop stands in for a gradient, then the paint's own fallback color.
    const [, reference, fallback] = /^url\(["']?#([^"')]+)["']?\)\s*(.*)$/.exec(value) ?? [];
    return firstStop(walk.ids.get(reference ?? ''), walk.ids) ?? (fallback || undefined);
  };
  const cap = property('stroke-linecap', 'butt');
  const join = property('stroke-linejoin', 'miter');
  const strokeWidth = number(property('stroke-width', '1'), 1);
  const dashes = numbers(property('stroke-dasharray', 'none')).map(Math.abs);
  if (dashes.length > 2) walk.unsupported.add('stroke-dasharray of more than two lengths');
  const dash = dashes[0] ?? 0;
  const gap = dashes[1] ?? dash;
  return {
    id,
    classNames: (element.attributes.get('class') ?? '').split(/\s+/).filter(Boolean),
    path: outline,
    transform,
    fill: element.name === 'line' ? undefined : paint('fill', 'black'),
    fillOpacity: style.opacity * fraction(style.properties.get('fill-opacity')),
    fillRule: property('fill-rule', 'nonzero') === 'evenodd' ? 'evenodd' : 'nonzero',
    stroke: strokeWidth > 0 ? paint('stroke', 'none') : undefined,
    strokeOpacity: style.opacity * fraction(style.properties.get('stroke-opacity')),
    strokeWidth,
    nonScalingStroke: property('vector-effect', 'none') === 'non-scaling-stroke',
    strokeCap: cap === 'round' || cap === 'square' ? cap : 'butt',
    strokeJoin: join === 'round' || join === 'bevel' ? join : 'miter',
    strokeMiterLimit: number(property('stroke-miterlimit', '4'), 4),
    strokeDash: gap > 0 ? [dash, gap] : undefined,
    strokeDashOffset: number(property('stroke-dashoffset', '0'), 0),
  };
}

function firstStop(gradient: Element | undefined, ids: ReadonlyMap<string, Element>, depth = 0): string | undefined {
  if (gradient === undefined || depth > 8) return undefined;
  const stop = gradient.children.find((child) => child.name === 'stop');
  if (stop !== undefined) {
    const inline = /(?:^|;)\s*stop-color\s*:\s*([^;]+)/.exec(stop.attributes.get('style') ?? '')?.[1];
    return inline?.trim() ?? stop.attributes.get('stop-color') ?? 'black';
  }
  const reference = gradient.attributes.get('href') ?? gradient.attributes.get('xlink:href');
  return firstStop(ids.get(reference?.replace(/^#/, '') ?? ''), ids, depth + 1);
}

function elementPath(element: Element): ShapePath | undefined {
  const at = (name: string, initial = 0) => length(element, name, initial);
  const drawn = (write: (pen: ShapePen) => unknown) => path(write);
  switch (element.name) {
    case 'path':
      return path(element.attributes.get('d') ?? '');
    case 'rect': {
      const width = at('width');
      const height = at('height');
      if (width <= 0 || height <= 0) return path('');
      const rx = at('rx', at('ry'));
      const ry = at('ry', rx);
      if (rx === ry) return drawn((pen) => pen.rect(at('x'), at('y'), width, height, rx));
      return drawn((pen) => ellipticalRect(pen, at('x'), at('y'), width, height, rx, ry));
    }
    case 'circle':
      return at('r') > 0 ? drawn((pen) => pen.ellipse(at('cx'), at('cy'), at('r'))) : path('');
    case 'ellipse':
      return at('rx') > 0 && at('ry') > 0
        ? drawn((pen) => pen.ellipse(at('cx'), at('cy'), at('rx'), at('ry')))
        : path('');
    case 'line':
      return drawn((pen) => pen.moveTo(at('x1'), at('y1')).lineTo(at('x2'), at('y2')));
    case 'polyline':
    case 'polygon': {
      const points = numbers(element.attributes.get('points') ?? '');
      const pairs = points.slice(0, points.length - (points.length % 2));
      return drawn((pen) => pen.polygon(pairs, element.name === 'polygon'));
    }
    default:
      return undefined;
  }
}

function ellipticalRect(
  pen: ShapePen,
  x: number,
  y: number,
  width: number,
  height: number,
  radiusX: number,
  radiusY: number,
): void {
  const rx = Math.min(radiusX, width / 2);
  const ry = Math.min(radiusY, height / 2);
  const right = x + width;
  const bottom = y + height;
  pen
    .moveTo(x + rx, y)
    .lineTo(right - rx, y)
    .arcTo(rx, ry, 0, false, true, right, y + ry)
    .lineTo(right, bottom - ry)
    .arcTo(rx, ry, 0, false, true, right - rx, bottom)
    .lineTo(x + rx, bottom)
    .arcTo(rx, ry, 0, false, true, x, bottom - ry)
    .lineTo(x, y + ry)
    .arcTo(rx, ry, 0, false, true, x + rx, y)
    .close();
}

function numbers(value: string): number[] {
  return (value.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi) ?? []).map(Number);
}

/** A CSS length in user units; percentages and font-relative units are read as their number. */
function number(value: string | undefined, initial: number): number {
  const parsed = Number.parseFloat(value ?? '');
  return Number.isFinite(parsed) ? parsed : initial;
}

const length = (element: Element, name: string, initial: number): number =>
  number(element.attributes.get(name), initial);

function fraction(value: string | undefined): number {
  const parsed = number(value, 1);
  return Math.min(Math.max(value?.trim().endsWith('%') === true ? parsed / 100 : parsed, 0), 1);
}

function parseTransform(value: string | undefined): SvgTransform {
  let result = IDENTITY;
  for (const [, name, body] of (value ?? '').matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const [a = 0, b, c, d = 0, e = 0, f = 0] = numbers(body!);
    result = multiply(result, transformFunction(name!, a, b, c, d, e, f));
  }
  return result;
}

function transformFunction(
  name: string,
  a: number,
  b: number | undefined,
  c: number | undefined,
  d: number,
  e: number,
  f: number,
): SvgTransform {
  const angle = (a * Math.PI) / 180;
  switch (name) {
    case 'matrix':
      return [a, b ?? 0, c ?? 0, d, e, f];
    case 'translate':
      return [1, 0, 0, 1, a, b ?? 0];
    case 'scale':
      return [a, 0, 0, b ?? a, 0, 0];
    case 'rotate': {
      const x = b ?? 0;
      const y = c ?? 0;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      return [cos, sin, -sin, cos, x - cos * x + sin * y, y - sin * x - cos * y];
    }
    case 'skewX':
      return [1, 0, Math.tan(angle), 1, 0, 0];
    case 'skewY':
      return [1, Math.tan(angle), 0, 1, 0, 0];
    default:
      return IDENTITY;
  }
}

/** The transform that applies `right` first. */
export function multiply(left: SvgTransform, right: SvgTransform): SvgTransform {
  const [a, b, c, d, e, f] = left;
  const [g, h, i, j, k, l] = right;
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}
