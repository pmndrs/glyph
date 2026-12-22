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
  /** What the document uses that is not drawn as it says, each once: elements, properties and paints. */
  readonly unsupported: readonly string[];
}

/**
 * Reads the shapes of an SVG document: `path`, `rect`, `circle`, `ellipse`, `line`, `polyline`, `polygon`, `g`, `use`,
 * `symbol` and nested `svg`, with presentation attributes, inline `style` and `transform`. Text, images, gradients,
 * filters, masks, clip paths and style sheets are not drawn; {@link SvgDocument.unsupported} names those that were met.
 * An element with a mistake in it is drawn as far as it goes, as a browser does, and named there too. It needs no DOM,
 * so it also runs in a worker or on a server.
 */
export function parseSvg(source: string, options: { readonly currentColor?: string } = {}): SvgDocument {
  const root = parseMarkup(source).children.find((element) => element.name === 'svg');
  if (root === undefined) throw new GlyphInputError(['svg'], 'the source has no <svg> element');
  const ids = new Map<string, Element>();
  const unsupported = new Set<string>();
  index(root, ids, unsupported);
  const shapes: SvgShape[] = [];
  const box = numbers(root.attributes.get('viewBox') ?? '');
  const viewBox =
    box.length === 4
      ? { x: box[0]!, y: box[1]!, width: box[2]!, height: box[3]! }
      : {
          x: 0,
          y: 0,
          width: length(root, 'width', 300, { width: 300, height: 150 }),
          height: length(root, 'height', 150, { width: 300, height: 150 }),
        };
  const walk: Walk = { ids, shapes, unsupported, using: new Set(), used: 0 };
  const initial: Style = { ...INITIAL, viewport: viewBox, color: options.currentColor ?? BLACK };
  const style = inherit(root, initial, walk);
  const transform = parseTransform(root.attributes.get('transform'));
  if (style.displayed) for (const child of root.children) draw(child, style, transform, undefined, walk);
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
  /** How many elements were drawn through `use`. */
  used: number;
}

/** What percentages are of: the nearest view box. */
interface Viewport {
  readonly width: number;
  readonly height: number;
}

const BLACK = '#000000';
/** Deeper than any drawing nests, and shallow enough for the call stack. */
const MAX_DEPTH = 1000;
/** A few hundred bytes of `use` elements can name each other into billions of copies. */
const MAX_USED = 100_000;

/** Inherited properties by their SVG names, and the opacity that groups multiply. */
interface Style {
  readonly color: string;
  readonly opacity: number;
  readonly visible: boolean;
  /** Not inherited: `display: none` drops an element with all below it. */
  readonly displayed: boolean;
  readonly viewport: Viewport;
  readonly properties: ReadonlyMap<string, string>;
}

const INITIAL: Omit<Style, 'color' | 'viewport'> = {
  opacity: 1,
  visible: true,
  displayed: true,
  properties: new Map(),
};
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

const NAME = /^[\w:.-]+/;
const ATTRIBUTE = /([\w:.-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g;
/** Markup that holds no element, by how it starts and ends. */
const SKIPPED = [
  ['<!--', '-->'],
  ['<![CDATA[', ']]>'],
  ['<?', '?>'],
] as const;

/** Every character is looked at once or twice, however the markup is broken: a source may come from anywhere. */
function parseMarkup(source: string): Element {
  const document: Element = { name: '', attributes: new Map(), children: [] };
  const open = [document];
  for (let start = source.indexOf('<'); start >= 0; start = source.indexOf('<', start)) {
    const skipped = SKIPPED.find(([opening]) => source.startsWith(opening, start));
    const end = skipped === undefined ? tagEnd(source, start) : source.indexOf(skipped[1], start);
    // The source stops inside this tag, comment or section.
    if (end < 0) break;
    if (source[end] === '<') {
      start = end;
      continue;
    }
    const tag = source.slice(start + 1, end);
    start = end + 1;
    if (skipped !== undefined) continue;
    const closing = tag.startsWith('/');
    const name = NAME.exec(closing ? tag.slice(1) : tag)?.[0];
    if (name === undefined) continue;
    if (closing) {
      const depth = open.findLastIndex((element) => element.name === name);
      if (depth > 0) open.length = depth;
      continue;
    }
    const attributes = new Map<string, string>();
    for (const [, key, double, single] of tag.slice(name.length).matchAll(ATTRIBUTE)) {
      const value = double ?? single;
      if (value !== undefined) attributes.set(key!, decode(value));
    }
    const element: Element = { name, attributes, children: [] };
    open.at(-1)!.children.push(element);
    if (tag.endsWith('/')) continue;
    if (open.length > MAX_DEPTH) throw new GlyphInputError(['svg'], `the elements nest deeper than ${MAX_DEPTH}`);
    open.push(element);
  }
  return document;
}

/**
 * Where the tag, or the document type, that starts at `start` ends: at its `>`, at a `<` when it is no tag after all, or
 * -1 when the source ends first.
 */
function tagEnd(source: string, start: number): number {
  const declaration = source[start + 1] === '!';
  const boundary = declaration ? /["'>[]/g : /["'<>]/g;
  boundary.lastIndex = start + 1;
  for (let found = boundary.exec(source); found !== null; found = boundary.exec(source)) {
    const character = found[0];
    if (character === '<' || character === '>') return found.index;
    // A quoted value, or the declarations inside a document type.
    const closed = source.indexOf(character === '[' ? ']' : character, found.index + 1);
    if (closed < 0) return -1;
    boundary.lastIndex = closed + 1;
  }
  return -1;
}

const ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

function decode(value: string): string {
  return value.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (whole, decimal, hex, name) => {
    if (name !== undefined) return ENTITIES.get(name as string) ?? whole;
    const code = decimal === undefined ? Number.parseInt(hex as string, 16) : Number(decimal);
    return code <= 0x10_ff_ff ? String.fromCodePoint(code) : whole;
  });
}

/** Finds the elements with an `id`, and style sheets wherever they are. */
function index(element: Element, ids: Map<string, Element>, unsupported: Set<string>): void {
  const id = element.attributes.get('id');
  if (id !== undefined && !ids.has(id)) ids.set(id, element);
  if (element.name === 'style') unsupported.add('style');
  for (const child of element.children) index(child, ids, unsupported);
}

function inherit(element: Element, parent: Style, walk: Walk): Style {
  const declared = new Map<string, string>();
  const declare = (name: string, value: string) => {
    const stated = value.replace(/!\s*important\s*$/i, '').trim();
    if (stated !== '') declared.set(name, stated);
  };
  for (const [name, value] of element.attributes) declare(name, value);
  // An inline style outranks the presentation attribute of the same name.
  for (const declaration of (element.attributes.get('style') ?? '').split(';')) {
    const colon = declaration.indexOf(':');
    const name = declaration.slice(0, Math.max(colon, 0)).trim();
    if (name === 'transform' || name === 'transform-origin') walk.unsupported.add(`style ${name}`);
    else if (name !== '') declare(name, declaration.slice(colon + 1));
  }
  for (const name of ['clip-path', 'mask', 'filter']) {
    if ((declared.get(name) ?? 'none') !== 'none') walk.unsupported.add(name);
  }
  const properties = new Map(parent.properties);
  for (const name of INHERITED) {
    const value = declared.get(name);
    if (value !== undefined && value !== 'inherit') properties.set(name, value);
  }
  if (declared.has('pathLength') && properties.has('stroke-dasharray')) walk.unsupported.add('pathLength');
  const vectorEffect = declared.get('vector-effect');
  // Not inherited: every element states its own.
  if (vectorEffect === undefined) properties.delete('vector-effect');
  else properties.set('vector-effect', vectorEffect);
  const visibility = declared.get('visibility') ?? 'inherit';
  const color = declared.get('color') ?? 'inherit';
  return {
    color: /^(?:inherit|currentcolor)$/i.test(color) ? parent.color : color,
    opacity: parent.opacity * fraction(declared.get('opacity')),
    visible: visibility === 'inherit' ? parent.visible : visibility !== 'hidden' && visibility !== 'collapse',
    displayed: declared.get('display') !== 'none',
    viewport: parent.viewport,
    properties,
  };
}

const NOT_PAINTED = new Set(['defs', 'title', 'desc', 'metadata', 'symbol', 'style']);

function draw(element: Element, parent: Style, matrix: SvgTransform, group: string | undefined, walk: Walk): void {
  const { name, attributes } = element;
  if (NOT_PAINTED.has(name) || name.includes(':')) return;
  const style = inherit(element, parent, walk);
  if (!style.displayed) return;
  if (walk.using.size > 0 && (walk.used += 1) > MAX_USED) {
    throw new GlyphInputError(['svg'], `the document draws more than ${MAX_USED} elements through use`);
  }
  const transform = multiply(matrix, parseTransform(attributes.get('transform')));
  const id = attributes.get('id') ?? group;
  const placed = () => {
    const at = [length(element, 'x', 0, style.viewport), length(element, 'y', 0, style.viewport)] as const;
    return multiply(transform, [1, 0, 0, 1, ...at]);
  };
  if (name === 'g' || name === 'a') {
    for (const child of element.children) draw(child, style, transform, id, walk);
    return;
  }
  if (name === 'switch') {
    // The first child without a condition; what a condition asks for is not known here.
    const chosen = element.children.find(
      (child) => !['requiredExtensions', 'systemLanguage'].some((condition) => child.attributes.has(condition)),
    );
    if (chosen !== undefined) draw(chosen, style, transform, id, walk);
    return;
  }
  if (name === 'svg') {
    drawViewport(element, element, style, placed(), id, walk);
    return;
  }
  if (name === 'use') {
    const reference = (attributes.get('href') ?? attributes.get('xlink:href') ?? '').trim();
    if (reference !== '' && !reference.startsWith('#')) walk.unsupported.add('use of another file');
    const target = walk.ids.get(reference.slice(1));
    if (target === undefined || walk.using.has(target)) return;
    if (walk.using.size >= MAX_DEPTH / 10) throw new GlyphInputError(['svg'], 'the use elements nest too deep');
    walk.using.add(target);
    if (target.name === 'symbol') {
      drawViewport(target, element, inherit(target, style, walk), placed(), id, walk);
    } else draw(target, style, placed(), id, walk);
    walk.using.delete(target);
    return;
  }
  const outline = elementPath(element, style.viewport, walk);
  if (outline === undefined) {
    walk.unsupported.add(name);
    return;
  }
  if (!style.visible || outline.segments.length === 0) return;
  const shape = resolveShape(element, outline, transform, id, style, walk);
  if (shape.fill !== undefined || shape.stroke !== undefined) walk.shapes.push(shape);
}

/** Draws what an element with a view box holds, fitted into the size `sized` gives it. */
function drawViewport(
  element: Element,
  sized: Element,
  style: Style,
  matrix: SvgTransform,
  id: string | undefined,
  walk: Walk,
): void {
  const size = (name: 'width' | 'height') =>
    length(sized.attributes.has(name) ? sized : element, name, style.viewport[name], style.viewport);
  const outer = { width: size('width'), height: size('height') };
  const [x, y, width = 0, height = 0] = numbers(element.attributes.get('viewBox') ?? '');
  const boxed = width > 0 && height > 0;
  const viewport = boxed ? { width, height } : outer;
  const inner = boxed
    ? multiply(matrix, fit(x!, y!, viewport, outer, element.attributes.get('preserveAspectRatio') ?? ''))
    : matrix;
  for (const child of element.children) draw(child, { ...style, viewport }, inner, id, walk);
}

/** SVG 2, section 8.2: the transform from a view box into the room it is given. */
function fit(x: number, y: number, box: Viewport, room: Viewport, aspect: string): SvgTransform {
  const across = room.width / box.width;
  const down = room.height / box.height;
  if (/^\s*none/.test(aspect)) return [across, 0, 0, down, -x * across, -y * down];
  const scale = /slice/.test(aspect) ? Math.max(across, down) : Math.min(across, down);
  const [, alongX = 'Mid', alongY = 'Mid'] = /x(Min|Mid|Max)Y(Min|Mid|Max)/.exec(aspect) ?? [];
  const share = (align: string) => (align === 'Min' ? 0 : align === 'Max' ? 1 : 0.5);
  const left = (room.width - box.width * scale) * share(alongX);
  const top = (room.height - box.height * scale) * share(alongY);
  return [scale, 0, 0, scale, left - x * scale, top - y * scale];
}

/** What is written as a color is: `#` and digits, a name, or a function. */
const COLOR = /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgb|hsl)a?\([^()]*\)|(?:hwb|lab|lch|oklab|oklch|color)\([^()]*\))$/i;

function resolveShape(
  element: Element,
  outline: ShapePath,
  transform: SvgTransform,
  id: string | undefined,
  style: Style,
  walk: Walk,
): SvgShape {
  const property = (name: string, initial: string) => style.properties.get(name) ?? initial;
  /** A color to paint with; undefined where nothing is painted or what is asked for is not known here. */
  const solid = (value: string): string | undefined => {
    if (value === 'none' || value === 'transparent') return undefined;
    const color = /^currentcolor$/i.test(value) ? style.color : value;
    if (COLOR.test(color)) return color;
    walk.unsupported.add(color);
    return undefined;
  };
  const paint = (name: string, initial: string): string | undefined => {
    const value = property(name, initial);
    if (!value.startsWith('url(')) return solid(value);
    walk.unsupported.add('gradient');
    // The first stop stands in for a gradient, then the paint's own fallback color.
    const [, reference, fallback] = /^url\(["']?#([^"')]+)["']?\)\s*(.*)$/.exec(value) ?? [];
    return solid(firstStop(walk.ids.get(reference ?? ''), walk.ids) ?? (fallback || 'none'));
  };
  const cap = property('stroke-linecap', 'butt');
  const join = property('stroke-linejoin', 'miter');
  const strokeWidth = Math.max(relative(property('stroke-width', '1'), 1, diagonal(style.viewport)), 0);
  const dashes = numbers(property('stroke-dasharray', 'none')).map(Math.abs);
  if (dashes.length > 2) walk.unsupported.add('stroke-dasharray of more than two lengths');
  const dash = dashes[0] ?? 0;
  const gap = dashes[1] ?? dash;
  return {
    id,
    classNames: (element.attributes.get('class') ?? '').split(/\s+/).filter(Boolean),
    path: outline,
    transform,
    fill: element.name === 'line' ? undefined : paint('fill', BLACK),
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
    return inline?.trim() ?? stop.attributes.get('stop-color')?.trim() ?? BLACK;
  }
  const reference = gradient.attributes.get('href') ?? gradient.attributes.get('xlink:href');
  return firstStop(ids.get(reference?.replace(/^#/, '') ?? ''), ids, depth + 1);
}

function elementPath(element: Element, viewport: Viewport, walk: Walk): ShapePath | undefined {
  const at = (name: string, initial = 0) => length(element, name, initial, viewport);
  // What was drawn before a mistake stays, as SVG 2 asks in section 9.5.4.
  const drawn = (write: (pen: ShapePen) => unknown) =>
    path((pen) => {
      try {
        write(pen);
      } catch (error) {
        if (!(error instanceof GlyphInputError)) throw error;
        walk.unsupported.add(`malformed ${element.name}`);
      }
    });
  switch (element.name) {
    case 'path': {
      const data = element.attributes.get('d')?.trim() ?? 'none';
      return drawn((pen) => data !== 'none' && pen.svg(data));
    }
    case 'rect': {
      const width = at('width');
      const height = at('height');
      if (width <= 0 || height <= 0) return path('');
      const rx = Math.min(Math.max(at('rx', at('ry')), 0), width / 2);
      const ry = Math.min(Math.max(at('ry', at('rx')), 0), height / 2);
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
  rx: number,
  ry: number,
): void {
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

function number(value: string | undefined, initial: number): number {
  const parsed = Number.parseFloat(value ?? '');
  return Number.isFinite(parsed) ? parsed : initial;
}

/** A CSS length in user units, a percentage being of `whole`; other units are read as their number. */
function relative(value: string | undefined, initial: number, whole: number): number {
  const parsed = number(value, initial);
  return value?.trim().endsWith('%') === true ? (parsed / 100) * whole : parsed;
}

const ACROSS = new Set(['x', 'cx', 'rx', 'x1', 'x2', 'width']);
const DOWN = new Set(['y', 'cy', 'ry', 'y1', 'y2', 'height']);

const diagonal = ({ width, height }: Viewport): number => Math.hypot(width, height) / Math.SQRT2;

function length(element: Element, name: string, initial: number, viewport: Viewport): number {
  const whole = ACROSS.has(name) ? viewport.width : DOWN.has(name) ? viewport.height : diagonal(viewport);
  return relative(element.attributes.get(name), initial, whole);
}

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
  // Numbers past what a matrix holds make it one that places nothing.
  return result.every(Number.isFinite) ? result : IDENTITY;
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
