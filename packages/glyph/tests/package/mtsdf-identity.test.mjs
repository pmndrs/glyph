import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MSDF_MAX_EM_SIZE,
  MSDF_MAX_PIXEL_RANGE,
  msdfDescriptor,
  msdfDescriptorRasterKey,
  msdfRasterKey,
} from '../../dist/internal/msdf-contract.js';

test('derives canonical MSDF fingerprints for default and custom quality', async () => {
  const legacy = msdfDescriptor();
  const explicitDefault = msdfDescriptor({ emSize: 64, pixelRange: 8 });
  const rangeFour = msdfDescriptor({ emSize: 32, pixelRange: 4 });
  const rangeSix = msdfDescriptor({ emSize: 32, pixelRange: 6 });

  assert.strictEqual(explicitDefault, legacy);
  assert.deepEqual(legacy, { generatorVersion: '0.0.1' });
  assert.deepEqual(rangeFour, {
    emSize: 32,
    generatorVersion: '0.0.1',
    pixelRange: 4,
  });
  assert.equal(msdfDescriptorRasterKey(legacy), '6495c0ce2942e07c99a2d0246a561525');
  assert.equal(msdfDescriptorRasterKey(rangeFour), 'f1adad67550839cb0de7b74e0c12064e');
  assert.equal(msdfDescriptorRasterKey(rangeSix), '8db082250cb42832e7fe2f9377961816');
  assert.equal(msdfRasterKey({ emSize: 32, pixelRange: 4 }), msdfDescriptorRasterKey(rangeFour));
});

test('validates MSDF quality options at the package boundary', () => {
  assert.deepEqual(msdfDescriptor({ emSize: 32 }), {
    emSize: 32,
    generatorVersion: '0.0.1',
    pixelRange: 8,
  });
  assert.deepEqual(msdfDescriptor({ pixelRange: 5 }), {
    emSize: 64,
    generatorVersion: '0.0.1',
    pixelRange: 5,
  });

  for (const emSize of [0, 1.5, Number.NaN, MSDF_MAX_EM_SIZE + 1]) {
    assert.throws(() => msdfDescriptor({ emSize }), /emSize/);
  }
  for (const pixelRange of [0, 1.5, Number.NaN, MSDF_MAX_PIXEL_RANGE + 1]) {
    assert.throws(() => msdfDescriptor({ pixelRange }), /pixelRange/);
  }
  assert.throws(() => msdfDescriptor({ unknown: 1 }), /unknown property/);
});
