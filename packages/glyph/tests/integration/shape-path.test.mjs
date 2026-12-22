/** Paths, their GPU encodings and the atlas, checked against definitions evaluated here rather than the code's own. */
import assert from 'node:assert/strict';
import test from 'node:test';

import { GlyphInputError } from '@pmndrs/glyph';
import { parseSvg, path } from '@pmndrs/glyph/shape';

import { SHAPE_ATLAS_WIDTH, ShapeAtlas } from '../../dist/shape/atlas.js';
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
  assert.equal(circle.fill, '#123456');
  assert.deepEqual([rect.fill, rect.fillRule, rect.nonScalingStroke], ['teal', 'evenodd', true]);
  assert.deepEqual(rect.classNames, ['a', 'b']);
  assert.deepEqual([...unsupported].sort(), ['gradient', 'text']);
  assert.throws(() => parseSvg('<div/>'), GlyphInputError);
});

test('a use element that reaches itself ends', () => {
  const { shapes } = parseSvg('<svg><g id="a"><path d="M0 0H1V1Z"/><use href="#a"/></g></svg>');
  assert.equal(shapes.length, 2);
});
