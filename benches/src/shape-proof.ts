/**
 * Draws vector shapes with Glyph and with the browser's own Canvas 2D at the same pixels and compares their coverage.
 * Canvas 2D shares no code with Glyph, so it is the reference for fills, joins, caps and dashes.
 */
import { parseSvg, path, type ShapeCap, type ShapeJoin, type ShapePath } from '@pmndrs/glyph/shape';

import { compareGradients } from './shape-proof-gradients.ts';
import type {
  ShapeCaseResult,
  ShapeProofProperties,
  ShapeProofRenderer,
  ShapeProofReport,
  ShapeProofTilt,
} from './shape-proof-contract.ts';
import { difference, pixelsOf, SIZE } from './shape-proof-pixels.ts';

/** The reference is drawn this much larger and averaged down: at one pixel, Canvas 2D's antialiasing is a rough guess. */
const SUPERSAMPLE = 8;
/** Seeds up to 600 where Canvas 2D cuts holes into the inside of a stroke's own corner. */
const CANVAS_IS_WRONG = new Set([6, 181, 206]);

const search = new URLSearchParams(location.search);
const backend = search.get('backend') === 'webgl' ? 'webgl' : 'webgpu';

/** The integrations that draw the cases. Each loads by itself, as an application would load it. */
const RENDERERS: Readonly<Record<string, () => Promise<ShapeProofRenderer>>> = {
  three: async () =>
    (await import('./shape-proof-three.ts')).createThreeRenderer(await import('@pmndrs/glyph/three/shape'), backend),
  'three-typegpu': async () =>
    (await import('./shape-proof-three.ts')).createThreeRenderer(
      await import('@pmndrs/glyph/three/typegpu/shape'),
      backend,
    ),
  typegpu: async () => (await import('./shape-proof-typegpu.ts')).createTypeGpuRenderer(),
  pixi3d: async () => (await import('./shape-proof-pixi3d.ts')).createPixi3DRenderer(backend),
};

interface ShapeCase {
  readonly name: string;
  readonly d: string;
  readonly fillRule?: 'nonzero' | 'evenodd';
  readonly fill?: boolean;
  readonly width?: number;
  readonly join?: ShapeJoin;
  readonly cap?: ShapeCap;
  readonly dash?: readonly [number, number];
  readonly dashOffset?: number;
  readonly alpha?: number;
  /** Pixels allowed to differ by more than a quarter, where the two draw differently on purpose. */
  readonly allowed?: number;
}

const STAR = 'M96 12L146 170L12 72H180L46 170Z';
const WAVE = 'M16 96C48 -20 80 210 112 96S160 20 176 120';
const ZIGZAG = 'M20 150L60 40L90 150L130 30L170 160';
/** Stroke widths, in units, that run the sides of a letter into one another. */
const WIDE = [2, 6, 10] as const;
/** Closed curved outlines 14 units tall, as letters are. */
const LETTERS = {
  S: 'M9 3.5Q8.5 0 5 0Q.5 0 .5 4Q.5 7 4.5 8Q7 8.6 7 10.5Q7 12.6 5 12.6Q2.6 12.6 2 9.8L0 10.2Q.6 14 5 14Q9.4 14 9.4 10.3Q9.4 7 5.4 6Q2.9 5.4 2.9 3.8Q2.9 1.6 5 1.6Q6.8 1.6 7.2 4Z',
  G: 'M9.6 4.2C9 1.4 7.2 0 5 0C2 0 0 2.8 0 7S2 14 5.2 14C7.4 14 9 13 10 11.6V6.6H5.4V8.6H7.6V10.8C7 11.6 6.2 12 5.2 12C3.4 12 2.4 10 2.4 7S3.4 2 5 2C6.4 2 7.2 3 7.4 4.6Z',
  O: 'M5 0C8 0 10 3 10 7S8 14 5 14S0 11 0 7S2 0 5 0ZM5 2C3.5 2 2.5 4 2.5 7S3.5 12 5 12S7.5 10 7.5 7S6.5 2 5 2Z',
};
const joins = ['miter', 'round', 'bevel'] as const;
const caps = ['butt', 'round', 'square'] as const;

const CASES: readonly ShapeCase[] = [
  { name: 'fill rect on half pixels', d: 'M20.5 20.5H150.5V120.5H20.5Z', fill: true },
  { name: 'fill star nonzero', d: STAR, fill: true },
  { name: 'fill star evenodd', d: STAR, fill: true, fillRule: 'evenodd' },
  { name: 'fill ring', d: 'M96 10A86 86 0 1 1 95.9 10ZM96 50A46 46 0 1 0 96.1 50Z', fill: true },
  { name: 'fill open contour', d: 'M20 20L170 60L60 170', fill: true },
  { name: 'fill cubic', d: 'M20 170C20 20 60 20 96 96S172 172 172 20V170Z', fill: true },
  { name: 'fill hairline sliver', d: 'M10 10L180 171L180 172L10 11Z', fill: true },
  ...joins.map((join) => ({ name: `stroke zigzag ${join}`, d: ZIGZAG, width: 14, join })),
  ...joins.map((join) => ({ name: `stroke closed triangle ${join}`, d: 'M40 150L96 40L152 150Z', width: 18, join })),
  ...caps.map((cap) => ({ name: `stroke curve cap ${cap}`, d: WAVE, width: 12, cap })),
  ...caps.map((cap) => ({
    name: `dash ${cap}`,
    d: WAVE,
    width: 6,
    cap,
    dash: [16, 14] as const,
    dashOffset: 5,
    // Canvas squares a dash off along its tangent; here the cap keeps following the curve.
    ...(cap === 'square' ? { allowed: 20 } : {}),
  })),
  { name: 'stroke circle', d: 'M176 96A80 80 0 1 1 16 96A80 80 0 1 1 176 96Z', width: 5 },
  { name: 'stroke hairline', d: WAVE, width: 0.5 },
  { name: 'stroke translucent zigzag', d: ZIGZAG, width: 14, join: 'round', cap: 'round', alpha: 0.5 },
  { name: 'stroke translucent curve', d: WAVE, width: 12, alpha: 0.5 },
  { name: 'stroke sharp miter falls back to bevel', d: 'M20 80L170 96L20 112', width: 12, join: 'miter' },
];

try {
  const name = search.get('renderer') ?? 'three';
  const create = RENDERERS[name];
  if (create === undefined) throw new Error(`no shape renderer is called ${name}`);
  const renderer = await create();
  const gradients = await compareGradients(renderer);
  const cases: ShapeCaseResult[] = [];
  for (const entry of CASES) cases.push(await compare(renderer, entry));
  cases.push(...(await wideStrokes(renderer)));
  const seeds = Number(search.get('seeds') ?? 60);
  for (let seed = 1; seed <= seeds; seed += 1) {
    if (!CANVAS_IS_WRONG.has(seed)) cases.push(await compare(renderer, randomCase(seed)));
  }
  const svg = await compareSvg(renderer);
  const behaviour = { ...(await views(renderer)), ...(await renderer.behaviours()) };
  const report: ShapeProofReport = { backend, cases, svg, gradients, behaviour, errors: renderer.errors };
  Object.assign(window, { shapeProof: report });
} catch (error) {
  Object.assign(window, {
    shapeProof: { failed: error instanceof Error ? (error.stack ?? error.message) : String(error) },
  });
}

/**
 * Strokes wide enough for the pieces of a contour to run over one another, where a pixel on a line dividing two of them
 * could be left out by both. Canvas 2D leaves holes of its own in these, so they are judged by distance to the path.
 */
async function wideStrokes(renderer: ShapeProofRenderer): Promise<ShapeCaseResult[]> {
  const results: ShapeCaseResult[] = [];
  const size = 520;
  const scale = 20;
  for (const [letter, d] of Object.entries(LETTERS)) {
    const outline = path(d);
    for (const shift of [0, 0.013, 0.031]) {
      const origin = 7 + shift;
      const distances = distancesTo(outline, size, scale, origin);
      for (const width of WIDE) {
        const wide = properties({ name: '', d, width, join: 'round' });
        const actual = await renderer.draw(wide, { size, scale, origin });
        const expected = new Uint8ClampedArray(actual.length).fill(255);
        for (const [index, distance] of distances.entries()) {
          const covered = Math.min(Math.max((width / 2 - distance) * scale + 0.5, 0), 1);
          expected.fill(Math.round(covered * 255), index * 4, index * 4 + 3);
        }
        const holes = expected.filter((value, at) => at % 4 === 0 && value === 255 && actual[at] === 0).length;
        const compared = difference(`stroke ${width} units wide around ${letter} at ${shift}`, actual, expected);
        // Where the edges of two contours graze each other their coverages add up, which the distance to one misses.
        // A covered pixel that nothing painted is never that.
        results.push(holes === 0 ? compared : { ...compared, name: `${compared.name}, ${holes} holes`, allowed: 0 });
      }
    }
  }
  return results;
}

/**
 * How far each pixel's centre lies from a path. A block of pixels that no edge of a {@link WIDE} stroke comes near takes
 * the distance of its middle, which is as good there and spares most of the work.
 */
function distancesTo(outline: ShapePath, size: number, scale: number, origin: number): Float64Array {
  const block = 4;
  const distances = new Float64Array(size * size);
  const at = (x: number, y: number) => outline.distanceTo(x / scale - origin, y / scale - origin);
  for (let index = 0; index < (size / block) ** 2; index += 1) {
    const left = (index % (size / block)) * block;
    const top = Math.floor(index / (size / block)) * block;
    const middle = at(left + block / 2, top + block / 2);
    const plain = WIDE.every((width) => Math.abs(width / 2 - middle) * scale > block);
    for (let y = top; y < top + block; y += 1) {
      for (let x = left; x < left + block; x += 1) distances[y * size + x] = plain ? middle : at(x + 0.5, y + 0.5);
    }
  }
  return distances;
}

/** A drawing nobody chose: any outline, painted any way. The seed in its name draws it again. */
function randomCase(seed: number): ShapeCase {
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  const at = () => (16 + random() * (SIZE - 32)).toFixed(2);
  const pick = <Value>(values: readonly Value[]): Value => values[Math.floor(random() * values.length)]!;
  let d = '';
  for (let contour = 1 + Math.floor(random() * 2); contour > 0; contour -= 1) {
    d += `M${at()} ${at()}`;
    for (let segment = 1 + Math.floor(random() * 5); segment > 0; segment -= 1) {
      d += pick([
        () => `L${at()} ${at()}`,
        () => `Q${at()} ${at()} ${at()} ${at()}`,
        () => `C${at()} ${at()} ${at()} ${at()} ${at()} ${at()}`,
      ])();
    }
    if (random() < 0.5) d += 'Z';
  }
  const filled = random() < 0.4;
  return {
    name: `random ${seed} ${d}`,
    d,
    fill: filled,
    // Where edges cross within a pixel, their coverages are combined, not their areas.
    allowed: 10,
    fillRule: pick(['nonzero', 'evenodd']),
    ...(filled ? {} : { width: 0.5 + random() * 14, join: pick(joins), cap: pick(caps) }),
  };
}

/** Draws with Canvas 2D and averages each pixel's {@link SUPERSAMPLE}² samples. */
function referencePixels(draw: (context: CanvasRenderingContext2D) => void): Uint8ClampedArray {
  const large = pixelsOf(draw, SUPERSAMPLE);
  const result = new Uint8ClampedArray(SIZE * SIZE * 4).fill(255);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      let sum = 0;
      for (let row = 0; row < SUPERSAMPLE; row += 1) {
        const start = (y * SUPERSAMPLE + row) * SIZE * SUPERSAMPLE + x * SUPERSAMPLE;
        for (let column = 0; column < SUPERSAMPLE; column += 1) sum += large[(start + column) * 4]!;
      }
      result.fill(Math.round(sum / SUPERSAMPLE ** 2), (y * SIZE + x) * 4, (y * SIZE + x) * 4 + 3);
    }
  }
  return result;
}

function properties(entry: ShapeCase): ShapeProofProperties {
  return {
    path: path(entry.d),
    fill: entry.fill === true ? '#ffffff' : null,
    fillRule: entry.fillRule ?? 'nonzero',
    stroke: entry.width === undefined ? null : '#ffffff',
    strokeWidth: entry.width ?? 1,
    strokeJoin: entry.join ?? 'miter',
    strokeCap: entry.cap ?? 'butt',
    strokeDash: entry.dash ?? null,
    strokeDashOffset: entry.dashOffset ?? 0,
    opacity: entry.alpha ?? 1,
  };
}

function reference(entry: ShapeCase): Uint8ClampedArray {
  return referencePixels((context) => {
    const outline = new Path2D(entry.d);
    context.globalAlpha = entry.alpha ?? 1;
    context.fillStyle = context.strokeStyle = '#fff';
    if (entry.fill === true) context.fill(outline, entry.fillRule ?? 'nonzero');
    if (entry.width === undefined) return;
    context.lineWidth = entry.width;
    context.lineJoin = entry.join ?? 'miter';
    context.lineCap = entry.cap ?? 'butt';
    context.miterLimit = 4;
    if (entry.dash !== undefined) context.setLineDash([...entry.dash]);
    context.lineDashOffset = entry.dashOffset ?? 0;
    context.stroke(outline);
  });
}

async function compare(renderer: ShapeProofRenderer, entry: ShapeCase): Promise<ShapeCaseResult> {
  const actual = await renderer.draw(properties(entry), { size: SIZE, scale: 1, origin: 0 });
  return { ...difference(entry.name, actual, reference(entry)), allowed: entry.allowed ?? 2 };
}

async function compareSvg(renderer: ShapeProofRenderer): Promise<ShapeCaseResult> {
  const parts = `<g transform="translate(20 10) rotate(12)" stroke="#fff" fill="none" stroke-width="3">
    <rect x="10" y="10" width="90" height="60" rx="14"/><circle cx="110" cy="100" r="30" fill="#fff" fill-opacity=".5"/>
    <g transform="skewX(20) scale(1 1.4)"><path d="M10 60h40v30h-40z" stroke-linejoin="round"/></g></g>`;
  const source = `<svg viewBox="0 0 ${SIZE} ${SIZE}">${parts}</svg>`;
  const actual = await renderer.drawSvg(source);
  const expected = referencePixels((context) => {
    context.strokeStyle = context.fillStyle = '#fff';
    for (const shape of parseSvg(source).shapes) {
      context.setTransform(SUPERSAMPLE, 0, 0, SUPERSAMPLE, 0, 0);
      context.transform(...shape.transform);
      const outline = toPath2D(shape.path);
      context.globalAlpha = shape.fillOpacity;
      if (shape.fill !== undefined) context.fill(outline);
      context.globalAlpha = 1;
      context.lineWidth = shape.strokeWidth;
      context.lineJoin = shape.strokeJoin;
      if (shape.stroke !== undefined) context.stroke(outline);
    }
  });
  return difference('svg document with nested transforms', actual, expected);
}

function toPath2D(source: ReturnType<typeof path>): Path2D {
  const result = new Path2D();
  let segment = 0;
  for (const [contour, end] of source.contourEnds.entries()) {
    const first = segment;
    for (; segment < end; segment += 1) {
      const [x0, y0, x1, y1, x2, y2] = source.segments.subarray(segment * 6, segment * 6 + 6);
      if (segment === first) result.moveTo(x0!, y0!);
      result.quadraticCurveTo(x1!, y1!, x2!, y2!);
    }
    if (source.closed[contour] === 1) result.closePath();
  }
  return result;
}

/** Strokes on a tilted plane against outlines of the same ink, and strokes whose width does not depend on the view. */
async function views(renderer: ShapeProofRenderer): Promise<Record<string, boolean>> {
  const results: Record<string, boolean> = {};
  const stroke = { fill: null, stroke: '#ffffff' } as const;
  const plain = { size: SIZE, scale: 1, origin: 0 };
  // Joins and caps are drawn on the path's plane, so a tilted view shows them foreshortened with it.
  const pairs: readonly (readonly [string, ShapeProofTilt, ShapeProofProperties, ShapePath])[] = [
    [
      'a stroke in perspective matches its outline',
      { rotation: [-1.1, 0, 0], stretch: 1.6 },
      { ...stroke, path: path('M-60 -60H60V60H-60Z'), strokeWidth: 8 },
      path('M-64 -64H64V64H-64ZM-56 -56V56H56V-56Z'),
    ],
    [
      'round corners in perspective match their outline',
      { rotation: [-1.05, 0, 0.6], stretch: 1 },
      { ...stroke, path: path('M-30 -30H30V30H-30Z'), strokeWidth: 40, strokeJoin: 'round' },
      path((pen) =>
        pen.rect(-50, -50, 100, 100, 20).moveTo(-10, -10).lineTo(-10, 10).lineTo(10, 10).lineTo(10, -10).close(),
      ),
    ],
    ...(
      [
        ['round', 20],
        ['square', 0],
      ] as const
    ).map(
      ([cap, corner]) =>
        [
          `${cap} caps in perspective match their outline`,
          { rotation: [-1.05, 0, 0.6], stretch: 1 },
          { ...stroke, path: path('M-30 0H30'), strokeWidth: 40, strokeCap: cap },
          path((pen) => pen.rect(-50, -20, 100, 40, corner)),
        ] as const,
    ),
  ];
  for (const [name, tilt, line, outline] of pairs) {
    const drawn = await renderer.draw(line, { ...plain, tilt });
    const apart = difference(name, drawn, await renderer.draw({ path: outline }, { ...plain, tilt }));
    results[name] = apart.wrong <= 4 && Math.abs(apart.inkError) < 0.01;
  }

  /** How many pixels of a column are covered, from one row down over half the picture. */
  const covered = (pixels: Uint8ClampedArray, column: number, from: number) => {
    let total = 0;
    for (let y = from; y < from + SIZE / 2; y += 1) total += pixels[(y * SIZE + column) * 4]! / 255;
    return total;
  };
  const even = await renderer.draw(
    { ...stroke, path: path('M-60 -60H60V60H-60Z'), strokeWidth: 3, strokeUnits: 'pixel' },
    { ...plain, tilt: { rotation: [-1.1, 0, 0], stretch: 1.6 } },
  );
  // The top and bottom edges are crossed in the middle column, far from the sides.
  results['a pixel stroke is as wide near as far'] = [0, SIZE / 2].every(
    (from) => Math.abs(covered(even, SIZE / 2, from) - 3) < 0.1,
  );
  const line = { ...stroke, path: path('M1 5H20'), strokeWidth: 4, strokeUnits: 'pixel' } as const;
  results['a pixel stroke keeps its width'] = true;
  for (const scale of [1, 5]) {
    const width = covered(await renderer.draw(line, { ...plain, scale }), 10 * scale, 0);
    if (Math.abs(width - 4) >= 0.05) results['a pixel stroke keeps its width'] = false;
  }
  const trail = { ...stroke, path: path('M10 50H180'), strokeWidth: 6, strokeEnd: 0.5 } as const;
  const ink = (await renderer.draw(trail, plain)).reduce((sum, value, at) => (at % 4 === 0 ? sum + value : sum), 0);
  results['half a stroke has half the ink'] = Math.abs(ink / 255 - 85 * 6) < 2;
  return results;
}
