/** Paths, their GPU encodings and the atlas, checked against definitions evaluated here rather than the code's own. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { GlyphInputError } from '@pmndrs/glyph';
import { parseSvg, path } from '@pmndrs/glyph/shape';

import { SHAPE_ATLAS_WIDTH, ShapeAtlas } from '../../dist/shape/atlas.js';
import { encodeGradient, PaintTable, ShapeGradients } from '../../dist/shape/gradient.js';
import { BAND_OFFSET_BITS, encodeFill, encodeStroke } from '../../dist/shape/encode.js';

/** A small seeded generator, so a failing case can be named and run again. */
function randomFrom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

function randomPath(random) {
  const at = () => (random() - 0.3) * 200;
  return path((pen) => {
    const contours = 1 + Math.floor(random() * 3);
    for (let contour = 0; contour < contours; contour += 1) {
      pen.moveTo(at(), at());
      const segments = 1 + Math.floor(random() * 9);
      for (let segment = 0; segment < segments; segment += 1) {
        const kind = random();
        if (kind < 0.4) pen.lineTo(at(), at());
        else if (kind < 0.7) pen.quadTo(at(), at(), at(), at());
        else pen.cubicTo(at(), at(), at(), at(), at(), at());
      }
      if (random() < 0.5) pen.close();
    }
  });
}

const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message ?? 'value'}: ${actual} is not ${expected}`);

test('path data reads every command, relative and absolute, as the same outline', () => {
  const absolute = path('M10 20L30 20H50V40Q60 50 70 40T90 40C90 60 110 60 110 40S130 20 130 40A10 10 0 0 1 150 40Z');
  const relative = path('m10 20l20 0h20v20q10 10 20 0t20 0c0 20 20 20 20 0s20-20 20 0a10 10 0 0 1 20 0z');
  assert.equal(absolute.segments.length, relative.segments.length);
  for (const [index, value] of absolute.segments.entries())
    near(relative.segments[index], value, 1e-3, `word ${index}`);
  // Numbers may run together, flags included.
  assert.deepEqual(path('M0 0a5 5 0 0110 0').segments, path('M0,0 a5,5,0,0,1,10,0').segments);
  assert.deepEqual(path('M1.5.5-3-4').segments, path('M1.5 .5L-3 -4').segments);
});

test('the length of a curve that turns back on itself is exact', () => {
  // Out along the axis and back: the control is past both ends, and the speed falls to zero between them.
  near(path('M0 0Q10 0 0 0').length, 10, 1e-6);
  for (const lift of [1e-6, 1e-3, 0.1, 2]) {
    let walked = 0;
    const steps = 200_000;
    let last = [0, 0];
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      const point = [2 * t * (1 - t) * 10, t * t * lift];
      walked += Math.hypot(point[0] - last[0], point[1] - last[1]);
      last = point;
    }
    near(path(`M0 0Q10 0 0 ${lift}`).length, walked, 1e-5, `lift ${lift}`);
  }
});

test('malformed path data names what is wrong', () => {
  for (const source of ['L10 10', 'M10', 'M0 0 X', 'M0 0 L 1 banana', 'M0 0A5 5 0 2 1 9 9']) {
    assert.throws(() => path(source), GlyphInputError, source);
  }
  assert.throws(() => path((pen) => pen.moveTo(NaN, 0)), GlyphInputError);
  assert.equal(path('').segments.length, 0);
});

test('lengths, points and distances of known outlines', () => {
  const circle = path((pen) => pen.ellipse(5, 5, 40));
  near(circle.length, 80 * Math.PI, 0.03);
  near(circle.bounds.width, 80, 0.01);
  for (const fraction of [0, 0.13, 0.5, 0.99]) {
    const point = circle.pointAt(circle.length * fraction);
    near(Math.hypot(point.x - 5, point.y - 5), 40, 0.01);
    near(Math.hypot(point.tangentX, point.tangentY), 1, 1e-9);
  }
  near(circle.distanceTo(5, 5), 40, 0.01);
  near(circle.distanceTo(60, 5), 15, 0.01);
  assert.equal(circle.contains(5, 5), true);
  assert.equal(circle.contains(50, 50), false);
  const crossed = path('M0 0H10V10H0ZM2 2H8V8H2Z');
  assert.equal(crossed.contains(5, 5, 'nonzero'), true);
  assert.equal(crossed.contains(5, 5, 'evenodd'), false);
  assert.equal(path('').pointAt(0), undefined);
  assert.equal(path('').distanceTo(0, 0), Infinity);
});

/** Crossings of the ray from a point toward +x, solved on the curves the fill's band lists: what the shader sums. */
function bandWinding(encoding, x, y) {
  const { record, headers, curves } = encoding;
  const em = [x * record[13] + record[14], y * record[13] + record[15]];
  const count = record[11];
  const band = Math.min(Math.max(Math.floor(em[1] * record[5] + record[7]), 0), count - 1);
  const header = headers[band];
  const offset = header % 2 ** BAND_OFFSET_BITS;
  let winding = 0;
  let last = Infinity;
  for (let index = 0; index < header >>> BAND_OFFSET_BITS; index += 1) {
    const words = curves.subarray((offset + index) * 4, (offset + index) * 4 + 3);
    const [p0, p1, p2] = [...words].map((word) => [(word & 0xffff) / 0xffff, (word >>> 16) / 0xffff]);
    const reach = Math.max(p0[0], p1[0], p2[0]);
    assert.ok(reach <= last, 'a band lists its curves furthest first');
    last = reach;
    if (reach < em[0]) break;
    const a = p0[1] - 2 * p1[1] + p2[1];
    const b = 2 * (p1[1] - p0[1]);
    const c = p0[1] - em[1];
    const roots =
      Math.abs(a) < 1e-9
        ? [-c / b]
        : [-1, 1].map((sign) => (-b + sign * Math.sqrt(Math.max(b * b - 4 * a * c, 0))) / (2 * a));
    if (Math.abs(a) >= 1e-9 && b * b < 4 * a * c) continue;
    for (const t of roots) {
      if (!(t >= 0 && t < 1)) continue;
      const crossing = p0[0] + 2 * t * (p1[0] - p0[0]) + t * t * (p0[0] - 2 * p1[0] + p2[0]);
      if (crossing > em[0]) winding += Math.sign(2 * a * t + b);
    }
  }
  return winding;
}

test('a fill encoding holds the outline: its bands answer inside and outside as the path does', () => {
  let checked = 0;
  for (let seed = 1; seed <= 300; seed += 1) {
    const random = randomFrom(seed);
    const outline = randomPath(random);
    const encoding = encodeFill(outline);
    if (encoding === undefined) continue;
    const { x, y, width, height } = outline.bounds;
    const fine = Math.max(width, height) / 2000;
    for (let sample = 0; sample < 20; sample += 1) {
      const px = x + random() * width;
      const py = y + random() * height;
      // Beside a line either answer is right at 16 bits, and so is a ray that touches a vertex or a flat curve.
      const settled = [-fine, 0, fine].map((shift) => bandWinding(encoding, px, py + shift));
      if (outline.distanceTo(px, py) < fine || settled.some((winding) => winding !== settled[0])) continue;
      const closed = path((pen) => pen.add(outline));
      assert.equal(settled[0] !== 0, closed.contains(px, py), `seed ${seed} at ${px}, ${py}`);
      checked += 1;
    }
  }
  assert.ok(checked > 4000, `only ${checked} points were decided`);
});

test('stroke records run along the outline without a gap in place or length', () => {
  for (let seed = 1; seed <= 300; seed += 1) {
    const outline = randomPath(randomFrom(seed));
    const records = encodeStroke(outline);
    let total = 0;
    let previous;
    for (let offset = 0; offset < (records?.length ?? 0); offset += 20) {
      const [x0, y0, x1, y1, x2, y2, start, contour, lengthA, lengthB, flags] = records.subarray(offset, offset + 11);
      const isFirst = start === 0;
      if (!isFirst) {
        near(start, previous.end, contour * 1e-4 + 1e-4, `seed ${seed} length`);
        assert.deepEqual([x0, y0], [previous.x, previous.y], `seed ${seed} place`);
        assert.equal(flags & 1, 1, 'an inner segment meets the one before it');
      } else total += contour;
      previous = { x: x2, y: y2, end: start + lengthA + lengthB };
      // The fitted length is within its bound of the true one, integrated here in small steps.
      let walked = 0;
      let [lastX, lastY] = [x0, y0];
      const length = lengthA + lengthB;
      for (let step = 1; step <= 64; step += 1) {
        const t = step / 64;
        const px = x0 + 2 * t * (x1 - x0) + t * t * (x0 - 2 * x1 + x2);
        const py = y0 + 2 * t * (y1 - y0) + t * t * (y0 - 2 * y1 + y2);
        walked += Math.hypot(px - lastX, py - lastY);
        [lastX, lastY] = [px, py];
        near(lengthA * t + lengthB * t * t, walked, length * 0.01 + contour * 1e-5, `seed ${seed} pace`);
      }
      const [startX, startY, endX, endY] = records.subarray(offset + 12, offset + 16);
      near(Math.hypot(startX, startY), 1, 1e-5);
      near(Math.hypot(endX, endY), 1, 1e-5);
    }
    near(total, outline.length, outline.length * 1e-4 + 1e-3, `seed ${seed} total`);
  }
});

test('the atlas keeps every held outline intact through growth, release and compaction', () => {
  const random = randomFrom(7);
  const atlas = new ShapeAtlas();
  const held = [];
  let compactions = 0;
  for (let step = 0; step < 4000; step += 1) {
    if (held.length < 5 || random() < 0.52) {
      const outline =
        held.length > 0 && random() < 0.2 ? held[Math.floor(random() * held.length)].outline : randomPath(random);
      const part = random() < 0.5 ? 'fill' : 'stroke';
      const { layout } = atlas;
      atlas.acquire(outline, part);
      if (atlas.layout !== layout) compactions += 1;
      held.push({ outline, part });
    } else {
      const [{ outline, part }] = held.splice(Math.floor(random() * held.length), 1);
      atlas.release(outline, part);
    }
    if (step % 97 !== 0) continue;
    for (const { outline, part } of held) {
      const records = atlas.records(outline, part);
      const encoding = part === 'fill' ? encodeFill(outline) : encodeStroke(outline);
      if (encoding === undefined) {
        assert.equal(records, undefined);
        continue;
      }
      const words = atlas.table.data.subarray(records.address * 4);
      if (part === 'stroke') {
        assert.deepEqual(words.subarray(0, encoding.length), encoding);
        continue;
      }
      const [horizontal, vertical, curves] = words.subarray(8, 11);
      assert.equal(vertical - horizontal, encoding.headers.length / 2);
      assert.deepEqual(atlas.headers.data.subarray(horizontal, horizontal + encoding.headers.length), encoding.headers);
      assert.deepEqual(atlas.curves.data.subarray(curves * 4, curves * 4 + encoding.curves.length), encoding.curves);
    }
  }
  assert.ok(compactions > 0, 'the run must compact');
  assert.ok(atlas.table.used <= atlas.table.lines * SHAPE_ATLAS_WIDTH);
});

test('an SVG document resolves inheritance, transforms, references and paints', () => {
  const { viewBox, shapes, unsupported } = parseSvg(
    `<?xml version="1.0"?><!-- <path d="M0 0"/> --><svg viewBox="0 0 100 50" xmlns:xlink="x">
      <defs><path id="tick" d="M0 0L5 5"/><linearGradient id="g"><stop stop-color="#123456"/></linearGradient></defs>
      <g id="lines" stroke="red" fill="none" opacity="0.5" transform="translate(10,20)">
        <use xlink:href="#tick" x="3" style="stroke-width: 4"/>
        <line x1="0" y1="0" x2="9" y2="0" stroke-dasharray="3" stroke-linecap="round" stroke-opacity="50%"/>
        <rect width="4" height="4" display="none"/>
      </g>
      <circle cx="5" cy="5" r="2" fill="url(#g)"/>
      <rect class="a b" x="1" y="1" width="8" height="4" fill="currentColor" fill-rule="evenodd" vector-effect="non-scaling-stroke"/>
      <text>no</text>
    </svg>`,
    { currentColor: 'teal' },
  );
  assert.deepEqual(viewBox, { x: 0, y: 0, width: 100, height: 50 });
  assert.equal(shapes.length, 4);
  const [tick, line, circle, rect] = shapes;
  assert.equal(tick.id, 'tick');
  assert.deepEqual(tick.transform, [1, 0, 0, 1, 13, 20]);
  assert.deepEqual([tick.stroke, tick.strokeWidth, tick.fill, tick.strokeOpacity], ['red', 4, undefined, 0.5]);
  assert.equal(line.id, 'lines');
  assert.deepEqual([line.strokeDash, line.strokeCap, line.strokeOpacity], [[3, 3], 'round', 0.25]);
  assert.equal(circle.fill, '#123456', 'a gradient of one stop is its color');
  assert.deepEqual([rect.fill, rect.fillRule, rect.nonScalingStroke], ['teal', 'evenodd', true]);
  assert.deepEqual(rect.classNames, ['a', 'b']);
  assert.deepEqual([...unsupported].sort(), ['text']);
  assert.throws(() => parseSvg('<div/>'), GlyphInputError);
});

test('an SVG gradient is resolved into the units of the path it paints', () => {
  const { shapes, unsupported } = parseSvg(
    `<svg viewBox="0 0 200 100" color="#010203">
      <linearGradient id="stops"><stop offset=".5" stop-color="currentColor"/><stop offset="20%" stop-color="red" stop-opacity=".5"/></linearGradient>
      <linearGradient id="box" href="#stops" y2="50%" spreadMethod="reflect" gradientTransform="translate(1 0)"/>
      <radialGradient id="user" xlink:href="#box" gradientUnits="userSpaceOnUse" cx="50%" r="10" fx="7"/>
      <linearGradient id="loop" href="#loop2"/><linearGradient id="loop2" href="#loop"/>
      <linearGradient id="linear" href="#stops" color-interpolation="linearRGB"/>
      <pattern id="pattern"/>
      <rect id="a" x="10" y="20" width="40" height="30" fill="url(#box)"/>
      <rect id="b" x="10" y="20" width="40" height="30" fill="none" stroke="url('#user')"/>
      <rect id="c" width="4" height="4" fill="url(#loop) red"/>
      <rect id="d" width="4" height="4" fill="url(#pattern) red"/>
      <rect id="e" width="4" height="4" fill="url(#none)"/>
      <rect id="f" width="4" height="4" fill="url(#linear)"/>
      <path id="g" d="M0 0H9" stroke="url(#box)"/>
    </svg>`,
  );
  const byId = new Map(shapes.map((shape) => [shape.id, shape]));
  const [a, b, d, g] = ['a', 'b', 'd', 'g'].map((id) => byId.get(id));
  const stops = [
    { offset: 0.5, color: '#010203', opacity: 1 },
    { offset: 0.5, color: 'red', opacity: 0.5 },
  ];
  assert.deepEqual(a.fill, {
    type: 'linear',
    from: [0, 0],
    to: [1, 0.5],
    stops,
    extend: 'reflect',
    transform: [40, 0, 0, 30, 50, 20],
  });
  assert.deepEqual(b.stroke, {
    type: 'radial',
    center: [100, 50],
    radius: 10,
    focus: [7, 50],
    focusRadius: 0,
    stops,
    extend: 'reflect',
    transform: [1, 0, 0, 1, 1, 0],
  });
  assert.ok(!byId.has('c'), 'a gradient without stops paints nothing, whatever the fallback');
  assert.equal(d.fill, 'red');
  assert.ok(!byId.has('e'));
  assert.equal(g?.stroke, undefined, 'a box without height has no units');
  assert.deepEqual([...unsupported].sort(), ['color-interpolation', 'paint that is not in the document', 'pattern']);
});

const encoded = ([r, g, b, a]) => ({ r, g, b, a });
const gradient = (colors, more) => ({
  type: 'linear',
  from: [0, 0],
  to: [10, 0],
  stops: colors.map((color, index) => ({ offset: index / Math.max(colors.length - 1, 1), color })),
  ...more,
});

test('a gradient that cannot be read is refused', () => {
  const [red, blue] = [
    [1, 0, 0],
    [0, 0, 1],
  ];
  const falling = [
    { offset: 0.5, color: red },
    { offset: 0.2, color: blue },
  ];
  for (const wrong of [
    gradient([]),
    gradient([red, blue], { stops: falling }),
    gradient([red, blue], { stops: [{ offset: 2, color: red }] }),
    gradient([red, blue], { type: 'conic' }),
    gradient([red, blue], { extend: 'mirror' }),
    gradient([red, blue], { to: [Number.NaN, 0] }),
    gradient([red, blue], { transform: [1, 0, 0, 1] }),
    gradient([red, blue], { type: 'radial', center: [0, 0], radius: -1 }),
  ]) {
    assert.throws(() => encodeGradient(wrong, encoded), GlyphInputError);
  }
  assert.equal(encodeGradient(gradient([red, blue], { to: [0, 0] }), encoded), undefined);
});

test('the table of gradients writes over one of as many stops and takes back the places given up', () => {
  const table = new PaintTable();
  const words = (...colors) => encodeGradient(gradient(colors), encoded);
  const [red, green, blue] = [
    [1, 0, 0, 1],
    [0, 1, 0, 1],
    [0, 0, 1, 1],
  ];
  const [first, second] = [new ShapeGradients(table), new ShapeGradients(table)];
  const place = first.set('fill', words(red, blue));
  const other = second.set('stroke', words(green, blue));
  assert.notEqual(place.r, other.r);
  const { revision } = table;
  assert.deepEqual(first.set('fill', words(red, blue)), place);
  assert.equal(table.revision, revision, 'the same gradient uploads nothing');
  assert.deepEqual(first.set('fill', words(green, blue)), place);
  assert.ok(table.revision > revision);
  const { used } = table.grid;
  assert.notEqual(first.set('fill', words(red, green, blue)).r, place.r);
  assert.ok(table.grid.used > used);
  assert.equal(second.set('fill', words(red, green)).r, place.r, 'the place given up is used again');
  const full = table.grid.used;
  for (let turn = 0; turn < 1000; turn += 1) {
    first.clear('fill');
    first.set('fill', words(red, [turn / 1000, 0, 0, 1], blue));
  }
  first.dispose();
  new ShapeGradients(table).set('stroke', words(red, green, blue));
  assert.equal(table.grid.used, full);
});

test('a use element that reaches itself ends', () => {
  const { shapes } = parseSvg('<svg><g id="a"><path d="M0 0H1V1Z"/><use href="#a"/></g></svg>');
  assert.equal(shapes.length, 2);
});

test('a contour that comes back to within a rounding error of its start closes without another line', () => {
  const drawn = path('m0.1 0.2l0.7 0.1l-0.3 0.6l-0.4 -0.7z');
  assert.equal(drawn.segments.length / 6, 3);
  assert.deepEqual([...drawn.segments.slice(-2)], [...drawn.segments.slice(0, 2)]);
  const random = randomFrom(7);
  for (let index = 0; index < 500; index += 1) {
    const steps = Array.from({ length: 6 }, () => Math.round((random() - 0.5) * 1000) / 100);
    const back = [0, 1].map((axis) => -(steps[axis] + steps[axis + 2] + steps[axis + 4]));
    const start = [Math.round(random() * 2400) / 100, Math.round(random() * 2400) / 100];
    const closed = path(`m${start}l${steps}l${back}z`);
    assert.equal(closed.segments.length / 6, 4, `m${start}l${steps}l${back}z`);
    assert.ok(encodeStroke(closed).every(Number.isFinite));
  }
});

test('a hairpin whose control is all but on its end keeps the direction it is drawn in', () => {
  const records = encodeStroke(path('M0 0Q10 0 10 0.00001'));
  near(records.at(-6), 1, 1e-6, 'the last end direction along x');
});

test('numbers that single precision cannot hold are refused', () => {
  assert.throws(() => path('M0 0L1e39 0'), GlyphInputError);
  assert.equal(path('M5 5L5.00000000001 5').segments.length, 0);
});

test('the atlas gives back space whichever of its grids runs out', () => {
  const atlas = new ShapeAtlas();
  // Many records without curves, so what the table wastes says little about the curves.
  const line = path((pen) => {
    pen.moveTo(0, 0);
    for (let index = 1; index < 4000; index += 1) pen.lineTo(index, index % 2);
  });
  atlas.acquire(line, 'stroke');
  const random = randomFrom(3);
  for (let index = 0; index < 400; index += 1) {
    const drawn = randomPath(random);
    atlas.acquire(drawn, 'fill');
    atlas.release(drawn, 'fill');
  }
  assert.ok(atlas.curves.lines <= 32, `${atlas.curves.lines} lines of curves`);
});

test('a path with a part that cannot be encoded holds nothing', () => {
  const atlas = new ShapeAtlas();
  const dense = path((pen) => {
    for (let index = 0; index < 70_000; index += 1)
      pen
        .moveTo(0, 0)
        .lineTo(1, index % 7)
        .lineTo(2, 0)
        .close();
  });
  assert.throws(
    () => atlas.hold(dense, ['stroke', 'fill']),
    (error) => error.code === 'resource-limit',
  );
  assert.equal(atlas.records(dense, 'stroke').uses, 0);
});

const shapeOf = (markup) => parseSvg(`<svg viewBox="0 0 100 100">${markup}</svg>`).shapes[0];
const refused = (markup) => parseSvg(`<svg viewBox="0 0 100 100">${markup}</svg>`).unsupported;

test('an SVG draws a malformed path as far as it goes and names it', () => {
  const { shapes, unsupported } = parseSvg('<svg><path d="M0 0H4V4L x"/><path d="M0 0H1V1Z"/><path d="none"/></svg>');
  assert.deepEqual(
    shapes.map(({ path: { segments } }) => segments.length / 6),
    [2, 3],
  );
  assert.deepEqual(unsupported, ['malformed path']);
});

test('an SVG paints only what it knows the color of', () => {
  const square = (attributes) => `<path d="M0 0H9V9Z" ${attributes}/>`;
  assert.equal(shapeOf(square('')).fill, '#000000');
  assert.equal(shapeOf(square('fill=""')).fill, '#000000');
  assert.equal(shapeOf(square('fill="CurrentColor" color="red"')).fill, 'red');
  assert.equal(shapeOf(square('style="fill: red !important"')).fill, 'red');
  assert.equal(shapeOf(square('fill="none "')), undefined);
  assert.equal(shapeOf(square('fill="url(#gone) none"')), undefined);
  assert.equal(shapeOf(square('fill="url(#gone) red"')).fill, 'red');
  assert.equal(shapeOf(square('fill="var(--brand)"')), undefined);
  assert.deepEqual(refused(square('fill="var(--brand)"')), ['var(--brand)']);
  assert.equal(shapeOf(square('stroke="red" stroke-width="-1"')).strokeWidth, 0);
});

test('an SVG names style sheets and CSS transforms wherever they are', () => {
  assert.deepEqual(refused('<defs><style>a{}</style></defs>'), ['style']);
  assert.deepEqual(refused('<g style="transform: scale(2)"><path d="M0 0H9V9Z"/></g>'), ['style transform']);
  assert.deepEqual(refused('<use href="other.svg#a"/>'), ['use of another file']);
  assert.deepEqual(refused('<path d="M0 0H9" pathLength="1" stroke="red" stroke-dasharray="1"/>'), ['pathLength']);
});

test('percentages, nested view boxes and symbols are of the room they are in', () => {
  assert.deepEqual(shapeOf('<rect width="100%" height="50%"/>').path.bounds, { x: 0, y: 0, width: 100, height: 50 });
  assert.deepEqual(
    shapeOf('<svg x="2" y="2" width="10" height="10" viewBox="0 0 100 100"><rect width="100%" height="1"/></svg>')
      .transform,
    [0.1, 0, 0, 0.1, 2, 2],
  );
  const symbol = '<symbol id="s" viewBox="0 0 10 20"><rect width="1" height="1"/></symbol>';
  assert.deepEqual(shapeOf(`${symbol}<use href="#s" width="40" height="40"/>`).transform, [2, 0, 0, 2, 10, 0]);
  const pill = shapeOf('<rect width="80" height="10" rx="20" ry="5"/>').path;
  assert.equal(pill.contains(19, 1), true);
  assert.equal(pill.contains(1, 1), false);
});

test('a visible element shows inside a hidden group, and none inside one that is not displayed', () => {
  assert.notEqual(shapeOf('<g visibility="hidden"><path visibility="visible" d="M0 0H9V9Z"/></g>'), undefined);
  assert.equal(shapeOf('<g display="none"><path visibility="visible" d="M0 0H9V9Z"/></g>'), undefined);
});

test('broken or hostile SVG ends early', () => {
  const doubled = Array.from(
    { length: 30 },
    (_, index) => `<g id="g${index + 1}">${`<use href="#g${index}"/>`.repeat(9)}</g>`,
  );
  const bomb = `<svg><g id="g0"><path d="M0 0H1V1Z"/></g>${doubled.join('')}</svg>`;
  assert.throws(() => parseSvg(bomb), GlyphInputError);
  assert.throws(() => parseSvg(`<svg>${'<g>'.repeat(20_000)}`), GlyphInputError);
  // Quadratic scanning of any of these would run for minutes.
  for (const piece of ['<!--', '<a', '<a "', '<a b="', '<![CDATA[', '<?', '<!DOCTYPE [']) {
    assert.doesNotThrow(() => parseSvg(`<svg>${piece.repeat(200_000)}`), piece);
  }
  assert.doesNotThrow(() => parseSvg(`<svg ${'a'.repeat(1_000_000)}>`));
  assert.equal(shapeOf('<path id="&#x110000;&constructor;" d="M0 0H9V9Z"/>').id, '&#x110000;&constructor;');
});
