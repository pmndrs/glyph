import assert from 'node:assert/strict';
import test from 'node:test';
import { d } from 'typegpu';

import { msdfOutlineCoverage, msdfSampleCoverage } from '../../dist/shaders/typegpu/msdf/distance.js';

// The `'use gpu'` functions also run as JavaScript, so the outline rule is checked on its values.
// `msdfCoverageFromDistances` uses a vector `step`, which TypeGPU cannot run here; the parity proofs draw it.
const pixelRanges = [1, 1.5, 2, 4, 6];
// Widths in signed-distance units: the field reaches 0.5, so the later ones are past the baked range.
const widths = [0, 0.125, 0.25, 0.375, 0.5, 0.75, 1, 4];
// Every distance an 8-bit field stores, from saturated outside to saturated inside.
const distances = Array.from({ length: 256 }, (_, byte) => byte / 255 - 0.5);
const clamp = (value) => Math.min(Math.max(value, 0), 1);

/** Outline coverage where the fill is bare, so the ring is everything out to the outline's edge. */
const readers = {
  msdfOutlineCoverage: (distance, width, pixelRange) => msdfOutlineCoverage(d.vec3f(-0.5, distance, pixelRange), width),
  msdfSampleCoverage: (distance, width, pixelRange) =>
    msdfSampleCoverage(d.vec4f(0, 0, 0, distance + 0.5), 0, pixelRange, width).y,
};

for (const [name, coverage] of Object.entries(readers)) {
  test(`${name} leaves a saturated distance bare at every outline width`, () => {
    for (const pixelRange of pixelRanges) {
      for (const width of widths) assert.equal(coverage(-0.5, width, pixelRange), 0, `${width} at ${pixelRange}`);
    }
  });

  test(`${name} never rises as the distance falls`, () => {
    for (const pixelRange of pixelRanges) {
      for (const width of widths) {
        const values = distances.map((distance) => coverage(distance, width, pixelRange));
        values.reduce((nearer, farther) => {
          assert.ok(farther >= nearer - 1e-6, `${width} at ${pixelRange}`);
          return farther;
        });
      }
    }
  });

  test(`${name} draws the plain outline edge while it stays half a pixel inside the field`, () => {
    for (const pixelRange of pixelRanges) {
      for (const width of widths.filter((outline) => outline <= 0.5 - 0.5 / pixelRange)) {
        for (const distance of distances) {
          const plain = clamp((distance + width) * pixelRange + 0.5);
          assert.ok(Math.abs(coverage(distance, width, pixelRange) - plain) < 1e-6, `${width} at ${pixelRange}`);
        }
      }
    }
  });

  test(`${name} keeps full strength half a pixel inside the field for a wider outline`, () => {
    for (const pixelRange of pixelRanges) {
      for (const width of widths.filter((outline) => outline >= 0.5)) {
        assert.ok(
          Math.abs(coverage(-0.5 + 0.5 / pixelRange, width, pixelRange) - 1) < 1e-6,
          `${width} at ${pixelRange}`,
        );
      }
    }
  });
}
