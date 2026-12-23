/**
 * Gradients held against the browser's own: shapes against Canvas 2D, and SVG documents against the browser's drawing
 * of the same source. Each reference is drawn eight times larger. A pixel is right when each of its channels lies
 * between the least and the most the browser has inside it, give or take {@link TOLERANCE}.
 */
import { path, type ShapeGradient } from '@pmndrs/glyph/shape';

import type { ShapeCaseResult, ShapeProofProperties, ShapeProofRenderer } from './shape-proof-contract.ts';
import { show, SIZE } from './shape-proof-pixels.ts';

/**
 * Pixels allowed to be wrong. Half a percent of coverage on black is 15 of 255 once encoded, which a pixel or two at an
 * edge is off by. A translucent stroke is denser inside a sharp corner, where two pieces of it cover the same pixels.
 */
const ALLOWED: Readonly<Record<string, number>> = { 'SVG, on a stroke': 150 };
const FINER = 8;
const TOLERANCE = 4;

const stops = [
  { offset: 0, color: '#ff2200' },
  { offset: 0.4, color: '#22cc44' },
  { offset: 0.4, color: '#ffee00' },
  { offset: 0.9, color: '#0033ff' },
];
const faded = [
  { offset: 0, color: '#ff0000' },
  { offset: 0.5, color: '#00ff00', opacity: 0.2 },
  { offset: 1, color: '#0000ff', opacity: 0.7 },
];
const square = path('M10 10H180V180H10Z');
const linear: ShapeGradient<string> = { type: 'linear', from: [30, 20], to: [150, 120], stops };

const SHAPES: Readonly<Record<string, ShapeProofProperties>> = {
  'linear with an edge': { path: square, fill: linear },
  'linear, translucent': { path: square, fill: { ...linear, stops: faded }, opacity: 0.8 },
  'linear, transformed': { path: square, fill: { ...linear, transform: [0.6, 0.3, -0.5, 1, 70, 10] } },
  radial: { path: square, fill: { type: 'radial', center: [90, 100], radius: 70, stops } },
  'radial off centre': {
    path: square,
    fill: { type: 'radial', center: [90, 100], radius: 80, focus: [60, 70], focusRadius: 12, stops: faded },
  },
  'radial between two circles apart': {
    path: square,
    fill: { type: 'radial', center: [130, 120], radius: 40, focus: [50, 50], focusRadius: 10, stops },
  },
  'radial of a narrowing cone': {
    path: square,
    fill: { type: 'radial', center: [140, 60], radius: 8, focus: [60, 110], focusRadius: 45, stops },
  },
  'radial of two equal circles': {
    path: square,
    fill: { type: 'radial', center: [140, 110], radius: 30, focus: [50, 80], focusRadius: 30, stops },
  },
  sweep: { path: square, fill: { type: 'sweep', center: [90, 80], stops } },
  'sweep from an angle': {
    path: square,
    // Canvas 2D turns the whole gradient; here the plane is turned instead.
    fill: { type: 'sweep', center: [0, 0], stops: faded, transform: [0, 1, -1, 0, 90, 80] },
  },
  'fill and stroke': {
    path: path('M30 150C30 -20 80 210 112 96S160 20 170 120Z'),
    fill: { ...linear, stops: faded },
    stroke: { type: 'radial', center: [96, 96], radius: 90, stops },
    strokeWidth: 12,
    strokeJoin: 'round',
  },
  'dashed stroke': {
    path: path('M16 96C48 -20 80 210 112 96S160 20 176 120'),
    fill: null,
    stroke: linear,
    strokeWidth: 14,
    strokeDash: [18, 12],
  },
};

const S = '<stop offset="0" stop-color="#ff2200"/><stop offset=".6" stop-color="#22cc44"/>';
const T = `${S}<stop offset="100%" stop-color="blue" stop-opacity=".3"/>`;
const rect = 'x="20" y="30" width="140" height="90"';
const blob = 'M30 150C30 -20 80 210 112 96S160 20 170 120Z';
/** The definitions and the drawn elements of each document. */
const DRAWINGS: Readonly<Record<string, readonly [defs: string, drawn: string]>> = {
  'linear across the box': [`<linearGradient id="a">${T}</linearGradient>`, `<rect ${rect} fill="url(#a)"/>`],
  'linear in user units': [
    `<linearGradient id="a" gradientUnits="userSpaceOnUse" x1="30" y1="20%" x2="60%" y2="150">${T}</linearGradient>`,
    `<path d="${blob}" fill="url(#a)"/>`,
  ],
  'linear, slanted in a flat box': [
    `<linearGradient id="a" x2="1" y2="1">${T}</linearGradient>`,
    '<rect x="10" y="60" width="170" height="40" fill="url(#a)"/>',
  ],
  'linear, repeated': [
    `<linearGradient id="a" x1="20%" x2="45%" y2=".1" spreadMethod="repeat">${T}</linearGradient>`,
    `<rect ${rect} fill="url(#a)"/>`,
  ],
  'linear, reflected': [
    `<linearGradient id="a" x1="20%" x2="45%" y2=".1" spreadMethod="reflect">${T}</linearGradient>`,
    `<rect ${rect} fill="url(#a)"/>`,
  ],
  'linear, repeated between inner stops': [
    '<linearGradient id="a" x2=".4" spreadMethod="repeat"><stop offset=".3" stop-color="red"/><stop offset=".7" stop-color="blue"/></linearGradient>',
    `<rect ${rect} fill="url(#a)"/>`,
  ],
  'linear, turned': [
    `<linearGradient id="a" gradientTransform="rotate(30 .5 .5) scale(.7)">${T}</linearGradient>`,
    `<rect ${rect} fill="url(#a)"/>`,
  ],
  radial: [`<radialGradient id="a">${T}</radialGradient>`, `<path d="${blob}" fill="url(#a)"/>`],
  'radial with a focus': [
    `<radialGradient id="a" cx=".4" cy=".5" r=".4" fx=".25" fy=".4" fr=".05">${T}</radialGradient>`,
    `<rect ${rect} fill="url(#a)"/>`,
  ],
  'radial with a focus outside': [
    `<radialGradient id="a" gradientUnits="userSpaceOnUse" cx="110" cy="90" r="30" fx="50" fy="60">${T}</radialGradient>`,
    `<rect ${rect} fill="url(#a)"/>`,
  ],
  'radial, repeated': [
    `<radialGradient id="a" r=".15" fx=".45" spreadMethod="repeat">${T}</radialGradient>`,
    `<rect ${rect} fill="url(#a)"/>`,
  ],
  'radial, reflected and skewed': [
    `<radialGradient id="a" r=".2" spreadMethod="reflect" gradientTransform="skewX(20)">${T}</radialGradient>`,
    `<rect ${rect} fill="url(#a)"/>`,
  ],
  'stops and points of another gradient': [
    `<linearGradient id="c">${T}</linearGradient><linearGradient id="b" href="#c" x2="0" y2="1"/><linearGradient id="a" xlink:href="#b" spreadMethod="repeat" y2=".4"/>`,
    `<rect ${rect} fill="url(#a)"/>`,
  ],
  'a radial with the stops of a linear': [
    `<linearGradient id="c">${T}</linearGradient><radialGradient id="a" href="#c"/>`,
    `<rect ${rect} fill="url(#a)"/>`,
  ],
  'on a stroke': [
    `<linearGradient id="a" y2="1">${T}</linearGradient>`,
    `<path d="${blob}" fill="none" stroke="url(#a)" stroke-width="14"/>`,
  ],
  'on a line without height, which paints nothing': [
    `<linearGradient id="a">${T}</linearGradient>`,
    '<path d="M20 60H160" stroke="url(#a)" stroke-width="14"/><path d="M20 90H160" stroke="#fff" stroke-width="4"/>',
  ],
  'inside transforms': [
    `<linearGradient id="a" x2="1" y2="1">${T}</linearGradient>`,
    `<g transform="translate(60 -10) rotate(25) skewX(15)"><rect ${rect} fill="url(#a)" opacity=".7"/></g>`,
  ],
  'styled stops, currentColor and falling offsets': [
    '<g color="#ffaa00"><linearGradient id="a"><stop style="stop-color: currentColor"/><stop offset=".6" stop-color="blue"/><stop offset=".2" stop-color="lime" style="stop-opacity: 60%"/></linearGradient></g>',
    `<rect ${rect} fill="url(#a)"/>`,
  ],
  'gradients that come to one color or nothing': [
    `<linearGradient id="a"><stop offset=".5" stop-color="#22cc44" stop-opacity=".5"/></linearGradient><linearGradient id="b" x2="0">${T}</linearGradient><radialGradient id="c" r="0">${T}</radialGradient><linearGradient id="d"/>`,
    ['a', 'b', 'c', 'd', 'gone']
      .map(
        (id, index) =>
          `<rect x="10" y="${10 + index * 34}" width="150" height="26" fill="url(#${id})${id === 'd' ? ' #ff00ff' : ''}"/>`,
      )
      .join('') + '<rect x="165" y="10" width="20" height="160" fill="url(#gone) #ffee00"/>',
  ],
};

const encode = (value: number) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);
const decode = (value: number) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);

export async function compareGradients(renderer: ShapeProofRenderer): Promise<ShapeCaseResult[]> {
  const results: ShapeCaseResult[] = [];
  const compare = (
    name: string,
    actual: Uint8ClampedArray,
    draw: (context: OffscreenCanvasRenderingContext2D) => void,
  ) => results.push(difference(`gradient: ${name}`, actual, draw, renderer.blendsLinearly, ALLOWED[name] ?? 2));
  for (const [name, shape] of Object.entries(SHAPES)) {
    compare(name, await renderer.paint(shape), (context) => drawShape(context, shape));
  }
  const { 'fill and stroke': both, sweep } = SHAPES as Record<string, ShapeProofProperties>;
  const plain: ShapeProofProperties = { path: square };
  const styles = { stroke: null, strokeWidth: 1, strokeJoin: 'miter' } as const;
  compare('given to a shape of one color', await renderer.paint({ ...plain, ...styles }, both), (context) =>
    drawShape(context, both!),
  );
  compare('of other stops than before', await renderer.paint({ ...sweep!, ...styles }, both), (context) =>
    drawShape(context, both!),
  );
  compare('taken back', await renderer.paint(both!, { ...plain, fill: '#ffffff', ...styles }), (context) =>
    drawShape(context, plain),
  );
  for (const [name, [defs, drawn]] of Object.entries(DRAWINGS)) {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE * FINER}" height="${SIZE * FINER}"><defs>${defs}</defs>${drawn}</svg>`;
    const image = new Image();
    image.src = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml' }));
    await image.decode();
    compare(`SVG, ${name}`, await renderer.paint(source), (context) => {
      context.resetTransform();
      context.drawImage(image, 0, 0);
    });
  }
  return results;
}

function drawShape(context: OffscreenCanvasRenderingContext2D, shape: ShapeProofProperties): void {
  const outline = new Path2D();
  const { segments, contourEnds, closed } = shape.path;
  let segment = 0;
  for (const [contour, end] of contourEnds.entries()) {
    outline.moveTo(segments[segment * 6]!, segments[segment * 6 + 1]!);
    for (; segment < end; segment += 1) {
      const [, , x1, y1, x2, y2] = segments.subarray(segment * 6, segment * 6 + 6);
      outline.quadraticCurveTo(x1!, y1!, x2!, y2!);
    }
    if (closed[contour] === 1) outline.closePath();
  }
  context.globalAlpha = shape.opacity ?? 1;
  context.lineWidth = shape.strokeWidth ?? 1;
  context.lineJoin = shape.strokeJoin ?? 'miter';
  context.setLineDash([...(shape.strokeDash ?? [])]);
  for (const part of ['fill', 'stroke'] as const) {
    const paint = shape[part] === undefined ? (part === 'fill' ? '#ffffff' : null) : shape[part];
    if (paint === null) continue;
    // The gradient's plane may be turned under the outline, so the outline becomes a clip or a mask.
    const layer = new OffscreenCanvas(SIZE * FINER, SIZE * FINER).getContext('2d')!;
    layer.setTransform(context.getTransform());
    Object.assign(layer, { lineWidth: context.lineWidth, lineJoin: context.lineJoin });
    layer.setLineDash(context.getLineDash());
    if (part === 'fill') layer.fill(outline);
    else layer.stroke(outline);
    layer.globalCompositeOperation = 'source-in';
    if (typeof paint !== 'string' && paint.transform !== undefined) layer.transform(...paint.transform);
    layer.fillStyle = typeof paint === 'string' ? paint : canvasGradient(layer, paint);
    layer.fillRect(-1e4, -1e4, 2e4, 2e4);
    context.save();
    context.resetTransform();
    context.drawImage(layer.canvas, 0, 0);
    context.restore();
  }
}

function canvasGradient(context: OffscreenCanvasRenderingContext2D, gradient: ShapeGradient<string>): CanvasGradient {
  let made: CanvasGradient;
  if (gradient.type === 'linear') made = context.createLinearGradient(...gradient.from, ...gradient.to);
  else if (gradient.type === 'sweep') made = context.createConicGradient(0, ...gradient.center);
  else {
    const { center, radius, focus = center, focusRadius = 0 } = gradient;
    made = context.createRadialGradient(...focus, focusRadius, ...center, radius);
  }
  for (const { offset, color, opacity = 1 } of gradient.stops) {
    made.addColorStop(
      offset,
      `${color}${Math.round(opacity * 255)
        .toString(16)
        .padStart(2, '0')}`,
    );
  }
  return made;
}

function difference(
  name: string,
  actual: Uint8ClampedArray,
  draw: (context: OffscreenCanvasRenderingContext2D) => void,
  linearly: boolean,
  allowed: number,
): ShapeCaseResult {
  const context = new OffscreenCanvas(SIZE * FINER, SIZE * FINER).getContext('2d', { willReadFrequently: true })!;
  context.scale(FINER, FINER);
  draw(context);
  const { data } = context.getImageData(0, 0, SIZE * FINER, SIZE * FINER);
  const expected = new Uint8ClampedArray(actual.length).fill(255);
  let worst = 0;
  let wrong = 0;
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      let off = 0;
      for (let channel = 0; channel < 3; channel += 1) {
        let [least, most, sum] = [255, 0, 0];
        for (let sample = 0; sample < FINER ** 2; sample += 1) {
          const row = y * FINER + Math.floor(sample / FINER);
          const at = (row * SIZE * FINER + x * FINER + (sample % FINER)) * 4;
          const alpha = data[at + 3]! / 255;
          const color = data[at + channel]! / 255;
          const value = 255 * (linearly ? encode(decode(color) * alpha) : color * alpha);
          least = Math.min(least, value);
          most = Math.max(most, value);
          sum += value;
        }
        const value = actual[(y * SIZE + x) * 4 + channel]!;
        expected[(y * SIZE + x) * 4 + channel] = sum / FINER ** 2;
        off = Math.max(off, least - value, value - most);
      }
      worst = Math.max(worst, off);
      if (off > TOLERANCE) wrong += 1;
    }
  }
  show(name, actual, expected);
  return { name, worst: Math.round(worst * 10) / 10, wrong, allowed, inkError: 0 };
}
